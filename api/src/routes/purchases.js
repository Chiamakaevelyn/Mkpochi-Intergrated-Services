import { Router } from 'express';
import Joi from 'joi';
import { Op } from 'sequelize';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { moveStock } from '../services/stock.js';
import { notifyStock } from '../services/notifications.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
const out = (p) => ({ id: p.id, productId: p.productId, product: p.productName, supplierId: p.supplierId, supplier: p.Supplier?.name || null, qty: p.qty, unitCost: p.unitCost, total: p.total, amountPaid: p.amountPaid, unpaid: p.total - p.amountPaid, note: p.note, by: p.User?.name, at: p.receivedAt });

r.get('/', requireRole('admin'), validate(Joi.object({ supplierId: Joi.string().uuid(), from: Joi.date(), to: Joi.date(), page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(200).default(50) }), 'query'), async (req, res) => {
  const { Purchase: P, Supplier: Sup, User: U } = getModels(req);
  const { supplierId, from, to, page, limit } = req.valid.query, where = {};
  if (supplierId) where.supplierId = supplierId; if (from || to) where.receivedAt = { ...(from && { [Op.gte]: from }), ...(to && { [Op.lte]: to }) };
  const { rows, count } = await P.findAndCountAll({ where, include: [{ model: Sup, attributes: ['name'], paranoid: false }, { model: U, attributes: ['name'] }], order: [['receivedAt', 'DESC']], limit, offset: (page - 1) * limit, distinct: true });
  res.json({ data: rows.map(out), total: count, page, limit });
});

r.post('/', requireRole('admin'), validate(Joi.object({ productId: Joi.string().uuid().required(), supplierId: Joi.string().uuid(), qty: Joi.number().integer().min(1).required(), unitCost: Joi.number().min(0).required(),
  amountPaid: Joi.number().min(0), updateCost: Joi.boolean().default(true), note: Joi.string().max(255).allow('') })), async (req, res) => {
  const { Purchase: P, Product: Product, Supplier: Supplier, User: U, sequelize: seq } = getModels(req);
  const b = req.valid.body;
  const { id, product } = await seq.transaction(async (t) => {
    const p = await Product.findByPk(b.productId, { transaction: t }); if (!p) throw new HttpError(404, 'Product not found');
    const sid = b.supplierId || p.supplierId, s = sid ? await Supplier.findByPk(sid, { transaction: t }) : null;
    if (sid && !s) throw new HttpError(422, 'Unknown supplier');
    const total = b.qty * b.unitCost, paid = b.amountPaid ?? total;
    if (paid > total) throw new HttpError(422, 'Amount paid is more than the total');
    const pur = await P.create({ branchId: p.branchId, supplierId: s?.id, productId: p.id, productName: p.name, qty: b.qty, unitCost: b.unitCost, total, amountPaid: paid, note: b.note, userId: req.user.id }, { transaction: t });
    const updated = await moveStock(req, { productId: p.id, type: 'PURCHASE', quantity: b.qty, reason: b.note || `Purchase from ${s?.name || 'supplier'}`, userId: req.user.id }, t);
    if (b.updateCost) await updated.update({ costPrice: b.unitCost }, { transaction: t });
    if (s && total > paid) await s.update({ owing: s.owing + (total - paid) }, { transaction: t });
    return { id: pur.id, product: updated };
  });
  await logActivity(req, 'PURCHASE_CREATE', 'purchase', id, { product: product.name, qty: b.qty, unitCost: b.unitCost, total: b.qty * b.unitCost }); notifyStock(product);
  const pur = await P.findByPk(id, { include: [{ model: Supplier, attributes: ['name'], paranoid: false }, { model: U, attributes: ['name'] }] });
  res.status(201).json({ purchase: out(pur), stock: product.qty });
});
export default r;
