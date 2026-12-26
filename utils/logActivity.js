'use strict';

const ActivityLog = require('../models/ActivityLog');

/**
 * Backward-compatible activity logger.
 *   logActivity(userId, documentId, action)
 *   logActivity(userId, documentId, action, { req, metadata })
 * documentId may be null (e.g. login events). Logging failures never fail
 * the main operation.
 */
const logActivity = async (userId, documentId, action, options = {}) => {
  try {
    const { req, metadata } = options || {};
    const entry = { userId, documentId: documentId || null, action };
    if (metadata && typeof metadata === 'object') entry.metadata = metadata;
    if (req) {
      entry.ipAddress = req.ip || null;
      const userAgent = req.headers && req.headers['user-agent'];
      entry.userAgent = userAgent ? String(userAgent).slice(0, 300) : null;
    }
    await ActivityLog.create(entry);
  } catch (error) {
    console.error('Activity log failed:', error.message);
  }
};

module.exports = logActivity;
