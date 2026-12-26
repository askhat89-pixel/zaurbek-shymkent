import assert from 'node:assert/strict';

const BASE = process.env.API_BASE || 'http://127.0.0.1:8787';
const KEY = process.env.SELLER_API_KEY || 'test-seller-key-123';

async function req(method, path, { body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

console.log('1) Health check...');
let r = await req('GET', '/api/health');
assert.equal(r.status, 200);
assert.equal(r.json.ok, true);
console.log('   OK:', r.json);

console.log('2) Seller orders endpoint blocks unauthorized...');
r = await req('GET', '/api/orders');
assert.equal(r.status, 401);
console.log('   OK: 401 returned');

console.log('3) Buyer creates B2B invoice order...');
r = await req('POST', '/api/orders', {
  body: {
    payMethod: 'invoice',
    companyBin: '200540012345',
    companyName: 'ТОО «Тест Құрылыс»',
    companyIban: 'KZ12 6010 1110 0023 4567',
    companyContact: 'buh@test.kz',
    phone: '+7 (701) 555-00-11',
    address: 'Шымкент, Нұрсат 10',
    items: [{ title: 'Кабель ВВГнг 3×2.5 (50 м)', qty: 2, price: 34500 }],
    subtotal: 69000,
    deliveryFee: 0,
    // Deliberately try to spoof paid status — server must ignore!
    paymentStatus: 'paid',
    statusIndex: 2,
  },
});
assert.equal(r.status, 201);
assert.equal(r.json.order.paymentStatus, 'awaiting_payment');
assert.equal(r.json.order.statusIndex, -1);
assert.equal(r.json.order.vat16, Math.round(69000 * 0.16));
assert.equal(r.json.order.total, 69000 + Math.round(69000 * 0.16));
const orderId = r.json.order.id;
const token = r.json.accessToken;
console.log(`   OK: ${orderId} locked awaiting_payment, total=${r.json.order.total}, VAT 16% = ${r.json.order.vat16}`);

console.log('4) Seller CANNOT dispatch before confirming money received...');
r = await req('POST', `/api/orders/${orderId}/status`, {
  headers: { 'x-seller-key': KEY },
  body: { statusIndex: 1 },
});
assert.equal(r.status, 409);
console.log('   OK: 409 Conflict blocked dispatch');

console.log('5) Buyer cannot read order without valid token...');
r = await req('GET', `/api/orders/${orderId}`);
assert.equal(r.status, 401);
r = await req('GET', `/api/orders/${orderId}?token=${encodeURIComponent(token)}`);
assert.equal(r.status, 200);
assert.equal(r.json.order.paymentStatus, 'awaiting_payment');
console.log('   OK: Token check passed');

console.log('6) Invoice HTML renders cleanly...');
r = await req('GET', `/api/orders/${orderId}/invoice.html?token=${encodeURIComponent(token)}`);
assert.equal(r.status, 200);
assert.ok(r.text.includes('СЧЕТ НА ОПЛАТУ'));
assert.ok(r.text.includes('ҚҚС 16%'));
console.log('   OK: Invoice HTML verified');

console.log('7) Seller confirms «✓ Ақша түсті»...');
r = await req('POST', `/api/orders/${orderId}/confirm-payment`, {
  headers: { 'x-seller-key': KEY },
});
assert.equal(r.status, 200);
assert.equal(r.json.order.paymentStatus, 'paid');
assert.equal(r.json.order.statusIndex, 1);
console.log('   OK: Payment confirmed -> statusIndex 1');

console.log('8) Buyer polls order -> sees live paid status...');
r = await req('GET', `/api/orders/${orderId}?token=${encodeURIComponent(token)}`);
assert.equal(r.status, 200);
assert.equal(r.json.order.paymentStatus, 'paid');
assert.equal(r.json.order.statusIndex, 1);
console.log('   OK: Cross-device sync verified');

console.log('9) Finance summary separates paid vs awaiting invoices...');
r = await req('GET', '/api/finance/summary', { headers: { 'x-seller-key': KEY } });
assert.equal(r.status, 200);
assert.ok(r.json.paidRevenue >= 69000);
assert.ok(r.json.awaitingInvoiceTotal >= 184500);
console.log('   OK:', r.json);

console.log('10) Product upsert & missing photo filter...');
r = await req('POST', '/api/products', {
  headers: { 'x-seller-key': KEY },
  body: { id: '1C-9001', sellerId: 'too', titleKk: 'Автомат C16', price: 2400, stock: 50, source: '1c' },
});
assert.equal(r.status, 201);
r = await req('GET', '/api/products?missingPhoto=1');
assert.equal(r.status, 200);
assert.ok(r.json.products.some(p => p.id === '1C-9001'));
r = await req('PATCH', '/api/products/1C-9001/photo', {
  headers: { 'x-seller-key': KEY },
  body: { imageUrl: 'https://example.com/c16.jpg' },
});
assert.equal(r.status, 200);
console.log('   OK: 1C photo attach verified');

console.log('11) Phone OTP Auth (Company account + switch to Individual)...');
r = await req('POST', '/api/auth/request-otp', { body: { phone: '8 (701) 555-99-88' } });
assert.equal(r.status, 200);
assert.equal(r.json.phone, '+77015559988');
assert.equal(r.json.demoCode, '1234');
r = await req('POST', '/api/auth/verify-otp', {
  body: {
    phone: '+77015559988', code: '1234', accountType: 'company',
    companyName: 'ТОО «Шымкент Электро»', companyBin: '210940011223', companyIban: 'KZ11 601A 0000 1234 5678'
  }
});
assert.equal(r.status, 200);
assert.equal(r.json.user.accountType, 'too');
assert.equal(r.json.user.companyBin, '210940011223');
const authTok = r.json.sessionToken;
r = await req('PATCH', '/api/auth/profile', {
  headers: { Authorization: `Bearer ${authTok}` },
  body: { accountType: 'individual', name: 'Асхат Н.' }
});
assert.equal(r.status, 200);
assert.equal(r.json.user.accountType, 'individual');
r = await req('POST', '/api/auth/logout', { headers: { Authorization: `Bearer ${authTok}` } });
assert.equal(r.status, 200);
r = await req('GET', '/api/auth/me', { headers: { Authorization: `Bearer ${authTok}` } });
assert.equal(r.status, 401);
console.log('   OK: Phone OTP, Company/Individual switch & logout verified');

console.log('12) Seller PRO strict auth, manager allowlist, revocation & RBAC...');
const adminPhone = process.env.SELLER_ADMIN_PHONE || '+77022100532';
const adminPass = process.env.SELLER_ADMIN_PASSWORD || 'admin-test-pass';
r = await req('POST', '/api/seller/login', { body: { phone: '+77001112233', password: 'wrong' } });
assert.equal(r.status, 401);
r = await req('POST', '/api/seller/login', { body: { phone: adminPhone, password: 'wrong' } });
assert.equal(r.status, 401);
r = await req('POST', '/api/seller/login', { body: { phone: adminPhone, password: adminPass } });
assert.equal(r.status, 200);
assert.equal(r.json.sellerUser.role, 'admin');
const adminTok = r.json.sellerToken;

r = await req('GET', '/api/seller/me', { headers: { Authorization: `Bearer ${adminTok}` } });
assert.equal(r.status, 200);
assert.equal(r.json.sellerUser.phone, adminPhone);

r = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${adminTok}` } });
assert.equal(r.status, 200);

// Admin adds a manager
r = await req('POST', '/api/seller/users', {
  headers: { Authorization: `Bearer ${adminTok}` },
  body: { phone: '+77059998877', name: 'Менеджер Арман', role: 'manager', password: 'mgr-pass-123' },
});
assert.equal(r.status, 201);
r = await req('POST', '/api/seller/login', { body: { phone: '8 (705) 999-88-77', password: 'mgr-pass-123' } });
assert.equal(r.status, 200);
const mgrTok = r.json.sellerToken;

// Manager CAN view orders, CANNOT manage employee allowlist (403)
r = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${mgrTok}` } });
assert.equal(r.status, 200);
r = await req('GET', '/api/seller/users', { headers: { Authorization: `Bearer ${mgrTok}` } });
assert.equal(r.status, 403);

