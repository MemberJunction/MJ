import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { MANIFEST_SCRIPTS, packagesFromDryRun, scriptsInScope } from '../regenerate-manifests-in-scope.mjs';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const rootScripts = JSON.parse(read('package.json')).scripts;

/** The package.json of the app a root manifest script generates for. */
function owner(script) {
   const appDir = rootScripts[script].match(/--appDir \.\/(\S+)/)[1];
   return JSON.parse(read(`${appDir}/package.json`)).name;
}

describe('PR-scope manifest regeneration', () => {
   it('maps each owning package to the root script that generates its manifest', () => {
      for (const [name, script] of MANIFEST_SCRIPTS) expect(owner(script)).toBe(name);
   });

   it('covers every root script that writes a committed manifest', () => {
      const committed = /mj-class-registrations\.ts|lazy-feature-config\.ts/;
      const expected = Object.keys(rootScripts).filter(key => key.startsWith('mj:manifest:') && committed.test(rootScripts[key]));
      expect(MANIFEST_SCRIPTS.map(([, script]) => script).sort()).toEqual(expected.sort());
   });

   it('selects only the scripts whose owner is in scope, in generation order', () => {
      expect(scriptsInScope(['mj_explorer', '@memberjunction/core', '@memberjunction/server-bootstrap'])).toEqual([
         'mj:manifest:server-bootstrap',
         'mj:manifest:explorer',
      ]);
      expect(scriptsInScope(['@memberjunction/teams-app-manifest'])).toEqual([]);
   });

   it('reads the package list from turbo output and refuses output without one', () => {
      expect(packagesFromDryRun('• turbo 2.x\n{"packages":["a","b"],"tasks":[]}')).toEqual(['a', 'b']);
      expect(() => packagesFromDryRun('{"tasks":[]}')).toThrow('no package list');
      expect(() => packagesFromDryRun('')).toThrow('no package list');
   });

   it('keeps the generator paths in the full-suite trigger pointing at real files', () => {
      const scope = read('.github/workflows/test.yml').split('- name: Determine test scope')[1];
      const trigger = new RegExp(scope.match(/grep -qE '([^']+)'/)[1]);
      for (const path of [
         'packages/CodeGenLib/src/Manifest/GenerateClassRegistrationsManifest.ts',
         'packages/MJCLI/src/commands/codegen/manifest.ts',
      ]) {
         expect(existsSync(new URL(`../../../${path}`, import.meta.url)), path).toBe(true);
         expect(trigger.test(path), path).toBe(true);
      }
      expect(trigger.test('packages/CodeGenLib/src/index.ts')).toBe(false);
   });

   it('gates PR runs on the regenerated manifests', () => {
      const workflow = read('.github/workflows/test.yml');
      const condition = "(steps.scope.outputs.turbo_filter == '' || steps.pr_manifests.outputs.regenerated == 'true')";
      for (const gate of ['Browser manifest server-leakage gate (regenerated)', 'Class-registration manifest freshness gate']) {
         const step = workflow.slice(workflow.indexOf(`- name: ${gate}`)).split('\n').slice(0, 2).join('\n');
         expect(step).toContain(condition);
      }
   });
});
