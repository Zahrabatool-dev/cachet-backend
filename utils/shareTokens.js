'use strict';

const crypto = require('crypto');

const ALLOWED_SHARE_DURATIONS_HOURS = Object.freeze([1, 24, 168, 720]);
const DEFAULT_SHARE_DURATION_HOURS = 24;

function hashShareToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateShareToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Returns the validated duration in hours, the default when omitted, or null
 * when the requested duration is not on the whitelist.
 */
function validateShareDuration(value) {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_SHARE_DURATION_HOURS;
  }
  const hours = Number(value);
  if (!Number.isInteger(hours) || !ALLOWED_SHARE_DURATIONS_HOURS.includes(hours)) {
    return null;
  }
  return hours;
}

module.exports = {
  ALLOWED_SHARE_DURATIONS_HOURS,
  DEFAULT_SHARE_DURATION_HOURS,
  hashShareToken,
  generateShareToken,
  validateShareDuration,
};
