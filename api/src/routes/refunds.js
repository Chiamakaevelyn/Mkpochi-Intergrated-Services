import { Router } from 'express';
import Joi from 'joi';
import { Op, fn, col, where as sqlWhere } from 'sequelize';
import { getModels, PAYMENTS } from '../models/index.js';
import { branchFilter, assertBranch } from '../utils/scope.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../middleware/auth.js';
import { hasPermission } from '../utils/permissions.js';
import { moveStock } from '../services/stock.js';
import { notifyStock } from '../services/notifications.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
export const out = (rf) => ({
  id: rf.id, receiptNo: rf.receiptNo, saleId: rf.saleId, branchId: rf.branchId,
  productId: rf.productId, name: rf.productName, category: rf.categoryName,
  originalQty: rf.originalQty, refundedQty: rf.refundedQty,
  unitPrice: rf.unitPrice, amount: rf.amount, reason: rf.reason, note: rf.note,
  payment: rf.paymentMethod, staff: rf.staffName, customer: rf.customerName, at: rf.refundedAt
});

// Calculate how many units have already been refunded for a sale
async function alreadyRefunded(req, saleId) {
  const { Refund: R } = getModels(req);
  const result = await R.findOne({
    where: { saleId },
    attributes: [[fn('SUM', col('refunded_qty')), 'total']],
    raw: true
  });
  return result ? (Number(result.total) || 0) : 0;
}

/**
 * @swagger
 * tags:
 *   name: Refunds
 *   description: Product refund management
 */
/**
 * @swagger
 * /refunds:
 *   get:
 *     summary: List refunds with filtering and pagination
 *     tags: [Refunds]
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
 *         description: Paginated list of refunds
 */
r.get('/', validate(Joi.object({
  from: Joi.date(), to: Joi.date(), payment: Joi.string().valid(...PAYMENTS),
  staffId: Joi.string().uuid(), branchId: Joi.string().uuid(),
  customerId: Joi.string().uuid(), q: Joi.string().allow(''),
  limit: Joi.number().integer().min(1).max(500).default(200),
  page: Joi.number().integer().min(1).default(1)
}), 'query'), async (req, res) => {
  const { Refund: R, Sale: S } = getModels(req);
  const { from, to, payment, staffId, q, limit, page, branchId, customerId } = req.valid.query;
  const where = {};
  Object.assign(where, branchFilter(req.user, branchId));
  if (from || to) where.refundedAt = { ...(from && { [Op.gte]: from }), ...(to && { [Op.lte]: to }) };
  if (payment) where.paymentMethod = payment;
  const conds = q ? [sqlWhere(fn('lower', col('product_name')), { [Op.like]: `%${q.toLowerCase()}%` })] : [];
  if (!hasPermission(req.user, 'refunds.viewAll')) where.staffId = req.user.id;
  else if (staffId) where.staffId = staffId;
  if (customerId) {
    const customerSales = await S.findAll({ where: { customerId }, attributes: ['id'] });
    const saleIds = customerSales.map((s) => s.id);
    if (!saleIds.length) return res.json({ data: [], total: 0, page, limit, totals: { refunded: 0 } });
    where.saleId = { [Op.in]: saleIds };
  }
  const { rows, count } = await R.findAndCountAll({
    where: { [Op.and]: [where, ...conds] },
    order: [['refundedAt', 'DESC']], limit, offset: (page - 1) * limit
  });
  res.json({ data: rows.map((rf) => out(rf)), total: count, page, limit, totals: { refunded: rows.reduce((a, rf) => a + rf.amount, 0) } });
});

r.post('/', requirePermission('refunds.create'), validate(Joi.object({
  id: Joi.string().uuid(),
  saleId: Joi.string().uuid().required(),
  refundedQty: Joi.number().integer().min(1).required(),
  reason: Joi.string().trim().allow('').max(255),
  note: Joi.string().trim().allow('').max(255),
})), async (req, res) => {
  const { Refund: R, Sale: S, Product: P, sequelize: seq } = getModels(req);
  const { id, saleId, refundedQty, reason, note } = req.valid.body;
  if (id) {
    const ex = await R.findByPk(id);
    if (ex) { assertBranch(req.user, ex.branchId); return res.status(200).json({ refund: out(ex), duplicate: true }); }
  }

  const { refundId, product } = await seq.transaction(async (t) => {
    const sale = await S.findByPk(saleId, { paranoid: false, transaction: t });
    if (!sale) throw new HttpError(404, 'Sale not found');
    assertBranch(req.user, sale.branchId);

    const already = await alreadyRefunded(req, saleId);
    const remaining = sale.qty - already;
    if (remaining <= 0) throw new HttpError(409, 'This sale has already been fully refunded');
    if (refundedQty > remaining) throw new HttpError(422, `Only ${remaining} unit${remaining > 1 ? 's' : ''} can still be refunded`);

    const p = await P.findByPk(sale.productId, { transaction: t });
    if (!p) throw new HttpError(404, 'Product no longer exists');

    const refund = await R.create({
      ...(id && { id }),
      branchId: sale.branchId,
      saleId,
      productId: sale.productId,
      productName: sale.productName,
      categoryName: sale.categoryName,
      originalQty: sale.qty,
      refundedQty,
      unitPrice: sale.unitPrice,
      amount: sale.unitPrice * refundedQty,
      reason,
      note,
      paymentMethod: sale.paymentMethod,
      staffId: req.user.id,
      staffName: req.user.name,
      customerName: sale.customerName,
    }, { transaction: t });

    const updated = await moveStock(req, {
      productId: sale.productId,
      type: 'RETURN',
      quantity: refundedQty,
      reason: `Refund ${refund.receiptNo} for sale ${sale.receiptNo}`,
      userId: req.user.id,
      saleId: sale.id,
    }, t);

    return { refundId: refund.id, product: updated };
  });

  const refund = await R.findByPk(refundId);
  await logActivity(req, 'REFUND_CREATE', 'refund', refundId, {
    receiptNo: refund.receiptNo, saleReceiptNo: refund.saleId,
    product: refund.productName, refundedQty: refund.refundedQty,
    amount: refund.amount, payment: refund.paymentMethod,
    staff: refund.staffName, customer: refund.customerName,
    branchId: refund.branchId
  });
  notifyStock(product);
  res.status(201).json({ refund: out(refund) });
});

r.get('/:id', async (req, res) => {
  const { Refund: R } = getModels(req);
  const rf = await R.findByPk(req.params.id);
  if (!rf) throw new HttpError(404, 'Refund not found');
  assertBranch(req.user, rf.branchId);
  if (!hasPermission(req.user, 'refunds.viewAll') && rf.staffId !== req.user.id) throw new HttpError(404, 'Refund not found');
  res.json({ refund: out(rf) });
});

export default r;
