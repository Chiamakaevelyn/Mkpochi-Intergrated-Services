/**
 * Configuration map defining which fields on each model should be encrypted.
 * Used by the encryption hooks to encrypt/decrypt sensitive data.
 */
export const encryptedFields = {
  User: ['email', 'phone'],
  Customer: ['email', 'phone'],
  Sale: ['total', 'profit', 'unitPrice'],
  Purchase: ['total', 'amountPaid', 'unitCost'],
  Refund: ['amount', 'unitPrice'],
  PaymentAttempt: ['amount'],
  SupplierPayment: ['amount'],
  Supplier: ['phone'],
  Branch: ['phone', 'address'],
};

/**
 * Check if a model has encrypted fields.
 * @param {string} modelName - The model name
 * @returns {boolean} True if the model has encrypted fields
 */
export function hasEncryptedFields(modelName) {
  return encryptedFields[modelName] !== undefined && encryptedFields[modelName].length > 0;
}

/**
 * Get the list of encrypted fields for a model.
 * @param {string} modelName - The model name
 * @returns {string[]} Array of field names that should be encrypted
 */
export function getEncryptedFields(modelName) {
  return encryptedFields[modelName] || [];
}
