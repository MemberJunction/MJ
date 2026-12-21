import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { FindUnmarkedBases, ScanSource } from '../check-requires-subclass.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'check-requires-subclass.mjs');

const BASE = 'export abstract class BaseJob { public abstract Execute(): void; }';
const CALL = "const job = MJGlobal.Instance.ClassFactory.CreateInstance<BaseJob>(BaseJob, type.DriverClass);";

/** Writes `files` ({ path: text }) to a new folder and returns it. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'requires-subclass-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const unmarkedIn = (files) => FindUnmarkedBases(tree(files)).unmarked.map((u) => u.name);

describe('ScanSource', () => {
  it('reads either marker, with other decorators beside it', () => {
    const src = `@Other()\n@RequiresSubclass()\n${BASE}\n@OptionalKeyedSpecialization()\nexport abstract class B { abstract X: string; }`;
    expect(ScanSource(src).classes.map((c) => [c.name, c.marked])).toEqual([['BaseJob', true], ['B', true]]);
  });

  it('does not take a marker named in a comment for a decorator', () => {
    expect(ScanSource(`/** @RequiresSubclass() */\n${BASE}`).classes[0].marked).toBe(false);
  });
});

describe('FindUnmarkedBases', () => {
  it('finds a base resolved in another file than the one that declares it (#7922)', () => {
    expect(unmarkedIn({ 'a/src/BaseJob.ts': BASE, 'b/src/Engine.ts': CALL })).toEqual(['BaseJob']);
  });

  it.each(['CreateInstanceAsync', 'TryCreateInstance', 'TryCreateInstanceAsync'])('covers %s', (method) => {
    expect(unmarkedIn({ 'a.ts': BASE, 'b.ts': `factory.${method}(BaseJob, key);` })).toEqual(['BaseJob']);
  });

  it.each([
    ['@RegisterClass(BaseJob, "Nightly")\nexport class Nightly extends BaseJob { Execute() {} }'],
    ['MJGlobal.Instance.ClassFactory.Register(BaseJob, Nightly, "Nightly");'],
  ])('finds a base only its subclasses name, because the call passes it in a variable: %s', (source) => {
    expect(unmarkedIn({ 'a.ts': BASE, 'b.ts': source, 'c.ts': 'factory.TryCreateInstance(this.DriverBaseClass, key);' })).toEqual(['BaseJob']);
  });

  it('finds an abstract class that inherits its abstract member, since the marker is not inherited', () => {
    const files = (body) => ({ 'a.ts': `@RequiresSubclass()\n${BASE}`, 'b.ts': `export abstract class AppJob extends BaseJob { ${body} }`, 'c.ts': 'f.CreateInstance(AppJob, key);' });
    expect(unmarkedIn(files(''))).toEqual(['AppJob']);
    expect(unmarkedIn(files('public Execute(): void {}'))).toEqual([]);
  });

  it('accepts a marked base', () => {
    expect(unmarkedIn({ 'a.ts': `@RequiresSubclass()\n${BASE}`, 'b.ts': CALL })).toEqual([]);
  });

  it('ignores a base the factory never resolves, and one with no abstract members', () => {
    expect(unmarkedIn({ 'a.ts': BASE })).toEqual([]);
    expect(unmarkedIn({ 'a.ts': 'export abstract class BaseJob { public Execute(): void {} }', 'b.ts': CALL })).toEqual([]);
  });

  it('ignores tests, generated code and build output', () => {
    expect(unmarkedIn({ 'a.ts': BASE, 'src/__tests__/b.ts': CALL, 'dist/b.ts': CALL, 'generated/b.ts': CALL, 'c.test.ts': CALL })).toEqual([]);
  });
});

describe('the command', () => {
  const run = (files, bases) => {
    const root = tree(files);
    const baseline = join(tree({ 'baseline.json': JSON.stringify({ bases }) }), 'baseline.json');
    const r = spawnSync('node', [SCRIPT, '--root', root, '--baseline', baseline], { encoding: 'utf8' });
    return { status: r.status, output: r.stdout + r.stderr };
  };

  it('fails on a new unmarked base and names its place and the fix', () => {
    const r = run({ 'a/BaseJob.ts': BASE, 'b.ts': CALL }, []);
    expect(r.status).toBe(1);
    expect(r.output).toContain('a/BaseJob.ts:1');
    expect(r.output).toContain('@RequiresSubclass()');
  });

  it('passes on a base that is in the baseline', () => {
    expect(run({ 'a.ts': BASE, 'b.ts': CALL }, ['a.ts#BaseJob']).status).toBe(0);
  });

  it('does not let a baseline entry excuse a class of the same name in another file', () => {
    const r = run({ 'a.ts': BASE, 'new/b.ts': BASE, 'c.ts': CALL }, ['a.ts#BaseJob']);
    expect(r.status).toBe(1);
    expect(r.output).toContain('new/b.ts:1');
  });

  it('fails on a baseline entry that is no longer needed, so the list can only shrink', () => {
    const r = run({ 'a.ts': `@RequiresSubclass()\n${BASE}`, 'b.ts': CALL }, ['a.ts#BaseJob']);
    expect(r.status).toBe(1);
    expect(r.output).toContain('Remove it');
  });

  it('fails when it finds nothing to scan', () => {
    expect(run({}, []).status).toBe(1);
  });

  it('passes on the repository as it is', () => {
    const r = spawnSync('node', [SCRIPT], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});
