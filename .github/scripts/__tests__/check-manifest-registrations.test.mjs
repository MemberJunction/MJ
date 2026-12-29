import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
   extractBaseEntityRegistrations,
   extractMonitoredRegistrations,
   findManifestIntegrityIssues,
   parseManifestImports,
   stripComments,
} from '../check-manifest-registrations.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'check-manifest-registrations.mjs');

// ---------------------------------------------------------------------------
// extractBaseEntityRegistrations — keys on the exact shape CodeGen emits and on
// the shapes that must NOT count. If the decorator's emitted form changes, these
// fail loudly rather than the guard silently scanning zero classes and passing.
// ---------------------------------------------------------------------------

describe('extractBaseEntityRegistrations', () => {
   it('finds a registered entity subclass', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Conversations')`,
         `export class MJConversationEntityServer extends MJConversationEntity {`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src).map((r) => r.className)).toEqual(['MJConversationEntityServer']);
   });

   it('finds a registered entity subclass when the decorator line has a trailing comment', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Actions') // high priority — ensure this server subclass wins over the generated entity`,
         `export class MJActionEntityServer extends MJActionEntityExtended {`,
      ].join('\n');
      const hits = extractBaseEntityRegistrations(src);
      expect(hits).toHaveLength(1);
      expect(hits[0].className).toBe('MJActionEntityServer');
      expect(hits[0].allowed).toBe(false);
   });

   it('finds a registered entity subclass with another decorator stacked below it', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Actions')`,
         `@Injectable()`,
         `export class MJActionEntityServer extends MJActionEntityExtended {`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src).map((r) => r.className)).toEqual(['MJActionEntityServer']);
   });

   it('finds it under several stacked decorators with arguments and trailing comments', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Actions', 2) // wins over the generated class`,
         `@Audited({ level: 'full' }) // every save is logged`,
         `@Sealed`,
         `export abstract class MJActionEntityServer extends MJActionEntityExtended {`,
      ].join('\n');
      const hits = extractBaseEntityRegistrations(src);
      expect(hits.map((r) => r.className)).toEqual(['MJActionEntityServer']);
      expect(hits[0].lineIndex).toBe(0);
   });

   it('finds it when another decorator sits above it', () => {
      const src = [`@Injectable()`, `@RegisterClass(BaseEntity, 'MJ: Actions')`, `export class MJActionEntityServer {`].join('\n');
      expect(extractBaseEntityRegistrations(src).map((r) => r.className)).toEqual(['MJActionEntityServer']);
   });

   it('does not credit a later class when ordinary code sits between the decorator and it', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Actions')`,
         `const notADecorator = 1;`,
         `export class Unrelated {`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src)).toEqual([]);
   });

   it('honours the allow marker just above the class when decorators are stacked between', () => {
      const src = [
         `@RegisterClass(BaseEntity, 'MJ: Actions')`,
         `@Injectable()`,
         `@Audited()`,
         `// manifest-registration-ok: abstract base, never instantiated directly`,
         `export abstract class MJActionEntityBase {`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src).map((r) => r.allowed)).toEqual([true]);
   });

   it('ignores registrations for other base classes', () => {
      const src = [
         `@RegisterClass(BaseAction, 'Send Email')`,
         `export class SendEmailAction extends BaseAction {`,
         `@RegisterClass(BaseLintRule, 'no-foo')`,
         `export class NoFooRule extends BaseLintRule {`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src)).toEqual([]);
   });

   it('ignores an example inside a block comment', () => {
      const src = [
         `/**`,
         ` * @RegisterClass(BaseEntity, 'MJ: Things')`,
         ` * export class MyExampleEntity extends BaseEntity {}`,
         ` */`,
         `export class RealHelper {}`,
      ].join('\n');
      expect(extractBaseEntityRegistrations(src)).toEqual([]);
   });

   it('ignores an example inside a line comment', () => {
      const src = `// @RegisterClass(BaseEntity, 'X') export class CommentedEntity extends BaseEntity {}`;
      expect(extractBaseEntityRegistrations(src)).toEqual([]);
   });

   // CodeGen's own emitters are the reason this rule exists: entity_subclasses_codegen.ts holds
   // the decorator and the class declaration inside a template literal.
   it("ignores CodeGen's template-literal emitter", () => {
      const src = [
         'const out = `',
         `@RegisterClass(BaseEntity, '\${entity.Name}')`,
         'export class ${sClassName} extends ${sBaseClass}<${sClassName}Type> {',
         '`;',
      ].join('\n');
      expect(extractBaseEntityRegistrations(src)).toEqual([]);
   });

   it('honours the allow marker above or on the decorator line', () => {
      const above = [
         `// manifest-registration-ok: abstract base, never instantiated directly`,
         `@RegisterClass(BaseEntity, 'MJ: Things')`,
         `export abstract class AbstractThingEntity extends BaseEntity {`,
      ].join('\n');
      const hitsAbove = extractBaseEntityRegistrations(above);
      expect(hitsAbove).toHaveLength(1);
      expect(hitsAbove[0].allowed).toBe(true);

      const inline = [
         `@RegisterClass(BaseEntity, 'MJ: Things') // manifest-registration-ok: inline fixture`,
         `export class InlineAllowedThingEntity extends BaseEntity {`,
      ].join('\n');
      const hitsInline = extractBaseEntityRegistrations(inline);
      expect(hitsInline).toHaveLength(1);
      expect(hitsInline[0].allowed).toBe(true);
   });
});

