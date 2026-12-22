// Consistent pagination helper for all list endpoints.
// Returns { data, total, page, limit } with proper offset calculation.
import { Op } from 'sequelize';

/**
 * Paginate a Sequelize model query.
 * @param {Object} Model - Sequelize model
 * @param {Object} options - Query options
 * @param {Object} options.where - WHERE clause
 * @param {Array} options.include - Include associations
 * @param {Array} options.order - Order clause
 * @param {number} [options.page] - Page number (default 1)
 * @param {number} [options.limit] - Items per page (default 50, max 200)
 * @param {boolean} [options.distinct] - Use distinct count
 * @returns {Promise<{data: Array, total: number, page: number, limit: number}>}
 */
export async function paginate(Model, { where, include, order, page = 1, limit = 50, distinct } = {}) {
  const safeLimit = Math.min(Math.max(1, limit), 200);
  const offset = (page - 1) * safeLimit;
  const { rows, count } = await Model.findAndCountAll({
    where, include, order, limit: safeLimit, offset, distinct,
  });
  return { data: rows, total: count, page, limit: safeLimit };
}

/**
 * Build a filter for a search query string across multiple text fields.
 * @param {string} q - Search query
 * @param {Array<string>} fields - Column names to search
 * @param {string} [as] - Alias prefix for columns (e.g., 'Product')
 * @returns {Object|undefined} Sequelize WHERE clause or undefined if q is empty
 */
export function searchFilter(q, fields, as) {
  if (!q) return undefined;
  const like = `%${q.toLowerCase()}%`;
  return {
    [Op.or]: fields.map((f) => ({
      [f]: { [Op.iLike]: like },
    }).map((cond) => as ? { [as]: { [f]: cond[Object.keys(cond)[0]] } } : cond)),
  };
}
