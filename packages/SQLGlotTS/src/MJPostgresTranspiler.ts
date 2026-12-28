import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** One statement the MJ dialect refused to emit — a reported conversion gap. */
export interface MJUnhandledStatement {
  /** What the dialect saw (e.g. 'Command', 'Declare'). */
  kind: string;
  /** The offending T-SQL (possibly truncated by the dialect). */
  snippet: string;
}

/** Result of transpiling MemberJunction T-SQL to PostgreSQL via the MJ dialect. */
export interface MJPostgresTranspileResult {
  /** The emitted PostgreSQL statements, in order. */
  sql: string[];
  /** Statements the dialect refused to emit — never silently dropped. */
  unhandled: MJUnhandledStatement[];
  /**
   * Statements the dialect INTENTIONALLY discarded (batch-control noise, an actionless ALTER,
   * a swallowed routine `END`, …) — accounted, not vanished. Lets a consumer distinguish an
   * all-dropped empty output from true content loss (issue #3252 1d/reconciliation).
   */
  dropped?: MJUnhandledStatement[];
}

export interface MJPostgresTranspilerOptions {
  /**
   * Python interpreter to run the dialect with. Resolution order:
   * this option → `MJ_SQLGLOT_PYTHON` env var → `python3` on PATH.
   * The interpreter must have `sqlglot` installed (`pip install sqlglot`).
   */
  pythonPath?: string;
  /**
   * BIT/BOOLEAN columns declared OUTSIDE the SQL being transpiled (cross-file
   * registry, e.g. collected from the baselines), so seed INSERTs targeting those
   * tables get their 1/0 values coerced to TRUE/FALSE.
   */
  extraBitColumns?: readonly BitColumnRef[];
  /**
   * Non-BIT/non-BOOLEAN columns declared OUTSIDE the SQL being transpiled (e.g.
   * INT or NVARCHAR columns from earlier migrations), so subquery shadowing and cross-schema
   * same-name table/column lookups distinguish known non-BIT columns from unknown ones.
   */
  extraNonBitColumns?: readonly BitColumnRef[];
  /**
   * Known numeric non-BIT columns (INT, BIGINT, SMALLINT, TINYINT, DECIMAL, NUMERIC, FLOAT, MONEY)
   * declared OUTSIDE the SQL being transpiled, so `<> 0` coercion applies strictly to numeric
   * columns and never to text/date/UUID columns.
   */
  extraNumericColumns?: readonly BitColumnRef[];
  /**
   * Ordered original-case table column lists declared OUTSIDE the SQL being transpiled (M20),
   * enabling cross-file `SELECT *` expansion without shifting BIT/INT ordinals.
   */
  ExtraTableColumns?: readonly TableColumnOrderRef[];
  /**
   * Per-invocation timeout in ms. Resolution order:
   * this option → `MJ_SQLGLOT_TIMEOUT_MS` env var → `120000` (baselines are large).
   * Must be a positive finite integer.
   */
  timeoutMs?: number;
  /**
   * Target default schema (`--schema`), used by the AST dialect to canonicalize
   * `${flyway:defaultSchema}` and unqualified DML/DDL table references consistently (C1, H11).
   */
  defaultSchema?: string;
  /**
   * MJ core schema (`--core-schema`), used by the AST dialect to canonicalize `${mjSchema}` (H11).
   */
  coreSchema?: string;
}

/** Optional per-call schema context passed to `Transpile` / `CollectColumnDeltas`. */
export interface MJPostgresTranspileCallOptions {
  DefaultSchema?: string;
  CoreSchema?: string;
}

/**
 * One entry in the cross-file BIT/non-BIT column registry: a `[table, column]` pair or
 * schema-qualified `[table, column, schema]` triple, all LOWERCASED — the wire shape
 * the dialect emits from `--collect-bitcols` and reads back from `MJ_EXTRA_BIT_COLS_FILE`.
 */
export type BitColumnRef =
  | readonly [table: string, column: string]
  | readonly [table: string, column: string, schema: string];

/**
 * Ordered original-case column list for a table: `[table, columns]` or schema-qualified
 * `[table, columns, schema]`, passed via `MJ_EXTRA_TABLE_COLS_FILE` for cross-file `SELECT *`
 * expansion (M20).
 */
