const mongoose = require('mongoose');

const shareLinkSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: true,
    },
    // Legacy links stored the raw token. New links store only tokenHash
    // (SHA-256 of the token); the raw token is shown to the owner once.
    token: { type: String, default: null },
    tokenHash: { type: String, default: null },
    password: { type: String, default: null }, // bcrypt hash, never returned
    expiresAt: { type: Date, required: true },
    accessCount: { type: Number, default: 0 },
    failedPasswordAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lastAccessedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

shareLinkSchema.index({ tokenHash: 1 }, { unique: true, sparse: true });
shareLinkSchema.index({ token: 1 }, { unique: true, sparse: true });
shareLinkSchema.index({ documentId: 1, expiresAt: 1 });

module.exports = mongoose.model('ShareLink', shareLinkSchema);
