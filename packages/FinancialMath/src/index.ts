export { AssertFiniteNumber, EnsureFiniteResult, FinancialMathError } from './errors.js';
export type { FinancialMathErrorCode } from './errors.js';

export {
  AddExact,
  AllocateExact,
  BuildAmortizationSchedule,
  DayCountFraction,
  ProrateExact,
  RoundDecimal,
  SubtractExact,
} from './decimal-money.js';
export type {
  AmortizationPeriodRow,
  AmortizationScheduleInput,
  AmortizationScheduleResult,
  DayCountConvention,
  DecimalInput,
  DecimalRoundingMode,
} from './decimal-money.js';

export {
  CalculateDcfValuation,
  Db,
  Ddb,
  Effect,
  Fv,
  Ipmt,
  Irr,
  Mirr,
  Nominal,
  Nper,
  Npv,
  Pmt,
  Ppmt,
  Pv,
  Rate,
  Sln,
  Xirr,
  Xnpv,
} from './tvm.js';
export type { DcfValuationInput, DcfValuationResult } from './tvm.js';

export {
  ConfidenceNorm,
  Correl,
  CovarianceP,
  ForecastLinear,
  Intercept,
  LognormDist,
  LognormInv,
  NormDist,
  NormInv,
  NormSDist,
  NormSInv,
  PercentileExc,
  PercentileInc,
  QuartileInc,
  Slope,
  StdevP,
  StdevS,
  VarP,
  VarS,
} from './statistics.js';

export {
  CholeskyDecompose,
  CreateMulberry32,
  CreateXoshiro128StarStar,
  RunCorrelatedMonteCarlo,
  RunTornadoSensitivity,
  SampleDistribution,
} from './monte-carlo.js';
export type {
  DistributionSpec,
  DistributionSummary,
  MonteCarloConfig,
  MonteCarloDriver,
  MonteCarloResult,
  SeededPrng,
  TornadoDriverImpact,
  TornadoSensitivityConfig,
  TornadoSensitivityResult,
} from './monte-carlo.js';
