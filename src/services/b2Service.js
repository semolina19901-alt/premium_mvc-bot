'use strict';

require('dotenv').config({ override: true });

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');

// ── Backblaze B2 (native API — no AWS SDK, no S3 signing) ─────────────────────
// Uploads go through b2_get_upload_url; private downloads use
// b2_get_download_authorization to mint short-lived, file-scoped URLs.

const AUTHORIZE_URL = 'https://api.backblazeb2.com/b2api/v2/b2_authorize_account';

const KEY_ID      = (process.env.B2_KEY_ID || '').trim();
const APP_KEY     = (process.env.B2_APPLICATION_KEY || '').trim();
const BUCKET_NAME = (process.env.B2_BUCKET || '').trim();
const PUBLIC_BASE = (process.env.B2_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

const PREFIX = 'videos/';

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.wmv',
  '.flv', '.mpeg', '.mpg', '.3gp', '.3g2', '.ts', '.m2ts',
]);

let auth = null;            // { accountId, authorizationToken, apiUrl, downloadUrl, bucketId, bucketName }
let authExpiresAt = 0;
let uploadAuth = null;      // { uploadUrl, authorizationToken }
let uploadAuthExpiresAt = 0;

function isConfigured() {
  return Boolean(KEY_ID && APP_KEY && BUCKET_NAME);
}

function isVideoMime(mimeType) {
  return String(mimeType || '').toLowerCase().startsWith('video/');
}

function isVideoFileName(fileName) {
  return VIDEO_EXTENSIONS.has(path.extname(String(fileName || '')).toLowerCase());
}

function isVideoFile({ mimeType, fileName } = {}) {
  return isVideoMime(mimeType) || isVideoFileName(fileName);
}

function guessExtension(fileName, mimeType) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext) return ext;
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('quicktime')) return '.mov';
  if (m.includes('webm')) return '.webm';
  if (m.includes('matroska')) return '.mkv';
  if (m.includes('x-msvideo')) return '.avi';
  return '.mp4';
}

function buildObjectKey(fileName, mimeType) {
  const stamp = Date.now();
  const id    = crypto.randomBytes(10).toString('hex');
  return `${PREFIX}${stamp}-${id}${guessExtension(fileName, mimeType)}`;
}

function encodeObjectPath(key) {
  return String(key).split('/').map(encodeURIComponent).join('/');
}

async function readError(res) {
  try { return (await res.text()).slice(0, 200); } catch (_e) { return ''; }
}

async function authorize(force = false) {
  if (!isConfigured()) throw new Error('B2 is not configured (B2_BUCKET / B2_KEY_ID / B2_APPLICATION_KEY)');
  if (!force && auth && Date.now() < authExpiresAt) return auth;

  const basic = Buffer.from(`${KEY_ID}:${APP_KEY}`).toString('base64');
  const res = await fetch(AUTHORIZE_URL, { headers: { Authorization: `Basic ${basic}` } });
  if (!res.ok) throw new Error(`B2 authorize failed: HTTP ${res.status} ${await readError(res)}`);

  const data = await res.json();
  const bucketName = BUCKET_NAME || data?.allowed?.bucketName || '';
  let bucketId = data?.allowed?.bucketId || null;

  if (!bucketId) {
    bucketId = await listBucketId(data.apiUrl, data.accountId, data.authorizationToken, bucketName);
  }

  auth = {
    accountId: data.accountId,
    authorizationToken: data.authorizationToken,
    apiUrl: data.apiUrl,
    downloadUrl: data.downloadUrl,
    bucketId,
    bucketName,
  };
  authExpiresAt = Date.now() + 20 * 60 * 60 * 1000;
  return auth;
}

async function listBucketId(apiUrl, accountId, token, bucketName) {
  const res = await fetch(`${apiUrl}/b2api/v2/b2_list_buckets`, {
    method: 'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify(bucketName ? { accountId, bucketName } : { accountId }),
  });
  if (!res.ok) throw new Error(`B2 list_buckets failed: HTTP ${res.status} ${await readError(res)}`);

  const data = await res.json();
  const buckets = Array.isArray(data.buckets) ? data.buckets : [];
  const found = buckets.find((b) => b.bucketName === bucketName) || buckets[0];
  if (!found) throw new Error(`B2 bucket not found: ${bucketName || '(unset)'}`);
  return found.bucketId;
}

