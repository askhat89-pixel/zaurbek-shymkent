// Zaurbek (Shymkent) — AI-Сметашы (Photo / Handwritten List / Messy Text -> Structured Items)
// Supports:
//   1. Google Gemini Vision API (GEMINI_API_KEY, default gemini-2.5-flash — reads handwritten paper & photos!)
//   2. OpenAI Vision API fallback (OPENAI_API_KEY, default gpt-4o-mini)
//   3. Zero-key smart local text parser for WhatsApp / pasted lists (works immediately without API keys)
// Note: AI ONLY extracts raw items (name, qty, unit). All catalog matching, strict brand/LS/amp/section
// verification, and pricing happen deterministically against Zaurbek's verified catalog!

const SYSTEM_PROMPT = `Ты — профессиональный сметчик магазина электротоваров и стройматериалов «Заурбек» (Шымкент, Казахстан).
Твоя задача: извлечь список строительных и электротоваров из фото (рукописный список на бумаге, смета, накладная, скриншот WhatsApp) или произвольного текста на русском/казахском языке.

СТРОГИЕ ПРАВИЛА:
1. Верни ТОЛЬКО валидный JSON-массив объектов формата:
   [{"name": "Точное наименование с маркой, брендом, сечением, амперажем, LS, полюсами, цветом", "qty": 10, "unit": "дана|метр|бухта|қап|лист|кг"}]
2. Сохраняй ВСЕ технические параметры дословно: бренд (ABB, Schneider, Legrand, IEK, EKF, Knauf, AlinEX...), серию (Easy9, Valena, DS201...), марку кабеля (ВВГнг-LS, АВВГнг-LS, АВВГ, ПВС, ШВВП, СИП, КГ, ПВ-3...), LS/FRLS, материал (медь/алюминий), сечение (3x2.5, 3x4, 4x16...), ампераж и характеристику (C16, C32, B16, 30mA), полюсы (1P, 2P, 3P), артикул.
3. НЕ придумывай цены и НЕ заменяй бренд или марку кабеля. Если написано "ABB Easy9 C16" — пиши ровно "ABB Easy9 C16". Если написано "АВВГнг-LS" — обязательно сохрани "нг-LS".
4. Единицы измерения нормализуй к одному из: "метр", "бухта", "дана", "қап", "лист", "кг". Если единица не указана: для кабелей с количеством >= 10 ставь "метр", иначе "дана".
5. Игнорируй заголовки, даты, подписи, номера телефонов, итоговые суммы и приветствия ("Сәлеметсіз бе", "Итого", "Тел:").
6. Отвечай ТОЛЬКО JSON-массивом, без markdown-обёрток и пояснений.`;

function normUnitOut(u) {
  const s = String(u || '').toLowerCase().replace(/[.,]/g, '').trim();
  if (/^(м|метр\w*|мп|погм|m)$/.test(s)) return 'метр';
  if (/^(бухт\w*|орам\w*|рулон\w*|coil)$/.test(s)) return 'бухта';
  if (/^(қап|кап|меш\w*|bag)$/.test(s)) return 'қап';
  if (/^(лист\w*|парақ|парак)$/.test(s)) return 'лист';
  if (/^(кг|kg|килогр\w*)$/.test(s)) return 'кг';
  return 'дана';
}

function cleanParsedItems(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr.slice(0, 150)) {
    if (!it || typeof it !== 'object') continue;
    const name = String(it.name || it.title || it.item || '').replace(/\s+/g, ' ').trim();
    if (!name || name.length < 2) continue;
    const qtyNum = parseFloat(String(it.qty ?? it.quantity ?? 1).replace(',', '.'));
    const qty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1;
    const unit = normUnitOut(it.unit || '');
    out.push({ name, qty, unit });
  }
  return out;
}

function extractJsonArray(rawText) {
  const txt = String(rawText || '').trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(txt);
    if (Array.isArray(parsed)) return cleanParsedItems(parsed);
    if (parsed && Array.isArray(parsed.items)) return cleanParsedItems(parsed.items);
  } catch {}
  const m = txt.match(/\[[\s\S]*\]/);
  if (m) {
    try {
      const parsed = JSON.parse(m[0]);
      if (Array.isArray(parsed)) return cleanParsedItems(parsed);
    } catch {}
  }
  return [];
}

