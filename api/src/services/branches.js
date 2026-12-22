import { Op } from 'sequelize';
import { getModels } from '../models/index.js';

const D = 864e5, RANGES = { '7D': 7, '30D': 30, '90D': 90, '6M': 180 }, r2 = (n) => Math.round(n * 100) / 100, sum = (a, f) => a.reduce((x, s) => x + f(s), 0);
export async function branchesSummary(req, { range = '30D' } = {}) {
  const { Branch: B, Sale: S, Product: P, Customer: C, User: U } = getModels(req);
  const days = RANGES[range] || 30, t0 = Date.now() - days * D;
  const [branches, sales, products, customers, staff] = await Promise.all([
    B.findAll({ order: [['isMain', 'DESC'], ['name', 'ASC']] }), S.findAll({ where: { soldAt: { [Op.gte]: new Date(t0 - days * D) } } }),
    P.findAll(), C.findAll(), U.findAll({ where: { isActive: true, role: 'staff' } }),
  ]);
  return { range, days, branches: branches.map((b) => {
    const mine = sales.filter((s) => s.branchId === b.id), cur = mine.filter((s) => +new Date(s.soldAt) >= t0), prev = mine.filter((s) => +new Date(s.soldAt) < t0);
    const revenue = sum(cur, (s) => s.total), profit = sum(cur, (s) => s.profit), pRev = sum(prev, (s) => s.total), ps = products.filter((p) => p.branchId === b.id);
    const top = {}; cur.forEach((s) => { top[s.productName] = (top[s.productName] || 0) + s.total; });
    return { id: b.id, name: b.name, region: b.region, address: b.address, phone: b.phone, isMain: b.isMain, isActive: b.isActive,
      revenue, profit, marginPct: revenue ? r2((profit / revenue) * 100) : 0, orders: cur.length, units: sum(cur, (s) => s.qty), aov: cur.length ? r2(revenue / cur.length) : 0, revenueChangePct: pRev ? r2(((revenue - pRev) / pRev) * 100) : null,
      products: ps.length, stockValue: r2(sum(ps, (p) => p.qty * p.costPrice)), retailValue: r2(sum(ps, (p) => p.qty * p.sellingPrice)), lowStock: ps.filter((p) => p.qty > 0 && p.qty <= p.minQty).length, outOfStock: ps.filter((p) => p.qty === 0).length,
      customers: customers.filter((c) => c.branchId === b.id).length, staff: staff.filter((u) => u.branchId === b.id).length,
      topProducts: Object.entries(top).sort((a, c) => c[1] - a[1]).slice(0, 3).map(([name, value]) => ({ name, revenue: value })), lastSaleAt: mine[0] ? mine.reduce((m, s) => (s.soldAt > m ? s.soldAt : m), mine[0].soldAt) : null };
  }) };
}
