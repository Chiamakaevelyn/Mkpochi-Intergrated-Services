import { createRequire } from 'node:module';
import { Op } from 'sequelize';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { getModels } from '../models/index.js';
import { summary } from './analytics.js';
import { timeline } from './transactions.js';
import { branchesSummary } from './branches.js';
import { branchFilter } from '../utils/scope.js';
import { HttpError } from '../utils/http.js';

const require = createRequire(import.meta.url), FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), FONT_B = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const D = 864e5, RANGES = { '7D': 7, '30D': 30, '90D': 90, '6M': 180 };
export const METRICS = { revenue: 'Revenue', profit: 'Gross profit', orders: 'Orders', units: 'Units sold', aov: 'Average order value', refunds: 'Refunds' };
const NGN = '"₦"#,##0', PCT = '0.0"%"', INT = '#,##0', DT = 'yyyy-mm-dd hh:mm';
const r2 = (n) => Math.round(n * 100) / 100, sum = (a, f) => a.reduce((x, s) => x + f(s), 0), money = (n) => '₦' + Math.round(n || 0).toLocaleString('en-US');
const agg = (rows) => { const revenue = sum(rows, (s) => s.total), profit = sum(rows, (s) => s.profit); return { revenue, profit, orders: rows.length, units: sum(rows, (s) => s.qty), aov: rows.length ? r2(revenue / rows.length) : 0 }; };
const groupBy = (rows, key) => { const m = new Map(); rows.forEach((s) => { const k = key(s) || '(none)'; (m.get(k) || m.set(k, []).get(k)).push(s); }); return [...m].map(([name, rs]) => ({ name, ...agg(rs) })); };
const turnover = (sold, qty, days) => { const avg = qty + sold / 2; return avg > 0 ? r2((sold * 365 / days) / avg) : 0; }; // times per year: units sold (yearly pace) / average units on hand
const status = (p) => (p.qty === 0 ? 'Out of stock' : p.qty <= p.minQty ? 'Low stock' : 'In stock');

function sheet(wb, name, cols, rows) {
  let n = name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim(), i = 2; while (wb.getWorksheet(n)) n = `${name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 27)} ${i++}`;
  const ws = wb.addWorksheet(n); ws.columns = cols.map((c) => ({ header: c.h, key: c.k, width: c.w || 16, style: c.fmt ? { numFmt: c.fmt } : {} })); rows.forEach((r) => ws.addRow(r));
  const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC13C73' } }; h.height = 22; ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }; return ws;
}
function summarySheet(wb, title, pairs) { // label / value list at the front of the workbook
  const ws = wb.addWorksheet('Summary'); ws.columns = [{ width: 34 }, { width: 24 }, { width: 24 }, { width: 18 }];
  ws.addRow([title]).font = { bold: true, size: 16, color: { argb: 'FFC13C73' } }; ws.addRow([]);
  for (const [label, value, fmt, ...rest] of pairs) { const r = ws.addRow([label, value, ...rest]); r.getCell(1).font = { bold: true }; if (fmt) { r.getCell(2).numFmt = fmt; rest.forEach((_, i) => { if (i < 2) r.getCell(3 + i).numFmt = fmt; }); } }
  return ws;
}
async function load(req, user, { range = '30D', category, staffId, payment, branchId }) {
  const { Sale: S, Product: P, Category: Cat, Supplier: Sup, Branch: B } = getModels(req);
  const days = RANGES[range]; if (!days) throw new HttpError(422, 'range must be 7D, 30D, 90D or 6M');
  const t0 = new Date(Date.now() - days * D), bw = branchFilter(user, branchId), where = { soldAt: { [Op.gte]: t0 }, ...bw };
  if (staffId) where.staffId = staffId; if (payment) where.paymentMethod = payment;
  let sales = await S.findAll({ where, order: [['soldAt', 'DESC']], include: [{ model: B, attributes: ['name'] }] }); if (category) sales = sales.filter((s) => s.categoryName === category);
  const products = await P.findAll({ where: bw, include: [Cat, { model: Sup, paranoid: false }, { model: B, attributes: ['name'] }], order: [['name', 'ASC']] });
  const branch = bw.branchId ? await B.findByPk(bw.branchId) : null;
  return { days, t0, sales, products, bw, branchName: branch?.name || 'All branches' };
}
const saleCols = (withBranch) => [{ h: 'Date', k: 'date', w: 18, fmt: DT }, { h: 'Receipt', k: 'receipt', w: 16 }, ...(withBranch ? [{ h: 'Branch', k: 'branch', w: 18 }] : []), { h: 'Customer', k: 'customer', w: 20 }, { h: 'Product', k: 'product', w: 34 }, { h: 'Category', k: 'category', w: 14 },
  { h: 'Qty', k: 'qty', w: 7, fmt: INT }, { h: 'Unit price', k: 'price', w: 13, fmt: NGN }, { h: 'Unit cost', k: 'cost', w: 13, fmt: NGN }, { h: 'Total', k: 'total', w: 14, fmt: NGN }, { h: 'Profit', k: 'profit', w: 14, fmt: NGN }, { h: 'Margin %', k: 'margin', w: 10, fmt: PCT }, { h: 'Payment', k: 'payment', w: 12 }, { h: 'Staff', k: 'staff', w: 14 }];
