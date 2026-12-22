import nodemailer from 'nodemailer';
import { Op } from 'sequelize';
import { env } from '../config/env.js';
import { getEmailConfig } from './emailConfig.js';
import { getModels } from '../models/index.js';

const ngn = (n) => '₦' + Number(n || 0).toLocaleString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const outbox = []; // only filled when EMAIL_TRANSPORT=json (used by the tests)

let transport, transportKey;
export const resetTransport = () => { transport = undefined; transportKey = null; };
function getTransport() {
  const c = getEmailConfig(); if (!c) return null;
  const k = JSON.stringify([c.via, c.host, c.port, c.secure, c.user, c.pass]);
  if (transport !== undefined && k === transportKey) return transport;
  transportKey = k;
  transport = process.env.EMAIL_TRANSPORT === 'json' ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass } });
  return transport;
}
export const emailEnabled = () => Boolean(getEmailConfig());
export const mask = (to = '') => to.replace(/^(.).*(@.*)$/, '$1***$2');
export const maskedRecipient = () => mask(getEmailConfig()?.to);

// Reports always go to the saved recipient. Only the admin can change it, and changing it needs their password
// and warns the old address, so a stolen session cannot quietly redirect your business data.
export async function send({ subject, html, text, attachments, to }) {
  const c = getEmailConfig(); if (!c) throw new Error('Email is not set up yet');
  await getTransport().sendMail({ from: c.from, to: to || c.to, subject, html, text, attachments });
  if (process.env.EMAIL_TRANSPORT === 'json') outbox.push({ subject, html, text, to: to || c.to, attachments: (attachments || []).map((a) => a.filename) });
}

// ---------- CSV ----------
const cell = (v) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stops spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows, cols) => [cols.map((c) => c[0]).join(','), ...rows.map((r) => cols.map((c) => cell(c[1](r))).join(','))].join('\n');

// ---------- Live transaction emails (batched) ----------
const describe = ({ action, details: d = {} }) => ({
  SALE_CREATE: `Sale ${d.receiptNo}: ${d.qty} x ${d.product} = ${ngn(d.total)} (${d.payment}), sold by ${d.staff}`,
  SALE_DELETE: `Sale ${d.receiptNo} deleted: ${d.qty} x ${d.product} (${ngn(d.total)}), stock restored`,
  PURCHASE_CREATE: `Purchase: ${d.qty} x ${d.product} at ${ngn(d.unitCost)} each (total ${ngn(d.total)})`,
  PAYMENT_DECLINED: `Payment REFUSED (${d.method}) ${ngn(d.amount)}${d.customer ? ' from ' + d.customer : ''}${d.reason ? ': ' + d.reason : ''}`, BRANCH_CREATE: `New branch opened: ${d.name}`, BRANCH_UPDATE: `Branch changed: ${d.name}`,
  SALE_UPDATE: `Sale ${d.receiptNo} edited (${d.product}): ${d.from?.qty} -> ${d.to?.qty} units, ${d.from?.payment} -> ${d.to?.payment}`,
  USER_PERMISSIONS: `Permissions for ${d.name} set to: ${(d.permissions || []).join(', ') || 'none'}${d.hours ? ` for ${d.hours}h` : ''}`,
  SUPPLIER_PAYMENT: `Paid supplier ${d.supplier}: ${ngn(d.amount)}`,
  SUPPLIER_CREATE: 'A supplier was added', SUPPLIER_UPDATE: 'A supplier was updated', SUPPLIER_DELETE: 'A supplier was deleted', CATEGORY_CREATE: 'A category was added', CATEGORY_DELETE: 'A category was deleted',
  USER_CREATE: `A ${d.role || ''} account was created`, USER_UPDATE: `An account was changed (${(d.fields || []).join(', ')})`, USER_DEACTIVATE: 'An account was deactivated',
  PRODUCT_CREATE: `Product added: ${d.name}`, PRODUCT_UPDATE: `Product changed: ${d.name} (${(d.fields || []).join(', ')})`, PRODUCT_DELETE: `Product deleted: ${d.name}`,
}[action] || (action.startsWith('STOCK_') ? `Stock ${action.slice(6).toLowerCase()}: ${d.product} (${d.quantity > 0 ? '+' : ''}${d.quantity}, now ${d.balance})` : action.replace(/_/g, ' ').toLowerCase()));

