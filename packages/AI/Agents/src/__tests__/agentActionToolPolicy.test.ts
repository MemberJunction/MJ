import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
    IsReadOnlyAction,
    ResolveActionSideEffectLevel,
    type MJActionEntityExtended,
} from '@memberjunction/actions-base';
import { EvaluateReadOnlyActionToolPolicy } from '../helpers/actions/AgentActionToolPolicyHelper';
import { POLICY_DENIED_RESULT_CODE } from '../helpers/base-agent-types';

interface MetadataActionRecord {
    fields?: {
        Name?: string;
        Config?: Record<string, unknown> | string;
    };
}

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const ACTIONS_METADATA_DIR = path.join(REPO_ROOT, 'metadata', 'actions');

function loadActionsFromMetadata(): Map<string, MJActionEntityExtended> {
    const byName = new Map<string, MJActionEntityExtended>();
    const visit = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === '__samples') {
                    continue;
                }
                visit(fullPath);
            } else if (entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
                const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as
                    | MetadataActionRecord
                    | MetadataActionRecord[];
                const records = Array.isArray(parsed) ? parsed : [parsed];
                for (const rec of records) {
                    const name = rec.fields?.Name;
                    if (!name) {
                        continue;
                    }
                    const cfg = rec.fields?.Config;
                    const configObject =
                        typeof cfg === 'string'
                            ? (JSON.parse(cfg) as Record<string, unknown>)
                            : cfg && typeof cfg === 'object'
                              ? cfg
                              : null;
                    const candidate = {
                        Name: name,
                        Config_: configObject ? JSON.stringify(configObject) : null,
                        ConfigObject: configObject,
                    } as unknown as MJActionEntityExtended;
                    byName.set(name, candidate);
                }
            }
        }
    };
    visit(ACTIONS_METADATA_DIR);
    return byName;
}

describe('EvaluateReadOnlyActionToolPolicy against metadata/actions/', () => {
    const actionsByName = loadActionsFromMetadata();

    const expectedReadOnlyActions = [
        'Search Query Catalog',
        'Get Entity Details',
        'Run Ad-hoc Query',
        'Run Stored Query',
        'Get Records',
        'Get Record',
        'Get Entity List',
        'Explore Database Schema',
        'List Storage Providers',
        'Search Storage Files',
        'File Storage: List Objects',
        'File Storage: Get File Content',
        'Betty',
        'Search',
        'Scoped Search',
        'Web Search',
        'Web Page Content',
    ];

    const expectedBlockedWriteActions = [
        'Create Record',
        'Update Record',
        'Delete Record',
        'Send Single Message',
        'Write Entity Field(s)',
        'Execute Agent',
        'File Storage: Delete Object',
        'File Storage: Move Object',
    ];

    it('keeps core Query Builder and Research Agent read-only tools under ToolPolicy read-only', () => {
        for (const actionName of expectedReadOnlyActions) {
            const action = actionsByName.get(actionName);
            expect(action, `Expected metadata action "${actionName}" to exist`).toBeDefined();
            expect(ResolveActionSideEffectLevel(action), `Expected "${actionName}" to resolve to read`).toBe('read');
            expect(IsReadOnlyAction(action)).toBe(true);

            const denial = EvaluateReadOnlyActionToolPolicy('read-only', action!, actionName, [], undefined);
            expect(denial, `Expected "${actionName}" to be allowed under read-only ToolPolicy`).toBeNull();
        }
    });

    it('strictly blocks mutating and outbound actions under ToolPolicy read-only', () => {
        for (const actionName of expectedBlockedWriteActions) {
            const action = actionsByName.get(actionName);
            expect(action, `Expected metadata action "${actionName}" to exist`).toBeDefined();
            expect(IsReadOnlyAction(action), `Expected "${actionName}" NOT to be classified read-only`).toBe(false);

            const denial = EvaluateReadOnlyActionToolPolicy('read-only', action!, actionName, [], undefined);
            expect(denial, `Expected "${actionName}" to be blocked under read-only ToolPolicy`).not.toBeNull();
            expect(denial?.Success).toBe(false);
            expect(denial?.ResultCode).toBe(POLICY_DENIED_RESULT_CODE);
        }
    });

    it('allows all actions under ToolPolicy full', () => {
        const createRecord = actionsByName.get('Create Record')!;
        expect(EvaluateReadOnlyActionToolPolicy('full', createRecord, 'Create Record', [], undefined)).toBeNull();
    });

    it('denies all disallowWhenTainted actions under read-only policy, including sensitive reads', () => {
        for (const [name, action] of actionsByName.entries()) {
            const cfg = action.ConfigObject as Record<string, unknown> | null;
            if (cfg?.['disallowWhenTainted'] === true) {
                // P2 declares rehydration a read. Keep catching new metadata conflicts.
                if (cfg['sideEffectLevel'] === 'read') {
                    expect(name).toBe('Rehydrate Redacted Text');
                }
                expect(ResolveActionSideEffectLevel(action), name).not.toBe('read');
                expect(IsReadOnlyAction(action)).toBe(false);
                const denial = EvaluateReadOnlyActionToolPolicy('read-only', action, name, [], undefined);
                expect(denial?.ResultCode, name).toBe(POLICY_DENIED_RESULT_CODE);
            }
        }
    });
});
