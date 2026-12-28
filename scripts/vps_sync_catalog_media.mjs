#!/usr/bin/env node
// Syncs real product photos (images/catalog/*.webp) + KK/RU descriptions + GOST/specs
// into live api.zaurbek.kz SQLite DB and deduplicates 1C-X- duplicates of 1C-D- rows.
// Run inside zaurbek-api container:
//   curl -fsSL https://raw.githubusercontent.com/askhat89-pixel/zaurbek-shymkent/main/scripts/vps_sync_catalog_media.mjs | docker exec -i zaurbek-api node -

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const RAW_BASE = 'https://raw.githubusercontent.com/askhat89-pixel/zaurbek-shymkent/main';
const SITE_BASE = 'https://zaurbek.kz';
const API_BASE = process.env.LOCAL_API_BASE || 'http://127.0.0.1:8787';

function normTitle(s) {
  return String(s || '').trim().toLowerCase().replace(/[\u00ab\u00bb"']/g, '').replace(/\s+/g, ' ');
}

async function fetchJsonWithFallback(relPath) {
  const urls = [`${RAW_BASE}/${relPath}`, `${SITE_BASE}/${relPath}`];
  let lastErr;
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'ZaurbekSync/1.2.2' } });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

const COL_LABELS = {
  white: ['Ақ', 'Белый'], black: ['Қара', 'Чёрный'], grey: ['Сұр', 'Серый'],
  graphite: ['Графит', 'Графит'], silver: ['Күміс / Інжу', 'Серебро / Жемчуг'],
  brown: ['Қоңыр / Мокко', 'Коричневый / Мокко'], gold: ['Алтын', 'Золото'],
  cream: ['Крем / Шампань', 'Кремовый / Шампань'], red: ['Қызыл', 'Красный'],
  blue: ['Көк', 'Синий'], green: ['Жасыл', 'Зелёный'], yellow: ['Сары / Қызғылт сары', 'Жёлтый / Оранжевый'],
};

function buildSpecs(item, meta) {
  const specsKk = [
    ['Артикул (1С)', item.sku || item.id],
    ['Өндіруші / Бренд', item.b || 'Заурбек 1С'],
  ];
  const specsRu = [
    ['Артикул (1С)', item.sku || item.id],
    ['Производитель / Бренд', item.b || 'Заурбек 1С'],
  ];
  if (item.col && COL_LABELS[item.col]) {
    specsKk.push(['Түсі', COL_LABELS[item.col][0]]);
    specsRu.push(['Цвет', COL_LABELS[item.col][1]]);
  }
  if (item.gang) {
    specsKk.push(['Орын / Клавиш саны', String(item.gang)]);
    specsRu.push(['Количество постов / гнёзд', String(item.gang)]);
  }
  if (meta?.std) {
    specsKk.push(['Стандарт / ГОСТ', meta.std]);
    specsRu.push(['Стандарт / ГОСТ', meta.std]);
  }
  if (Array.isArray(item.sp)) {
    for (const pair of item.sp) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const parts = String(pair[0]).split('/').map(s => s.trim());
      specsKk.push([parts[0] || pair[0], String(pair[1])]);
      specsRu.push([parts[1] || parts[0] || pair[0], String(pair[1])]);
    }
  }
  specsKk.push(['Өлшем бірлігі', item.u || 'дана']);
  specsKk.push(['Қойма', 'Шымкент, Арғынбеков 5/7']);
  specsRu.push(['Единица измерения', item.u || 'шт']);
  specsRu.push(['Склад', 'Шымкент, Аргынбекова 5/7']);
  return { specsKk, specsRu };
}

