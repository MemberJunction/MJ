/**
 * Lightweight pure-JS shim for the minimal `lodash` subset used internally by
 * `@memberjunction/global` (`DeepDiff.js` and `util.js`) in the React Native Hermes bundle.
 *
 * Replaces the full 520 KB monolithic `lodash` library in Hermes while interactive
 * components needing full `lodash` execute inside the sandboxed `DomComponentHost` WebView.
 */

function isObject(value) {
  const type = typeof value;
  return value !== null && (type === 'object' || type === 'function');
}

function isArray(value) {
  return Array.isArray(value);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function omit(obj, paths) {
  if (obj === null || typeof obj !== 'object') {
    return {};
  }
  const excluded = new Set(Array.isArray(paths) ? paths : [paths]);
  const result = {};
  for (const key of Object.keys(obj)) {
    if (!excluded.has(key)) {
      result[key] = obj[key];
    }
  }
  return result;
}

function groupBy(collection, iteratee) {
  const result = {};
  if (!collection) {
    return result;
  }
  const items = Array.isArray(collection) ? collection : Object.values(collection);
  const getKey =
    typeof iteratee === 'function'
      ? iteratee
      : (item) => (item != null ? item[iteratee] : undefined);

  for (const item of items) {
    const key = String(getKey(item));
    if (!Object.prototype.hasOwnProperty.call(result, key)) {
      result[key] = [];
    }
    result[key].push(item);
  }
  return result;
}

const lodashShim = {
  isObject,
  isArray,
  isPlainObject,
  omit,
  groupBy,
};

lodashShim.default = lodashShim;

module.exports = lodashShim;
