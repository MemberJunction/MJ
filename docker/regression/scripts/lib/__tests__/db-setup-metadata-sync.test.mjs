import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const DB_SETUP_PATH = resolve(REPO_ROOT, 'docker/regression/db-setup-entrypoint.sh');
const FLOW_BASE_TEMPLATE_PATH = resolve(REPO_ROOT, 'metadata/agents/.flow-workflow-base-template.json');

describe('db-setup-entrypoint.sh agent metadata sync (T194)', () => {
    it('syncs metadata/agents in both bacpac and standard setup modes so Flow Workflow Base Template is seeded', () => {
        const script = readFileSync(DB_SETUP_PATH, 'utf8');
        const template = JSON.parse(readFileSync(FLOW_BASE_TEMPLATE_PATH, 'utf8'));
        expect(template[0]?.primaryKey?.ID).toBe('94BC04D2-9A3D-4461-AD8D-7D4030520EFE');

        const agentSyncLines = script
            .split('\n')
            .filter((line) => line.includes('sync push') && line.includes('--dir=metadata') && /\bagents\b/.test(line));
        expect(agentSyncLines.length).toBeGreaterThanOrEqual(2);
        for (const line of agentSyncLines) {
            expect(line).toContain('ai-modalities');
            expect(line).toContain('agent-types');
            expect(line).toContain('ai-skills');
        }
    });
});
