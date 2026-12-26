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

export function computeHalykSecretHash(orderId, invoiceId, clientSecret) {
  return crypto
    .createHmac('sha256', String(clientSecret || ''))
    .update(`halyk:${orderId}:${invoiceId}`)
    .digest('hex')
    .slice(0, 32);
}

export function toHalykInvoiceId(orderId) {
  const digits = String(orderId || '').replace(/\D/g, '');
  if (!digits) {
    const h = crypto.createHash('sha256').update(String(orderId)).digest('hex');
    return String(parseInt(h.slice(0, 8), 16)).slice(0, 12).padStart(6, '0');
  }
  return digits.padStart(6, '0').slice(-15);
}

export function createPaymentGateway({
  freedomMerchantId = '',
  freedomSecretKey = '',
  freedomTestMode = '1',
  freedomApiUrl = 'https://api.freedompay.money/init_payment.php',
  halykClientId = '',
  halykClientSecret = '',
  halykTerminalId = '',
  halykTestMode = '1',
  kaspiPayLink = '',
  kaspiApiUrl = '',
  kaspiApiToken = '',
  kaspiWebhookSecret = '',
  webhookSecret = '',
  publicBaseUrl = '',
  storeSiteUrl = 'https://zaurbek.kz',
} = {}) {
  const hasFreedom = Boolean(freedomMerchantId && freedomSecretKey);
  const hasHalyk = Boolean(halykClientId && halykClientSecret && halykTerminalId);
  const cleanKaspiLink = /^https:\/\/(pay\.)?kaspi\.kz\//i.test(String(kaspiPayLink || '').trim())
    ? String(kaspiPayLink).trim()
    : '';
  const hasKaspiLink = Boolean(cleanKaspiLink);
  const hasKaspiApi = Boolean(kaspiApiUrl && kaspiApiToken);
  const hasKaspi = hasKaspiLink || hasKaspiApi;
  const halykIsTest = halykTestMode === '1';
  const halykOauthUrl = halykIsTest
    ? 'https://test-epay-oauth.epayment.kz/oauth2/token'
    : 'https://epay-oauth.homebank.kz/oauth2/token';
  const halykApiBase = halykIsTest
    ? 'https://test-epay-api.epayment.kz'
    : 'https://epay-api.homebank.kz';
  const halykScriptUrl = halykIsTest
    ? 'https://test-epay.epayment.kz/payform/payment-api.js'
    : 'https://epay.homebank.kz/payform/payment-api.js';

  function getPublicStatus() {
    const providers = [];
    if (hasKaspi) providers.push('kaspi');
    if (hasHalyk) providers.push('halyk');
    if (hasFreedom) providers.push('freedompay');
    return {
      onlineCardEnabled: hasFreedom || hasHalyk || hasKaspi,
      providers,
      provider: hasHalyk ? 'halyk' : (hasFreedom ? 'freedompay' : (hasKaspi ? 'kaspi' : 'demo')),
      kaspiPayEnabled: hasKaspi,
      kaspiMode: hasKaspiApi ? 'api' : (hasKaspiLink ? 'link' : 'demo'),
      kaspiPayLink: cleanKaspiLink,
      freedomPayEnabled: hasFreedom,
      freedomTestMode: freedomTestMode === '1',
      halykPayEnabled: hasHalyk,
      halykTestMode: halykIsTest,
      testMode: hasHalyk ? halykIsTest : (hasFreedom ? (freedomTestMode === '1') : !hasKaspi),
      webhookConfigured: Boolean(webhookSecret || kaspiWebhookSecret),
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

  async function initHalykPayment(order, opts = {}) {
    if (!hasHalyk) {
      throw Object.assign(new Error('Halyk ePay бапталмаған (HALYK_EPAY_CLIENT_ID / CLIENT_SECRET / TERMINAL_ID)'), { status: 503 });
    }
    const base = String(publicBaseUrl || '').replace(/\/+$/, '');
    const site = String(storeSiteUrl || 'https://zaurbek.kz').replace(/\/+$/, '');
    const invoiceId = toHalykInvoiceId(order.id);
    const amount = Number(order.total || 0);
    const secretHash = computeHalykSecretHash(order.id, invoiceId, halykClientSecret);
    const postLink = base
      ? `${base}/api/payments/halyk/callback?orderId=${encodeURIComponent(order.id)}`
      : '';
    const failurePostLink = postLink;

    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'payment',
      client_id: halykClientId,
      client_secret: halykClientSecret,
      invoiceID: invoiceId,
      secret_hash: secretHash,
      amount: String(amount),
      currency: 'KZT',
      terminal: halykTerminalId,
    });
    if (postLink) {
      form.set('postLink', postLink);
      form.set('failurePostLink', failurePostLink);
    }

    const tokRes = await fetch(halykOauthUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      body: form.toString(),
      signal: AbortSignal.timeout(12000),
    });
    const auth = await tokRes.json().catch(() => ({}));
    if (!tokRes.ok || !auth.access_token) {
      throw Object.assign(new Error(`Halyk ePay OAuth қатесі: ${auth.error_description || auth.message || tokRes.status}`), { status: 502 });
    }

    const description = String(opts.description || `Заурбек (Шымкент) — ${order.id}`).slice(0, 120);
    const lang = opts.lang === 'ru' ? 'rus' : 'kaz';

    // Optional Halyk QR API mode
    if (opts.mode === 'qr') {
      const qrRes = await fetch(`${halykApiBase}/payment/qr/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${auth.access_token}`,
        },
        body: JSON.stringify({
          payerPhone: String(order.phone || '').replace(/\D/g, ''),
          postLink,
          failurePostLink,
          description,
          data: JSON.stringify({ statement: { name: order.buyer || 'Сатып алушы', invoiceID: invoiceId } }),
          language: lang === 'rus' ? 'ru' : 'kk',
        }),
        signal: AbortSignal.timeout(12000),
      });
      const qrJson = await qrRes.json().catch(() => ({}));
      if (!qrRes.ok || !qrJson.qrcode) {
        throw Object.assign(new Error(`Halyk QR қатесі: ${qrJson.message || qrRes.status}`), { status: 502 });
      }
      return {
        provider: 'halyk',
        mode: 'qr',
        invoiceId,
        qrCode: qrJson.qrcode,
        status: qrJson.status || 'NEW',
        testMode: halykIsTest,
      };
    }

    const paymentObject = {
      invoiceId,
      invoiceIdAlt: invoiceId,
      backLink: opts.successUrl || `${site}/?paid=${encodeURIComponent(order.id)}`,
      failureBackLink: opts.failureUrl || `${site}/?pay_error=${encodeURIComponent(order.id)}`,
      postLink,
      failurePostLink,
      language: lang,
      description,
      terminal: halykTerminalId,
      amount,
      currency: 'KZT',
      phone: String(order.phone || '').replace(/\D/g, ''),
      auth,
    };

    return {
      provider: 'halyk',
      mode: 'payform',
      invoiceId,
      scriptUrl: halykScriptUrl,
      paymentObject,
      testMode: halykIsTest,
    };
  }

  function verifyHalykCallback(orderId, body) {
    if (!hasHalyk) return false;
    const suppliedHash = String(body?.secret_hash || '');
    const invoiceId = String(body?.invoiceId || body?.invoiceID || toHalykInvoiceId(orderId));
    if (!suppliedHash || !orderId) return false;
    const expected = computeHalykSecretHash(orderId, invoiceId, halykClientSecret);
    return safeEqual(suppliedHash, expected);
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

  async function initKaspiPayment(order, opts = {}) {
    if (!hasKaspi) {
      throw Object.assign(new Error('Kaspi Pay бапталмаған (KASPI_PAY_LINK немесе KASPI_PAY_API_URL / KASPI_PAY_TOKEN)'), { status: 503 });
    }
    if (hasKaspiApi) {
      const base = String(publicBaseUrl || '').replace(/\/+$/, '');
      const r = await fetch(kaspiApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Token': kaspiApiToken,
        },
        body: JSON.stringify({
          orderId: String(order.id),
          amount: Number(order.total || 0),
          currency: 'KZT',
          phone: String(order.phone || '').replace(/\D/g, ''),
          description: String(opts.description || `Заурбек (Шымкент) — ${order.id}`).slice(0, 140),
          callbackUrl: base ? `${base}/api/payments/kaspi/callback` : '',
        }),
        signal: AbortSignal.timeout(12000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || (!j.redirectUrl && !j.paymentUrl && !j.qrCode)) {
        throw Object.assign(new Error(`Kaspi Pay API қатесі: ${j.message || r.status}`), { status: 502 });
      }
      return {
        provider: 'kaspi',
        mode: 'api',
        paymentId: j.paymentId || j.id || order.id,
        redirectUrl: j.redirectUrl || j.paymentUrl || '',
        qrCode: j.qrCode || '',
        awaitManualConfirm: false,
        testMode: false,
      };
    }
    return {
      provider: 'kaspi',
      mode: 'link',
      paymentId: order.id,
      redirectUrl: cleanKaspiLink,
      awaitManualConfirm: true,
      testMode: false,
    };
  }

  function verifyKaspiCallback(supplied) {
    const secret = kaspiWebhookSecret || webhookSecret;
    if (!secret) return false;
    return safeEqual(supplied, secret);
  }

  function verifyWebhookSecret(supplied) {
    if (!webhookSecret) return false;
    return safeEqual(supplied, webhookSecret);
  }

  return {
    hasFreedom,
    hasHalyk,
    hasKaspi,
    hasKaspiLink,
    hasKaspiApi,
    hasOnlinePay: hasFreedom || hasHalyk || hasKaspi,
    getPublicStatus,
    initFreedomPayment,
    initHalykPayment,
    initKaspiPayment,
    verifyHalykCallback,
    verifyFreedomCallback,
    verifyKaspiCallback,
    buildFreedomXmlResponse,
    verifyWebhookSecret,
  };
}
