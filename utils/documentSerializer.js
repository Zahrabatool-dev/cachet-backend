'use strict';

/**
 * The only shape in which a document may leave the API. It deliberately
 * excludes fileUrl and every encryption field (IVs, auth tags, wrapped key),
 * and reports integrity honestly: documents uploaded before encryption was
 * introduced are "legacy" (plaintext at rest, unsealed), new ones "sealed".
 */
function integrityInfo(document) {
  if (document && document.encrypted) {
    return {
      status: 'sealed',
      algorithm: document.encryptionAlgorithm || 'aes-256-gcm',
      sha256Fingerprint: document.plaintextSha256
        ? String(document.plaintextSha256).slice(0, 12)
        : null,
    };
  }
  return { status: 'legacy', algorithm: null, sha256Fingerprint: null };
}

function sanitizeDocument(document) {
  if (!document) return null;
  const doc = typeof document.toObject === 'function' ? document.toObject() : document;
  return {
    _id: doc._id,
    id: doc._id,
    userId: doc.userId,
    title: doc.title,
    category: doc.category,
    fileType: doc.fileType,
    fileSize: doc.fileSize,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    expiryDate: doc.expiryDate || null,
    reminderSent: Boolean(doc.reminderSent),
    integrity: integrityInfo(doc),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

module.exports = { sanitizeDocument, integrityInfo };
