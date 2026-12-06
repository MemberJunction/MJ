import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIT_METRICS,
  AuditUiPrimitivesAdoption,
  CountPrimitiveUsagesInText,
  FormatAdoptionReportText,
  ParseCliArgs,
  RunCli,
} from '../audit-ui-primitives-adoption.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('../audit-ui-primitives-adoption.mjs', import.meta.url));

function writeFixtureFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

describe('audit-ui-primitives-adoption', () => {
  let tempRoot;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-primitives-audit-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  describe('CountPrimitiveUsagesInText', () => {
    it('counts all 9 tracked primitive patterns accurately without tag-prefix false positives', () => {
      const sample = [
        "import { ComputeSurfaceProps } from '@memberjunction/ui-primitives-core/core';",
        "import '@memberjunction/ui-primitives-core/tokens.css';",
        "const rn = require('@memberjunction/ui-primitives-core/react-native');",
        "@import '@memberjunction/ui-primitives-core/primitives.css';",
        '<mj-surface Level="base">',
        '  <mj-card Level="elevated">',
        '    <mj-stat-tile Label="Active"></mj-stat-tile>',
        '    <mj-metric Label="Total" Value={10}></mj-metric>',
        '    <mj-badge Tone="info">New</mj-badge>',
        '    <mj-row Density="md"><mj-icon Name="check" /></mj-row>',
        '  </mj-card>',
        '</mj-surface>',
        '<!-- Legacy non-primitive components must NOT match -->',
        '<mj-card-grid><mj-icon-picker /><mj-row-group /></mj-card-grid>',
        'const Card = props.primitives.Card;',
        'const { Badge } = props.primitives;',
      ].join('\n');

      const counts = CountPrimitiveUsagesInText(sample);
      expect(counts.mjSurface).toBe(1);
      expect(counts.mjCard).toBe(1);
      expect(counts.mjStatTile).toBe(1);
      expect(counts.mjMetric).toBe(1);
      expect(counts.mjBadge).toBe(1);
      expect(counts.mjRow).toBe(1);
      expect(counts.mjIcon).toBe(1);
      expect(counts.propsPrimitives).toBe(2);
      expect(counts.uiPrimitivesCoreImports).toBe(4);
      expect(counts.total).toBe(13);
    });

    it('returns zero counts for empty or unrelated text', () => {
      const counts = CountPrimitiveUsagesInText('<div>Hello world</div>');
      expect(counts.total).toBe(0);
      for (const metric of AUDIT_METRICS) {
        expect(counts[metric.key]).toBe(0);
      }
    });
  });

  describe('AuditUiPrimitivesAdoption', () => {
    it('returns zero usages when packages/ is missing or contains no primitive usages', () => {
      const missingPackagesReport = AuditUiPrimitivesAdoption({ rootDir: tempRoot });
      expect(missingPackagesReport.packagesDirExists).toBe(false);
      expect(missingPackagesReport.scannedFiles).toBe(0);
      expect(missingPackagesReport.packagesWithAdoption).toBe(0);
      expect(missingPackagesReport.totals.total).toBe(0);
      expect(missingPackagesReport.packages).toEqual([]);

      writeFixtureFile(
        tempRoot,
        'packages/plain-pkg/package.json',
        JSON.stringify({ name: '@fixture/plain-pkg', version: '1.0.0' }),
      );
      writeFixtureFile(
        tempRoot,
        'packages/plain-pkg/src/index.ts',
        'export const answer = 42;\n',
      );

      const zeroUsageReport = AuditUiPrimitivesAdoption({ rootDir: tempRoot });
      expect(zeroUsageReport.packagesDirExists).toBe(true);
      expect(zeroUsageReport.scannedFiles).toBe(1);
      expect(zeroUsageReport.matchedFiles).toBe(0);
      expect(zeroUsageReport.packagesScanned).toBe(1);
      expect(zeroUsageReport.packagesWithAdoption).toBe(0);
      expect(zeroUsageReport.totals.total).toBe(0);
      expect(zeroUsageReport.packages).toEqual([]);
    });

    it('aggregates sorted per-package and total counts across multiple packages', () => {
      // Write z-pkg before a-pkg to verify sorting is alphabetical, not insertion/filesystem order.
      writeFixtureFile(
        tempRoot,
        'packages/z-pkg/package.json',
        JSON.stringify({ name: '@fixture/zeta-react', version: '1.0.0' }),
      );
      writeFixtureFile(
        tempRoot,
        'packages/z-pkg/src/widget.tsx',
        [
          "import { Surface } from '@memberjunction/ui-primitives-core/react';",
          'export function Widget(props) {',
          '  const { Card, Badge } = props.primitives;',
          '  return <Surface><Card><Badge>Ok</Badge></Card></Surface>;',
          '}',
        ].join('\n'),
      );

      writeFixtureFile(
        tempRoot,
        'packages/a-pkg/nested/package.json',
        JSON.stringify({ name: '@fixture/alpha-angular', version: '1.0.0' }),
      );
      writeFixtureFile(
        tempRoot,
        'packages/a-pkg/nested/src/home.component.html',
        [
          '<mj-surface Level="base">',
          '  <mj-stat-tile Label="Open"></mj-stat-tile>',
          '  <mj-stat-tile Label="Closed"></mj-stat-tile>',
          '  <mj-card><mj-metric Label="ARR" Value="$1M"></mj-metric></mj-card>',
          '  <mj-row><mj-icon Name="bolt"></mj-icon><mj-badge>Live</mj-badge></mj-row>',
          '</mj-surface>',
        ].join('\n'),
      );
      writeFixtureFile(
        tempRoot,
        'packages/a-pkg/nested/src/home.component.ts',
        "import { MJSurfaceComponent } from '@memberjunction/ui-primitives-core/angular';\n",
      );

      const report = AuditUiPrimitivesAdoption({ rootDir: tempRoot });
      expect(report.packagesScanned).toBe(2);
      expect(report.packagesWithAdoption).toBe(2);
      expect(report.matchedFiles).toBe(3);

      expect(report.packages.map((p) => p.packageName)).toEqual([
        '@fixture/alpha-angular',
        '@fixture/zeta-react',
      ]);

      const alpha = report.packages[0];
      expect(alpha.packagePath).toBe('packages/a-pkg/nested');
      expect(alpha.counts).toEqual({
        mjSurface: 1,
        mjCard: 1,
        mjStatTile: 2,
        mjMetric: 1,
        mjBadge: 1,
        mjRow: 1,
        mjIcon: 1,
        propsPrimitives: 0,
        uiPrimitivesCoreImports: 1,
        total: 9,
      });

      const zeta = report.packages[1];
      expect(zeta.packagePath).toBe('packages/z-pkg');
      expect(zeta.counts).toEqual({
        mjSurface: 0,
        mjCard: 0,
        mjStatTile: 0,
        mjMetric: 0,
        mjBadge: 0,
        mjRow: 0,
        mjIcon: 0,
        propsPrimitives: 1,
        uiPrimitivesCoreImports: 1,
        total: 2,
      });

      expect(report.totals).toEqual({
        mjSurface: 1,
        mjCard: 1,
        mjStatTile: 2,
        mjMetric: 1,
        mjBadge: 1,
        mjRow: 1,
        mjIcon: 1,
        propsPrimitives: 1,
        uiPrimitivesCoreImports: 2,
        total: 11,
      });

      const textSummary = FormatAdoptionReportText(report);
      expect(textSummary).toContain('@fixture/alpha-angular');
      expect(textSummary).toContain('@fixture/zeta-react');
      expect(textSummary).toContain('Total matches: 11');
    });

    it('skips node_modules, dist, .git, and non-code documentation/declaration files', () => {
      writeFixtureFile(
        tempRoot,
        'packages/app/package.json',
        JSON.stringify({ name: '@fixture/app', version: '1.0.0' }),
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/src/view.html',
        '<mj-card><mj-badge>1</mj-badge></mj-card>\n',
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/node_modules/some-dep/index.ts',
        "import '@memberjunction/ui-primitives-core/core';\n<mj-surface />\n",
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/dist/view.js',
        "import '@memberjunction/ui-primitives-core/react';\nconst x = props.primitives;\n",
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/.git/hooks/pre-commit.js',
        '<mj-stat-tile /><mj-metric />\n',
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/README.md',
        'Use `<mj-surface>` and `props.primitives`.\n',
      );
      writeFixtureFile(
        tempRoot,
        'packages/app/src/types.d.ts',
        "import '@memberjunction/ui-primitives-core/core';\n",
      );

      const report = AuditUiPrimitivesAdoption({ rootDir: tempRoot });
      expect(report.scannedFiles).toBe(1);
      expect(report.totals.total).toBe(2);
      expect(report.totals.mjCard).toBe(1);
      expect(report.totals.mjBadge).toBe(1);
      expect(report.totals.mjSurface).toBe(0);
      expect(report.totals.propsPrimitives).toBe(0);
      expect(report.totals.uiPrimitivesCoreImports).toBe(0);
    });
  });

  describe('CLI (--json and --root)', () => {
    it('parses --json and --root=<dir> flags accurately', () => {
      const parsed = ParseCliArgs(['--json', `--root=${tempRoot}`]);
      expect(parsed.json).toBe(true);
      expect(parsed.rootDir).toBe(path.resolve(tempRoot));

      expect(() => ParseCliArgs(['--root='])).toThrow(/Missing directory path/);
      expect(() => ParseCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI argument/);
    });

    it('invokes CLI subprocess with --json and --root=<dir> and returns deterministic JSON', () => {
      writeFixtureFile(
        tempRoot,
        'packages/mobile/package.json',
        JSON.stringify({ name: '@fixture/mobile', version: '1.0.0' }),
      );
      writeFixtureFile(
        tempRoot,
        'packages/mobile/src/tokens.ts',
        "import { MJ_SPACING } from '@memberjunction/ui-primitives-core/core';\n",
      );

      const stdout = execFileSync('node', [SCRIPT_PATH, '--json', `--root=${tempRoot}`], {
        encoding: 'utf8',
      });
      const parsed = JSON.parse(stdout);
      expect(parsed.root).toBe(path.resolve(tempRoot));
      expect(parsed.packagesWithAdoption).toBe(1);
      expect(parsed.totals.uiPrimitivesCoreImports).toBe(1);
      expect(parsed.totals.total).toBe(1);
      expect(parsed.packages[0].packageName).toBe('@fixture/mobile');
    });

    it('returns exit code 0 on --help and 1 on invalid CLI arguments', () => {
      const out = [];
      const err = [];
      const helpCode = RunCli(['--help'], {
        stdout: (msg) => out.push(msg),
        stderr: (msg) => err.push(msg),
      });
      expect(helpCode).toBe(0);
      expect(out[0]).toContain('--json');

      const badCode = RunCli(['--bogus'], {
        stdout: (msg) => out.push(msg),
        stderr: (msg) => err.push(msg),
      });
      expect(badCode).toBe(1);
      expect(err[0]).toContain('Unknown CLI argument');
    });
  });
});
