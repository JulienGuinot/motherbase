'use strict';

const api = require('./api');

/**
 * The values of a settings group, in the shape a PUT accepts. A GET returns
 * them parsed: a comma-separated `text` field such as `api.rest`'s
 * `rpcSecurityDefiner` comes back as an array, and its schema only takes the
 * string, so it is joined back.
 */
function writableValues(group) {
  const values = (group && group.values) || {};
  const out = { ...values };
  for (const field of (group && group.fields) || []) {
    if (field.type === 'text' && Array.isArray(out[field.key])) out[field.key] = out[field.key].join(',');
  }
  return out;
}

/**
 * Change some fields of a settings group. The settings API replaces a group
 * wholesale, so a field left out of the body falls back to its default: the
 * current values are sent back alongside the change. Secrets come back masked,
 * and the server keeps the stored one for its mask.
 */
async function updateSettings(ctx, group, changes) {
  const current = await api.adminRequest(ctx, 'GET', `/settings/${group}`);
  return api.adminRequest(ctx, 'PUT', `/settings/${group}`, { body: { ...writableValues(current), ...changes } });
}

module.exports = { updateSettings, writableValues };
