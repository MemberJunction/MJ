/**
 * Explicit unsupported stub for `acorn` in the React Native Hermes bundle.
 *
 * `@memberjunction/global`'s `SafeExpressionEvaluator` and `SafeTransformAstEvaluator` import
 * `parse` from `acorn`. Exporting a callable stub that throws a clear unsupported error avoids
 * `TypeError: parse is not a function` while keeping the JS parser out of the mobile bundle.
 */
function parse() {
  throw new Error('acorn.parse is not available in the React Native mobile bundle.');
}

module.exports = {
  parse,
};
