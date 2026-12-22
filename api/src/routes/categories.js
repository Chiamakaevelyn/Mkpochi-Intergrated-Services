import { Router } from 'express';
import Joi from 'joi';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';
const r = Router();
const body = Joi.object({ name: Joi.string().trim().min(2).max(80).required(), parentId: Joi.string().uuid().allow(null) });
r.get('/', async (req, res) => {
  const { Category: C } = getModels(req);
  res.json({ data: await C.findAll({ order: [['name', 'ASC']] }) });
});
r.post('/', requireRole('admin'), validate(body), async (req, res) => {
  const { Category: C } = getModels(req);
  const c = await C.create(req.valid.body); await logActivity(req, 'CATEGORY_CREATE', 'category', c.id); res.status(201).json({ category: c });
});
r.patch('/:id', requireRole('admin'), validate(body), async (req, res) => {
  const { Category: C } = getModels(req);
  const c = await C.findByPk(req.params.id); if (!c) throw new HttpError(404, 'Category not found'); await c.update(req.valid.body); res.json({ category: c });
});
r.delete('/:id', requireRole('admin'), async (req, res) => {
  const { Category: C, Product: P } = getModels(req);
  const c = await C.findByPk(req.params.id); if (!c) throw new HttpError(404, 'Category not found');
  if (await P.count({ where: { categoryId: c.id } })) throw new HttpError(409, 'This category still has products. Move them first.');
  await c.destroy(); await logActivity(req, 'CATEGORY_DELETE', 'category', c.id); res.json({ ok: true });
});
export default r;
