// Zaurbek.kz — Automatic APK Delivery Watcher (zero external deps, Node 22+)
// Polls https://zaurbek.kz/download/version.json and sends any newly updated APK
// to TELEGRAM_ADMIN_CHAT_ID and all extra/subscribed Telegram chats (e.g. @DI17777777)
// via TELEGRAM_BOT_TOKEN already in container env.
//
// Usage (cron every 5 min on VPS):
//   docker exec zaurbek-api node /app/data/apk_watcher.mjs
// Optional flags:
//   --dry-run                Check manifest & print pending uploads without sending.
//   --init                   Record current hashes as already sent without uploading.
//   --list                   Show configured recipients and pending usernames.
//   --add-user @DI17777777   Add username to pending list & try resolving via getUpdates.
//   --add-chat <chatId> [u]  Add numeric chat_id directly to apk_subscribers.json.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';

try { dns.setDefaultResultOrder('ipv4first'); } catch {}

const BASE_URL = (process.env.APK_BASE_URL || 'https://zaurbek.kz/download').replace(/\/+$/, '');
const DATA_DIR = process.env.APK_DATA_DIR || (fs.existsSync('/app/data') ? '/app/data' : './data');
const STATE_FILE = path.join(DATA_DIR, 'sent_apks.json');
const SUBS_FILE = path.join(DATA_DIR, 'apk_subscribers.json');
const LOCK_FILE = path.join(DATA_DIR, '.apk_watcher.lock');
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const ADMIN_CHAT_RAW = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
const EXTRA_CHATS_RAW = process.env.TELEGRAM_EXTRA_CHAT_IDS || '';
const DEFAULT_PENDING_USERNAMES = ['DI17777777'];

const DRY_RUN = process.argv.includes('--dry-run');
const INIT_ONLY = process.argv.includes('--init');
const LIST_ONLY = process.argv.includes('--list');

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

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readState() {
  return readJsonSafe(STATE_FILE, {});
}

function writeState(state) {
  writeJsonSafe(STATE_FILE, state);
}

function normUser(u) {
  return String(u || '').trim().replace(/^@+/, '').toLowerCase();
}

function readSubscribers() {
  const raw = readJsonSafe(SUBS_FILE, null);
  const subs = {
    chats: Array.isArray(raw?.chats) ? raw.chats : [],
    pendingUsernames: Array.isArray(raw?.pendingUsernames) ? raw.pendingUsernames : [...DEFAULT_PENDING_USERNAMES],
  };
  // Ensure default target usernames stay tracked if not yet resolved
  const resolvedUsers = new Set(subs.chats.map(c => normUser(c.username)).filter(Boolean));
  const pendSet = new Set(subs.pendingUsernames.map(normUser).filter(Boolean));
  for (const defU of DEFAULT_PENDING_USERNAMES) {
    const nu = normUser(defU);
    if (!resolvedUsers.has(nu) && !pendSet.has(nu)) {
      subs.pendingUsernames.push(defU);
      pendSet.add(nu);
    }
  }
  return subs;
}

function writeSubscribers(subs) {
  writeJsonSafe(SUBS_FILE, subs);
}

function addResolvedChat(subs, chatId, username = '') {
  const idStr = String(chatId || '').trim();
  if (!/^-?\d+$/.test(idStr)) return false;
  const cleanUser = String(username || '').trim().replace(/^@+/, '');
  const idx = subs.chats.findIndex(c => String(c.chatId) === idStr);
  if (idx >= 0) {
    if (cleanUser) subs.chats[idx].username = cleanUser;
  } else {
    subs.chats.push({
      chatId: idStr,
      username: cleanUser || undefined,
      addedAt: new Date().toISOString(),
    });
  }
  if (cleanUser) {
    const nu = normUser(cleanUser);
    subs.pendingUsernames = subs.pendingUsernames.filter(u => normUser(u) !== nu);
  }
  return true;
}

