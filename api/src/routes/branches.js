import { Router } from 'express';
import Joi from 'joi';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { branchesSummary } from '../services/branches.js';
import { HttpError, atLeast } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
const fields = { name: Joi.string().trim().min(2).max(120), region: Joi.string().trim().allow('').max(120), address: Joi.string().trim().allow('').max(255), phone: Joi.string().trim().allow('').max(40) };
r.get('/', async (req, res) => {
  const { Branch: B } = getModels(req);
  res.json({ data: await B.findAll({ where: atLeast(req.user, 'admin') ? {} : { id: req.user.branchId }, order: [['isMain', 'DESC'], ['name', 'ASC']] }) });
});

r.get('/summary', requireRole('admin'), validate(Joi.object({ range: Joi.string().valid('7D', '30D', '90D', '6M').default('30D') }), 'query'), async (req, res) => res.json(await branchesSummary(req, req.valid.query)));
r.post('/', requireRole('admin'), validate(Joi.object({ ...fields, name: fields.name.required() })), async (req, res) => {
  const { Branch: B } = getModels(req);
  const b = await B.create(req.valid.body); await logActivity(req, 'BRANCH_CREATE', 'branch', b.id, { name: b.name }); res.status(201).json({ branch: b });
});
r.patch('/:id', requireRole('admin'), validate(Joi.object({ ...fields, isActive: Joi.boolean() }).min(1)), async (req, res) => {
  const { Branch: B, User: U } = getModels(req);
  const b = await B.findByPk(req.params.id); if (!b) throw new HttpError(404, 'Branch not found');
  if (req.valid.body.isActive === false) {
    if (b.isMain) throw new HttpError(409, 'The main branch cannot be switched off');
    if (await U.count({ where: { branchId: b.id, isActive: true, role: 'staff' } })) throw new HttpError(409, 'Move or deactivate this branch\'s staff first');
  }
  await b.update(req.valid.body); await logActivity(req, 'BRANCH_UPDATE', 'branch', b.id, { name: b.name, fields: Object.keys(req.valid.body) }); res.json({ branch: b });
});
export default r;