// Local zero-cost smart parser for messy WhatsApp / pasted text lists
export function parseMessyTextLocal(rawText) {
  const src = String(rawText || '').trim();
  if (!src) return [];
  // Split by newlines, or numbered lists ("1) ... 2) ..."), or semicolons between items
  let chunks = src
    .replace(/\r\n/g, '\n')
    .replace(/(?:^|[\s,;:!?.])(\d{1,2})\)\s+/g, '\n')
    .split(/\n+/)
    .map(s => s.trim())
    .filter(Boolean);

  // If single line with multiple comma-separated items that look like materials, split on commas safely
  if (chunks.length === 1 && chunks[0].includes(',') && chunks[0].length > 35) {
    // Protect decimal commas like "3x2,5" or "12,5"
    const protectedStr = chunks[0].replace(/(\d),(\d)/g, '$1.$2');
    const parts = protectedStr.split(/,\s*(?=[а-яәіңғүұқөһa-z0-9])/i).map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) chunks = parts;
  }

  const items = [];
  for (let line of chunks) {
    line = line
      .replace(/^[\d]+[.)\-]\s*/, '')
      .replace(/^[•\-–—*]\s*/, '')
      .replace(/[,;]+$/g, '')
      .replace(/^(сәлеметсіз\s*бе|салем|здравствуйте|привет|добрый\s+день|ассалаумағалейкум)[,!:\s]*/gi, '')
      .replace(/^(маған\s+керек|мне\s+нужно|керек|нужно|тізім|список|заказ|тапсырыс)[,!:\s]*/gi, '')
      .trim();
    if (!line || line.length < 2) continue;
    if (/^(атауы|наименование|товар|итого|барлығы|рахмет|спасибо|тел|маған\s+керек|мне\s+нужно)/i.test(line)) continue;

    // Delimited format: "Name; 10; дана"
    const delim = line.split(/[;\t|]/).map(s => s.trim()).filter(Boolean);
    if (delim.length >= 2) {
      const qRaw = delim[1].replace(',', '.');
      const qNum = parseFloat(qRaw.replace(/[^0-9.]/g, ''));
      const uRaw = delim[2] || qRaw.replace(/[0-9.\s]/g, '');
      items.push({ name: delim[0], qty: Number.isFinite(qNum) && qNum > 0 ? qNum : 1, unit: normUnitOut(uRaw) });
      continue;
    }

    // Leading qty: "100м кабель ВВГнг-LS 3x2.5" or "10 шт автомат C16"
    const lead = line.match(/^(\d+(?:[.,]\d+)?)\s*(метров|метра|метр|м\.?п\.?|пог\.?\s*м|м|бухты|бухта|бухт|орам|дана|шт\.?|қап|кап|мешков|мешка|меш\.?|листов|листа|лист\w*|кг)(?:\s+|-|–|—)+(.+)$/i);
    if (lead) {
      items.push({ name: lead[3].trim(), qty: parseFloat(lead[1].replace(',', '.')) || 1, unit: normUnitOut(lead[2]) });
      continue;
    }

    // Trailing qty: "Кабель ВВГнг-LS 3x2.5 - 100м" or "Автомат C16 12шт" or "цемент м400 10 қап"
    const trail = line.match(/^(.*?)[\s\-–—]+(\d+(?:[.,]\d+)?)\s*(метров|метра|метр|м\.?п\.?|пог\.?\s*м|м|бухты|бухта|бухт|орам|дана|шт\.?|қап|кап|мешков|мешка|меш\.?|листов|листа|лист\w*|кг)?\.?$/i);
    if (trail && trail[1].trim().length >= 2) {
      const qtyVal = parseFloat(trail[2].replace(',', '.')) || 1;
      const uTxt = (trail[3] || '').trim();
      const guessedUnit = uTxt ? normUnitOut(uTxt) : (/кабел|сым|ввг|аввг|пвс|шввп|сип|гофр/i.test(trail[1]) && qtyVal >= 10 ? 'метр' : 'дана');
      items.push({ name: trail[1].trim(), qty: qtyVal, unit: guessedUnit });
      continue;
    }

    items.push({ name: line, qty: 1, unit: 'дана' });
  }
  return cleanParsedItems(items);
}

