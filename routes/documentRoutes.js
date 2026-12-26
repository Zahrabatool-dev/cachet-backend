'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const protect = require('../middleware/authMiddleware');
const upload = require('../config/multer');
const { uploadZipFile } = require('../config/multer');
const documentController = require('../controllers/documentController');

function withUploadErrorHandling(multerMiddleware, maxSizeMessage) {
  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ message: maxSizeMessage });
      }
      return res.status(400).json({ message: err.message || 'Upload failed' });
    });
  };
}

router.post(
  '/upload',
  protect,
  withUploadErrorHandling(upload.single('file'), 'File is too large. Max size is 20MB.'),
  documentController.uploadDocument
);
router.post(
  '/upload-zip',
  protect,
  withUploadErrorHandling(uploadZipFile.single('zipFile'), 'ZIP file is too large. Max size is 50MB.'),
  documentController.uploadZip
);

// Dashboard routes must be registered before /:id.
router.get('/dashboard/stats', protect, documentController.getDashboardStats);
router.get('/dashboard/expiring-soon', protect, documentController.getExpiringSoon);
router.get('/dashboard/storage-usage', protect, documentController.getStorageUsage);
router.get('/dashboard/activity-logs', protect, documentController.getActivityLogs);

router.get('/', protect, documentController.getDocuments);
router.get('/:id/content', protect, documentController.getDocumentContent);
router.get('/:id', protect, documentController.getDocumentById);
router.put('/:id', protect, documentController.updateDocument);
router.delete('/:id', protect, documentController.deleteDocument);

module.exports = router;
