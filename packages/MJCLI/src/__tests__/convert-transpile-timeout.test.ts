import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '@oclif/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BitColumnRef, MJPostgresTranspilerOptions } from '@memberjunction/sqlglot-ts';

const ctorCalls: Array<MJPostgresTranspilerOptions | undefined> = [];
const collectedSqlInputs: string[] = [];

vi.mock('@memberjunction/sqlglot-ts', () => {
  class MockMJPostgresTranspiler {
    constructor(options?: MJPostgresTranspilerOptions) {
      ctorCalls.push(options);
    }
    async preflight(): Promise<void> {}
    async collectBitColumns(sql: string): Promise<BitColumnRef[]> {
      collectedSqlInputs.push(sql);
      return [['widget', 'isactive']];
    }
  }
  return { MJPostgresTranspiler: MockMJPostgresTranspiler };
});

import MigrateConvert from '../commands/migrate/convert.js';
import MigrateRebake from '../commands/migrate/rebake.js';

interface TranspilerBuilderCommand {
  buildTranspiler(sourceDir: string, timeoutMs?: number): Promise<unknown>;
}

const stubConfig = {} as unknown as Config;

function withMultiEraFixture(fn: (v6Dir: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mjcli-timeout-test-'));
  const v5 = path.join(root, 'migrations', 'v5');
  const v6 = path.join(root, 'migrations', 'v6');
  fs.mkdirSync(v5, { recursive: true });
  fs.mkdirSync(v6, { recursive: true });
  fs.writeFileSync(path.join(v5, 'B202607091514__v5.46.x__Baseline.sql'), 'CREATE TABLE [__mj].[Widget] ([IsActive] BIT);');
  fs.writeFileSync(path.join(v6, 'V202608041347__v6.1.x__Feature.sql'), 'SELECT 1;');
  return fn(v6).finally(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
}

describe('--transpile-timeout forwarding to MJPostgresTranspiler (#5363)', () => {
  beforeEach(() => {
    ctorCalls.length = 0;
    collectedSqlInputs.length = 0;
  });

  it('MigrateConvert.buildTranspiler forwards timeoutMs to BOTH probe and main transpiler and collects bit columns from sibling v5 baseline', async () => {
    await withMultiEraFixture(async (v6Dir) => {
      const cmd = new MigrateConvert([], stubConfig) as unknown as TranspilerBuilderCommand;
      await cmd.buildTranspiler(v6Dir, 300_000);

      expect(ctorCalls).toHaveLength(2);
      expect(ctorCalls[0]).toEqual({ timeoutMs: 300_000 });
      expect(ctorCalls[1]).toEqual({
        extraBitColumns: [['widget', 'isactive']],
        timeoutMs: 300_000,
      });
      expect(collectedSqlInputs).toEqual(['CREATE TABLE [__mj].[Widget] ([IsActive] BIT);']);
    });
  });

  it('MigrateRebake.buildTranspiler forwards timeoutMs to BOTH probe and main transpiler and collects bit columns from sibling v5 baseline', async () => {
    await withMultiEraFixture(async (v6Dir) => {
      const cmd = new MigrateRebake([], stubConfig) as unknown as TranspilerBuilderCommand;
      await cmd.buildTranspiler(v6Dir, 450_000);

      expect(ctorCalls).toHaveLength(2);
      expect(ctorCalls[0]).toEqual({ timeoutMs: 450_000 });
      expect(ctorCalls[1]).toEqual({
        extraBitColumns: [['widget', 'isactive']],
        timeoutMs: 450_000,
      });
      expect(collectedSqlInputs).toEqual(['CREATE TABLE [__mj].[Widget] ([IsActive] BIT);']);
    });
  });

  it('passes timeoutMs: undefined when --transpile-timeout is omitted', async () => {
    await withMultiEraFixture(async (v6Dir) => {
      const cmd = new MigrateConvert([], stubConfig) as unknown as TranspilerBuilderCommand;
      await cmd.buildTranspiler(v6Dir, undefined);

      expect(ctorCalls).toHaveLength(2);
      expect(ctorCalls[0]).toEqual({ timeoutMs: undefined });
      expect(ctorCalls[1]).toEqual({
        extraBitColumns: [['widget', 'isactive']],
        timeoutMs: undefined,
      });
    });
  });
});