async function resolvePendingUsernames(subs) {
  if (!TOKEN || !subs.pendingUsernames.length) return 0;
  const targets = new Map(subs.pendingUsernames.map(u => [normUser(u), u]));
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates?limit=100`, {
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !Array.isArray(data.result)) {
      // HTTP 409 is normal when webhook is active; skip silently
      return 0;
    }
    let resolved = 0;
    for (const upd of data.result) {
      const candidates = [
        upd.message?.from,
        upd.message?.chat,
        upd.edited_message?.from,
        upd.callback_query?.from,
        upd.my_chat_member?.from,
        upd.my_chat_member?.chat,
      ].filter(Boolean);
      for (const obj of candidates) {
        const nu = normUser(obj.username);
        if (nu && targets.has(nu) && obj.id) {
          addResolvedChat(subs, obj.id, obj.username);
          targets.delete(nu);
          resolved++;
          console.log(`[apk-watcher] Resolved @${obj.username} -> chat_id=${obj.id}`);
        }
      }
    }
    if (resolved > 0) writeSubscribers(subs);
    return resolved;
  } catch (err) {
    console.warn(`[apk-watcher] getUpdates resolve warning: ${fmtErr(err)}`);
    return 0;
  }
}

function getAllRecipients(subs) {
  const seen = new Set();
  const list = [];
  const pushId = (raw, label) => {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    list.push({ chatId: id, label: label || id });
  };

  for (const part of `${ADMIN_CHAT_RAW},${EXTRA_CHATS_RAW}`.split(',')) {
    const s = part.trim();
    if (/^-?\d+$/.test(s)) pushId(s, s === ADMIN_CHAT_RAW.split(',')[0].trim() ? 'admin' : s);
  }
  for (const c of subs.chats) {
    if (/^-?\d+$/.test(String(c.chatId || ''))) {
      pushId(String(c.chatId), c.username ? `@${c.username}` : String(c.chatId));
    }
  }
  return list;
}

function acquireLock() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(LOCK_FILE)) {
      const ageMs = Date.now() - fs.statSync(LOCK_FILE).mtimeMs;
      if (ageMs < 4 * 60 * 1000) return false;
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

async function sendApkToChat(chatId, { name, buf, fileId, caption }) {
  if (fileId) {
    // Reuse Telegram file_id — instant & zero extra upload bandwidth!
    const tgRes = await fetchRetry(`https://api.telegram.org/bot${TOKEN}/sendDocument`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, document: fileId, caption }),
      signal: AbortSignal.timeout(30000),
    }, `telegram-fwd:${name}:${chatId}`);
    const tgJson = await tgRes.json().catch(() => ({}));
    if (!tgRes.ok || !tgJson.ok) {
      throw new Error(`HTTP ${tgRes.status} ${tgJson.description || 'unknown error'}`);
    }
    return {
      messageId: tgJson.result?.message_id || null,
      fileId: tgJson.result?.document?.file_id || fileId,
    };
  }

  const fd = new FormData();
  fd.append('chat_id', chatId);
  fd.append('caption', caption);
  fd.append('document', new Blob([buf], { type: 'application/vnd.android.package-archive' }), name);

  const tgRes = await fetchRetry(`https://api.telegram.org/bot${TOKEN}/sendDocument`, {
    method: 'POST',
    body: fd,
    signal: AbortSignal.timeout(90000),
  }, `telegram:${name}:${chatId}`);
  const tgJson = await tgRes.json().catch(() => ({}));
  if (!tgRes.ok || !tgJson.ok) {
    throw new Error(`HTTP ${tgRes.status} ${tgJson.description || 'unknown error'}`);
  }
  return {
    messageId: tgJson.result?.message_id || null,
    fileId: tgJson.result?.document?.file_id || null,
  };
}

