import { Router } from 'express';
import Joi from 'joi';
import { fn, col } from 'sequelize';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole, requirePermission } from '../middleware/auth.js';
import { HttpError, atLeast } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';
const r = Router();
const body = Joi.object({ name: Joi.string().trim().min(2).max(160).required(), phone: Joi.string().trim().max(40).required(), city: Joi.string().allow('', null).max(80), owing: Joi.number().min(0).default(0) });
const createBody = body.keys({ id: Joi.string().uuid() });
const patch = body.fork(['name', 'phone', 'owing'], (s) => s.optional()).keys({ owing: Joi.number().min(0) });

r.get('/', requirePermission('suppliers.manage'), async (req, res) => {
  const { Supplier: S, Product: P } = getModels(req);
  const [rows, counts] = await Promise.all([S.findAll({ order: [['name', 'ASC']] }), P.findAll({ attributes: ['supplierId', [fn('COUNT', col('id')), 'n']], group: ['supplierId'], raw: true })]);
  const n = Object.fromEntries(counts.map((c) => [c.supplierId, Number(c.n)]));
  res.json({ data: rows.map((s) => ({ ...s.toJSON(), owing: s.owing, productCount: n[s.id] || 0 })) });
});
r.post('/', requirePermission('suppliers.manage'), validate(createBody), async (req, res) => {
  const { Supplier: S } = getModels(req);
  if (req.valid.body.id) { const ex = await S.findByPk(req.valid.body.id, { paranoid: false }); if (ex) return res.status(200).json({ supplier: ex, duplicate: true }); }
  const s = await S.create(req.valid.body); await logActivity(req, 'SUPPLIER_CREATE', 'supplier', s.id); res.status(201).json({ supplier: s });
});
r.patch('/:id', requirePermission('suppliers.manage'), validate(patch), async (req, res) => {
  const { Supplier: S } = getModels(req);
  const s = await S.findByPk(req.params.id); if (!s) throw new HttpError(404, 'Supplier not found'); await s.update(req.valid.body); await logActivity(req, 'SUPPLIER_UPDATE', 'supplier', s.id); res.json({ supplier: s });
});
r.delete('/:id', requirePermission('suppliers.manage'), async (req, res) => {
  const { Supplier: S, Product: P } = getModels(req);
  const s = await S.findByPk(req.params.id); if (!s) throw new HttpError(404, 'Supplier not found');
  if (await P.count({ where: { supplierId: s.id } })) throw new HttpError(409, 'This supplier still has products. Reassign them first.');
  await s.destroy(); await logActivity(req, 'SUPPLIER_DELETE', 'supplier', s.id); res.json({ ok: true });
});

r.post('/:id/payments', requireRole('admin'), validate(Joi.object({ amount: Joi.number().greater(0).required(), note: Joi.string().max(255).allow('') })), async (req, res) => {
  const { Supplier: S, SupplierPayment: SP, sequelize: seq } = getModels(req);
  const s = await seq.transaction(async (t) => {
    const sup = await S.findByPk(req.params.id, { transaction: t }); if (!sup) throw new HttpError(404, 'Supplier not found');
    if (req.valid.body.amount > sup.owing) throw new HttpError(422, `You only owe this supplier ₦${sup.owing.toLocaleString()}`);
    await SP.create({ supplierId: sup.id, userId: req.user.id, ...req.valid.body }, { transaction: t });
    return sup.update({ owing: sup.owing - req.valid.body.amount }, { transaction: t });
  });
  await logActivity(req, 'SUPPLIER_PAYMENT', 'supplier', s.id, { supplier: s.name, amount: req.valid.body.amount }); res.status(201).json({ supplier: s });
});
r.get('/:id/payments', requireRole('admin'), async (req, res) => {
  const { SupplierPayment: SP, User: U } = getModels(req);
  const rows = await SP.findAll({ where: { supplierId: req.params.id }, include: [{ model: U, attributes: ['name'] }], order: [['createdAt', 'DESC']], limit: 100 });
  res.json({ data: rows.map((p) => ({ id: p.id, amount: p.amount, note: p.note, by: p.User?.name, at: p.createdAt })) });
});
export default r;
