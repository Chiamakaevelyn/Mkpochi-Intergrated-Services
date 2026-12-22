import { getModels } from '../models/index.js';
import { HttpError } from '../utils/http.js';
// The ONLY place stock quantities change. Every change leaves a StockMovement row.
export async function moveStock(req, { productId, type, quantity, reason, userId, saleId }, t) {
  const { Product, StockMovement } = getModels(req);
  const p = await Product.findByPk(productId, { transaction: t, lock: t.LOCK.UPDATE });
  if (!p) throw new HttpError(404, 'Product not found');
  const next = p.qty + quantity;
  if (next < 0) throw new HttpError(409, `Only ${p.qty} in stock for ${p.name}`);
  p.qty = next; await p.save({ transaction: t });
  await StockMovement.create({ productId, type, quantity, balanceAfter: next, reason, userId, saleId }, { transaction: t });
  return p;
}
