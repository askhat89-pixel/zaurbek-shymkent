/**
 * Zaurbek.kz — Canonical Commerce Rules (Single Source of Truth)
 * - Cashback: 2% strictly on sold goods subtotal (excluding delivery fee & VAT)
 *   NO wholesale percentage discounts (5+ -10% and 10+ -5% removed).
 * - Delivery:
 *   • Pickup (өзі алып кету): 0 ₸
 *   • Light cargo (≤ 50 kg, ≤ 0.35 m³, no heavy building materials): 2 000 ₸ flat across all Shymkent districts
 *   • Heavy / bulky cargo (cement, drywall, AlinEX, profiles, >50 kg or >0.35 m³):
 *     Base Gazelle/Porter 4 500 ₸ + 1 500 ₸ per extra 300 kg over 100 kg + 1 000 ₸ per extra 1 m³ over 1 m³
 */

export const CASHBACK_ENABLED = String(process.env.CASHBACK_ENABLED || 'false') === 'true';
export const CASHBACK_RATE = CASHBACK_ENABLED ? 0.02 : 0;
export const LIGHT_DELIVERY_FEE = 2000;
export const HEAVY_BASE_FEE = 4500;
export const HEAVY_WEIGHT_STEP_KG = 300;
export const HEAVY_WEIGHT_STEP_FEE = 1500;
export const HEAVY_VOL_STEP_FEE = 1000;

export const HEAVY_REGEX = /цемент|гипсокартон|гкл|knauf|alinex|профиль|штукатур|шпаклев|клей|кирпич|арматур|пескобетон|наливной|қоспа|сухая смесь|плитк/i;

export function estimateItemShipping(item = {}) {
  const qty = Math.max(1, Number(item.qty) || 1);
  const title = String(item.title || item.titleKk || item.name || '').trim();
  const isHeavyFlag = Boolean(item.heavy) || HEAVY_REGEX.test(title);
  let unitW = Number(item.weightKg || item.weight_kg || 0);
  let unitV = Number(item.volumeM3 || item.volume_m3 || 0);
  if (!unitW) {
    if (/цемент|alinex|штукатур|шпаклев|клей|қоспа/i.test(title)) unitW = 25;
    else if (/гипсокартон|гкл/i.test(title)) unitW = 28;
    else if (/профиль/i.test(title)) unitW = 2.5;
    else if (/кабель|ввгнг|пвс|сип/i.test(title)) unitW = 7;
    else unitW = 0.8;
  }
  if (!unitV) {
    if (/гипсокартон|гкл/i.test(title)) unitV = 0.04;
    else if (/профиль/i.test(title)) unitV = 0.015;
    else if (/цемент|alinex|штукатур|шпаклев|клей|қоспа/i.test(title)) unitV = 0.02;
    else if (/кабель|ввгнг|пвс|сип/i.test(title)) unitV = 0.018;
    else unitV = 0.004;
  }
  return {
    weightKg: +(unitW * qty).toFixed(2),
    volumeM3: +(unitV * qty).toFixed(3),
    heavy: isHeavyFlag,
  };
}

export function calcDeliveryFee({ items = [], deliveryType = 'delivery' } = {}) {
  if (!Array.isArray(items) || items.length === 0 || deliveryType === 'pickup') {
    return { fee: 0, mode: 'pickup', weightKg: 0, volumeM3: 0, breakdown: 'Өзі алып кету — 0 ₸' };
  }
  let weightKg = 0;
  let volumeM3 = 0;
  let hasHeavy = false;
  for (const it of items) {
    const est = estimateItemShipping(it);
    weightKg += est.weightKg;
    volumeM3 += est.volumeM3;
    if (est.heavy) hasHeavy = true;
  }
  weightKg = +weightKg.toFixed(1);
  volumeM3 = +volumeM3.toFixed(2);
  if (!hasHeavy && weightKg <= 50 && volumeM3 <= 0.35) {
    return {
      fee: LIGHT_DELIVERY_FEE,
      mode: 'light',
      weightKg,
      volumeM3,
      breakdown: `Жеңіл тауар (${weightKg} кг, ${volumeM3} м³) — 2 000 ₸`,
    };
  }
  const extraW = weightKg > 100 ? Math.ceil((weightKg - 100) / HEAVY_WEIGHT_STEP_KG) * HEAVY_WEIGHT_STEP_FEE : 0;
  const extraV = volumeM3 > 1 ? Math.ceil(volumeM3 - 1) * HEAVY_VOL_STEP_FEE : 0;
  const fee = HEAVY_BASE_FEE + extraW + extraV;
  return {
    fee,
    mode: 'heavy',
    weightKg,
    volumeM3,
    breakdown: `Ауыр/көлемді жүк (${weightKg} кг, ${volumeM3} м³): база ${HEAVY_BASE_FEE} ₸${extraW ? ` + салмақ ${extraW} ₸` : ''}${extraV ? ` + көлем ${extraV} ₸` : ''}`,
  };
}

export function calcCashback(goodsSubtotal) {
  return Math.max(0, Math.round((Number(goodsSubtotal) || 0) * CASHBACK_RATE));
}
