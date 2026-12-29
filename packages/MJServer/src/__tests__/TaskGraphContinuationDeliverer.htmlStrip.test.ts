/**
 * Regression tests for linear-time HTML stripping in `TaskGraphContinuationDeliverer` (#6478).
 *
 * Exercises the existing public `PostMessage` surface so this file compiles cleanly on
 * unpatched `origin/next` and fails there on both correctness (whitespace/attributes on
 * `<style>`/`<script>` closing tags, unclosed raw-text blocks, comments containing `>`,
 * quoted `>` in attributes) and quadratic regex backtracking.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { fromMetadataProvider } = vi.hoisted(() => ({
    fromMetadataProvider: vi.fn(),
}));

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    RunView: {
        FromMetadataProvider: fromMetadataProvider,
    },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: { Users: [{ ID: 'submitter-1' }] },
        Users: [{ ID: 'submitter-1' }],
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJConversationDetailEntity: class {},
    MJConversationDetailEntityExtended: class {},
    MJAIAgentRunEntity: class {},
}));

vi.mock('@memberjunction/ai-core-plus', () => ({
    MJAIAgentEntityExtended: class {},
    TASK_SECURITY_ENVELOPE_VERSION: 1,
}));

vi.mock('@memberjunction/task-graph', () => ({
    ExecutionUserForEnvelope: (user: object) => user,
}));

vi.mock('@memberjunction/actions', () => ({
    ActionEngineServer: {
        Instance: {
            Config: vi.fn(),
            Actions: [],
        },
    },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Agents: [] } },
}));

vi.mock('@memberjunction/ai', () => ({
    ChatMessageRole: { user: 'user' },
}));

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        RunAgent = vi.fn();
        ProcessAgentArtifacts = vi.fn();
    },
}));

import { TaskGraphContinuationDeliverer } from '../services/TaskGraphContinuationDeliverer';
import type { TaskContinuationParams } from '@memberjunction/task-graph';
import type { UserInfo } from '@memberjunction/core';
import type { PubSubEngine } from 'type-graphql';

interface MockDetailRow {
    ID: string;
    ConversationID: string;
    BranchID: string | null;
    UserID: string;
    Role: string;
    Status: string;
    HiddenToUser: boolean;
    Message: string;
    AgentID: string | null;
    NewRecord: ReturnType<typeof vi.fn>;
    MarkServerAuthoredReply: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string };
}

function createDetailRow(): MockDetailRow {
    let marked = false;
    return {
        ID: 'reply-detail-1',
        ConversationID: 'conv-1',
        BranchID: null,
        UserID: 'owner-1',
        Role: '',
        Status: '',
        HiddenToUser: true,
        Message: '',
        AgentID: null,
        NewRecord: vi.fn(),
        MarkServerAuthoredReply: vi.fn(() => {
            marked = true;
        }),
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockImplementation(async () => marked),
        LatestResult: { CompleteMessage: '' },
    };
}

async function renderReportMessage(html: string, name?: string): Promise<string> {
    const rows: MockDetailRow[] = [];
    const provider = {
        GetEntityObject: vi.fn().mockImplementation(async () => {
            const row = createDetailRow();
            rows.push(row);
            return row;
        }),
    };
    const providerFactory = { CreateProvider: vi.fn().mockResolvedValue(provider) };
    const pubSub = { publish: vi.fn().mockResolvedValue(undefined) } as unknown as PubSubEngine;

    fromMetadataProvider.mockReturnValue({
        RunView: vi.fn().mockImplementation(async (rvParams: { EntityName: string }) => {
            if (rvParams.EntityName === 'MJ: Tasks') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 't1',
                            Name: 'Write Report',
                            OutputPayload: JSON.stringify({ report: name ? { name, html } : { html } }),
                        },
                    ],
                };
            }
            return { Success: false, Results: [] };
        }),
    });

    const deliverer = new TaskGraphContinuationDeliverer(
        providerFactory as never,
        { ID: 'user-1' } as UserInfo,
        pubSub,
    );

    const params: TaskContinuationParams = {
        ParentTaskID: 'parent-1',
        WorkflowName: 'Report Workflow',
        ConversationDetailID: 'detail-1',
        SubmittedByAgentRunID: 'run-1',
        SubmittedByUserID: 'submitter-1',
        ReinvokeDepth: 0,
        Tasks: [{ TaskID: 't1', Name: 'Write Report', Status: 'Complete' }],
        Summary: '1 of 1 steps completed.',
    };

    await deliverer.PostMessage(params);
    return rows[1]?.Message ?? '';
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('TaskGraphContinuationDeliverer report HTML stripping (#6478)', () => {
    it('extracts plain text from standard report HTML while stripping style and script blocks', async () => {
        const html = [
            '<style>body { color: red; }</style>',
            '<script>console.log("ignore");</script>',
            '<h1>Q4 Sales</h1>',
            '<p>Revenue grew <b>25%</b>\n\n  YoY.</p>',
        ].join('');

        const message = await renderReportMessage(html);
        expect(message).toContain('Report Excerpt: Q4 Sales Revenue grew 25% YoY.');
        expect(message).not.toContain('color: red');
        expect(message).not.toContain('console.log');
    });

    it('strips style elements whose opening or closing tags contain whitespace', async () => {
        const message = await renderReportMessage(
            '<style >body { color: red; }</style ><p>Quarterly Revenue</p>',
        );
        expect(message).toContain('Report Excerpt: Quarterly Revenue');
        expect(message).not.toContain('color: red');
    });

    it('strips script elements with attributes and whitespace/newlines in closing tags', async () => {
        const message = await renderReportMessage(
            '<script type="text/javascript">window.secret = 1;</script\n\t><p>Executive Summary</p>',
        );
        expect(message).toContain('Report Excerpt: Executive Summary');
        expect(message).not.toContain('window.secret');
    });

    it('handles mixed-case raw-text tags and preserves non-matching tag prefixes', async () => {
        const message = await renderReportMessage(
            '<StYlE>.a { display: none; }</sTyLe><SCRIPT>bad()</SCRIPT><scripture>Keep this</scripture>',
        );
        expect(message).toContain('Report Excerpt: Keep this');
        expect(message).not.toContain('display: none');
        expect(message).not.toContain('bad()');
    });

    it('ignores fake closing tag prefixes inside script content', async () => {
        const message = await renderReportMessage(
            '<script>const s = "</scriptfake>"; secret();</script><p>After</p>',
        );
        expect(message).toContain('Report Excerpt: After');
        expect(message).not.toContain('secret()');
    });

    it('drops unclosed script and style blocks without leaking their contents', async () => {
        const scriptMsg = await renderReportMessage('<p>Visible</p><script>neverClosedSecret()');
        expect(scriptMsg).toContain('Report Excerpt: Visible');
        expect(scriptMsg).not.toContain('neverClosedSecret');

        const styleMsg = await renderReportMessage('<p>Start</p><style>.secret { display: none; }');
        expect(styleMsg).toContain('Report Excerpt: Start');
        expect(styleMsg).not.toContain('.secret');
    });

    it('strips HTML comments containing > characters', async () => {
        const message = await renderReportMessage('<p>Before</p><!-- hidden > comment --><p>After</p>');
        expect(message).toContain('Report Excerpt: Before After');
        expect(message).not.toContain('comment');
    });

    it('handles quoted > characters inside opening tag attributes', async () => {
        const message = await renderReportMessage('<div data-label="a > b">Metrics</div>');
        expect(message).toContain('Report Excerpt: Metrics');
        expect(message).not.toContain('b">');
    });

    it('does not shift tag offsets when Unicode characters precede a raw-text tag', async () => {
        const message = await renderReportMessage('İstanbul <script>alert(1)</script><p>Summary</p>');
        expect(message).toContain('Report Excerpt: İstanbul Summary');
        expect(message).not.toContain('alert(1)');
    });

    it('strips pathological repeated unclosed style tags in linear time', async () => {
        const input = `${'<style>'.repeat(30000)}tail`;
        const start = performance.now();
        const message = await renderReportMessage(input, 'Stress Report');
        const elapsedMs = performance.now() - start;

        expect(elapsedMs).toBeLessThan(250);
        expect(message).toContain('Report Title: Stress Report');
        expect(message).not.toContain('<style>');
    });
});