const saleRow = (s) => ({ date: s.soldAt, receipt: s.receiptNo, branch: s.Branch?.name, customer: s.customerName, product: s.productName, category: s.categoryName, qty: s.qty, price: s.unitPrice, cost: s.unitCost, total: s.total, profit: s.profit, margin: s.total ? r2((s.profit / s.total) * 100) : 0, payment: s.paymentMethod, staff: s.staffName });
const invCols = (withBranch) => [{ h: 'Product', k: 'name', w: 36 }, { h: 'Category', k: 'category', w: 14 }, ...(withBranch ? [{ h: 'Branch', k: 'branch', w: 18 }] : []), { h: 'Supplier', k: 'supplier', w: 20 }, { h: 'In stock', k: 'qty', w: 9, fmt: INT }, { h: 'Alert at', k: 'min', w: 9, fmt: INT }, { h: 'Cost price', k: 'cost', w: 13, fmt: NGN }, { h: 'Selling price', k: 'price', w: 13, fmt: NGN },
  { h: 'Profit per unit', k: 'ppu', w: 14, fmt: NGN }, { h: 'Margin %', k: 'margin', w: 10, fmt: PCT }, { h: 'Stock value (cost)', k: 'stockValue', w: 16, fmt: NGN }, { h: 'Stock value (retail)', k: 'retailValue', w: 17, fmt: NGN }, { h: 'Status', k: 'status', w: 13 }, { h: 'Sold in period', k: 'sold', w: 13, fmt: INT }, { h: 'Turnover / year', k: 'turnover', w: 14, fmt: '0.0' }];
