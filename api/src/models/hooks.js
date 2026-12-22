import { encryptField, decryptField } from '../services/encryption.js';
import { getEncryptedFields } from './encryptedFields.js';
import { env } from '../config/env.js';

/**
 * Sequelize hooks for encrypting sensitive fields before save
 * and decrypting them after find.
 * 
 * These hooks are applied to models that have encrypted fields configured.
 * They use the tenant-specific encryption key from the request context.
 */

/**
 * Before save hook - encrypts sensitive fields before storing in database.
 * @param {Object} instance - The model instance
 */
export function beforeSaveEncrypt(instance) {
  if (!env.multiTenantEnabled) return;
  
  const modelName = instance.constructor.name;
  const fields = getEncryptedFields(modelName);
  
  if (fields.length === 0) return;
  
  // Get tenant key from instance context or skip if not available
  const tenantKey = instance._tenantKey;
  if (!tenantKey) return;
  
  for (const field of fields) {
    const value = instance.getDataValue(field);
    if (value !== null && value !== undefined && value !== '') {
      // Check if already encrypted (contains colons and hex)
      const strValue = String(value);
      if (!strValue.includes(':')) {
        instance.setDataValue(field, encryptField(value, tenantKey));
      }
    }
  }
}

/**
 * After find hook - decrypts sensitive fields after retrieving from database.
 * @param {Object} results - The query results (can be array or single instance)
 * @param {Object} options - The query options
 */
export function afterFindDecrypt(results, options) {
  if (!env.multiTenantEnabled) return;
  
  const modelName = results.constructor.name;
  // Skip if results is a Sequelize method result (not an instance)
  if (!results.getDataValue) return;
  
  const fields = getEncryptedFields(modelName);
  if (fields.length === 0) return;
  
  // Get tenant key from options context or skip if not available
  const tenantKey = options && options.tenantKey;
  if (!tenantKey) return;
  
  const decryptInstance = (instance) => {
    for (const field of fields) {
      const value = instance.getDataValue(field);
      if (value !== null && value !== undefined && value !== '') {
        try {
          const decrypted = decryptField(value, tenantKey, field);
          instance.setDataValue(field, decrypted);
        } catch (err) {
          // If decryption fails, keep the original value
          console.error(`Failed to decrypt field ${field} for ${modelName}:`, err.message);
        }
      }
    }
  };
  
  if (Array.isArray(results)) {
    results.forEach(decryptInstance);
  } else {
    decryptInstance(results);
  }
}

/**
 * Apply encryption hooks to a model.
 * @param {Object} model - The Sequelize model
 * @param {string} modelName - The model name
 */
export function applyEncryptionHooks(model, modelName) {
  if (!env.multiTenantEnabled) return;
  
  const fields = getEncryptedFields(modelName);
  if (fields.length === 0) return;
  
  model.addHook('beforeSave', beforeSaveEncrypt);
  model.addHook('afterFind', afterFindDecrypt);
}

/**
 * Set tenant key on a model instance for encryption.
 * @param {Object} instance - The model instance
 * @param {string} tenantKey - The tenant's encryption key
 */
export function setTenantKeyOnInstance(instance, tenantKey) {
  instance._tenantKey = tenantKey;
}

/**
 * Create query options with tenant key for decryption.
 * @param {string} tenantKey - The tenant's encryption key
 * @returns {Object} Query options with tenant key
 */
export function createTenantQueryOptions(tenantKey) {
  return { tenantKey };
}
