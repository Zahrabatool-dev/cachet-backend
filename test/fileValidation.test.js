'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectFileType, validateDocumentFile, FileValidationError } = require('../utils/fileValidation');
const { sanitizeDocument } = require('../utils/documentSerializer');

const pdf = Buffer.from('%PDF-1.4\n dummy');
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

test('detectFileType reads magic bytes', () => {
  assert.equal(detectFileType(pdf), 'pdf');
  assert.equal(detectFileType(jpeg), 'jpeg');
  assert.equal(detectFileType(png), 'png');
  assert.equal(detectFileType(Buffer.from('MZ executable')), null);
  assert.equal(detectFileType(Buffer.alloc(0)), null);
});

test('validateDocumentFile requires extension, MIME and magic bytes to agree', () => {
  assert.equal(
    validateDocumentFile({ buffer: pdf, originalName: 'a.pdf', mimeType: 'application/pdf' }).mimeType,
    'application/pdf'
  );
  assert.equal(
    validateDocumentFile({ buffer: jpeg, originalName: 'a.JPG', mimeType: 'image/jpeg' }).type,
    'jpeg'
  );
  // ZIP entries have no MIME type: extension + magic bytes still enforced.
  assert.equal(validateDocumentFile({ buffer: png, originalName: 'a.png' }).type, 'png');

  assert.throws(
    () => validateDocumentFile({ buffer: pdf, originalName: 'a.png', mimeType: 'image/png' }),
    FileValidationError
  );
  assert.throws(
    () => validateDocumentFile({ buffer: pdf, originalName: 'a.pdf', mimeType: 'image/png' }),
    FileValidationError
  );
  assert.throws(
    () => validateDocumentFile({ buffer: Buffer.from('not a pdf'), originalName: 'a.pdf', mimeType: 'application/pdf' }),
    FileValidationError
  );
});

test('sanitizeDocument never exposes fileUrl or encryption material', () => {
  const sealed = sanitizeDocument({
    _id: 'doc1',
    userId: 'user1',
    title: 'Degree',
    category: 'education',
    fileUrl: 'https://res.cloudinary.com/secret/ciphertext.bin',
    fileType: 'application/pdf',
    fileSize: 123,
    tags: ['research-test'],
    expiryDate: null,
    encrypted: true,
    encryptionAlgorithm: 'aes-256-gcm',
    encryptionIv: 'iv',
    encryptionAuthTag: 'tag',
    wrappedDataKey: 'wrapped',
    keyWrapIv: 'wrap-iv',
    keyWrapAuthTag: 'wrap-tag',
    plaintextSha256: 'abcdef0123456789',
  });
  const serialized = JSON.stringify(sealed);
  assert.equal(sealed.fileUrl, undefined);
  assert.ok(!serialized.includes('cloudinary'));
  assert.ok(!serialized.includes('wrapped'));
  assert.equal(sealed.integrity.status, 'sealed');
  assert.equal(sealed.integrity.sha256Fingerprint, 'abcdef012345');

  const legacy = sanitizeDocument({ _id: 'doc2', title: 'Old', encrypted: false });
  assert.equal(legacy.integrity.status, 'legacy');
  assert.equal(legacy.integrity.algorithm, null);
});