const invRow = (p, soldBy, days) => { const sold = soldBy[p.id] || 0; return { name: p.name, category: p.Category?.name, branch: p.Branch?.name, supplier: p.Supplier?.name, qty: p.qty, min: p.minQty, cost: p.costPrice, price: p.sellingPrice, ppu: p.sellingPrice - p.costPrice,
  margin: p.sellingPrice ? r2(((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100) : 0, stockValue: p.qty * p.costPrice, retailValue: p.qty * p.sellingPrice, status: status(p), sold, turnover: turnover(sold, p.qty, days) }; };
const soldMap = (sales) => sales.reduce((m, s) => { m[s.productId] = (m[s.productId] || 0) + s.qty; return m; }, {});

// ---------- Low-stock restocking report: is it worth restocking? ----------
const verdict = ({ sold, marginPct, turnover: t }) => !sold ? { code: 'no', text: 'Do not restock: no sales in this period' } : marginPct < 15 ? { code: 'margin', text: 'Low margin: restock only if you can raise the price' }
  : t >= 6 ? { code: 'yes', text: 'Worth restocking: sells fast and earns well' } : t >= 3 ? { code: 'small', text: 'Restock a small amount' } : { code: 'slow', text: 'Slow seller: think twice before restocking' };
const ORDER = { yes: 0, small: 1, margin: 2, slow: 3, no: 4 };
export async function lowStockData(req, user, { range = '90D', branchId, targetDays = 30 } = {}) {
  const { days, sales, products, branchName } = await load(req, user, { range, branchId }), by = {};
  sales.forEach((s) => { const x = (by[s.productId] ||= { units: 0, revenue: 0, profit: 0 }); x.units += s.qty; x.revenue += s.total; x.profit += s.profit; });
  const all = agg(sales), stockValue = sum(products, (p) => p.qty * p.costPrice), cogs = all.revenue - all.profit, avgInv = stockValue + cogs / 2;
  const items = products.filter((p) => p.qty <= p.minQty).map((p) => {
    const x = by[p.id] || { units: 0, revenue: 0, profit: 0 }, ppu = p.sellingPrice - p.costPrice, marginPct = p.sellingPrice ? r2((ppu / p.sellingPrice) * 100) : 0, vel = x.units / days, t = turnover(x.units, p.qty, days);
    const suggestedQty = vel > 0 ? Math.max(0, Math.ceil(vel * targetDays) - p.qty) : 0, restockCost = suggestedQty * p.costPrice, expectedProfit = suggestedQty * ppu;
    return { id: p.id, name: p.name, category: p.Category?.name || null, branch: p.Branch?.name || null, supplier: p.Supplier?.name || null, qty: p.qty, min: p.minQty, cost: p.costPrice, price: p.sellingPrice, profitPerUnit: ppu, marginPct,
      sold: x.units, revenue: x.revenue, profit: x.profit, perDay: r2(vel), daysLeft: vel > 0 ? Math.round(p.qty / vel) : null, turnover: t, suggestedQty, restockCost, expectedProfit, roiPct: restockCost ? r2((expectedProfit / restockCost) * 100) : 0, verdict: verdict({ sold: x.units, marginPct, turnover: t }) };
  }).sort((a, b) => ORDER[a.verdict.code] - ORDER[b.verdict.code] || b.expectedProfit - a.expectedProfit);
  const rec = items.filter((i) => ['yes', 'small'].includes(i.verdict.code));
  return { meta: { range, days, branch: branchName, targetDays, generatedAt: new Date().toISOString() }, business: { revenue: all.revenue, profit: all.profit, marginPct: all.revenue ? r2((all.profit / all.revenue) * 100) : 0, orders: all.orders, turnover: avgInv > 0 ? r2((cogs * 365 / days) / avgInv) : 0, stockValue },
    items, totals: { count: items.length, recommended: rec.length, restockCost: sum(rec, (i) => i.restockCost), expectedProfit: sum(rec, (i) => i.expectedProfit) } };
}
export async function lowStockPdf(data) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, info: { Title: 'Low-stock restocking report', Author: 'BeautyOs' } }), chunks = [];
  doc.on('data', (c) => chunks.push(c)); const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.registerFont('R', FONT); doc.registerFont('B', FONT_B);
  const { meta, business: b, items, totals } = data, W = 770, L = 36, withBranch = meta.branch === 'All branches' && new Set(items.map((i) => i.branch)).size > 1;
  const COLOR = { yes: '#1e7a4f', small: '#2f7d5b', margin: '#b36a00', slow: '#b36a00', no: '#b8324f' };
  doc.font('B').fontSize(20).fillColor('#C13C73').text('Low-stock restocking report', L, 36); doc.font('R').fontSize(9).fillColor('#555').text(`${meta.branch}  ·  based on the last ${meta.days} days of sales  ·  made ${new Date(meta.generatedAt).toLocaleString('en-GB')}`, L, 62);
  const box = (i, label, value) => { const x = L + i * 194; doc.roundedRect(x, 84, 182, 46, 8).fill('#F0ECE4'); doc.fillColor('#777').font('R').fontSize(8).text(label, x + 10, 91); doc.fillColor('#1c1a17').font('B').fontSize(14).text(value, x + 10, 104); };
  box(0, 'Business revenue', money(b.revenue)); box(1, 'Gross profit', money(b.profit)); box(2, 'Business margin', `${b.marginPct}%`); box(3, 'Stock turnover per year', `${b.turnover}x`);
  doc.fillColor('#333').font('R').fontSize(8.5).text(`Items needing attention: ${totals.count}. Worth restocking: ${totals.recommended}. Buying the suggested amounts costs ${money(totals.restockCost)} and could earn about ${money(totals.expectedProfit)} profit if it sells at the recent pace (enough stock for ${meta.targetDays} days).`, L, 142, { width: W });
  const cols = [['Product', withBranch ? 112 : 150, 'left'], ...(withBranch ? [['Branch', 38, 'left']] : []), ['Stock', 34, 'right'], ['Sold', 34, 'right'], ['Cost', 52, 'right'], ['Price', 52, 'right'], ['Profit / unit', 52, 'right'], ['Margin', 40, 'right'], ['Turnover / yr', 46, 'right'], ['Days left', 38, 'right'], ['Buy qty', 38, 'right'], ['Buy cost', 58, 'right'], ['Could earn', 58, 'right'], ['Verdict', 108, 'left']];
  const header = (y) => { doc.rect(L, y, W, 30).fill('#C13C73'); let x = L; doc.fillColor('#fff').font('B').fontSize(7.5); cols.forEach(([h, w, a]) => { doc.text(h, x + 3, y + 6, { width: w - 6, align: a }); x += w; }); return y + 30; };
  let y = header(172);
  for (const it of items) {
    const cells = [it.name, ...(withBranch ? [it.branch || ''] : []), it.qty, it.sold, money(it.cost), money(it.price), money(it.profitPerUnit), `${it.marginPct}%`, `${it.turnover}x`, it.daysLeft === 0 ? '<1' : it.daysLeft ?? '-', it.suggestedQty || '-', it.suggestedQty ? money(it.restockCost) : '-', it.suggestedQty ? money(it.expectedProfit) : '-', it.verdict.text];
    doc.font('R').fontSize(7.5); const h = Math.max(...cells.map((c, i) => doc.heightOfString(String(c), { width: cols[i][1] - 6 }))) + 10;
    if (y + h > 540) { doc.addPage(); y = header(36); }
    let x = L; cells.forEach((c, i) => { doc.fillColor(i === cells.length - 1 ? COLOR[it.verdict.code] : '#1c1a17').font(i === cells.length - 1 ? 'B' : 'R').text(String(c), x + 3, y + 5, { width: cols[i][1] - 6, align: cols[i][2] }); x += cols[i][1]; });
    doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.4).strokeColor('#ddd').stroke(); y += h;
  }
  if (!items.length) doc.fillColor('#2f7d5b').font('B').fontSize(11).text('Nothing is low on stock right now.', L, y + 14);
  if (y > 470) { doc.addPage(); y = 36; } else y += 18;
  doc.fillColor('#555').font('B').fontSize(8).text('How to read this', L, y); doc.font('R').fontSize(7.5).text('Profit / unit = price minus cost. Margin = profit / unit divided by price. Turnover = how many times your average stock would sell through in a year at the recent pace (higher is better; a figure under 3 means money sits on the shelf). Days left = stock divided by units sold per day. Buy qty = enough to cover the next ' + meta.targetDays + ' days. Verdict: no sales = do not restock; margin under 15% = only if you can raise the price; turnover 6 or more = worth restocking; 3 to 6 = restock a small amount; under 3 = slow seller. This is a guide based on past sales, not a guarantee.', L, y + 12, { width: W });
  doc.end(); return done;
}

