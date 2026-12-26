# Cachet - Backend

The REST API for **Cachet**, a secure digital document vault. Built with Node.js and Express, this handles authentication, encrypted document storage, sharing, and activity tracking.

Frontend repository: [cachet-frontend](https://github.com/zahrabatoolmns-skech/cachet-frontend)

## Features

- JWT-based authentication (email/password + Google Sign-In), 7-day sessions
- **Server-side AES-256-GCM encryption for new uploads**: each document gets a random per-document data key, wrapped with the `DOCUMENT_ENCRYPTION_KEY` master key. Only ciphertext is stored in Cloudinary (raw file, random public id), and the stored SHA-256 of the plaintext plus GCM tags are verified before any content is served. Tampering fails closed.
- Document content is only ever served through authenticated/proxied endpoints (`GET /api/documents/:id/content`, `POST /api/share/content`); storage URLs and key material never appear in API responses.
- Upload validation: extension + MIME type + magic bytes must agree (PDF/JPG/PNG), 20MB per file, 1GB per-user quota reserved atomically.
- Bulk ZIP import: max 50 valid files, 20MB each, 100MB total uncompressed, each file validated and encrypted, invalid files skipped and reported.
- Time-limited share links (1h / 24h / 7d / 30d) with optional password. Only the SHA-256 hash of each token is stored. Recipients exchange the link (and password) for a 5-minute content token; revocation takes effect immediately. Repeated wrong passwords lock the link for 15 minutes.
- Activity logging: upload, view, share, share access, failed share passwords, revoke, download, delete, metadata updates, logins, and expiry reminders.
- Dashboard stats endpoint with accurate totals (including active share links).
- Expiry reminders by email, sent by node-cron locally or the Vercel Cron endpoint in production. A document is marked reminded only after the email succeeds.
- Security hardening: Helmet, rate limiting, MongoDB operator sanitization.

### Legacy documents

Documents uploaded before encryption was introduced are stored as plaintext in Cloudinary. They remain readable through the same content endpoints, but API responses report them honestly as `integrity: { status: "legacy" }`; new uploads report `status: "sealed"`. Re-uploading a legacy document seals it.

### One-time database migration

Older deployments have a non-sparse unique index on `sharelinks.token`. New links store only `tokenHash` (with `token: null`), so that old index must be dropped once or the second new link will fail with a duplicate-key error. In MongoDB Atlas / mongosh:

```js
db.sharelinks.dropIndex('token_1')
```

Mongoose then builds the sparse unique indexes on `token` (legacy links) and `tokenHash` (new links) automatically. Existing legacy share links keep working through a fallback lookup.

### Encryption key warning

`DOCUMENT_ENCRYPTION_KEY` wraps every document key. **If it is lost or changed, encrypted documents cannot be recovered.** Generate it once, store it in your hosting provider's environment settings, and back it up in a password manager. Uploads fail closed (HTTP 503) while the key is missing or invalid; there is no plaintext fallback. Key rotation is not implemented yet.

## Tech Stack

- **Runtime**: Node.js + Express
- **Database**: MongoDB + Mongoose
- **Auth**: JWT + bcrypt, Google OAuth token verification
- **File storage**: Cloudinary (ciphertext only, via server-side upload)
- **Email**: Nodemailer
- **Scheduled jobs**: node-cron locally, Vercel Cron (`/api/cron/expiry-check`) in production
- **Security**: Helmet, express-rate-limit, AES-256-GCM envelope encryption

## Getting Started

### Prerequisites

- Node.js 18+
- MongoDB instance (local or [MongoDB Atlas](https://www.mongodb.com/atlas))
- [Cloudinary](https://cloudinary.com) account
- Google OAuth Client ID ([Google Cloud Console](https://console.cloud.google.com))

### Installation

```bash
git clone https://github.com/zahrabatoolmns-sketch/cachet-backend.git
cd cachet-backend
npm install
cp .env.example .env   # then fill in every value
```

Generate the encryption master key and cron secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Set `FRONTEND_URL` without a trailing slash (for example `https://cachet-frontend.vercel.app`); share and password-reset URLs are normalized either way.

### Run locally

```bash
npm run dev
```

Server runs on `http://localhost:5000`.

### Tests

```bash
npm test
```

Pure-utility tests (crypto round-trip/tamper detection, URL normalization, share-token hashing and duration whitelist, file magic-byte validation, response sanitization) run on Node's built-in test runner.

## API Overview

| Route | Description |
|---|---|
| `POST /api/auth/signup` | Create account |
| `POST /api/auth/login` | Email/password login |
| `POST /api/auth/google-token` | Google Sign-In |
| `POST /api/auth/forgot-password` | Request password reset |
| `POST /api/auth/reset-password/:token` | Reset password |
| `GET /api/documents` | List documents (search/filter/sort), sanitized |
| `POST /api/documents/upload` | Upload a document (encrypted) |
| `POST /api/documents/upload-zip` | Bulk import via ZIP (encrypted) |
| `GET /api/documents/:id` | Document metadata + integrity status |
| `GET /api/documents/:id/content?download=1` | Decrypted content (owner only) |
| `PUT /api/documents/:id` | Update title/category/tags/expiryDate |
| `DELETE /api/documents/:id` | Delete document and its share links |
| `GET /api/documents/dashboard/stats` | Totals, expiring soon, active shares, storage |
| `GET /api/documents/dashboard/expiring-soon` | Documents expiring within 30 days |
| `GET /api/documents/dashboard/storage-usage` | Storage usage |
| `GET /api/documents/dashboard/activity-logs` | Recent activity |
| `POST /api/share/create/:documentId` | Create a share link (`expiresInHours`: 1, 24, 168 or 720) |
| `GET /api/share/mine` | Owner's active share links |
| `GET /api/share/document/:documentId` | Share links for one document (sanitized) |
| `DELETE /api/share/:linkId` | Revoke a share link |
| `POST /api/share/access/:token` | Public: verify link/password, returns metadata + 5-minute `contentToken` |
| `POST /api/share/content` | Public: exchange `contentToken` for decrypted content |
| `GET`/`POST /api/cron/expiry-check` | Expiry reminders (Bearer `CRON_SECRET`) |
| `PUT /api/users/profile` | Update profile / avatar |
| `PUT /api/users/password` | Change password |

Share access responses: `404` invalid/revoked, `410` expired, `401 { requiresPassword: true }` password needed, `401 { requiresPassword: true, incorrectPassword: true }` wrong password, `429` temporarily locked after repeated failures.