describe('parseManifestImports', () => {
   it('maps each imported identifier to its package and collects the packages', () => {
      const src = [
         `import { MJUserEntity, MJRoleEntity } from '@memberjunction/core-entities';`,
         `import { SomeServerEntity as Aliased } from '@memberjunction/core-entities-server';`,
      ].join('\n');
      const { identifiers, packages, byPackage } = parseManifestImports(src);
      expect(identifiers.get('MJUserEntity')).toBe('@memberjunction/core-entities');
      expect(identifiers.get('MJRoleEntity')).toBe('@memberjunction/core-entities');
      expect(identifiers.get('SomeServerEntity')).toBe('@memberjunction/core-entities-server');
      expect([...packages].sort()).toEqual(['@memberjunction/core-entities', '@memberjunction/core-entities-server']);
      expect(byPackage.get('@memberjunction/core-entities')?.has('MJUserEntity')).toBe(true);
      expect(byPackage.get('@memberjunction/core-entities-server')?.has('SomeServerEntity')).toBe(true);
   });

   it('tracks colliding class names imported from distinct packages without overwriting', () => {
      const src = [
         `import { CreateUserAction } from '@memberjunction/actions-bizapps-lms';`,
         `import { CreateUserAction as CoreCreateUserAction } from '@memberjunction/core-actions';`,
      ].join('\n');
      const { byPackage } = parseManifestImports(src);
      expect(byPackage.get('@memberjunction/actions-bizapps-lms')?.has('CreateUserAction')).toBe(true);
      expect(byPackage.get('@memberjunction/core-actions')?.has('CreateUserAction')).toBe(true);
   });
});

describe('extractMonitoredRegistrations', () => {
   it('captures concrete BaseRealtimeChannelServer/Client, BaseArtifactToolLibrary, and BaseArtifactViewerPluginComponent while skipping non-BaseEntity abstracts', () => {
      const src = [
         `@RegisterClass(BaseRealtimeChannelServer, 'ChanSrv')`,
         `export class MyChannelServer extends BaseRealtimeChannelServer {}`,
         `@RegisterClass(BaseArtifactToolLibrary, 'AbsTool')`,
         `export abstract class AbstractToolLib extends BaseArtifactToolLibrary {}`,
         `@RegisterClass(BaseArtifactToolLibrary, 'ToolLib')`,
         `export class MyToolLib extends BaseArtifactToolLibrary {}`,
         `@RegisterClass(BaseArtifactViewerPluginComponent, 'Viewer')`,
         `export class MyViewerPlugin extends BaseArtifactViewerPluginComponent {}`,
      ].join('\n');
      const hits = extractMonitoredRegistrations(src);
      expect(hits.map((h) => [h.className, h.baseClass])).toEqual([
         ['MyChannelServer', 'BaseRealtimeChannelServer'],
         ['MyToolLib', 'BaseArtifactToolLibrary'],
         ['MyViewerPlugin', 'BaseArtifactViewerPluginComponent'],
      ]);
   });

   it('captures concrete BaseAction, BaseAgent, BaseLLM, BaseRemotableOperation, and BaseScheduledJob classes while skipping excluded non-bootstrap families', () => {
      const src = [
         `@RegisterClass(BaseAction, 'Send Alert')`,
         `export class SendAlertAction extends BaseAction {}`,
         `@RegisterClass(BaseAction, 'Abstract Base')`,
         `export abstract class BaseCustomAction extends BaseAction {}`,
         `@RegisterClass(BaseAgent, 'Planner')`,
         `export class PlannerAgent extends BaseAgent {}`,
         `@RegisterClass(BaseLLM, 'CustomLLM')`,
         `export class CustomLLM extends BaseLLM {}`,
         `@RegisterClass(BaseRemotableOperation, 'MyOp')`,
         `export class MyRemoteOp extends BaseRemotableOperation {}`,
         `@RegisterClass(BaseScheduledJob, 'MyJob')`,
         `export class MyScheduledJob extends BaseScheduledJob {}`,
         `@RegisterClass(BaseLintRule, 'no-foo')`,
         `export class NoFooRule extends BaseLintRule {}`,
         `@RegisterClass(BaseFormComponent, 'Users')`,
         `export class UsersFormComponent extends BaseFormComponent {}`,
      ].join('\n');
      const hits = extractMonitoredRegistrations(src);
      expect(hits.map((h) => [h.className, h.baseClass])).toEqual([
         ['SendAlertAction', 'BaseAction'],
         ['PlannerAgent', 'BaseAgent'],
         ['CustomLLM', 'BaseLLM'],
         ['MyRemoteOp', 'BaseRemotableOperation'],
         ['MyScheduledJob', 'BaseScheduledJob'],
      ]);
   });
});