async function getUploadAuth(force = false) {
  const a = await authorize();
  if (!force && uploadAuth && Date.now() < uploadAuthExpiresAt) return uploadAuth;

  const res = await fetch(`${a.apiUrl}/b2api/v2/b2_get_upload_url`, {
    method: 'POST',
    headers: { Authorization: a.authorizationToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bucketId: a.bucketId }),
  });

  if (!res.ok) {
    if (res.status === 401 && !force) { auth = null; return getUploadAuth(true); }
    throw new Error(`B2 get_upload_url failed: HTTP ${res.status} ${await readError(res)}`);
  }

  const data = await res.json();
  uploadAuth = { uploadUrl: data.uploadUrl, authorizationToken: data.authorizationToken };
  uploadAuthExpiresAt = Date.now() + 20 * 60 * 60 * 1000;
  return uploadAuth;
}

/**
 * Upload a file to B2.
 * @returns {Promise<{key: string, fileId: string, fileName: string, fileSize: number}>}
 */
async function uploadBuffer(buffer, { key, contentType } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new Error('uploadBuffer expects a Buffer');
  const finalKey = key || buildObjectKey();
  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const up = await getUploadAuth(attempt > 0);
      const res = await fetch(up.uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: up.authorizationToken,
          'X-Bz-File-Name': encodeObjectPath(finalKey),
          'Content-Type': contentType || 'application/octet-stream',
          'X-Bz-Content-Sha1': sha1,
          'Content-Length': String(buffer.length),
        },
        body: buffer,
      });

      if (res.ok) {
        const data = await res.json();
        return {
          key: finalKey,
          fileId: data.fileId,
          fileName: data.fileName || finalKey,
          fileSize: buffer.length,
        };
      }

      lastErr = new Error(`B2 upload failed: HTTP ${res.status} ${await readError(res)}`);
      // Upload URLs / auth tokens expire — force a fresh one and retry.
      if (res.status === 401 || res.status === 503) { uploadAuthExpiresAt = 0; continue; }
      throw lastErr;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) { uploadAuthExpiresAt = 0; continue; }
      throw err;
    }
  }
  throw lastErr || new Error('B2 upload failed');
}

/**
 * Upload a file from disk without buffering it in memory.
 * The caller streams the request body to a temp file while hashing the SHA1,
 * so multi-hundred-MB videos never sit in the Node heap.
 * @returns {Promise<{key: string, fileId: string, fileName: string, fileSize: number}>}
 */
async function uploadFileStream(filePath, { key, contentType, sha1, size } = {}) {
  const finalKey = key || buildObjectKey();
  const byteLength = Number(size) || fs.statSync(filePath).size;

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const up = await getUploadAuth(attempt > 0);
      const res = await fetch(up.uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: up.authorizationToken,
          'X-Bz-File-Name': encodeObjectPath(finalKey),
          'Content-Type': contentType || 'application/octet-stream',
          'X-Bz-Content-Sha1': sha1 || 'do_not_verify',
          'Content-Length': String(byteLength),
        },
        body: fs.createReadStream(filePath),
        duplex: 'half',
      });

      if (res.ok) {
        const data = await res.json();
        return {
          key: finalKey,
          fileId: data.fileId,
          fileName: data.fileName || finalKey,
          fileSize: byteLength,
        };
      }

      lastErr = new Error(`B2 upload failed: HTTP ${res.status} ${await readError(res)}`);
      if (res.status === 401 || res.status === 503) { uploadAuthExpiresAt = 0; continue; }
      throw lastErr;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) { uploadAuthExpiresAt = 0; continue; }
      throw err;
    }
  }
  throw lastErr || new Error('B2 upload failed');
}

/**
 * Build a download URL for a stored object.
 * Uses the public base URL when the bucket is public, otherwise mints a
 * short-lived signed URL (valid for the whole `videos/` prefix).
 */
