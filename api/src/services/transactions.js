import { Op } from 'sequelize';
import { getModels } from '../models/index.js';
import { branchFilter, isAdminUser } from '../utils/scope.js';

const sum = (a, f) => a.reduce((x, e) => x + f(e), 0);
export async function timeline(req, user, f = {}) {
  const { Sale: S, Refund: R, Purchase: P, SupplierPayment: SP, PaymentAttempt: PA, ActivityLog: AL, Supplier: Sup, Branch: B, User: U } = getModels(req);
  const bw = branchFilter(user, f.branchId), admin = isAdminUser(user);
  const from = f.from ? new Date(f.from) : new Date(Date.now() - 90 * 864e5), to = f.to ? new Date(f.to) : new Date(), between = { [Op.between]: [from, to] };
  const ev = [], inRange = (d) => d && d >= from && d <= to;

  const sales = await S.findAll({ where: { ...bw, ...(f.customerId && { customerId: f.customerId }), [Op.or]: [{ soldAt: between }, { deletedAt: between }] }, paranoid: false, include: [{ model: B, attributes: ['name'] }] });
  for (const s of sales) {
    const base = { branchId: s.branchId, branch: s.Branch?.name, customerId: s.customerId, customer: s.customerName, method: s.paymentMethod, by: s.staffName };
    if (inRange(s.soldAt)) ev.push({ ...base, id: 'sale:' + s.id, kind: 'sale', at: s.soldAt, amount: s.total, status: 'paid', title: `Sale ${s.receiptNo}`, detail: `${s.qty} x ${s.productName}` });
    if (s.deletedAt && inRange(s.deletedAt)) ev.push({ ...base, id: 'refund:' + s.id, kind: 'refund', at: s.deletedAt, amount: -s.total, status: 'refunded', title: `Refund: sale ${s.receiptNo} cancelled`, detail: `${s.qty} x ${s.productName} went back to stock` });
  }
  const refundWhere = { ...bw, refundedAt: between };
  if (f.customerId) {
    const customerSales = await S.findAll({ where: { customerId: f.customerId }, attributes: ['id'] });
    const saleIds = customerSales.map((s) => s.id);
    if (saleIds.length) refundWhere.saleId = { [Op.in]: saleIds };
    else refundWhere.saleId = null;
  }
  for (const rf of await R.findAll({ where: refundWhere, include: [{ model: B, attributes: ['name'] }] }))
    ev.push({ id: 'refund:' + rf.id, kind: 'refund', at: rf.refundedAt, amount: -rf.amount, status: 'refunded', method: rf.paymentMethod, branchId: rf.branchId, branch: rf.Branch?.name, customer: rf.customerName, by: rf.staffName, title: `Refund ${rf.receiptNo}`, detail: `${rf.refundedQty} x ${rf.productName}${rf.reason ? ` — ${rf.reason}` : ''}` });
  for (const a of await PA.findAll({ where: { ...bw, ...(f.customerId && { customerId: f.customerId }), occurredAt: between }, include: [{ model: B, attributes: ['name'] }] }))
    ev.push({ id: 'declined:' + a.id, kind: 'declined', at: a.occurredAt, amount: 0, attempted: a.amount, status: 'declined', method: a.method, branchId: a.branchId, branch: a.Branch?.name, customerId: a.customerId, customer: a.customerName, by: a.staffName, title: `Payment refused (${a.method})`, detail: a.reason || 'No reason given' });
  if (!f.customerId) {
    for (const p of await P.findAll({ where: { ...bw, receivedAt: between }, include: [{ model: Sup, paranoid: false }, { model: B, attributes: ['name'] }, { model: U, attributes: ['name'] }] }))
      ev.push({ id: 'purchase:' + p.id, kind: 'purchase', at: p.receivedAt, amount: -p.amountPaid, status: p.total > p.amountPaid ? 'partly paid' : 'paid', branchId: p.branchId, branch: p.Branch?.name, by: p.User?.name, title: `Stock bought: ${p.qty} x ${p.productName}`, detail: `${p.Supplier?.name || 'Supplier'}, total ${p.total}${p.total > p.amountPaid ? `, still owed ${p.total - p.amountPaid}` : ''}` });
    if (admin && !bw.branchId) for (const p of await SP.findAll({ where: { createdAt: between }, include: [{ model: Sup, paranoid: false }, { model: U, attributes: ['name'] }] }))
      ev.push({ id: 'supplier:' + p.id, kind: 'supplier_payment', at: p.createdAt, amount: -p.amount, status: 'paid', by: p.User?.name, title: `Paid supplier ${p.Supplier?.name || ''}`.trim(), detail: p.note || '' });
    for (const l of await AL.findAll({ where: { action: 'SALE_UPDATE', createdAt: between }, include: [{ model: U, attributes: ['name'] }], limit: 3000 })) {
      const d = l.details || {}; if (!d.amountDelta) continue;
      if (bw.branchId ? d.branchId !== bw.branchId : false) continue;
      ev.push({ id: 'adjust:' + l.id, kind: 'adjustment', at: l.createdAt, amount: d.amountDelta, status: 'adjusted', method: d.method, branchId: d.branchId, customer: d.customer, by: l.User?.name, title: `Sale ${d.receiptNo} edited`, detail: `${d.from?.qty} to ${d.to?.qty} units, ${d.from?.payment} to ${d.to?.payment}` });
    }
  }
  const types = [].concat(f.type || []).flatMap((t) => String(t).split(',')).filter(Boolean), q = (f.q || '').toLowerCase();
  const rows = ev.filter((e) => (!types.length || types.includes(e.kind)) && (!f.method || e.method === f.method) && (!f.status || e.status === f.status)
    && (!q || `${e.title} ${e.detail} ${e.customer || ''} ${e.by || ''}`.toLowerCase().includes(q))).sort((a, b) => b.at - a.at);
  const byMethod = {}; for (const e of rows) if (e.method && e.amount) { const m = (byMethod[e.method] ||= { in: 0, out: 0, count: 0 }); e.amount > 0 ? (m.in += e.amount) : (m.out -= e.amount); m.count++; }
  const declined = rows.filter((e) => e.kind === 'declined'), moneyIn = sum(rows.filter((e) => e.amount > 0), (e) => e.amount), moneyOut = -sum(rows.filter((e) => e.amount < 0), (e) => e.amount);
  const totals = { moneyIn, moneyOut, net: moneyIn - moneyOut, refunds: -sum(rows.filter((e) => e.kind === 'refund'), (e) => e.amount), declinedCount: declined.length, declinedAmount: sum(declined, (e) => e.attempted), byMethod, events: rows.length };
  const limit = Math.min(f.limit || 100, 100000), page = f.page || 1;
  return { data: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit, totals, from, to };
}