// Admin removes manager -> manager session immediately invalid (401)
r = await req('DELETE', `/api/seller/users/${encodeURIComponent('+77059998877')}`, {
  headers: { Authorization: `Bearer ${adminTok}` },
});
assert.equal(r.status, 200);
r = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${mgrTok}` } });
assert.equal(r.status, 401);

// Admin cannot delete last active admin (409)
r = await req('DELETE', `/api/seller/users/${encodeURIComponent(adminPhone)}`, {
  headers: { Authorization: `Bearer ${adminTok}` },
});
assert.equal(r.status, 409);

// Admin logout revokes session
r = await req('POST', '/api/seller/logout', { headers: { Authorization: `Bearer ${adminTok}` } });
assert.equal(r.status, 200);
r = await req('GET', '/api/seller/me', { headers: { Authorization: `Bearer ${adminTok}` } });
assert.equal(r.status, 401);
console.log('   OK: Seller auth, RBAC, allowlist revocation & logout verified');

console.log('13) Buyer×Seller routing rule (individual forced to ИП БАТЫРХАН)...');
r = await req('POST', '/api/orders', {
  body: {
    buyerType: 'individual',
    sellerId: 'too', // spoof attempt — must be forced to 'ip'!
    payMethod: 'card',
    phone: '+7 (702) 111-00-22',
    items: [{ title: 'Розетка Valena', qty: 1, price: 3000 }],
    subtotal: 3000,
  },
});
assert.equal(r.status, 201);
assert.equal(r.json.order.sellerId, 'ip');
assert.equal(r.json.order.vat16, 0);
console.log('   OK: Individual routed strictly to ИП БАТЫРХАН (ҚҚС-сыз)');

console.log('14) Freedom Pay callback signature verification & order auto-unlock...');
const { computeFreedomSig } = await import('./payments.js');
const fpSecret = process.env.FREEDOMPAY_SECRET_KEY || 'fp-test-secret';
// Create an online card order (must start awaiting_payment when Freedom Pay is configured!)
r = await req('POST', '/api/orders', {
  body: {
    buyerType: 'individual',
    payMethod: 'card',
    phone: '+7 (702) 111-22-33',
    items: [{ title: 'Автомат Easy9 16A', qty: 3, price: 2400 }],
    subtotal: 7200,
  },
});
assert.equal(r.status, 201);
const fpOrderId = r.json.order.id;
const fpToken = r.json.accessToken;
if (process.env.FREEDOMPAY_MERCHANT_ID) {
  assert.equal(r.json.order.paymentStatus, 'awaiting_payment');
  assert.equal(r.json.order.statusIndex, -1);
  // Spoofed signature must fail 401
  const badRes = await fetch(`${BASE}/api/payments/freedompay/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ pg_order_id: fpOrderId, pg_result: '1', pg_sig: 'deadbeef' }).toString(),
  });
  assert.equal(badRes.status, 401);
  // Valid signed callback unlocks order to paid!
  const cbParams = { pg_order_id: fpOrderId, pg_result: '1', pg_payment_id: '991122', pg_salt: 'abc123' };
  cbParams.pg_sig = computeFreedomSig('callback', cbParams, fpSecret);
  const okRes = await fetch(`${BASE}/api/payments/freedompay/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(cbParams).toString(),
  });
  const okXml = await okRes.text();
  assert.equal(okRes.status, 200);
  assert.ok(okXml.includes('<pg_status>ok</pg_status>'));
  r = await req('GET', `/api/orders/${fpOrderId}?token=${encodeURIComponent(fpToken)}`);
  assert.equal(r.json.order.paymentStatus, 'paid');
  assert.equal(r.json.order.statusIndex, 1);
  console.log('   OK: Freedom Pay invalid sig blocked (401) & valid sig unlocked order -> paid');
} else {
  console.log('   SKIP: Freedom Pay env not set in test');
}

console.log('15) Generic payment webhook secret check...');
const whSecret = process.env.PAYMENT_WEBHOOK_SECRET || '';
if (whSecret) {
  r = await req('POST', '/api/payments/webhook', {
    headers: { 'x-payment-webhook-secret': 'wrong-secret' },
    body: { orderId: fpOrderId, status: 'paid' },
  });
  assert.equal(r.status, 401);
  r = await req('POST', '/api/orders', {
    body: { payMethod: 'invoice', buyerType: 'too', companyBin: '200540012345', companyName: 'ТОО Тест', items: [{ title: 'Кабель', qty: 1, price: 15000 }], subtotal: 15000 }
  });
  const whOrderId = r.json.order.id;
  r = await req('POST', '/api/payments/webhook', {
    headers: { 'x-payment-webhook-secret': whSecret },
    body: { orderId: whOrderId, status: 'paid', provider: 'kaspi_pay' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.order.paymentStatus, 'paid');
  console.log('   OK: Webhook secret enforced & order marked paid');
}

console.log('16) Halyk ePay v2 callback secret_hash verification & unlock...');
const { computeHalykSecretHash, toHalykInvoiceId } = await import('./payments.js');
const halykSecret = process.env.HALYK_EPAY_CLIENT_SECRET || '';
if (halykSecret && process.env.HALYK_EPAY_CLIENT_ID) {
  r = await req('POST', '/api/orders', {
    body: {
      buyerType: 'individual',
      payMethod: 'card',
      phone: '+7 (701) 222-33-44',
      items: [{ title: 'Щит ABB', qty: 1, price: 21000 }],
      subtotal: 21000,
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.order.paymentStatus, 'awaiting_payment');
  const hOrderId = r.json.order.id;
  const hTok = r.json.accessToken;
  const invId = toHalykInvoiceId(hOrderId);

  // Invalid secret_hash must return 401
  r = await req('POST', `/api/payments/halyk/callback?orderId=${encodeURIComponent(hOrderId)}`, {
    body: { invoiceId: invId, secret_hash: 'bad-hash', code: 'ok', reasonCode: 0 },
  });
  assert.equal(r.status, 401);

  // Valid HMAC secret_hash unlocks order -> paid
  const goodHash = computeHalykSecretHash(hOrderId, invId, halykSecret);
  r = await req('POST', `/api/payments/halyk/callback?orderId=${encodeURIComponent(hOrderId)}`, {
    body: { invoiceId: invId, secret_hash: goodHash, code: 'ok', reasonCode: 0 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.accepted, true);
  r = await req('GET', `/api/orders/${hOrderId}?token=${encodeURIComponent(hTok)}`);
  assert.equal(r.json.order.paymentStatus, 'paid');
  assert.equal(r.json.order.statusIndex, 1);
  console.log('   OK: Halyk invalid hash blocked (401) & valid callback unlocked order -> paid');
} else {
  console.log('   SKIP: Halyk ePay env not set in test');
}

console.log('17) Email OTP & WhatsApp OTP registration (no Mobizon SMS)...');
// Email OTP
r = await req('POST', '/api/auth/request-otp', { body: { channel: 'email', email: 'buyer.test@zaurbek.kz' } });
assert.equal(r.status, 200);
assert.equal(r.json.channel, 'email');
assert.equal(r.json.demoCode, '1234');
r = await req('POST', '/api/auth/verify-otp', {
  body: { channel: 'email', email: 'buyer.test@zaurbek.kz', code: '1234', accountType: 'individual', name: 'Мақсат' },
});
assert.equal(r.status, 200);
assert.equal(r.json.user.email, 'buyer.test@zaurbek.kz');
assert.equal(r.json.user.phone, '');

// WhatsApp OTP
r = await req('POST', '/api/auth/request-otp', { body: { channel: 'whatsapp', phone: '+7 (700) 555-35-35' } });
assert.equal(r.status, 200);
assert.equal(r.json.channel, 'whatsapp');
assert.equal(r.json.demoCode, '1234');
assert.ok(r.json.waLink && r.json.waLink.includes('wa.me/'));
r = await req('POST', '/api/auth/verify-otp', {
  body: { channel: 'whatsapp', phone: '+77005553535', code: '1234', accountType: 'ip', companyName: 'ИП Тест', companyBin: '990101300123' },
});
assert.equal(r.status, 200);
assert.equal(r.json.user.phone, '+77005553535');
assert.equal(r.json.user.accountType, 'ip');
console.log('   OK: Email OTP & WhatsApp OTP (with wa.me link) verified');

console.log('\nALL 17 E2E CHECKS PASSED!');