async function getDownloadUrl(key, validSeconds = 3600) {
  if (PUBLIC_BASE) return `${PUBLIC_BASE}/${encodeObjectPath(key)}`;

  const a = await authorize();
  const res = await fetch(`${a.apiUrl}/b2api/v2/b2_get_download_authorization`, {
    method: 'POST',
    headers: { Authorization: a.authorizationToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bucketId: a.bucketId,
      fileNamePrefix: PREFIX,
      validDurationInSeconds: Math.min(Math.max(Number(validSeconds) || 3600, 60), 604800),
    }),
  });

  if (!res.ok) {
    if (res.status === 401) { auth = null; return getDownloadUrl(key, validSeconds); }
    throw new Error(`B2 download auth failed: HTTP ${res.status} ${await readError(res)}`);
  }

  const data = await res.json();
  return `${a.downloadUrl}/file/${a.bucketName}/${encodeObjectPath(key)}?Authorization=${data.authorizationToken}`;
}

/**
 * Mint a prefix-scoped download authorization. A single token is valid for
 * every object under `videos/`, so a whole gallery needs one call rather than
 * one per file.
 * @returns {Promise<{downloadUrl: string, bucketName: string, token: string|null, public: boolean}>}
 */
async function getDownloadAuth(validSeconds = 6 * 60 * 60) {
  const seconds = Math.min(Math.max(Number(validSeconds) || 21600, 60), 604800);
  if (PUBLIC_BASE) return { downloadUrl: PUBLIC_BASE, bucketName: '', token: null, public: true };

  const a = await authorize();
  const res = await fetch(`${a.apiUrl}/b2api/v2/b2_get_download_authorization`, {
    method: 'POST',
    headers: { Authorization: a.authorizationToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bucketId: a.bucketId,
      fileNamePrefix: PREFIX,
      validDurationInSeconds: seconds,
    }),
  });

  if (!res.ok) {
    if (res.status === 401) { auth = null; return getDownloadAuth(validSeconds); }
    throw new Error(`B2 download auth failed: HTTP ${res.status} ${await readError(res)}`);
  }

  const data = await res.json();
  return { downloadUrl: a.downloadUrl, bucketName: a.bucketName, token: data.authorizationToken, public: false };
}

function downloadUrlFor(authInfo, key) {
  const encoded = encodeObjectPath(key);
  if (!authInfo || authInfo.public) return `${(authInfo && authInfo.downloadUrl) || PUBLIC_BASE}/${encoded}`;
  return `${authInfo.downloadUrl}/file/${authInfo.bucketName}/${encoded}?Authorization=${authInfo.token}`;
}

/** Resolve signed URLs for many keys using a single download authorization. */
async function getDownloadUrls(keys, validSeconds = 6 * 60 * 60) {
  const list = Array.isArray(keys) ? keys.filter(Boolean) : [];
  const map = {};
  if (!list.length) return map;
  const authInfo = await getDownloadAuth(validSeconds);
  for (const key of list) map[key] = downloadUrlFor(authInfo, key);
  return map;
}

async function deleteFileVersion(fileName, fileId) {
  if (!isConfigured() || !fileName || !fileId) return false;
  try {
    const a = await authorize();
    const res = await fetch(`${a.apiUrl}/b2api/v2/b2_delete_file_version`, {
      method: 'POST',
      headers: { Authorization: a.authorizationToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, fileId }),
    });
    if (!res.ok) {
      if (res.status === 401) { auth = null; return deleteFileVersion(fileName, fileId); }
      console.warn(`[b2] delete failed: HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[b2] delete error:', err.message);
    return false;
  }
}

module.exports = {
  BUCKET_NAME,
  PREFIX,
  isConfigured,
  isVideoMime,
  isVideoFileName,
  isVideoFile,
  guessExtension,
  buildObjectKey,
  uploadBuffer,
  uploadFileStream,
  getDownloadUrl,
  getDownloadAuth,
  getDownloadUrls,
  deleteFileVersion,
};
