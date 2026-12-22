// Run with: npm test            (SQLite in memory)
// Or against Postgres:          TEST_DATABASE_URL=postgres://... npm test   (this DROPS and recreates all tables in that database!)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';

Object.assign(process.env, { EMAIL_TRANSPORT: 'json', EMAIL_TO: 'owner@example.com', EMAIL_BATCH_SECONDS: '0', NODE_ENV: 'test', JWT_SECRET: 't'.repeat(40), JWT_REFRESH_SECRET: 'r'.repeat(40), LOGIN_MAX_ATTEMPTS: '3' });
if (process.env.TEST_DATABASE_URL) { process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; delete process.env.DB_DIALECT; }
else Object.assign(process.env, { DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:' });
const { default: app } = await import('../src/app.js');
const { sequelize, User, Setting } = await import('../src/models/index.js');
const { authenticator } = await import('otplib');
const { outbox, flushNow, toCsv } = await import('../src/services/email.js');

class Client { // tiny cookie-aware client that also handles the CSRF token
  constructor(base) { this.base = base; this.cookies = {}; this.csrf = null; }
  async call(method, path, body) {
    if (!this.csrf && path !== '/api/auth/csrf') await this.call('GET', '/api/auth/csrf');
    let res; try { res = await fetch(this.base + path, { method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '), ...(this.csrf && { 'x-csrf-token': this.csrf }) } }); } catch (e) { throw new Error('fetch ' + path + ': ' + (e.cause?.code || e.cause?.message || e.message)); }
    for (const c of res.headers.getSetCookie()) { const kv = c.split(';')[0], i = kv.indexOf('='), k = kv.slice(0, i), v = kv.slice(i + 1); v ? (this.cookies[k] = v) : delete this.cookies[k]; }
    const json = await res.json().catch(() => ({})); if (path === '/api/auth/csrf') this.csrf = json.csrfToken;
    return { status: res.status, ...json, body: json };
  }
  async bin(path) { const res = await fetch(this.base + path, { headers: { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } }); return { status: res.status, type: res.headers.get('content-type'), disp: res.headers.get('content-disposition'), buf: Buffer.from(await res.arrayBuffer()) }; }
  get = (p) => this.call('GET', p); post = (p, b) => this.call('POST', p, b); patch = (p, b) => this.call('PATCH', p, b); del = (p) => this.call('DELETE', p);
}

const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
await sequelize.sync({ force: true }); await (await import('../src/config/migrate.js')).ensureMainBranch();
await User.create({ name: 'Boss', email: 'boss@salon.test', role: 'admin', passwordHash: await bcrypt.hash('Temp-Pass-12345', 4), mustChangePassword: true });
const login = (c, email, password, otp) => c.post('/api/auth/login', { email, password, otp });
const GOOD = 'Zx9-Unique-Vault-Pass', STAFFPW = 'Qz7-Fresh-Pass-Lotus';
const admin = new Client(base), staff2 = new Client(base), staff = new Client(base);
let productId, saleId, supplierId, graceId, mainId, branch2Id, product2Id, custId, sarahId;

await test('salon api', async (t) => {
  await t.test('writes need a CSRF token', async () => {
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
  });
  await t.test('unauthenticated requests are rejected', async () => assert.equal((await new Client(base).get('/api/products')).status, 401));
  await t.test('admin must change the temporary password first', async () => {
    assert.equal((await login(admin, 'boss@salon.test', 'Temp-Pass-12345')).status, 200);
    const blocked = await admin.get('/api/products'); assert.equal(blocked.status, 403); assert.equal(blocked.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await admin.post('/api/auth/change-password', { currentPassword: 'Temp-Pass-12345', newPassword: 'weak' })).status, 422);
    assert.equal((await admin.post('/api/auth/change-password', { currentPassword: 'Temp-Pass-12345', newPassword: GOOD })).status, 200);
    assert.equal((await admin.get('/api/products')).status, 200);
  });
  await t.test('two-factor login', async () => {
    const { secret } = await admin.post('/api/auth/2fa/setup'); assert.ok(secret);
    assert.equal((await admin.post('/api/auth/2fa/enable', { code: authenticator.generate(secret) })).status, 200);
    const c = new Client(base);
    assert.equal((await login(c, 'boss@salon.test', GOOD)).code, 'OTP_REQUIRED');
    assert.equal((await login(c, 'boss@salon.test', GOOD, '000000')).status, 401);
    assert.equal((await login(c, 'boss@salon.test', GOOD, authenticator.generate(secret))).status, 200);
  });
  await t.test('admin creates inventory, staff2 and staff accounts', async () => {
    const sup = await admin.post('/api/suppliers', { name: 'Lagos Hair Hub', phone: '0803', city: 'Lagos', owing: 0 }); assert.equal(sup.status, 201); supplierId = sup.supplier.id;
    const p = await admin.post('/api/products', { name: 'Brazilian Bone Straight 20"', category: 'Bundles', supplierId, qty: 5, min: 2, cost: 38000, price: 52000 });
    assert.equal(p.status, 201); productId = p.product.id; assert.equal(p.product.qty, 5);
    for (const [name, role, c] of [['Grace', 'staff', staff2], ['Sarah', 'staff', staff]]) {
      const u = await admin.post('/api/users', { name, email: `${name.toLowerCase()}@salon.test`, role }); assert.equal(u.status, 201); assert.ok(u.temporaryPassword);
      await login(c, `${name.toLowerCase()}@salon.test`, u.temporaryPassword);
      assert.equal((await c.post('/api/auth/change-password', { currentPassword: u.temporaryPassword, newPassword: STAFFPW })).status, 200);
    }
  });
  await t.test('only the admin can change inventory', async () => {
    for (const c of [staff2, staff]) {
      assert.equal((await c.post('/api/products', { name: 'Nope Nope', price: 5, category: 'Wigs' })).status, 403);
      assert.equal((await c.patch(`/api/products/${productId}`, { price: 1 })).status, 403);
      assert.equal((await c.post(`/api/products/${productId}/adjust`, { type: 'LOST', quantity: 1 })).status, 403);
      assert.equal((await c.post('/api/suppliers', { name: 'Nope', phone: '1' })).status, 403);
    }
    assert.equal((await admin.patch(`/api/products/${productId}`, { price: 53000 })).product.price, 53000);
  });
  await t.test('cost prices are hidden from staff and users list is admin only', async () => {
    assert.ok('cost' in (await admin.get('/api/products')).data[0]); for (const c of [staff, staff2]) assert.ok(!('cost' in (await c.get('/api/products')).data[0]));
    assert.equal((await staff2.get('/api/users')).status, 403); assert.equal((await admin.get('/api/users')).data.length, 3);
  });
  await t.test('sales reduce stock, block overselling, and deleting restores stock', async () => {
    const s = await staff.post('/api/sales', { productId, qty: 2, payment: 'Cash' }); assert.equal(s.status, 201); saleId = s.sale.id; assert.equal(s.sale.staff, 'Sarah');
    assert.equal((await staff.get(`/api/products/${productId}`)).product.qty, 3);
    assert.equal((await staff.post('/api/sales', { productId, qty: 99, payment: 'Cash' })).status, 409);
    assert.equal((await staff2.del(`/api/sales/${saleId}`)).status, 403);
    assert.equal((await admin.del(`/api/sales/${saleId}`)).status, 200);
    assert.equal((await staff.get(`/api/products/${productId}`)).product.qty, 5);
    assert.equal((await staff.get('/api/sales')).total, 0);
  });
  await t.test('purchases add stock, update cost and track what is owed', async () => {
    const r = await admin.post('/api/purchases', { productId, qty: 10, unitCost: 36000, amountPaid: 200000 });
    assert.equal(r.status, 201); assert.equal(r.stock, 15); assert.equal(r.purchase.unpaid, 160000);
    assert.equal((await admin.get(`/api/products/${productId}`)).product.cost, 36000);
    assert.equal((await admin.get('/api/suppliers')).data.find((s) => s.id === supplierId).owing, 160000);
    assert.equal((await admin.post(`/api/suppliers/${supplierId}/payments`, { amount: 999999 })).status, 422);
    assert.equal((await admin.post(`/api/suppliers/${supplierId}/payments`, { amount: 60000 })).supplier.owing, 100000);
    assert.equal((await staff2.post('/api/purchases', { productId, qty: 1, unitCost: 1 })).status, 403);
  });
  await t.test('stock history records every change', async () => {
    const types = (await admin.get('/api/stock-movements')).data.map((m) => m.type);
    for (const x of ['PURCHASE', 'SALE', 'RETURN']) assert.ok(types.includes(x), `missing ${x}`);
  });
  await t.test('analytics summary has the dashboard shape', async () => {
    await staff.post('/api/sales', { productId, qty: 1, payment: 'Transfer' });
    const a = await admin.get('/api/analytics/summary?range=30D'); assert.equal(a.status, 200);
    for (const k of ['kpis', 'series', 'categories', 'topProducts', 'weekdays', 'staff', 'payments', 'stock', 'stockSummary']) assert.ok(k in a, k);
    assert.equal(a.kpis.current.orders, 1); assert.equal((await staff.get('/api/analytics/summary')).status, 403);
  });

  await t.test('staff cannot see or touch other people\'s sales', async () => {
    assert.equal((await staff.get('/api/sales')).total, 1);            // Sarah sees her own
    assert.equal((await staff2.get('/api/sales')).total, 0);           // Grace sees none of Sarah's
    const id = (await staff.get('/api/sales')).data[0].id;
    assert.equal((await staff2.get(`/api/sales/${id}`)).status, 404);
    assert.equal((await staff2.del(`/api/sales/${id}`)).status, 403);
    assert.equal((await staff.post('/api/sales', { productId, qty: 1, payment: 'Cash', staffId: (await admin.get('/api/users')).data[0].id })).status, 403); // no selling "as" someone else
    assert.ok(!('profit' in (await staff.get('/api/sales')).data[0]));
  });
  await t.test('offline retries are safe: the same client id never creates a second sale', async () => {
    const id = '11111111-1111-4111-8111-111111111111', before = (await staff.get(`/api/products/${productId}`)).product.qty;
    const a = await staff.post('/api/sales', { id, productId, qty: 1, payment: 'Cash' }), b = await staff.post('/api/sales', { id, productId, qty: 1, payment: 'Cash' });
    assert.equal(a.status, 201); assert.equal(b.status, 200); assert.equal(b.duplicate, true);
    assert.equal((await staff.get(`/api/products/${productId}`)).product.qty, before - 1);
    assert.equal((await staff2.post('/api/sales', { id, productId, qty: 1, payment: 'Cash' })).status, 409); // someone else's id
    const pid = '22222222-2222-4222-8222-222222222222';
    assert.equal((await admin.post('/api/products', { id: pid, name: 'Offline Wig', category: 'Wigs', price: 100000 })).product.id, pid);
    assert.equal((await admin.post('/api/products', { id: pid, name: 'Offline Wig', category: 'Wigs', price: 100000 })).status, 200);
  });
  await t.test('sync endpoint: full first, then only changes and deletions, scoped by role', async () => {
    const full = await admin.get('/api/sync/changes'); assert.equal(full.full, true); assert.ok(full.products.length >= 2 && full.staff.length >= 3 && full.serverTime);
    const pid = '22222222-2222-4222-8222-222222222222';
    await admin.patch(`/api/products/${pid}`, { price: 120000 });
    const inc = await admin.get(`/api/sync/changes?since=${encodeURIComponent(full.serverTime)}`);
    assert.equal(inc.full, false); assert.ok(inc.products.some((p) => p.id === pid && p.price === 120000));
    await admin.del(`/api/products/${pid}`);
    assert.ok((await admin.get(`/api/sync/changes?since=${encodeURIComponent(full.serverTime)}`)).deleted.products.includes(pid));
    const s = await staff.get('/api/sync/changes'); assert.equal(s.suppliers.length, 0); assert.ok(s.sales.every((x) => x.staff === 'Sarah')); assert.ok(!('cost' in s.products[0]));
  });
  await t.test('email: transactions are batched and sent, full report attaches every record', async () => {
    await flushNow();
    const tx = outbox.find((m) => /Sale SL-/.test(m.html)); assert.ok(tx, 'no sale email'); assert.match(tx.subject, /transaction/);
    assert.equal((await staff.post('/api/email/report')).status, 403);
    const r = await admin.post('/api/email/report'); assert.equal(r.status, 200); assert.equal(r.sentTo, 'o***@example.com');
    for (const f of ['products.csv', 'sales.csv', 'suppliers.csv', 'purchases.csv', 'stock_movements.csv', 'users.csv']) assert.ok(r.attachments.includes(f), f);
    assert.equal(outbox.at(-1).to, 'owner@example.com'); assert.equal((await admin.get('/api/email/status')).enabled, true);
    assert.equal(toCsv([{ a: '=HYPERLINK("x")', b: -2, c: 'x,y' }], [['a', (r) => r.a], ['b', (r) => r.b], ['c', (r) => r.c]]).split('\n')[1], `"'=HYPERLINK(""x"")",-2,"x,y"`); // formula injection guarded, numbers untouched
  });
  await t.test('admin gives staff extra permissions: implied access, expiry, revoke, no self-promotion', async () => {
    const users = (await admin.get('/api/users')).data; graceId = users.find((u) => u.email === 'grace@salon.test').id; const adminId = users.find((u) => u.role === 'admin').id;
    const put = (c, id, body) => c.call('PUT', `/api/users/${id}/permissions`, body);
    assert.deepEqual((await staff2.get('/api/auth/me')).user.permissions, []);
    const denied = await staff2.patch(`/api/products/${productId}`, { price: 1 }); assert.equal(denied.status, 403); assert.equal(denied.code, 'PERMISSION_DENIED');
    assert.equal((await put(staff2, graceId, { permissions: ['inventory.edit'] })).status, 403); // staff cannot promote themselves
    const g = await put(admin, graceId, { permissions: ['inventory.edit'], hours: 2 }); assert.equal(g.status, 200);
    assert.ok(g.user.permissions.includes('inventory.edit') && g.user.permissions.includes('costs.view'), 'costs.view should come with inventory.edit'); assert.ok(g.user.grants['inventory.edit'], 'time-limited grant has an expiry');
    const edit = await staff2.patch(`/api/products/${productId}`, { price: 54000 }); assert.equal(edit.status, 200); assert.equal(edit.product.price, 54000); assert.ok('cost' in edit.product);
    assert.equal((await staff2.post('/api/products', { name: 'Nope Nope', price: 5, category: 'Wigs' })).status, 403); // creating was not granted
    assert.equal((await staff2.del(`/api/products/${productId}`)).status, 403);                                       // deleting was not granted
    await User.update({ grants: { 'inventory.edit': new Date(Date.now() - 1000).toISOString() } }, { where: { id: graceId } });
    assert.equal((await staff2.patch(`/api/products/${productId}`, { price: 1 })).status, 403);                        // expired = stops at once
    assert.deepEqual((await put(admin, graceId, { permissions: [] })).user.permissions, []);
    assert.equal((await put(admin, adminId, { permissions: ['costs.view'] })).status, 409);
    assert.equal((await put(admin, graceId, { permissions: ['users.delete'] })).status, 422);
  });
  await t.test('sales.edit and sales.delete: staff can correct sales, stock follows, profit stays hidden', async () => {
    const put = (body) => admin.call('PUT', `/api/users/${graceId}/permissions`, body), mine = (await staff.get('/api/sales')).data[0];
    assert.equal((await staff2.patch(`/api/sales/${mine.id}`, { qty: 1 })).status, 403);
    await put({ permissions: ['sales.edit'] }); assert.ok((await staff2.get('/api/sales')).total >= 1); // seeing all sales comes with it
    const before = (await admin.get(`/api/products/${mine.productId}`)).product.qty;
    const up = await staff2.patch(`/api/sales/${mine.id}`, { qty: mine.qty + 1, payment: 'Card' });
    assert.equal(up.status, 200); assert.equal(up.sale.total, mine.unitPrice * (mine.qty + 1)); assert.equal(up.sale.payment, 'Card'); assert.ok(!('profit' in up.sale));
    assert.equal((await admin.get(`/api/products/${mine.productId}`)).product.qty, before - 1);
    assert.equal((await staff2.patch(`/api/sales/${mine.id}`, { qty: 99999 })).status, 409);
    assert.equal((await staff2.del(`/api/sales/${mine.id}`)).status, 403);
    await put({ permissions: ['sales.delete'] }); const del = await staff2.del(`/api/sales/${mine.id}`); assert.equal(del.status, 200);
    assert.equal((await admin.get(`/api/products/${mine.productId}`)).product.qty, before - 1 + mine.qty + 1);
    await put({ permissions: [] });
  });
  await t.test('suppliers.manage and analytics.view; accounts and purchases stay admin-only; sync carries fresh permissions', async () => {
    const put = (body) => admin.call('PUT', `/api/users/${graceId}/permissions`, body);
    assert.equal((await staff2.get('/api/suppliers')).status, 403); assert.equal((await staff2.get('/api/analytics/summary')).status, 403);
    await put({ permissions: ['suppliers.manage', 'analytics.view'] });
    assert.equal((await staff2.get('/api/suppliers')).status, 200); assert.equal((await staff2.get('/api/analytics/summary')).status, 200);
    assert.equal((await staff2.post('/api/purchases', { productId, qty: 1, unitCost: 1 })).status, 403); assert.equal((await staff2.get('/api/users')).status, 403);
    const s = await staff2.get('/api/sync/changes'); assert.ok(s.suppliers.length >= 1); assert.ok(s.me.permissions.includes('analytics.view'));
    await put({ permissions: [] }); assert.equal((await staff2.get('/api/suppliers')).status, 403);
  });
  await t.test('email can be set up from the app: admin only, password-confirmed, stored encrypted, old address warned', async () => {
    const body = { to: 'new@example.com', user: 'sender@gmail.com', pass: 'abcd efgh ijkl mnop', currentPassword: GOOD }, put = (c, b) => c.call('PUT', '/api/email/settings', b);
    assert.equal((await put(staff, body)).status, 403); assert.equal((await staff.get('/api/email/status')).status, 403);
    assert.equal((await put(admin, { ...body, currentPassword: 'Wrong-Pass-1' })).status, 401); assert.equal((await put(admin, { ...body, to: 'not-an-email' })).status, 422);
    outbox.length = 0; const r = await put(admin, body); assert.equal(r.status, 200); assert.equal(r.via, 'app'); assert.equal(r.testSent, true);
    const s = await admin.get('/api/email/settings'); assert.equal(s.to, 'new@example.com'); assert.equal(s.hasPassword, true); assert.ok(!('pass' in s) && !JSON.stringify(s).includes('abcd'), 'the password never comes back');
    const row = await Setting.findByPk('email.pass'); assert.ok(row && !row.value.includes('abcd') && !row.value.includes('mnop'), 'stored encrypted');
    assert.ok(outbox.some((m) => m.to === 'new@example.com' && /working/.test(m.subject)), 'test email goes to the new address'); assert.ok(outbox.some((m) => m.to === 'owner@example.com' && /address changed/.test(m.subject)), 'the old address is warned');
    assert.equal((await admin.post('/api/email/report')).sentTo, 'n***@example.com'); assert.equal(outbox.at(-1).to, 'new@example.com');
    assert.equal((await admin.post('/api/email/test')).status, 200); assert.equal((await staff.post('/api/email/test')).status, 403);
    const keep = await put(admin, { to: 'new@example.com', user: 'sender@gmail.com', currentPassword: GOOD }); assert.equal(keep.status, 200, 'changing other settings does not need the app password again');
    assert.equal((await admin.call('DELETE', '/api/email/settings', { currentPassword: 'Wrong-Pass-1' })).status, 401);
    assert.equal((await admin.call('DELETE', '/api/email/settings', { currentPassword: GOOD })).status, 200); assert.equal((await admin.get('/api/email/status')).via, 'test'); assert.equal(await Setting.count({ where: { key: 'email.pass' } }), 0);
  });
  await t.test('branches: admin adds a branch; staff are tied to their own branch and cannot see or sell another branch\'s stock', async () => {
    mainId = (await admin.get('/api/branches')).data.find((b) => b.isMain).id; sarahId = (await admin.get('/api/users')).data.find((u) => u.email === 'sarah@salon.test').id;
    assert.equal((await staff.post('/api/branches', { name: 'Sneaky' })).status, 403);
    const b2 = await admin.post('/api/branches', { name: 'Lekki Branch', region: 'Lagos', address: '1 Admiralty Way', phone: '0800' }); assert.equal(b2.status, 201); branch2Id = b2.branch.id;
    assert.equal((await admin.post('/api/branches', { name: 'Lekki Branch' })).status, 409);
    const p2 = await admin.post('/api/products', { name: 'Lekki Wig 22"', category: 'Wigs', qty: 6, min: 2, cost: 90000, price: 140000, branchId: branch2Id }); assert.equal(p2.status, 201); assert.equal(p2.product.branchId, branch2Id); product2Id = p2.product.id;
    assert.equal((await staff.get(`/api/products/${product2Id}`)).status, 404); assert.ok(!(await staff.get('/api/products')).data.some((p) => p.id === product2Id));
    assert.equal((await staff.post('/api/sales', { productId: product2Id, qty: 1, payment: 'Cash' })).status, 404); assert.equal((await staff.get('/api/branches')).data.length, 1);
    assert.equal((await admin.patch(`/api/users/${graceId}`, { branchId: branch2Id })).status, 200);
    const g = await staff2.post('/api/sales', { productId: product2Id, qty: 2, payment: 'Transfer' }); assert.equal(g.status, 201); assert.equal(g.sale.branchId, branch2Id);
    assert.equal((await staff2.post('/api/sales', { productId, qty: 1, payment: 'Cash' })).status, 404);
    assert.equal((await admin.get(`/api/products?branchId=${branch2Id}`)).data.length, 1); assert.ok((await admin.get('/api/products')).data.length > 1);
    assert.equal((await admin.patch(`/api/branches/${branch2Id}`, { isActive: false })).status, 409); assert.equal((await admin.patch(`/api/branches/${mainId}`, { isActive: false })).status, 409);
    const sum = await admin.get('/api/branches/summary?range=30D'); const lekki = sum.branches.find((b) => b.id === branch2Id); assert.equal(lekki.revenue, 280000); assert.equal(lekki.orders, 1); assert.equal(lekki.products, 1); assert.equal(lekki.staff, 1); assert.equal((await staff.get('/api/branches/summary')).status, 403);
    const sa = await admin.get('/api/sync/changes'), ss = await staff.get('/api/sync/changes'); assert.equal(sa.branches.length, 2); assert.equal(ss.branches.length, 1); assert.ok(!ss.products.some((p) => p.branchId !== mainId));
  });
  await t.test('customers: anyone can add one while selling, editing needs permission, sales carry the customer, branches stay separate', async () => {
    const c = await staff.post('/api/customers', { name: 'Amaka Obi', phone: '0803 000 1111' }); assert.equal(c.status, 201); custId = c.customer.id; assert.equal(c.customer.branchId, mainId);
    const dup = await staff.post('/api/customers', { id: custId, name: 'Amaka Obi' }); assert.equal(dup.status, 200); assert.equal(dup.duplicate, true);
    assert.equal((await staff.patch(`/api/customers/${custId}`, { name: 'Amaka O.' })).status, 403); assert.equal((await staff.del(`/api/customers/${custId}`)).status, 403);
    assert.ok(!(await staff2.get('/api/customers')).data.some((x) => x.id === custId), 'other branch cannot see her');
    const s = await staff.post('/api/sales', { productId, qty: 1, payment: 'Card', customerId: custId }); assert.equal(s.status, 201); assert.equal(s.sale.customer, 'Amaka Obi');
    const row = (await staff.get('/api/customers')).data.find((x) => x.id === custId); assert.equal(row.orders, 1); assert.ok(row.spent > 0);
    assert.equal((await staff2.post('/api/sales', { productId: product2Id, qty: 1, payment: 'Cash', customerId: custId })).status, 404);
    await admin.call('PUT', `/api/users/${sarahId}/permissions`, { permissions: ['customers.manage'] }); assert.equal((await staff.patch(`/api/customers/${custId}`, { notes: 'Prefers 22 inch' })).status, 200); await admin.call('PUT', `/api/users/${sarahId}/permissions`, { permissions: [] });
    assert.ok((await staff.get('/api/sync/changes')).customers.some((x) => x.id === custId));
  });
  await t.test('money timeline: sales, refunds, edits, refused payments, purchases and supplier payments, with filters, totals and permission', async () => {
    const dec = await staff.post('/api/transactions/declined', { amount: 25000, method: 'Card', reason: 'Card declined', customerId: custId }); assert.equal(dec.status, 201);
    assert.equal((await staff.post('/api/transactions/declined', { id: dec.id, amount: 25000, method: 'Card' })).duplicate, true); assert.equal((await staff.get('/api/transactions')).status, 403);
    const tl = await admin.get('/api/transactions'), kinds = new Set(tl.data.map((e) => e.kind)); for (const k of ['sale', 'refund', 'adjustment', 'declined', 'purchase', 'supplier_payment']) assert.ok(kinds.has(k), `timeline is missing ${k}`);
    assert.equal(tl.totals.net, tl.totals.moneyIn - tl.totals.moneyOut); assert.ok(tl.totals.declinedCount >= 1 && tl.totals.declinedAmount >= 25000); assert.ok(tl.totals.byMethod.Card && tl.totals.refunds > 0);
    assert.ok((await admin.get('/api/transactions?type=declined')).data.every((e) => e.kind === 'declined')); assert.ok((await admin.get('/api/transactions?method=Card')).data.every((e) => e.method === 'Card'));
    const mine = await admin.get(`/api/transactions?customerId=${custId}`); assert.ok(mine.data.length >= 2 && mine.data.every((e) => e.customer === 'Amaka Obi' || e.customer === 'Amaka O.')); assert.ok((await admin.get('/api/transactions?q=amaka')).data.length >= 2);
    const b2 = await admin.get(`/api/transactions?branchId=${branch2Id}`); assert.ok(b2.data.length >= 1 && b2.data.every((e) => e.branchId === branch2Id));
    await admin.call('PUT', `/api/users/${sarahId}/permissions`, { permissions: ['transactions.view'] }); const st = await staff.get('/api/transactions');
    assert.equal(st.status, 200); assert.ok(st.data.length > 0 && st.data.every((e) => !e.branchId || e.branchId === mainId), 'only her branch'); assert.ok(!st.data.some((e) => e.kind === 'supplier_payment'), 'company-level payments stay hidden');
    await admin.call('PUT', `/api/users/${sarahId}/permissions`, { permissions: [] });
  });
  await t.test('exports: a spreadsheet per metric, the low-stock PDF with profit, margin and turnover, the timeline and all-branches workbooks', async () => {
    const open = async (r) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.buf); return wb; }, XLSX = /spreadsheetml/;
    assert.equal((await staff.bin('/api/exports/sales.xlsx')).status, 403); assert.equal((await staff.bin('/api/exports/low-stock.pdf')).status, 403); assert.equal((await staff.bin('/api/exports/branches.xlsx')).status, 403); assert.equal((await staff.bin('/api/exports/transactions.xlsx')).status, 403);
    for (const m of ['revenue', 'profit', 'orders', 'units', 'aov']) { const r = await admin.bin(`/api/exports/sales.xlsx?metric=${m}&range=30D`); assert.equal(r.status, 200, m); assert.match(r.type, XLSX); assert.match(r.disp, new RegExp(`${m}-report`)); }
    const r = await admin.bin('/api/exports/sales.xlsx?metric=profit&range=30D'), wb = await open(r), names = wb.worksheets.map((w) => w.name);
    for (const n of ['Summary', 'Gross profit by day', 'By product', 'By category', 'By staff', 'By payment method', 'By branch', 'Sales detail', 'Inventory', 'Suppliers', 'Low stock']) assert.ok(names.includes(n), `missing sheet ${n}: ${names}`);
    assert.equal(wb.getWorksheet('Summary').getCell('A1').value, 'Gross profit report'); const detail = wb.getWorksheet('Sales detail'); assert.ok(detail.rowCount > 2); assert.ok(wb.getWorksheet('Inventory').rowCount > 2);
    const one = await open(await admin.bin(`/api/exports/sales.xlsx?metric=revenue&branchId=${branch2Id}`)); assert.ok(!one.worksheets.some((w) => w.name === 'By branch')); assert.equal(one.getWorksheet('Sales detail').rowCount, 2, 'only the one sale made at that branch');
    await admin.post('/api/products', { name: 'Restock Test', category: 'Hair care', qty: 10, min: 4, cost: 1000, price: 2000 }); const rid = (await admin.get('/api/products?q=restock test')).data[0].id;
    await staff.post('/api/sales', { productId: rid, qty: 8, payment: 'Cash' });
    const low = await admin.get('/api/exports/low-stock.json?range=90D'), it = low.items.find((i) => i.id === rid); assert.ok(it, 'low item listed');
    assert.equal(it.profitPerUnit, 1000); assert.equal(it.marginPct, 50); assert.equal(it.sold, 8); assert.equal(it.turnover, 5.41); assert.equal(it.suggestedQty, 1); assert.equal(it.restockCost, 1000); assert.equal(it.verdict.code, 'small');
    assert.ok(low.business.marginPct > 0 && low.business.turnover >= 0 && low.totals.count >= 1); assert.ok(low.items.every((i) => i.verdict.text));
    const pdf = await admin.bin('/api/exports/low-stock.pdf'); assert.equal(pdf.status, 200); assert.equal(pdf.type, 'application/pdf'); assert.equal(pdf.buf.subarray(0, 4).toString(), '%PDF'); assert.ok(pdf.buf.length > 3000);
    const tx = await open(await admin.bin('/api/exports/transactions.xlsx')); for (const n of ['Summary', 'Timeline', 'Refused payments', 'Refunds']) assert.ok(tx.getWorksheet(n), n); assert.ok(tx.getWorksheet('Refused payments').rowCount >= 2 && tx.getWorksheet('Refunds').rowCount >= 2);
    const bw = await open(await admin.bin('/api/exports/branches.xlsx')); for (const n of ['All branches', 'All sales', 'Sales - Lekki Branch', 'Sales - Main branch', 'Inventory (all)', 'Customers (all)']) assert.ok(bw.getWorksheet(n), `missing ${n}`);
    const ab = bw.getWorksheet('All branches'); let total = 0, rev = 0; ab.eachRow((row, i) => { if (i === 1) return; const v = Number(row.getCell(3).value) || 0; row.getCell(1).value === 'ALL BRANCHES' ? (total = v) : (rev += v); }); assert.equal(total, rev, 'the ALL BRANCHES row adds up'); assert.ok(total > 0);
    const only = await open(await admin.bin(`/api/exports/branches.xlsx?branchId=${branch2Id}`)); assert.ok(!only.getWorksheet('Sales - Main branch'));
  });
  await t.test('upgrade safety: running the upgrade step twice changes nothing, and old rows with no branch move to the main branch', async () => {
    const { migrate, ensureMainBranch } = await import('../src/config/migrate.js'), { Product } = await import('../src/models/index.js'); await migrate(); await migrate();
    await Product.update({ branchId: null }, { where: { id: productId } }); const main = await ensureMainBranch(); assert.equal((await Product.findByPk(productId)).branchId, main.id); assert.equal(main.id, mainId);
  });
  await t.test('sales search is case-insensitive', async () => { const d = (await admin.get('/api/sales?q=BRAZILIAN')).data; assert.ok(d.length >= 1 && d.every((s) => /brazilian/i.test(s.name))); });
  await t.test('lockout after repeated failures, admin can unlock', async () => {
    const c = new Client(base); for (let i = 0; i < 3; i++) await login(c, 'sarah@salon.test', 'Wrong-Pass-1');
    assert.equal((await login(c, 'sarah@salon.test', STAFFPW)).status, 423);
    const id = (await admin.get('/api/users')).data.find((u) => u.email === 'sarah@salon.test').id;
    await admin.patch(`/api/users/${id}`, { unlock: true }); assert.equal((await login(c, 'sarah@salon.test', STAFFPW)).status, 200);
  });
  await t.test('the last admin cannot be removed', async () => {
    const id = (await admin.get('/api/users')).data.find((u) => u.role === 'admin').id;
    assert.equal((await admin.del(`/api/users/${id}`)).status, 409);
  });
  await t.test('health checks', async () => assert.equal((await new Client(base).get('/health/ready')).status, 200));
});
server.close(); await sequelize.close();
