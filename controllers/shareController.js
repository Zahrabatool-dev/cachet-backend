'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const ShareLink = require('../models/ShareLink');
const Document = require('../models/Document');
const logActivity = require('../utils/logActivity');
const { sanitizeDocument } = require('../utils/documentSerializer');
const { frontendUrl } = require('../utils/urls');
const {
  generateShareToken,
  hashShareToken,
  validateShareDuration,
  ALLOWED_SHARE_DURATIONS_HOURS,
} = require('../utils/shareTokens');
const { getDocumentPlaintext, sendDocumentContent } = require('../utils/documentContent');

const MAX_FAILED_PASSWORD_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const CONTENT_TOKEN_TTL_SECONDS = 5 * 60;

/** Owner-facing shape: never includes token, tokenHash or password hash. */
function sanitizeShareLink(link, document) {
  const doc = document || (link.documentId && link.documentId.title ? link.documentId : null);
  return {
    _id: link._id,
    id: link._id,
    documentId: doc ? doc._id : link.documentId,
    documentTitle: doc ? doc.title : null,
    expiresAt: link.expiresAt,
    accessCount: link.accessCount || 0,
    hasPassword: Boolean(link.password),
    lastAccessedAt: link.lastAccessedAt || null,
    createdAt: link.createdAt,
  };
}

async function findShareLinkByToken(token) {
  if (!token || typeof token !== 'string' || token.length > 256) return null;
  const byHash = await ShareLink.findOne({ tokenHash: hashShareToken(token) }).populate('documentId');
  if (byHash) return byHash;
  // Legacy links created before token hashing stored the raw token.
  return ShareLink.findOne({ token }).populate('documentId');
}

function handleError(res, error) {
  const status = error.statusCode || 500;
  if (status >= 500 && !error.statusCode) console.error(error);
  return res.status(status).json({ message: error.message || 'Server error' });
}

