import { emitToAdmins } from '../lib/socket.js';
const ngn = (n) => '₦' + Number(n).toLocaleString();
// Add more channels (WhatsApp, SMS, web push) by pushing a function here: (event, payload) => void
export const channels = [(event, payload) => emitToAdmins(event, payload)];
const send = (event, payload) => channels.forEach((c) => { try { c(event, payload); } catch (e) { console.error('Notification channel failed:', e.message); } });

export function notifySale(sale) {
  send('sale:new', { id: sale.id, receiptNo: sale.receiptNo, total: sale.total,
    message: `New sale: ${sale.qty} x ${sale.productName} for ${ngn(sale.total)} (${sale.paymentMethod}) by ${sale.staffName}` });
}
export function notifyStock(product) {
  if (product.qty === 0) send('stock:out', { productId: product.id, name: product.name, message: `Out of stock: ${product.name}` });
  else if (product.qty <= product.minQty) send('stock:low', { productId: product.id, name: product.name, qty: product.qty, message: `Low stock: ${product.name} has ${product.qty} left` });
}
