import { getModels } from '../models/index.js';
import { HttpError } from './http.js';
// Branch rules: staff only ever touch their own branch. Admins can see everything, or one branch they ask for.
export const isAdminUser = (u) => u?.role === 'admin';
export const branchFilter = (user, requested) => (!isAdminUser(user) ? { branchId: user.branchId } : !requested || requested === 'all' ? {} : { branchId: requested });
export const assertBranch = (user, branchId) => { if (!isAdminUser(user) && branchId !== user.branchId) throw new HttpError(404, 'Not found'); };
export const getMainBranch = (req) => {
  const { Branch } = getModels(req);
  return Branch.findOne({ where: { isMain: true } });
};
export async function resolveBranchForWrite(req, user, requested) {
  if (!isAdminUser(user)) return user.branchId;
  const { Branch } = getModels(req);
  const id = requested || (await getMainBranch(req))?.id, b = id && (await Branch.findOne({ where: { id, isActive: true } }));
  if (!b) throw new HttpError(422, 'Unknown or inactive branch'); return b.id;
}
