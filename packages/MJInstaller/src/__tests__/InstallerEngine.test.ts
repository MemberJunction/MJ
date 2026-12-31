import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InstallerEngine } from '../InstallerEngine.js';
import { InstallerError } from '../errors/InstallerError.js';
import type { InstallState } from '../models/InstallState.js';
import type { VersionInfo } from '../models/VersionInfo.js';
import type { PartialInstallConfig } from '../models/InstallConfig.js';

/* ------------------------------------------------------------------ */
/*  Mock InstallConfig functions (env vars, config file, merge)        */
/* ------------------------------------------------------------------ */

const mockResolveFromEnv = vi.fn<() => PartialInstallConfig>().mockReturnValue({});
const mockLoadConfigFile = vi.fn<(path: string) => Promise<PartialInstallConfig>>().mockResolvedValue({});

vi.mock('../models/InstallConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/InstallConfig.js')>();
  return {
    ...actual,
    ResolveFromEnvironment: (...args: Parameters<typeof actual.resolveFromEnvironment>) => mockResolveFromEnv(...args),
    get resolveFromEnvironment() { return this.ResolveFromEnvironment; },
    LoadConfigFile: (...args: Parameters<typeof actual.loadConfigFile>) => mockLoadConfigFile(...args),
    get loadConfigFile() { return this.LoadConfigFile; },
    // mergeConfigs uses the real implementation — it's pure logic with no I/O
  };
});

/* ------------------------------------------------------------------ */
/*  Mock all 9 phase classes + GitHubReleaseProvider + InstallState    */
/* ------------------------------------------------------------------ */

const mockPreflightRun = vi.fn();
const mockPreflightRunDiagnostics = vi.fn();
vi.mock('../phases/PreflightPhase.js', () => ({
  PreflightPhase: vi.fn(function () {
    return { Run: mockPreflightRun, RunDiagnostics: mockPreflightRunDiagnostics };
  }),
}));

const mockScaffoldRun = vi.fn();
vi.mock('../phases/ScaffoldPhase.js', () => ({
  ScaffoldPhase: vi.fn(function () {
    return { Run: mockScaffoldRun };
  }),
}));

const mockConfigureRun = vi.fn();
vi.mock('../phases/ConfigurePhase.js', () => ({
  ConfigurePhase: vi.fn(function () {
    return { Run: mockConfigureRun };
  }),
}));

const mockDatabaseRun = vi.fn();
vi.mock('../phases/DatabaseProvisionPhase.js', () => ({
  DatabaseProvisionPhase: vi.fn(function () {
    return { Run: mockDatabaseRun };
  }),
}));

const mockMigrateRun = vi.fn();
vi.mock('../phases/MigratePhase.js', () => ({
  MigratePhase: vi.fn(function () {
    return { Run: mockMigrateRun };
  }),
}));

const mockPlatformRun = vi.fn();
vi.mock('../phases/PlatformCompatPhase.js', () => ({
  PlatformCompatPhase: vi.fn(function () {
    return { Run: mockPlatformRun };
  }),
}));

const mockDependencyRun = vi.fn();
vi.mock('../phases/DependencyPhase.js', () => ({
  DependencyPhase: vi.fn(function () {
    return { Run: mockDependencyRun };
  }),
}));

const mockCodeGenRun = vi.fn();
const mockCodeGenRunKnownIssueChecks = vi.fn();
vi.mock('../phases/CodeGenPhase.js', () => ({
  CodeGenPhase: vi.fn(function () {
    return { Run: mockCodeGenRun, RunKnownIssueChecks: mockCodeGenRunKnownIssueChecks };
  }),
}));

const mockSmokeTestRun = vi.fn();
vi.mock('../phases/SmokeTestPhase.js', () => ({
  SmokeTestPhase: vi.fn(function () {
    return { Run: mockSmokeTestRun };
  }),
}));

const mockListReleases = vi.fn();
const mockGetReleaseByTag = vi.fn();
const mockDownloadRelease = vi.fn();
vi.mock('../adapters/GitHubReleaseProvider.js', () => ({
  GitHubReleaseProvider: vi.fn(function () {
    return {
      ListReleases: mockListReleases,
      GetReleaseByTag: mockGetReleaseByTag,
      DownloadRelease: mockDownloadRelease,
    };
  }),
}));

// Use vi.hoisted so these are available when the vi.mock factory runs (hoisted above const)
const { mockInstallStateLoad, mockStateInstance } = vi.hoisted(() => ({
  mockInstallStateLoad: vi.fn().mockResolvedValue(null),
  mockStateInstance: {
    Tag: '',
    Dir: '',
    ResolvedTag: undefined as string | undefined,
    SetResolvedTag: vi.fn(),
    StartedAt: new Date().toISOString(),
    GetPhaseStatus: vi.fn().mockReturnValue('pending'),
    MarkCompleted: vi.fn(),
    MarkFailed: vi.fn(),
    MarkSkipped: vi.fn(),
    Save: vi.fn().mockResolvedValue(undefined),
    FirstIncompletePhase: vi.fn().mockReturnValue(null),
  },
}));

// Full mock: constructor returns mockStateInstance, static Load is mockInstallStateLoad
vi.mock('../models/InstallState.js', () => {
  function FakeInstallState(dir: string, tag: string) {
    mockStateInstance.Dir = dir;
    mockStateInstance.Tag = tag;
    return mockStateInstance;
  }
  FakeInstallState.Load = mockInstallStateLoad;
  FakeInstallState.STATE_FILENAME = '.mj-install-state.json';
  return { InstallState: FakeInstallState };
});

