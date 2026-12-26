'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  parseMasterKey,
  encryptDocument,
  decryptDocument,
  sha256Hex,
  EncryptionConfigError,
  IntegrityError,
} = require('../utils/documentCrypto');

const masterKey = crypto.randomBytes(32);

test('parseMasterKey accepts 64-char hex and base64 32-byte keys', () => {
  assert.equal(parseMasterKey(masterKey.toString('hex')).length, 32);
  assert.equal(parseMasterKey(masterKey.toString('base64')).length, 32);
  assert.deepEqual(parseMasterKey(masterKey.toString('hex')), masterKey);
});

test('parseMasterKey fails closed on missing or invalid keys', () => {
  for (const bad of [undefined, null, '', 'short', 'zz'.repeat(32), Buffer.alloc(16).toString('base64')]) {
    assert.throws(() => parseMasterKey(bad), EncryptionConfigError);
  }
});

test('encrypt/decrypt round-trip preserves plaintext and hash', () => {
  const plaintext = Buffer.from('%PDF-1.4 dummy research document');
  const encrypted = encryptDocument(plaintext, masterKey);
  assert.notDeepEqual(encrypted.ciphertext, plaintext);
  assert.equal(encrypted.plaintextSha256, sha256Hex(plaintext));
  assert.equal(encrypted.encryptionAlgorithm, 'aes-256-gcm');
  const decrypted = decryptDocument(encrypted, masterKey);
  assert.deepEqual(decrypted, plaintext);
});

test('each document gets a fresh data key and IV', () => {
  const plaintext = Buffer.from('same content');
  const a = encryptDocument(plaintext, masterKey);
  const b = encryptDocument(plaintext, masterKey);
  assert.notEqual(a.wrappedDataKey, b.wrappedDataKey);
  assert.notEqual(a.encryptionIv, b.encryptionIv);
  assert.notDeepEqual(a.ciphertext, b.ciphertext);
});

test('tampered ciphertext fails integrity verification', () => {
  const encrypted = encryptDocument(Buffer.from('secret document'), masterKey);
  const tampered = Buffer.from(encrypted.ciphertext);
  tampered[0] ^= 0xff;
  assert.throws(
    () => decryptDocument({ ...encrypted, ciphertext: tampered }, masterKey),
    IntegrityError
  );
});

test('tampered wrapped key and wrong master key fail', () => {
  const encrypted = encryptDocument(Buffer.from('secret document'), masterKey);
  const badWrapped = Buffer.from(encrypted.wrappedDataKey, 'base64');
  badWrapped[0] ^= 0xff;
  assert.throws(
    () => decryptDocument({ ...encrypted, wrappedDataKey: badWrapped.toString('base64') }, masterKey),
    IntegrityError
  );
  assert.throws(() => decryptDocument(encrypted, crypto.randomBytes(32)), IntegrityError);
});

test('mismatched stored SHA-256 fails even with valid GCM tags', () => {
  const encrypted = encryptDocument(Buffer.from('secret document'), masterKey);
  assert.throws(
    () => decryptDocument({ ...encrypted, plaintextSha256: sha256Hex(Buffer.from('other')) }, masterKey),
    IntegrityError
  );
});
