'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const protect = require('../middleware/authMiddleware');
const shareController = require('../controllers/shareController');

// Public recipient endpoints get their own limiter (per-link password
// lockout in the controller is the second layer).
const publicShareLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { message: 'Too many share-link attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Owner routes. /mine and /document/:documentId before /:linkId.
router.post('/create/:documentId', protect, shareController.createShareLink);
router.get('/mine', protect, shareController.getMyShareLinks);
router.get('/document/:documentId', protect, shareController.getShareLinksForDocument);
router.delete('/:linkId', protect, shareController.revokeShareLink);

// Public recipient routes (no login required).
router.post('/access/:token', publicShareLimiter, shareController.accessSharedDocument);
router.post('/content', publicShareLimiter, shareController.getSharedContent);

module.exports = router;
