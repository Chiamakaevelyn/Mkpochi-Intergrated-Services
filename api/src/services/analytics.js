import { Op } from 'sequelize';
import { getModels } from '../models/index.js';
import { HttpError } from '../utils/http.js';

const D = 864e5, RANGES = { '7D': 7, '30D': 30, '90D': 90, '6M': 180 };
const sum = (a, f) => a.reduce((x, s) => x + f(s), 0);
const r2 = (n) => Math.round(n * 100) / 100;
const pct = (c, p) => (p ? r2(((c - p) / p) * 100) : null);
const agg = (a) => { const revenue = sum(a, (s) => s.total), profit = sum(a, (s) => s.profit);
  return { revenue, profit, orders: a.length, units: sum(a, (s) => s.qty), aov: a.length ? r2(revenue / a.length) : 0, margin: revenue ? r2((profit / revenue) * 100) : 0 }; };
const group = (a, key, val) => { const m = {}; a.forEach((s) => { const k = key(s); m[k] = (m[k] || 0) + val(s); }); return Object.entries(m).map(([name, value]) => ({ name, value: r2(value) })); };
const metrics = (a) => ({ revenue: sum(a, (s) => s.total), profit: sum(a, (s) => s.profit), orders: a.length, units: sum(a, (s) => s.qty) });

