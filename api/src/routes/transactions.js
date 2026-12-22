import { Router } from 'express';
import Joi from 'joi';
import { getModels, PAYMENTS } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../middleware/auth.js';
import { timeline } from '../services/transactions.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';
import { assertBranch, resolveBranchForWrite } from '../utils/scope.js';

const r = Router();
export const timelineQuery = Joi.object({ from: Joi.date(), to: Joi.date(), type: Joi.alternatives(Joi.string(), Joi.array().items(Joi.string())), method: Joi.string().valid(...PAYMENTS), status: Joi.string(),
  customerId: Joi.string().uuid(), branchId: Joi.string().uuid(), q: Joi.string().allow(''), page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(500).default(100) });

r.get('/', requirePermission('transactions.view'), validate(timelineQuery, 'query'), async (req, res) => res.json(await timeline(req, req.user, req.valid.query)));

r.post('/declined', validate(Joi.object({ id: Joi.string().uuid(), amount: Joi.number().greater(0).required(), method: Joi.string().valid(...PAYMENTS).required(), reason: Joi.string().trim().allow('').max(255), customerId: Joi.string().uuid().allow(null), branchId: Joi.string().uuid() })), async (req, res) => {
  const { Customer: C, PaymentAttempt: PA } = getModels(req);
  const b = req.valid.body;
  if (b.id) { const ex = await PA.findByPk(b.id); if (ex) { assertBranch(req.user, ex.branchId); return res.status(200).json({ ok: true, duplicate: true, id: ex.id }); } }
  let customer = null; if (b.customerId) { customer = await C.findByPk(b.customerId); if (!customer) throw new HttpError(422, 'Unknown customer'); assertBranch(req.user, customer.branchId); }
  const a = await PA.create({ ...(b.id && { id: b.id }), amount: b.amount, method: b.method, reason: b.reason, customerId: customer?.id || null, customerName: customer?.name, staffId: req.user.id, staffName: req.user.name,
    branchId: customer ? customer.branchId : await resolveBranchForWrite(req, req.user, b.branchId) });
  await logActivity(req, 'PAYMENT_DECLINED', 'payment', a.id, { amount: a.amount, method: a.method, customer: a.customerName, reason: a.reason }); res.status(201).json({ ok: true, id: a.id });
});
export default r;
