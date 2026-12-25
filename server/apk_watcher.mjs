// Zaurbek.kz — Automatic APK Delivery Watcher (zero external deps, Node 22+)
// Polls https://zaurbek.kz/download/version.json and sends any newly updated APK
// straight to TELEGRAM_ADMIN_CHAT_ID via TELEGRAM_BOT_TOKEN already in container env.
// Usage (cron every 5 min on VPS):
//   docker exec zaurbek-api node /app/data/apk_watcher.mjs
// Optional flags:
//   --dry-run   Check manifest & print pending uploads without sending to Telegram.
//   --init      Record current hashes as already sent without uploading.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';

try { dns.setDefaultResultOrder('ipv4first'); } catch {}

const BASE_URL = (process.env.APK_BASE_URL || 'https://zaurbek.kz/download').replace(/\/+$/, '');
const DATA_DIR = process.env.APK_DATA_DIR || (fs.existsSync('/app/data') ? '/app/data' : './data');
const STATE_FILE = path.join(DATA_DIR, 'sent_apks.json');
const LOCK_FILE = path.join(DATA_DIR, '.apk_watcher.lock');
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
const DRY_RUN = process.argv.includes('--dry-run');
const INIT_ONLY = process.argv.includes('--init');

function fmtErr(err) {
  const c = err?.cause;
  const extra = c ? ` (cause: ${c.code || ''} ${c.message || c})`.trim() : '';
  return `${err?.message || err}${extra ? ' ' + extra : ''}`;
}

async function fetchRetry(url, opts, label, tries = 2) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fetch(url, opts);
    } catch (err) {
      lastErr = err;
      if (i < tries) {
        console.warn(`[apk-watcher] Retry ${label} (${i}/${tries}): ${fmtErr(err)}`);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
  }
  throw new Error(`${label}: ${fmtErr(lastErr)}`);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function acquireLock() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(LOCK_FILE)) {
      const ageMs = Date.now() - fs.statSync(LOCK_FILE).mtimeMs;
      if (ageMs < 4 * 60 * 1000) {
        return false;
      }
      fs.unlinkSync(LOCK_FILE);
    }
    fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try { fs.unlinkSync(LOCK_FILE); } catch {}
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function main() {
  if (!DRY_RUN && !INIT_ONLY && (!TOKEN || !CHAT_ID)) {
    console.error('[apk-watcher] Missing TELEGRAM_BOT_TOKEN or TELEGRAM_ADMIN_CHAT_ID in env');
    process.exit(1);
  }
  if (!acquireLock()) {
    console.log('[apk-watcher] Another instance is running, skipping.');
    return;
  }

  try {
    const manifestUrl = `${BASE_URL}/version.json?t=${Date.now()}`;
    const mRes = await fetchRetry(manifestUrl, { signal: AbortSignal.timeout(20000) }, 'manifest');
    if (!mRes.ok) {
      throw new Error(`version.json HTTP ${mRes.status}`);
    }
    const manifest = await mRes.json();
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    const state = readState();
    let sentCount = 0;

    for (const item of files) {
      const name = String(item?.name || '').trim();
      const expectedHash = String(item?.sha256 || '').trim().toLowerCase();
      if (!name || !/^[a-zA-Z0-9._-]+$/.test(name) || !/^[0-9a-f]{64}$/.test(expectedHash)) {
        continue;
      }
      if (state[name]?.sha256 === expectedHash) {
        continue;
      }

      if (INIT_ONLY) {
        state[name] = { sha256: expectedHash, initializedAt: new Date().toISOString() };
        writeState(state);
        console.log(`[apk-watcher] INIT ${name} -> ${expectedHash.slice(0, 12)}`);
        continue;
      }

      const fileUrl = `${BASE_URL}/${encodeURIComponent(name)}?v=${expectedHash.slice(0, 12)}`;
      if (DRY_RUN) {
        console.log(`[apk-watcher] WOULD SEND ${name} (${fileUrl}) hash=${expectedHash.slice(0, 12)}`);
        continue;
      }

      try {
        const fRes = await fetchRetry(fileUrl, { signal: AbortSignal.timeout(60000) }, `download:${name}`);
        if (!fRes.ok) {
          console.error(`[apk-watcher] Fetch failed ${name}: HTTP ${fRes.status}`);
          continue;
        }
        const arrBuf = await fRes.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        const actualHash = sha256Hex(buf);
        if (actualHash !== expectedHash) {
          // CDN may still be updating right after a push; retry next cron tick.
          console.warn(`[apk-watcher] Hash mismatch for ${name}: got ${actualHash.slice(0, 12)} expected ${expectedHash.slice(0, 12)} (will retry)`);
          continue;
        }

        const sizeMb = (buf.length / (1024 * 1024)).toFixed(2);
        const caption = `${item.caption || name}\n${sizeMb} MB • https://zaurbek.kz/download/`;

        const fd = new FormData();
        fd.append('chat_id', CHAT_ID);
        fd.append('caption', caption);
        fd.append('document', new Blob([buf], { type: 'application/vnd.android.package-archive' }), name);

        const tgRes = await fetchRetry(`https://api.telegram.org/bot${TOKEN}/sendDocument`, {
          method: 'POST',
          body: fd,
          signal: AbortSignal.timeout(90000),
        }, `telegram:${name}`);
        const tgJson = await tgRes.json().catch(() => ({}));
        if (!tgRes.ok || !tgJson.ok) {
          console.error(`[apk-watcher] Telegram send failed for ${name}:`, tgRes.status, tgJson.description || 'unknown error');
          continue;
        }

        state[name] = {
          sha256: expectedHash,
          size: buf.length,
          sentAt: new Date().toISOString(),
          messageId: tgJson.result?.message_id || null,
        };
        writeState(state);
        sentCount++;
        console.log(`[apk-watcher] SENT ${name} (${sizeMb} MB) msg_id=${state[name].messageId}`);
      } catch (fileErr) {
        console.error(`[apk-watcher] File error (${name}): ${fmtErr(fileErr)}`);
      }
    }

    if (!DRY_RUN && !INIT_ONLY && sentCount === 0) {
      console.log('[apk-watcher] Up to date (or see errors above).');
    }
  } finally {
    releaseLock();
  }
}

main().catch(err => {
  console.error('[apk-watcher] Error:', fmtErr(err));
  process.exit(1);
});
