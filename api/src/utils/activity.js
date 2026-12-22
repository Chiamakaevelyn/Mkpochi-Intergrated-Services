import { getModels } from '../models/index.js';
import { queueTransaction } from '../services/email.js';
// Every one of these is also emailed (batched) to EMAIL_TO.
const TRACKED = new Set(['SALE_CREATE', 'SALE_DELETE', 'SALE_UPDATE', 'PAYMENT_DECLINED', 'BRANCH_CREATE', 'BRANCH_UPDATE', 'USER_PERMISSIONS', 'PURCHASE_CREATE', 'SUPPLIER_PAYMENT', 'PRODUCT_CREATE', 'PRODUCT_UPDATE', 'PRODUCT_DELETE', 'STOCK_PURCHASE', 'STOCK_RETURN', 'STOCK_DAMAGED', 'STOCK_LOST', 'STOCK_ADJUSTMENT', 'SUPPLIER_CREATE', 'SUPPLIER_UPDATE', 'SUPPLIER_DELETE', 'CATEGORY_CREATE', 'CATEGORY_DELETE', 'USER_CREATE', 'USER_UPDATE', 'USER_DEACTIVATE', 'REFUND_CREATE', 'CUSTOMER_CREATE', 'CUSTOMER_UPDATE', 'CUSTOMER_DELETE', 'LOGIN', 'LOGOUT_ALL', 'PASSWORD_CHANGE', '2FA_ENABLED', '2FA_DISABLED', 'ACCOUNT_LOCKED', 'LOGIN_FAILED', 'EXPORT', 'SETUP_ADMIN', 'ADMIN_LOGIN_BLOCKED_IP']);
export async function logActivity(req, action, entity, entityId, details) {
  try {
    const { ActivityLog } = getModels(req);
    await ActivityLog.create({ userId: req.user?.id || null, action, entity, entityId: entityId && String(entityId), details, ip: req.ip });
    if (TRACKED.has(action)) queueTransaction({ action, entity, entityId, by: req.user?.name, details });
  }
  catch (e) { console.error('Activity log failed:', e.message); }
}
