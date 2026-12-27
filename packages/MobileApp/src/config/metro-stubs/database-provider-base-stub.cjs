/**
 * Stub for server-only `DatabaseProviderBase` in `@memberjunction/core` inside
 * React Native / Hermes (MobileApp always uses `GraphQLDataProvider`).
 *
 * `baseEntity.js` and `baseEngine.js` only reference `DatabaseProviderBase` for
 * `instanceof` checks, so a minimal base class preserves runtime semantics cleanly.
 */
class DatabaseProviderBase {}

module.exports = {
  DatabaseProviderBase,
};
