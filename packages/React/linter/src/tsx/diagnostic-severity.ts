import type { TsxDiagnostic, TsxDiagnosticSeverity, TsxTypeCheckExtensions } from './types';

/** "Property 'X' does not exist on type 'Y'" (TS2339) and its "Did you mean" twin (TS2551). */
const MISSING_PROPERTY_CODES = new Set<number>([2339, 2551]);
const MISSING_PROPERTY_PATTERN = /^Property '([^']+)' does not exist on type '([^']+)'/;

/** "'x' is possibly 'undefined'" (TS18048) and "Object is possibly 'undefined'" (TS2532). */
const POSSIBLY_UNDEFINED_CODES = new Set<number>([18048, 2532]);

/** `utilities.ai` / `utilities.search` are optional host services, not component errors. */
const OPTIONAL_UTILITY_PATTERN = /(^|\.)(ai|search)$/;

/** Inputs to {@link AssignTsxDiagnosticSeverity} that come from the generated contract. */
export interface TsxSeverityContext {
  /** Fields known to entity metadata but not declared on the spec, by row interface name. */
  UndeclaredEntityFields: Readonly<Record<string, readonly string[]>>;
}

function isUndeclaredRealField(diagnostic: TsxDiagnostic, context: TsxSeverityContext): boolean {
  if (!MISSING_PROPERTY_CODES.has(diagnostic.code)) {
    return false;
  }
  const match = MISSING_PROPERTY_PATTERN.exec(diagnostic.message);
  if (!match) {
    return false;
  }
  const [, fieldName, typeName] = match;
  // A RunView with `Fields` narrows rows to `Pick<EntityRow_X, ...>`; the row interface is inside.
  const interfaceName = /^(?:Pick<)?([A-Za-z0-9_$]+)/.exec(typeName)?.[1] ?? typeName;
  return context.UndeclaredEntityFields[interfaceName]?.includes(fieldName) === true;
}

function isOptionalUtilityAccess(diagnostic: TsxDiagnostic): boolean {
  return POSSIBLY_UNDEFINED_CODES.has(diagnostic.code)
    && diagnostic.sourceText !== undefined
    && OPTIONAL_UTILITY_PATTERN.test(diagnostic.sourceText.trim());
}

/**
 * Default severity for a diagnostic:
 * - an error inside the generated contract or an injected source is a generator/contract
 *   defect the component author cannot fix → `medium`, never blocking;
 * - a field that exists on the entity but is not declared on the spec → `medium`
 *   (matches the JSX linter's two-tier field rule);
 * - an unguarded `utilities.ai` / `utilities.search` (optional host services) → `medium`;
 * - everything else in the component file → `critical`.
 */
function defaultSeverity(diagnostic: TsxDiagnostic, context: TsxSeverityContext): TsxDiagnosticSeverity {
  if (diagnostic.category === 'contract') {
    return 'medium';
  }
  if (diagnostic.category === 'type' && (isUndeclaredRealField(diagnostic, context) || isOptionalUtilityAccess(diagnostic))) {
    return 'medium';
  }
  return 'critical';
}

/**
 * Assigns the tiered severity to each diagnostic, then applies the caller's
 * `severityOverride` and `diagnosticFilter` extension points, in that order.
 */
export function AssignTsxDiagnosticSeverity(
  diagnostics: readonly TsxDiagnostic[],
  context: TsxSeverityContext,
  extensions: TsxTypeCheckExtensions | undefined,
): TsxDiagnostic[] {
  const tiered = diagnostics.map((diagnostic) => {
    const severity = defaultSeverity(diagnostic, context);
    const withDefault: TsxDiagnostic = { ...diagnostic, severity };
    const override = extensions?.severityOverride?.(withDefault);
    return override ? { ...withDefault, severity: override } : withDefault;
  });
  const filter = extensions?.diagnosticFilter;
  return filter ? tiered.filter((diagnostic) => filter(diagnostic)) : tiered;
}
