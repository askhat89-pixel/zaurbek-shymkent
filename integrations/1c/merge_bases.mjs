/**
 * Zaurbek.kz — 3-base 1C 8.3 Product Deduplication & Stock Sum Engine
 * Bases:
 *   1. ip     — ИП БАТЫРХАН
 *   2. too    — ТОО «Electicity SHYM»
 *   3. store2 — Екінші қойма / дүкен
 *
 * Rule: Identical products across bases merge into 1 unified card with SUMMED stock
 * while preserving exact per-base stock/price/cost breakdown in attrs.bases.
 */
import crypto from 'node:crypto';

export const BASE_PRIORITY = { ip: 1, store2: 2, too: 3 };

export function normBarcode(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 14 ? digits : '';
}

export function normSku(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  // Skip generic auto-increment internal 1C codes like 00000123 or УТ-00001234 when matching across separate bases
  if (/^(?:[А-ЯA-Z]{0,3}-?)?0{2,}\d+$/.test(s)) return '';
  if (s.length < 3) return '';
  return s;
}

export function normTitleKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[×хx∗*]/g, 'x')
    .replace(/,/g, '.')
    .replace(/ё/g, 'е')
    .replace(/қ/g, 'к').replace(/ғ/g, 'г').replace(/ү|ұ/g, 'у').replace(/ә/g, 'а')
    .replace(/ө/g, 'о').replace(/ң/g, 'н').replace(/і/g, 'и').replace(/һ/g, 'х')
    .replace(/[^a-zа-я0-9.x]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function makeMergeKey(item) {
  const bc = normBarcode(item.barcode);
  if (bc) return 'bc:' + bc;
  const sku = normSku(item.article || item.sku);
  const titleKey = normTitleKey(item.titleKk || item.titleRu || item.title || item.name);
  if (sku) return 'sku:' + sku;
  return 'title:' + titleKey;
}

export function makeStableId(mergeKey, skuRaw) {
  const cleanSku = normSku(skuRaw).replace(/[^A-Z0-9_-]/g, '');
  if (mergeKey.startsWith('sku:') && cleanSku && cleanSku.length <= 32) {
    return '1C-' + cleanSku;
  }
  const h = crypto.createHash('sha1').update(mergeKey).digest('hex').slice(0, 12).toUpperCase();
  return '1C-M-' + h;
}

/**
 * Merges products fetched from up to 3 separate 1C 8.3 databases into unified cards.
 * @param {Array<Object>} items - Each item should include { baseKey: 'ip'|'too'|'store2', baseLabel, titleKk, titleRu, price, costPrice, stock, unit, sku, article, barcode, category, manufacturer }
 */
export function mergeProductsAcrossBases(items) {
  const byKey = new Map();
  const byTitleFallback = new Map();

  for (const raw of items) {
    const title = String(raw.titleKk || raw.titleRu || raw.title || '').trim();
    if (!title) continue;
    const baseKey = raw.baseKey || raw.sellerId || 'ip';
    const titleKey = normTitleKey(title);
    let key = makeMergeKey(raw);

    // Cross-match: if Base 1 had barcode/sku and Base 2 only had exact same normalized title, merge them too!
    let bucket = byKey.get(key) || (titleKey ? byTitleFallback.get(titleKey) : null);
    if (!bucket) {
      bucket = {
        key,
        titleKey,
        entries: [],
      };
      byKey.set(key, bucket);
      if (titleKey) byTitleFallback.set(titleKey, bucket);
    } else if (!byKey.has(key)) {
      byKey.set(key, bucket);
    }
    bucket.entries.push({ ...raw, baseKey, title });
  }

  const merged = [];
  let combinedCount = 0;

  for (const bucket of new Set(byKey.values())) {
    const entries = bucket.entries.slice().sort((a, b) => (BASE_PRIORITY[a.baseKey] || 9) - (BASE_PRIORITY[b.baseKey] || 9));
    if (entries.length > 1) combinedCount += entries.length - 1;

    const primary = entries[0];
    let totalStock = 0;
    let pickedPrice = 0;
    let costNum = 0;
    let costDen = 0;
    let costSimpleSum = 0;
    let costSimpleCnt = 0;
    const basesMap = {};
    let bestSku = '';
    let bestBarcode = '';
    let bestManufacturer = '';
    let bestUnit = 'дана';
    let category = primary.category || 'electro';

    for (const e of entries) {
      const st = Math.max(0, Math.round(Number(e.stock) || 0));
      const pr = Math.max(0, Math.round(Number(e.price) || 0));
      const cp = Math.max(0, Math.round(Number(e.costPrice) || 0));
      totalStock += st;
      if (!pickedPrice && pr > 0) pickedPrice = pr;
      if (cp > 0) {
        costSimpleSum += cp;
        costSimpleCnt += 1;
        if (st > 0) {
          costNum += cp * st;
          costDen += st;
        }
      }
      if (!bestSku && (e.article || e.sku)) bestSku = String(e.article || e.sku).trim();
      if (!bestBarcode && e.barcode) bestBarcode = normBarcode(e.barcode);
      if (!bestManufacturer && e.manufacturer) bestManufacturer = String(e.manufacturer).trim();
      if (e.unit && bestUnit === 'дана') bestUnit = String(e.unit).trim();
      if (e.category === 'build') category = 'build';

      const prevB = basesMap[e.baseKey];
      basesMap[e.baseKey] = {
        label: e.baseLabel || (e.baseKey === 'too' ? 'ТОО «Electicity SHYM»' : e.baseKey === 'store2' ? 'Екінші қойма' : 'ИП БАТЫРХАН'),
        stock: (prevB ? prevB.stock : 0) + st,
        price: pr || (prevB ? prevB.price : 0),
        costPrice: cp || (prevB ? prevB.costPrice : 0),
        sku: String(e.article || e.sku || (prevB ? prevB.sku : '')).trim(),
      };
    }

    const finalCost = costDen > 0
      ? Math.round(costNum / costDen)
      : (costSimpleCnt > 0 ? Math.round(costSimpleSum / costSimpleCnt) : 0);

    // Retail card defaults to 'ip' if present in IP or Store2, else 'too' (buyer checkout still lets B2B choose IP vs TOO!)
    const sellerId = (basesMap.ip || basesMap.store2) ? 'ip' : 'too';
    const id = makeStableId(bucket.key, bestSku);

    merged.push({
      id,
      sku: bestSku || id,
      sellerId,
      category,
      titleKk: primary.titleKk || primary.title,
      titleRu: primary.titleRu || primary.title,
      price: pickedPrice,
      costPrice: finalCost,
      stock: totalStock,
      unit: bestUnit || 'дана',
      manufacturer: bestManufacturer,
      source: '1c',
      attrs: {
        barcode: bestBarcode || undefined,
        mergedFrom: Object.keys(basesMap),
        bases: basesMap,
      },
    });
  }

  return {
    products: merged,
    stats: {
      rawRows: items.length,
      uniqueProducts: merged.length,
      mergedDuplicates: combinedCount,
      totalStock: merged.reduce((s, p) => s + p.stock, 0),
    },
  };
}
