const mongoose = require('mongoose');

const ACTIONS = [
  'upload',
  'view',
  'share',
  'delete',
  'download',
  'login',
  'revoke',
  'share_access',
  'share_password_failed',
  'metadata_update',
  'expiry_reminder',
];

const activityLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    // Optional: login events are not tied to a document, and logs must
    // survive document deletion.
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      default: null,
    },
    action: {
      type: String,
      enum: ACTIONS,
      required: true,
    },
    metadata: { type: mongoose.Schema.Types.Mixed, default: undefined },
    ipAddress: { type: String, default: null },
    userAgent: { type: String, default: null, maxlength: 300 },
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

activityLogSchema.index({ userId: 1, timestamp: -1 });
activityLogSchema.index({ documentId: 1, timestamp: -1 });

activityLogSchema.statics.ACTIONS = ACTIONS;

module.exports = mongoose.model('ActivityLog', activityLogSchema);
