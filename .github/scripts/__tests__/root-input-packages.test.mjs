import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { globToRegExp, packagesReading, packagesWithRootInputs } from '../root-input-packages.mjs';

const packages = packagesWithRootInputs();

describe('packages that read changed repo-root files', () => {
   it('matches globs the way turbo inputs do', () => {
      expect(globToRegExp('metadata/**').test('metadata/prompts/templates/a.md')).toBe(true);
      expect(globToRegExp('metadata/**').test('metadata-optional/a.json')).toBe(false);
      expect(globToRegExp('metadata/queries/SQL/lock-*.sql').test('metadata/queries/SQL/lock-open.sql')).toBe(true);
      expect(globToRegExp('metadata/queries/SQL/lock-*.sql').test('metadata/queries/SQL/lock-a/b.sql')).toBe(false);
      expect(globToRegExp('.mj-standards.json').test('xmj-standards.json')).toBe(false);
   });

   it('selects ai-agents for the prompt files #8076 changed', () => {
      expect(
         packagesReading(['metadata/prompts/templates/realtime/co-agent-interactive-surface-framing.template.md'], packages),
      ).toContain('@memberjunction/ai-agents');
   });

   it('selects only the packages that declare the file, and none for an ordinary source file', () => {
      expect(packagesReading(['guides/RUBRICS_GUIDE.md'], packages)).toEqual(['@memberjunction/core-entities-server']);
      expect(packagesReading(['packages/MJCore/src/index.ts', 'README.md'], packages)).toEqual([]);
   });

   it('prints turbo filters from the command line', () => {
      const script = fileURLToPath(new URL('../root-input-packages.mjs', import.meta.url));
      const result = spawnSync('node', [script], { input: 'guides/RUBRICS_GUIDE.md\n', encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('--filter=@memberjunction/core-entities-server\n');
   });

   // The path list decides whether the unit-test lanes run at all, so a declared input it misses
   // would skip the tests this selection adds.
   it('runs the unit-test lanes for every declared input', () => {
      const workflow = readFileSync(new URL('../../workflows/test.yml', import.meta.url), 'utf8');
      const paths = workflow
         .split("<<'PATHS'\n")[1]
         .split(/^ *PATHS$/m)[0]
         .split('\n')
         .map(line => line.trim())
         .filter(line => line && !line.startsWith('#'));
      const covers = input => paths.some(path => path === input || (path.endsWith('/**') && input.startsWith(path.slice(0, -2))));
      const missing = new Set(packages.flatMap(({ inputs }) => inputs).filter(input => !covers(input)));
      expect([...missing]).toEqual([]);
   });
});
