export function escHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtMoney(n) {
  return `${Number(n || 0).toLocaleString('ru-RU').replaceAll(',', ' ')} ₸`;
}

const STATUS_NAMES = {
  '-1': '⏳ Төлем күтілуде',
  '0': '🆕 Жаңа тапсырыс',
  '1': '📦 Жиналуда',
  '2': '🚚 Курьерде',
  '3': '✅ Жеткізілді',
};

export function createTelegramNotifier({ botToken, adminChatId }) {
  const configured = Boolean(botToken && adminChatId);

  async function callApi(method, payload) {
    if (!configured) return { sent: false, reason: 'telegram_not_configured' };
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json();
      return { sent: Boolean(data.ok), description: data.description || null, messageId: data.result?.message_id || null };
    } catch (err) {
      return { sent: false, reason: err.message };
    }
  }

  async function notifyNewOrder(order) {
    const isInvoice = order.payMethod === 'invoice';
    const entity = order.sellerId === 'too' ? 'ТОО «Electicity SHYM» (ҚҚС 16% • ЭСФ)' : 'ИП БАТЫРХАН (УСН)';
    const lines = [
      isInvoice ? `🧾 <b>ЖАҢА B2B ШОТ #${escHtml(order.id)}</b>` : `🛒 <b>ЖАҢА ТАПСЫРЫС #${escHtml(order.id)}</b>`,
      `🏢 <b>Сатушы:</b> ${escHtml(entity)}`,
      `👤 <b>Сатып алушы:</b> ${escHtml(order.companyName || order.buyer)}`,
    ];
    if (order.companyBin) lines.push(`🆔 <b>БСН / ИИН:</b> <code>${escHtml(order.companyBin)}</code>`);
    if (order.companyIban) lines.push(`🏦 <b>ИИК:</b> <code>${escHtml(order.companyIban)}</code>`);
    lines.push(
      `📞 <b>Телефон:</b> ${escHtml(order.phone)}`,
      `📍 <b>Мекенжай:</b> ${escHtml(order.address)}`,
      `📦 <b>Тауарлар:</b> ${escHtml(order.itemsText)}`,
      `💳 <b>Төлем:</b> ${escHtml(order.payLabel)}`,
      `💰 <b>Сома:</b> <b>${fmtMoney(order.total)}</b>` + (order.vat16 > 0 ? ` (ҚҚС 16%: ${fmtMoney(order.vat16)})` : ''),
      '',
      isInvoice
        ? '⏳ <i>Статус: Төлем күтілуде. Ақша шотқа түскен соң ғана растаңыз — сонда тапсырыс жинауға өтеді.</i>'
        : '✅ <i>Төлем жасалған / жеткізгенде алынады.</i>'
    );

    const button = isInvoice
      ? { text: `✓ Ақша түсті (#${order.id})`, callback_data: `paid:${order.id}` }
      : { text: `📦 Қабылдау (#${order.id})`, callback_data: `status:${order.id}:1` };

    return callApi('sendMessage', {
      chat_id: adminChatId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[button]] },
    });
  }

  async function notifyPaymentConfirmed(order, actor = 'seller') {
    const actorText = actor === 'telegram' ? 'Telegram батырмасы арқылы' : 'Заурбек Бизнес PRO арқылы';
    return callApi('sendMessage', {
      chat_id: adminChatId,
      text: [
        `💰 <b>АҚША ТҮСТІ — #${escHtml(order.id)}</b>`,
        `🏢 ${escHtml(order.companyName || order.buyer)}`,
        `💵 Сома: <b>${fmtMoney(order.total)}</b>` + (order.vat16 > 0 ? ` (ҚҚС 16%: ${fmtMoney(order.vat16)})` : ''),
        `📦 Енді тапсырыс <b>«Жиналуда»</b> күйіне өтті.`,
        `ℹ️ <i>Расталған жер: ${actorText}</i>`,
      ].join('\n'),
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: `🚚 Курьерге беру (#${order.id})`, callback_data: `status:${order.id}:2` }]],
      },
    });
  }

  async function notifyStatusChanged(order, statusIndex) {
    const label = STATUS_NAMES[String(statusIndex)] || String(statusIndex);
    const nextBtn = statusIndex === 1
      ? [{ text: `🚚 Курьерге беру (#${order.id})`, callback_data: `status:${order.id}:2` }]
      : statusIndex === 2
      ? [{ text: `✅ Жеткізілді (#${order.id})`, callback_data: `status:${order.id}:3` }]
      : null;
    return callApi('sendMessage', {
      chat_id: adminChatId,
      text: `🔔 <b>Тапсырыс #${escHtml(order.id)}</b> → ${label}\n👤 ${escHtml(order.companyName || order.buyer)} • ${fmtMoney(order.total)}`,
      parse_mode: 'HTML',
      ...(nextBtn ? { reply_markup: { inline_keyboard: [nextBtn] } } : {}),
    });
  }

  async function answerCallback(callbackQueryId, text, showAlert = false) {
    return callApi('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text,
      show_alert: showAlert,
    });
  }

  async function sendTestMessage() {
    return callApi('sendMessage', {
      chat_id: adminChatId,
      text: '✅ <b>Заурбек Backend</b> сәтті қосылды!\nЖаңа тапсырыстар мен <b>«Ақша түсті»</b> хабарламалары осы чатқа лезде түсіп тұрады.',
      parse_mode: 'HTML',
    });
  }

  return {
    configured,
    notifyNewOrder,
    notifyPaymentConfirmed,
    notifyStatusChanged,
    answerCallback,
    sendTestMessage,
  };
}
