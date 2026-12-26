'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ciphertextUploadOptions } = require('../utils/documentContent');

test('ciphertext uploads avoid Cloudinary-blocked bin extension', () => {
  const options = ciphertextUploadOptions();
  assert.equal(options.resource_type, 'raw');
  assert.equal(options.format, 'txt');
  assert.match(options.public_id, /^[0-9a-f-]{36}\.txt$/);
});