export function createAiSmetaService({
  geminiApiKey = '',
  geminiModel = 'gemini-2.5-flash',
  openaiApiKey = '',
  openaiModel = 'gpt-4o-mini',
} = {}) {
  const provider = geminiApiKey ? 'gemini' : (openaiApiKey ? 'openai' : 'local');

  function getStatus() {
    return {
      configured: Boolean(geminiApiKey || openaiApiKey),
      visionEnabled: Boolean(geminiApiKey || openaiApiKey),
      provider,
      model: provider === 'gemini' ? geminiModel : (provider === 'openai' ? openaiModel : 'local-nlp'),
    };
  }

  async function callGemini({ text = '', imageBase64 = '', mimeType = 'image/jpeg' }) {
    const parts = [{ text: SYSTEM_PROMPT }];
    if (imageBase64) {
      parts.push({ inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } });
      parts.push({ text: text ? `Дополнительный комментарий клиента: ${text}\nИзвлеки все позиции с фото в JSON-массив.` : 'Извлеки все позиции стройматериалов и электротоваров с этого фото/рукописи в JSON-массив.' });
    } else {
      parts.push({ text: `Текст списка клиента:\n${text}\n\nИзвлеки все позиции в JSON-массив.` });
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(25000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new Error(j.error?.message || `Gemini HTTP ${r.status}`);
    }
    const outText = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || '';
    return extractJsonArray(outText);
  }

  async function callOpenAI({ text = '', imageBase64 = '', mimeType = 'image/jpeg' }) {
    const content = [];
    if (imageBase64) {
      content.push({ type: 'image_url', image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${imageBase64}` } });
      content.push({ type: 'text', text: text ? `Комментарий: ${text}. Извлеки список товаров с фото в JSON-массив.` : 'Извлеки список товаров с фото в JSON-массив.' });
    } else {
      content.push({ type: 'text', text: `Текст списка клиента:\n${text}\n\nИзвлеки все позиции в JSON-массив.` });
    }
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiApiKey}` },
      body: JSON.stringify({
        model: openaiModel,
        temperature: 0.1,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content },
        ],
      }),
      signal: AbortSignal.timeout(25000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new Error(j.error?.message || `OpenAI HTTP ${r.status}`);
    }
    const outText = j.choices?.[0]?.message?.content || '';
    return extractJsonArray(outText);
  }

  async function parseSmeta({ text = '', imageBase64 = '', mimeType = 'image/jpeg' } = {}) {
    const cleanImg = String(imageBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    const cleanText = String(text || '').trim();

    if (cleanImg) {
      if (!geminiApiKey && !openaiApiKey) {
        return {
          ok: false,
          needsAiKey: true,
          provider: 'local',
          items: [],
          error: 'Фото / қолжазбаны AI арқылы оқу үшін серверде GEMINI_API_KEY (тегін) немесе OPENAI_API_KEY қосылуы қажет.',
        };
      }
      const items = geminiApiKey
        ? await callGemini({ text: cleanText, imageBase64: cleanImg, mimeType })
        : await callOpenAI({ text: cleanText, imageBase64: cleanImg, mimeType });
      return { ok: true, provider, vision: true, items };
    }

    if (!cleanText) {
      return { ok: false, provider, items: [], error: 'Мәтін немесе фото жүктеңіз' };
    }

    // Try LLM for messy text if key is configured, with automatic fallback to local parser
    if (geminiApiKey || openaiApiKey) {
      try {
        const items = geminiApiKey
          ? await callGemini({ text: cleanText })
          : await callOpenAI({ text: cleanText });
        if (items.length) return { ok: true, provider, vision: false, items };
      } catch {}
    }

    const localItems = parseMessyTextLocal(cleanText);
    return { ok: true, provider: 'local', vision: false, items: localItems };
  }

  return { getStatus, parseSmeta };
}
