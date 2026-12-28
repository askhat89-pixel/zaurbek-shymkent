#!/usr/bin/env node
/**
 * Zaurbek.kz — Локальды 1С 8.3 (1–3 база) ↔ api.zaurbek.kz екіжақты синхрондау агенті
 * Zero dependencies (Node.js 20/22+ built-in fetch).
 *
 * Қолдау көрсетілетін 3 база:
 *   1) ip     — ИП БАТЫРХАН           (ONEC_BASE1_URL / ONEC_ODATA_URL)
 *   2) too    — ТОО «Electicity SHYM» (ONEC_BASE2_URL)
 *   3) store2 — Екінші қойма / дүкен  (ONEC_BASE3_URL)
 *
 * Бірдей тауарлар 1 карточкаға біріктіріліп, қалдықтары ҚОСЫЛАДЫ (ip + too + store2).
 *
 * Режимдер:
 *   node 1c-sync-agent.mjs --check     # Барлық 1С OData базалары + api.zaurbek.kz тексеру
 *   node 1c-sync-agent.mjs --dry-run   # Жазбай, 3 базадан біріктірілген тауарларды көрсету
 *   node 1c-sync-agent.mjs --once      # 1 рет толық 2-жақты синхрондау (Task Scheduler үшін)
 *   node 1c-sync-agent.mjs --watch     # Тұрақты циклмен синхрондау (SYNC_INTERVAL_SEC)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeProductsAcrossBases } from './merge_bases.mjs';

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

function buildBasesConfig() {
  const defaultEntityCatalog = process.env.ONEC_ENTITY_CATALOG || 'Catalog_Номенклатура';
  const defaultEntityPrices = process.env.ONEC_ENTITY_PRICES || 'InformationRegister_ЦеныНоменклатуры_RecordType';
  const defaultEntityStock = process.env.ONEC_ENTITY_STOCK || 'AccumulationRegister_ТоварыНаСкладах_Balance';
  const defaultEntityOrder = process.env.ONEC_ENTITY_ORDER || 'Document_ЗаказКлиента';
  const defaultUser = String(process.env.ONEC_ODATA_USER || '').trim();
  const defaultPass = String(process.env.ONEC_ODATA_PASSWORD || '');

  const bases = [];
  const defs = [
    { n: 1, key: 'ip', label: 'ИП БАТЫРХАН', fallbackUrl: process.env.ONEC_ODATA_URL || '' },
    { n: 2, key: 'too', label: 'ТОО «Electicity SHYM»', fallbackUrl: '' },
    { n: 3, key: 'store2', label: 'Екінші қойма/дүкен', fallbackUrl: '' },
  ];

  for (const d of defs) {
    const url = String(process.env[`ONEC_BASE${d.n}_URL`] || d.fallbackUrl || '').trim().replace(/\/+$/, '');
    if (!url) continue;
    bases.push({
      key: String(process.env[`ONEC_BASE${d.n}_KEY`] || d.key).trim().toLowerCase(),
      label: String(process.env[`ONEC_BASE${d.n}_LABEL`] || d.label).trim(),
      odataUrl: url,
      odataUser: String(process.env[`ONEC_BASE${d.n}_USER`] || defaultUser).trim(),
      odataPass: String(process.env[`ONEC_BASE${d.n}_PASSWORD`] ?? defaultPass),
      entityCatalog: process.env[`ONEC_BASE${d.n}_ENTITY_CATALOG`] || defaultEntityCatalog,
      entityPrices: process.env[`ONEC_BASE${d.n}_ENTITY_PRICES`] ?? defaultEntityPrices,
      entityStock: process.env[`ONEC_BASE${d.n}_ENTITY_STOCK`] ?? defaultEntityStock,
      entityOrder: process.env[`ONEC_BASE${d.n}_ENTITY_ORDER`] || defaultEntityOrder,
      orderHttpUrl: String(process.env[`ONEC_BASE${d.n}_ORDER_HTTP_URL`] || process.env.ONEC_ORDER_HTTP_URL || '').trim(),
    });
  }

  if (!bases.length) {
    bases.push({
      key: 'ip',
      label: 'ИП БАТЫРХАН',
      odataUrl: 'http://localhost/ut/odata/standard.odata',
      odataUser: defaultUser,
      odataPass: defaultPass,
      entityCatalog: defaultEntityCatalog,
      entityPrices: defaultEntityPrices,
      entityStock: defaultEntityStock,
      entityOrder: defaultEntityOrder,
      orderHttpUrl: String(process.env.ONEC_ORDER_HTTP_URL || '').trim(),
    });
  }
  return bases;
}

const CFG = {
  apiBase: String(process.env.ZAURBEK_API_BASE || 'https://api.zaurbek.kz').replace(/\/+$/, ''),
  oneCApiKey: String(process.env.ONEC_API_KEY || '').trim(),
  bases: buildBasesConfig(),

  buildKeywords: String(process.env.ONEC_BUILD_KEYWORDS || 'цемент,гипс,профиль,knauf,alinex,грунтовк,штукатур,шпаклев,клей,саморез,шуруп,плитк,краск,пена,құрылыс,строй')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),

  orderMode: String(process.env.ONEC_ORDER_MODE || 'file').toLowerCase(),
  onlyPaidOrders: process.env.ONEC_ONLY_PAID_ORDERS === '1',
  outboxDir: path.resolve(__dirname, process.env.ONEC_OUTBOX_DIR || './outbox'),
  intervalSec: Math.max(30, Number(process.env.SYNC_INTERVAL_SEC || 300)),
  batchSize: Math.max(10, Math.min(500, Number(process.env.SYNC_BATCH_SIZE || 200))),
  timeoutMs: Math.max(5000, Number(process.env.HTTP_TIMEOUT_MS || 25000)),
};

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function odataHeadersFor(base) {
  const h = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (base.odataUser || base.odataPass) {
    h.Authorization = 'Basic ' + Buffer.from(`${base.odataUser}:${base.odataPass}`, 'utf-8').toString('base64');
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

  log(`=== 2) Локальды 1С 8.3 OData базалары тексерілуде (${CFG.bases.length} база) ===`);
  for (const base of CFG.bases) {
    try {
      const res = await fetch(`${base.odataUrl}/$metadata`, {
        headers: { ...odataHeadersFor(base), Accept: 'application/xml' },
        signal: AbortSignal.timeout(CFG.timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const entitySets = [...xml.matchAll(/EntitySet\s+Name="([^"]+)"/g)].map(m => m[1]);
      const interesting = entitySets.filter(n =>
        /Номенклатур|ЦеныНоменклатур|ТоварыНаСклад|ЗаказКлиента|ЗаказПокупателя|Контрагент|Организаци/i.test(n)
      );
      log(`✓ [${base.key}] ${base.label} OK (${entitySets.length} EntitySet)`);
      log('  Объектілер: ' + (interesting.slice(0, 12).join(', ') || '(табылмады)'));
    } catch (err) {
      log(`✕ [${base.key}] ${base.label} (${base.odataUrl}): ${err.message}`);
    }
  }
}

async function fetchProductsFromBase(base) {
  const headers = odataHeadersFor(base);
  const rows = [];
  let skip = 0;
  const pageSize = 1000;
  while (true) {
    const qs = encodeURI(`$filter=IsFolder eq false and DeletionMark eq false&$top=${pageSize}&$skip=${skip}&$format=json`);
    const catData = await fetchJson(`${base.odataUrl}/${encodeURIComponent(base.entityCatalog)}?${qs}`, { headers });
    const page = Array.isArray(catData?.value) ? catData.value : [];
    rows.push(...page);
    if (page.length < pageSize || rows.length >= 20000) break;
    skip += pageSize;
  }

  // Prices map (best-effort)
  const priceMap = new Map();
  const costMap = new Map();
  if (base.entityPrices) {
    try {
      const pUrl = `${base.odataUrl}/${encodeURIComponent(base.entityPrices)}?${encodeURI('$top=10000&$orderby=Period desc&$format=json')}`;
      const pData = await fetchJson(pUrl, { headers });
      for (const pr of (pData?.value || [])) {
        const key = pr.Номенклатура_Key || pr.Номенклатура;
        const val = Number(pr.Цена || pr.Price || 0);
        const typeName = String(pr.ВидЦены || pr.ТипЦен || '').toLowerCase();
        if (!key || val <= 0) continue;
        if (/закуп|себест|приход|поступ/.test(typeName)) {
          if (!costMap.has(key)) costMap.set(key, Math.round(val));
        } else if (!priceMap.has(key)) {
          priceMap.set(key, Math.round(val));
        }
      }
    } catch (err) {
      log(`⚠️ [${base.key}] Бағалар тізілімі оқылмады (${base.entityPrices}): ${err.message}`);
    }
  }

  // Stock map (best-effort)
  const stockMap = new Map();
  if (base.entityStock) {
    try {
      const sUrl = `${base.odataUrl}/${encodeURIComponent(base.entityStock)}?${encodeURI('$top=10000&$format=json')}`;
      const sData = await fetchJson(sUrl, { headers });
      for (const st of (sData?.value || [])) {
        const key = st.Номенклатура_Key || st.Номенклатура;
        const qty = Number(st.ВНаличииBalance ?? st.КоличествоBalance ?? st.Количество ?? 0);
        if (key) stockMap.set(key, (stockMap.get(key) || 0) + qty);
      }
    } catch (err) {
      log(`⚠️ [${base.key}] Қойма қалдығы оқылмады (${base.entityStock}): ${err.message}`);
    }
  }

  return rows.map(r => {
    const refKey = String(r.Ref_Key || '');
    const article = String(r.Артикул || '').trim();
    const code = String(r.Code || '').trim();
    const barcode = String(r.Штрихкод || r.Barcode || '').trim();
    const title = String(r.НаименованиеПолное || r.Description || '').trim();
    if (!title) return null;
    const price = priceMap.get(refKey) ?? Math.round(Number(r.Цена || 0));
    const costPrice = costMap.get(refKey) ?? Math.max(0, Math.round(Number(r.ЦенаЗакупки || r.ЗакупочнаяЦена || r.Себестоимость || r.CostPrice || 0)));
    const stock = Math.max(0, Math.round(stockMap.get(refKey) ?? 0));
    return {
      baseKey: base.key,
      baseLabel: base.label,
      refKey,
      article,
      sku: article || code || refKey.slice(0, 12),
      barcode,
      category: detectCategory(title),
      titleKk: title,
      titleRu: title,
      price,
      costPrice,
      stock,
      unit: String(r.ЕдиницаИзмерения || 'дана').trim() || 'дана',
      manufacturer: String(r.Производитель || '').trim(),
    };
  }).filter(Boolean);
}

async function syncProductsToZaurbek(products, batchLabel) {
  let ok = 0, failed = 0, missingPhoto = 0;
  for (let i = 0; i < products.length; i += CFG.batchSize) {
    const batch = products.slice(i, i + CFG.batchSize);
    const batchNo = Math.floor(i / CFG.batchSize) + 1;
    const res = await fetchJson(`${CFG.apiBase}/api/1c/sync/products`, {
      method: 'POST',
      headers: zaurbekHeaders(),
      body: JSON.stringify({ products: batch, batchInfo: `${batchLabel} #${batchNo}` }),
    });
    ok += Number(res.count || 0);
    failed += Number(res.failed || 0);
    missingPhoto += Number(res.missingPhotoCount || 0);
  }
  return { ok, failed, missingPhoto };
}

async function pushOrderToOneC(order, entities) {
  const ent = entities?.[order.sellerId] || {};
  const targetBase = CFG.bases.find(b => b.key === order.sellerId) || CFG.bases[0];
  const payload = {
    externalId: order.id,
    date: order.createdAt || new Date().toISOString(),
    sellerId: order.sellerId,
    sellerName: ent.name || order.sellerId,
    sellerBin: ent.bin || '',
    targetBase: targetBase.key,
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
    const subDir = path.join(CFG.outboxDir, targetBase.key);
    fs.mkdirSync(subDir, { recursive: true });
    const outPath = path.join(subDir, `order_${order.id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf-8');
    return { docNumber: `OUTBOX:${targetBase.key}/${path.basename(outPath)}` };
  }

  if (CFG.orderMode === 'http') {
    if (!targetBase.orderHttpUrl) throw new Error(`[${targetBase.key}] ONEC_ORDER_HTTP_URL бос`);
    const res = await fetchJson(targetBase.orderHttpUrl, {
      method: 'POST',
      headers: odataHeadersFor(targetBase),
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
    const res = await fetchJson(`${targetBase.odataUrl}/${encodeURIComponent(targetBase.entityOrder)}?$format=json`, {
      method: 'POST',
      headers: odataHeadersFor(targetBase),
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

  const allRaw = [];
  for (const base of CFG.bases) {
    log(`1С [${base.key} — ${base.label}] оқылуда (${base.odataUrl})...`);
    try {
      const items = await fetchProductsFromBase(base);
      log(`✓ [${base.key}] ${items.length} тауар оқылды.`);
      allRaw.push(...items);
    } catch (err) {
      log(`✕ [${base.key}] оқу қатесі: ${err.message}`);
    }
  }

  const { products, stats } = mergeProductsAcrossBases(allRaw);
  log(`🔀 Біріктіру (1 карточка + қалдықтар қосылды): ${stats.rawRows} жол → ${stats.uniqueProducts} бірегей тауар (${stats.mergedDuplicates} дубль біріктірілді, жалпы қалдық: ${stats.totalStock})`);

  if (MODE_DRY) {
    log('DRY-RUN үлгі тауарлар (алғашқы 5):');
    console.log(JSON.stringify(products.slice(0, 5), null, 2));
  } else if (products.length > 0) {
    const res = await syncProductsToZaurbek(products, `${CFG.bases.length} база`);
    log(`✓ 1С (${CFG.bases.length} база) → Zaurbek.kz: ${res.ok} жаңартылды, қате: ${res.failed}, суретсіз: ${res.missingPhoto}`);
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
      log(`✓ Тапсырыс #${order.id} (${order.sellerId}) → 1С (${done.docNumber})`);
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
