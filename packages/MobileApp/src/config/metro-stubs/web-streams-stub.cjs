/**
 * @fileoverview Metro bundle-diet shim for `web-streams-polyfill` on Hermes / Expo 54 (ADR-3).
 *
 * `@livekit/react-native` imports `web-streams-polyfill@4.5.1` (70 KB) solely to fill missing
 * `globalThis.{ReadableStream,WritableStream,CountQueuingStrategy,TransformStream}`. Expo 54
 * already bundles `web-streams-polyfill v4.1.0` via `expo/virtual/streams`, which installs
 * those constructors on `globalThis`. Re-exporting the globals avoids shipping two copies.
 */
require('expo/virtual/streams');

module.exports = {
  ReadableStream: globalThis.ReadableStream,
  WritableStream: globalThis.WritableStream,
  CountQueuingStrategy: globalThis.CountQueuingStrategy,
  TransformStream: globalThis.TransformStream,
};
