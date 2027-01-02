import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// The real `@memberjunction/core` with `Metadata` and `RunView` replaced, so no
// provider/network is touched and the real `ConversationEngine` builds the Main
// predicate. Every RunView call is recorded.
// ---------------------------------------------------------------------------
type RunViewParams = { EntityName: string; ExtraFilter?: string; Fields?: string[]; ResultType?: string };
type RunViewResult = { Success: boolean; Results?: unknown[]; ErrorMessage?: string };

const state = vi.hoisted(() => {
    return {
        entityObject: undefined as unknown,
        calls: [] as Array<{ EntityName: string; ExtraFilter?: string; Fields?: string[]; ResultType?: string }>,
        runView: (_params: RunViewParams): RunViewResult => ({ Success: true, Results: [] }),
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    const respond = (params: RunViewParams): RunViewResult => {
        state.calls.push(params);
        return state.runView(params);
    };
    class Metadata {
        CurrentUser = { ID: 'user-1' };
        async GetEntityObject(entityName: string): Promise<unknown> {
            return typeof state.entityObject === 'function'
                ? (state.entityObject as (name: string) => unknown)(entityName)
                : state.entityObject;
        }
    }
    class RunView {
        async RunView(params: RunViewParams): Promise<RunViewResult> {
            return respond(params);
        }
        async RunViews(params: RunViewParams[]): Promise<RunViewResult[]> {
            return params.map(respond);
        }
    }
    return { ...actual, Metadata, RunView };
});

import {
    ArtifactVersionUnavailableError,
    IsArtifactVersionUnavailableError,
    LoadArtifact,
    LoadArtifactVersionContent,
    LoadConversationArtifacts,
    LoadRecentArtifacts,
} from '@/data/services/artifacts';
import { ArtifactLinkQueries, BuildArtifactLinks, type ArtifactLinkRow } from '@/data/services/artifact-scope';
import { ConversationEngine } from '@memberjunction/core-entities';
import type { RunViewResult as CoreRunViewResult } from '@memberjunction/core';

const CONV = '11111111-1111-1111-1111-111111111111';

/** Build a fake artifact entity for GetEntityObject. */
function artifactEntity(opts: { id?: string; type?: string; loadOk?: boolean; description?: string | null }): unknown {
    return {
        ID: opts.id ?? 'a1',
        ConversationID: CONV,
        Name: 'My Artifact',
        Description: opts.description ?? 'A description',
        ArtifactType: opts.type ?? 'Artifact',
        Load: async () => opts.loadOk ?? true,
    };
}

/** No message of the artifact's conversation links any artifact. */
function noLinks(params: RunViewParams): RunViewResult | undefined {
    if (params.EntityName === 'MJ: Conversation Details') return { Success: true, Results: [] };
    return undefined;
}

/** Configure LoadArtifact: a single artifact + one version with `content`. */
function setupSingle(opts: { type?: string; content: string; loadOk?: boolean }): void {
    state.entityObject = artifactEntity(opts);
    state.runView = (params) =>
        noLinks(params) ?? { Success: true, Results: [{ ID: 'v2', Version: 2, Content: opts.content }] };
}

beforeEach(() => {
    state.entityObject = undefined;
    state.calls = [];
    state.runView = () => ({ Success: true, Results: [] });
});

describe('LoadArtifact — classify()', () => {
    it('detects a chart from structured chart JSON', async () => {
        setupSingle({ type: 'Chart', content: '{"chartType":"bar","data":[{"label":"A","value":1}]}' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('chart');
        expect(a?.chart?.Kind).toBe('bar');
        expect(a?.Json).toBeDefined();
    });

    it('detects a json-table for an array of objects', async () => {
        setupSingle({ type: 'Data', content: '[{"a":1},{"a":2}]' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('json-table');
        expect(a?.Rows).toHaveLength(2);
    });

    it('detects generic json for a non-chart object', async () => {
        setupSingle({ type: 'Config', content: '{"a":1,"b":2}' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('json');
        expect(a?.Json).toEqual({ a: 1, b: 2 });
    });

    it('falls through to text when {…} content is not valid JSON', async () => {
        setupSingle({ type: 'Plain', content: '{not valid json' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('text');
    });

    it('detects HTML from the artifact type name', async () => {
        setupSingle({ type: 'HTML Report', content: 'Totally not tags' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('html');
    });

    it('detects HTML by sniffing tag-like content', async () => {
        setupSingle({ type: 'Report', content: '<table><tr><td>x</td></tr></table>' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('html');
    });

    it('detects code and derives a language hint from the type name', async () => {
        setupSingle({ type: 'TypeScript Code', content: 'const x = 1;' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('code');
        expect(a?.Language).toBe('typescript');
    });

    it('detects markdown from the type name', async () => {
        setupSingle({ type: 'Markdown', content: 'Just some prose.' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('markdown');
    });

    it('detects markdown by sniffing markup characters', async () => {
        setupSingle({ type: 'Note', content: '# A heading\n\nwith **bold**' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('markdown');
    });

    it('falls back to plain text', async () => {
        setupSingle({ type: 'Whatever', content: 'plain sentence without markup' });
        const a = await LoadArtifact('a1');
        expect(a?.kind).toBe('text');
    });

    it('returns version + count metadata', async () => {
        setupSingle({ type: 'Markdown', content: '# hi' });
        state.runView = (params) =>
            noLinks(params) ?? {
                Success: true,
                Results: [
                    { ID: 'v3', Version: 3, Content: '# hi' },
                    { ID: 'v2', Version: 2, Content: 'old' },
                    { ID: 'v1', Version: 1, Content: 'older' },
                ],
            };
        const a = await LoadArtifact('a1');
        expect(a?.Version).toBe(3);
        expect(a?.VersionCount).toBe(3);
    });

    it('returns null when the artifact fails to load', async () => {
        setupSingle({ type: 'Markdown', content: '# hi', loadOk: false });
        const a = await LoadArtifact('a1');
        expect(a).toBeNull();
    });
});

describe('LoadConversationArtifacts — categorize + preview + attribution', () => {
    function routeRunView(routes: {
        artifacts: unknown[];
        versions?: unknown[];
        details?: unknown[];
        agents?: unknown[];
    }): (params: RunViewParams) => RunViewResult {
        return (params) => {
            switch (params.EntityName) {
                case 'MJ: Conversation Artifacts':
                    return { Success: true, Results: routes.artifacts };
                case 'MJ: Conversation Artifact Versions':
                    return { Success: true, Results: routes.versions ?? [] };
                case 'MJ: Conversation Details':
                    return { Success: true, Results: routes.details ?? [] };
                case 'MJ: AI Agents':
                    return { Success: true, Results: routes.agents ?? [] };
                default:
                    return { Success: true, Results: [] };
            }
        };
    }

    it('returns [] when there are no artifacts', async () => {
        state.runView = routeRunView({ artifacts: [] });
        const result = await LoadConversationArtifacts('conv-1');
        expect(result).toEqual([]);
    });

    it('categorizes chart / table / document and attributes agents', async () => {
        state.runView = routeRunView({
            artifacts: [
                { ID: 'art-chart', Name: 'Sales Chart', Description: null, ArtifactType: 'Chart' },
                { ID: 'art-table', Name: 'Rows', Description: null, ArtifactType: 'Data' },
                { ID: 'art-doc', Name: 'Memo', Description: 'A written memo about Q3', ArtifactType: 'Markdown' },
            ],
            versions: [
                { ConversationArtifactID: 'art-chart', Version: 1, Content: '{"chartType":"pie","data":[{"label":"A","value":1}]}' },
                { ConversationArtifactID: 'art-table', Version: 1, Content: '[{"x":1},{"x":2}]' },
                { ConversationArtifactID: 'art-doc', Version: 1, Content: '# Q3 Memo' },
            ],
            details: [{ ArtifactID: 'art-chart', AgentID: 'agent-1' }],
            agents: [{ ID: 'agent-1', Name: 'Analyst' }],
        });

        const result = await LoadConversationArtifacts('conv-1');
        const byId = new Map(result.map((r) => [r.id, r]));

        expect(byId.get('art-chart')?.Category).toBe('chart');
        expect(byId.get('art-table')?.Category).toBe('table');
        expect(byId.get('art-doc')?.Category).toBe('document');

        // Attribution flows from the referencing conversation detail.
        expect(byId.get('art-chart')?.AgentId).toBe('agent-1');
        expect(byId.get('art-chart')?.AgentName).toBe('Analyst');
        expect(byId.get('art-table')?.AgentId).toBeNull();

        // Preview prefers the description, else the first content line.
        expect(byId.get('art-doc')?.Preview).toBe('A written memo about Q3');
        expect(byId.get('art-chart')?.Preview.length).toBeGreaterThan(0);
    });
});

describe('artifact reads — Main', () => {
    const A1 = 'A1111111-1111-1111-1111-111111111111';
    const A2 = 'A2222222-2222-2222-2222-222222222222';
    const A3 = 'A3333333-3333-3333-3333-333333333333';
    const V1 = 'C1111111-1111-1111-1111-111111111111';
    const V2 = 'C2222222-2222-2222-2222-222222222222';
    const V3 = 'C3333333-3333-3333-3333-333333333333';
    const MAIN_FILTER = `[ConversationID]='${CONV}' AND [BranchID] IS NULL`;

    type Link = { ArtifactID: string | null; ArtifactVersionID: string | null; AgentID?: string | null };

    /** Answers the details link queries by whether they carry the Main predicate. */
    function routeMain(opts: {
        artifacts?: unknown[];
        versions?: unknown[];
        mainLinks: Link[];
        allLinks: Link[];
        agents?: unknown[];
    }): (params: RunViewParams) => RunViewResult {
        return (params) => {
            switch (params.EntityName) {
                case 'MJ: Conversation Artifacts':
                    return { Success: true, Results: opts.artifacts ?? [] };
                case 'MJ: Conversation Artifact Versions':
                    return { Success: true, Results: opts.versions ?? [] };
                case 'MJ: Conversation Details':
                    return {
                        Success: true,
                        Results: (params.ExtraFilter ?? '').includes(MAIN_FILTER) ? opts.mainLinks : opts.allLinks,
                    };
                case 'MJ: AI Agents':
                    return { Success: true, Results: opts.agents ?? [] };
                default:
                    return { Success: true, Results: [] };
            }
        };
    }

    it('LoadConversationArtifacts lists the artifacts a Main message links to, and those no message links to', async () => {
        state.runView = routeMain({
            artifacts: [
                { ID: A1, Name: 'in Main', Description: null, ArtifactType: 'Markdown' },
                { ID: A2, Name: 'in a fork', Description: null, ArtifactType: 'Markdown' },
                { ID: A3, Name: 'no message', Description: null, ArtifactType: 'Markdown' },
            ],
            mainLinks: [{ ArtifactID: A1, ArtifactVersionID: null, AgentID: 'agent-1' }],
            allLinks: [
                { ArtifactID: A1, ArtifactVersionID: null },
                { ArtifactID: A2, ArtifactVersionID: null },
            ],
            agents: [{ ID: 'agent-1', Name: 'Analyst' }],
        });

        const result = await LoadConversationArtifacts(CONV);

        expect(result.map((r) => r.id)).toEqual([A1, A3]);
        expect(result[0].AgentId).toBe('agent-1');
        expect(result[0].AgentName).toBe('Analyst');
        expect(result[1].AgentId).toBeNull();
    });

    it('LoadConversationArtifacts reads the message links with the Main predicate and reads no fork rows', async () => {
        state.runView = routeMain({
            artifacts: [{ ID: A1, Name: 'x', Description: null, ArtifactType: 'Markdown' }],
            mainLinks: [],
            allLinks: [],
        });

        await LoadConversationArtifacts(CONV);

        const detailReads = state.calls.filter((c) => c.EntityName === 'MJ: Conversation Details');
        expect(detailReads.some((c) => (c.ExtraFilter ?? '').startsWith(MAIN_FILTER))).toBe(true);
        expect(detailReads.every((c) => !(c.ExtraFilter ?? '').startsWith(`ConversationID='${CONV}'`))).toBe(true);
        expect(state.calls.some((c) => c.EntityName === 'MJ: Conversations' || c.EntityName === 'MJ: Conversation Branches')).toBe(false);
    });

    it('LoadConversationArtifacts previews the newest version visible in Main', async () => {
        state.runView = routeMain({
            artifacts: [{ ID: A1, Name: 'doc', Description: null, ArtifactType: 'Markdown' }],
            versions: [
                { ID: V3, ConversationArtifactID: A1, Version: 3, Content: 'in a fork' },
                { ID: V2, ConversationArtifactID: A1, Version: 2, Content: 'in Main' },
            ],
            mainLinks: [{ ArtifactID: A1, ArtifactVersionID: V2, AgentID: null }],
            allLinks: [
                { ArtifactID: A1, ArtifactVersionID: V2 },
                { ArtifactID: A1, ArtifactVersionID: V3 },
            ],
        });

        const [summary] = await LoadConversationArtifacts(CONV);

        expect(summary.Preview).toBe('in Main');
    });

    it("LoadArtifact shows the newest version visible in Main of the artifact's conversation", async () => {
        state.entityObject = artifactEntity({ id: A1, type: 'Note' });
        state.runView = routeMain({
            versions: [
                { ID: V3, Version: 3, Content: 'in a fork' },
                { ID: V2, Version: 2, Content: 'in Main' },
                { ID: V1, Version: 1, Content: 'no message' },
            ],
            mainLinks: [{ ArtifactID: A1, ArtifactVersionID: V2, AgentID: null }],
            allLinks: [
                { ArtifactID: A1, ArtifactVersionID: V2 },
                { ArtifactID: A1, ArtifactVersionID: V3 },
            ],
        });

        const artifact = await LoadArtifact(A1);

        expect(artifact?.Version).toBe(2);
        expect(artifact?.VersionCount).toBe(2);
        expect(artifact?.content).toBe('in Main');
        const mainLinkRead = state.calls.find((c) => c.EntityName === 'MJ: Conversation Details' && c.Fields?.includes('AgentID'));
        expect(mainLinkRead?.ExtraFilter).toContain(MAIN_FILTER);
        expect(state.calls.some((c) => c.EntityName === 'MJ: Conversations' || c.EntityName === 'MJ: Conversation Branches')).toBe(false);
    });
});

describe('artifact-scope — message-link reads', () => {
    /** A link-read result with the fields BuildArtifactLinks reads. */
    function linkResult(success: boolean, errorMessage: string): CoreRunViewResult<ArtifactLinkRow> {
        return {
            Success: success,
            Results: [],
            ErrorMessage: errorMessage,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
        };
    }

    it('reads both link queries without a row cap', () => {
        const [inScope, anyPath] = ArtifactLinkQueries(ConversationEngine.TrunkScope(CONV));
        expect(inScope.IgnoreMaxRows).toBe(true);
        expect(anyPath.IgnoreMaxRows).toBe(true);
    });

    it('reports the error of the read across every path when only that read failed', () => {
        expect(() => BuildArtifactLinks(linkResult(true, ''), linkResult(false, 'any-path read denied')))
            .toThrow('Failed to load artifact links: any-path read denied');
    });

    it('reports the error of the in-scope read when it failed', () => {
        expect(() => BuildArtifactLinks(linkResult(false, 'in-scope read denied'), linkResult(true, '')))
            .toThrow('Failed to load artifact links: in-scope read denied');
    });

    it('reports an unknown error when the failed read has no message', () => {
        expect(() => BuildArtifactLinks(linkResult(true, 'stale'), linkResult(false, '')))
            .toThrow('Failed to load artifact links: unknown error');
    });
});

describe('LoadRecentArtifacts & standalone MJ: Artifacts fallback', () => {
    it('merges MJ: Artifacts and MJ: Conversation Artifacts, scoping both queries to the signed-in user, deduplicating case-insensitive UUIDs, and sorting newest first', async () => {
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: CONV }] };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'C10F0001-1CF0-4D0C-A001-000000000001',
                            Name: 'Raw-Milk Study',
                            Description: 'Cohort report',
                            Type: 'Markdown',
                            __mj_UpdatedAt: '2026-12-25T05:00:00Z',
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Conversation Artifacts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'c10f0001-1cf0-4d0c-a001-000000000001',
                            Name: 'Duplicate lowercase ID',
                            Description: 'Should be deduplicated',
                            ArtifactType: 'Markdown',
                            __mj_UpdatedAt: '2026-12-25T04:00:00Z',
                        },
                        {
                            ID: 'A1111111-1111-1111-1111-111111111111',
                            Name: 'Conversation Chart',
                            Description: 'Created in chat',
                            ArtifactType: 'Chart',
                            __mj_UpdatedAt: '2026-12-25T06:00:00Z',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const rows = await LoadRecentArtifacts(20);
        expect(rows.map((r) => r.ID)).toEqual([
            'A1111111-1111-1111-1111-111111111111',
            'C10F0001-1CF0-4D0C-A001-000000000001',
        ]);
        expect(rows[0].ArtifactType).toBe('Chart');
        expect(rows[1].ArtifactType).toBe('Markdown');

        const standaloneCall = state.calls.find((c) => c.EntityName === 'MJ: Artifacts');
        const conversationCall = state.calls.find((c) => c.EntityName === 'MJ: Conversation Artifacts');
        expect(standaloneCall?.ExtraFilter).toBe(
            "(UserID='user-1') AND (Visibility IS NULL OR Visibility='Always')",
        );
        expect(conversationCall?.ExtraFilter).toBe(`ConversationID IN ('${CONV}')`);
    });

    it('includes explicitly shared and collection-shared MJ: Artifacts while honoring explicit CanRead=false denials and scopes Conversation Artifacts to owned, shared, and directly granted items', async () => {
        const sharedConvId = '22222222-2222-2222-2222-222222222222';
        const expiredConvId = '33333333-3333-3333-3333-333333333333';
        const directConvArtifactId = '44444444-4444-4444-4444-444444444444';
        const allowedGrantArtifactId = '55555555-5555-5555-5555-555555555555';
        const deniedGrantArtifactId = '66666666-6666-6666-6666-666666666666';
        const collectionArtifactId = '77777777-7777-7777-7777-777777777777';

        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return {
                    Success: true,
                    Results: [
                        { ArtifactID: allowedGrantArtifactId, CanRead: true },
                        { ArtifactID: deniedGrantArtifactId, CanRead: false },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return { Success: true, Results: [{ CollectionID: 'col-1' }] };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [{ ArtifactVersionID: 'ver-col-1' }, { ArtifactVersionID: 'ver-col-denied' }],
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        { ArtifactID: collectionArtifactId },
                        // Explicit CanRead=false grant must override collection membership
                        { ArtifactID: deniedGrantArtifactId.toUpperCase() },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: CONV }] };
            }
            if (params.EntityName === 'MJ: Resource Permissions') {
                return {
                    Success: true,
                    Results: [
                        { ResourceRecordID: `ID|${sharedConvId}`, StartSharingAt: null, EndSharingAt: null },
                        { ResourceRecordID: expiredConvId, EndSharingAt: '2020-01-01T00:00:00Z' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Conversation Artifact Permissions') {
                return { Success: true, Results: [{ ConversationArtifactID: directConvArtifactId }] };
            }
            return { Success: true, Results: [] };
        };

        await LoadRecentArtifacts(20);

        const standaloneCall = state.calls.find((c) => c.EntityName === 'MJ: Artifacts');
        const conversationCall = state.calls.find((c) => c.EntityName === 'MJ: Conversation Artifacts');
        expect(standaloneCall?.ExtraFilter).toContain("UserID='user-1'");
        expect(standaloneCall?.ExtraFilter).toContain(allowedGrantArtifactId);
        expect(standaloneCall?.ExtraFilter).toContain(collectionArtifactId);
        expect(standaloneCall?.ExtraFilter).not.toContain(deniedGrantArtifactId);
        expect(standaloneCall?.ExtraFilter).toContain("(Visibility IS NULL OR Visibility='Always')");

        expect(conversationCall?.ExtraFilter).toContain(`ConversationID IN ('${CONV}','${sharedConvId}')`);
        expect(conversationCall?.ExtraFilter).not.toContain(expiredConvId);
        expect(conversationCall?.ExtraFilter).toContain(`ID IN ('${directConvArtifactId}')`);
    });

    it('fails closed: omits MJ: Conversation Artifacts query when the user has no accessible conversations or grants, and ignores collection grants when Artifact Permissions fails', async () => {
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return { Success: false, Results: [] };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return { Success: true, Results: [{ CollectionID: 'col-1' }] };
            }
            return { Success: true, Results: [] };
        };

        const rows = await LoadRecentArtifacts(20);
        expect(rows).toEqual([]);

        const standaloneCall = state.calls.find((c) => c.EntityName === 'MJ: Artifacts');
        const conversationCall = state.calls.find((c) => c.EntityName === 'MJ: Conversation Artifacts');
        expect(standaloneCall?.ExtraFilter).toBe(
            "(UserID='user-1') AND (Visibility IS NULL OR Visibility='Always')",
        );
        expect(conversationCall).toBeUndefined();
    });

    it('fails closed and returns empty list when no current user ID is available', async () => {
        const rows = await LoadRecentArtifacts(20, { ID: '' } as never);
        expect(rows).toEqual([]);
        expect(state.calls).toHaveLength(0);
    });

    it('LoadArtifact falls back to MJ: Artifacts and MJ: Artifact Versions when not in MJ: Conversation Artifacts', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Conversation Artifacts') {
                return { Load: async () => false };
            }
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'C10F0001-1CF0-4D0C-A001-000000000001',
                    Name: '2026 Keynote',
                    Description: 'Artisan cheese keynote',
                    Type: 'Markdown',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-2',
                            VersionNumber: 2,
                            Name: '2026 Keynote (Final)',
                            Description: 'Updated keynote slides',
                            Content: '# Future of Artisan Cheese\n\nKey takeaways.',
                            MimeType: 'text/markdown',
                        },
                        {
                            ID: 'ver-1',
                            VersionNumber: 1,
                            Content: '# Draft',
                            MimeType: 'text/markdown',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const loaded = await LoadArtifact('C10F0001-1CF0-4D0C-A001-000000000001');
        expect(loaded).not.toBeNull();
        expect(loaded?.name).toBe('2026 Keynote (Final)');
        expect(loaded?.TypeName).toBe('Markdown');
        expect(loaded?.ContentType).toBe('text/markdown');
        expect(loaded?.Version).toBe(2);
        expect(loaded?.VersionCount).toBe(2);
        expect(loaded?.kind).toBe('markdown');
        expect(loaded?.content).toContain('Future of Artisan Cheese');
    });

    it('LoadArtifact with sourceHint="artifact" loads MJ: Artifacts directly without probing MJ: Conversation Artifacts', async () => {
        const requestedEntities: string[] = [];
        state.entityObject = (entityName: string) => {
            requestedEntities.push(entityName);
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'C10F0001-1CF0-4D0C-A006-000000000006',
                    Name: 'Succession Study',
                    Description: 'Longitudinal study',
                    Type: 'Markdown Document',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-1',
                            VersionNumber: 1,
                            Content: '# Creamery Succession',
                            MimeType: 'text/markdown',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const loaded = await LoadArtifact('C10F0001-1CF0-4D0C-A006-000000000006', undefined, 'artifact');
        expect(loaded?.name).toBe('Succession Study');
        expect(loaded?.TypeName).toBe('Markdown Document');
        expect(requestedEntities).toEqual(['MJ: Artifacts']);
    });

    it('LoadArtifact returns desktop-fallback state for file-backed MJ: Artifact Versions (ContentMode="File") instead of a blank body (Cycle 4 F-2)', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'F11E0001-1CF0-4D0C-A001-000000000001',
                    Name: 'Annual Report PDF',
                    Description: 'Audited financials',
                    Type: 'PDF',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-file-1',
                            VersionNumber: 1,
                            ContentMode: 'File',
                            Content: null,
                            FileID: 'FILE-9999',
                            FileName: 'annual-report-2026.pdf',
                            MimeType: 'application/pdf',
                            ContentSizeBytes: 245760,
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const loaded = await LoadArtifact('F11E0001-1CF0-4D0C-A001-000000000001', undefined, 'artifact');
        expect(loaded).not.toBeNull();
        expect(loaded?.kind).toBe('desktop-fallback');
        expect(loaded?.ContentMode).toBe('File');
        expect(loaded?.FileName).toBe('annual-report-2026.pdf');
        expect(loaded?.FileID).toBe('FILE-9999');
        expect(loaded?.ContentType).toBe('application/pdf');
        expect(loaded?.FallbackReason).toContain('annual-report-2026.pdf');
        expect(loaded?.FallbackReason).toContain('application/pdf');
    });

    it('LoadArtifact returns desktop-fallback state when a standalone artifact version has no inline Content (Cycle 4 F-2)', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'E0000001-1CF0-4D0C-A001-000000000002',
                    Name: 'Empty Version Artifact',
                    Description: 'No inline payload',
                    Type: 'Markdown',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-empty-1',
                            VersionNumber: 1,
                            ContentMode: 'Text',
                            Content: '   ',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const loaded = await LoadArtifact('E0000001-1CF0-4D0C-A001-000000000002', undefined, 'artifact');
        expect(loaded).not.toBeNull();
        expect(loaded?.kind).toBe('desktop-fallback');
        expect(loaded?.FallbackReason).toContain('no inline text content');
    });

    it('LoadArtifact throws when MJ: Artifact Versions RunView fails so the detail screen renders its error state (Cycle 4 F-2)', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'ERR00001-1CF0-4D0C-A001-000000000003',
                    Name: 'Restricted Report',
                    Description: null,
                    Type: 'Markdown',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: false,
                    Results: [],
                    ErrorMessage: 'Permission denied reading MJ: Artifact Versions',
                };
            }
            return { Success: true, Results: [] };
        };

        await expect(
            LoadArtifact('ERR00001-1CF0-4D0C-A001-000000000003', undefined, 'artifact'),
        ).rejects.toThrow('Permission denied reading MJ: Artifact Versions');
    });

    it('rejects an unavailable explicitly requested version', async () => {
        state.entityObject = artifactEntity({});
        state.runView = () => ({
            Success: true,
            Results: [{ ID: 'v2', VersionNumber: 2, Content: 'Draft' }],
        });

        await expect(LoadArtifact('a1', undefined, 'artifact', 'v1')).rejects.toThrow(/version/i);
    });

    it('opens the exact requested version when present and defaults to latest only when versionId is omitted', async () => {
        state.entityObject = artifactEntity({});
        state.runView = () => ({
            Success: true,
            Results: [
                { ID: 'v2', VersionNumber: 2, Content: 'Draft v2' },
                { ID: 'v1', VersionNumber: 1, Content: 'Approved v1' },
            ],
        });

        const pinned = await LoadArtifact('a1', undefined, 'artifact', 'v1');
        expect(pinned?.VersionID).toBe('v1');
        expect(pinned?.Version).toBe(1);
        expect(pinned?.content).toBe('Approved v1');

        const latest = await LoadArtifact('a1', undefined, 'artifact');
        expect(latest?.VersionID).toBe('v2');
        expect(latest?.Version).toBe(2);
    });

    it('rejects an unavailable explicitly requested version on legacy MJ: Conversation Artifacts too', async () => {
        state.entityObject = artifactEntity({});
        state.runView = (params) =>
            noLinks(params) ?? {
                Success: true,
                Results: [{ ID: 'v2', Version: 2, Content: 'Draft' }],
            };

        await expect(LoadArtifact('a1', undefined, undefined, 'v1')).rejects.toThrow(/version/i);
    });

    it('P2 #4: propagates failed standalone MJ: Artifacts query in LoadRecentArtifacts even when MJ: Conversation Artifacts succeeds with zero rows', async () => {
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: CONV }] };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: false, Results: [], ErrorMessage: 'Standalone artifacts store unavailable' };
            }
            if (params.EntityName === 'MJ: Conversation Artifacts') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        };

        await expect(LoadRecentArtifacts(20)).rejects.toThrow(/Standalone artifacts store unavailable/i);
    });

    it('throws an explicit unavailable-version error when an explicit versionId disappears between metadata lookup and content retrieval', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'A10F0001-1CF0-4D0C-A001-000000000009',
                    Name: 'Quarterly Forecast',
                    Description: 'Revenue projections',
                    Type: 'Markdown',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions' && params.Fields?.includes('Content')) {
                // Version row disappeared before content fetch
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                // Metadata lookup without Content LOB column
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-race-1',
                            VersionNumber: 1,
                            ContentMode: 'Text',
                            MimeType: 'text/markdown',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        await expect(
            LoadArtifact('A10F0001-1CF0-4D0C-A001-000000000009', undefined, 'artifact', 'ver-race-1'),
        ).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof ArtifactVersionUnavailableError &&
                IsArtifactVersionUnavailableError(err) &&
                /Requested artifact version "ver-race-1" is unavailable/i.test(err.message),
        );

        await expect(LoadArtifactVersionContent('ver-race-1', 'artifact')).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof ArtifactVersionUnavailableError &&
                IsArtifactVersionUnavailableError(err) &&
                /Artifact version "ver-race-1" is unavailable/i.test(err.message),
        );
    });

    it('does not misreport a transient backend "Service unavailable" error as a missing pinned artifact version', async () => {
        state.entityObject = (entityName: string) => {
            if (entityName === 'MJ: Artifacts') {
                return {
                    ID: 'A10F0001-1CF0-4D0C-A001-000000000010',
                    Name: 'Quarterly Forecast',
                    Description: 'Revenue projections',
                    Type: 'Markdown',
                    Load: async () => true,
                };
            }
            return { Load: async () => false };
        };
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Versions' && params.Fields?.includes('Content')) {
                return {
                    Success: false,
                    Results: [],
                    ErrorMessage: 'Service unavailable',
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-pinned-1',
                            VersionNumber: 1,
                            ContentMode: 'Text',
                            MimeType: 'text/markdown',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        let caught: unknown;
        try {
            await LoadArtifact('A10F0001-1CF0-4D0C-A001-000000000010', undefined, 'artifact', 'ver-pinned-1');
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(ArtifactVersionUnavailableError);
        expect(IsArtifactVersionUnavailableError(caught)).toBe(false);
        expect((caught as Error).message).toBe('Service unavailable');
    });

    it('propagates failed shared-collection artifact lookups as an error instead of returning an empty list', async () => {
        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return { Success: true, Results: [{ CollectionID: 'col-shared-1' }] };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: false,
                    Results: [],
                    ErrorMessage: 'Collection artifacts store unavailable',
                };
            }
            return { Success: true, Results: [] };
        };

        await expect(LoadRecentArtifacts(20)).rejects.toThrow(
            /Collection artifacts store unavailable/i,
        );

        state.runView = (params) => {
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return { Success: true, Results: [{ CollectionID: 'col-shared-1' }] };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return { Success: true, Results: [{ ArtifactVersionID: 'ver-shared-1' }] };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: false,
                    Results: [],
                    ErrorMessage: 'Artifact versions lookup denied',
                };
            }
            return { Success: true, Results: [] };
        };

        await expect(LoadRecentArtifacts(20)).rejects.toThrow(/Artifact versions lookup denied/i);
    });
});