export type TableColumnOrderRef =
  | readonly [table: string, columns: readonly string[]]
  | readonly [table: string, columns: readonly string[], schema: string];

/**
 * One ordered DDL column-type mutation extracted by `--collect-col-deltas`, allowing callers
 * to build an incremental version-aware schema registry across migrations (handling CREATE TABLE,
 * ALTER TABLE ADD/ALTER/DROP COLUMN, and DROP TABLE in chronological migration order, preserving
 * original-case column names for ordered `SELECT *` expansion).
 */
export type SchemaColumnDelta =
  | readonly [op: 'bit' | 'numeric' | 'non_bit' | 'unknown_col' | 'drop_col', table: string, column: string, schema: string]
  | readonly [op: 'drop_table' | 'create_table' | 'invalidate_table_order', table: string, column: '', schema: string];

/**
 * Default per-invocation Python sqlglot timeout (2 minutes): sufficient for standard migration files
 * while bounding hung subprocesses; overridable via `options.timeoutMs`, `--transpile-timeout`, or
 * `MJ_SQLGLOT_TIMEOUT_MS` for large Open App migrations (#5363).
 */
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Resolve and validate the per-invocation timeout in milliseconds (#5363).
 * Precedence: `optionTimeoutMs` → `process.env.MJ_SQLGLOT_TIMEOUT_MS` → `120_000`.
 * Rejects non-positive, non-integer, NaN, or infinite values with a clear error naming the source.
 */
function resolveTimeoutMs(optionTimeoutMs: number | undefined): number {
  if (optionTimeoutMs !== undefined) {
    if (typeof optionTimeoutMs !== 'number' || !Number.isFinite(optionTimeoutMs) || !Number.isInteger(optionTimeoutMs) || optionTimeoutMs <= 0) {
      throw new Error(
        `MJPostgresTranspiler: invalid options.timeoutMs (${String(optionTimeoutMs)}). ` +
          'Must be a positive finite integer in milliseconds.',
      );
    }
    return optionTimeoutMs;
  }

  const rawEnv = process.env.MJ_SQLGLOT_TIMEOUT_MS;
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    const trimmed = rawEnv.trim();
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(
        `MJPostgresTranspiler: invalid MJ_SQLGLOT_TIMEOUT_MS (${JSON.stringify(rawEnv)}). ` +
          'Must be a positive finite integer in milliseconds.',
      );
    }
    return parsed;
  }

  return DEFAULT_TIMEOUT_MS;
}

/** Runtime narrow for a registry entry parsed from the dialect's JSON output. */
function isBitColumnRef(v: unknown): v is BitColumnRef {
  return (
    Array.isArray(v) &&
    (v.length === 2 || v.length === 3) &&
    typeof v[0] === 'string' &&
    typeof v[1] === 'string' &&
    (v.length === 2 || typeof v[2] === 'string')
  );
}

/** Runtime narrow for an ordered schema-delta entry parsed from `--collect-col-deltas`. */
function isSchemaColumnDelta(v: unknown): v is SchemaColumnDelta {
  if (!Array.isArray(v) || v.length !== 4) return false;
  const [op, tbl, col, schema] = v;
  return (
    (op === 'bit' ||
      op === 'numeric' ||
      op === 'non_bit' ||
      op === 'unknown_col' ||
      op === 'drop_col' ||
      op === 'drop_table' ||
      op === 'create_table' ||
      op === 'invalidate_table_order') &&
    typeof tbl === 'string' &&
    typeof col === 'string' &&
    typeof schema === 'string'
  );
}

/**
 * Resolve the MJ dialect script path.
 * When running from dist/ the path is ../src/python/mj_postgres.py
 * When running from src/ (e.g. vitest) the path is ./python/mj_postgres.py
 */
function resolveDialectPath(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'src', 'python', 'mj_postgres.py'), // from dist/
    path.resolve(__dirname, 'python', 'mj_postgres.py'),              // from src/ (vitest)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]; // fail at spawn time with a clear error
}

