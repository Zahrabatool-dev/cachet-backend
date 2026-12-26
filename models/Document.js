const mongoose = require('mongoose');

const documentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    category: {
      type: String,
      enum: ['identity', 'education', 'financial', 'medical', 'legal', 'other'],
      default: 'other',
    },
    // Internal storage URL only (ciphertext for new documents). This field
    // must never be included in API responses; see documentSerializer.
    fileUrl: {
      type: String,
      required: true,
    },
    cloudinaryPublicId: { type: String, default: null },
    cloudinaryResourceType: { type: String, default: null },
    fileType: { type: String }, // MIME type, e.g. application/pdf
    fileSize: { type: Number }, // plaintext size in bytes
    tags: { type: [String], default: [] },
    expiryDate: { type: Date, default: null },
    reminderSent: { type: Boolean, default: false },
    reminderSentAt: { type: Date, default: null },

    // Encryption / tamper-evidence (new uploads only). Legacy documents have
    // encrypted=false and are reported as legacy/unsealed, never as sealed.
    encrypted: { type: Boolean, default: false },
    encryptionVersion: { type: Number, default: null },
    encryptionAlgorithm: { type: String, default: null },
    encryptionIv: { type: String, default: null },
    encryptionAuthTag: { type: String, default: null },
    wrappedDataKey: { type: String, default: null },
    keyWrapIv: { type: String, default: null },
    keyWrapAuthTag: { type: String, default: null },
    plaintextSha256: { type: String, default: null },
  },
  { timestamps: true }
);

documentSchema.index({ title: 'text' });
documentSchema.index({ userId: 1, category: 1 });
documentSchema.index({ userId: 1, expiryDate: 1 });
documentSchema.index({ expiryDate: 1, reminderSent: 1 });

module.exports = mongoose.model('Document', documentSchema);
