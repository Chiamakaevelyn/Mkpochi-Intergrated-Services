import { Router } from 'express';
import Joi from 'joi';
import { Op, where as sqlWhere, fn, col } from 'sequelize';
import { getModels, PAYMENTS } from '../models/index.js';
import { branchFilter, assertBranch } from '../utils/scope.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../middleware/auth.js';
import { hasPermission } from '../utils/permissions.js';
import { moveStock } from '../services/stock.js';
import { notifySale, notifyStock } from '../services/notifications.js';
import { HttpError, atLeast } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
export const out = (s, user) => ({ id: s.id, branchId: s.branchId, customerId: s.customerId, customer: s.customerName, receiptNo: s.receiptNo, productId: s.productId, name: s.productName, category: s.categoryName, qty: s.qty, unitPrice: s.unitPrice, total: s.total,
  ...(hasPermission(user, 'costs.view') && { profit: s.profit }), payment: s.paymentMethod, staffId: s.staffId, staff: s.staffName, at: s.soldAt });

/**
 * @swagger
 * tags:
 *   name: Sales
 *   description: Point of sale transactions
 */
/**
 * @swagger
 * /sales:
 *   get:
 *     summary: List sales with filtering and pagination
 *     tags: [Sales]
 *     parameters:
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: payment
 *         schema: { type: string, enum: [Transfer, Cash, Card] }
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Search by product name
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 200 }
 *     responses:
 *       200:
 *         description: Paginated list of sales
 */
r.get('/', validate(Joi.object({ from: Joi.date(), to: Joi.date(), payment: Joi.string().valid(...PAYMENTS), staffId: Joi.string().uuid(), branchId: Joi.string().uuid(), customerId: Joi.string().uuid(), productId: Joi.string().uuid(), q: Joi.string().allow(''), limit: Joi.number().integer().min(1).max(500).default(200), page: Joi.number().integer().min(1).default(1) }), 'query'), async (req, res) => {
  const { Sale: S } = getModels(req);
  const { from, to, payment, staffId, q, limit, page, branchId, customerId, productId } = req.valid.query, where = {};
  if (customerId) where.customerId = customerId;
  if (productId) where.productId = productId;
  Object.assign(where, branchFilter(req.user, branchId));
  if (from || to) where.soldAt = { ...(from && { [Op.gte]: from }), ...(to && { [Op.lte]: to }) };
  if (payment) where.paymentMethod = payment;
  const conds = q ? [sqlWhere(fn('lower', col('product_name')), { [Op.like]: `%${q.toLowerCase()}%` })] : [];
  if (!hasPermission(req.user, 'sales.viewAll')) where.staffId = req.user.id;
  else if (staffId) where.staffId = staffId;
  const { rows, count } = await S.findAndCountAll({ where: { [Op.and]: [where, ...conds] }, order: [['soldAt', 'DESC']], limit, offset: (page - 1) * limit });
  res.json({ data: rows.map((s) => out(s, req.user)), total: count, page, limit, totals: { revenue: rows.reduce((a, s) => a + s.total, 0) } });
});