// ---------- Sales workbook: one per metric ----------
export async function salesWorkbook(req, user, opts) {
  const metric = METRICS[opts.metric] ? opts.metric : 'revenue', ML = METRICS[metric], { days, t0, sales, products, bw, branchName } = await load(req, user, opts), sold = soldMap(sales);
  const data = await summary(req, { range: opts.range || '30D', category: opts.category, staffId: opts.staffId, payment: opts.payment, branchId: bw.branchId }), cur = data.kpis.current, prev = data.kpis.previous, ch = data.kpis.change;
  const stockValue = sum(products, (p) => p.qty * p.costPrice), cogs = cur.revenue - cur.profit, bizTurn = (stockValue + cogs / 2) > 0 ? r2((cogs * 365 / days) / (stockValue + cogs / 2)) : 0, withBranch = !bw.branchId;
  
  // Load refunds when metric is 'refunds'
  let refunds = [];
  if (metric === 'refunds') {
    const { Refund: R, Branch: B } = getModels(req);
    const rWhere = { refundedAt: { [Op.gte]: t0 }, ...bw };
    if (opts.payment) rWhere.paymentMethod = opts.payment;
    if (opts.staffId) rWhere.staffId = opts.staffId;
    refunds = await R.findAll({ where: rWhere, order: [['refundedAt', 'DESC']], include: [{ model: B, attributes: ['name'] }] });
  }
  
  const wb = new ExcelJS.Workbook(); wb.creator = 'BeautyOs'; wb.created = new Date();
  const ws = summarySheet(wb, `${ML} report`, [['Period', `${t0.toISOString().slice(0, 10)} to ${new Date().toISOString().slice(0, 10)} (last ${days} days)`], ['Branch', branchName], ['Filters', [opts.category, opts.payment && `${opts.payment} payments`, opts.staffId && 'one staff member'].filter(Boolean).join(', ') || 'None'], ['Report focus', ML], ['Made', new Date().toLocaleString('en-GB')], [],
    ['Measure', 'This period', 'Previous period', 'Change %'],
    ['Revenue', cur.revenue, NGN, prev.revenue, ch.revenue], ['Gross profit', cur.profit, NGN, prev.profit, ch.profit], ['Profit margin', cur.margin, PCT, prev.margin], ['Orders', cur.orders, INT, prev.orders, ch.orders], ['Units sold', cur.units, INT, prev.units, ch.units], ['Average order value', cur.aov, NGN, prev.aov, ch.aov], [],
    ...(metric === 'refunds' ? [['Refunds', sum(refunds, (r) => r.amount), NGN], ['Refund count', refunds.length, INT], ['Refunded units', sum(refunds, (r) => r.refundedQty), INT]] : []),
    ['Stock value at cost', stockValue, NGN], ['Stock value at retail', sum(products, (p) => p.qty * p.sellingPrice), NGN], ['Products', products.length, INT], ['Low stock items', products.filter((p) => p.qty > 0 && p.qty <= p.minQty).length, INT], ['Out of stock items', products.filter((p) => p.qty === 0).length, INT], ['Business stock turnover (times per year)', bizTurn, '0.0']]);
  ws.getRow(9).font = { bold: true }; const focus = { revenue: 10, profit: 11, orders: 13, units: 14, aov: 15, refunds: 10 }[metric]; ws.getRow(focus).eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F26B' } }; });
  ws.getRow(9).eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC13C73' } }; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });
  sheet(wb, `${ML} by day`, [{ h: 'Date', k: 'd', w: 14 }, { h: 'Revenue', k: 'revenue', fmt: NGN }, { h: 'Gross profit', k: 'profit', fmt: NGN }, { h: 'Orders', k: 'orders', fmt: INT }, { h: 'Units', k: 'units', fmt: INT }, { h: `Previous period ${ML.toLowerCase()}`, k: 'prev', w: 22, fmt: metric === 'revenue' || metric === 'profit' ? NGN : INT }],
    data.series.map((s) => ({ d: s.date, revenue: s.revenue, profit: s.profit, orders: s.orders, units: s.units, prev: s.previous[metric === 'aov' ? 'revenue' : metric] })));
  const brk = (rows) => { const key = metric, total = sum(rows, (r) => r[key]) || 1; return rows.sort((a, b) => b[key] - a[key]).map((r) => ({ ...r, share: r2((r[key] / total) * 100) })); };
  const bcols = [{ h: 'Name', k: 'name', w: 32 }, { h: 'Revenue', k: 'revenue', fmt: NGN }, { h: 'Gross profit', k: 'profit', fmt: NGN }, { h: 'Orders', k: 'orders', fmt: INT }, { h: 'Units', k: 'units', fmt: INT }, { h: 'Avg order', k: 'aov', fmt: NGN }, { h: `Share of ${ML.toLowerCase()} %`, k: 'share', w: 22, fmt: PCT }];
  sheet(wb, 'By product', bcols, brk(groupBy(sales, (s) => s.productName))); sheet(wb, 'By category', bcols, brk(groupBy(sales, (s) => s.categoryName))); sheet(wb, 'By staff', bcols, brk(groupBy(sales, (s) => s.staffName)));
  sheet(wb, 'By payment method', bcols, brk(groupBy(sales, (s) => s.paymentMethod))); if (withBranch) sheet(wb, 'By branch', bcols, brk(groupBy(sales, (s) => s.Branch?.name)));
  sheet(wb, 'Sales detail', saleCols(withBranch), sales.map(saleRow)); sheet(wb, 'Inventory', invCols(withBranch), products.map((p) => invRow(p, sold, days)));
  const { Supplier: Sup, Purchase: Pur, SupplierPayment: SP } = getModels(req);
  const [sups, purchases, pays] = await Promise.all([Sup.findAll({ order: [['name', 'ASC']] }), Pur.findAll({ where: { receivedAt: { [Op.gte]: t0 }, ...bw } }), SP.findAll({ where: { createdAt: { [Op.gte]: t0 } } })]);
  sheet(wb, 'Suppliers', [{ h: 'Supplier', k: 'name', w: 28 }, { h: 'Phone', k: 'phone' }, { h: 'City', k: 'city' }, { h: 'Products supplied', k: 'n', w: 16, fmt: INT }, { h: 'Bought in period', k: 'bought', w: 16, fmt: NGN }, { h: 'Paid in period', k: 'paid', w: 16, fmt: NGN }, { h: 'Still owed', k: 'owing', fmt: NGN }],
    sups.map((s) => ({ name: s.name, phone: s.phone, city: s.city, n: products.filter((p) => p.supplierId === s.id).length, bought: sum(purchases.filter((p) => p.supplierId === s.id), (p) => p.total), paid: sum(purchases.filter((p) => p.supplierId === s.id), (p) => p.amountPaid) + sum(pays.filter((p) => p.supplierId === s.id), (p) => p.amount), owing: s.owing })));
  const low = await lowStockData(req, user, { range: opts.range === '7D' ? '30D' : opts.range || '30D', branchId: opts.branchId });
  sheet(wb, 'Low stock', [{ h: 'Product', k: 'name', w: 34 }, { h: 'Branch', k: 'branch' }, { h: 'In stock', k: 'qty', fmt: INT }, { h: 'Sold', k: 'sold', fmt: INT }, { h: 'Cost', k: 'cost', fmt: NGN }, { h: 'Price', k: 'price', fmt: NGN }, { h: 'Profit per unit', k: 'profitPerUnit', fmt: NGN }, { h: 'Margin %', k: 'marginPct', fmt: PCT }, { h: 'Turnover / year', k: 'turnover', fmt: '0.0' }, { h: 'Days left', k: 'daysLeft', fmt: INT }, { h: 'Suggested buy qty', k: 'suggestedQty', w: 18, fmt: INT }, { h: 'Buy cost', k: 'restockCost', fmt: NGN }, { h: 'Could earn', k: 'expectedProfit', fmt: NGN }, { h: 'Verdict', k: 'verdict', w: 46 }],
    low.items.map((i) => ({ ...i, verdict: i.verdict.text })));
  // Add refunds detail sheet when metric is 'refunds'
  if (metric === 'refunds') {
    const refundCols = [{ h: 'Date', k: 'date', w: 18, fmt: DT }, { h: 'Receipt', k: 'receipt', w: 16 }, { h: 'Product', k: 'product', w: 34 }, { h: 'Category', k: 'category', w: 14 }, { h: 'Refunded qty', k: 'qty', w: 12, fmt: INT }, { h: 'Original qty', k: 'originalQty', w: 12, fmt: INT }, { h: 'Unit price', k: 'price', w: 13, fmt: NGN }, { h: 'Amount', k: 'amount', w: 14, fmt: NGN }, { h: 'Payment', k: 'payment', w: 12 }, { h: 'Reason', k: 'reason', w: 24 }, { h: 'Staff', k: 'staff', w: 14 }, { h: 'Customer', k: 'customer', w: 20 }];
    sheet(wb, 'Refunds detail', refundCols, refunds.map((r) => ({ date: r.refundedAt, receipt: r.receiptNo, product: r.productName, category: r.categoryName, qty: r.refundedQty, originalQty: r.originalQty, price: r.unitPrice, amount: r.amount, payment: r.paymentMethod, reason: r.reason || '—', staff: r.staffName, customer: r.customerName || 'Walk-in' })));
    // Group refunds by reason
    const byReason = {}; refunds.forEach((r) => { const key = r.reason || 'No reason'; (byReason[key] ||= { count: 0, amount: 0 }).count++; byReason[key].amount += r.amount; });
    sheet(wb, 'Refunds by reason', [{ h: 'Reason', k: 'name', w: 30 }, { h: 'Count', k: 'count', fmt: INT }, { h: 'Amount', k: 'amount', fmt: NGN }],
      Object.entries(byReason).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount));
    // Group refunds by product
    const byProduct = {}; refunds.forEach((r) => { (byProduct[r.productName] ||= { count: 0, amount: 0, units: 0 }).count++; byProduct[r.productName].amount += r.amount; byProduct[r.productName].units += r.refundedQty; });
    sheet(wb, 'Refunds by product', [{ h: 'Product', k: 'name', w: 34 }, { h: 'Count', k: 'count', fmt: INT }, { h: 'Units', k: 'units', fmt: INT }, { h: 'Amount', k: 'amount', fmt: NGN }],
      Object.entries(byProduct).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount));
  }
  return wb.xlsx.writeBuffer();
}

