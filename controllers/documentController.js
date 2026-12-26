'use strict';

const mongoose = require('mongoose');
const AdmZip = require('adm-zip');
const Document = require('../models/Document');
const User = require('../models/User');
const ShareLink = require('../models/ShareLink');
const ActivityLog = require('../models/ActivityLog');
const logActivity = require('../utils/logActivity');
const { sanitizeDocument } = require('../utils/documentSerializer');
const { encryptDocument, getMasterKey } = require('../utils/documentCrypto');
const {
  validateDocumentFile,
  FileValidationError,
  MAX_FILE_SIZE,
  STORAGE_LIMIT,
} = require('../utils/fileValidation');
const {
  uploadCiphertext,
  destroyStoredFile,
  getDocumentPlaintext,
  sendDocumentContent,
} = require('../utils/documentContent');

const CATEGORIES = ['identity', 'education', 'financial', 'medical', 'legal', 'other'];
const MAX_ZIP_FILES = 50;
const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_UNCOMPRESSED = 100 * 1024 * 1024; // 100MB total uncompressed

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function handleError(res, error, fallback = 'Server error') {
  const status = error.statusCode || (error.name === 'ValidationError' ? 400 : 500);
  if (status >= 500 && !error.statusCode) console.error(error);
  return res.status(status).json({ message: error.message || fallback });
}

function parseTitle(value, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback) return String(fallback).slice(0, 200);
    throw new HttpError(400, 'Title is required');
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'Title must be a non-empty string');
  }
  if (value.trim().length > 200) throw new HttpError(400, 'Title is too long (max 200 characters)');
  return value.trim();
}

function parseCategory(value) {
  if (value === undefined || value === null || value === '') return 'other';
  const category = String(value).trim().toLowerCase();
  if (!CATEGORIES.includes(category)) {
    throw new HttpError(400, `Category must be one of: ${CATEGORIES.join(', ')}`);
  }
  return category;
}

/** Accepts an array of strings or a comma-separated string. */
function parseTags(value) {
  if (value === undefined || value === null || value === '') return [];
  let raw;
  if (Array.isArray(value)) raw = value;
  else if (typeof value === 'string') raw = value.split(',');
  else throw new HttpError(400, 'Tags must be an array or a comma-separated string');

  const seen = new Set();
  const tags = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new HttpError(400, 'Each tag must be a string');
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > 50) throw new HttpError(400, 'Each tag must be at most 50 characters');
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  if (tags.length > 20) throw new HttpError(400, 'At most 20 tags are allowed');
  return tags;
}

/** Returns a Date, or null when expiry is cleared / not provided. */
function parseExpiryDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'expiryDate must be a valid date or null');
  return date;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Atomically reserves quota so concurrent uploads cannot overshoot 1GB.
 * Returns false when the reservation would exceed the limit.
 */
async function reserveStorage(userId, bytes) {
  const updated = await User.findOneAndUpdate(
    { _id: userId, storageUsed: { $lte: STORAGE_LIMIT - bytes } },
    { $inc: { storageUsed: bytes } },
    { new: true }
  );
  if (updated) return true;
  const user = await User.findById(userId).select('storageUsed');
  if (!user) throw new HttpError(404, 'User not found');
  if (typeof user.storageUsed !== 'number') {
    // Legacy user record without the counter: sync it from actual documents
    // once, then retry the atomic reservation.
    const used = await storageUsedBytes(userId);
    await User.findByIdAndUpdate(userId, { $set: { storageUsed: used } });
    const retried = await User.findOneAndUpdate(
      { _id: userId, storageUsed: { $lte: STORAGE_LIMIT - bytes } },
      { $inc: { storageUsed: bytes } },
      { new: true }
    );
    return Boolean(retried);
  }
  return false;
}

async function releaseStorage(userId, bytes) {
  await User.findByIdAndUpdate(userId, { $inc: { storageUsed: -bytes } });
  await User.updateOne(
    { _id: userId, storageUsed: { $lt: 0 } },
    { $set: { storageUsed: 0 } }
  );
}

/**
 * Validates, encrypts and stores one document. Quota must already be
 * reserved by the caller; on failure the caller releases it.
 */
