/**
 * @fileoverview Variable resolution service for the Testing Framework
 * @module @memberjunction/testing-engine
 */

import { SafeJSONParse } from '@memberjunction/global';
import {
  TestTypeVariablesSchema,
  TestVariablesConfig,
  TestSuiteVariablesConfig,
  TestVariableDefinition,
  TestVariableOverride,
  TestRunOptions,
  ResolvedTestVariables,
  TestVariableValue
} from '@memberjunction/testing-engine-base';

/**
 * Error thrown when variable resolution fails
 */
export class VariableResolutionError extends Error {
  constructor(
    message: string,
    public readonly variableName?: string,  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    public readonly reason?: 'missing_required' | 'invalid_type' | 'invalid_value' | 'parse_error'  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  ) {
    super(message);
    this.name = 'VariableResolutionError';
  }
}

/**
 * Result from resolving a single variable value
 */
interface SingleVariableResolution {
  value: TestVariableValue | undefined;
  source: 'run' | 'suite' | 'test' | 'type' | '';
}

/**
 * Service for resolving test variables through the inheritance hierarchy.
 *
 * Resolution order (highest to lowest priority):
 * 1. Run-level values (CLI flags, API params)
 * 2. Suite-level values (if running in a suite)
 * 3. Test-level defaults
 * 4. TestType defaults
 */
export class VariableResolver {
  /**
   * Resolve variables for a test execution.
   *
   * @param typeVariablesSchemaJson - JSON string from TestType.VariablesSchema
   * @param testVariablesJson - JSON string from Test.Variables (optional)
   * @param suiteVariablesJson - JSON string from TestSuite.Variables (optional)
   * @param runOptions - Runtime options containing user-provided variable values
   * @returns Resolved variables with values and sources
   * @throws VariableResolutionError if required variables are missing or values are invalid
   */
  ResolveVariables(
    typeVariablesSchemaJson: string | null,
    testVariablesJson: string | null,
    suiteVariablesJson: string | null,
    runOptions: TestRunOptions
  ): ResolvedTestVariables {
    // Parse schemas
    const typeSchema = this.ParseTypeSchema(typeVariablesSchemaJson);
    const testConfig = this.ParseTestConfig(testVariablesJson);
    const suiteConfig = this.ParseSuiteConfig(suiteVariablesJson);

    // When a TestType defines no VariablesSchema (e.g. Computer Use), still preserve
    // ad-hoc variables passed via test/suite config or CLI `--var` flags so drivers
    // that consume `resolvedVariables` (such as `{{baseUrl}}`) receive them directly.
    if (!typeSchema || typeSchema.variables.length === 0) {
      return this.resolveUnschematizedVariables(testConfig, suiteConfig, runOptions);
    }

    const values: Record<string, TestVariableValue> = {};
    const sources: Record<string, 'run' | 'suite' | 'test' | 'type'> = {};

    // Process each variable defined in the type schema
    for (const varDef of typeSchema.variables) {
      const testOverride = testConfig?.variables?.[varDef.name];

      // Check if test explicitly marks this variable as not exposed
      if (testOverride && testOverride.exposed === false) {
        continue; // Variable not exposed by this test, skip it
      }

      // Resolve the value through the priority hierarchy
      const resolved = this.resolveValue(varDef, testOverride, suiteConfig, runOptions);

      if (resolved.value !== undefined) {
        values[varDef.name] = resolved.value;
        sources[varDef.name] = resolved.source as 'run' | 'suite' | 'test' | 'type';
      } else if (varDef.required) {
        throw new VariableResolutionError(
          `Required variable '${varDef.name}' has no value. ` +
          `Provide a value via --var ${varDef.name}=<value> or set a default.`,
          varDef.name,
          'missing_required'
        );
      }
    }

    return { values, sources };
  }

