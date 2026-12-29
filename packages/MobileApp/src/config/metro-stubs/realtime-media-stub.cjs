/**
 * Safe React Native / Hermes stub for `@memberjunction/ai-realtime-client/dist/media/*`.
 *
 * Browser display-capture / MSE / WebCodecs / DOM media controllers are unsupported in React Native.
 * `LiveKitRoomController` imports `RequestDisplayCapture` and `CapturedSurfaceOf` from this path,
 * so we export explicit, typed-shape safe fallbacks instead of an empty object.
 */

function GetDisplayCaptureSupport() {
  return {
    Display: false,
    ElementCapture: false,
    RegionCapture: false,
  };
}

async function RequestDisplayCapture() {
  return {
    Status: 'failed',
    Reason: 'unsupported',
    Message: 'Display capture is not supported in React Native.',
  };
}

function CapturedSurfaceOf() {
  return 'unknown';
}

module.exports = {
  GetDisplayCaptureSupport,
  RequestDisplayCapture,
  CapturedSurfaceOf,
};