/**
 * One-shot transpiler for MemberJunction T-SQL → PostgreSQL via the MJ sqlglot
 * dialect (`mj_postgres.py`). Unlike `SqlGlotClient` (a long-lived FastAPI
 * microservice for generic dialect conversion), this invokes the dialect script
 * directly per call — deterministic, no server lifecycle, suited to CLI batch
 * conversion where each migration is transpiled exactly once.
 *
 * The dialect's contract: every input statement is either emitted as PostgreSQL
 * or reported in `unhandled` — never silently dropped.
 *
 * @example
 * ```ts
 * const transpiler = new MJPostgresTranspiler({ extraBitColumns: bitCols });
 * const result = await transpiler.transpile(keptTsql);
 * // result.sql → PG statements; result.unhandled → gaps to surface
 * ```
 */
export class MJPostgresTranspiler {
  private readonly pythonPath: string;
  private readonly dialectPath: string;
  private extraBitColumns: BitColumnRef[];
  private extraNonBitColumns: BitColumnRef[];
  private extraNumericColumns: BitColumnRef[];
  private extraTableColumns: TableColumnOrderRef[];
  private coreBitColumns: BitColumnRef[] = [];
  private readonly timeoutMs: number;
  private readonly defaultSchema: string | undefined;
  private readonly coreSchema: string | undefined;
  /** Lazily-written temp file holding the bit-col registry JSON. `undefined` = not yet computed, `null` = none. */
  private bitColsFile: string | null | undefined;
  /** Lazily-written temp file holding the non-bit-col registry JSON. */
  private nonBitColsFile: string | null | undefined;
  /** Lazily-written temp file holding the numeric-col registry JSON. */
  private numericColsFile: string | null | undefined;
  /** Lazily-written temp file holding the ordered table-columns registry JSON (M20). */
  private tableColsFile: string | null | undefined;
  /** Lazily-written temp file holding schema-qualified fallback core boolean columns (M30). */
  private coreBitColsFile: string | null | undefined;
  /** Single reusable private temp directory per transpiler instance (cleaned up once at process exit). */
  private tempDir: string | null = null;
  private exitCleanupRegistered = false;
  private snapshotCounter = 0;
  private activeSpawns = 0;
  private readonly staleFiles: string[] = [];

  constructor(options?: MJPostgresTranspilerOptions) {
    this.pythonPath = options?.pythonPath ?? process.env.MJ_SQLGLOT_PYTHON ?? 'python3';
    this.dialectPath = resolveDialectPath();
    this.extraBitColumns = [...(options?.extraBitColumns ?? [])];
    this.extraNonBitColumns = [...(options?.extraNonBitColumns ?? [])];
    this.extraNumericColumns = [...(options?.extraNumericColumns ?? [])];
    this.extraTableColumns = MJPostgresTranspiler.dedupTableCols(options?.ExtraTableColumns ?? []);
    this.timeoutMs = resolveTimeoutMs(options?.timeoutMs);
    this.defaultSchema = options?.defaultSchema;
    this.coreSchema = options?.coreSchema;
  }

  /** Effective per-invocation timeout in milliseconds. */
  public get TimeoutMs(): number {
    return this.timeoutMs;
  }