let queue = [], timer = null;
const arm = (secs) => { timer = setTimeout(() => flushNow().catch(() => {}), secs * 1000); timer.unref?.(); };
export function queueTransaction(ev) {
  if (!emailEnabled()) return;
  queue.push({ ...ev, at: new Date() });
  if (!timer) arm(env.emailBatchSeconds);
}
export async function flushNow() {
  clearTimeout(timer); timer = null;
  if (!queue.length) return;
  const batch = queue; queue = [];
  const rows = batch.map((b) => `<tr><td>${esc(b.at.toLocaleTimeString('en-GB', { timeZone: env.emailTz }))}</td><td>${esc(b.by || 'system')}</td><td>${esc(describe(b))}</td></tr>`).join('');
  try {
    await send({ subject: `Salon: ${batch.length} new transaction${batch.length > 1 ? 's' : ''}`,
      html: `<h2>New activity</h2><table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-family:sans-serif"><tr><th>Time</th><th>By</th><th>What happened</th></tr>${rows}</table>`,
      text: batch.map((b) => `${b.by || 'system'}: ${describe(b)}`).join('\n') });
  } catch (e) {
    console.error('Email send failed:', e.message);
    const retry = batch.map((b) => ({ ...b, tries: (b.tries || 0) + 1 })).filter((b) => b.tries < 3);
    queue.unshift(...retry); if (queue.length && !timer) arm(Math.max(30, env.emailBatchSeconds));
  }
}

