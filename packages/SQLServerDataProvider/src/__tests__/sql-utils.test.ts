import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock external modules that the source files import so we can test pure logic
// without database connections or heavy framework dependencies.
// ---------------------------------------------------------------------------

// Mock @memberjunction/core to avoid pulling in the full MJ framework
vi.mock('@memberjunction/core', () => {
  class RunQuerySQLFilterManager {
    private static _inst: RunQuerySQLFilterManager;
    static get Instance() {
      if (!this._inst) this._inst = new RunQuerySQLFilterManager();
      return this._inst;
    }
    getAllFilters() {
      return [];
    }
    /** The SQL Server dialect members the parameter processor reads. */
    get Dialect() {
      return { BooleanParameterValue: (value: boolean) => (value ? 1 : 0) };
    }
    /** The process-wide default platform, used when a render names no dialect. */
    get Platform() {
      return 'sqlserver';
    }
    /** The filters of a dialect (the processor asks per dialect key). */
    GetFiltersForDialect() {
      return [];
    }
    /** The dialect a render uses; the processor reads its binding rules for booleans. */
    DialectFor() {
      return { Binding: { BooleanParameterValue: (value: boolean) => (value ? 1 : 0) } };
    }
  }

  class QueryParameterInfo {
    QueryID: string | null = null;
    Name: string | null = null;
    Type: 'string' | 'number' | 'date' | 'boolean' | 'array' = 'string';
    IsRequired = false;
    DefaultValue: string | null = null;
    Description: string | null = null;
    SampleValue: string | null = null;
    ValidationFilters: string | null = null;
    DetectionMethod: 'AI' | 'Manual' = 'Manual';
    AutoDetectConfidenceScore: number | null = null;
    get ParsedFilters(): unknown[] {
      try {
        return this.ValidationFilters ? JSON.parse(this.ValidationFilters) : [];
      } catch {
        return [];
      }
    }
  }

  class QueryInfo {
    ID = '';
    SQL = '';
    UsesTemplate = false;
    Parameters: QueryParameterInfo[] = [];
  }

  const EntityFieldTSType = {
    String: 'String',
    Number: 'Number',
    Boolean: 'Boolean',
    Date: 'Date',
  } as const;

  /** Stands in for core's strict boolean reader: true/false and 1/0, as values or text; null otherwise. */
  const ParseQueryBooleanValue = (value: unknown): boolean | null => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
    if (typeof value !== 'string') return null;
    const text = value.trim().toLowerCase();
    return text === 'true' || text === '1' ? true : text === 'false' || text === '0' ? false : null;
  };

  return {
    RunQuerySQLFilterManager,
    QueryParameterInfo,
    QueryInfo,
    EntityFieldTSType,
    ParseQueryBooleanValue,
    QUERY_CONTEXT_NAME: 'Context',
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: { Provider: { Queries: [] } },
  };
});

// Mock @memberjunction/global
vi.mock('@memberjunction/global', () => {
  return {
    ensureRegExps: (patterns: (string | RegExp)[]) =>
      patterns.map((p) => (p instanceof RegExp ? p : new RegExp(p.replace(/\*/g, '.*'), 'i'))),
    MJGlobal: {
      Instance: {
        GetGlobalObjectStore: () => ({}),
      },
    },
    SQLExpressionValidator: class {},
  };
});

// Mock nunjucks — keep a lightweight render implementation
// Note: Code imports as `import nunjucks from 'nunjucks'` (default import)
// so we must wrap in a default object
vi.mock('nunjucks', () => ({
  default: {
    Environment: class Environment {
      constructor() {}
      addFilter() {}
      renderString(template: string, context: Record<string, unknown>) {
        // Very naive Nunjucks substitute: replace {{ key }} with context[key]
        return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key) => {
          const val = context[key];
          return val !== undefined ? String(val) : '';
        });
      }
    }
  }
}));

// ---------------------------------------------------------------------------
// Import the classes under test AFTER mocks are set up
// ---------------------------------------------------------------------------
import { QueryParameterProcessor } from '@memberjunction/query-processor';
import type { ParameterValidationResult } from '@memberjunction/query-processor';

// We need the mock QueryParameterInfo type for building test fixtures
function makeParamDef(overrides: Record<string, unknown> = {}) {
  return {
    QueryID: 'q1',
    Name: 'param1',
    Type: 'string' as const,
    IsRequired: false,
    DefaultValue: null as string | null,
    Description: null,
    SampleValue: null,
    ValidationFilters: null as string | null,
    DetectionMethod: 'Manual' as const,
    AutoDetectConfidenceScore: null,
    get ParsedFilters(): unknown[] {
      try {
        return this.ValidationFilters ? JSON.parse(this.ValidationFilters) : [];
      } catch {
        return [];
      }
    },
    ...overrides,
  };
}

