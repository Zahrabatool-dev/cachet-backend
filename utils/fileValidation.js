'use strict';

const path = require('path');

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20MB per document
const STORAGE_LIMIT = 1024 * 1024 * 1024; // 1GB per user

const TYPES = {
  pdf: { mimeType: 'application/pdf', extensions: ['.pdf'] },
  jpeg: { mimeType: 'image/jpeg', extensions: ['.jpg', '.jpeg'] },
  png: { mimeType: 'image/png', extensions: ['.png'] },
};

const MIME_TO_TYPE = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/png': 'png',
};

/** Detects the real file type from magic bytes, ignoring client claims. */
function detectFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // PDF: "%PDF-"
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length >= pngSignature.length && pngSignature.every((byte, i) => buffer[i] === byte)) {
    return 'png';
  }
  return null;
}

class FileValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FileValidationError';
    this.statusCode = 400;
  }
}

/**
 * Extension, declared MIME type and magic bytes must all agree. When
 * `mimeType` is omitted (ZIP entries carry no MIME type), extension and
 * magic bytes must agree.
 */
function validateDocumentFile({ buffer, originalName, mimeType }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new FileValidationError('File is empty');
  }
  if (buffer.length > MAX_FILE_SIZE) {
    throw new FileValidationError('File is too large. Max size is 20MB.');
  }

  const extension = path.extname(String(originalName || '')).toLowerCase();
  const detected = detectFileType(buffer);
  if (!detected) {
    throw new FileValidationError('Only PDF, JPG, and PNG files are allowed');
  }
  if (!TYPES[detected].extensions.includes(extension)) {
    throw new FileValidationError('File extension does not match its contents');
  }
  if (mimeType !== undefined && mimeType !== null && mimeType !== '') {
    const declared = MIME_TO_TYPE[String(mimeType).toLowerCase().split(';')[0].trim()];
    if (declared !== detected) {
      throw new FileValidationError('File type does not match its contents');
    }
  }

  return { type: detected, extension, mimeType: TYPES[detected].mimeType };
}

module.exports = {
  MAX_FILE_SIZE,
  STORAGE_LIMIT,
  detectFileType,
  validateDocumentFile,
  FileValidationError,
};
