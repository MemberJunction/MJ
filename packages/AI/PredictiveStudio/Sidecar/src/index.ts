/**
 * @module @memberjunction/predictive-studio-sidecar
 *
 * Self-managing TypeScript wrapper for the Predictive Studio Python ML sidecar.
 * Spawns the bundled FastAPI microservice as a child process (managed mode) or
 * connects to a remote/containerized instance (remote mode), then exchanges the
 * `/trainer` + `/predict` + `/health` contract over HTTP.
 *
 * The request/response types are owned by `@memberjunction/predictive-studio-core`
 * and are re-exported by consumers from there — not from this package.
 */
export {
  MLSidecar,
  MonitorDriftResponseMalformedError,
  QuantRequestValidationError,
  SidecarError,
  TrainerResultMalformedError,
} from './ml-sidecar.js';
export type { MLSidecarOptions, SidecarHealthResponse, SidecarReadiness } from './ml-sidecar.js';
export type {
  QuantConstraintSlacks,
  QuantIntegralityKind,
  QuantOptimizeRequest,
  QuantOptimizeResponse,
  QuantOptimizeSense,
  QuantOptimizeStatus,
  QuantReverseStressDriver,
  QuantReverseStressDriverContribution,
  QuantReverseStressRequest,
  QuantReverseStressResponse,
  QuantSingleDriverBreakPoint,
  QuantSobolMarginal,
  QuantSobolRequest,
  QuantSobolResponse,
} from './quant-types.js';
