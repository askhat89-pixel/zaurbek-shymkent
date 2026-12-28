// Zaurbek.kz — One-command VPS installer for multi-recipient APK watcher + @DI17777777 subscriber
// Run inside Termius on VPS:
//   curl -fsSL https://raw.githubusercontent.com/askhat89-pixel/zaurbek-shymkent/main/scripts/vps_sync_apk_watcher.mjs | docker exec -i zaurbek-api node --no-warnings --input-type=module -
// Optional: if @DI17777777's numeric Telegram ID is already known, pass it as an arg:
//   curl -fsSL ... | docker exec -i zaurbek-api node --no-warnings --input-type=module - 123456789

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import dns from 'node:dns';

try { dns.setDefaultResultOrder('ipv4first'); } catch {}

const DATA_DIR = fs.existsSync('/app/data') ? '/app/data' : './data';
const WATCHER_PATH = path.join(DATA_DIR, 'apk_watcher.mjs');
const SUBS_PATH = path.join(DATA_DIR, 'apk_subscribers.json');
const RAW_URL = 'https://raw.githubusercontent.com/askhat89-pixel/zaurbek-shymkent/main/server/apk_watcher.mjs';
const TARGET_USER = 'DI17777777';
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  // 1. Download latest apk_watcher.mjs from GitHub main
  console.log('1) Жаңа apk_watcher.mjs жүктелуде...');
  const res = await fetch(`${RAW_URL}?t=${Date.now()}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`GitHub download failed: HTTP ${res.status}`);
  const code = await res.text();
  fs.writeFileSync(WATCHER_PATH, code, 'utf8');
  console.log(`   OK -> ${WATCHER_PATH} (${code.length} bytes)`);

  // 2. Check optional manual numeric chat_id argument
  const manualArg = process.argv.slice(2).find(a => /^-?\d+$/.test(a.trim()));
  if (manualArg) {
    console.log(`2) Қолмен берілген ID қосылуда: ${manualArg} (@${TARGET_USER})`);
    const r = spawnSync('node', [WATCHER_PATH, '--add-chat', manualArg.trim(), TARGET_USER], { stdio: 'inherit' });
    process.exit(r.status ?? 0);
  }

  // 3. Check webhook status & try resolving @DI17777777 via Telegram getUpdates
  if (!TOKEN) {
    console.error('❌ TELEGRAM_BOT_TOKEN контейнер ішінде табылмады!');
    process.exit(1);
  }

  let webhookUrl = '';
  try {
    const whRes = await fetch(`https://api.telegram.org/bot${TOKEN}/getWebhookInfo`, { signal: AbortSignal.timeout(10000) });
    const whData = await whRes.json();
    webhookUrl = whData?.result?.url || '';
    console.log(`2) Telegram webhook күйі: ${webhookUrl ? webhookUrl : 'жоқ (polling/getUpdates ашық)'}`);
  } catch (e) {
    console.warn('   getWebhookInfo warning:', e.message);
  }

  // 4. Run watcher to auto-resolve @DI17777777 (if no webhook) and deliver latest APKs
  console.log(`3) @${TARGET_USER} ізделуде және соңғы APK жіберілуде...`);
  const run = spawnSync('node', [WATCHER_PATH, '--add-user', `@${TARGET_USER}`], { stdio: 'inherit' });
  if (run.status !== 0) process.exit(run.status ?? 1);

  // 5. Inspect resulting subscribers file & print crystal-clear status
  let subs = { chats: [], pendingUsernames: [] };
  try { subs = JSON.parse(fs.readFileSync(SUBS_PATH, 'utf8')); } catch {}
  const found = (subs.chats || []).find(
    c => String(c.username || '').replace(/^@+/, '').toLowerCase() === TARGET_USER.toLowerCase()
  );

  if (found) {
    console.log(`\n✅ ДАЙЫН! @${TARGET_USER} (chat_id=${found.chatId}) қосылды — барлық жаңа APK өзгерістері екеуіңізге де автоматты түрде келіп отырады!`);
  } else {
    console.log(`\n⚠️ @${TARGET_USER} әлі Telegram getUpdates ішінен табылмады.`);
    if (webhookUrl) {
      console.log('   Себебі ботта webhook қосулы тұр (Telegram ескі хабарламаларды getUpdates-пен бермейді).');
      console.log('   Шешімі (10 секунд):');
      console.log(`   1) @${TARGET_USER} Telegram-да @userinfobot ботына кіріп өзінің сандық ID нөмірін (мысалы 123456789) алсын.`);
      console.log('   2) Сол ID нөмірін осы команданың соңына қосып жіберіңіз:');
      console.log('      docker exec zaurbek-api node /app/data/apk_watcher.mjs --add-chat <ID_НӨМІРІ> DI17777777');
    } else {
      console.log(`   Себебі @${TARGET_USER} ботқа соңғы 24 сағатта жазбаған (Telegram getUpdates тек соңғы 24 сағатты сақтайды).`);
      console.log('   Шешімі (5 секунд):');
      console.log(`   1) @${TARGET_USER} дәл қазір сіздің ботқа /start немесе "Сәлем" деп 1 хабарлама жазсын.`);
      console.log('   2) Сосын мына команданы бір рет басыңыз (немесе 5 минутта cron өзі автоматты табады):');
      console.log('      docker exec zaurbek-api node /app/data/apk_watcher.mjs');
    }
  }
}

main().catch(err => {
  console.error('❌ Error:', err.message || err);
  process.exit(1);
});
