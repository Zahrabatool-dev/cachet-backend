'use strict';

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const ENCRYPTION_VERSION = 1;
const DOCUMENT_AAD = Buffer.from('cachet-document-v1', 'utf8');
const KEY_WRAP_AAD = Buffer.from('cachet-document-key-wrap-v1', 'utf8');

class EncryptionConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EncryptionConfigError';
    this.code = 'DOCUMENT_ENCRYPTION_KEY_INVALID';
    this.statusCode = 503;
  }
}

class IntegrityError extends Error {
  constructor(message = 'Document integrity verification failed') {
    super(message);
    this.name = 'IntegrityError';
    this.code = 'DOCUMENT_INTEGRITY_FAILED';
    this.statusCode = 500;
  }
}

/**
 * Accepts a 64-character hex string or a base64 string decoding to exactly
 * 32 bytes. Anything else fails closed: uploads must never silently fall
 * back to plaintext storage.
 */
function parseMasterKey(value) {
  if (Buffer.isBuffer(value)) {
    if (value.length !== 32) {
      throw new EncryptionConfigError(
        'DOCUMENT_ENCRYPTION_KEY must decode to exactly 32 bytes.'
      );
    }
    return Buffer.from(value);
  }

  if (typeof value !== 'string' || !value.trim()) {
    throw new EncryptionConfigError(
      'DOCUMENT_ENCRYPTION_KEY is not configured. Generate one with: ' +
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    );
  }

  const trimmed = value.trim();
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'hex');
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    // Buffer.from(..., 'base64') is permissive, so verify the round-trip to
    // reject malformed values instead of silently truncating them.
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')) {
      key = decoded;
    }
  }

  if (!key || key.length !== 32) {
    throw new EncryptionConfigError(
      'DOCUMENT_ENCRYPTION_KEY must be 64 hex characters or base64 decoding to exactly 32 bytes.'
    );
  }
  return key;
}

function getMasterKey(env = process.env) {
  return parseMasterKey(env.DOCUMENT_ENCRYPTION_KEY);
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function encryptWithKey(plaintext, key, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

function decryptWithKey(ciphertext, key, iv, authTag, aad) {
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const toBase64 = (buffer) => buffer.toString('base64');
const fromBase64 = (value, field) => {
  if (typeof value !== 'string' || !value) {
    throw new IntegrityError(`Document is missing encryption field: ${field}`);
  }
  return Buffer.from(value, 'base64');
};

/**
 * Encrypts one document with a fresh per-document data key. The data key is
 * wrapped (encrypted) with the server master key; only wrapped key material
 * is returned for storage, and it must never be sent to API clients.
 */
function encryptDocument(plaintext, masterKey = getMasterKey()) {
  if (!Buffer.isBuffer(plaintext)) {
    throw new TypeError('encryptDocument expects a Buffer');
  }
  const key = parseMasterKey(masterKey);
  const dataKey = crypto.randomBytes(32);
  try {
    const encrypted = encryptWithKey(plaintext, dataKey, DOCUMENT_AAD);
    const wrapped = encryptWithKey(dataKey, key, KEY_WRAP_AAD);
    return {
      ciphertext: encrypted.ciphertext,
      plaintextSha256: sha256Hex(plaintext),
      encryptionVersion: ENCRYPTION_VERSION,
      encryptionAlgorithm: ALGORITHM,
      encryptionIv: toBase64(encrypted.iv),
      encryptionAuthTag: toBase64(encrypted.authTag),
      wrappedDataKey: toBase64(wrapped.ciphertext),
      keyWrapIv: toBase64(wrapped.iv),
      keyWrapAuthTag: toBase64(wrapped.authTag),
    };
  } finally {
    dataKey.fill(0);
  }
}

/**
 * Decrypts and verifies a document. Both the GCM authentication tags and the
 * stored SHA-256 of the plaintext must verify; any tampering throws
 * IntegrityError and no plaintext is returned.
 */
function decryptDocument(record, masterKey = getMasterKey()) {
  if (!record || !Buffer.isBuffer(record.ciphertext)) {
    throw new IntegrityError('Encrypted document content is unavailable');
  }
  const key = parseMasterKey(masterKey);

  let dataKey;
  try {
    dataKey = decryptWithKey(
      fromBase64(record.wrappedDataKey, 'wrappedDataKey'),
      key,
      fromBase64(record.keyWrapIv, 'keyWrapIv'),
      fromBase64(record.keyWrapAuthTag, 'keyWrapAuthTag'),
      KEY_WRAP_AAD
    );
  } catch (error) {
    if (error instanceof IntegrityError) throw error;
    throw new IntegrityError('Document key unwrap failed; content may be tampered or the master key changed');
  }

  if (dataKey.length !== 32) {
    dataKey.fill(0);
    throw new IntegrityError('Document key unwrap produced an invalid key');
  }

  let plaintext;
  try {
    plaintext = decryptWithKey(
      record.ciphertext,
      dataKey,
      fromBase64(record.encryptionIv, 'encryptionIv'),
      fromBase64(record.encryptionAuthTag, 'encryptionAuthTag'),
      DOCUMENT_AAD
    );
  } catch (error) {
    if (error instanceof IntegrityError) throw error;
    throw new IntegrityError();
  } finally {
    dataKey.fill(0);
  }

  if (
    typeof record.plaintextSha256 !== 'string' ||
    sha256Hex(plaintext) !== record.plaintextSha256.toLowerCase()
  ) {
    throw new IntegrityError('Document SHA-256 verification failed');
  }

  return plaintext;
}

module.exports = {
  ALGORITHM,
  ENCRYPTION_VERSION,
  EncryptionConfigError,
  IntegrityError,
  parseMasterKey,
  getMasterKey,
  sha256Hex,
  encryptDocument,
  decryptDocument,
};
