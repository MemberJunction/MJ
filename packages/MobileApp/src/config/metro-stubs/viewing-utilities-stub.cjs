/**
 * Lightweight mobile stub for `@memberjunction/react-runtime/dist/utilities/viewing-utilities.js`.
 *
 * `RuntimeUtilities.setupUtilities` unconditionally invokes `CreateInRealmViewingTransport` and
 * `CreateViewingUtilities` when building the host utilities object for `DomComponentHost` bridge
 * RPCs (`md.Entities`, `rv.RunView`, `rq.RunQuery`, `ops.Execute`). Returning inert objects keeps
 * the native bridge functional without bundling `@memberjunction/viewing-core` into Hermes.
 */
function CreateInRealmViewingTransport() {
  return {};
}

function CreateViewingUtilities() {
  return {};
}

module.exports = {
  CreateInRealmViewingTransport,
  CreateViewingUtilities,
};
