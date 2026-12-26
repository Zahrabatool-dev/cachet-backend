'use strict';

// Standalone Vercel function form of the expiry cron. Note vercel.json
// currently routes every path to server.js, which exposes the same
// protected endpoint at /api/cron/expiry-check.
const connectDB = require('../../config/db');
const { checkExpiringDocuments } = require('../../cron/expiryChecker');
const { isAuthorizedCronRequest } = require('../../utils/cronAuth');

module.exports = async (req, res) => {
  if (!process.env.CRON_SECRET) {
    return res.status(503).json({ message: 'CRON_SECRET is not configured' });
  }
  if (!isAuthorizedCronRequest(req)) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  try {
    await connectDB();
    const summary = await checkExpiringDocuments();
    return res.status(200).json({ message: 'Expiry check completed', ...summary });
  } catch (error) {
    console.error('Cron expiry check failed:', error.message);
    return res.status(500).json({ message: 'Expiry check failed' });
  }
};
