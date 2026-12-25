// Zaurbek (Shymkent) — Online Payments (Freedom Pay / PayBox.kz + Generic Webhook)
// Zero external dependencies (uses Node 22 crypto + fetch).
import crypto from 'node:crypto';

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function computeFreedomSig(scriptName, params, secretKey) {
  const keys = Object.keys(params)
    .filter(k => k !== 'pg_sig' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort();
  const parts = [scriptName];
  for (const k of keys) parts.push(String(params[k]));
  parts.push(String(secretKey));
  return crypto.createHash('md5').update(parts.join(';'), 'utf-8').digest('hex');
}

function extractXmlTag(xml, tag) {
  const m = String(xml || '').match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createPaymentGateway({
  freedomMerchantId = '',
  freedomSecretKey = '',
  freedomTestMode = '1',
  freedomApiUrl = 'https://api.freedompay.money/init_payment.php',
  webhookSecret = '',
  publicBaseUrl = '',
  storeSiteUrl = 'https://zaurbek.kz',
} = {}) {
  const hasFreedom = Boolean(freedomMerchantId && freedomSecretKey);

  function getPublicStatus() {
    return {
      onlineCardEnabled: hasFreedom,
      provider: hasFreedom ? 'freedompay' : 'demo',
      testMode: freedomTestMode === '1',
      webhookConfigured: Boolean(webhookSecret),
      invoiceEnabled: true,
    };
  }

  async function initFreedomPayment(order, opts = {}) {
    if (!hasFreedom) {
      throw Object.assign(new Error('Freedom Pay бапталмаған (FREEDOMPAY_MERCHANT_ID / FREEDOMPAY_SECRET_KEY)'), { status: 503 });
    }
    const base = String(publicBaseUrl || '').replace(/\/+$/, '');
    const site = String(storeSiteUrl || 'https://zaurbek.kz').replace(/\/+$/, '');
    const params = {
      pg_order_id: String(order.id),
      pg_merchant_id: String(freedomMerchantId),
      pg_amount: String(Number(order.total || 0).toFixed(2)),
      pg_currency: 'KZT',
      pg_description: String(opts.description || `Заурбек (Шымкент) — Тапсырыс ${order.id}`).slice(0, 180),
      pg_salt: crypto.randomBytes(8).toString('hex'),
      pg_testing_mode: freedomTestMode === '1' ? '1' : '0',
      pg_language: opts.lang === 'ru' ? 'ru' : 'kz',
    };
    const phoneDigits = String(order.phone || '').replace(/\D/g, '');
    if (phoneDigits.length >= 10) params.pg_user_phone = phoneDigits;
    if (base) {
      params.pg_result_url = `${base}/api/payments/freedompay/callback`;
      params.pg_request_method = 'POST';
    }
    params.pg_success_url = opts.successUrl || `${site}/?paid=${encodeURIComponent(order.id)}`;
    params.pg_failure_url = opts.failureUrl || `${site}/?pay_error=${encodeURIComponent(order.id)}`;

    params.pg_sig = computeFreedomSig('init_payment.php', params, freedomSecretKey);

    const res = await fetch(freedomApiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(12000),
    });
    const xml = await res.text();
    const status = extractXmlTag(xml, 'pg_status');
    const redirectUrl = extractXmlTag(xml, 'pg_redirect_url');
    const paymentId = extractXmlTag(xml, 'pg_payment_id');
    const errDesc = extractXmlTag(xml, 'pg_error_description');
    if (status !== 'ok' || !redirectUrl) {
      throw Object.assign(new Error(`Freedom Pay қатесі: ${errDesc || status || res.status}`), { status: 502 });
    }
    return {
      provider: 'freedompay',
      paymentId,
      redirectUrl,
      testMode: freedomTestMode === '1',
    };
  }

  function verifyFreedomCallback(scriptName, params) {
    if (!hasFreedom) return false;
    const supplied = String(params?.pg_sig || '').toLowerCase();
    if (!supplied) return false;
    const expected = computeFreedomSig(scriptName, params, freedomSecretKey).toLowerCase();
    return safeEqual(supplied, expected);
  }

  function buildFreedomXmlResponse(scriptName, { status = 'ok', description = 'OK' } = {}) {
    const resp = {
      pg_status: status,
      pg_description: description,
      pg_salt: crypto.randomBytes(6).toString('hex'),
    };
    const sig = hasFreedom ? computeFreedomSig(scriptName, resp, freedomSecretKey) : '';
    return `<?xml version="1.0" encoding="utf-8"?>\n<response><pg_status>${escapeXml(resp.pg_status)}</pg_status><pg_description>${escapeXml(resp.pg_description)}</pg_description><pg_salt>${escapeXml(resp.pg_salt)}</pg_salt><pg_sig>${escapeXml(sig)}</pg_sig></response>`;
  }

  function verifyWebhookSecret(supplied) {
    if (!webhookSecret) return false;
    return safeEqual(supplied, webhookSecret);
  }

  return {
    hasFreedom,
    getPublicStatus,
    initFreedomPayment,
    verifyFreedomCallback,
    buildFreedomXmlResponse,
    verifyWebhookSecret,
  };
}