  /**
   * Resolve ad-hoc variables when a TestType has no VariablesSchema.
   * Priority (highest to lowest): runOptions.variables → suiteConfig.variables → testConfig.variables.
   */
  private resolveUnschematizedVariables(
    testConfig: TestVariablesConfig | null,
    suiteConfig: TestSuiteVariablesConfig | null,
    runOptions: TestRunOptions
  ): ResolvedTestVariables {
    const values: Record<string, TestVariableValue> = {};
    const sources: Record<string, 'run' | 'suite' | 'test' | 'type'> = {};

    if (testConfig?.variables) {
      for (const [name, override] of Object.entries(testConfig.variables)) {
        if (override && override.exposed !== false && override.defaultValue !== undefined) {
          values[name] = override.defaultValue as TestVariableValue;
          sources[name] = 'test';
        }
      }
    }

    if (suiteConfig?.variables) {
      for (const [name, value] of Object.entries(suiteConfig.variables)) {
        if (value !== undefined) {
          values[name] = value as TestVariableValue;
          sources[name] = 'suite';
        }
      }
    }

    if (runOptions.variables) {
      for (const [name, value] of Object.entries(runOptions.variables)) {
        if (value !== undefined) {
          values[name] = value as TestVariableValue;
          sources[name] = 'run';
        }
      }
    }

    return { values, sources };
  }

  /** @deprecated Use {@link ResolveVariables}. */
  resolveVariables(
    typeVariablesSchemaJson: string | null,
    testVariablesJson: string | null,
    suiteVariablesJson: string | null,
    runOptions: TestRunOptions
  ): ResolvedTestVariables {
    return this.ResolveVariables(typeVariablesSchemaJson, testVariablesJson, suiteVariablesJson, runOptions);
  }

  /**
   * Parse the TestType.VariablesSchema JSON
   */
  ParseTypeSchema(json: string | null): TestTypeVariablesSchema | null {
    if (!json) {
      return null;
    }

    const parsed = SafeJSONParse<TestTypeVariablesSchema>(json);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    // Validate schema version
    if (parsed.schemaVersion !== '1.0') {
      throw new VariableResolutionError(
        `Unsupported variables schema version: ${parsed.schemaVersion}. Expected '1.0'.`,
        undefined,
        'parse_error'
      );
    }

    return parsed;
  }

  /** @deprecated Use {@link ParseTypeSchema}. */
  parseTypeSchema(json: string | null): TestTypeVariablesSchema | null {
    return this.ParseTypeSchema(json);
  }

  /**
   * Parse the Test.Variables JSON
   */
  ParseTestConfig(json: string | null): TestVariablesConfig | null {
    if (!json) {
      return null;
    }

    const parsed = SafeJSONParse(json);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    return parsed as TestVariablesConfig;
  }

  /** @deprecated Use {@link ParseTestConfig}. */
  parseTestConfig(json: string | null): TestVariablesConfig | null {
    return this.ParseTestConfig(json);
  }

  /**
   * Parse the TestSuite.Variables JSON
   */
  ParseSuiteConfig(json: string | null): TestSuiteVariablesConfig | null {
    if (!json) {
      return null;
    }

    const parsed = SafeJSONParse(json);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    return parsed as TestSuiteVariablesConfig;
  }

  /** @deprecated Use {@link ParseSuiteConfig}. */
  parseSuiteConfig(json: string | null): TestSuiteVariablesConfig | null {
    return this.ParseSuiteConfig(json);
  }

  /**
   * Resolve a single variable value through the priority hierarchy.
   *
   * Priority order:
   * 1. If locked at test level, use test/type default (no override allowed)
   * 2. Run-level value
   * 3. Suite-level value
   * 4. Test-level default
   * 5. Type-level default
   */
  private resolveValue(
    varDef: TestVariableDefinition,
    testOverride: TestVariableOverride | undefined,
    suiteConfig: TestSuiteVariablesConfig | null,
    runOptions: TestRunOptions
  ): SingleVariableResolution {
    // If variable is locked at test level, use test default (or type default)
    if (testOverride?.locked) {
      const value = testOverride.defaultValue ?? varDef.defaultValue;
      return {
        value: value as TestVariableValue | undefined,
        source: testOverride.defaultValue !== undefined ? 'test' : 'type'
      };
    }

    // Priority 1: Run-level value
    if (runOptions.variables?.[varDef.name] !== undefined) {
      const value = runOptions.variables[varDef.name];
      this.ValidateValue(varDef, testOverride, value, 'run');
      return { value: value as TestVariableValue, source: 'run' };
    }

    // Priority 2: Suite-level value
    if (suiteConfig?.variables?.[varDef.name] !== undefined) {
      const value = suiteConfig.variables[varDef.name];
      this.ValidateValue(varDef, testOverride, value, 'suite');
      return { value: value as TestVariableValue, source: 'suite' };
    }

    // Priority 3: Test-level default
    if (testOverride?.defaultValue !== undefined) {
      return { value: testOverride.defaultValue as TestVariableValue, source: 'test' };
    }

    // Priority 4: Type-level default
    if (varDef.defaultValue !== undefined) {
      return { value: varDef.defaultValue as TestVariableValue, source: 'type' };
    }

    return { value: undefined, source: '' };
  }

