'use strict';

// Memory storage only: files are validated (extension + MIME + magic bytes)
// and encrypted in the controller before anything reaches Cloudinary.
const multer = require('multer');
const { MAX_FILE_SIZE } = require('../utils/fileValidation');

const allowedMimeTypes = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
const allowedExtensions = /\.(pdf|jpg|jpeg|png)$/i;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    const mimeOk = allowedMimeTypes.includes(String(file.mimetype || '').toLowerCase());
    const extOk = allowedExtensions.test(file.originalname || '');
    if (mimeOk && extOk) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, JPG, and PNG files are allowed'), false);
    }
  },
});

// ZIP import: 50MB compressed cap; uncompressed limits are enforced while
// extracting (max 50 files, 20MB each, 100MB total uncompressed).
const uploadZipFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (/\.zip$/i.test(file.originalname || '')) {
      cb(null, true);
    } else {
      cb(new Error('Only ZIP files are allowed'), false);
    }
  },
});

module.exports = upload;
module.exports.uploadZipFile = uploadZipFile;
