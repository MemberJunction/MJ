import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqlLoggingSessionImpl } from '@memberjunction/generic-database-provider';
import { BuildAppSchemaPlaceholders } from '@memberjunction/metadata-sync/schema-placeholders';
import {
  CleanupHoldbackTempDirSync,
  CreateHoldbackSession,
  HOLDBACK_JOURNAL_FILE_NAME,
  MJ_RELEASE_STATE_DIR,
  RestoreHeldBackFilesSync,
  DefaultReleaseGitInspector,
  DiscoverUnreleasedMetadataSyncFiles,
  FindUnfinishedHoldbackJournals,
  HOLDBACK_ROOT_RELATIVE_DIR,
  IncrementFlywayTimestampMinutes,
  ParseSyncPushStdout,
  RunReleaseMetadataMigration,
  SplitMigrationSqlAtGoBatches,
  ValidateGitRefName,
  type CliCommandExecutionResult,
  type FreshDatabaseCheckResult,
  type ReleaseGitInspector,
} from '../lib/release/index.js';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

function makeGitStub(overrides: Partial<ReleaseGitInspector> = {}): ReleaseGitInspector {
  return {
    FindLastReleaseTag: () => 'v1.0.0',
    ListAllTags: () => ['v1.0.0'],
    VerifyTagExists: () => true,
    ListAddedFilesSinceTag: () => [],
    ListUntrackedFiles: () => [],
    GetWorkingTreeSnapshot: () => ({}),
    ...overrides,
  };
}

const FRESH_DB_CHECK = async (): Promise<FreshDatabaseCheckResult> => ({
  IsFresh: true,
  AppliedCount: 0,
  HighestVersion: null,
});

function writeThirdPartyOpenAppFixture(repoDir: string, extraReleaseFields: Record<string, unknown> = {}): void {
  mkdirSync(path.join(repoDir, 'migrations'), { recursive: true });
  mkdirSync(path.join(repoDir, 'metadata'), { recursive: true });

  writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'acme-crm', version: '1.2.0', private: true }, null, 2),
  );

  writeFileSync(
    path.join(repoDir, 'mj-app.json'),
    JSON.stringify(
      {
        manifestVersion: 1,
        name: 'acme-crm',
        displayName: 'Acme CRM',
        description: 'Third-party CRM Open App built on MemberJunction.',
        version: '1.2.0',
        publisher: { name: 'Acme Corp', email: 'eng@acme.example' },
        repository: 'https://github.com/acme/acme-crm',
        mjVersionRange: '>=6.3.0-edge.1 <7.0.0',
        schema: { name: 'acme_crm', createIfNotExists: true },
        migrations: { directory: 'migrations', engine: 'skyway' },
        release: {
          schemaVersion: '1.0',
          repoType: 'open-app',
          topoDependencies: ['core-mj'],
          metadataSync: {
            enabled: true,
            includedDirs: ['metadata'],
            excludedOptionalDirs: ['metadata-optional/demo'],
            holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
            migrationsDir: 'migrations',
            pgMigrationsDir: 'migrations-pg',
            pgConvert: true,
            verifyCodeGenNoDrift: true,
          },
          certification: { enabled: true },
          publish: {
            strategy: 'changesets-npm',
            dryRunOnly: true,
            hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' },
          },
          backport: { enabled: false, ltsBranches: [] },
          ...extraReleaseFields,
        },
      },
      null,
      2,
    ),
  );
}