async function storeEncryptedDocument({ userId, title, category, tags, expiryDate, buffer, originalName, mimeType }) {
  const validated = validateDocumentFile({ buffer, originalName, mimeType });
  // Fails closed with a clear config error when the master key is missing or
  // invalid; plaintext is never uploaded as a fallback.
  const encrypted = encryptDocument(buffer, getMasterKey());
  const uploadResult = await uploadCiphertext(encrypted.ciphertext);
  try {
    return await Document.create({
      userId,
      title,
      category,
      fileUrl: uploadResult.secure_url,
      cloudinaryPublicId: uploadResult.public_id,
      cloudinaryResourceType: uploadResult.resource_type || 'raw',
      fileType: validated.mimeType,
      fileSize: buffer.length,
      tags,
      expiryDate,
      encrypted: true,
      encryptionVersion: encrypted.encryptionVersion,
      encryptionAlgorithm: encrypted.encryptionAlgorithm,
      encryptionIv: encrypted.encryptionIv,
      encryptionAuthTag: encrypted.encryptionAuthTag,
      wrappedDataKey: encrypted.wrappedDataKey,
      keyWrapIv: encrypted.keyWrapIv,
      keyWrapAuthTag: encrypted.keyWrapAuthTag,
      plaintextSha256: encrypted.plaintextSha256,
    });
  } catch (error) {
    await destroyStoredFile({
      cloudinaryPublicId: uploadResult.public_id,
      cloudinaryResourceType: uploadResult.resource_type || 'raw',
    }).catch(() => {});
    throw error;
  }
}

async function findOwnedDocument(req) {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  return Document.findOne({ _id: req.params.id, userId: req.user.id });
}

// POST /api/documents/upload
exports.uploadDocument = async (req, res) => {
  let reserved = 0;
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No file uploaded' });
    }
    const title = parseTitle(req.body.title, req.file.originalname);
    const category = parseCategory(req.body.category);
    const tags = parseTags(req.body.tags);
    const expiryDate = parseExpiryDate(req.body.expiryDate);
    // Validate contents and encryption config before reserving quota.
    validateDocumentFile({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });
    getMasterKey();

    if (!(await reserveStorage(req.user.id, req.file.buffer.length))) {
      return res.status(413).json({ message: 'Storage limit exceeded (1GB)' });
    }
    reserved = req.file.buffer.length;

    const document = await storeEncryptedDocument({
      userId: req.user.id,
      title,
      category,
      tags,
      expiryDate,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });
    reserved = 0;

    await logActivity(req.user.id, document._id, 'upload', {
      req,
      metadata: { integrity: 'sealed', fileSize: document.fileSize },
    });
    return res.status(201).json({
      message: 'Document uploaded successfully',
      document: sanitizeDocument(document),
    });
  } catch (error) {
    if (reserved) await releaseStorage(req.user.id, reserved).catch(() => {});
    return handleError(res, error);
  }
};

