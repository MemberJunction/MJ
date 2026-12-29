/**
 * Lightweight fallback stub for `date-fns` when pulled solely through server-side
 * prompt placeholder modules excluded from MobileApp's Hermes bundle.
 */
function format(date) {
  return date instanceof Date ? date.toISOString() : String(date);
}

module.exports = {
  format,
};
