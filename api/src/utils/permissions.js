// Fine-grained permissions the admin can give a staff member. Admins always have all of them.
// A grant can be permanent (null) or expire at a time. Some permissions imply others (you cannot edit prices blind).
export const PERMISSIONS = {
  'inventory.create': 'Add new products',
  'inventory.edit': 'Edit products (name, price, quantity)',
  'inventory.delete': 'Delete products',
  'sales.edit': 'Edit sales',
  'sales.delete': 'Delete sales (stock is put back)',
  'sales.viewAll': "See everyone's sales",
  'refunds.create': 'Create refunds (stock is restored)',
  'refunds.viewAll': "See everyone's refunds",
  'suppliers.manage': 'Manage suppliers',
  'costs.view': 'See cost prices, profit and supplier names',
  'analytics.view': 'View dashboard analytics and download reports',
  'customers.manage': 'Edit and delete customers',
  'transactions.view': 'View the money timeline (payments, refunds, declined payments)',
};
export const IMPLIES = { 'inventory.create': ['costs.view'], 'inventory.edit': ['costs.view'], 'sales.edit': ['sales.viewAll'], 'sales.delete': ['sales.viewAll'], 'refunds.create': ['refunds.viewAll', 'sales.viewAll'] };

export const activeGrants = (user, now = Date.now()) =>
  Object.entries(user.grants || {}).filter(([k, exp]) => PERMISSIONS[k] && (!exp || Date.parse(exp) > now)).map(([k]) => k);
export function effectivePermissions(user, now = Date.now()) {
  if (user.role === 'admin') return Object.keys(PERMISSIONS);
  const set = new Set(activeGrants(user, now));
  for (const g of [...set]) (IMPLIES[g] || []).forEach((i) => set.add(i));
  return [...set];
}
export const hasPermission = (user, perm) => effectivePermissions(user).includes(perm);