async function main() {
  const subs = readSubscribers();

  // CLI management flags
  const addChatIdx = process.argv.indexOf('--add-chat');
  if (addChatIdx !== -1) {
    const cid = process.argv[addChatIdx + 1];
    const uname = process.argv[addChatIdx + 2] || '';
    if (!addResolvedChat(subs, cid, uname)) {
      console.error('[apk-watcher] Usage: --add-chat <numeric_chat_id> [username]');
      process.exit(1);
    }
    writeSubscribers(subs);
    console.log(`[apk-watcher] Added subscriber chat_id=${cid}${uname ? ' (@' + uname.replace(/^@+/, '') + ')' : ''}`);
  }

  const addUserIdx = process.argv.indexOf('--add-user');
  if (addUserIdx !== -1) {
    const uname = String(process.argv[addUserIdx + 1] || '').trim().replace(/^@+/, '');
    if (!uname) {
      console.error('[apk-watcher] Usage: --add-user @username');
      process.exit(1);
    }
    if (!subs.chats.some(c => normUser(c.username) === normUser(uname)) &&
        !subs.pendingUsernames.some(u => normUser(u) === normUser(uname))) {
      subs.pendingUsernames.push(uname);
      writeSubscribers(subs);
    }
  }

  // Try resolving any pending usernames (e.g. @DI17777777) via getUpdates
  await resolvePendingUsernames(subs);
  const recipients = getAllRecipients(subs);

  if (LIST_ONLY) {
    console.log('[apk-watcher] Recipients:', recipients);
    console.log('[apk-watcher] Pending usernames:', subs.pendingUsernames);
    return;
  }

  if (!DRY_RUN && !INIT_ONLY && (!TOKEN || recipients.length === 0)) {
    console.error('[apk-watcher] Missing TELEGRAM_BOT_TOKEN or any recipient chat_id');
    process.exit(1);
  }
  if (!acquireLock()) {
    console.log('[apk-watcher] Another instance is running, skipping.');
    return;
  }

  try {
    const manifestUrl = `${BASE_URL}/version.json?t=${Date.now()}`;
    const mRes = await fetchRetry(manifestUrl, { signal: AbortSignal.timeout(20000) }, 'manifest');
    if (!mRes.ok) throw new Error(`version.json HTTP ${mRes.status}`);
    const manifest = await mRes.json();
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    const state = readState();
    const primaryAdmin = ADMIN_CHAT_RAW.split(',')[0].trim();
    let sentCount = 0;

    for (const item of files) {
      const name = String(item?.name || '').trim();
      const expectedHash = String(item?.sha256 || '').trim().toLowerCase();
      if (!name || !/^[a-zA-Z0-9._-]+$/.test(name) || !/^[0-9a-f]{64}$/.test(expectedHash)) {
        continue;
      }

      // Normalize per-recipient tracking for this hash (backward compatible!)
      let entry = state[name];
      if (!entry || entry.sha256 !== expectedHash) {
        entry = { sha256: expectedHash, sentTo: {}, fileId: null };
      } else if (!entry.sentTo || typeof entry.sentTo !== 'object') {
        entry.sentTo = {};
        if (primaryAdmin && entry.messageId) {
          entry.sentTo[primaryAdmin] = entry.messageId;
        } else if (primaryAdmin) {
          entry.sentTo[primaryAdmin] = true;
        }
      }

      const unsent = recipients.filter(r => !entry.sentTo[r.chatId]);
      if (unsent.length === 0) continue;

      if (INIT_ONLY) {
        for (const r of recipients) entry.sentTo[r.chatId] = 'init';
        entry.initializedAt = new Date().toISOString();
        state[name] = entry;
        writeState(state);
        console.log(`[apk-watcher] INIT ${name} -> ${expectedHash.slice(0, 12)}`);
        continue;
      }

      const fileUrl = `${BASE_URL}/${encodeURIComponent(name)}?v=${expectedHash.slice(0, 12)}`;
      if (DRY_RUN) {
        console.log(`[apk-watcher] WOULD SEND ${name} to [${unsent.map(r => r.label).join(', ')}] hash=${expectedHash.slice(0, 12)}`);
        continue;
      }

      try {
        let buf = null;
        let sizeMb = entry.size ? (entry.size / (1024 * 1024)).toFixed(2) : null;

        if (!entry.fileId) {
          const fRes = await fetchRetry(fileUrl, { signal: AbortSignal.timeout(60000) }, `download:${name}`);
          if (!fRes.ok) {
            console.error(`[apk-watcher] Fetch failed ${name}: HTTP ${fRes.status}`);
            continue;
          }
          const arrBuf = await fRes.arrayBuffer();
          buf = Buffer.from(arrBuf);
          const actualHash = sha256Hex(buf);
          if (actualHash !== expectedHash) {
            console.warn(`[apk-watcher] Hash mismatch for ${name}: got ${actualHash.slice(0, 12)} expected ${expectedHash.slice(0, 12)} (will retry)`);
            continue;
          }
          entry.size = buf.length;
          sizeMb = (buf.length / (1024 * 1024)).toFixed(2);
        }

        const caption = `${item.caption || name}\n${sizeMb || '?'} MB • https://zaurbek.kz/download/`;

        for (const r of unsent) {
          try {
            const res = await sendApkToChat(r.chatId, {
              name,
              buf,
              fileId: entry.fileId,
              caption,
            });
            if (res.fileId) entry.fileId = res.fileId;
            entry.sentTo[r.chatId] = res.messageId || true;
            entry.sentAt = new Date().toISOString();
            if (r.chatId === primaryAdmin) entry.messageId = res.messageId || null;
            state[name] = entry;
            writeState(state);
            sentCount++;
            console.log(`[apk-watcher] SENT ${name} (${sizeMb} MB) -> ${r.label} (chat_id=${r.chatId}) msg_id=${res.messageId}`);
          } catch (sendErr) {
            console.error(`[apk-watcher] Telegram send failed for ${name} -> ${r.label}:`, fmtErr(sendErr));
          }
        }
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