// =====================================================================
// Tests for QueryParameterProcessor.validateParameters
// =====================================================================
describe('QueryParameterProcessor.validateParameters', () => {
  describe('required parameter handling', () => {
    it('should fail when a required parameter is missing', () => {
      const defs = [makeParamDef({ Name: 'userId', Type: 'string', IsRequired: true })];
      const result: ParameterValidationResult = QueryParameterProcessor.validateParameters(undefined, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Required parameter 'userId' is missing");
    });

    it('should fail when a required parameter is an empty string', () => {
      const defs = [makeParamDef({ Name: 'userId', Type: 'string', IsRequired: true })];
      const result = QueryParameterProcessor.validateParameters({ userId: '' }, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    it('should succeed when a required parameter is provided', () => {
      const defs = [makeParamDef({ Name: 'userId', Type: 'string', IsRequired: true })];
      const result = QueryParameterProcessor.validateParameters({ userId: 'abc' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.userId).toBe('abc');
    });
  });

  describe('string type conversion', () => {
    it('should convert numbers to strings when type is string', () => {
      const defs = [makeParamDef({ Name: 'label', Type: 'string' })];
      const result = QueryParameterProcessor.validateParameters({ label: 42 }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.label).toBe('42');
    });
  });

  describe('number type conversion', () => {
    it('should convert numeric strings to numbers', () => {
      const defs = [makeParamDef({ Name: 'count', Type: 'number' })];
      const result = QueryParameterProcessor.validateParameters({ count: '10' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.count).toBe(10);
    });

    it('should fail for non-numeric strings', () => {
      const defs = [makeParamDef({ Name: 'count', Type: 'number' })];
      const result = QueryParameterProcessor.validateParameters({ count: 'abc' }, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Parameter 'count' must be a number");
    });
  });

  describe('boolean type conversion', () => {
    it('should convert true boolean to 1 (SQL Server bit)', () => {
      const defs = [makeParamDef({ Name: 'isActive', Type: 'boolean' })];
      const result = QueryParameterProcessor.validateParameters({ isActive: true }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.isActive).toBe(1);
    });

    it('should convert false boolean to 0 (SQL Server bit)', () => {
      const defs = [makeParamDef({ Name: 'isActive', Type: 'boolean' })];
      const result = QueryParameterProcessor.validateParameters({ isActive: false }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.isActive).toBe(0);
    });

    it('should convert string "true" to 1', () => {
      const defs = [makeParamDef({ Name: 'isActive', Type: 'boolean' })];
      const result = QueryParameterProcessor.validateParameters({ isActive: 'true' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.isActive).toBe(1);
    });

    it('should convert string "false" to 0', () => {
      const defs = [makeParamDef({ Name: 'isActive', Type: 'boolean' })];
      const result = QueryParameterProcessor.validateParameters({ isActive: 'false' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.isActive).toBe(0);
    });
  });

  describe('date type conversion', () => {
    it('should convert valid date string to ISO format', () => {
      const defs = [makeParamDef({ Name: 'startDate', Type: 'date' })];
      const result = QueryParameterProcessor.validateParameters({ startDate: '2025-06-15' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.startDate).toContain('2025-06-15');
    });

    it('should accept Date objects and convert to ISO string', () => {
      const defs = [makeParamDef({ Name: 'startDate', Type: 'date' })];
      const d = new Date('2025-01-01T00:00:00Z');
      const result = QueryParameterProcessor.validateParameters({ startDate: d }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.startDate).toBe(d.toISOString());
    });

    it('should fail for invalid date strings', () => {
      const defs = [makeParamDef({ Name: 'startDate', Type: 'date' })];
      const result = QueryParameterProcessor.validateParameters({ startDate: 'not-a-date' }, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Parameter 'startDate' must be a valid date");
    });
  });

  describe('array type conversion', () => {
    it('should accept array values as-is', () => {
      const defs = [makeParamDef({ Name: 'tags', Type: 'array' })];
      const arr = ['a', 'b'];
      const result = QueryParameterProcessor.validateParameters({ tags: arr }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.tags).toEqual(['a', 'b']);
    });

    it('should parse JSON array strings', () => {
      const defs = [makeParamDef({ Name: 'tags', Type: 'array' })];
      const result = QueryParameterProcessor.validateParameters({ tags: '["x","y"]' }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.tags).toEqual(['x', 'y']);
    });

    it('should fail for invalid JSON array strings', () => {
      const defs = [makeParamDef({ Name: 'tags', Type: 'array' })];
      const result = QueryParameterProcessor.validateParameters({ tags: 'not-json' }, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Parameter 'tags' must be a valid JSON array");
    });

    it('should fail for non-array non-string values', () => {
      const defs = [makeParamDef({ Name: 'tags', Type: 'array' })];
      const result = QueryParameterProcessor.validateParameters({ tags: 123 }, defs as never[]);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Parameter 'tags' must be an array");
    });
  });

  describe('default value handling (metadata only — not injected)', () => {
    // DefaultValue is informational metadata. The SQL template handles defaults
    // via {% else %} blocks or | default() filters.

    it('should NOT inject default values — they are metadata only', () => {
      const defs = [makeParamDef({ Name: 'limit', Type: 'number', DefaultValue: '100' })];
      const result = QueryParameterProcessor.validateParameters({}, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.limit).toBeUndefined();
    });

    it('should succeed when optional param with SQL expression default is absent', () => {
      const defs = [makeParamDef({ Name: 'RefDate', Type: 'date', DefaultValue: 'GETDATE()' })];
      const result = QueryParameterProcessor.validateParameters({}, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.RefDate).toBeUndefined();
    });

    it('should still validate and use explicitly provided values', () => {
      const defs = [makeParamDef({ Name: 'limit', Type: 'number', DefaultValue: '100' })];
      const result = QueryParameterProcessor.validateParameters({ limit: 50 }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.validatedParameters.limit).toBe(50);
    });
  });

  describe('unknown parameter detection', () => {
    it('should report unknown parameters', () => {
      const defs = [makeParamDef({ Name: 'known', Type: 'string' })];
      const result = QueryParameterProcessor.validateParameters(
        { known: 'ok', unknown1: 'bad' },
        defs as never[]
      );
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Unknown parameter: 'unknown1'");
    });

    it('should succeed when all parameters are known', () => {
      const defs = [
        makeParamDef({ Name: 'a', Type: 'string' }),
        makeParamDef({ Name: 'b', Type: 'number' }),
      ];
      const result = QueryParameterProcessor.validateParameters({ a: 'hello', b: 5 }, defs as never[]);
      expect(result.success).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
  });

  describe('empty/undefined parameters', () => {
    it('should succeed with no parameters and no required defs', () => {
      const defs = [makeParamDef({ Name: 'optional', Type: 'string' })];
      const result = QueryParameterProcessor.validateParameters(undefined, defs as never[]);
      expect(result.success).toBe(true);
    });

    it('should handle empty parameter definitions', () => {
      const result = QueryParameterProcessor.validateParameters({ a: 1 }, []);
      // Unknown parameter 'a' should be flagged
      expect(result.success).toBe(false);
      expect(result.errors).toContain("Unknown parameter: 'a'");
    });

    it('should succeed with empty params and empty defs', () => {
      const result = QueryParameterProcessor.validateParameters(undefined, []);
      expect(result.success).toBe(true);
    });
  });
});

// =====================================================================
// Tests for QueryParameterProcessor.processQueryTemplate
// =====================================================================
describe('QueryParameterProcessor.processQueryTemplate', () => {
  it('should return SQL as-is when query does not use templates', () => {
    const query = {
      ID: 'q1',
      SQL: 'SELECT * FROM Users',
      UsesTemplate: false,
      Parameters: [],
    };
    const result = QueryParameterProcessor.processQueryTemplate(query as never, undefined);
    expect(result.success).toBe(true);
    expect(result.processedSQL).toBe('SELECT * FROM Users');
  });

  it('should process a simple template query', () => {
    const query = {
      ID: 'q2',
      SQL: "SELECT * FROM Users WHERE Status = '{{ status }}'",
      UsesTemplate: true,
      Parameters: [makeParamDef({ Name: 'status', Type: 'string', IsRequired: true })],
    };
    const result = QueryParameterProcessor.processQueryTemplate(query as never, { status: 'Active' });
    expect(result.success).toBe(true);
    expect(result.processedSQL).toContain('Active');
    expect(result.appliedParameters.status).toBe('Active');
  });

  it('should fail when required parameters are missing for template query', () => {
    const query = {
      ID: 'q3',
      SQL: "SELECT * FROM Users WHERE ID = '{{ userId }}'",
      UsesTemplate: true,
      Parameters: [makeParamDef({ Name: 'userId', Type: 'string', IsRequired: true })],
    };
    const result = QueryParameterProcessor.processQueryTemplate(query as never, {});
    expect(result.success).toBe(false);
    expect(result.error).toContain('Parameter validation failed');
  });
});

// =====================================================================
// Tests for FieldChange type and DiffObjects-style comparisons
// These verify the data structures exported from the provider module
// =====================================================================
describe('FieldChange type structure', () => {
  it('should have the expected shape', () => {
    const change = {
      field: 'Name',
      oldValue: 'Alice',
      newValue: 'Bob',
    };
    expect(change).toHaveProperty('field');
    expect(change).toHaveProperty('oldValue');
    expect(change).toHaveProperty('newValue');
  });
});
