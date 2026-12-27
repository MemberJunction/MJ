/**
 * Lightweight mobile stub for `@memberjunction/ai-vectors-memory`.
 *
 * `RuntimeUtilities.createSimpleAITools` constructs `new SimpleVectorService()` when building the
 * `DomComponentHost` utilities object even though `ai.VectorService` is intentionally not proxied
 * across the WebView bridge (see `UNPROXYABLE_UTILITIES`). Exporting an inert constructor avoids
 * dragging in-memory vector kernels into Hermes while keeping `buildUtilities` crash-free.
 */
class SimpleVectorService {}

module.exports = {
  SimpleVectorService,
};