// POST /api/share/create/:documentId
exports.createShareLink = async (req, res) => {
  try {
    const { documentId } = req.params;
    const { expiresInHours, password } = req.body || {};

    if (!mongoose.isValidObjectId(documentId)) {
      return res.status(404).json({ message: 'Document not found' });
    }
    const document = await Document.findOne({ _id: documentId, userId: req.user.id });
    if (!document) return res.status(404).json({ message: 'Document not found' });

    const durationHours = validateShareDuration(expiresInHours);
    if (durationHours === null) {
      return res.status(400).json({
        message: `expiresInHours must be one of: ${ALLOWED_SHARE_DURATIONS_HOURS.join(', ')}`,
      });
    }
    if (password !== undefined && password !== null && password !== '') {
      if (typeof password !== 'string' || password.length < 4 || password.length > 128) {
        return res.status(400).json({ message: 'Share password must be 4-128 characters' });
      }
    }

    const token = generateShareToken();
    const expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000);
    const hashedPassword = password ? await bcrypt.hash(password, 10) : null;

    const shareLink = await ShareLink.create({
      documentId,
      token: null,
      tokenHash: hashShareToken(token),
      password: hashedPassword,
      expiresAt,
    });

    await logActivity(req.user.id, documentId, 'share', {
      req,
      metadata: { shareLinkId: String(shareLink._id), expiresAt, hasPassword: Boolean(password) },
    });

    return res.status(201).json({
      message: 'Share link created successfully',
      shareUrl: frontendUrl(`/share/${token}`),
      expiresAt,
      hasPassword: Boolean(password),
      shareLink: sanitizeShareLink(shareLink, document),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/share/mine — owner's active links across all documents
exports.getMyShareLinks = async (req, res) => {
  try {
    const documents = await Document.find({ userId: req.user.id }).select('_id title').lean();
    const titleById = new Map(documents.map((doc) => [String(doc._id), doc]));
    const links = await ShareLink.find({
      documentId: { $in: documents.map((doc) => doc._id) },
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      shareLinks: links.map((link) =>
        sanitizeShareLink(link, titleById.get(String(link.documentId)))
      ),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// GET /api/share/document/:documentId
exports.getShareLinksForDocument = async (req, res) => {
  try {
    const { documentId } = req.params;
    if (!mongoose.isValidObjectId(documentId)) {
      return res.status(404).json({ message: 'Document not found' });
    }
    const document = await Document.findOne({ _id: documentId, userId: req.user.id });
    if (!document) return res.status(404).json({ message: 'Document not found' });

    const links = await ShareLink.find({ documentId }).sort({ createdAt: -1 }).lean();
    return res.status(200).json({
      shareLinks: links.map((link) => sanitizeShareLink(link, document)),
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// POST /api/share/access/:token (public)
exports.accessSharedDocument = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body || {};

    const shareLink = await findShareLinkByToken(token);
    if (!shareLink || !shareLink.documentId) {
      return res.status(404).json({ message: 'Invalid or revoked link' });
    }
    if (new Date() > shareLink.expiresAt) {
      return res.status(410).json({ message: 'This link has expired' });
    }

    const document = shareLink.documentId;
    const ownerId = document.userId;

    if (shareLink.lockedUntil && shareLink.lockedUntil > new Date()) {
      const retryAfterSeconds = Math.ceil((shareLink.lockedUntil - Date.now()) / 1000);
      return res.status(429).json({
        message: 'Too many incorrect password attempts. Try again later.',
        requiresPassword: true,
        locked: true,
        retryAfterSeconds,
      });
    }

    if (shareLink.password) {
      if (!password) {
        return res.status(401).json({ message: 'Password required', requiresPassword: true });
      }
      const isMatch =
        typeof password === 'string' && (await bcrypt.compare(password, shareLink.password));
      if (!isMatch) {
        shareLink.failedPasswordAttempts = (shareLink.failedPasswordAttempts || 0) + 1;
        if (shareLink.failedPasswordAttempts >= MAX_FAILED_PASSWORD_ATTEMPTS) {
          shareLink.lockedUntil = new Date(Date.now() + LOCKOUT_MS);
        }
        await shareLink.save();
        await logActivity(ownerId, document._id, 'share_password_failed', {
          req,
          metadata: {
            shareLinkId: String(shareLink._id),
            failedPasswordAttempts: shareLink.failedPasswordAttempts,
          },
        });
        return res.status(401).json({
          message: 'Incorrect password',
          requiresPassword: true,
          incorrectPassword: true,
        });
      }
    }

    if (!process.env.JWT_SECRET) {
      return res.status(503).json({ message: 'Server authentication is not configured' });
    }

    shareLink.accessCount = (shareLink.accessCount || 0) + 1;
    shareLink.failedPasswordAttempts = 0;
    shareLink.lockedUntil = null;
    shareLink.lastAccessedAt = new Date();
    await shareLink.save();

    await logActivity(ownerId, document._id, 'share_access', {
      req,
      metadata: { shareLinkId: String(shareLink._id) },
    });

    const contentToken = jwt.sign(
      {
        purpose: 'share-content',
        shareLinkId: String(shareLink._id),
        documentId: String(document._id),
      },
      process.env.JWT_SECRET,
      { expiresIn: CONTENT_TOKEN_TTL_SECONDS }
    );

    return res.status(200).json({
      document: sanitizeDocument(document),
      contentToken,
      contentTokenExpiresIn: CONTENT_TOKEN_TTL_SECONDS,
      expiresAt: shareLink.expiresAt,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// POST /api/share/content (public, requires a short-lived content token)
exports.getSharedContent = async (req, res) => {
  try {
    const { contentToken, download } = req.body || {};
    if (!contentToken || typeof contentToken !== 'string') {
      return res.status(401).json({ message: 'Content token required' });
    }
    if (!process.env.JWT_SECRET) {
      return res.status(503).json({ message: 'Server authentication is not configured' });
    }

    let decoded;
    try {
      decoded = jwt.verify(contentToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ message: 'Content token is invalid or expired' });
    }
    if (decoded.purpose !== 'share-content' || !decoded.shareLinkId || !decoded.documentId) {
      return res.status(401).json({ message: 'Content token is invalid' });
    }

    // Re-check the link so revocation takes effect immediately, even for a
    // content token issued moments earlier.
    const shareLink = await ShareLink.findById(decoded.shareLinkId).populate('documentId');
    if (!shareLink || !shareLink.documentId ||
        String(shareLink.documentId._id) !== String(decoded.documentId)) {
      return res.status(404).json({ message: 'Invalid or revoked link' });
    }
    if (new Date() > shareLink.expiresAt) {
      return res.status(410).json({ message: 'This link has expired' });
    }

    const document = shareLink.documentId;
    const plaintext = await getDocumentPlaintext(document);
    if (download === true) {
      await logActivity(document.userId, document._id, 'download', {
        req,
        metadata: { shareLinkId: String(shareLink._id), viaShareLink: true },
      });
    }
    return sendDocumentContent(res, document, plaintext, download === true);
  } catch (error) {
    return handleError(res, error);
  }
};

// DELETE /api/share/:linkId
exports.revokeShareLink = async (req, res) => {
  try {
    const { linkId } = req.params;
    if (!mongoose.isValidObjectId(linkId)) {
      return res.status(404).json({ message: 'Share link not found' });
    }
    const shareLink = await ShareLink.findById(linkId).populate('documentId');
    if (!shareLink || !shareLink.documentId) {
      return res.status(404).json({ message: 'Share link not found' });
    }
    if (String(shareLink.documentId.userId) !== String(req.user.id)) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    // Log before deletion so the revoke event survives the link.
    await logActivity(req.user.id, shareLink.documentId._id, 'revoke', {
      req,
      metadata: {
        shareLinkId: String(shareLink._id),
        accessCount: shareLink.accessCount || 0,
        expiresAt: shareLink.expiresAt,
      },
    });
    await shareLink.deleteOne();

    return res.status(200).json({ message: 'Share link revoked successfully' });
  } catch (error) {
    return handleError(res, error);
  }
};