// ---------- Customers + money timeline workbook ----------
const KIND = { sale: 'Sale', refund: 'Refund', purchase: 'Stock purchase', supplier_payment: 'Supplier payment', declined: 'Payment refused', adjustment: 'Sale adjustment' };
export async function transactionsWorkbook(req, user, f) {
  const t = await timeline(req, user, { ...f, limit: 100000, page: 1 }), wb = new ExcelJS.Workbook(); wb.creator = 'BeautyOs';
  summarySheet(wb, 'Money timeline', [['Period', `${t.from.toISOString().slice(0, 10)} to ${t.to.toISOString().slice(0, 10)}`], ['Events', t.total, INT], [], ['Money in', t.totals.moneyIn, NGN], ['Money out', t.totals.moneyOut, NGN], ['Net', t.totals.net, NGN], ['Refunds paid back', t.totals.refunds, NGN], ['Refused payments', t.totals.declinedCount, INT], ['Amount refused', t.totals.declinedAmount, NGN], [],
    ['By payment method', 'Money in', 'Money out', 'Events'], ...Object.entries(t.totals.byMethod).map(([m, v]) => [m, v.in, NGN, v.out, v.count])]);
  const cols = [{ h: 'Date', k: 'at', w: 18, fmt: DT }, { h: 'Type', k: 'kind', w: 18 }, { h: 'Branch', k: 'branch', w: 16 }, { h: 'Customer', k: 'customer', w: 20 }, { h: 'Payment method', k: 'method', w: 15 }, { h: 'Status', k: 'status', w: 12 }, { h: 'Money in', k: 'in', w: 14, fmt: NGN }, { h: 'Money out', k: 'outAmt', w: 14, fmt: NGN }, { h: 'Refused amount', k: 'attempted', w: 15, fmt: NGN }, { h: 'What happened', k: 'title', w: 34 }, { h: 'Details', k: 'detail', w: 40 }, { h: 'By', k: 'by', w: 16 }];
  const row = (e) => ({ ...e, kind: KIND[e.kind] || e.kind, in: e.amount > 0 ? e.amount : null, outAmt: e.amount < 0 ? -e.amount : null });
  sheet(wb, 'Timeline', cols, t.data.map(row)); sheet(wb, 'Refused payments', cols, t.data.filter((e) => e.kind === 'declined').map(row)); sheet(wb, 'Refunds', cols, t.data.filter((e) => e.kind === 'refund').map(row));
  return wb.xlsx.writeBuffer();
}