r.post('/', validate(Joi.object({ id: Joi.string().uuid(), customerId: Joi.string().uuid().allow(null), productId: Joi.string().uuid().required(), qty: Joi.number().integer().min(1).required(), payment: Joi.string().valid(...PAYMENTS).required(), staffId: Joi.string().uuid() })), async (req, res) => {
  const { Sale: Sale, Product: Product, Category: Category, Customer: Customer, User: User, sequelize: seq } = getModels(req);
  const { id, productId, qty, payment, staffId, customerId } = req.valid.body;
  if (id) { const ex = await Sale.findByPk(id, { paranoid: false }); if (ex) { if (ex.staffId !== req.user.id && !hasPermission(req.user, 'sales.viewAll')) throw new HttpError(409, 'That id is already used'); return res.status(200).json({ sale: out(ex, req.user), duplicate: true }); } }
  let seller = req.user;
  if (staffId && staffId !== req.user.id) {
    if (!atLeast(req.user, 'admin')) throw new HttpError(403, 'You can only record your own sales');
    seller = await User.findOne({ where: { id: staffId, isActive: true } }); if (!seller) throw new HttpError(422, 'Unknown staff member');
  }
  const { saleId, product } = await seq.transaction(async (t) => {
    const p = await Product.findByPk(productId, { include: [Category], transaction: t });
    if (!p) throw new HttpError(404, 'Product not found'); assertBranch(req.user, p.branchId); if (!p.isForSale) throw new HttpError(409, 'This item is not for sale');
    let customer = null; if (customerId) { customer = await Customer.findByPk(customerId, { transaction: t }); if (!customer) throw new HttpError(422, 'Unknown customer'); assertBranch(req.user, customer.branchId); }
    const sale = await Sale.create({ ...(id && { id }), branchId: p.branchId, customerId: customer?.id || null, customerName: customer?.name, productId, productName: p.name, categoryName: p.Category?.name, qty, unitPrice: p.sellingPrice, unitCost: p.costPrice, total: p.sellingPrice * qty, profit: (p.sellingPrice - p.costPrice) * qty, paymentMethod: payment, staffId: seller.id, staffName: seller.name }, { transaction: t });
    const updated = await moveStock(req, { productId, type: 'SALE', quantity: -qty, reason: sale.receiptNo, userId: req.user.id, saleId: sale.id }, t);
    return { saleId: sale.id, product: updated };
  });
  const sale = await Sale.findByPk(saleId); await logActivity(req, 'SALE_CREATE', 'sale', saleId, { receiptNo: sale.receiptNo, product: sale.productName, qty: sale.qty, total: sale.total, payment: sale.paymentMethod, staff: sale.staffName });
  notifySale(sale); notifyStock(product);
  res.status(201).json({ sale: out(sale, req.user) });
});

r.get('/:id', async (req, res) => {
  const { Sale: S } = getModels(req);
  const s = await S.findByPk(req.params.id); if (s) assertBranch(req.user, s.branchId); if (!s || (!hasPermission(req.user, 'sales.viewAll') && s.staffId !== req.user.id)) throw new HttpError(404, 'Sale not found');
  res.json({ sale: out(s, req.user) });
});

r.patch('/:id', requirePermission('sales.edit'), validate(Joi.object({ qty: Joi.number().integer().min(1), payment: Joi.string().valid(...PAYMENTS) }).min(1)), async (req, res) => {
  const { Sale: S, Product: P, sequelize: seq } = getModels(req);
  const { qty, payment } = req.valid.body, sale = await S.findByPk(req.params.id); if (!sale) throw new HttpError(404, 'Sale not found'); assertBranch(req.user, sale.branchId);
  const before = { qty: sale.qty, payment: sale.paymentMethod }, beforeTotal = sale.total;
  await seq.transaction(async (t) => {
    if (qty !== undefined && qty !== sale.qty) {
      if (!(await P.findByPk(sale.productId, { transaction: t }))) throw new HttpError(409, 'This product no longer exists, so the quantity cannot be changed');
      const delta = qty - sale.qty;
      await moveStock(req, { productId: sale.productId, type: delta > 0 ? 'SALE' : 'RETURN', quantity: -delta, reason: `Sale ${sale.receiptNo} edited`, userId: req.user.id, saleId: sale.id }, t);
      Object.assign(sale, { qty, total: sale.unitPrice * qty, profit: (sale.unitPrice - sale.unitCost) * qty });
    }
    if (payment) sale.paymentMethod = payment;
    await sale.save({ transaction: t });
  });
  await logActivity(req, 'SALE_UPDATE', 'sale', sale.id, { receiptNo: sale.receiptNo, product: sale.productName, from: before, to: { qty: sale.qty, payment: sale.paymentMethod }, amountDelta: sale.total - beforeTotal, branchId: sale.branchId, customer: sale.customerName, method: sale.paymentMethod });
  res.json({ sale: out(sale, req.user) });
});

r.delete('/:id', requirePermission('sales.delete'), async (req, res) => {
  const { Sale: S, Product: P, sequelize: seq } = getModels(req);
  const sale = await S.findByPk(req.params.id); if (!sale) throw new HttpError(404, 'Sale not found'); assertBranch(req.user, sale.branchId);
  await seq.transaction(async (t) => {
    if (await P.findByPk(sale.productId, { transaction: t })) await moveStock(req, { productId: sale.productId, type: 'RETURN', quantity: sale.qty, reason: `Sale ${sale.receiptNo} deleted`, userId: req.user.id, saleId: sale.id }, t);
    await sale.destroy({ transaction: t });
  });
  await logActivity(req, 'SALE_DELETE', 'sale', sale.id, { receiptNo: sale.receiptNo, product: sale.productName, qty: sale.qty, total: sale.total }); res.json({ ok: true });
});
export default r;
