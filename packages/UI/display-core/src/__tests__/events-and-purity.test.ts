import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MJEventArgs as CoreMJEventArgs,
  MJCancellableEventArgs as CoreMJCancellableEventArgs,
} from '@memberjunction/ui-primitives-core/core';
import { MJEventArgs, MJCancellableEventArgs } from '../index.js';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === '__tests__' || entry === 'dist' || entry === 'node_modules') continue;
      out.push(...collectSourceFiles(full));
    } else if (full.endsWith('.ts') && !full.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('L0 Event Identity & Zero-MJ/Zero-Framework Purity', () => {
  it('re-exports exact MJEventArgs and MJCancellableEventArgs class identity without duplication', () => {
    expect(MJEventArgs).toBe(CoreMJEventArgs);
    expect(MJCancellableEventArgs).toBe(CoreMJCancellableEventArgs);

    const evt = new MJCancellableEventArgs('display-host');
    expect(evt).toBeInstanceOf(CoreMJEventArgs);
    expect(evt).toBeInstanceOf(CoreMJCancellableEventArgs);
    expect(evt.Cancel).toBe(false);
    expect(evt.Handled).toBe(false);
    evt.Cancel = true;
    evt.CancelReason = 'Blocked by container';
    expect(evt.CancelReason).toBe('Blocked by container');
  });

  it('contains zero forbidden framework, MJ runtime, or dhtmlx-gantt imports across src/', () => {
    const pkgRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));
    const srcFiles = collectSourceFiles(resolve(pkgRoot, 'src'));
    const forbiddenSpecs = [
      /^@angular\//,
      /^react($|\/)/,
      /^react-native($|\/)/,
      /^@memberjunction\/core($|\/|-entities)/,
      /^@memberjunction\/global($|\/)/,
      /^dhtmlx-gantt($|\/)/,
      /^ag-grid-enterprise($|\/)/,
    ];
    const importRe = /(?:from|import)\s+['"]([^'"]+)['"]/g;
    const violations: string[] = [];

    for (const file of srcFiles) {
      const text = readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(text)) !== null) {
        const spec = match[1] ?? '';
        if (forbiddenSpecs.some((re) => re.test(spec))) {
          violations.push(`${file} imports forbidden module '${spec}'`);
        }
      }
      if (/dhtmlx-gantt/i.test(text)) {
        violations.push(`${file} references forbidden library 'dhtmlx-gantt'`);
      }
    }

    expect(violations).toEqual([]);
  });
});