describe('stripComments', () => {
   it('preserves line numbering so reported lines stay accurate', () => {
      const src = ['const a = 1;', '/* two', '   lines */', 'const b = 2;'].join('\n');
      expect(stripComments(src).split('\n')).toHaveLength(4);
   });
});

// ---------------------------------------------------------------------------
// End to end against fixture trees. These pin the exit codes the CI step relies on.
// ---------------------------------------------------------------------------

/**
 * A minimal repo: one package exporting `cls` with a BaseEntity registration, and one manifest
 * that imports from that package — listing the class only when `listed` is true.
 */
function fixtureRepo({ cls = 'MJThingEntity', listed = true, extraSource = '' } = {}) {
   const root = mkdtempSync(join(tmpdir(), 'manifest-guard-'));
   writeFileSync(join(root, 'package.json'), JSON.stringify({
      name: 'root',
      scripts: {
         'mj:manifest:server-bootstrap': 'node x --output ./packages/ServerBootstrap/src/generated/mj-class-registrations.ts',
      },
   }));
   const pkgDir = join(root, 'packages', 'CoreEntities', 'src');
   mkdirSync(pkgDir, { recursive: true });
   writeFileSync(join(root, 'packages', 'CoreEntities', 'package.json'), JSON.stringify({ name: '@acme/core-entities' }));
   writeFileSync(join(pkgDir, 'entities.ts'), [
      `@RegisterClass(BaseEntity, 'Acme: Things')`,
      `export class ${cls} extends BaseEntity {}`,
      extraSource,
   ].join('\n'));
   const manDir = join(root, 'packages', 'ServerBootstrap', 'src', 'generated');
   mkdirSync(manDir, { recursive: true });
   writeFileSync(join(root, 'packages', 'ServerBootstrap', 'package.json'), JSON.stringify({ name: '@acme/server-bootstrap' }));
   writeFileSync(join(manDir, 'mj-class-registrations.ts'), [
      `import { ${listed ? cls : 'MJSomethingElseEntity'} } from '@acme/core-entities';`,
      `export const CLASS_REGISTRATIONS_COUNT = 1;`,
   ].join('\n'));
   return root;
}

const run = (cwd) => spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' });