/* ------------------------------------------------------------------ */
/*  Mock adapters used by diagnostic report methods                    */
/* ------------------------------------------------------------------ */

const mockFsFileExists = vi.fn().mockResolvedValue(false);
const mockFsReadText = vi.fn().mockResolvedValue('');
const mockFsDirectoryExists = vi.fn().mockResolvedValue(false);
vi.mock('../adapters/FileSystemAdapter.js', () => ({
  FileSystemAdapter: vi.fn(function () {
    return {
      FileExists: mockFsFileExists,
      ReadText: mockFsReadText,
      DirectoryExists: mockFsDirectoryExists,
      WriteText: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

const mockReportRender = vi.fn().mockReturnValue('# Mock Report');
const mockReportGenerate = vi.fn().mockResolvedValue('/test/dir/mj-diagnostic-report.md');
const mockReportSnapshotConfigFiles = vi.fn().mockResolvedValue([]);
const mockReportCheckKeyFiles = vi.fn().mockResolvedValue([]);
vi.mock('../logging/ReportGenerator.js', () => ({
  ReportGenerator: vi.fn(function () {
    return {
      Render: mockReportRender,
      Generate: mockReportGenerate,
      SnapshotConfigFiles: mockReportSnapshotConfigFiles,
      CheckKeyFiles: mockReportCheckKeyFiles,
      SanitizeConfig: vi.fn().mockReturnValue({}),
    };
  }),
}));

const mockProcessRunnerRun = vi.fn().mockResolvedValue({ ExitCode: 1, Stdout: '', Stderr: '', TimedOut: true });
const mockProcessRunnerKillByPort = vi.fn();
vi.mock('../adapters/ProcessRunner.js', () => ({
  ProcessRunner: vi.fn(function () {
    return {
      Run: mockProcessRunnerRun,
      killByPort: mockProcessRunnerKillByPort,
    };
  }),
}));

vi.mock('../logging/EventLogger.js', () => ({
  EventLogger: vi.fn(function () {
    return {
      Attach: vi.fn(),
      Detach: vi.fn(),
      Clear: vi.fn(),
      Entries: [],
      Count: 0,
    };
  }),
}));

// Mock node:fs/promises to prevent actual file writes in report generation
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      writeFile: vi.fn().mockResolvedValue(undefined),
      readFile: actual.default.readFile,
      access: actual.default.access,
      mkdir: actual.default.mkdir,
    },
    writeFile: vi.fn().mockResolvedValue(undefined),
  };
});

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function defaultPhaseResults() {
  // Set up all phases to succeed by default
  mockPreflightRun.mockResolvedValue({
    Passed: true,
    Diagnostics: { Failures: [], Warnings: [] },
  });
  mockScaffoldRun.mockResolvedValue({
    Version: { Tag: 'v5.2.0' },
    ExtractedDir: '/test/install',
  });
  mockConfigureRun.mockResolvedValue({ Config: {} });
  mockDatabaseRun.mockResolvedValue({ ValidationPassed: true });
  mockMigrateRun.mockResolvedValue({ Success: true });
  mockPlatformRun.mockResolvedValue({ CrossEnvNeeded: false });
  mockDependencyRun.mockResolvedValue({ Warnings: [] });
  mockCodeGenRun.mockResolvedValue({ RetryUsed: false });
  mockSmokeTestRun.mockResolvedValue({ ApiRunning: true, ExplorerRunning: true });
}

const sampleVersion: VersionInfo = {
  Tag: 'v5.2.0',
  Name: 'v5.2.0',
  ReleaseDate: new Date('2025-02-15'),
  Prerelease: false,
  DownloadUrl: 'https://github.com/MemberJunction/MJ/archive/refs/tags/v5.2.0.zip',
};

/* ================================================================== */
/*  Tests                                                             */
/* ================================================================== */

describe('InstallerEngine', () => {
  let engine: InstallerEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset InstallState mock defaults (clearAllMocks doesn't reset implementations)
    mockInstallStateLoad.mockResolvedValue(null);
    mockStateInstance.GetPhaseStatus.mockReturnValue('pending');
    mockStateInstance.Save.mockResolvedValue(undefined);
    mockStateInstance.ResolvedTag = undefined;
    // Reset config function mocks
    mockResolveFromEnv.mockReturnValue({});
    mockLoadConfigFile.mockResolvedValue({});
    engine = new InstallerEngine();
    defaultPhaseResults();
  });

  // ── ListVersions ──────────────────────────────────────────────────

  describe('ListVersions', () => {
    it('delegates to GitHubReleaseProvider', async () => {
      mockListReleases.mockResolvedValue([sampleVersion]);
      const result = await engine.ListVersions();
      expect(result).toEqual([sampleVersion]);
      expect(mockListReleases).toHaveBeenCalledWith(false);
    });

    it('passes includePrerelease flag', async () => {
      mockListReleases.mockResolvedValue([]);
      await engine.ListVersions(true);
      expect(mockListReleases).toHaveBeenCalledWith(true);
    });
  });

  // ── CreatePlan ────────────────────────────────────────────────────

  describe('CreatePlan', () => {
    it('creates a plan with default phases', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test' });
      expect(plan.Tag).toBe('latest');
      expect(plan.Dir).toBe('/test');
      expect(plan.Phases.length).toBe(9);
      // No phases skipped by default
      const skipped = plan.Phases.filter((p) => p.Skipped);
      expect(skipped).toHaveLength(0);
    });

    it('uses provided tag', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.1.0' });
      expect(plan.Tag).toBe('v5.1.0');
    });

    it('skips database phase when SkipDB is true', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', SkipDB: true });
      const dbPhase = plan.Phases.find((p) => p.Id === 'database');
      expect(dbPhase?.Skipped).toBe(true);
    });

    it('skips smoke_test when SkipStart is true', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', SkipStart: true });
      const smokePhase = plan.Phases.find((p) => p.Id === 'smoke_test');
      expect(smokePhase?.Skipped).toBe(true);
    });

    it('skips smoke_test when Fast is true', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Fast: true });
      const smokePhase = plan.Phases.find((p) => p.Id === 'smoke_test');
      expect(smokePhase?.Skipped).toBe(true);
    });

    it('skips codegen phase when SkipCodeGen is true', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', SkipCodeGen: true });
      const codeGenPhase = plan.Phases.find((p) => p.Id === 'codegen');
      expect(codeGenPhase?.Skipped).toBe(true);
    });

    it('merges config overrides with defaults', async () => {
      const plan = await engine.CreatePlan({
        Dir: '/test',
        Config: { DatabaseHost: 'custom-host', DatabasePort: 5433 },
      });
      expect(plan.Config.DatabaseHost).toBe('custom-host');
      expect(plan.Config.DatabasePort).toBe(5433);
    });
  });

  // ── On / Off ──────────────────────────────────────────────────────

  describe('On / Off', () => {
    it('subscripted handler receives events during Run', async () => {
      const phaseStarts: string[] = [];
      const handler = (e: { Phase: string }) => phaseStarts.push(e.Phase);
      engine.On('phase:start', handler);

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(phaseStarts.length).toBe(9);
      expect(phaseStarts[0]).toBe('preflight');
      expect(phaseStarts[8]).toBe('smoke_test');
    });

    it('Off removes handler so it stops receiving events', async () => {
      const phaseStarts: string[] = [];
      const handler = (e: { Phase: string }) => phaseStarts.push(e.Phase);
      engine.On('phase:start', handler);
      engine.Off('phase:start', handler);

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(phaseStarts).toHaveLength(0);
    });
  });

  // ── Run ───────────────────────────────────────────────────────────

  describe('Run', () => {
    it('executes all 9 phases in order and returns success', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Success).toBe(true);
      expect(result.PhasesCompleted).toEqual([
        'preflight', 'scaffold', 'configure', 'database',
        'platform', 'dependencies', 'migrate', 'codegen', 'smoke_test',
      ]);
      expect(result.PhasesFailed).toEqual([]);
      expect(result.DurationMs).toBeGreaterThanOrEqual(0);
    });

    it('stops on first phase failure and returns partial result', async () => {
      // Must register error handler — Node EventEmitter throws on unhandled 'error' events
      engine.On('error', () => {});

      mockConfigureRun.mockRejectedValue(
        new InstallerError('configure', 'CONFIG_ERROR', 'Missing DB host', 'Provide DatabaseHost')
      );

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Success).toBe(false);
      expect(result.PhasesCompleted).toEqual(['preflight', 'scaffold']);
      expect(result.PhasesFailed).toEqual(['configure']);
    });

    it('emits phase:start and phase:end events for each phase', async () => {
      const events: Array<{ type: string; phase: string }> = [];
      engine.On('phase:start', (e) => events.push({ type: 'start', phase: e.Phase }));
      engine.On('phase:end', (e) => events.push({ type: 'end', phase: e.Phase }));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      // Each phase should have a start and end
      expect(events.filter((e) => e.type === 'start')).toHaveLength(9);
      expect(events.filter((e) => e.type === 'end')).toHaveLength(9);
      // Start and end should alternate per phase
      expect(events[0]).toEqual({ type: 'start', phase: 'preflight' });
      expect(events[1]).toEqual({ type: 'end', phase: 'preflight' });
    });

    it('emits error event on phase failure', async () => {
      const errors: Array<{ phase: string }> = [];
      engine.On('error', (e) => errors.push({ phase: e.Phase }));

      mockMigrateRun.mockRejectedValue(
        new InstallerError('migrate', 'MIGRATE_FAILED', 'Migration failed', 'Check DB')
      );

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(errors).toHaveLength(1);
      expect(errors[0].phase).toBe('migrate');
    });

    it('wraps non-InstallerError exceptions with UNEXPECTED_ERROR', async () => {
      const errors: Array<{ error: InstallerError }> = [];
      engine.On('error', (e) => errors.push({ error: e.Error }));

      mockPreflightRun.mockRejectedValue(new TypeError('something went wrong'));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(errors).toHaveLength(1);
      expect(errors[0].error).toBeInstanceOf(InstallerError);
      expect(errors[0].error.Code).toBe('UNEXPECTED_ERROR');
      expect(errors[0].error.message).toContain('something went wrong');
    });

    it('skips phases marked as skipped in the plan', async () => {
      const plan = await engine.CreatePlan({
        Dir: '/test',
        Tag: 'v5.2.0',
        SkipDB: true,
        SkipStart: true,
      });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Success).toBe(true);
      // database and smoke_test should not appear in completed
      expect(result.PhasesCompleted).not.toContain('database');
      expect(result.PhasesCompleted).not.toContain('smoke_test');
      // Their Run methods should not have been called
      expect(mockDatabaseRun).not.toHaveBeenCalled();
      expect(mockSmokeTestRun).not.toHaveBeenCalled();
    });

    it('collects warnings from phases', async () => {
      mockDependencyRun.mockResolvedValue({ Warnings: ['Deprecated package found'] });
      mockSmokeTestRun.mockResolvedValue({ ApiRunning: false, ExplorerRunning: true });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Success).toBe(true);
      expect(result.Warnings).toContain('Deprecated package found');
      expect(result.Warnings).toContain('MJAPI did not respond to health checks. Check the API logs.');
    });

    it('forwards fast flag to codegen phase', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, Fast: true });

      // Verify CodeGenPhase.Run was called and check the context passed
      expect(mockCodeGenRun).toHaveBeenCalled();
      const callArgs = mockCodeGenRun.mock.calls[0][0];
      expect(callArgs.Fast).toBe(true);
    });

    it('passes config overrides from RunOptions', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, {
        Yes: true,
        Config: { DatabaseHost: 'override-host' },
      });

      // Preflight gets config — verify it was called
      expect(mockPreflightRun).toHaveBeenCalled();
    });

    it('reports codegen retry warning', async () => {
      mockCodeGenRun.mockResolvedValue({ RetryUsed: true });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Warnings).toContain('Code generation required a retry to produce all artifacts.');
    });

    it('reports platform cross-env warning', async () => {
      mockPlatformRun.mockResolvedValue({ CrossEnvNeeded: true });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Warnings).toContain(
        'cross-env was added as a dependency. It will be installed in the dependencies phase.'
      );
    });

    it('reports database validation warning', async () => {
      mockDatabaseRun.mockResolvedValue({ ValidationPassed: false });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan, { Yes: true });

      expect(result.Warnings).toContain(
        'Database validation did not pass. You may need to run the setup script manually.'
      );
    });
  });

  // ── Resume ────────────────────────────────────────────────────────

  describe('effective tag (#4598)', () => {
    it('a default plan (no --tag) hands the scaffold-resolved tag to configure, dependencies, migrate and codegen', async () => {
      mockScaffoldRun.mockResolvedValue({ Version: { Tag: 'v6.1.2' }, ExtractedDir: '/test' });
      const plan = await engine.CreatePlan({ Dir: '/test' });
      expect(plan.Tag).toBe('latest');

      const result = await engine.Run(plan, { Yes: true });

      expect(result.Success).toBe(true);
      expect(mockScaffoldRun).toHaveBeenCalledWith(expect.objectContaining({ Tag: undefined }));
      expect(mockConfigureRun).toHaveBeenCalledWith(expect.objectContaining({ ResolvedVersion: 'v6.1.2' }));
      expect(mockDependencyRun).toHaveBeenCalledWith(expect.objectContaining({ Tag: 'v6.1.2' }));
      expect(mockMigrateRun).toHaveBeenCalledWith(expect.objectContaining({ VersionTag: 'v6.1.2' }));
      expect(mockCodeGenRun).toHaveBeenCalledWith(expect.objectContaining({ VersionTag: 'v6.1.2' }));
    });

    it('persists the resolved tag in the install state when scaffold completes', async () => {
      mockScaffoldRun.mockResolvedValue({ Version: { Tag: 'v6.1.2' }, ExtractedDir: '/test' });
      const plan = await engine.CreatePlan({ Dir: '/test' });
      await engine.Run(plan, { Yes: true });
      expect(mockStateInstance.SetResolvedTag).toHaveBeenCalledWith('v6.1.2');
    });

    it('a resumed install (scaffold already done) uses the tag persisted in the state', async () => {
      const mockState = {
        Tag: 'latest',
        Dir: '/test/dir',
        StartedAt: new Date().toISOString(),
        GetPhaseStatus: vi.fn((id: string) => (id === 'preflight' || id === 'scaffold' ? 'completed' : 'pending')),
        MarkCompleted: vi.fn(),
        MarkFailed: vi.fn(),
        MarkSkipped: vi.fn(),
        Save: vi.fn().mockResolvedValue(undefined),
        FirstIncompletePhase: vi.fn().mockReturnValue('configure'),
        ResolvedTag: 'v6.1.2',
        SetResolvedTag: vi.fn(),
      };
      mockInstallStateLoad.mockResolvedValue(mockState as unknown as InstallState);

      await engine.Resume('/test/dir', { Yes: true });

      expect(mockScaffoldRun).not.toHaveBeenCalled();
      expect(mockDependencyRun).toHaveBeenCalledWith(expect.objectContaining({ Tag: 'v6.1.2' }));
      expect(mockMigrateRun).toHaveBeenCalledWith(expect.objectContaining({ VersionTag: 'v6.1.2' }));
      expect(mockCodeGenRun).toHaveBeenCalledWith(expect.objectContaining({ VersionTag: 'v6.1.2' }));
    });

    it('an explicit --tag is passed through unchanged', async () => {
      mockScaffoldRun.mockResolvedValue({ Version: { Tag: 'v5.2.0' }, ExtractedDir: '/test' });
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });
      expect(mockScaffoldRun).toHaveBeenCalledWith(expect.objectContaining({ Tag: 'v5.2.0' }));
      expect(mockDependencyRun).toHaveBeenCalledWith(expect.objectContaining({ Tag: 'v5.2.0' }));
    });
  });

  describe('monorepo package manager (#4562)', () => {
    it('coerces a non-pnpm PackageManager to pnpm for a monorepo install and warns', async () => {
      const warns: string[] = [];
      engine.On('warn', (e) => { warns.push(e.Message); });
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, Config: { InstallMode: 'monorepo', PackageManager: 'npm' } });

      expect(mockPreflightRun).toHaveBeenCalledWith(
        expect.objectContaining({ Config: expect.objectContaining({ PackageManager: 'pnpm' }) })
      );
      expect(mockDependencyRun).toHaveBeenCalledWith(expect.objectContaining({ PackageManager: 'pnpm' }));
      expect(warns.some((m) => m.includes('"npm" is not supported for a monorepo install'))).toBe(true);
    });

    it('leaves npm alone for a distribution install', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, Config: { InstallMode: 'distribution', PackageManager: 'npm' } });
      expect(mockDependencyRun).toHaveBeenCalledWith(expect.objectContaining({ PackageManager: 'npm' }));
    });
  });

  describe('Resume', () => {
    it('throws InstallerError with NO_STATE_FILE when no state exists', async () => {
      mockInstallStateLoad.mockResolvedValue(null);

      await expect(engine.Resume('/test/dir')).rejects.toThrow(InstallerError);
      await expect(engine.Resume('/test/dir')).rejects.toThrow('No install state file found');
    });

    it('resumes from state file and runs remaining phases', async () => {
      // Create a mock state with preflight + scaffold completed
      const mockState = {
        Tag: 'v5.2.0',
        Dir: '/test/dir',
        StartedAt: new Date().toISOString(),
        GetPhaseStatus: vi.fn((id: string) => {
          if (id === 'preflight' || id === 'scaffold') return 'completed';
          return 'pending';
        }),
        MarkCompleted: vi.fn(),
        MarkFailed: vi.fn(),
        MarkSkipped: vi.fn(),
        Save: vi.fn().mockResolvedValue(undefined),
        FirstIncompletePhase: vi.fn().mockReturnValue('configure'),
        ResolvedTag: undefined,
        SetResolvedTag: vi.fn(),
      };
      mockInstallStateLoad.mockResolvedValue(mockState as unknown as InstallState);

      const result = await engine.Resume('/test/dir', { Yes: true });
      expect(result.Success).toBe(true);
      // Preflight and scaffold should be in completed (skipped via resume)
      // but their Run methods should NOT have been called
      expect(mockPreflightRun).not.toHaveBeenCalled();
      expect(mockScaffoldRun).not.toHaveBeenCalled();
      // Remaining phases should have been executed
      expect(mockConfigureRun).toHaveBeenCalled();
      expect(mockDatabaseRun).toHaveBeenCalled();
    });
  });

  // ── Doctor ────────────────────────────────────────────────────────

  describe('Doctor', () => {
    it('runs preflight diagnostics and returns results', async () => {
      const mockDiagnostics = {
        Checks: [],
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);

      const result = await engine.Doctor('/test/dir');
      expect(result).toBe(mockDiagnostics);
      expect(mockPreflightRunDiagnostics).toHaveBeenCalledWith(
        '/test/dir',
        expect.objectContaining({}),
        expect.anything()
      );
    });

    it('includes last install info from state file', async () => {
      const mockDiagnostics = {
        Checks: [],
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null as { Tag: string; Timestamp: string } | null,
        AddCheck: vi.fn(),
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);

      const mockState = {
        Tag: 'v5.2.0',
        StartedAt: '2025-02-15T00:00:00.000Z',
      };
      mockInstallStateLoad.mockResolvedValue(mockState as unknown as InstallState);

      const result = await engine.Doctor('/test/dir');
      expect(result.LastInstall).toEqual({
        Tag: 'v5.2.0',
        Timestamp: '2025-02-15T00:00:00.000Z',
      });
    });

    it('adds known issue checks to diagnostics', async () => {
      const mockDiagnostics = {
        Checks: [],
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([
        { Id: 'issue-1', Status: 'needs_patch', Description: 'Known bug', RelativePath: 'foo.ts' },
        { Id: 'issue-2', Status: 'ok', Description: 'Already fixed' },
      ]);

      await engine.Doctor('/test/dir');

      // 2 known-issue checks + 1 auth validation check (env.ts not found in test dir)
      // + 1 claude-pack info check (no pack in /test/dir)
      // + 2 runtime & AI checks (MJ_BASE_ENCRYPTION_KEY and AI Provider API Keys)
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledTimes(6);
      // First call: needs_patch → warn
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Status: 'warn', Name: 'Known issue: issue-1' })
      );
      // Second call: ok → pass
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Status: 'pass', Name: 'Known issue: issue-2' })
      );
      // Third call: auth validation warns that environment.ts is not found
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Status: 'warn', Name: 'Explorer environment.ts' })
      );
      // Fourth call: claude-pack info (no pack installed in /test/dir)
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Status: 'info', Name: expect.stringContaining('Claude pack') })
      );
      // Fifth call: runtime encryption key check
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'Base encryption key', Scope: 'runtime', Code: 'ENCRYPTION_KEY_MISSING' })
      );
      // Sixth call: AI provider keys check
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'AI provider credentials', Scope: 'ai', Code: 'AI_CREDENTIAL_MISSING' })
      );
    });

    it('reports an AI subscription as configured but unverified when the CLI drivers are on and no key is set', async () => {
      const mockDiagnostics = { Checks: [], HasFailures: false, Failures: [], Warnings: [], LastInstall: null, AddCheck: vi.fn() };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);
      for (const name of ['OPENAI', 'ANTHROPIC', 'GEMINI', 'GROQ', 'MISTRAL']) {
        vi.stubEnv(`${name}_API_KEY`, '');
      }
      const aiCheck = async (flag: string) => {
        mockDiagnostics.AddCheck.mockClear();
        vi.stubEnv('MJ_ENABLE_CLI_HARNESS_LLMS', flag);
        await engine.Doctor('/test/dir');
        return mockDiagnostics.AddCheck.mock.calls.map(([check]) => check).find((c) => c.Name === 'AI provider credentials');
      };

      try {
        const enabled = await aiCheck('1');
        expect(enabled).toMatchObject({ Status: 'info', Code: 'AI_CLI_SUBSCRIPTION_ENABLED', Scope: 'ai' });
        expect(enabled.Message).toContain('does not test the login');
        expect(await aiCheck('')).toMatchObject({ Status: 'warn', Code: 'AI_CREDENTIAL_MISSING' });
        vi.stubEnv('OPENAI_API_KEY', 'sk-test-123');
        expect(await aiCheck('1')).toMatchObject({ Status: 'pass', Code: 'AI_CREDENTIAL_OK' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('filters checks by Scope when Scope option is provided', async () => {
      const mockDiagnostics = {
        Checks: [
          { Name: 'Node', Status: 'pass', Message: 'ok', Scope: 'install' },
        ],
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn((check) => {
          mockDiagnostics.Checks.push(check);
        }),
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);

      const result = await engine.Doctor('/test/dir', { Scope: 'ai' });
      expect(result.Checks.every((c) => c.Scope === 'ai')).toBe(true);
      expect(result.Checks.some((c) => c.Name === 'AI provider credentials')).toBe(true);
    });
  });

  // ── detectOS (private, tested indirectly) ─────────────────────────

  describe('detectOS (indirect via platform phase)', () => {
    it('passes detected OS to PlatformCompatPhase', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(mockPlatformRun).toHaveBeenCalled();
      const callArgs = mockPlatformRun.mock.calls[0][0];
      // On Windows test env, this should be 'windows'
      expect(['windows', 'macos', 'linux', 'other']).toContain(callArgs.DetectedOS);
    });
  });

  // ── Config chain resolution ──────────────────────────────────────

  describe('Config chain (env vars + config file)', () => {
    it('calls resolveFromEnvironment on Run', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(mockResolveFromEnv).toHaveBeenCalledOnce();
    });

    it('merges env var config into the config chain', async () => {
      mockResolveFromEnv.mockReturnValue({
        DatabaseHost: 'env-host',
        DatabaseName: 'env-db',
      });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      // The configure phase should receive the env var values
      expect(mockConfigureRun).toHaveBeenCalled();
      const callArgs = mockConfigureRun.mock.calls[0][0];
      expect(callArgs.Config.DatabaseHost).toBe('env-host');
      expect(callArgs.Config.DatabaseName).toBe('env-db');
    });

    it('loads config file when ConfigFile option is provided', async () => {
      mockLoadConfigFile.mockResolvedValue({
        DatabaseHost: 'file-host',
        APIPort: 9090,
      });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, ConfigFile: '/path/to/config.json' });

      expect(mockLoadConfigFile).toHaveBeenCalledWith('/path/to/config.json');
      const callArgs = mockConfigureRun.mock.calls[0][0];
      expect(callArgs.Config.DatabaseHost).toBe('file-host');
      expect(callArgs.Config.APIPort).toBe(9090);
    });

    it('does not call loadConfigFile when ConfigFile is not provided', async () => {
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(mockLoadConfigFile).not.toHaveBeenCalled();
    });

    it('config file overrides env var values', async () => {
      mockResolveFromEnv.mockReturnValue({
        DatabaseHost: 'env-host',
        DatabaseName: 'env-db',
      });
      mockLoadConfigFile.mockResolvedValue({
        DatabaseHost: 'file-host', // should override env-host
      });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, ConfigFile: '/config.json' });

      const callArgs = mockConfigureRun.mock.calls[0][0];
      expect(callArgs.Config.DatabaseHost).toBe('file-host'); // file wins
      expect(callArgs.Config.DatabaseName).toBe('env-db');     // preserved from env
    });

    it('RunOptions.Config overrides config file values', async () => {
      mockLoadConfigFile.mockResolvedValue({
        DatabaseHost: 'file-host',
        APIPort: 9090,
      });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, {
        Yes: true,
        ConfigFile: '/config.json',
        Config: { DatabaseHost: 'cli-host' }, // should override file-host
      });

      const callArgs = mockConfigureRun.mock.calls[0][0];
      expect(callArgs.Config.DatabaseHost).toBe('cli-host'); // CLI wins
      expect(callArgs.Config.APIPort).toBe(9090);             // preserved from file
    });

    it('emits log event when env vars are loaded', async () => {
      mockResolveFromEnv.mockReturnValue({ DatabaseHost: 'host' });

      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(logMessages.some(m => m.includes('MJ_INSTALL_*'))).toBe(true);
    });

    it('emits log event when config file is loaded', async () => {
      mockLoadConfigFile.mockResolvedValue({ DatabaseHost: 'host' });

      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true, ConfigFile: '/path/to/config.json' });

      expect(logMessages.some(m => m.includes('/path/to/config.json'))).toBe(true);
    });

    it('does not emit env var log when no env vars are set', async () => {
      mockResolveFromEnv.mockReturnValue({});

      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(logMessages.some(m => m.includes('MJ_INSTALL_*'))).toBe(false);
    });
  });

  // ── Prompt safety net ────────────────────────────────────────────

  describe('Prompt safety net (--yes mode)', () => {
    it('auto-resolves unexpected prompts in --yes mode', async () => {
      // Make configure phase emit a prompt (simulating a missed yes-mode short-circuit)
      mockConfigureRun.mockImplementation(async (ctx: { Emitter: { Emit: (event: string, payload: Record<string, unknown>) => void } }) => {
        const answer = await new Promise<string>((resolve) => {
          ctx.Emitter.Emit('prompt', {
            Type: 'prompt',
            PromptId: 'test-prompt',
            PromptType: 'input',
            Message: 'Enter something:',
            Default: 'auto-default',
            Resolve: resolve,
          });
        });
        return { Config: { DatabaseHost: answer } };
      });

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      // This should NOT hang — the safety net should auto-resolve the prompt
      const result = await engine.Run(plan, { Yes: true });
      expect(result.Success).toBe(true);
    });

    it('logs a warning when auto-resolving a prompt', async () => {
      mockConfigureRun.mockImplementation(async (ctx: { Emitter: { Emit: (event: string, payload: Record<string, unknown>) => void } }) => {
        await new Promise<string>((resolve) => {
          ctx.Emitter.Emit('prompt', {
            Type: 'prompt',
            PromptId: 'unexpected-prompt',
            PromptType: 'input',
            Message: 'Surprise!',
            Default: 'fallback',
            Resolve: resolve,
          });
        });
        return { Config: {} };
      });

      const warnings: string[] = [];
      engine.On('warn', (e) => warnings.push(e.Message));

      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      await engine.Run(plan, { Yes: true });

      expect(warnings.some(w => w.includes('unexpected-prompt'))).toBe(true);
      expect(warnings.some(w => w.includes('non-interactive mode'))).toBe(true);
    });

    it('does not install safety net when --yes is not set', async () => {
      // In interactive mode, a prompt without a handler WOULD hang.
      // We can't test an actual hang, but we can verify the safety net
      // listener is NOT installed by checking that prompts are not auto-resolved.
      // Instead, just verify Run works in interactive mode with phases that
      // don't emit prompts.
      const plan = await engine.CreatePlan({ Dir: '/test', Tag: 'v5.2.0' });
      const result = await engine.Run(plan); // No Yes option
      expect(result.Success).toBe(true);
    });
  });

  // ── Doctor Report generation ───────────────────────────────────────

  describe('Doctor Report generation', () => {
    beforeEach(() => {
      const mockDiagnostics = {
        Checks: [],
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
        Environment: { OS: 'test', NodeVersion: 'v22', NpmVersion: '10', Architecture: 'x64' },
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);
      mockInstallStateLoad.mockResolvedValue(null);
      mockFsFileExists.mockResolvedValue(false);
      mockReportRender.mockReturnValue('# Mock Report');
      mockReportCheckKeyFiles.mockResolvedValue([]);
      mockReportSnapshotConfigFiles.mockResolvedValue([]);
    });

    it('generates basic report with --report flag', async () => {
      await engine.Doctor('/test/dir', { Report: true });

      // CheckKeyFiles is always called for the report
      expect(mockReportCheckKeyFiles).toHaveBeenCalledWith('/test/dir');
      // Render is called to produce the markdown
      expect(mockReportRender).toHaveBeenCalled();
      // SnapshotConfigFiles is NOT called in basic mode
      expect(mockReportSnapshotConfigFiles).not.toHaveBeenCalled();
    });

    it('does not generate report without --report flag', async () => {
      await engine.Doctor('/test/dir');

      expect(mockReportRender).not.toHaveBeenCalled();
      expect(mockReportCheckKeyFiles).not.toHaveBeenCalled();
    });

    it('generates extended report with config snapshots and service logs', async () => {
      await engine.Doctor('/test/dir', { ReportExtended: true });

      // Extended mode should call SnapshotConfigFiles
      expect(mockReportSnapshotConfigFiles).toHaveBeenCalledWith('/test/dir');
      // Extended mode should call Render with ConfigFiles and ServiceLogs
      expect(mockReportRender).toHaveBeenCalled();
      const renderArg = mockReportRender.mock.calls[0][0];
      expect(renderArg).toHaveProperty('ConfigFiles');
      expect(renderArg).toHaveProperty('ServiceLogs');
    });

    it('ReportExtended implies Report', async () => {
      await engine.Doctor('/test/dir', { ReportExtended: true, Report: false });

      // Even though Report is false, ReportExtended should trigger report generation
      expect(mockReportRender).toHaveBeenCalled();
      expect(mockReportCheckKeyFiles).toHaveBeenCalled();
    });

    it('basic report does not include ConfigFiles or ServiceLogs', async () => {
      await engine.Doctor('/test/dir', { Report: true });

      expect(mockReportRender).toHaveBeenCalled();
      const renderArg = mockReportRender.mock.calls[0][0];
      expect(renderArg.ConfigFiles).toBeUndefined();
      expect(renderArg.ServiceLogs).toBeUndefined();
    });

    it('emits log event with report path', async () => {
      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      await engine.Doctor('/test/dir', { Report: true });

      expect(logMessages.some(m => m.includes('Diagnostic report saved to:'))).toBe(true);
    });

    it('basic report uses mj-diagnostic-report.md filename', async () => {
      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      await engine.Doctor('/test/dir', { Report: true });

      expect(logMessages.some(m => m.includes('mj-diagnostic-report.md'))).toBe(true);
    });

    it('extended report uses mj-diagnostic-report-extended.md filename', async () => {
      const logMessages: string[] = [];
      engine.On('log', (e) => logMessages.push(e.Message));

      await engine.Doctor('/test/dir', { ReportExtended: true });

      expect(logMessages.some(m => m.includes('mj-diagnostic-report-extended.md'))).toBe(true);
    });
  });

  // ── Auth validation checks ─────────────────────────────────────────

  describe('Auth validation checks', () => {
    beforeEach(() => {
      mockCodeGenRunKnownIssueChecks.mockResolvedValue([]);
      mockInstallStateLoad.mockResolvedValue(null);
      mockFsFileExists.mockResolvedValue(false);
    });

    it('warns when environment.ts is not found', async () => {
      const mockDiagnostics = {
        Checks: [] as Array<{ Name: string; Status: string; Message: string; SuggestedFix?: string }>,
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn((check: { Name: string }) => mockDiagnostics.Checks.push(check as typeof mockDiagnostics.Checks[0])),
        Environment: { OS: 'test', NodeVersion: 'v22', NpmVersion: '10', Architecture: 'x64' },
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);

      await engine.Doctor('/test/dir');

      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'Explorer environment.ts', Status: 'warn' })
      );
    });

    it('validates MSAL auth with empty CLIENT_ID', async () => {
      const mockDiagnostics = {
        Checks: [] as Array<{ Name: string; Status: string; Message: string; SuggestedFix?: string }>,
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
        Environment: { OS: 'test', NodeVersion: 'v22', NpmVersion: '10', Architecture: 'x64' },
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);

      // Simulate environment.ts with MSAL but empty CLIENT_ID
      mockFsFileExists.mockImplementation(async (filePath: string) => {
        return filePath.includes('environment.ts');
      });
      mockFsReadText.mockResolvedValue(
        `export const environment = {\n  AUTH_TYPE: 'msal',\n  CLIENT_ID: '',\n  TENANT_ID: 'some-tenant'\n};`
      );

      await engine.Doctor('/test/dir');

      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'MSAL CLIENT_ID', Status: 'fail' })
      );
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'MSAL TENANT_ID', Status: 'pass' })
      );
    });

    it('validates MSAL auth with double-quoted keys (real-world format)', async () => {
      const mockDiagnostics = {
        Checks: [] as Array<{ Name: string; Status: string; Message: string; SuggestedFix?: string }>,
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
        Environment: { OS: 'test', NodeVersion: 'v22', NpmVersion: '10', Architecture: 'x64' },
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);

      mockFsFileExists.mockImplementation(async (filePath: string) => {
        return filePath.includes('environment.ts');
      });
      // Real-world format: keys are double-quoted, AUTH_TYPE is unquoted
      mockFsReadText.mockResolvedValue(
        `export const environment = {\n  "CLIENT_ID": "7e6e6ecf-66ff-4733-9c60-1e6def949897",\n  "TENANT_ID": "ff10ade7-5d03-40a9-be28-cb7ab99670b1",\n  AUTH_TYPE: 'msal' as const\n};`
      );

      await engine.Doctor('/test/dir');

      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'MSAL CLIENT_ID', Status: 'pass' })
      );
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'MSAL TENANT_ID', Status: 'pass' })
      );
    });

    it('validates Auth0 with populated fields', async () => {
      const mockDiagnostics = {
        Checks: [] as Array<{ Name: string; Status: string; Message: string; SuggestedFix?: string }>,
        HasFailures: false,
        Failures: [],
        Warnings: [],
        LastInstall: null,
        AddCheck: vi.fn(),
        Environment: { OS: 'test', NodeVersion: 'v22', NpmVersion: '10', Architecture: 'x64' },
      };
      mockPreflightRunDiagnostics.mockResolvedValue(mockDiagnostics);

      mockFsFileExists.mockImplementation(async (filePath: string) => {
        return filePath.includes('environment.ts');
      });
      mockFsReadText.mockResolvedValue(
        `export const environment = {\n  AUTH_TYPE: 'auth0',\n  AUTH0_DOMAIN: 'test.auth0.com',\n  AUTH0_CLIENTID: 'abc123'\n};`
      );

      await engine.Doctor('/test/dir');

      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'Auth0 Domain', Status: 'pass' })
      );
      expect(mockDiagnostics.AddCheck).toHaveBeenCalledWith(
        expect.objectContaining({ Name: 'Auth0 Client ID', Status: 'pass' })
      );
    });
  });
});