async function main() {
  console.log('1/4 Каталог суреттері мен сипаттамаларын жүктеу...');
  const [catJson, metaMap] = await Promise.all([
    fetchJsonWithFallback('data/catalog-1c.json'),
    fetchJsonWithFallback('data/catalog-type-meta.json'),
  ]);
  const items = Array.isArray(catJson?.items) ? catJson.items : (Array.isArray(catJson) ? catJson : []);
  if (!items.length) throw new Error('catalog-1c.json бос!');
  console.log(`   Жүктелді: ${items.length} тауар, ${Object.keys(metaMap || {}).length} тип сипаттамасы`);

  const dbPath = path.resolve(process.env.SQLITE_PATH || './data/zaurbek.sqlite');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite базасы табылмады: ${dbPath}`);
  }
  const bakPath = `${dbPath}.bak-before-media`;
  if (!fs.existsSync(bakPath)) {
    fs.copyFileSync(dbPath, bakPath);
    console.log(`   Резервтік көшірме сақталды: ${bakPath}`);
  }

  const db = new DatabaseSync(dbPath);
  const existingRows = db.prepare('SELECT id, seller_id, title_kk, price, wholesale_price, cost_price, stock FROM products').all();
  const byId = new Map();
  const byTitleD = new Map();
  const byTitleX = new Map();
  for (const r of existingRows) {
    byId.set(String(r.id), r);
    const nt = normTitle(r.title_kk);
    if (!nt) continue;
    if (String(r.id).startsWith('1C-D-')) byTitleD.set(nt, r);
    else if (String(r.id).startsWith('1C-X-')) byTitleX.set(nt, r);
  }

  // 2/4 Deduplicate 1C-X- rows whose title matches catalog 1C-D- items
  console.log('2/4 Қайталанған 1C-X- жазбаларын тазалау...');
  const catalogTitleSet = new Set(items.map(it => normTitle(it.t)));
  const dupIdsToDelete = [];
  const inheritedFromX = new Map();
  for (const r of existingRows) {
    if (!String(r.id).startsWith('1C-X-')) continue;
    const nt = normTitle(r.title_kk);
    if (catalogTitleSet.has(nt) || byTitleD.has(nt)) {
      dupIdsToDelete.push(String(r.id));
      if (Number(r.price) > 0 || Number(r.stock) > 0 || Number(r.cost_price) > 0) {
        inheritedFromX.set(nt, r);
      }
    }
  }
  if (dupIdsToDelete.length) {
    const delStmt = db.prepare('DELETE FROM products WHERE id = ?');
    db.exec('BEGIN');
    try {
      for (const id of dupIdsToDelete) delStmt.run(id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  console.log(`   Тазаланды: ${dupIdsToDelete.length} қайталанған 1C-X- тауар`);

  // 3/4 Sync all 3,554 products with real photos, descriptions, GOST & specs via local API
  console.log('3/4 Барлық 3 554 тауарға сурет + сипаттама + ГОСТ жүктеу...');
  const apiKey = process.env.ONEC_API_KEY || process.env.SELLER_API_KEY || '';
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.ONEC_API_KEY) headers['X-1C-Key'] = process.env.ONEC_API_KEY;
  else if (apiKey) headers['X-Seller-Key'] = apiKey;

  const payloadAll = items.map(it => {
    const meta = metaMap?.[it.tp] || {};
    const { specsKk, specsRu } = buildSpecs(it, meta);
    const existing = byId.get(String(it.id)) || inheritedFromX.get(normTitle(it.t));
    const keepPrice = existing && Number(existing.price) > 0 ? Number(existing.price) : Math.max(0, Number(it.p) || 0);
    const keepStock = existing && Number(existing.stock) > 0 ? Number(existing.stock) : Math.max(0, Number(it.s) || 0);
    const keepCost = existing && Number(existing.cost_price) > 0 ? Number(existing.cost_price) : 0;
    const cl = it.col && COL_LABELS[it.col];
    const vKk = [cl ? `Түсі: ${cl[0]}` : '', it.gang ? `${it.gang} орынды/клавишті` : ''].filter(Boolean).join(' • ');
    const vRu = [cl ? `Цвет: ${cl[1]}` : '', it.gang ? `${it.gang}-местн./клавишн.` : ''].filter(Boolean).join(' • ');
    return {
      id: it.id,
      sku: it.sku || it.id,
      sellerId: existing?.seller_id === 'too' ? 'too' : 'ip',
      category: it.g === 'build' ? 'build' : 'electro',
      titleKk: it.t,
      titleRu: it.t,
      price: keepPrice,
      costPrice: keepCost,
      heavy: Boolean(it.h),
      manufacturer: it.b || 'Заурбек 1С',
      certificate: it.std || meta.std || '',
      stock: keepStock,
      unit: it.u || 'дана',
      imageUrl: it.img ? `${SITE_BASE}/${it.img}` : '',
      attrs: {
        tp: it.tp || '',
        cat: it.c || 'building',
        sc: it.sc || '',
        col: it.col || '',
        gang: Number(it.gang) || 0,
        cm: it.cm || '',
        cs: it.cs || '',
        descKk: it.dKk || [vKk, meta.descKk || ''].filter(Boolean).join('. '),
        descRu: it.dRu || [vRu, meta.descRu || ''].filter(Boolean).join('. '),
        specsKk,
        specsRu,
      },
    };
  });

  const CHUNK = 300;
  let synced = 0;
  for (let i = 0; i < payloadAll.length; i += CHUNK) {
    const slice = payloadAll.slice(i, i + CHUNK);
    const resp = await fetch(`${API_BASE}/api/1c/sync/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        batchInfo: `media-desc ${i + 1}-${i + slice.length}/${payloadAll.length}`,
        products: slice,
      }),
    });
    const out = await resp.json().catch(() => ({}));
    if (!resp.ok || !out.ok) {
      throw new Error(`Sync chunk ${i} failed (HTTP ${resp.status}): ${JSON.stringify(out)}`);
    }
    synced += Number(out.count || slice.length);
    process.stdout.write(`   [${synced}/${payloadAll.length}] OK\r`);
  }
  console.log(`\n   Серверге сәтті жүктелді: ${synced} тауар`);

  // 4/4 Final DB verification
  const stats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN image_url IS NOT NULL AND image_url != '' THEN 1 ELSE 0 END) AS with_img,
      SUM(CASE WHEN attrs_json LIKE '%descKk%' THEN 1 ELSE 0 END) AS with_desc,
      SUM(CASE WHEN certificate IS NOT NULL AND certificate != '' THEN 1 ELSE 0 END) AS with_cert
    FROM products
  `).get();
  db.close();
  console.log('4/4 База нәтижесі:', JSON.stringify(stats));
  console.log('ДАЙЫН! Барлық тауарлар суретпен және сипаттамамен жаңартылды.');
}

main().catch(err => {
  console.error('ҚАТЕ:', err?.message || err);
  process.exit(1);
});
