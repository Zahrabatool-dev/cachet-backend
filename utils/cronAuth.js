'use strict';

const crypto = require('crypto');

/** Timing-safe check of `Authorization: Bearer <CRON_SECRET>`. */
function isAuthorizedCronRequest(req, env = process.env) {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = (req.headers && req.headers.authorization) || '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const provided = Buffer.from(String(header));
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

module.exports = { isAuthorizedCronRequest };