// ---------- Full report with every record attached as CSV ----------
const MAX = 50000;
export async function buildFullReport(req, reason = 'Full report') {
  const { Branch: B, Customer: C, PaymentAttempt: PA, Product: P, Category: Cat, Supplier: Sup, Sale: S, Purchase: Pur, StockMovement: SM, SupplierPayment: SP, User: U } = getModels(req);
  const [branches, customers, declined] = await Promise.all([B.findAll(), C.findAll({ order: [['name', 'ASC']] }), PA.findAll({ order: [['occurredAt', 'DESC']], limit: MAX })]), bn = Object.fromEntries(branches.map((b) => [b.id, b.name]));
  const [products, suppliers, sales, purchases, moves, payments, users] = await Promise.all([
    P.findAll({ include: [Cat, Sup], order: [['name', 'ASC']] }), Sup.findAll({ order: [['name', 'ASC']] }),
    S.findAll({ order: [['soldAt', 'DESC']], limit: MAX }), Pur.findAll({ include: [Sup], order: [['receivedAt', 'DESC']], limit: MAX }),
    SM.findAll({ include: [{ model: P, paranoid: false }, U], order: [['createdAt', 'DESC']], limit: MAX }),
    SP.findAll({ include: [Sup, U], order: [['createdAt', 'DESC']], limit: MAX }), U.findAll({ order: [['name', 'ASC']] }),
  ]);
  const day = sales.filter((s) => +new Date(s.soldAt) >= Date.now() - 864e5);
  const stockValue = products.reduce((a, p) => a + p.qty * p.costPrice, 0), low = products.filter((p) => p.qty <= p.minQty);
  const attachments = [
    ['products', products, [['id', (p) => p.id], ['sku', (p) => p.sku], ['name', (p) => p.name], ['branch', (p) => bn[p.branchId]], ['category', (p) => p.Category?.name], ['supplier', (p) => p.Supplier?.name], ['qty', (p) => p.qty], ['min_qty', (p) => p.minQty], ['cost_price', (p) => p.costPrice], ['selling_price', (p) => p.sellingPrice], ['stock_value_at_cost', (p) => p.qty * p.costPrice]]],
    ['suppliers', suppliers, [['id', (s) => s.id], ['name', (s) => s.name], ['phone', (s) => s.phone], ['city', (s) => s.city], ['amount_owing', (s) => s.owing]]],
    ['sales', sales, [['receipt', (s) => s.receiptNo], ['date', (s) => s.soldAt], ['branch', (s) => bn[s.branchId]], ['customer', (s) => s.customerName], ['product', (s) => s.productName], ['category', (s) => s.categoryName], ['qty', (s) => s.qty], ['unit_price', (s) => s.unitPrice], ['total', (s) => s.total], ['profit', (s) => s.profit], ['payment', (s) => s.paymentMethod], ['staff', (s) => s.staffName]]],
    ['purchases', purchases, [['date', (p) => p.receivedAt], ['product', (p) => p.productName], ['supplier', (p) => p.Supplier?.name], ['qty', (p) => p.qty], ['unit_cost', (p) => p.unitCost], ['total', (p) => p.total], ['paid', (p) => p.amountPaid], ['note', (p) => p.note]]],
    ['stock_movements', moves, [['date', (m) => m.createdAt], ['product', (m) => m.Product?.name], ['type', (m) => m.type], ['quantity', (m) => m.quantity], ['balance_after', (m) => m.balanceAfter], ['reason', (m) => m.reason], ['by', (m) => m.User?.name]]],
    ['supplier_payments', payments, [['date', (p) => p.createdAt], ['supplier', (p) => p.Supplier?.name], ['amount', (p) => p.amount], ['note', (p) => p.note], ['by', (p) => p.User?.name]]],
    ['customers', customers, [['name', (c) => c.name], ['branch', (c) => bn[c.branchId]], ['phone', (c) => c.phone], ['email', (c) => c.email], ['notes', (c) => c.notes]]],
    ['branches', branches, [['name', (b) => b.name], ['region', (b) => b.region], ['address', (b) => b.address], ['phone', (b) => b.phone], ['main', (b) => b.isMain], ['active', (b) => b.isActive]]],
    ['refused_payments', declined, [['date', (d) => d.occurredAt], ['branch', (d) => bn[d.branchId]], ['customer', (d) => d.customerName], ['method', (d) => d.method], ['amount', (d) => d.amount], ['reason', (d) => d.reason], ['by', (d) => d.staffName]]],
    ['users', users, [['name', (u) => u.name], ['email', (u) => u.email], ['role', (u) => u.role], ['active', (u) => u.isActive], ['last_login', (u) => u.lastLoginAt]]],
  ].map(([name, rows, cols]) => ({ filename: `${name}.csv`, content: toCsv(rows, cols), contentType: 'text/csv' }));
  const html = `<h2>${esc(reason)}</h2><p>Generated ${esc(new Date().toLocaleString('en-GB', { timeZone: env.emailTz }))}</p>
<ul><li><b>Last 24 hours:</b> ${day.length} sales, ${ngn(day.reduce((a, s) => a + s.total, 0))} revenue, ${ngn(day.reduce((a, s) => a + s.profit, 0))} profit</li>
<li><b>Stock value (at cost):</b> ${ngn(stockValue)} across ${products.length} products</li>
<li><b>Owed to suppliers:</b> ${ngn(suppliers.reduce((a, s) => a + s.owing, 0))}</li>
<li><b>Needs restocking (${low.length}):</b> ${esc(low.slice(0, 15).map((p) => `${p.name} (${p.qty})`).join(', ') || 'nothing')}</li></ul>
<p>Every record is attached as a CSV file: ${attachments.map((a) => a.filename).join(', ')}.</p>`;
  return { subject: `Salon report: ${reason}`, html, text: `${reason}. See attached CSV files.`, attachments };
}
export async function sendFullReport(req, reason) { const r = await buildFullReport(req, reason); await send(r); return r.attachments.map((a) => a.filename); }

// ---------- Daily report ----------
export function startEmailScheduler() {
  const t = setInterval(async () => {
    const c = getEmailConfig(); if (!c || c.dailyHour < 0) return;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: env.emailTz }).format(new Date()));
    if (hour !== c.dailyHour) return;
    // Daily report uses default models since it runs outside request context
    const { ActivityLog: AL } = getModels({});
    if (await AL.count({ where: { action: 'EMAIL_DAILY_REPORT', createdAt: { [Op.gte]: new Date(Date.now() - 20 * 3600e3) } } })) return;
    try {
      await sendFullReport({}, 'Daily report');
      await AL.create({ action: 'EMAIL_DAILY_REPORT', entity: 'email' });
      console.log('📧 Daily report sent');
    }
    catch (e) { console.error('Daily report failed:', e.message); }
  }, 60e3); t.unref?.();
  const c = getEmailConfig();
  console.log(c ? `📧 Emails go to ${mask(c.to)} (batched every ${env.emailBatchSeconds}s, daily report at ${c.dailyHour}:00 ${env.emailTz})` : 'ℹ️  Email is off. The admin can set it up in the app: Settings, Email reports.');
}
