#!/usr/bin/env node
/**
 * Zaurbek.kz — Локальды 1С ↔ api.zaurbek.kz екіжақты синхрондау агенті
 * Zero dependencies (Node.js 20/22+ built-in fetch).
 *
 * Режимдер:
 *   node 1c-sync-agent.mjs --check     # 1С OData + api.zaurbek.kz байланысын тексеру
 *   node 1c-sync-agent.mjs --dry-run   # Жазбай, тауар/тапсырыс картасын көрсету
 *   node 1c-sync-agent.mjs --once      # 1 рет толық 2-жақты синхрондау (Task Scheduler үшін)
 *   node 1c-sync-agent.mjs --watch     # Тұрақты циклмен синхрондау (SYNC_INTERVAL_SEC)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const raw of fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadDotEnv(path.join(__dirname, '.env'));

const args = new Set(process.argv.slice(2));
const MODE_CHECK = args.has('--check');
const MODE_DRY = args.has('--dry-run');
const MODE_WATCH = args.has('--watch');

const CFG = {
  apiBase: String(process.env.ZAURBEK_API_BASE || 'https://api.zaurbek.kz').replace(/\/+$/, ''),
  oneCApiKey: String(process.env.ONEC_API_KEY || '').trim(),

  // Local 1C OData endpoint (on office PC — no public ports required!)
  odataUrl: String(process.env.ONEC_ODATA_URL || 'http://localhost/ut/odata/standard.odata').replace(/\/+$/, ''),
  odataUser: String(process.env.ONEC_ODATA_USER || '').trim(),
  odataPass: String(process.env.ONEC_ODATA_PASSWORD || ''),

  // Entity names (auto-detected during --check for УТ 11, Розница, УНФ, Бухгалтерия 3.0 KZ)
  entityCatalog: process.env.ONEC_ENTITY_CATALOG || 'Catalog_Номенклатура',
  entityPrices: process.env.ONEC_ENTITY_PRICES || 'InformationRegister_ЦеныНоменклатуры_RecordType',
  entityStock: process.env.ONEC_ENTITY_STOCK || 'AccumulationRegister_ТоварыНаСкладах_Balance',
  entityOrder: process.env.ONEC_ENTITY_ORDER || 'Document_ЗаказКлиента',

  // Business mapping
  defaultSeller: process.env.ONEC_DEFAULT_SELLER === 'too' ? 'too' : 'ip',
  tooKeywords: String(process.env.ONEC_TOO_KEYWORDS || 'цемент,гипс,профиль,knauf,alinex,штукатур,шпаклев,клей,кирпич,арматура,строй,құрылыс,too,тоо')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  buildKeywords: String(process.env.ONEC_BUILD_KEYWORDS || 'цемент,гипс,профиль,knauf,alinex,грунтовк,штукатур,шпаклев,клей,саморез,шуруп,плитк,краск,пена,құрылыс,строй')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),

  // Order export mode: file (safest default) | http (custom 1C HTTP-service) | odata (direct Document create)
  orderMode: String(process.env.ONEC_ORDER_MODE || 'file').toLowerCase(),
  orderHttpUrl: String(process.env.ONEC_ORDER_HTTP_URL || '').trim(),
  onlyPaidOrders: process.env.ONEC_ONLY_PAID_ORDERS === '1',
  outboxDir: path.resolve(__dirname, process.env.ONEC_OUTBOX_DIR || './outbox'),
  intervalSec: Math.max(30, Number(process.env.SYNC_INTERVAL_SEC || 300)),
  batchSize: Math.max(10, Math.min(500, Number(process.env.SYNC_BATCH_SIZE || 200))),
  timeoutMs: Math.max(5000, Number(process.env.HTTP_TIMEOUT_MS || 25000)),
};

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function odataHeaders() {
  const h = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (CFG.odataUser || CFG.odataPass) {
    h.Authorization = 'Basic ' + Buffer.from(`${CFG.odataUser}:${CFG.odataPass}`, 'utf-8').toString('base64');
  }
  return h;
}

function zaurbekHeaders() {
  return {
    'Content-Type': 'application/json',
    'X-1C-Key': CFG.oneCApiKey,
  };
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(CFG.timeoutMs) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) {
    const detail = json?.error || json?.['odata.error']?.message?.value || text.slice(0, 220);
    throw new Error(`HTTP ${res.status} (${url}): ${detail}`);
  }
  return json ?? text;
}

function detectCategory(title) {
  const low = String(title || '').toLowerCase();
  return CFG.buildKeywords.some(k => low.includes(k)) ? 'build' : 'electro';
}

function detectSeller(title, rawObj = {}) {
  const hint = String(rawObj.Организация || rawObj.Продавец || rawObj.Комментарий || '').toLowerCase();
  if (hint.includes('electicity') || hint.includes('тоо') || hint.includes('too')) return 'too';
  if (hint.includes('батырхан') || hint.includes('ип') || hint.includes('ip')) return 'ip';
  const low = String(title || '').toLowerCase();
  if (CFG.tooKeywords.some(k => low.includes(k))) return 'too';
  return CFG.defaultSeller;
}

async function checkConnections() {
  log('=== 1) api.zaurbek.kz тексерілуде ===');
  if (!CFG.oneCApiKey) {
    log('⚠️ ONEC_API_KEY .env файлында толтырылмаған!');
  } else {
    try {
      const st = await fetchJson(`${CFG.apiBase}/api/1c/status`, { headers: zaurbekHeaders() });
      log(`✓ api.zaurbek.kz OK | өнім: ${st.productCount} (суретсіз: ${st.missingPhotoCount}) | 1С-ке күтіп тұрған тапсырыс: ${st.pendingOrderCount}`);
    } catch (err) {
      log(`✕ api.zaurbek.kz қатесі: ${err.message}`);
    }
  }

  log('=== 2) Локальды 1С OData тексерілуде ===');
  try {
    const res = await fetch(`${CFG.odataUrl}/$metadata`, {
      headers: { ...odataHeaders(), Accept: 'application/xml' },
      signal: AbortSignal.timeout(CFG.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const entitySets = [...xml.matchAll(/EntitySet\s+Name="([^"]+)"/g)].map(m => m[1]);
    const interesting = entitySets.filter(n =>
      /Номенклатур|ЦеныНоменклатур|ТоварыНаСклад|ЗаказКлиента|ЗаказПокупателя|Контрагент|Организаци/i.test(n)
    );
    log(`✓ 1С OData OK (${entitySets.length} EntitySet табылды)`);
    log('Табылған негізгі 1С объектілері:\n  - ' + (interesting.slice(0, 25).join('\n  - ') || '(табылмады — OData публикация құрамын тексеріңіз)'));
  } catch (err) {
    log(`✕ 1С OData қатесі (${CFG.odataUrl}): ${err.message}`);
    log('Кеңес: 1С Конфигуратор → Администрирование → Публикация на веб-сервере → «Публиковать стандартный интерфейс OData» белгілеңіз.');
  }
}

async function fetchOneCProducts() {
  const qs = encodeURI("$filter=IsFolder eq false and DeletionMark eq false&$top=1000&$format=json");
  const catData = await fetchJson(`${CFG.odataUrl}/${encodeURIComponent(CFG.entityCatalog)}?${qs}`, {
    headers: odataHeaders(),
  });
  const rows = Array.isArray(catData?.value) ? catData.value : [];

  // Prices map (best-effort)
  const priceMap = new Map();
  if (CFG.entityPrices) {
    try {
      const pUrl = `${CFG.odataUrl}/${encodeURIComponent(CFG.entityPrices)}?${encodeURI('$top=5000&$orderby=Period desc&$format=json')}`;
      const pData = await fetchJson(pUrl, { headers: odataHeaders() });
      for (const pr of (pData?.value || [])) {
        const key = pr.Номенклатура_Key || pr.Номенклатура;
        const val = Number(pr.Цена || pr.Price || 0);
        if (key && val > 0 && !priceMap.has(key)) {
          priceMap.set(key, Math.round(val));
        }
      }
    } catch (err) {
      log(`⚠️ Бағалар тізілімі оқылмады (${CFG.entityPrices}): ${err.message}`);
    }
  }

  // Stock map (best-effort)
  const stockMap = new Map();
  if (CFG.entityStock) {
    try {
      const sUrl = `${CFG.odataUrl}/${encodeURIComponent(CFG.entityStock)}?${encodeURI('$top=5000&$format=json')}`;
      const sData = await fetchJson(sUrl, { headers: odataHeaders() });
      for (const st of (sData?.value || [])) {
        const key = st.Номенклатура_Key || st.Номенклатура;
        const qty = Number(st.ВНаличииBalance ?? st.КоличествоBalance ?? st.Количество ?? 0);
        if (key) stockMap.set(key, (stockMap.get(key) || 0) + qty);
      }
    } catch (err) {
      log(`⚠️ Қойма қалдығы оқылмады (${CFG.entityStock}): ${err.message}`);
    }
  }

  return rows.map(r => {
    const refKey = String(r.Ref_Key || '');
    const sku = String(r.Артикул || r.Code || refKey.slice(0, 12)).trim();
    const id = '1C-' + String(sku || refKey).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    const title = String(r.НаименованиеПолное || r.Description || '').trim();
    if (!title) return null;
    const price = priceMap.get(refKey) ?? Math.round(Number(r.Цена || 0));
    const costPrice = Math.max(0, Math.round(Number(r.ЦенаЗакупки || r.ЗакупочнаяЦена || r.Себестоимость || r.CostPrice || 0)));
    const stock = Math.max(0, Math.round(stockMap.get(refKey) ?? 0));
    return {
      id,
      sku,
      sellerId: detectSeller(title, r),
      category: detectCategory(title),
      titleKk: title,
      titleRu: title,
      price,
      costPrice,
      stock,
      unit: String(r.ЕдиницаИзмерения || 'дана').trim() || 'дана',
      source: '1c',
    };
  }).filter(Boolean);
}

async function syncProductsToZaurbek(products) {
  let ok = 0, failed = 0, missingPhoto = 0;
  for (let i = 0; i < products.length; i += CFG.batchSize) {
    const batch = products.slice(i, i + CFG.batchSize);
    const batchNo = Math.floor(i / CFG.batchSize) + 1;
    const res = await fetchJson(`${CFG.apiBase}/api/1c/sync/products`, {
      method: 'POST',
      headers: zaurbekHeaders(),
      body: JSON.stringify({ products: batch, batchInfo: `batch #${batchNo}` }),
    });
    ok += Number(res.count || 0);
    failed += Number(res.failed || 0);
    missingPhoto += Number(res.missingPhotoCount || 0);
  }
  return { ok, failed, missingPhoto };
}

async function pushOrderToOneC(order, entities) {
  const ent = entities?.[order.sellerId] || {};
  const payload = {
    externalId: order.id,
    date: order.createdAt || new Date().toISOString(),
    sellerId: order.sellerId,
    sellerName: ent.name || order.sellerId,
    sellerBin: ent.bin || '',
    paymentStatus: order.paymentStatus,
    payMethod: order.payMethod,
    buyerName: order.companyName || order.buyer || 'Онлайн сатып алушы',
    buyerBin: order.companyBin || '',
    phone: order.phone,
    address: order.address,
    subtotal: order.subtotal,
    vat16: order.vat16,
    deliveryFee: order.deliveryFee,
    total: order.total,
    items: (order.items || []).map(it => ({
      sku: it.sku || it.productId || it.id || '',
      title: it.title || it.name || 'Тауар',
      qty: Number(it.qty || 1),
      price: Number(it.price || 0),
      costPrice: Math.max(0, Number(it.costPrice || 0)),
    })),
  };

  if (CFG.orderMode === 'file') {
    fs.mkdirSync(CFG.outboxDir, { recursive: true });
    const outPath = path.join(CFG.outboxDir, `order_${order.id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf-8');
    return { docNumber: `OUTBOX:${path.basename(outPath)}` };
  }

  if (CFG.orderMode === 'http') {
    if (!CFG.orderHttpUrl) throw new Error('ONEC_ORDER_HTTP_URL бос');
    const res = await fetchJson(CFG.orderHttpUrl, {
      method: 'POST',
      headers: odataHeaders(),
      body: JSON.stringify(payload),
    });
    return { docNumber: String(res?.docNumber || res?.number || res?.Ref_Key || `HTTP-${order.id}`) };
  }

  if (CFG.orderMode === 'odata') {
    const comment = `Zaurbek.kz #${order.id} | ${payload.buyerName} | ${payload.phone} | ${payload.payMethod} | ${payload.address}`;
    const docBody = {
      Date: new Date(order.createdAt || Date.now()).toISOString().slice(0, 19),
      Комментарий: comment,
    };
    const res = await fetchJson(`${CFG.odataUrl}/${encodeURIComponent(CFG.entityOrder)}?$format=json`, {
      method: 'POST',
      headers: odataHeaders(),
      body: JSON.stringify(docBody),
    });
    return { docNumber: String(res?.Number || res?.Ref_Key || `ODATA-${order.id}`) };
  }

  throw new Error(`Белгісіз ONEC_ORDER_MODE: ${CFG.orderMode}`);
}

async function runSyncOnce() {
  if (!CFG.oneCApiKey && !MODE_DRY) {
    throw new Error('ONEC_API_KEY орнатылмаған (.env файлын толтырыңыз)');
  }

  log(`1С-тен тауарлар оқылуда (${CFG.odataUrl}/${CFG.entityCatalog})...`);
  let products = [];
  try {
    products = await fetchOneCProducts();
    log(`✓ 1С-тен ${products.length} тауар алынды.`);
  } catch (err) {
    log(`✕ Тауарларды оқу қатесі: ${err.message}`);
  }

  if (MODE_DRY) {
    log('DRY-RUN үлгі тауарлар (алғашқы 5):');
    console.log(JSON.stringify(products.slice(0, 5), null, 2));
  } else if (products.length > 0) {
    const res = await syncProductsToZaurbek(products);
    log(`✓ 1С → Zaurbek.kz: ${res.ok} жаңартылды, қате: ${res.failed}, суретсіз: ${res.missingPhoto}`);
  }

  log('Zaurbek.kz → 1С жаңа тапсырыстар тексерілуде...');
  const q = CFG.onlyPaidOrders ? '?onlyPaid=1' : '';
  const pending = await fetchJson(`${CFG.apiBase}/api/1c/orders/pending${q}`, { headers: zaurbekHeaders() });
  const orders = pending?.orders || [];
  log(`Күтіп тұрған тапсырыс: ${orders.length}`);

  if (MODE_DRY) {
    console.log(JSON.stringify(orders.slice(0, 5), null, 2));
    return;
  }

  for (const order of orders) {
    try {
      const done = await pushOrderToOneC(order, pending.entities);
      await fetchJson(`${CFG.apiBase}/api/1c/orders/${encodeURIComponent(order.id)}/ack`, {
        method: 'POST',
        headers: zaurbekHeaders(),
        body: JSON.stringify({ ok: true, docNumber: done.docNumber }),
      });
      log(`✓ Тапсырыс #${order.id} → 1С (${done.docNumber})`);
    } catch (err) {
      log(`✕ Тапсырыс #${order.id} 1С-ке жіберу қатесі: ${err.message}`);
      try {
        await fetchJson(`${CFG.apiBase}/api/1c/orders/${encodeURIComponent(order.id)}/ack`, {
          method: 'POST',
          headers: zaurbekHeaders(),
          body: JSON.stringify({ ok: false, error: err.message }),
        });
      } catch {}
    }
  }
}

async function main() {
  if (MODE_CHECK) {
    await checkConnections();
    return;
  }
  await runSyncOnce();
  if (MODE_WATCH) {
    log(`Авто-синхрондау қосылды: әр ${CFG.intervalSec} секунд сайын.`);
    setInterval(() => {
      runSyncOnce().catch(err => log(`✕ Цикл қатесі: ${err.message}`));
    }, CFG.intervalSec * 1000);
  }
}

main().catch(err => {
  log(`FATAL: ${err.message}`);
  process.exit(1);
});
