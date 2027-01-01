// Zaurbek (Shymkent) — Free-friendly Email & WhatsApp OTP Channels (zero external deps)
// Supports:
//   Email:    Resend API (RESEND_API_KEY), Brevo API (BREVO_API_KEY), or EMAIL_WEBHOOK_URL
//   WhatsApp: Meta Cloud API (WHATSAPP_CLOUD_TOKEN + WHATSAPP_PHONE_ID), Green-API (GREEN_API_INSTANCE_ID + GREEN_API_TOKEN),
//             WHATSAPP_WEBHOOK_URL (WAHA/custom), or zero-cost WhatsApp link fallback when no API key is set.

export function createAuthChannels({
  emailFrom = 'Zaurbek.kz <noreply@zaurbek.kz>',
  resendApiKey = '',
  brevoApiKey = '',
  emailWebhookUrl = '',
  emailWebhookToken = '',
  wahaUrl = '',
  wahaApiKey = '',
  wahaSession = 'default',
  whatsappCloudToken = '',
  whatsappPhoneId = '',
  greenApiInstanceId = '',
  greenApiToken = '',
  greenApiUrl = 'https://api.green-api.com',
  whatsappWebhookUrl = '',
  whatsappWebhookToken = '',
  storeWhatsappPhone = '77022100532',
  demoModeEnv = '',
} = {}) {
  const emailProvider = resendApiKey ? 'resend' : (brevoApiKey ? 'brevo' : (emailWebhookUrl ? 'webhook' : 'demo'));
  const hasRealEmail = emailProvider !== 'demo';
  const waProvider = wahaUrl
    ? 'waha'
    : ((whatsappCloudToken && whatsappPhoneId)
      ? 'meta_cloud'
      : ((greenApiInstanceId && greenApiToken) ? 'green_api' : (whatsappWebhookUrl ? 'webhook' : 'demo')));
  const hasRealWa = waProvider !== 'demo';
  const forceDemo = demoModeEnv === '1';

  function getStatus() {
    return {
      emailProvider,
      emailConfigured: hasRealEmail && !forceDemo,
      emailDemoMode: forceDemo || !hasRealEmail,
      whatsappProvider: waProvider,
      whatsappConfigured: hasRealWa && !forceDemo,
      whatsappDemoMode: forceDemo || !hasRealWa,
    };
  }

  async function sendEmailOtp(email, code) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const subject = `Zaurbek.kz — Кіру коды: ${code}`;
    const text = `Сәлеметсіз бе!\n\nZaurbek.kz дүкеніне кіру коды: ${code}\nКод 5 минут жарамды. Кодты ешкімге айтпаңыз.\n\nЗдравствуйте! Код входа в Zaurbek.kz: ${code}`;
    const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px">
      <div style="font-size:18px;font-weight:900;color:#E53935;margin-bottom:8px">Заурбек • zaurbek.kz</div>
      <p style="font-size:14px;color:#0f172a;margin:0 0 12px">Кіру / тіркелу растау коды (Код подтверждения):</p>
      <div style="font-size:32px;font-weight:900;letter-spacing:8px;text-align:center;background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:14px;color:#0f172a">${code}</div>
      <p style="font-size:12px;color:#64748b;margin:14px 0 0">Код 5 минут жарамды. Егер сіз сұратпасаңыз, бұл хатты елемеңіз.</p>
    </div>`;

    if (forceDemo || !hasRealEmail) {
      return { sent: true, channel: 'email', provider: 'demo', demoMode: true };
    }

    if (emailProvider === 'resend') {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from: emailFrom, to: [cleanEmail], subject, html, text }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw Object.assign(new Error(`Email жіберу қатесі (Resend): ${j.message || r.status}`), { status: 502 });
      }
      return { sent: true, channel: 'email', provider: 'resend', demoMode: false };
    }

    if (emailProvider === 'brevo') {
      const fromEmail = (emailFrom.match(/<([^>]+)>/)?.[1] || emailFrom).trim();
      const fromName = emailFrom.includes('<') ? emailFrom.split('<')[0].trim() : 'Zaurbek.kz';
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: fromName || 'Zaurbek.kz', email: fromEmail },
          to: [{ email: cleanEmail }],
          subject,
          htmlContent: html,
          textContent: text,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw Object.assign(new Error(`Email жіберу қатесі (Brevo): ${j.message || r.status}`), { status: 502 });
      }
      return { sent: true, channel: 'email', provider: 'brevo', demoMode: false };
    }

    const headers = { 'Content-Type': 'application/json' };
    if (emailWebhookToken) headers['Authorization'] = `Bearer ${emailWebhookToken}`;
    const r = await fetch(emailWebhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: cleanEmail, subject, text, html, code }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Object.assign(new Error(`Email webhook HTTP ${r.status}`), { status: 502 });
    return { sent: true, channel: 'email', provider: 'webhook', demoMode: false };
  }

  function normalizeWaDigits(phone) {
    const d = String(phone || '').replace(/\D/g, '');
    if (d.length === 11 && d.startsWith('8')) return '7' + d.slice(1);
    if (d.length === 10 && d.startsWith('7')) return '7' + d;
    return d;
  }

  async function sendWhatsAppMessage(phone, text) {
    const kzDigits = normalizeWaDigits(phone);
    const bodyText = String(text || '').trim();
    const waLink = kzDigits
      ? `https://wa.me/${kzDigits}?text=${encodeURIComponent(bodyText)}`
      : `https://wa.me/${String(storeWhatsappPhone).replace(/\D/g, '')}?text=${encodeURIComponent(bodyText)}`;

    if (!kzDigits || kzDigits.length < 10) {
      return { sent: false, channel: 'whatsapp', provider: waProvider, demoMode: true, reason: 'invalid_phone', waLink };
    }
    if (forceDemo || !hasRealWa) {
      return { sent: false, channel: 'whatsapp', provider: 'demo', demoMode: true, reason: 'whatsapp_api_not_configured', waLink };
    }

    try {
      if (waProvider === 'meta_cloud') {
        const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(whatsappPhoneId)}/messages`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${whatsappCloudToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: kzDigits,
            type: 'text',
            text: { body: bodyText },
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          return { sent: false, channel: 'whatsapp', provider: 'meta_cloud', demoMode: false, error: j.error?.message || `HTTP ${r.status}`, waLink };
        }
        return { sent: true, channel: 'whatsapp', provider: 'meta_cloud', demoMode: false, waLink };
      }

      if (waProvider === 'waha') {
        const base = String(wahaUrl).replace(/\/+$/, '');
        const headers = { 'Content-Type': 'application/json' };
        if (wahaApiKey) headers['X-Api-Key'] = wahaApiKey;
        const r = await fetch(`${base}/api/sendText`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            session: wahaSession || 'default',
            chatId: `${kzDigits}@c.us`,
            text: bodyText,
          }),
          signal: AbortSignal.timeout(12000),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          return { sent: false, channel: 'whatsapp', provider: 'waha', demoMode: false, error: j.message || j.error || `HTTP ${r.status}`, waLink };
        }
        return { sent: true, channel: 'whatsapp', provider: 'waha', demoMode: false, idMessage: j.id || j._data?.id?.id || null, waLink };
      }

      if (waProvider === 'green_api') {
        const base = String(greenApiUrl || 'https://api.green-api.com').replace(/\/+$/, '');
        const url = `${base}/waInstance${encodeURIComponent(greenApiInstanceId)}/sendMessage/${encodeURIComponent(greenApiToken)}`;
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: `${kzDigits}@c.us`, message: bodyText }),
          signal: AbortSignal.timeout(10000),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          return { sent: false, channel: 'whatsapp', provider: 'green_api', demoMode: false, error: j.message || `HTTP ${r.status}`, waLink };
        }
        return { sent: true, channel: 'whatsapp', provider: 'green_api', demoMode: false, idMessage: j.idMessage || null, waLink };
      }

      const headers = { 'Content-Type': 'application/json' };
      if (whatsappWebhookToken) headers['Authorization'] = `Bearer ${whatsappWebhookToken}`;
      const r = await fetch(whatsappWebhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone: '+' + kzDigits, chatId: `${kzDigits}@c.us`, message: bodyText, text: bodyText }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        return { sent: false, channel: 'whatsapp', provider: 'webhook', demoMode: false, error: `HTTP ${r.status}`, waLink };
      }
      return { sent: true, channel: 'whatsapp', provider: 'webhook', demoMode: false, waLink };
    } catch (err) {
      return { sent: false, channel: 'whatsapp', provider: waProvider, demoMode: false, error: err.message || 'network_error', waLink };
    }
  }

  async function sendWhatsAppOtp(phone, code) {
    const digits = normalizeWaDigits(phone);
    const text = `Zaurbek.kz кіру коды: *${code}*\nКод 5 минут жарамды. Ешкімге айтпаңыз / Код входа: *${code}*.`;
    const waLink = `https://wa.me/${String(storeWhatsappPhone).replace(/\D/g, '')}?text=${encodeURIComponent(`Zaurbek.kz кіруімді растаймын. Код: ${code}`)}`;

    if (forceDemo || !hasRealWa) {
      return { sent: true, channel: 'whatsapp', provider: 'demo', demoMode: true, waLink };
    }

    const res = await sendWhatsAppMessage(digits, text);
    if (!res.sent) {
      throw Object.assign(new Error(`WhatsApp жіберу қатесі (${res.provider}): ${res.error || 'failed'}`), { status: 502 });
    }
    return { sent: true, channel: 'whatsapp', provider: res.provider, demoMode: false, idMessage: res.idMessage || null };
  }

  return {
    getStatus,
    sendEmailOtp,
    sendWhatsAppOtp,
    sendWhatsAppMessage,
  };
}
