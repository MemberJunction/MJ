import { readdirSync, statSync, existsSync } from 'fs';
import { join } from 'path';

/**
 * Vitest workspace package discovery helper for MemberJunction monorepo.
 * Automatically discovers all packages with vitest.config.ts.
 *
 * Note: Vitest 4 removed `defineWorkspace` in favor of `test.projects` in the
 * root `vitest.config.ts` (which is used by `npm run test:coverage` and the
 * nightly coverage job). Exporting the plain array keeps this file importable
 * under Vitest 4 without runtime errors.
 */

function findPackagesWithTests() {
  const packages: string[] = [];
  const searchPaths = [
    'packages',
    'packages/Actions',
    'packages/Actions/BizApps',
    'packages/AI',
    'packages/AI/AgentManager',
    'packages/AI/DatabaseDesigner',
    'packages/AI/FormBuilder',
    'packages/AI/Knowledge',
    'packages/AI/PredictiveStudio',
    'packages/AI/Providers',
    'packages/AI/RealtimeBridge',
    'packages/AI/RealtimeBridge/Providers',
    'packages/AI/Recommendations',
    'packages/AI/RemoteBrowser',
    'packages/AI/RemoteBrowser/Providers',
    'packages/AI/Vectors',
    'packages/AI/Vectors/Memory',
    'packages/AI/Vectors/Providers',
    'packages/AI/VideoStudio',
    'packages/Angular',
    'packages/Angular/Explorer',
    'packages/Angular/Generic',
    'packages/AngularElements',
    'packages/APIKeys',
    'packages/Archiving',
    'packages/BrowserExtension',
    'packages/Communication',
    'packages/Communication/providers',
    'packages/ContentPipeline',
    'packages/Credentials',
    'packages/Diagnostics',
    'packages/eSignature',
    'packages/eSignature/Providers',
    'packages/ExternalDataSources',
    'packages/ExternalDataSources/Providers',
    'packages/geo',
    'packages/Integration',
    'packages/Lists',
    'packages/OfficeAddins',
    'packages/OpenApp',
    'packages/React',
    'packages/RecordCloning',
    'packages/RecordSetProcessor',
    'packages/Rubrics',
    'packages/Scheduling',
    'packages/Templates',
    'packages/TestingFramework',
    'packages/UI',
    'packages/Web',
    'packages/WorkQueue',
  ];

  for (const searchPath of searchPaths) {
    if (!existsSync(searchPath)) continue;

    const dirs = readdirSync(searchPath);
    for (const dir of dirs) {
      const packagePath = join(searchPath, dir);
      try {
        if (statSync(packagePath).isDirectory()) {
          const vitestConfig = join(packagePath, 'vitest.config.ts');
          if (existsSync(vitestConfig)) {
            packages.push(packagePath);
          }
        }
      } catch (err) {
        // Skip directories we can't read
      }
    }
  }

  return packages;
}

const packages = findPackagesWithTests();

console.log(`Found ${packages.length} packages with Vitest configs`);

export default packages;
