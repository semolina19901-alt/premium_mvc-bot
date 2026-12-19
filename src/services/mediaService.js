const Media = require('../models/Media');
const { enqueueDeliver } = require('./queue');
const b2 = require('./b2Service');

const BOT_KEY = String(
  process.env.CURRENT_BOT_KEY || (process.env.BOT_TOKEN || '').split(':')[0] || 'default'
).trim();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry(fn, maxRetries = 5) {
  let retries = 0;
  while (retries < maxRetries) {
    try {
      return await fn();
    } catch (err) {
      if (err.response && err.response.error_code === 429 && err.response.parameters && err.response.parameters.retry_after) {
        const retryAfter = err.response.parameters.retry_after * 1000;
        console.log(`[withRetry] Got 429, waiting ${retryAfter}ms...`);
        await sleep(retryAfter);
        retries++;
      } else {
        throw err;
      }
    }
  }
  throw new Error(`Max retries (${maxRetries}) exceeded`);
}

function isSkippableTelegramError(err) {
  const description = String(err?.description || err?.response?.description || err?.message || '').toLowerCase();
  return (
    description.includes('bot was blocked by the user') ||
    description.includes('user is deactivated') ||
    description.includes('chat not found') ||
    description.includes('forbidden: bot was blocked') ||
    description.includes('have no rights to send a message')
  );
}

function isBadFileIdentifierError(err) {
  const desc = String(err?.description || err?.response?.description || err?.message || '').toLowerCase();
  const code = Number(err?.error_code ?? err?.response?.error_code ?? 0);
  return (
    (code === 400 && (
      desc.includes('wrong file identifier') ||
      desc.includes('file_id is invalid') ||
      desc.includes('file not found')
    ))
  );
}

function unwrapQueueResult(v) {
  if (v instanceof Error) throw v;
  if (Array.isArray(v)) {
    const err = v.find((x) => x instanceof Error);
    if (err) throw err;
  }
  return v;
}

function extractFileIdFromSentMessage(msg) {
  if (!msg) return null;
  if (msg.video && msg.video.file_id) return msg.video.file_id;
  if (msg.document && msg.document.file_id) return msg.document.file_id;
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    return msg.photo[msg.photo.length - 1].file_id;
  }
  if (msg.animation && msg.animation.file_id) return msg.animation.file_id;
  return null;
}

function sendByKind(telegram, chatId, source, kind, extra) {
  if (kind === 'photo')          return telegram.sendPhoto(chatId, source, extra);
  if (kind === 'document')       return telegram.sendDocument(chatId, source, { disable_content_type_detection: false, ...extra });
  if (kind === 'animation')      return telegram.sendAnimation(chatId, source, extra);
  return telegram.sendVideo(chatId, source, { supports_streaming: true, ...extra });
}

async function cacheFileId(rowId, fileId) {
  if (!rowId || !fileId) return;
  try {
    await Media.updateOne(
      { _id: rowId },
      { $set: { [`bot_file_ids.${BOT_KEY}`]: fileId, last_seen_at: new Date() } }
    );
  } catch (err) {
    console.error('[delivery] cache file_id error:', err.message);
  }
}

async function clearFileId(rowId) {
  try {
    await Media.updateOne({ _id: rowId }, { $unset: { [`bot_file_ids.${BOT_KEY}`]: '' } });
  } catch (_e) { /* ignore */ }
}

/**
 * Fast path — replay the Telegram file_id captured from a previous send.
 */
async function hotSendMedia(telegram, chatId, row, replyToMessageId) {
  const fid = row && row.bot_file_ids ? row.bot_file_ids[BOT_KEY] : null;
  if (!fid) return { ok: false, reason: 'no_file_id' };

  const kind = row && row.metadata && typeof row.metadata.kind === 'string'
    ? row.metadata.kind.toLowerCase()
    : 'video';
  const extra = replyToMessageId ? { reply_to_message_id: replyToMessageId } : {};

  try {
    unwrapQueueResult(await enqueueDeliver(async () => {
      await withRetry(async () => {
        await sendByKind(telegram, chatId, fid, kind, extra);
      });
    }));
    return { ok: true, via: `hot_send_${kind}` };
  } catch (err) {
    if (isSkippableTelegramError(err)) {
      return { ok: false, reason: 'chat_skippable', error: err, skippable: true };
    }
    if (isBadFileIdentifierError(err)) {
      // Stale cache — drop it so the next attempt falls back to B2.
      await clearFileId(row && row._id);
      return { ok: false, reason: 'bad_file_id', error: err };
    }
    return { ok: false, reason: 'hot_send_failed', error: err };
  }
}

/**
 * Origin path — stream the object straight out of Backblaze B2 via a
 * short-lived signed URL, then cache the resulting Telegram file_id.
 */
async function sendFromB2(telegram, chatId, row, replyToMessageId) {
  const key = row && row.b2_key;
  if (!key) return { ok: false, reason: 'no_b2_key' };

  let url;
  try {
    url = await b2.getDownloadUrl(key, 6 * 60 * 60);
  } catch (err) {
    console.error('[delivery] b2 url error:', err.message);
    return { ok: false, reason: 'b2_url_failed', error: err };
  }

  const kind = row && row.metadata && typeof row.metadata.kind === 'string'
    ? row.metadata.kind.toLowerCase()
    : 'video';
  const extra = replyToMessageId ? { reply_to_message_id: replyToMessageId } : {};

  try {
    const sent = unwrapQueueResult(await enqueueDeliver(async () => {
      let msg;
      await withRetry(async () => {
        msg = await sendByKind(telegram, chatId, url, kind, extra);
      });
      return msg;
    }));

    const extracted = extractFileIdFromSentMessage(sent);
    await cacheFileId(row._id, extracted);
    return { ok: true, via: 'b2', fileId: extracted || null };
  } catch (err) {
    if (isSkippableTelegramError(err)) {
      return { ok: false, reason: 'chat_skippable', error: err, skippable: true };
    }
    return { ok: false, reason: 'b2_send_failed', error: err };
  }
}

async function deliverMedia(telegram, chatId, count, { excludeIds = [] } = {}) {
  const delivered = [];
  const usedIds = new Set(excludeIds.map((id) => id.toString()));
  let shouldAbortChat = false;

  while (delivered.length < count && !shouldAbortChat) {
    const filter = { _id: { $nin: Array.from(usedIds) } };
    const available = await Media.countDocuments(filter);
    if (available === 0) break;

    const needed = count - delivered.length;
    const sampleSize = Math.min(Math.max(needed * 40, needed + 80), available);
    const candidates = await Media.aggregate([{ $match: filter }, { $sample: { size: sampleSize } }]);
    if (!candidates.length) break;

    for (const item of candidates) {
      const itemId = item._id.toString();
      if (usedIds.has(itemId)) continue;

      let sentOk = false;
      let skippableHit = false;

      let res = await hotSendMedia(telegram, chatId, item);
      if (res.ok) sentOk = true;
      else if (res.skippable) skippableHit = true;

      if (!sentOk && !skippableHit) {
        res = await sendFromB2(telegram, chatId, item);
        if (res.ok) sentOk = true;
        else if (res.skippable) skippableHit = true;
      }

      if (skippableHit) {
        usedIds.add(itemId);
        shouldAbortChat = true;
        break;
      }

      usedIds.add(itemId);
      if (sentOk) {
        delivered.push(item);
        if (delivered.length === count) break;
      }
    }
  }

  return delivered;
}

module.exports = { deliverMedia, withRetry, BOT_KEY, hotSendMedia, sendFromB2 };
