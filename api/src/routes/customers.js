import { Router } from 'express';
import Joi from 'joi';
import { Op, fn, col, where as sqlWhere } from 'sequelize';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../middleware/auth.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';
import { branchFilter, assertBranch, resolveBranchForWrite } from '../utils/scope.js';

const r = Router();
export const out = (c) => ({ id: c.id, branchId: c.branchId, name: c.name, phone: c.phone, email: c.email, notes: c.notes, createdAt: c.createdAt, updatedAt: c.updatedAt });
const fields = { name: Joi.string().trim().min(2).max(160), phone: Joi.string().trim().allow('', null).max(40), email: Joi.string().trim().email({ tlds: { allow: false } }).allow('', null), notes: Joi.string().trim().allow('', null).max(500) };

r.get('/', validate(Joi.object({ q: Joi.string().allow(''), branchId: Joi.string().uuid(), limit: Joi.number().integer().min(1).max(1000).default(500) }), 'query'), async (req, res) => {
  const { Customer: C, Sale: S } = getModels(req);
  const { q, branchId, limit } = req.valid.query, and = [branchFilter(req.user, branchId)];
  if (q) and.push({ [Op.or]: [sqlWhere(fn('lower', col('name')), { [Op.like]: `%${q.toLowerCase()}%` }), { phone: { [Op.like]: `%${q}%` } }] });
  const rows = await C.findAll({ where: { [Op.and]: and }, order: [['name', 'ASC']], limit });
  const stats = await S.findAll({ attributes: ['customerId', [fn('COUNT', col('id')), 'orders'], [fn('SUM', col('total')), 'spent'], [fn('MAX', col('sold_at')), 'last']], where: { customerId: rows.map((c) => c.id) }, group: ['customerId'], raw: true });
  const by = Object.fromEntries(stats.map((s) => [s.customerId, s]));
  res.json({ data: rows.map((c) => ({ ...out(c), orders: Number(by[c.id]?.orders || 0), spent: Number(by[c.id]?.spent || 0), lastPurchase: by[c.id]?.last || null })) });
});

r.post('/', validate(Joi.object({ id: Joi.string().uuid(), branchId: Joi.string().uuid(), ...fields, name: fields.name.required() })), async (req, res) => {
  const { Customer: C } = getModels(req);
  const b = req.valid.body;
  if (b.id) { const ex = await C.findByPk(b.id, { paranoid: false }); if (ex) { assertBranch(req.user, ex.branchId); return res.status(200).json({ customer: out(ex), duplicate: true }); } }
  const c = await C.create({ ...b, branchId: await resolveBranchForWrite(req, req.user, b.branchId) });
  await logActivity(req, 'CUSTOMER_CREATE', 'customer', c.id, { name: c.name }); res.status(201).json({ customer: out(c) });
});
r.patch('/:id', requirePermission('customers.manage'), validate(Joi.object(fields).min(1)), async (req, res) => {
  const { Customer: C } = getModels(req);
  const c = await C.findByPk(req.params.id); if (!c) throw new HttpError(404, 'Customer not found'); assertBranch(req.user, c.branchId);
  await c.update(req.valid.body); await logActivity(req, 'CUSTOMER_UPDATE', 'customer', c.id, { name: c.name }); res.json({ customer: out(c) });
});
r.delete('/:id', requirePermission('customers.manage'), async (req, res) => {
  const { Customer: C } = getModels(req);
  const c = await C.findByPk(req.params.id); if (!c) throw new HttpError(404, 'Customer not found'); assertBranch(req.user, c.branchId);
  await c.destroy(); await logActivity(req, 'CUSTOMER_DELETE', 'customer', c.id, { name: c.name }); res.json({ ok: true });
});
export default r;