  /**
   * Validate a variable value against its definition.
   */
  ValidateValue(
    varDef: TestVariableDefinition,
    testOverride: TestVariableOverride | undefined,
    value: unknown,
    source: string
  ): void {
    // Type validation
    this.ValidateDataType(varDef, value);

    // Check against possible values (static source)
    if (varDef.valueSource === 'static' && varDef.possibleValues && varDef.possibleValues.length > 0) {
      // Get allowed values (test-restricted or all from type)
      const allowedValues = testOverride?.restrictedValues
        ?? varDef.possibleValues.map(pv => pv.value);

      if (!allowedValues.includes(value as string | number | boolean)) {
        throw new VariableResolutionError(
          `Variable '${varDef.name}' value '${value}' (from ${source}) is not in allowed values: [${allowedValues.join(', ')}]`,
          varDef.name,
          'invalid_value'
        );
      }
    }
  }

  /** @deprecated Use {@link ValidateValue}. */
  validateValue(
    varDef: TestVariableDefinition,
    testOverride: TestVariableOverride | undefined,
    value: unknown,
    source: string
  ): void {
    return this.ValidateValue(varDef, testOverride, value, source);
  }

  /**
   * Validate value matches the expected data type.
   */
  ValidateDataType(varDef: TestVariableDefinition, value: unknown): void {
    const actualType = typeof value;

    switch (varDef.dataType) {
      case 'string':
        if (actualType !== 'string') {
          throw new VariableResolutionError(
            `Variable '${varDef.name}' expected type 'string' but got '${actualType}'`,
            varDef.name,
            'invalid_type'
          );
        }
        break;

      case 'number':
        if (actualType !== 'number' || isNaN(value as number)) {
          throw new VariableResolutionError(
            `Variable '${varDef.name}' expected type 'number' but got '${actualType}'`,
            varDef.name,
            'invalid_type'
          );
        }
        break;

      case 'boolean':
        if (actualType !== 'boolean') {
          throw new VariableResolutionError(
            `Variable '${varDef.name}' expected type 'boolean' but got '${actualType}'`,
            varDef.name,
            'invalid_type'
          );
        }
        break;

      case 'date':
        // Date can be a string (ISO format) or Date object
        if (!(value instanceof Date) && (actualType !== 'string' || isNaN(Date.parse(value as string)))) {
          throw new VariableResolutionError(
            `Variable '${varDef.name}' expected type 'date' but got '${actualType}'`,
            varDef.name,
            'invalid_type'
          );
        }
        break;
    }
  }

  /** @deprecated Use {@link ValidateDataType}. */
  validateDataType(varDef: TestVariableDefinition, value: unknown): void {
    return this.ValidateDataType(varDef, value);
  }

  /**
   * Get available variables for a test (combines type and test configuration).
   * Useful for CLI help and variable listing.
   */
  GetAvailableVariables(
    typeVariablesSchemaJson: string | null,
    testVariablesJson: string | null
  ): TestVariableDefinition[] {
    const typeSchema = this.ParseTypeSchema(typeVariablesSchemaJson);
    const testConfig = this.ParseTestConfig(testVariablesJson);

    if (!typeSchema) {
      return [];
    }

    // Filter to only exposed variables and apply test-level overrides
    return typeSchema.variables
      .filter(varDef => {
        const testOverride = testConfig?.variables?.[varDef.name];
        // Include if no override or explicitly exposed
        return !testOverride || testOverride.exposed !== false;
      })
      .map(varDef => {
        const testOverride = testConfig?.variables?.[varDef.name];

        // Apply test-level overrides to the definition
        if (testOverride) {
          return {
            ...varDef,
            defaultValue: testOverride.defaultValue ?? varDef.defaultValue,
            // Restrict possible values if specified
            possibleValues: testOverride.restrictedValues
              ? varDef.possibleValues?.filter(pv => testOverride.restrictedValues!.includes(pv.value))
              : varDef.possibleValues
          };
        }

        return varDef;
      });
  }

  /** @deprecated Use {@link GetAvailableVariables}. */
  getAvailableVariables(
    typeVariablesSchemaJson: string | null,
    testVariablesJson: string | null
  ): TestVariableDefinition[] {
    return this.GetAvailableVariables(typeVariablesSchemaJson, testVariablesJson);
  }