// Same numbers the dashboard in the frontend shows, computed server-side.
export async function summary(req, { range = '30D', category, staffId, payment, branchId }) {
  const { Sale: S, Product: P, Category: Cat, Refund: R } = getModels(req);
  const days = RANGES[range]; if (!days) throw new HttpError(422, 'range must be 7D, 30D, 90D or 6M');
  const now = Date.now(), t0 = now - days * D;
  const where = { soldAt: { [Op.gte]: new Date(t0 - days * D) } };
  if (staffId) where.staffId = staffId; if (payment) where.paymentMethod = payment; if (branchId && branchId !== 'all') where.branchId = branchId;
  const all = await S.findAll({ where }); const t = (s) => +new Date(s.soldAt);
  const curNoCat = all.filter((s) => t(s) >= t0);
  const cur = curNoCat.filter((s) => !category || s.categoryName === category);
  const prev = all.filter((s) => t(s) < t0 && (!category || s.categoryName === category));
  const c = agg(cur), p = agg(prev);

  const size = days > 60 ? 7 : 1, nb = Math.ceil(days / size);
  const series = Array.from({ length: nb }, (_, i) => ({ date: new Date(t0 + i * size * D).toISOString().slice(0, 10), cur: [], prev: [] }));
  cur.forEach((s) => series[Math.min(nb - 1, Math.floor((t(s) - t0) / (size * D)))].cur.push(s));
  all.filter((s) => t(s) < t0 && (!category || s.categoryName === category)).forEach((s) => series[Math.min(nb - 1, Math.max(0, Math.floor((t(s) - t0 + days * D) / (size * D))))].prev.push(s));

  const total = sum(curNoCat, (s) => s.total) || 1;
  const topProducts = group(cur, (s) => s.productName, (s) => s.total).sort((a, b) => b.value - a.value).slice(0, 10)
    .map((r) => { const a = cur.filter((s) => s.productName === r.name); return { name: r.name, revenue: r.value, profit: r2(sum(a, (s) => s.profit)), units: sum(a, (s) => s.qty) }; });
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name, i) => ({ name, ...metrics(cur.filter((s) => (new Date(t(s)).getDay() + 6) % 7 === i)) }));

  const refundWhere = { refundedAt: { [Op.gte]: new Date(t0) } };
  if (staffId) refundWhere.staffId = staffId;
  if (payment) refundWhere.paymentMethod = payment;
  if (branchId && branchId !== 'all') refundWhere.branchId = branchId;
  const allRefunds = await R.findAll({ where: refundWhere });
  const curRefunds = allRefunds.filter((r) => !category || r.categoryName === category);
  const refundAmount = r2(sum(curRefunds, (r) => r.amount));
  const refundCount = curRefunds.length;
  const refundUnits = sum(curRefunds, (r) => r.refundedQty);
  const refundByProduct = group(curRefunds, (r) => r.productName, (r) => r.amount)
    .sort((a, b) => b.value - a.value).slice(0, 5)
    .map((rr) => { const items = curRefunds.filter((r) => r.productName === rr.name);
      return { name: rr.name, amount: rr.value, count: items.length, units: sum(items, (r) => r.refundedQty) }; });
  const refundByReason = group(curRefunds, (r) => r.reason || 'No reason', (r) => r.amount)
    .sort((a, b) => b.value - a.value)
    .map((rr) => ({ name: rr.name, amount: rr.value, count: curRefunds.filter((r) => (r.reason || 'No reason') === rr.name).length }));
  const refundByPayment = group(curRefunds, (r) => r.paymentMethod, (r) => r.amount)
    .sort((a, b) => b.value - a.value)
    .map((rr) => ({ name: rr.name, amount: rr.value, share: refundAmount ? r2((rr.value / refundAmount) * 100) : 0 }));

  const products = await P.findAll({ where: branchId && branchId !== 'all' ? { branchId } : {}, include: [{ model: Cat, required: false }] });
  const stock = products.filter((i) => !category || i.Category?.name === category).map((i) => {
    const a = cur.filter((s) => s.productId === i.id), sold = sum(a, (s) => s.qty), rev = sum(a, (s) => s.total), pr = sum(a, (s) => s.profit);
    const st = sold / (sold + i.qty || 1), vel = sold / days, cover = vel ? i.qty / vel : null;
    const perf = sold === 0 ? 'Dead' : st >= 0.5 ? 'Fast' : st >= 0.25 ? 'Steady' : 'Slow';
    return { id: i.id, name: i.name, category: i.Category?.name || null, qty: i.qty, min: i.minQty, sold, revenue: r2(rev), profit: r2(pr), margin: rev ? r2((pr / rev) * 100) : 0,
      sellThrough: r2(st * 100), daysLeft: cover === null ? null : Math.round(cover), stockValue: r2(i.qty * i.costPrice), perf, restockRisk: sold > 0 && (cover < 14 || i.qty <= i.minQty) };
  });
  const dead = stock.filter((r) => r.perf === 'Dead');
  return {
    range, days, from: new Date(t0).toISOString(), to: new Date(now).toISOString(),
    kpis: { current: c, previous: p, change: { revenue: pct(c.revenue, p.revenue), profit: pct(c.profit, p.profit), orders: pct(c.orders, p.orders), units: pct(c.units, p.units), aov: pct(c.aov, p.aov) } },
    series: series.map((b) => ({ date: b.date, ...metrics(b.cur), previous: metrics(b.prev) })),
    categories: group(curNoCat, (s) => s.categoryName || 'Other', (s) => s.total).sort((a, b) => b.value - a.value).map((r) => ({ name: r.name, revenue: r.value, share: r2((r.value / total) * 100) })),
    topProducts, weekdays,
    staff: group(cur, (s) => s.staffName || 'Unknown', (s) => s.total).sort((a, b) => b.value - a.value).map((r) => { const a = cur.filter((s) => (s.staffName || 'Unknown') === r.name); return { name: r.name, orders: a.length, revenue: r.value, aov: r2(r.value / a.length), units: sum(a, (s) => s.qty) }; }),
    payments: group(cur, (s) => s.paymentMethod, (s) => s.total).sort((a, b) => b.value - a.value).map((r) => ({ name: r.name, revenue: r.value, share: r2((r.value / (c.revenue || 1)) * 100) })),
    stock, stockSummary: { fast: stock.filter((r) => r.perf === 'Fast').length, slow: stock.filter((r) => r.perf === 'Slow').length, dead: dead.length, deadValue: r2(sum(dead, (r) => r.stockValue)), restockRisk: stock.filter((r) => r.restockRisk).length,
      stockValue: r2(sum(stock, (r) => r.stockValue)) },
    refunds: { count: refundCount, amount: refundAmount, units: refundUnits, netRevenue: r2(c.revenue - refundAmount),
      byProduct: refundByProduct, byReason: refundByReason, byPayment: refundByPayment },
  };
}
