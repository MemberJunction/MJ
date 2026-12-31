/**
 * @fileoverview Metro bundle-diet no-op shim for ES2020/ES2022 polyfills already built into
 * Hermes / React Native 0.81 (`promise.allsettled`, `array.prototype.at`).
 *
 * Eliminates transitive `es-abstract` / `call-bind` / `es-object-atoms` polyfill chains pulled
 * solely by `@livekit/react-native`'s `registerGlobals()`.
 */
function noopShim() {}

function allSettled(iterable) {
  return Promise.allSettled(iterable);
}
allSettled.shim = noopShim;
allSettled.getPolyfill = () => Promise.allSettled;

module.exports = allSettled;
module.exports.default = allSettled;
module.exports.shim = noopShim;
module.exports.getPolyfill = () => Promise.allSettled;
