// Zaurbek (Shymkent) — SMS OTP Provider (Mobizon.kz + Generic Webhook + Demo fallback)
// Zero external dependencies (uses Node 22 built-in fetch).

export function createSmsSender({
  mobizonApiKey = '',
  mobizonSender = '',
  mobizonDomain = 'api.mobizon.kz',
  webhookUrl = '',
  webhookToken = '',
  demoModeEnv = '',
} = {}) {
  const hasMobizon = Boolean(mobizonApiKey);
  const hasWebhook = Boolean(webhookUrl);
  const hasRealProvider = hasMobizon || hasWebhook;
  const demoMode = demoModeEnv === '1' || (!hasRealProvider && demoModeEnv !== '0');
  const provider = hasMobizon ? 'mobizon' : (hasWebhook ? 'webhook' : 'demo');

  async function sendOtp(phone, code) {
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    const text = `Zaurbek.kz: кіру коды ${code}. Кодты ешкімге айтпаңыз / Код входа ${code}.`;

    if (demoMode) {
      return { sent: true, provider: 'demo', demoMode: true };
    }

    if (hasMobizon) {
      const endpoint = `https://${mobizonDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/service/message/sendSmsMessage?apiKey=${encodeURIComponent(mobizonApiKey)}&output=json`;
      const params = new URLSearchParams({
        recipient: cleanPhone,
        text,
      });
      if (mobizonSender) params.set('from', mobizonSender);

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: params.toString(),
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json.code !== 0 && json.code !== undefined)) {
        const msg = json.message || `Mobizon HTTP ${res.status}`;
        throw Object.assign(new Error(`SMS жіберу қатесі (Mobizon): ${msg}`), { status: 502 });
      }
      return { sent: true, provider: 'mobizon', messageId: json.data?.messageId || null, demoMode: false };
    }

    if (hasWebhook) {
      const headers = { 'Content-Type': 'application/json' };
      if (webhookToken) headers['Authorization'] = `Bearer ${webhookToken}`;
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone: '+' + cleanPhone, code, text }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        throw Object.assign(new Error(`SMS webhook HTTP ${res.status}`), { status: 502 });
      }
      return { sent: true, provider: 'webhook', demoMode: false };
    }

    throw Object.assign(new Error('SMS провайдері бапталмаған (MOBIZON_API_KEY немесе SMS_WEBHOOK_URL)'), { status: 503 });
  }

  return {
    provider,
    configured: hasRealProvider,
    demoMode,
    sendOtp,
  };
}
