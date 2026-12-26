'use strict';

/** Removes trailing slashes so joining never produces a double slash. */
function normalizeBaseUrl(value, fallback = 'http://localhost:3000') {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, '');
}

function buildUrl(base, path) {
  const normalizedBase = normalizeBaseUrl(base);
  const normalizedPath = String(path || '').replace(/^\/+/, '');
  return normalizedPath ? `${normalizedBase}/${normalizedPath}` : normalizedBase;
}

function frontendUrl(path, env = process.env) {
  return buildUrl(normalizeBaseUrl(env.FRONTEND_URL), path);
}

module.exports = { normalizeBaseUrl, buildUrl, frontendUrl };
