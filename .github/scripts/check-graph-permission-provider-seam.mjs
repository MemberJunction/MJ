#!/usr/bin/env node
/**
 * Repo-wide source guard: verifies production packages never construct
 * `new GraphPermissionProvider(` directly outside `GraphPermissionProvider.ts`
 * (every runtime call site must resolve through `GetGraphPermissionProvider()`
 * so downstream ClassFactory subclasses run across all graph security gates).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const packagesRoot = path.join(repoRoot, 'packages');
const violations = [];
let filesScanned = 0;

function scanDir(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (
            entry.name === 'node_modules' ||
            entry.name === 'dist' ||
            entry.name === '__tests__' ||
            entry.name === 'integration-test-suite'
        ) {
            continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            scanDir(fullPath);
        } else if (
            entry.isFile() &&
            entry.name.endsWith('.ts') &&
            !entry.name.endsWith('.test.ts') &&
            !entry.name.endsWith('.spec.ts') &&
            !entry.name.endsWith('.d.ts') &&
            entry.name !== 'GraphPermissionProvider.ts'
        ) {
            filesScanned++;
            const content = fs.readFileSync(fullPath, 'utf8');
            if (content.includes('new GraphPermissionProvider(')) {
                violations.push(path.relative(repoRoot, fullPath));
            }
        }
    }
}

scanDir(packagesRoot);

if (violations.length > 0) {
    console.error(
        `❌ check-graph-permission-provider-seam failed: found ${violations.length} direct \`new GraphPermissionProvider(\` instantiation(s); use \`GetGraphPermissionProvider()\` instead:`,
    );
    for (const v of violations) {
        console.error(`  - ${v}`);
    }
    process.exit(1);
}

console.log(`✅ check-graph-permission-provider-seam passed (${filesScanned} runtime TS files scanned, 0 direct instantiations).`);