describe('mj release metadata-migration', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mj-release-meta-mig-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe('--dry-run, contract parsing, M3 core migrate, M-R2-5 tagPattern, and L3 versionSource', () => {
    it('plans Core MJ release metadata migration from root mj-release.json with plain `migrate` (M3) and 6.x versionSource (H12)', async () => {
      const result = await RunReleaseMetadataMigration(
        {
          RepoDir: REPO_ROOT,
          DryRun: true,
          LastReleaseTag: 'v6.3.0-edge.7',
        },
        {
          Git: makeGitStub({ FindLastReleaseTag: () => 'v6.3.0-edge.7' }),
        },
      );

      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(result.DryRun).toBe(true);
      expect(result.ContractSourceKind).toBe('mj-release.json');
      expect(result.RepoType).toBe('core');
      expect(result.AppSchema).toBe('__mj');
      expect(result.IsOpenApp).toBe(false);
      expect(result.PlannedSteps.some((s) => s.Step === 'fresh-db-check')).toBe(true);
      const migrateStep = result.PlannedSteps.find((s) => s.Step === 'migrate');
      expect(migrateStep?.Args).toEqual(['migrate']);
      const pgStep = result.PlannedSteps.find((s) => s.Step === 'pg-convert');
      expect(pgStep?.Args).toContain('--split');
      expect(pgStep?.Args).not.toContain('--bake-codegen');
    });

    it('M-R2-5 regression: refuses --initial-release whenever ANY git tag exists (e.g. pkg@1.0.0); allows ONLY on untagged repo; forwards custom tagPattern', async () => {
      let seenTagPattern: string | undefined;
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          tagPattern: '@acme/crm@*',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const shippedFile = 'migrations/V202601010000__v1.0.x__Metadata_Sync.sql';
      writeFileSync(path.join(tempDir, shippedFile), '-- already shipped\n');

      // No tag matching pattern -> denied without --initial-release
      const denied = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true },
        {
          Git: makeGitStub({
            FindLastReleaseTag: (_dir, pat) => {
              seenTagPattern = pat;
              return null;
            },
            ListAllTags: () => ['pkg@1.0.0'],
          }),
        },
      );
      expect(seenTagPattern).toBe('@acme/crm@*');
      expect(denied.Success).toBe(false);
      expect(denied.Errors.join('\n')).toContain('--last-release-tag');

      // Even WITH --initial-release, MUST refuse because non-v* tag `pkg@1.0.0` exists!
      const refusedWithExistingTag = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true, InitialRelease: true },
        {
          Git: makeGitStub({
            FindLastReleaseTag: () => null,
            ListAllTags: () => ['pkg@1.0.0'],
          }),
        },
      );
      expect(refusedWithExistingTag.Success).toBe(false);
      expect(refusedWithExistingTag.Errors.join('\n')).toContain('Refusing --initial-release');
      expect(refusedWithExistingTag.Errors.join('\n')).toContain('pkg@1.0.0');

      // Brand-new repo with ZERO tags -> --initial-release succeeds!
      const allowedBrandNew = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true, InitialRelease: true },
        {
          Git: makeGitStub({
            FindLastReleaseTag: () => null,
            ListAllTags: () => [],
          }),
        },
      );
      expect(allowedBrandNew.Success, allowedBrandNew.Errors.join('\n')).toBe(true);
      expect(allowedBrandNew.HeldBackFiles).toEqual([shippedFile]);
    });

    it('L3 regression: fails closed when declared metadataSync.versionSource is unreadable or lacks semver', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          migrationsDir: 'migrations',
          versionSource: 'packages/Missing/package.json',
        },
      });
      const res = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true },
        { Git: makeGitStub() },
      );
      expect(res.Success).toBe(false);
      expect(res.Errors.join('\n')).toContain('metadataSync.versionSource');
    });

    it('M1/M2 regression: rejects git flag injection, path traversal in --version-label, and invalid --app-schema', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      expect(() => ValidateGitRefName('--output=/tmp/pwn')).toThrow(/Invalid git ref/);
      expect(() => ValidateGitRefName('v1..v2')).toThrow(/Invalid git ref/);

      const badVersion = await RunReleaseMetadataMigration({
        RepoDir: tempDir,
        DryRun: true,
        VersionLabel: '../../evil',
      });
      expect(badVersion.Success).toBe(false);
      expect(badVersion.Errors.join('\n')).toContain('--version-label');

      const badSchema = await RunReleaseMetadataMigration({
        RepoDir: tempDir,
        DryRun: true,
        AppSchema: 'bad; DROP TABLE x',
      });
      expect(badSchema.Success).toBe(false);
      expect(badSchema.Errors.join('\n')).toContain('--app-schema');
    });
  });

  describe('H-R2-1, M-R2-1, M-R2-3, M-R2-4, L2, L5, L12 critical safety & recovery regressions', () => {
    it('H-R2-1 regression: if restoring a held-back file fails, backups and journal are PRESERVED (never deleted) and Success is false', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const unreleasedFile = 'migrations/V202612240100__v1.2.x__Metadata_Sync.sql';
      const originalContent = '-- precious untracked draft migration\n';
      writeFileSync(path.join(tempDir, unreleasedFile), originalContent);

      const stderrLines: string[] = [];
      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, Timestamp: '202612240900' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          WriteStderr: (m) => stderrLines.push(m),
          Git: makeGitStub({ ListUntrackedFiles: () => [unreleasedFile] }),
          RunMjCommand: async (args) => {
            if (args[0] === 'migrate') {
              // Sabotage original path by replacing it with a non-empty directory so renameSync back fails (EISDIR/ENOTEMPTY)!
              mkdirSync(path.join(tempDir, unreleasedFile), { recursive: true });
              writeFileSync(path.join(tempDir, unreleasedFile, 'blocker.txt'), 'block');
              return { ExitCode: 1, Stdout: '', Stderr: 'simulated migrate failure' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(result.Success).toBe(false);
      expect(result.HoldbackDisposition).toBe('restore-failed');
      expect(result.RequiresAction).toBe(true);
      expect(result.HoldbackBackupDir).toBeTruthy();
      expect(result.HoldbackJournalPath).toBeTruthy();
      // CRITICAL (H-R2-1): backup file and journal MUST STILL EXIST on disk with original bytes intact!
      const preservedBackupFile = path.join(result.HoldbackBackupDir!, 'files', unreleasedFile);
      expect(existsSync(preservedBackupFile)).toBe(true);
      expect(readFileSync(preservedBackupFile, 'utf8')).toBe(originalContent);
      expect(existsSync(result.HoldbackJournalPath!)).toBe(true);
      // Journal path was printed to stderr BEFORE moving files AND again on restore failure
      const stderrText = stderrLines.join('');
      expect(stderrText).toContain('Holdback journal initialized');
      expect(stderrText).toContain('backups preserved at');
    });

    it('M-R2-1 regression: repo-local unfinished journal blocks next run until --recover-holdback restores files safely', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const unreleasedFile = 'migrations/V202612240100__v1.2.x__Metadata_Sync.sql';
      const originalContent = '-- survives simulated SIGKILL crash\n';
      writeFileSync(path.join(tempDir, unreleasedFile), originalContent);

      // Simulate a crashed process that created a holdback session in .mj-release/holdback/ and died (SIGKILL)
      const stderrBeforeMove: string[] = [];
      const crashedSession = CreateHoldbackSession(
        tempDir,
        [{ RelativePath: unreleasedFile, IsTracked: false }],
        (m) => stderrBeforeMove.push(m),
      );
      expect(crashedSession.TempDir.startsWith(path.join(tempDir, HOLDBACK_ROOT_RELATIVE_DIR))).toBe(true);
      expect(stderrBeforeMove.join('')).toContain(crashedSession.JournalPath);
      expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(false);
      expect(FindUnfinishedHoldbackJournals(tempDir).length).toBe(1);

      // Next invocation MUST refuse to start until recovered
      const blocked = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true },
        { Git: makeGitStub() },
      );
      expect(blocked.Success).toBe(false);
      expect(blocked.RequiresAction).toBe(true);
      expect(blocked.Errors.join('\n')).toContain('--recover-holdback');
      expect(blocked.HoldbackJournalPath).toBe(crashedSession.JournalPath);

      // Running --recover-holdback restores the file atomically and cleans up the session dir
      const recovered = await RunReleaseMetadataMigration({ RepoDir: tempDir, RecoverHoldback: true });
      expect(recovered.Success, recovered.Errors.join('\n')).toBe(true);
      expect(recovered.HoldbackDisposition).toBe('recovered');
      expect(recovered.RestoredFiles).toEqual([unreleasedFile]);
      expect(readFileSync(path.join(tempDir, unreleasedFile), 'utf8')).toBe(originalContent);
      expect(existsSync(crashedSession.TempDir)).toBe(false);
      expect(FindUnfinishedHoldbackJournals(tempDir).length).toBe(0);
    });

    it('M-R2-3 regression: ParseSyncPushStdout fails closed on {}, garbage, or success:false, and handles leading + trailing non-JSON noise', async () => {
      expect(ParseSyncPushStdout('').Valid).toBe(false);
      expect(ParseSyncPushStdout('{}').Valid).toBe(false);
      expect(ParseSyncPushStdout('random log text').Valid).toBe(false);
      const failedEnv = ParseSyncPushStdout('{"success":false,"error":"DB constraint violation"}');
      expect(failedEnv.Valid).toBe(false);
      expect(failedEnv.Error).toContain('DB constraint violation');

      const noisyValid = ParseSyncPushStdout(
        'Banner {init}\n{"success":true,"data":{"sqlLogPath":"/tmp/a.sql","created":2,"updated":1,"deleted":0}}\nShutdown complete (0ms)\n',
      );
      expect(noisyValid).toEqual({ Valid: true, SqlLogPath: '/tmp/a.sql', MutatedCount: 3 });

      writeThirdPartyOpenAppFixture(tempDir);
      const malformedRun = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, SkipPg: true, CheckCodeGenDrift: false },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub(),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return { ExitCode: 0, Stdout: '{}', Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(malformedRun.Success).toBe(false);
      expect(malformedRun.Errors.join('\n')).toContain('JSON envelope');
    });

    it('M-R2-4 regression: fails closed on non-fresh DB before touching files, on DB probe errors, and when held-back files emit 0 SQL', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const unreleasedFile = 'migrations/V202612240100__v1.2.x__Metadata_Sync.sql';
      writeFileSync(path.join(tempDir, unreleasedFile), '-- unreleased\n');

      let mjCalls = 0;
      const nonFreshResult = await RunReleaseMetadataMigration(
        { RepoDir: tempDir },
        {
          Git: makeGitStub({ ListAddedFilesSinceTag: () => [unreleasedFile] }),
          CheckTargetSchemaFreshness: async () => ({
            IsFresh: false,
            AppliedCount: 14,
            HighestVersion: '202612010000',
          }),
          RunMjCommand: async () => {
            mjCalls++;
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(nonFreshResult.Success).toBe(false);
      expect(nonFreshResult.Errors.join('\n')).toContain('NOT fresh');
      expect(mjCalls).toBe(0);
      expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(true);

      // Held-back files + 0 SQL emitted on a supposedly fresh DB MUST fail closed & restore held-back files
      const emptyPushWithHoldback = await RunReleaseMetadataMigration(
        { RepoDir: tempDir },
        {
          Git: makeGitStub({ ListAddedFilesSinceTag: () => [unreleasedFile] }),
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return {
                ExitCode: 0,
                Stdout: JSON.stringify({ success: true, data: { created: 0, updated: 0, deleted: 0 } }),
                Stderr: '',
              };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(emptyPushWithHoldback.Success).toBe(false);
      expect(emptyPushWithHoldback.Errors.join('\n')).toContain('emitted no SQL changes');
      expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(true);

      // Explicit --allow-nonfresh-db overrides freshness check with warning
      const overrideRes = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, AllowNonFreshDb: true },
        {
          Git: makeGitStub({ ListAddedFilesSinceTag: () => [unreleasedFile] }),
          CheckTargetSchemaFreshness: async () => {
            throw new Error('should not be called when AllowNonFreshDb is true');
          },
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return {
                ExitCode: 0,
                Stdout: JSON.stringify({ success: true, data: { created: 0, updated: 0, deleted: 0 } }),
                Stderr: '',
              };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(overrideRes.Success, overrideRes.Errors.join('\n')).toBe(true);
      expect(overrideRes.Warnings.join('\n')).toContain('--allow-nonfresh-db');
    });
  });

  describe('Real provider output + C1/C2/C3/C4/H1/H7/H8/L2/L5/L12 regressions', () => {
    it('C3/L2/L5 regression: app-only SqlLoggingSessionImpl stays ${flyway:defaultSchema}, forwards --core-schema, sets RequiresAction, and separates git rm vs rm', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      writeFileSync(path.join(tempDir, 'mj.config.json'), JSON.stringify({ coreSchema: 'custom_mj' }));
      const trackedUnreleased = 'migrations/V202612240100__v1.2.x__Metadata_Sync.sql';
      const untrackedUnreleased = 'migrations/V202612240200__v1.2.x__Metadata_Sync.sql';
      writeFileSync(path.join(tempDir, trackedUnreleased), '-- tracked draft\n');
      writeFileSync(path.join(tempDir, untrackedUnreleased), '-- untracked draft\n');

      let sawHoldbackRemovedDuringMigrate = false;
      let capturedLogDir: string | undefined;
      let capturedPushArgs: string[] = [];

      const runMj = async (args: string[]): Promise<CliCommandExecutionResult> => {
        if (args[0] === 'migrate' && args[1] !== 'convert') {
          sawHoldbackRemovedDuringMigrate =
            !existsSync(path.join(tempDir, trackedUnreleased)) &&
            !existsSync(path.join(tempDir, untrackedUnreleased));
          return { ExitCode: 0, Stdout: 'migrated', Stderr: '' };
        }
        if (args[0] === 'sync' && args[1] === 'push') {
          capturedPushArgs = [...args];
          const dirIdx = args.indexOf('--sql-log-dir');
          capturedLogDir = dirIdx >= 0 ? args[dirIdx + 1] : tempDir;
          const logFile = path.join(capturedLogDir, 'MetadataSync_Push.sql');
          const session = new SqlLoggingSessionImpl('c3-test', logFile, {
            formatAsMigration: true,
            defaultSchemaName: 'custom_mj',
            schemaPlaceholders: BuildAppSchemaPlaceholders('acme_crm', 'custom_mj'),
          });
          await session.initialize();
          await session.LogSqlStatement(
            "EXEC [acme_crm].spCreateAccount @Name = N'Keep acme_crm.Account literal'",
            undefined,
            undefined,
            true,
          );
          await session.dispose();
          return {
            ExitCode: 0,
            Stdout: `Banner {notice}\n${JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1, updated: 0, deleted: 0 } })}\nTrailing log\n`,
            Stderr: '',
          };
        }
        if (args[0] === 'migrate' && args[1] === 'convert') {
          return { ExitCode: 0, Stdout: 'converted inline via --split', Stderr: '' };
        }
        if (args[0] === 'codegen') {
          return { ExitCode: 0, Stdout: 'codegen clean', Stderr: '' };
        }
        return { ExitCode: 1, Stdout: '', Stderr: `Unexpected: ${args.join(' ')}` };
      };

      const result = await RunReleaseMetadataMigration(
        {
          RepoDir: tempDir,
          Timestamp: '202612240900',
        },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          WriteStderr: () => {},
          RunMjCommand: runMj,
          Git: makeGitStub({
            ListAddedFilesSinceTag: () => [trackedUnreleased],
            ListUntrackedFiles: () => [untrackedUnreleased],
            GetWorkingTreeSnapshot: () => ({}),
          }),
        },
      );

      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(sawHoldbackRemovedDuringMigrate).toBe(true);
      expect(result.CoreSchema).toBe('custom_mj');
      expect(capturedPushArgs).toContain('--core-schema');
      expect(capturedPushArgs[capturedPushArgs.indexOf('--core-schema') + 1]).toBe('custom_mj');

      // L2: RequiresAction=true and distinct `git rm` (tracked) + `rm` (untracked) commands
      expect(result.HoldbackDisposition).toBe('restored');
      expect(result.RequiresAction).toBe(true);
      expect(result.SupersededFiles).toEqual([trackedUnreleased, untrackedUnreleased]);
      expect(result.Warnings.join('\n')).toContain(`git rm ${trackedUnreleased}`);
      expect(result.Warnings.join('\n')).toContain(`rm ${untrackedUnreleased}`);

      const emittedSql = readFileSync(path.join(tempDir, result.GeneratedSqlFiles[0]), 'utf8');
      expect(emittedSql).toContain('-- mj-app-schema: acme_crm');
      expect(emittedSql).toContain("EXEC [${flyway:defaultSchema}].spCreateAccount @Name = N'Keep acme_crm.Account literal'");
      expect(emittedSql).not.toContain('${mjSchema}');
      expect(capturedLogDir && existsSync(capturedLogDir)).toBe(false);
    });

    it('C1/M-R2-1 opt-in --replace-held-back preserves repo-local backup directory and marks journal replaced so next run is not blocked', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const unreleasedFile = 'migrations/V202612240100__v1.2.x__Metadata_Sync.sql';
      writeFileSync(path.join(tempDir, unreleasedFile), '-- old draft\n');

      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, ReplaceHeldBack: true, Timestamp: '202612240930' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          WriteStderr: () => {},
          Git: makeGitStub({ ListAddedFilesSinceTag: () => [unreleasedFile] }),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'out.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(result.HoldbackDisposition).toBe('replaced');
      expect(result.RequiresAction).toBe(false);
      expect(result.HoldbackBackupDir).toBeTruthy();
      expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(false);
      expect(existsSync(path.join(result.HoldbackBackupDir!, 'files', unreleasedFile))).toBe(true);
      // Completed archive journal is marked "replaced" so it does NOT block subsequent runs!
      expect(FindUnfinishedHoldbackJournals(tempDir).length).toBe(0);
    });

    it('C2 regression: split migration parts receive distinct, ascending Flyway version timestamps across midnight rollover', async () => {
      expect(IncrementFlywayTimestampMinutes('202612242359', 0)).toBe('202612242359');
      expect(IncrementFlywayTimestampMinutes('202612242359', 1)).toBe('202612250000');
      expect(IncrementFlywayTimestampMinutes('202612242359', 2)).toBe('202612250001');

      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          migrationsDir: 'migrations',
          pgConvert: false,
          splitMaxLines: 100,
          verifyCodeGenNoDrift: false,
        },
      });

      const bigBatchSql = Array.from({ length: 65 }, (_, i) => `EXEC [\${flyway:defaultSchema}].spCreateAccount @N = ${i};\nGO`).join('\n');

      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, Timestamp: '202612242359' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub(),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'big.sql');
              writeFileSync(logFile, bigBatchSql);
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 65 } }), Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(result.GeneratedSqlFiles).toEqual([
        'migrations/V202612242359__v1.2.x__Metadata_Sync_Part_1.sql',
        'migrations/V202612250000__v1.2.x__Metadata_Sync_Part_2.sql',
      ]);
    });

    it('H1 regression: fails closed when sync push mutates records but emits no sqlLogPath', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub(),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return {
                ExitCode: 0,
                Stdout: JSON.stringify({ success: true, data: { created: 4, updated: 0, deleted: 0 } }),
                Stderr: '',
              };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(result.Success).toBe(false);
      expect(result.Errors.join('\n')).toContain('emitted no sqlLogPath');
    });

    it('C4 regression: --bake-codegen without --pg-env-file fails closed; with --pg-env-file forwards isolated PG env', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      const denied = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, DryRun: true, BakeCodeGen: true },
        { Git: makeGitStub() },
      );
      expect(denied.Success).toBe(false);
      expect(denied.Errors.join('\n')).toContain('--pg-env-file');

      const envPath = path.join(tempDir, '.env.pg');
      writeFileSync(envPath, 'DB_PLATFORM=postgresql\nPG_DATABASE=pg_bake_db\n');
      let seenPgEnv: NodeJS.ProcessEnv | undefined;

      const result = await RunReleaseMetadataMigration(
        {
          RepoDir: tempDir,
          BakeCodeGen: true,
          PgEnvFile: '.env.pg',
          CheckCodeGenDrift: false,
          Timestamp: '202612241000',
        },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub(),
          RunMjCommand: async (args, _cwd, ctx) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'x.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            if (args[0] === 'migrate' && args[1] === 'convert') {
              seenPgEnv = ctx?.Env;
              expect(args).toContain('--bake-codegen');
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(seenPgEnv?.['DB_PLATFORM']).toBe('postgresql');
      expect(seenPgEnv?.['PG_DATABASE']).toBe('pg_bake_db');
    });

    it('H7/H8/L12 regression: CodeGen drift fails closed when git unavailable, detects dirty edits, deletes new PG files, and restores overwritten pre-existing PG files', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      const pgDir = path.join(tempDir, 'migrations-pg');
      mkdirSync(path.join(pgDir, 'sub'), { recursive: true });
      const newPgFile = path.join(pgDir, 'V202612241010__v1.2.x__Metadata_Sync.pg.sql');
      const preexistingPgFile = path.join(pgDir, 'sub', 'existing.pg.sql');
      writeFileSync(preexistingPgFile, '-- ORIGINAL PRE-EXISTING PG CONTENT\n');

      let snapCalls = 0;
      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, Timestamp: '202612241010' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub({
            GetWorkingTreeSnapshot: () => {
              snapCalls++;
              return snapCalls === 1
                ? { 'packages/Entities/src/generated/entity_subclasses.ts': ' M:hash_before' }
                : { 'packages/Entities/src/generated/entity_subclasses.ts': ' M:hash_after' };
            },
          }),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'x.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            if (args[0] === 'migrate' && args[1] === 'convert') {
              writeFileSync(newPgFile, '-- newly created pg file\n');
              writeFileSync(preexistingPgFile, '-- OVERWRITTEN CONTENT\n');
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(result.Success).toBe(false);
      expect(result.CodeGenDriftFiles).toEqual(['packages/Entities/src/generated/entity_subclasses.ts']);
      expect(existsSync(path.join(tempDir, 'migrations/V202612241010__v1.2.x__Metadata_Sync.sql'))).toBe(false);
      expect(existsSync(newPgFile)).toBe(false);
      // L12: pre-existing overwritten PG file restored to exact original bytes!
      expect(readFileSync(preexistingPgFile, 'utf8')).toBe('-- ORIGINAL PRE-EXISTING PG CONTENT\n');

      // Non-git directory fails closed on drift check (H8)
      const nonGit = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, SkipPg: true, Timestamp: '202612241011' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub({ GetWorkingTreeSnapshot: () => null }),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { created: 0, updated: 0, deleted: 0 } }), Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(nonGit.Success).toBe(false);
      expect(nonGit.Errors.join('\n')).toContain('CodeGen drift check failed closed');
    });
  });

  describe('H5/M-R2-2 real git subdirectory holdback & drift snapshot + H6 signal handling', () => {
    it('H5 & M-R2-2 & L14 regression: real git subdirectory app selects ONLY added/staged/untracked files AND detects edits to already-dirty files', async () => {
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      };
      const runGit = (args: string[]): void => {
        execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: tempDir, env: gitEnv, stdio: 'ignore' });
      };

      runGit(['init']);
      const appSubDir = path.join(tempDir, 'apps', 'acme-crm');
      writeThirdPartyOpenAppFixture(appSubDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: true,
        },
      });
      const shippedPath = path.join(appSubDir, 'migrations', 'V202601010000__v1.0.x__Metadata_Sync.sql');
      writeFileSync(shippedPath, '-- shipped v1.0\n');
      const trackedEntityFile = path.join(appSubDir, 'entity.ts');
      writeFileSync(trackedEntityFile, 'export const v = 1;\n');
      runGit(['add', '.']);
      runGit(['commit', '-m', 'initial release']);
      runGit(['tag', 'v1.0.0']);

      // Modify shipped file (MUST NOT be held back — --diff-filter=A --no-renames only!)
      writeFileSync(shippedPath, '-- shipped v1.0 comment tweak\n');
      // Make trackedEntityFile ALREADY dirty before codegen runs!
      writeFileSync(trackedEntityFile, 'export const v = 2;\n');

      const committedNew = path.join(appSubDir, 'migrations', 'V202612240100__v1.1.x__Metadata_Sync.sql');
      writeFileSync(committedNew, '-- post-tag committed draft\n');
      runGit(['add', 'apps/acme-crm/migrations/V202612240100__v1.1.x__Metadata_Sync.sql']);
      runGit(['commit', '-m', 'unreleased draft']);

      const stagedNew = path.join(appSubDir, 'migrations', 'V202612240200__v1.1.x__Metadata_Sync.sql');
      writeFileSync(stagedNew, '-- post-tag staged draft\n');
      runGit(['add', 'apps/acme-crm/migrations/V202612240200__v1.1.x__Metadata_Sync.sql']);

      const untrackedNew = path.join(appSubDir, 'migrations', 'V202612240300__v1.1.x__Metadata_Sync.sql');
      writeFileSync(untrackedNew, '-- untracked draft\n');

      const discovered = DiscoverUnreleasedMetadataSyncFiles(
        appSubDir,
        'migrations',
        'migrations/V*__Metadata_Sync*.sql',
        'v1.0.0',
        false,
        DefaultReleaseGitInspector,
      );

      expect(discovered.Error).toBeUndefined();
      expect(discovered.Files).toEqual([
        { RelativePath: 'migrations/V202612240100__v1.1.x__Metadata_Sync.sql', IsTracked: true },
        { RelativePath: 'migrations/V202612240200__v1.1.x__Metadata_Sync.sql', IsTracked: true },
        { RelativePath: 'migrations/V202612240300__v1.1.x__Metadata_Sync.sql', IsTracked: false },
      ]);

      // M-R2-2: Verify GetWorkingTreeSnapshot in subdirectory app hashes real file contents (NOT 'DELETED')
      // and catches a further edit by `mj codegen` to the already-dirty tracked file!
      const snapBefore = DefaultReleaseGitInspector.GetWorkingTreeSnapshot(appSubDir);
      expect(snapBefore).not.toBeNull();
      expect(snapBefore!['apps/acme-crm/entity.ts']).not.toContain('DELETED');

      const driftRun = await RunReleaseMetadataMigration(
        { RepoDir: appSubDir, HoldbackUnreleased: false, Timestamp: '202612241100' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: DefaultReleaseGitInspector,
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { created: 0, updated: 0, deleted: 0 } }), Stderr: '' };
            }
            if (args[0] === 'codegen') {
              // Mutate ALREADY-DIRTY file inside subdirectory app!
              writeFileSync(trackedEntityFile, 'export const v = 3;\n');
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(driftRun.Success).toBe(false);
      expect(driftRun.CodeGenDriftFiles).toContain('apps/acme-crm/entity.ts');
    });

    it('H6 regression: registers SIGINT/SIGTERM/SIGHUP BEFORE holdback, aborts child signal, and fails even if process continues', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      const unreleasedFile = 'migrations/V202612240300__v1.2.x__Metadata_Sync.sql';
      const originalContent = '-- must survive SIGTERM\n';
      writeFileSync(path.join(tempDir, unreleasedFile), originalContent);

      const registered = new Map<NodeJS.Signals, () => void>();
      let sawAbortedSignal = false;

      const result = await RunReleaseMetadataMigration(
        { RepoDir: tempDir },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          WriteStderr: () => {},
          Git: makeGitStub({ ListAddedFilesSinceTag: () => [unreleasedFile] }),
          RegisterSignalHandler: (sig, fn) => {
            expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(true);
            registered.set(sig, fn);
          },
          UnregisterSignalHandler: (sig, fn) => {
            if (registered.get(sig) === fn) registered.delete(sig);
          },
          RunMjCommand: async (_args, _cwd, ctx) => {
            expect(existsSync(path.join(tempDir, unreleasedFile))).toBe(false);
            const sigterm = registered.get('SIGTERM');
            expect(sigterm).toBeDefined();
            if (sigterm) sigterm();
            sawAbortedSignal = ctx?.Signal?.aborted === true;
            return { ExitCode: 0, Stdout: 'ignored', Stderr: '' };
          },
        },
      );

      expect(sawAbortedSignal).toBe(true);
      expect(result.Success).toBe(false);
      expect(result.Errors.join('\n')).toContain('SIGTERM');
      expect(readFileSync(path.join(tempDir, unreleasedFile), 'utf8')).toBe(originalContent);
      expect(registered.size).toBe(0);
    });
  });

  describe('SplitMigrationSqlAtGoBatches (unified lexer)', () => {
    it('splits at top-level GO batch boundaries, preserves CRLF, repeats headers, and ignores GO in strings/comments/brackets', () => {
      const sql = [
        '-- mj-app-schema: acme_crm',
        '-- Header comment',
        "EXEC [${flyway:defaultSchema}].spCreateDoc @Body = N'Line 1",
        'GO',
        "Line 3';",
        'GO',
        '/* Block comment',
        'GO',
        '*/',
        "SELECT [User's Name] FROM [${flyway:defaultSchema}].Account;",
        'GO',
        'EXEC [${mjSchema}].spCreateAction;',
        'GO',
      ].join('\r\n');

      const partsAt9 = SplitMigrationSqlAtGoBatches(sql, 9);
      expect(partsAt9.length).toBe(2);
      for (const part of partsAt9) {
        expect(part).toContain('-- mj-app-schema: acme_crm');
        expect(part).toContain('\r\n');
      }
      expect(partsAt9[0]).toContain("N'Line 1\r\nGO\r\nLine 3'");
      expect(partsAt9[1]).toContain('/* Block comment\r\nGO\r\n*/');
      expect(partsAt9[1]).toContain("SELECT [User's Name]");
    });
  });

  describe('M-R3-1 & L-R3-1..L-R3-7 Round 3 regressions', () => {
    it('M-R3-1 & L-R3-5: default fresh-DB check runs child check-fresh-db inside RepoDir with RepoDir/.env overlay and reads mj.config.cjs', async () => {
      const appDir = path.join(tempDir, 'external-open-app');
      writeThirdPartyOpenAppFixture(appDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      writeFileSync(path.join(appDir, '.env'), 'DB_DATABASE=app_isolated_fresh_db\n');
      writeFileSync(path.join(appDir, 'mj.config.cjs'), "module.exports = { coreSchema: 'app_custom_core' };\n");

      const calls: Array<{ Args: string[]; Cwd: string; Db: string | undefined }> = [];
      const result = await RunReleaseMetadataMigration(
        { RepoDir: appDir, Timestamp: '202612241400' },
        {
          // Intentionally OMIT CheckTargetSchemaFreshness to exercise the real default child CLI path!
          Git: makeGitStub(),
          RunMjCommand: async (args, cwd, ctx) => {
            calls.push({ Args: args, Cwd: cwd, Db: ctx?.Env?.['DB_DATABASE'] });
            if (args[0] === 'release' && args[1] === 'check-fresh-db') {
              return {
                ExitCode: 0,
                Stdout: JSON.stringify({ IsFresh: true, AppliedCount: 0, HighestVersion: null, TargetSchema: 'acme_crm' }),
                Stderr: '',
              };
            }
            if (args[0] === 'sync' && args[1] === 'push') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'out.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(result.Success, result.Errors.join('\n')).toBe(true);
      expect(result.CoreSchema).toBe('app_custom_core');
      expect(calls[0].Args).toEqual(['release', 'check-fresh-db', '--schema', 'acme_crm', '--json']);
      // Every child invocation (check-fresh-db, migrate, sync push) ran in appDir with appDir/.env DB_DATABASE!
      for (const call of calls) {
        expect(call.Cwd).toBe(appDir);
        expect(call.Db).toBe('app_isolated_fresh_db');
      }
      const syncCall = calls.find((c) => c.Args[0] === 'sync');
      expect(syncCall?.Args).toContain('--core-schema');
      expect(syncCall?.Args[syncCall.Args.indexOf('--core-schema') + 1]).toBe('app_custom_core');

      // When mj.config.cjs does NOT specify coreSchema, runner must NOT forward a guessed --core-schema __mj!
      const appDirNoCore = path.join(tempDir, 'default-core-app');
      writeThirdPartyOpenAppFixture(appDirNoCore, {
        metadataSync: { enabled: true, includedDirs: ['metadata'], migrationsDir: 'migrations', pgConvert: false, verifyCodeGenNoDrift: false },
      });
      const prevEnvCore = process.env['MJ_CORE_SCHEMA'];
      delete process.env['MJ_CORE_SCHEMA'];
      try {
        const dryDefault = await RunReleaseMetadataMigration(
          { RepoDir: appDirNoCore, DryRun: true },
          { Git: makeGitStub() },
        );
        expect(dryDefault.Success, dryDefault.Errors.join('\n')).toBe(true);
        const pushPlan = dryDefault.PlannedSteps.find((s) => s.Step === 'sync-push');
        expect(pushPlan?.Args).not.toContain('--core-schema');
      } finally {
        if (prevEnvCore !== undefined) process.env['MJ_CORE_SCHEMA'] = prevEnvCore;
      }
    });

    it('L-R3-1: refuses to generate a migration whose filename collides with a held-back file AND refuses to overwrite an existing file on restore', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
          migrationsDir: 'migrations',
          pgConvert: false,
          verifyCodeGenNoDrift: false,
        },
      });
      const collidingFile = 'migrations/V202612241500__v1.2.x__Metadata_Sync.sql';
      const originalDraft = '-- original draft content\n';
      writeFileSync(path.join(tempDir, collidingFile), originalDraft);

      const collideRun = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, Timestamp: '202612241500' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          WriteStderr: () => {},
          Git: makeGitStub({ ListUntrackedFiles: () => [collidingFile] }),
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'c.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );
      expect(collideRun.Success).toBe(false);
      expect(collideRun.Errors.join('\n')).toContain('collides with an existing or held-back migration');
      // Original held-back draft was restored untouched!
      expect(readFileSync(path.join(tempDir, collidingFile), 'utf8')).toBe(originalDraft);

      // Direct non-overwrite check on RestoreHeldBackFilesSync
      const session = CreateHoldbackSession(tempDir, [{ RelativePath: collidingFile, IsTracked: false }], () => {});
      writeFileSync(path.join(tempDir, collidingFile), '-- newly created file occupying same path\n');
      const restoreRes = RestoreHeldBackFilesSync(session);
      expect(restoreRes.Errors.length).toBe(1);
      expect(restoreRes.Errors[0]).toContain('will not overwrite');
      // Both the occupying file AND the backup remain intact!
      expect(readFileSync(path.join(tempDir, collidingFile), 'utf8')).toBe('-- newly created file occupying same path\n');
      expect(readFileSync(session.Entries[0].BackupAbsPath, 'utf8')).toBe(originalDraft);
      // CleanupHoldbackTempDirSync refuses to delete while backup remains in files/
      CleanupHoldbackTempDirSync(session);
      expect(existsSync(session.Entries[0].BackupAbsPath)).toBe(true);
    });

    it('L-R3-3 & L-R3-7: creates .mj-release/.gitignore, recovers after checkout path relocation, and rejects tampered traversal paths', async () => {
      writeThirdPartyOpenAppFixture(tempDir);
      const draftRel = 'migrations/V202612241600__v1.2.x__Metadata_Sync.sql';
      const draftBody = '-- portable recovery draft\n';
      writeFileSync(path.join(tempDir, draftRel), draftBody);

      const session = CreateHoldbackSession(tempDir, [{ RelativePath: draftRel, IsTracked: false }], () => {});
      // L-R3-7: .mj-release/.gitignore created automatically
      expect(readFileSync(path.join(tempDir, MJ_RELEASE_STATE_DIR, '.gitignore'), 'utf8')).toContain('*');

      // Simulate checkout moved to a different mount by mutating stored absolute paths in holdback-journal.json
      const journal = JSON.parse(readFileSync(session.JournalPath, 'utf8')) as {
        RepoDir: string;
        TempDir: string;
        Entries: Array<{ OriginalAbsPath: string; BackupAbsPath: string; RelativePath: string }>;
      };
      journal.RepoDir = '/stale/old/mount';
      journal.TempDir = '/stale/old/mount/.mj-release/holdback/old';
      journal.Entries[0].OriginalAbsPath = '/stale/old/mount/migrations/old.sql';
      journal.Entries[0].BackupAbsPath = '/stale/old/mount/.mj-release/holdback/old/files/old.sql';
      writeFileSync(session.JournalPath, JSON.stringify(journal, null, 2));

      // --recover-holdback reconstructs paths from current repoDir + SessionDir + RelativePath!
      const recovered = await RunReleaseMetadataMigration({ RepoDir: tempDir, RecoverHoldback: true });
      expect(recovered.Success, recovered.Errors.join('\n')).toBe(true);
      expect(readFileSync(path.join(tempDir, draftRel), 'utf8')).toBe(draftBody);

      // Tampered journal with traversal path MUST be rejected
      const badDir = path.join(tempDir, HOLDBACK_ROOT_RELATIVE_DIR, 'run-tampered');
      mkdirSync(badDir, { recursive: true });
      writeFileSync(
        path.join(badDir, HOLDBACK_JOURNAL_FILE_NAME),
        JSON.stringify({
          Status: 'active',
          RepoDir: tempDir,
          TempDir: badDir,
          Entries: [{ RelativePath: '../../etc/passwd', OriginalAbsPath: '/etc/passwd', BackupAbsPath: '/tmp/x', IsTracked: false, Restored: false }],
        }),
      );
      const tamperedRecovery = await RunReleaseMetadataMigration({ RepoDir: tempDir, RecoverHoldback: true });
      expect(tamperedRecovery.Success).toBe(false);
      expect(tamperedRecovery.Errors.join('\n')).toContain('unsafe relative path');
    });

    it('L-R3-6: SIGTERM during pg-convert rolls back newly created AND overwritten .pg.sql files immediately inside signal handler', async () => {
      writeThirdPartyOpenAppFixture(tempDir, {
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          migrationsDir: 'migrations',
          pgMigrationsDir: 'migrations-pg',
          pgConvert: true,
          verifyCodeGenNoDrift: false,
        },
      });
      const pgDir = path.join(tempDir, 'migrations-pg');
      mkdirSync(pgDir, { recursive: true });
      const existingPg = path.join(pgDir, 'existing.pg.sql');
      const newPg = path.join(pgDir, 'V202612241700__v1.2.x__Metadata_Sync.pg.sql');
      writeFileSync(existingPg, '-- ORIGINAL PG\n');

      const registered = new Map<NodeJS.Signals, () => void>();
      let existedRightAfterSignal = true;
      let existingRestoredRightAfterSignal = '';

      const res = await RunReleaseMetadataMigration(
        { RepoDir: tempDir, Timestamp: '202612241700' },
        {
          CheckTargetSchemaFreshness: FRESH_DB_CHECK,
          Git: makeGitStub(),
          RegisterSignalHandler: (sig, fn) => registered.set(sig, fn),
          UnregisterSignalHandler: (sig, fn) => {
            if (registered.get(sig) === fn) registered.delete(sig);
          },
          RunMjCommand: async (args) => {
            if (args[0] === 'sync') {
              const dirIdx = args.indexOf('--sql-log-dir');
              const logFile = path.join(args[dirIdx + 1], 'p.sql');
              writeFileSync(logFile, 'EXEC [${flyway:defaultSchema}].spCreateAccount;\n');
              return { ExitCode: 0, Stdout: JSON.stringify({ success: true, data: { sqlLogPath: logFile, created: 1 } }), Stderr: '' };
            }
            if (args[0] === 'migrate' && args[1] === 'convert') {
              writeFileSync(newPg, '-- NEW PG\n');
              writeFileSync(existingPg, '-- OVERWRITTEN PG\n');
              // Fire SIGTERM BEFORE pg-convert returns (simulating real signal before re-raise!)
              const sigterm = registered.get('SIGTERM');
              if (sigterm) sigterm();
              existedRightAfterSignal = existsSync(newPg);
              existingRestoredRightAfterSignal = readFileSync(existingPg, 'utf8');
              return { ExitCode: 0, Stdout: 'ignored', Stderr: '' };
            }
            return { ExitCode: 0, Stdout: 'ok', Stderr: '' };
          },
        },
      );

      expect(res.Success).toBe(false);
      expect(existedRightAfterSignal).toBe(false);
      expect(existingRestoredRightAfterSignal).toBe('-- ORIGINAL PG\n');
    });
  });
});