  /**
   * Parse a variable value from a CLI string.
   * Converts string input to appropriate type based on variable definition.
   */
  ParseCliValue(
    varDef: TestVariableDefinition,
    cliValue: string
  ): TestVariableValue {
    switch (varDef.dataType) {
      case 'string':
        return cliValue;

      case 'number': {
        const num = parseFloat(cliValue);
        if (isNaN(num)) {
          throw new VariableResolutionError(
            `Cannot parse '${cliValue}' as number for variable '${varDef.name}'`,
            varDef.name,
            'invalid_type'
          );
        }
        return num;
      }

      case 'boolean': {
        const lower = cliValue.toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') {
          return true;
        }
        if (lower === 'false' || lower === '0' || lower === 'no') {
          return false;
        }
        throw new VariableResolutionError(
          `Cannot parse '${cliValue}' as boolean for variable '${varDef.name}'. Use true/false, 1/0, or yes/no.`,
          varDef.name,
          'invalid_type'
        );
      }

      case 'date': {
        const date = new Date(cliValue);
        if (isNaN(date.getTime())) {
          throw new VariableResolutionError(
            `Cannot parse '${cliValue}' as date for variable '${varDef.name}'`,
            varDef.name,
            'invalid_type'
          );
        }
        return date;
      }

      default:
        return cliValue;
    }
  }

  /** @deprecated Use {@link ParseCliValue}. */
  parseCliValue(
    varDef: TestVariableDefinition,
    cliValue: string
  ): TestVariableValue {
    return this.ParseCliValue(varDef, cliValue);
  }

  /**
   * Parse CLI variable arguments (name=value format) into a variables object.
   * If type schema is provided, values are converted to appropriate types.
   */
  ParseCliVariables(
    cliArgs: string[],
    typeVariablesSchemaJson?: string | null
  ): Record<string, TestVariableValue> {
    const typeSchema = typeVariablesSchemaJson ? this.ParseTypeSchema(typeVariablesSchemaJson) : null;
    const result: Record<string, TestVariableValue> = {};

    for (const arg of cliArgs) {
      const eqIndex = arg.indexOf('=');
      if (eqIndex === -1) {
        throw new VariableResolutionError(
          `Invalid variable format: '${arg}'. Expected format: name=value`,
          undefined,
          'parse_error'
        );
      }

      const name = arg.substring(0, eqIndex);
      const valueStr = arg.substring(eqIndex + 1);

      // Find variable definition for type conversion
      const varDef = typeSchema?.variables.find(v => v.name === name);

      if (varDef) {
        result[name] = this.ParseCliValue(varDef, valueStr);
      } else {
        // No type info, keep as string
        result[name] = valueStr;
      }
    }

    return result;
  }

  /** @deprecated Use {@link ParseCliVariables}. */
  parseCliVariables(
    cliArgs: string[],
    typeVariablesSchemaJson?: string | null
  ): Record<string, TestVariableValue> {
    return this.ParseCliVariables(cliArgs, typeVariablesSchemaJson);
  }
}

/** Matches variable names that typically carry credentials/secrets and must not be stored in plaintext DB columns. */
const SECRET_VARIABLE_NAME_RE = /password|passwd|secret|token|apikey|api_key|credential/i;

/**
 * Return a shallow copy of `values` with secret-shaped keys (e.g. `authPassword`,
 * `apiKey`, `accessToken`) replaced with `'[REDACTED]'` for safe persistence in
 * `TestRun.ResolvedVariables`, `TestSuiteRun.ResolvedVariables`, console logs,
 * and JSON result reports. The original in-memory map passed to test drivers is
 * never mutated.
 */
export function RedactSecretVariables<T extends Record<string, unknown>>(values: T): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    sanitized[key] = SECRET_VARIABLE_NAME_RE.test(key) ? '[REDACTED]' : value;
  }
  return sanitized;
}

/**
 * Return a shallow copy of a `ResolvedTestVariables` payload with secret-shaped
 * keys in `values` replaced with `'[REDACTED]'`. Does not mutate the input.
 */
export function RedactResolvedVariables(resolved: ResolvedTestVariables): ResolvedTestVariables {
  const values: Record<string, TestVariableValue> = {};
  for (const [key, value] of Object.entries(resolved.values)) {
    values[key] = SECRET_VARIABLE_NAME_RE.test(key) ? '[REDACTED]' : value;
  }
  return {
    ...resolved,
    values,
  };
}