  private ensureTempDir(): string {
    if (this.tempDir !== null) return this.tempDir;
    // A single private directory (mode 0700) per instance avoids creating a new directory and
    // process-exit listener on every registry refresh across long migration chains.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mj-sqlglot-cols-'));
    this.tempDir = dir;
    if (!this.exitCleanupRegistered) {
      this.exitCleanupRegistered = true;
      process.once('exit', () => {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* best-effort cleanup */
        }
      });
    }
    return dir;
  }

  private retireSnapshotFile(file: string | null | undefined): void {
    if (!file) return;
    if (this.activeSpawns === 0) {
      try {
        unlinkSync(file);
      } catch {
        /* already removed */
      }
    } else {
      this.staleFiles.push(file);
    }
  }

  private flushStaleSnapshots(): void {
    if (this.activeSpawns > 0 || this.staleFiles.length === 0) return;
    while (this.staleFiles.length > 0) {
      const f = this.staleFiles.pop();
      if (!f) continue;
      try {
        unlinkSync(f);
      } catch {
        /* best-effort cleanup */
      }
    }
  }

  /**
   * Serialize a cross-file column registry to a temp file inside this instance's reusable
   * private temp directory and hand the dialect its PATH (never inline, avoiding OS `E2BIG`).
   */
  private writeJsonTempFile(payload: readonly unknown[], kind: string): string | null {
    if (payload.length === 0) return null;
    const dir = this.ensureTempDir();
    const file = path.join(dir, `${kind}-${++this.snapshotCounter}.json`);
    writeFileSync(file, JSON.stringify(payload), 'utf8');
    return file;
  }

  private getBitColsFile(): string | null {
    if (this.bitColsFile !== undefined) return this.bitColsFile;
    this.bitColsFile = this.writeJsonTempFile(this.extraBitColumns, 'bitcols');
    return this.bitColsFile;
  }

  private getNonBitColsFile(): string | null {
    if (this.nonBitColsFile !== undefined) return this.nonBitColsFile;
    this.nonBitColsFile = this.writeJsonTempFile(this.extraNonBitColumns, 'nonbitcols');
    return this.nonBitColsFile;
  }

  private getNumericColsFile(): string | null {
    if (this.numericColsFile !== undefined) return this.numericColsFile;
    this.numericColsFile = this.writeJsonTempFile(this.extraNumericColumns, 'numcols');
    return this.numericColsFile;
  }

  private getTableColsFile(): string | null {
    if (this.tableColsFile !== undefined) return this.tableColsFile;
    this.tableColsFile = this.writeJsonTempFile(this.extraTableColumns, 'tablecols');
    return this.tableColsFile;
  }

  private getCoreBitColsFile(): string | null {
    if (this.coreBitColsFile !== undefined) return this.coreBitColsFile;
    this.coreBitColsFile = this.writeJsonTempFile(this.coreBitColumns, 'corebitcols');
    return this.coreBitColsFile;
  }

  private static dedupCols(items: readonly BitColumnRef[]): BitColumnRef[] {
    const seen = new Map<string, BitColumnRef>();
    for (const c of items) {
      seen.set(`${c[0]}\u0000${c[1]}\u0000${c[2] ?? ''}`, c);
    }
    return [...seen.values()];
  }

  private static dedupTableCols(items: readonly TableColumnOrderRef[]): TableColumnOrderRef[] {
    const seen = new Map<string, TableColumnOrderRef>();
    for (const entry of items) {
      const table = entry[0].toLowerCase();
      const schema = (entry[2] ?? '').toLowerCase();
      const cols = [...entry[1]];
      seen.set(`${schema}\u0000${table}`, schema ? [table, cols, schema] : [table, cols]);
    }
    return [...seen.values()];
  }

  private static sameBitColList(a: readonly BitColumnRef[], b: readonly BitColumnRef[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || (a[i][2] ?? '') !== (b[i][2] ?? '')) {
        return false;
      }
    }
    return true;
  }

  /**
   * Seed schema-qualified fallback core boolean columns (M30). Applied at lowest precedence in
   * `mj_postgres.py` so explicit `extraNonBitColumns` / `extraNumericColumns` and in-file DDL
   * always win, while `INSERT INTO __mj.Entity(...) SELECT 1 UNION SELECT 0` and `SELECT DISTINCT 1`
   * coerce cleanly at the AST level even without an external core registry.
   */
  SetCoreBitColumns(columns: readonly BitColumnRef[]): void {
    const next = MJPostgresTranspiler.dedupCols(columns);
    if (MJPostgresTranspiler.sameBitColList(this.coreBitColumns, next)) {
      return;
    }
    this.coreBitColumns = next;
    this.retireSnapshotFile(this.coreBitColsFile);
    this.coreBitColsFile = undefined;
  }

  /**
   * Extend the cross-file BIT/BOOLEAN registry after construction.
   */
  AddExtraBitColumns(columns: readonly BitColumnRef[]): void {
    if (columns.length === 0) return;
    this.extraBitColumns = MJPostgresTranspiler.dedupCols([...this.extraBitColumns, ...columns]);
    this.retireSnapshotFile(this.bitColsFile);
    this.bitColsFile = undefined;
  }

  /** @deprecated Use {@link AddExtraBitColumns}. */
  addExtraBitColumns(columns: readonly BitColumnRef[]): void {
    return this.AddExtraBitColumns(columns);
  }

  /**
   * Replaces the cross-file BIT, non-BIT, numeric, and (optionally) ordered table-column
   * registries atomically — used by version-aware migration conversion and live-catalog bake
   * refreshes so stale/altered/dropped columns never linger across migrations.
   */
  SetExtraColumnTypes(
    bitColumns: readonly BitColumnRef[],
    nonBitColumns: readonly BitColumnRef[] = [],
    numericColumns: readonly BitColumnRef[] = [],
    tableColumns?: readonly TableColumnOrderRef[],
  ): void {
    this.extraBitColumns = MJPostgresTranspiler.dedupCols(bitColumns);
    this.extraNonBitColumns = MJPostgresTranspiler.dedupCols(nonBitColumns);
    this.extraNumericColumns = MJPostgresTranspiler.dedupCols(numericColumns);
    this.retireSnapshotFile(this.bitColsFile);
    this.retireSnapshotFile(this.nonBitColsFile);
    this.retireSnapshotFile(this.numericColsFile);
    this.bitColsFile = undefined;
    this.nonBitColsFile = undefined;
    this.numericColsFile = undefined;
    if (tableColumns !== undefined) {
      this.extraTableColumns = MJPostgresTranspiler.dedupTableCols(tableColumns);
      this.retireSnapshotFile(this.tableColsFile);
      this.tableColsFile = undefined;
    }
  }

  /**
   * Authoritatively replace all column type (and optional ordered table-column) entries belonging
   * to `schemas` (lowercased) with the live catalog snapshot while preserving entries from other schemas.
   */
  ReplaceSchemaColumnTypes(
    schemas: ReadonlySet<string>,
    bitColumns: readonly BitColumnRef[],
    nonBitColumns: readonly BitColumnRef[],
    numericColumns: readonly BitColumnRef[],
    tableColumns?: readonly TableColumnOrderRef[],
  ): void {
    const keepOther = (items: readonly BitColumnRef[]): BitColumnRef[] =>
      items.filter((c) => !schemas.has((c[2] ?? '').toLowerCase()));
    const nextTableCols =
      tableColumns !== undefined
        ? [
            ...this.extraTableColumns.filter((t) => !schemas.has((t[2] ?? '').toLowerCase())),
            ...tableColumns,
          ]
        : undefined;
    this.SetExtraColumnTypes(
      [...keepOther(this.extraBitColumns), ...bitColumns],
      [...keepOther(this.extraNonBitColumns), ...nonBitColumns],
      [...keepOther(this.extraNumericColumns), ...numericColumns],
      nextTableCols,
    );
  }

  /** Transpile T-SQL to PostgreSQL. Statements the dialect can't emit land in `unhandled`. */
  async Transpile(tsql: string, callOptions?: MJPostgresTranspileCallOptions): Promise<MJPostgresTranspileResult> {
    const stdout = await this.runDialect([], tsql, callOptions);
    const parsed = JSON.parse(stdout) as MJPostgresTranspileResult;
    if (!Array.isArray(parsed.sql) || !Array.isArray(parsed.unhandled)) {
      throw new Error(`MJPostgresTranspiler: unexpected dialect output shape: ${stdout.slice(0, 200)}`);
    }
    return parsed;
  }

  /** @deprecated Use {@link Transpile}. */
  async transpile(tsql: string, callOptions?: MJPostgresTranspileCallOptions): Promise<MJPostgresTranspileResult> {
    return this.Transpile(tsql, callOptions);
  }

  /**
   * Collect the BIT/BOOLEAN column registry (`Table.Column` pairs or schema-qualified triples)
   * declared in the given SQL — used to build the cross-file registry from baselines before
   * transpiling individual migrations.
   */
  async CollectBitColumns(sql: string, callOptions?: MJPostgresTranspileCallOptions): Promise<BitColumnRef[]> {
    const stdout = await this.runDialect(['--collect-bitcols'], sql, callOptions);
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed) || !parsed.every(isBitColumnRef)) {
      throw new Error(`MJPostgresTranspiler: unexpected --collect-bitcols output: ${stdout.slice(0, 200)}`);
    }
    return parsed;
  }

  /**
   * Collect ordered DDL column-type mutations (`bit`, `non_bit`, `drop_col`, `drop_table`)
   * declared in `sql`, including conditional `IF ... BEGIN ... END` DDL and `ALTER COLUMN` /
   * `WITH VALUES` statements. Used to maintain an accurate version-aware schema registry across
   * multi-migration conversion runs.
   */
  async CollectColumnDeltas(sql: string, callOptions?: MJPostgresTranspileCallOptions): Promise<SchemaColumnDelta[]> {
    const stdout = await this.runDialect(['--collect-col-deltas'], sql, callOptions);
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed) || !parsed.every(isSchemaColumnDelta)) {
      throw new Error(`MJPostgresTranspiler: unexpected --collect-col-deltas output: ${stdout.slice(0, 200)}`);
    }
    return parsed;
  }

  /** @deprecated Use {@link CollectBitColumns}. */
  async collectBitColumns(sql: string, callOptions?: MJPostgresTranspileCallOptions): Promise<BitColumnRef[]> {
    return this.CollectBitColumns(sql, callOptions);
  }

  /** Verify the interpreter + sqlglot are available; throws with install guidance if not. */
  async Preflight(): Promise<void> {
    await this.runDialect([], 'SELECT 1;');
  }

  /** @deprecated Use {@link Preflight}. */
  async preflight(): Promise<void> {
    return this.Preflight();
  }

  private runDialect(args: string[], stdin: string, callOptions?: MJPostgresTranspileCallOptions): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const bitColsFile = this.getBitColsFile();
      const nonBitColsFile = this.getNonBitColsFile();
      const numericColsFile = this.getNumericColsFile();
      const tableColsFile = this.getTableColsFile();
      const coreBitColsFile = this.getCoreBitColsFile();
      const effectiveDefaultSchema = callOptions?.DefaultSchema ?? this.defaultSchema;
      const effectiveCoreSchema = callOptions?.CoreSchema ?? this.coreSchema;
      this.activeSpawns++;
      let decremented = false;
      const onFinish = (): void => {
        if (!decremented) {
          decremented = true;
          this.activeSpawns = Math.max(0, this.activeSpawns - 1);
          this.flushStaleSnapshots();
        }
      };

      const proc = spawn(this.pythonPath, [this.dialectPath, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          // Pass the registry by file path (see getBitColsFile) — never inline, to
          // avoid `spawn E2BIG` when the registry outgrows the OS env-size limit.
          ...(bitColsFile ? { MJ_EXTRA_BIT_COLS_FILE: bitColsFile } : {}),
          ...(nonBitColsFile ? { MJ_EXTRA_NON_BIT_COLS_FILE: nonBitColsFile } : {}),
          ...(numericColsFile ? { MJ_EXTRA_NUMERIC_COLS_FILE: numericColsFile } : {}),
          ...(tableColsFile ? { MJ_EXTRA_TABLE_COLS_FILE: tableColsFile } : {}),
          ...(coreBitColsFile ? { MJ_CORE_BIT_COLS_FILE: coreBitColsFile } : {}),
          ...(effectiveDefaultSchema ? { MJ_DEFAULT_SCHEMA: effectiveDefaultSchema } : {}),
          ...(effectiveCoreSchema ? { MJ_CORE_SCHEMA: effectiveCoreSchema } : {}),
        },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          proc.kill('SIGKILL');
          onFinish();
          reject(
            new Error(
              `MJPostgresTranspiler: dialect invocation timed out after ${this.timeoutMs}ms. ` +
                'Increase it via --transpile-timeout <ms> or MJ_SQLGLOT_TIMEOUT_MS.',
            ),
          );
        }
      }, this.timeoutMs);

      proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

      proc.on('error', (err: NodeJS.ErrnoException) => {
        onFinish();
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(
          err.code === 'ENOENT'
            ? new Error(
                `MJPostgresTranspiler: Python interpreter '${this.pythonPath}' not found. ` +
                  'Install Python 3.10+ and set MJ_SQLGLOT_PYTHON to its path (or ensure python3 is on PATH).',
              )
            : new Error(`MJPostgresTranspiler: failed to spawn dialect: ${err.message}`),
        );
      });

      proc.on('close', (code) => {
        onFinish();
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (code === 0) {
          resolve(stdout);
          return;
        }
        if (/ModuleNotFoundError.*sqlglot/.test(stderr)) {
          reject(
            new Error(
              `MJPostgresTranspiler: the interpreter '${this.pythonPath}' has no sqlglot module. ` +
                `Install it with: ${this.pythonPath} -m pip install 'sqlglot>=27'`,
            ),
          );
          return;
        }
        reject(
          new Error(
            `MJPostgresTranspiler: dialect exited with code ${code}.` +
              (stderr ? `\nstderr: ${stderr.slice(0, 500)}` : ''),
          ),
        );
      });

      proc.stdin.write(stdin);
      proc.stdin.end();
    });
  }
}
