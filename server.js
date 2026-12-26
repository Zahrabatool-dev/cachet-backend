'use strict';

const dotenv = require('dotenv');
dotenv.config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const connectDB = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const documentRoutes = require('./routes/documentRoutes');
const shareRoutes = require('./routes/shareRoutes');
const userRoutes = require('./routes/userRoutes');
const { startExpiryCron, checkExpiringDocuments } = require('./cron/expiryChecker');
const { isAuthorizedCronRequest } = require('./utils/cronAuth');

const app = express();

// Behind Vercel's proxy; required so express-rate-limit does not throw a
// ValidationError on the X-Forwarded-For header.
app.set('trust proxy', 1);

const allowedOrigins = [
  'http://localhost:3000',
  'https://cachet-frontend.vercel.app',
];
if (process.env.FRONTEND_URL) {
  allowedOrigins.push(process.env.FRONTEND_URL.replace(/\/+$/, ''));
}

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  optionsSuccessStatus: 200,
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  })
);

// Strip MongoDB operator keys ($..., dotted keys) from incoming input.
const sanitizeInput = (obj) => {
  if (obj && typeof obj === 'object') {
    for (const key of Object.keys(obj)) {
      if (key.startsWith('$') || key.includes('.')) {
        delete obj[key];
      } else if (typeof obj[key] === 'object') {
        sanitizeInput(obj[key]);
      }
    }
  }
};

app.use((req, res, next) => {
  sanitizeInput(req.body);
  sanitizeInput(req.params);
  sanitizeInput(req.query);
  next();
});

// Vercel Cron target (see vercel.json). Registered before the general rate
// limiter; protected by a timing-safe CRON_SECRET bearer check.
const cronExpiryHandler = async (req, res) => {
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
app.get('/api/cron/expiry-check', cronExpiryHandler);
app.post('/api/cron/expiry-check', cronExpiryHandler);

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { message: 'Too many requests, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(generalLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { message: 'Too many login attempts, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Serverless invocations must wait for MongoDB before route handlers run.
// Without this, Mongoose buffers operations and they fail after 10 seconds
// whenever a cold function receives a request before connecting.
const ensureDatabaseConnection = async (req, res, next) => {
  try {
    await connectDB();
    return next();
  } catch (error) {
    console.error('Database unavailable:', error.message);
    return res.status(503).json({
      message: 'Database temporarily unavailable. Please try again shortly.',
    });
  }
};
app.use('/api', ensureDatabaseConnection);

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/share', shareRoutes);
app.use('/api/users', userRoutes);

app.get('/', (req, res) => {
  res.send('Cachet API is running');
});

// Connect eagerly except under tests, where importing the app must not touch
// a real database. connectDB caches, so serverless reuse is safe.
if (process.env.NODE_ENV !== 'test') {
  connectDB().catch((error) => {
    console.error('Initial MongoDB connection failed:', error.message);
  });
}

// Only listen when run directly (local / traditional hosting). On Vercel,
// @vercel/node invokes the exported app as a serverless function, and the
// platform cron replaces node-cron.
if (require.main === module && process.env.VERCEL !== '1') {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    startExpiryCron();
  });
}

module.exports = app;
