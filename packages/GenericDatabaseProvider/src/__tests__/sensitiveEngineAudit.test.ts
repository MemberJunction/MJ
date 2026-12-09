import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
    AuditBaseEngineConfigsForSensitiveEntities,
    SENSITIVE_RLS_ENTITY_NAMES,
} from '../rlsEnforcementDriver.js';

function walkTsFiles(dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__' || entry.name.startsWith('.')) {
            continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkTsFiles(full, out);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.test.ts')) {
            out.push(full);
        }
    }
    return out;
}

describe('Sensitive-Entity Shared-Engine Audit (Carry-over Item 4)', () => {
    it('flags any BaseEnginePropertyConfig referencing a Master Plan §5.2 sensitive entity', () => {
        const violations = AuditBaseEngineConfigsForSensitiveEntities([
            { EntityName: 'MJ: Conversation Types' },
            { EntityName: 'MJ: Conversations' },
            { EntityName: 'MJ: AI Agent Runs' },
            { EntityName: 'MJ: AI Agent Channels' }, // global plugin surface registry, NOT user-scoped Agent Channels
        ]);
        expect(violations).toEqual(['MJ: Conversations', 'MJ: AI Agent Runs']);
    });

    it('verifies no production BaseEngine.Load() config in MJ loads any §5.2 sensitive entity into process-global cache', () => {
        const packagesRoot = path.resolve(__dirname, '../../../');
        const violations: string[] = [];

        for (const file of walkTsFiles(packagesRoot)) {
            const rel = path.relative(packagesRoot, file);
            // Skip test-suite check fixtures (which intentionally test poisoning scenarios)
            if (rel.startsWith('TestingFramework/integration-test-suite/')) {
                continue;
            }
            const source = fs.readFileSync(file, 'utf8');
            if (!source.includes('extends BaseEngine')) {
                continue;
            }
            // Match BaseEnginePropertyConfig object literals with EntityName + PropertyName (loaded via BaseEngine.Load)
            const configRegex = /\{[^{}]*EntityName\s*:\s*['"]([^'"]+)['"][^{}]*PropertyName\s*:\s*['"][^'"]+['"][^{}]*\}|\{[^{}]*PropertyName\s*:\s*['"][^'"]+['"][^{}]*EntityName\s*:\s*['"]([^'"]+)['"][^{}]*\}/g;
            let match: RegExpExecArray | null;
            while ((match = configRegex.exec(source)) !== null) {
                const entityName = (match[1] ?? match[2] ?? '').trim();
                if (SENSITIVE_RLS_ENTITY_NAMES.has(entityName)) {
                    violations.push(`${rel} loads sensitive entity '${entityName}' via BaseEnginePropertyConfig`);
                }
            }
        }

        expect(violations).toEqual([]);
    });
});
