'use strict';

const crypto = require('crypto');
const cloudinary = require('../config/cloudinary');
const streamifier = require('streamifier');
const { decryptDocument, IntegrityError } = require('./documentCrypto');

/**
 * Uploads ciphertext (never plaintext) to Cloudinary as a raw file under a
 * random, unguessable public id. The returned URL is stored server-side only
 * and is never included in API responses.
 */
function ciphertextUploadOptions() {
  return {
    folder: 'digital-locker/encrypted',
    resource_type: 'raw',
    // Cloudinary blocks the .bin extension for security reasons. The bytes
    // are still AES-GCM ciphertext; .txt is only the allowed raw container
    // extension and the URL is never exposed through the API.
    public_id: `${crypto.randomUUID()}.txt`,
    format: 'txt',
    overwrite: false,
    unique_filename: false,
  };
}

function uploadCiphertext(ciphertext) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      ciphertextUploadOptions(),
      (error, result) => (error ? reject(error) : resolve(result))
    );
    streamifier.createReadStream(ciphertext).pipe(stream);
  });
}

async function destroyStoredFile(document) {
  const publicId = document.cloudinaryPublicId || legacyPublicId(document.fileUrl);
  if (!publicId) return;
  await cloudinary.uploader.destroy(publicId, {
    resource_type: document.cloudinaryResourceType || 'image',
    invalidate: true,
  });
}

function legacyPublicId(fileUrl) {
  if (!fileUrl) return null;
  try {
    const pathname = new URL(fileUrl).pathname;
    const parts = pathname.split('/').filter(Boolean);
    const uploadIndex = parts.indexOf('upload');
    if (uploadIndex === -1) return null;
    let rest = parts.slice(uploadIndex + 1);
    // Drop a leading version segment such as v1712345678.
    if (rest.length > 1 && /^v\d+$/.test(rest[0])) rest = rest.slice(1);
    if (rest.length === 0) return null;
    const joined = rest.join('/');
    return joined.replace(/\.[^/.]+$/, '');
  } catch {
    return null;
  }
}

async function fetchStoredBytes(document) {
  if (!document.fileUrl) {
    throw new IntegrityError('Stored document content is unavailable');
  }
  const response = await fetch(document.fileUrl);
  if (!response.ok) {
    throw new IntegrityError('Stored document content could not be retrieved');
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Returns verified plaintext for encrypted documents (GCM + SHA-256 checked
 * before anything is served) and the stored bytes for legacy plaintext
 * documents, which remain readable but are reported as legacy/unsealed.
 */
async function getDocumentPlaintext(document) {
  const stored = await fetchStoredBytes(document);
  if (!document.encrypted) {
    return stored;
  }
  return decryptDocument({
    ciphertext: stored,
    wrappedDataKey: document.wrappedDataKey,
    keyWrapIv: document.keyWrapIv,
    keyWrapAuthTag: document.keyWrapAuthTag,
    encryptionIv: document.encryptionIv,
    encryptionAuthTag: document.encryptionAuthTag,
    plaintextSha256: document.plaintextSha256,
  });
}

const EXTENSION_BY_MIME = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
};

function safeFilename(document) {
  const title = String(document.title || 'document')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
    .slice(0, 120) || 'document';
  const extension = EXTENSION_BY_MIME[String(document.fileType || '').toLowerCase()];
  if (extension && !title.toLowerCase().endsWith(extension) &&
      !(extension === '.jpg' && title.toLowerCase().endsWith('.jpeg'))) {
    return `${title}${extension}`;
  }
  return title;
}

/** Streams decrypted bytes with private, no-store cache headers. */
function sendDocumentContent(res, document, plaintext, download) {
  const filename = safeFilename(document);
  res.set({
    'Content-Type': document.fileType || 'application/octet-stream',
    'Content-Length': plaintext.length,
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  return res.status(200).send(plaintext);
}

module.exports = {
  ciphertextUploadOptions,
  uploadCiphertext,
  destroyStoredFile,
  getDocumentPlaintext,
  sendDocumentContent,
  safeFilename,
};