describe('the gate end to end', () => {
   it('passes when the registered class is in the covering manifest', () => {
      const root = fixtureRepo({ listed: true });
      try {
         const r = run(root);
         expect(r.status).toBe(0);
         expect(r.stdout).toContain('all present');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('fails, names the class and prints the regeneration script when it is missing', () => {
      const root = fixtureRepo({ listed: false });
      try {
         const r = run(root);
         expect(r.status).toBe(1);
         expect(r.stderr).toContain('MJThingEntity');
         expect(r.stderr).toContain('packages/ServerBootstrap/src/generated/mj-class-registrations.ts');
         expect(r.stderr).toContain('pnpm run mj:manifest:server-bootstrap');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('passes when a missing class carries the allow marker', () => {
      const root = fixtureRepo({ listed: false });
      try {
         const file = join(root, 'packages', 'CoreEntities', 'src', 'entities.ts');
         writeFileSync(file, [
            `// manifest-registration-ok: fixture`,
            `@RegisterClass(BaseEntity, 'Acme: Things')`,
            `export class MJThingEntity extends BaseEntity {}`,
          ].join('\n'));
         const r = run(root);
         expect(r.status).toBe(0);
         expect(r.stdout).toContain('allow-marked');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('exits 2 rather than silently passing when no manifest exists', () => {
      const root = mkdtempSync(join(tmpdir(), 'manifest-guard-empty-'));
      try {
         mkdirSync(join(root, 'packages'), { recursive: true });
         const r = run(root);
         expect(r.status).toBe(2);
         expect(r.stderr).toContain('would check nothing');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('exits 2 when manifests exist on disk but none import any package', () => {
      const root = fixtureRepo({ listed: true });
      try {
         writeFileSync(
            join(root, 'packages', 'ServerBootstrap', 'src', 'generated', 'mj-class-registrations.ts'),
            `export * from './other.js';\n`
         );
         const r = run(root);
         expect(r.status).toBe(2);
         expect(r.stderr).toContain('would check nothing');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('exits 2 when no @RegisterClass(BaseEntity, …) classes are discovered', () => {
      const root = fixtureRepo({ listed: true });
      try {
         writeFileSync(join(root, 'packages', 'CoreEntities', 'src', 'entities.ts'), `export class PlainHelper {}\n`);
         const r = run(root);
         expect(r.status).toBe(2);
         expect(r.stderr).toContain('would check nothing');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('detects sibling parity drift between ServerBootstrap and ServerBootstrapLite on shared packages while ignoring excluded packages', () => {
      const root = fixtureRepo({ listed: true });
      try {
         writeFileSync(
            join(root, 'packages', 'ServerBootstrap', 'src', 'generated', 'mj-class-registrations.ts'),
            [
               `import { MJThingEntity } from '@acme/core-entities';`,
               `import { MyAction, ExtraAction } from '@acme/core-actions';`,
               `import { ExcludedPkgClass } from '@acme/excluded-only';`,
               `export const COUNT = 4;`,
            ].join('\n')
         );
         const liteDir = join(root, 'packages', 'ServerBootstrapLite', 'src', 'generated');
         mkdirSync(liteDir, { recursive: true });
         writeFileSync(join(root, 'packages', 'ServerBootstrapLite', 'package.json'), JSON.stringify({ name: '@acme/server-bootstrap-lite' }));
         writeFileSync(
            join(liteDir, 'mj-class-registrations.ts'),
            [
               `import { MJThingEntity } from '@acme/core-entities';`,
               `import { MyAction } from '@acme/core-actions';`,
               `export const COUNT = 2;`,
            ].join('\n')
         );
         const r = run(root);
         expect(r.status).toBe(1);
         expect(r.stderr).toContain('ExtraAction');
         expect(r.stderr).toContain('ServerBootstrapLite');
         expect(r.stderr).not.toContain('ExcludedPkgClass');
      } finally {
         rmSync(root, { recursive: true, force: true });
      }
   });

   it('detects duplicate class entries across chunks, duplicate/omitted chunk spreads, and runtime CLASS_REGISTRATIONS_COUNT mismatches', () => {
      const broken = [
         `const CLASS_REGISTRATIONS_1 = [FooAction, BarAction, FooAction];`,
         `const CLASS_REGISTRATIONS_2 = [BarAction, BazAction];`,
         `export const CLASS_REGISTRATIONS = [...CLASS_REGISTRATIONS_1, ...CLASS_REGISTRATIONS_2, ...CLASS_REGISTRATIONS_1];`,
         `export const CLASS_REGISTRATIONS_COUNT = 3;`,
      ].join('\n');
      const res = findManifestIntegrityIssues(broken);
      expect(res.duplicateClasses).toEqual([
         { name: 'FooAction', count: 4 },
         { name: 'BarAction', count: 3 },
      ]);
      expect(res.duplicateSpreads).toEqual([{ name: 'CLASS_REGISTRATIONS_1', count: 2 }]);
      expect(res.omittedChunks).toEqual([]);
      expect(res.unknownSpreads).toEqual([]);
      expect(res.countMismatch).toEqual({ declared: 3, actual: 8 });

      const omittedSpread = [
         `const CLASS_REGISTRATIONS_1 = [FooAction, BarAction];`,
         `const CLASS_REGISTRATIONS_2 = [BazAction, QuxAction];`,
         `export const CLASS_REGISTRATIONS = [...CLASS_REGISTRATIONS_1];`,
         `export const CLASS_REGISTRATIONS_COUNT = 4;`,
      ].join('\n');
      expect(findManifestIntegrityIssues(omittedSpread)).toEqual({
         duplicateClasses: [],
         duplicateSpreads: [],
         omittedChunks: ['CLASS_REGISTRATIONS_2'],
         unknownSpreads: [],
         countMismatch: { declared: 4, actual: 2 },
      });

      const clean = [
         `const CLASS_REGISTRATIONS_1 = [FooAction, BarAction];`,
         `export const CLASS_REGISTRATIONS = [...CLASS_REGISTRATIONS_1];`,
         `export const CLASS_REGISTRATIONS_COUNT = 2;`,
      ].join('\n');
      expect(findManifestIntegrityIssues(clean)).toEqual({
         duplicateClasses: [],
         duplicateSpreads: [],
         omittedChunks: [],
         unknownSpreads: [],
         countMismatch: null,
      });
   });
});