// ---------- Final spreadsheet for every branch ----------
export async function branchesWorkbook(req, user, { range = '30D', branchId } = {}) {
  const { Sale: S, Product: P, Category: Cat, Supplier: Sup, Branch: B, Customer: C } = getModels(req);
  const bs = await branchesSummary(req, { range }), list = bs.branches.filter((b) => !branchId || b.id === branchId); if (!list.length) throw new HttpError(404, 'Branch not found');
  const ids = list.map((b) => b.id), t0 = new Date(Date.now() - bs.days * D), wb = new ExcelJS.Workbook(); wb.creator = 'BeautyOs';
  const [sales, products, customers] = await Promise.all([S.findAll({ where: { branchId: ids, soldAt: { [Op.gte]: t0 } }, order: [['soldAt', 'DESC']], include: [{ model: B, attributes: ['name'] }] }),
    P.findAll({ where: { branchId: ids }, include: [Cat, { model: Sup, paranoid: false }, { model: B, attributes: ['name'] }], order: [['name', 'ASC']] }), C.findAll({ where: { branchId: ids }, include: [{ model: B, attributes: ['name'] }], order: [['name', 'ASC']] })]);
  const tot = (k) => sum(list, (b) => b[k]), rows = list.map((b) => ({ name: b.name, region: b.region, revenue: b.revenue, profit: b.profit, margin: b.marginPct, orders: b.orders, units: b.units, aov: b.aov, change: b.revenueChangePct, products: b.products, stockValue: b.stockValue, retail: b.retailValue, low: b.lowStock, out: b.outOfStock, customers: b.customers, staff: b.staff, top: b.topProducts[0]?.name || '' }));
  rows.push({ name: 'ALL BRANCHES', revenue: tot('revenue'), profit: tot('profit'), margin: tot('revenue') ? r2((tot('profit') / tot('revenue')) * 100) : 0, orders: tot('orders'), units: tot('units'), aov: tot('orders') ? r2(tot('revenue') / tot('orders')) : 0, products: tot('products'), stockValue: tot('stockValue'), retail: tot('retailValue'), low: tot('lowStock'), out: tot('outOfStock'), customers: tot('customers'), staff: tot('staff') });
  const ws = sheet(wb, 'All branches', [{ h: 'Branch', k: 'name', w: 24 }, { h: 'Region', k: 'region', w: 16 }, { h: 'Revenue', k: 'revenue', fmt: NGN }, { h: 'Gross profit', k: 'profit', fmt: NGN }, { h: 'Margin %', k: 'margin', fmt: PCT }, { h: 'Orders', k: 'orders', fmt: INT }, { h: 'Units sold', k: 'units', fmt: INT }, { h: 'Avg order', k: 'aov', fmt: NGN }, { h: 'Revenue vs previous %', k: 'change', w: 20, fmt: PCT },
    { h: 'Products', k: 'products', fmt: INT }, { h: 'Stock value (cost)', k: 'stockValue', w: 17, fmt: NGN }, { h: 'Stock value (retail)', k: 'retail', w: 18, fmt: NGN }, { h: 'Low stock', k: 'low', fmt: INT }, { h: 'Out of stock', k: 'out', fmt: INT }, { h: 'Customers', k: 'customers', fmt: INT }, { h: 'Staff', k: 'staff', fmt: INT }, { h: 'Top product', k: 'top', w: 30 }], rows);
  ws.getRow(rows.length + 1).font = { bold: true };
  sheet(wb, 'All sales', saleCols(true), sales.map(saleRow));
  if (list.length > 1) for (const b of list) sheet(wb, `Sales - ${b.name}`, saleCols(false), sales.filter((s) => s.branchId === b.id).map(saleRow));
  sheet(wb, 'Inventory (all)', invCols(true), products.map((p) => invRow(p, soldMap(sales), bs.days)));
  const st = await Sale.findAll({ attributes: ['customerId', 'total', 'soldAt'], where: { customerId: customers.map((c) => c.id) }, raw: true }), cs = {};
  st.forEach((s) => { const x = (cs[s.customerId] ||= { n: 0, spent: 0, last: null }); x.n++; x.spent += Number(s.total); if (!x.last || s.soldAt > x.last) x.last = s.soldAt; });
  sheet(wb, 'Customers (all)', [{ h: 'Branch', k: 'branch', w: 18 }, { h: 'Customer', k: 'name', w: 26 }, { h: 'Phone', k: 'phone' }, { h: 'Email', k: 'email', w: 26 }, { h: 'Orders', k: 'n', fmt: INT }, { h: 'Total spent', k: 'spent', fmt: NGN }, { h: 'Last purchase', k: 'last', w: 18, fmt: DT }],
    customers.map((c) => ({ branch: c.Branch?.name, name: c.name, phone: c.phone, email: c.email, n: cs[c.id]?.n || 0, spent: cs[c.id]?.spent || 0, last: cs[c.id]?.last ? new Date(cs[c.id].last) : null })));
  return wb.xlsx.writeBuffer();
}
