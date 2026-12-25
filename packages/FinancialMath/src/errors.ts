/**
 * Excel-compatible error codes emitted by `@memberjunction/financial-math`.
 */
export type FinancialMathErrorCode = '#NUM!' | '#DIV/0!' | '#VALUE!';

/**
 * Typed domain error carrying an Excel-compatible error code so callers such as
 * `SpreadsheetEngine` can propagate exact error values without leaking `NaN` or `Infinity`.
 */
export class FinancialMathError extends Error {
  /** Excel-compatible error code. */
  public readonly Code: FinancialMathErrorCode;

  constructor(code: FinancialMathErrorCode, message: string) {
    super(message);
    this.name = 'FinancialMathError';
    this.Code = code;
  }
}

/**
 * Validate that a numeric argument is finite, throwing `#NUM!` otherwise.
 */
export function AssertFiniteNumber(value: number, label: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new FinancialMathError('#VALUE!', `${label} must be a valid number.`);
  }
  if (!Number.isFinite(value)) {
    throw new FinancialMathError('#NUM!', `${label} must be finite.`);
  }
  return value;
}

/**
 * Normalize `-0` to `0` and reject non-finite numeric outputs with `#NUM!`.
 */
export function EnsureFiniteResult(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new FinancialMathError('#NUM!', `${label} produced a non-finite result.`);
  }
  return value === 0 ? 0 : value;
}