// GET /api/documents
exports.getDocuments = async (req, res) => {
  try {
    const { category, search, tag, sortBy, order } = req.query;
    const filter = { userId: req.user.id };
    if (category) filter.category = parseCategory(category);
    if (tag) filter.tags = String(tag);
    if (search) filter.title = { $regex: escapeRegex(search), $options: 'i' };

    let sortOption = { createdAt: -1 };
    if (sortBy === 'expiryDate') sortOption = { expiryDate: order === 'desc' ? -1 : 1 };
    else if (sortBy === 'uploadDate') sortOption = { createdAt: order === 'desc' ? -1 : 1 };
    else if (sortBy === 'title') sortOption = { title: order === 'desc' ? -1 : 1 };

    const documents = await Document.find(filter).sort(sortOption).lean();
    return res.status(200).json({
      documents: documents.map(sanitizeDocument),
      count: documents.length,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/documents/:id
exports.getDocumentById = async (req, res) => {
  try {
    const document = await findOwnedDocument(req);
    if (!document) return res.status(404).json({ message: 'Document not found' });
    await logActivity(req.user.id, document._id, 'view', { req });
    return res.status(200).json({ document: sanitizeDocument(document) });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/documents/:id/content?download=1
exports.getDocumentContent = async (req, res) => {
  try {
    const document = await findOwnedDocument(req);
    if (!document) return res.status(404).json({ message: 'Document not found' });
    const download = req.query.download === '1' || req.query.download === 'true';
    const plaintext = await getDocumentPlaintext(document);
    if (download) {
      await logActivity(req.user.id, document._id, 'download', { req });
    }
    return sendDocumentContent(res, document, plaintext, download);
  } catch (error) {
    return handleError(res, error);
  }
};

// PUT /api/documents/:id
exports.updateDocument = async (req, res) => {
  try {
    const document = await findOwnedDocument(req);
    if (!document) return res.status(404).json({ message: 'Document not found' });

    const changedFields = [];
    const has = (field) => Object.prototype.hasOwnProperty.call(req.body || {}, field);

    if (has('title')) {
      document.title = parseTitle(req.body.title);
      changedFields.push('title');
    }
    if (has('category')) {
      document.category = parseCategory(req.body.category);
      changedFields.push('category');
    }
    if (has('tags')) {
      document.tags = parseTags(req.body.tags);
      changedFields.push('tags');
    }
    if (has('expiryDate')) {
      const nextExpiry = parseExpiryDate(req.body.expiryDate);
      const previous = document.expiryDate ? document.expiryDate.getTime() : null;
      const next = nextExpiry ? nextExpiry.getTime() : null;
      document.expiryDate = nextExpiry;
      if (previous !== next) {
        // A new expiry date earns a fresh reminder.
        document.reminderSent = false;
        document.reminderSentAt = null;
      }
      changedFields.push('expiryDate');
    }

    if (changedFields.length === 0) {
      return res.status(400).json({ message: 'Nothing to update' });
    }

    await document.save();
    await logActivity(req.user.id, document._id, 'metadata_update', {
      req,
      metadata: { changedFields },
    });
    return res.status(200).json({
      message: 'Document updated',
      document: sanitizeDocument(document),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// DELETE /api/documents/:id
exports.deleteDocument = async (req, res) => {
  try {
    const document = await findOwnedDocument(req);
    if (!document) return res.status(404).json({ message: 'Document not found' });

    await logActivity(req.user.id, document._id, 'delete', {
      req,
      metadata: { title: document.title },
    });
    await ShareLink.deleteMany({ documentId: document._id });
    await destroyStoredFile(document).catch(() => {
      console.log('Cloudinary delete warning: file not found or already deleted');
    });
    await document.deleteOne();
    await releaseStorage(req.user.id, document.fileSize || 0);

    return res.status(200).json({ message: 'Document deleted successfully' });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/documents/dashboard/expiring-soon
exports.getExpiringSoon = async (req, res) => {
  try {
    const today = new Date();
    const reminderDate = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
    const documents = await Document.find({
      userId: req.user.id,
      expiryDate: { $ne: null, $gte: today, $lte: reminderDate },
    })
      .sort({ expiryDate: 1 })
      .lean();
    return res.status(200).json({ documents: documents.map(sanitizeDocument) });
  } catch (error) {
    return handleError(res, error);
  }
};

async function storageUsedBytes(userId) {
  const [result] = await Document.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(userId) } },
    { $group: { _id: null, total: { $sum: '$fileSize' } } },
  ]);
  return result ? result.total : 0;
}

// GET /api/documents/dashboard/storage-usage
exports.getStorageUsage = async (req, res) => {
  try {
    const storageUsed = await storageUsedBytes(req.user.id);
    return res.status(200).json({
      storageUsed,
      storageLimit: STORAGE_LIMIT,
      percentageUsed: ((storageUsed / STORAGE_LIMIT) * 100).toFixed(2),
      storageUsedMB: (storageUsed / (1024 * 1024)).toFixed(2),
      storageLimitMB: (STORAGE_LIMIT / (1024 * 1024)).toFixed(2),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/documents/dashboard/stats
exports.getDashboardStats = async (req, res) => {
  try {
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const ownerId = new mongoose.Types.ObjectId(req.user.id);

    const [totalDocuments, expiringSoon, storageUsed, activeShareResult] = await Promise.all([
      Document.countDocuments({ userId: req.user.id }),
      Document.countDocuments({
        userId: req.user.id,
        expiryDate: { $ne: null, $gte: now, $lte: in30Days },
      }),
      storageUsedBytes(req.user.id),
      ShareLink.aggregate([
        { $match: { expiresAt: { $gt: now } } },
        {
          $lookup: {
            from: 'documents',
            localField: 'documentId',
            foreignField: '_id',
            as: 'document',
          },
        },
        { $unwind: '$document' },
        { $match: { 'document.userId': ownerId } },
        { $count: 'count' },
      ]),
    ]);

    return res.status(200).json({
      totalDocuments,
      expiringSoon,
      activeShareLinks: activeShareResult.length ? activeShareResult[0].count : 0,
      storageUsed,
      storageLimit: STORAGE_LIMIT,
      storageUsedMB: Number((storageUsed / (1024 * 1024)).toFixed(2)),
      storageLimitMB: Number((STORAGE_LIMIT / (1024 * 1024)).toFixed(2)),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/documents/dashboard/activity-logs
exports.getActivityLogs = async (req, res) => {
  try {
    const logs = await ActivityLog.find({ userId: req.user.id })
      .populate('documentId', 'title category')
      .sort({ timestamp: -1 })
      .limit(50)
      .lean();
    return res.status(200).json({ logs });
  } catch (error) {
    return handleError(res, error);
  }
};

// POST /api/documents/upload-zip
exports.uploadZip = async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No zip file uploaded' });
    }
    const category = parseCategory(req.body.category);
    const tags = parseTags(req.body.tags);
    const expiryDate = parseExpiryDate(req.body.expiryDate);
    getMasterKey(); // fail closed before importing anything

    let zip;
    try {
      zip = new AdmZip(req.file.buffer);
    } catch {
      return res.status(400).json({ message: 'Invalid ZIP file' });
    }

    const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
    if (entries.length === 0) {
      return res.status(400).json({ message: 'No files found in the zip' });
    }
    if (entries.length > MAX_ZIP_ENTRIES) {
      return res.status(400).json({ message: `ZIP contains too many files (max ${MAX_ZIP_ENTRIES})` });
    }

    // Zip-bomb guard using declared uncompressed sizes before extraction.
    const declaredTotal = entries.reduce(
      (sum, entry) => sum + (entry.header && entry.header.size ? entry.header.size : 0),
      0
    );
    if (declaredTotal > MAX_ZIP_UNCOMPRESSED) {
      return res.status(413).json({ message: 'ZIP uncompressed size exceeds 100MB' });
    }

    const created = [];
    const createdDocuments = [];
    const skipped = [];
    let extractedTotal = 0;

    for (const entry of entries) {
      const fileName = entry.entryName.split('/').pop();
      if (!/\.(pdf|jpg|jpeg|png)$/i.test(fileName)) {
        skipped.push({ name: fileName, reason: 'Only PDF, JPG, and PNG files are allowed' });
        continue;
      }
      if (created.length >= MAX_ZIP_FILES) {
        skipped.push({ name: fileName, reason: `Import limit of ${MAX_ZIP_FILES} files reached` });
        continue;
      }
      if (entry.header && entry.header.size > MAX_FILE_SIZE) {
        skipped.push({ name: fileName, reason: 'File too large (max 20MB)' });
        continue;
      }

      let reserved = 0;
      try {
        const buffer = entry.getData();
        extractedTotal += buffer.length;
        if (extractedTotal > MAX_ZIP_UNCOMPRESSED) {
          skipped.push({ name: fileName, reason: 'ZIP uncompressed size exceeds 100MB' });
          continue;
        }
        validateDocumentFile({ buffer, originalName: fileName });

        if (!(await reserveStorage(req.user.id, buffer.length))) {
          skipped.push({ name: fileName, reason: 'Storage limit exceeded (1GB)' });
          continue;
        }
        reserved = buffer.length;

        const document = await storeEncryptedDocument({
          userId: req.user.id,
          title: parseTitle(null, fileName),
          category,
          tags,
          expiryDate,
          buffer,
          originalName: fileName,
        });
        reserved = 0;
        await logActivity(req.user.id, document._id, 'upload', {
          req,
          metadata: { integrity: 'sealed', source: 'zip', fileSize: document.fileSize },
        });
        created.push(fileName);
        createdDocuments.push(sanitizeDocument(document));
      } catch (error) {
        if (reserved) await releaseStorage(req.user.id, reserved).catch(() => {});
        skipped.push({
          name: fileName,
          reason: error instanceof FileValidationError ? error.message : 'Upload failed',
        });
      }
    }

    if (created.length === 0) {
      return res.status(400).json({
        message: 'No valid PDF/JPG/PNG files could be imported from the zip',
        created,
        skipped,
      });
    }
    return res.status(201).json({
      message: `${created.length} document(s) imported`,
      created,
      documents: createdDocuments,
      skipped,
    });
  } catch (error) {
    return handleError(res, error);
  }
};
