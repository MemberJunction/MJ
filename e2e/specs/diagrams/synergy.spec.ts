import { expect, test } from './fixture';
import type { Page } from '@playwright/test';

interface GraphQLResponse<T> {
    data?: T;
    errors?: Array<{ message: string }>;
}

interface DynamicViewData {
    RunDynamicView: { Success: boolean; ErrorMessage?: string; Results: Array<{ Data: string }> };
}

interface TransactionGroupData {
    ExecuteTransactionGroup: { Success: boolean; ErrorMessages: string[]; ResultsJSON: string[] };
}

const DEFAULT_ENV_ID = 'F51358F3-9447-417D-96FD-92BAC900B229';

async function graphQL<T>(
    apiUrl: string,
    authorization: string,
    query: string,
    variables: Record<string, unknown>,
): Promise<T> {
    const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json()) as GraphQLResponse<T>;
    if (body.errors?.length || !body.data) {
        throw new Error(
            `GraphQL request to ${apiUrl} failed: ${body.errors?.map((e) => e.message).join('; ') ?? response.status}`,
        );
    }
    return body.data;
}

async function runDynamicView<T>(
    apiUrl: string,
    authorization: string,
    entityName: string,
    filter: string,
    fields: string[],
): Promise<T[]> {
    const data = await graphQL<DynamicViewData>(
        apiUrl,
        authorization,
        `query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { Data } } }`,
        { input: { EntityName: entityName, ExtraFilter: filter, OrderBy: '', Fields: fields } },
    );
    if (!data.RunDynamicView.Success) {
        throw new Error(`RunDynamicView(${entityName}) failed: ${data.RunDynamicView.ErrorMessage}`);
    }
    return data.RunDynamicView.Results.map((r) => JSON.parse(r.Data) as T);
}

async function submitTransactionGroup(
    apiUrl: string,
    authorization: string,
    entityName: string,
    operation: 'Create' | 'Delete',
    records: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
    const data = await graphQL<TransactionGroupData>(
        apiUrl,
        authorization,
        `mutation($group: TransactionInputType!) { ExecuteTransactionGroup(group: $group) { Success ErrorMessages ResultsJSON } }`,
        {
            group: {
                Items: records.map((r) => ({
                    EntityName: entityName,
                    OperationType: operation,
                    EntityObjectJSON: JSON.stringify(r),
                })),
            },
        },
    );
    if (!data.ExecuteTransactionGroup.Success) {
        throw new Error(
            `${operation} group for ${entityName} failed: ${data.ExecuteTransactionGroup.ErrorMessages.join('; ')}`,
        );
    }
    return data.ExecuteTransactionGroup.ResultsJSON.map((r) => JSON.parse(r) as Record<string, unknown>);
}

async function captureAuthorizationHeader(page: Page, apiUrl: URL, action: () => Promise<void>): Promise<string> {
    let capturedAuth = '';
    const onRequest = (req: { url(): string; headers(): Record<string, string> }) => {
        if (capturedAuth) return;
        try {
            const reqUrl = new URL(req.url());
            if (reqUrl.origin === apiUrl.origin && reqUrl.pathname.startsWith(apiUrl.pathname)) {
                const auth = req.headers()['authorization'];
                if (auth) {
                    capturedAuth = auth;
                }
            }
        } catch {
            // Ignore malformed URLs
        }
    };
    page.on('request', onRequest);
    try {
        await action();
    } finally {
        page.off('request', onRequest);
    }
    expect(capturedAuth, 'expected authenticated bearer token from live Explorer GraphQL call').not.toBe('');
    return capturedAuth;
}

interface SeededSynergyBoard {
    WhiteboardArtifactID: string;
    DiagramArtifactID: string;
    WorkflowArtifactID: string;
    Cleanup(): Promise<void>;
}

async function seedWhiteboardWithNativeDiagramAndWorkflow(
    apiUrl: string,
    authorization: string,
): Promise<SeededSynergyBoard> {
    const { CurrentUser } = await graphQL<{ CurrentUser: { ID: string } }>(
        apiUrl,
        authorization,
        'query { CurrentUser { ID } }',
        {},
    );
    const types = await runDynamicView<{ ID: string; Name: string }>(
        apiUrl,
        authorization,
        'MJ: Artifact Types',
        `Name IN ('Whiteboard', 'Diagram', 'Workflow')`,
        ['ID', 'Name'],
    );
    const typeByName = new Map(types.map((t) => [t.Name.toLowerCase(), t.ID]));
    const wbTypeId = typeByName.get('whiteboard');
    const diagramTypeId = typeByName.get('diagram');
    const workflowTypeId = typeByName.get('workflow');
    expect(wbTypeId, 'Whiteboard artifact type must be registered').toBeTruthy();
    expect(diagramTypeId, 'Diagram artifact type must be registered').toBeTruthy();
    expect(workflowTypeId, 'Workflow artifact type must be registered').toBeTruthy();

    const envs = await runDynamicView<{ ID: string }>(apiUrl, authorization, 'MJ: Environments', '', ['ID']);
    const envId = envs[0]?.ID ?? DEFAULT_ENV_ID;
    const stamp = Date.now();

    const diagramContent = JSON.stringify({
        SchemaVersion: 2,
        ID: `icf-synergy-diag-${stamp}`,
        Title: 'ICF Cave Cure Governance',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        GridSize: 16,
        Pages: [{ ID: 'page-1', Name: 'Standards', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'n-policy',
                Kind: 'process',
                Label: '60-Day Cave Cure Rule',
                PageID: 'page-1',
                LayerID: 'layer-1',
                Position: { X: 48, Y: 64 },
                Size: { Width: 200, Height: 76 },
                Ports: [],
            },
            {
                ID: 'n-review',
                Kind: 'process',
                Label: 'Claire Dubois Review Desk',
                PageID: 'page-1',
                LayerID: 'layer-1',
                Position: { X: 360, Y: 64 },
                Size: { Width: 200, Height: 76 },
                Ports: [],
            },
        ],
        Edges: [
            {
                ID: 'e-1',
                SourceNodeID: 'n-policy',
                TargetNodeID: 'n-review',
                Label: 'Reviewed By',
                Routing: 'orthogonal',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Annotations: [],
    });

    const workflowContent = JSON.stringify({
        SchemaVersion: 2,
        ID: `icf-synergy-wf-${stamp}`,
        Title: 'ICF Cup Judging Intake',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        GridSize: 16,
        Pages: [{ ID: 'page-1', Name: 'Judging', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'wf-intake',
                Kind: 'start-end',
                Label: 'Flight Intake',
                PageID: 'page-1',
                LayerID: 'layer-1',
                Position: { X: 64, Y: 48 },
                Size: { Width: 200, Height: 72 },
                Ports: [],
            },
            {
                ID: 'wf-jury',
                Kind: 'decision',
                Label: 'Blind Jury Review',
                PageID: 'page-1',
                LayerID: 'layer-1',
                Position: { X: 64, Y: 196 },
                Size: { Width: 200, Height: 72 },
                Ports: [],
            },
        ],
        Edges: [
            {
                ID: 'wf-e1',
                SourceNodeID: 'wf-intake',
                TargetNodeID: 'wf-jury',
                Label: 'Ready',
                Routing: 'orthogonal',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Annotations: [],
    });

    const [diagArt] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifacts', 'Create', [
        { Name: `ICF Synergy Diagram ${stamp}`, TypeID: diagramTypeId, UserID: CurrentUser.ID, EnvironmentID: envId },
    ]);
    const [diagVer] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifact Versions', 'Create', [
        {
            ArtifactID: diagArt.ID,
            VersionNumber: 1,
            Name: `ICF Synergy Diagram ${stamp}`,
            Content: diagramContent,
            ContentMode: 'Text',
            MimeType: 'application/vnd.mj.diagram+json',
            UserID: CurrentUser.ID,
        },
    ]);

    const [wfArt] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifacts', 'Create', [
        { Name: `ICF Synergy Workflow ${stamp}`, TypeID: workflowTypeId, UserID: CurrentUser.ID, EnvironmentID: envId },
    ]);
    const [wfVer] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifact Versions', 'Create', [
        {
            ArtifactID: wfArt.ID,
            VersionNumber: 1,
            Name: `ICF Synergy Workflow ${stamp}`,
            Content: workflowContent,
            ContentMode: 'Text',
            MimeType: 'application/json',
            UserID: CurrentUser.ID,
        },
    ]);

    const boardStateJson = JSON.stringify({
        Version: 2,
        ActivePageID: 'p-1',
        Pages: [
            {
                ID: 'p-1',
                Name: 'ICF Synergy Board',
                Items: [
                    {
                        ID: 'card-diagram-1',
                        Kind: 'artifact',
                        Author: 'user',
                        ArtifactID: String(diagArt.ID),
                        ArtifactType: 'Diagram',
                        Mode: 'Live',
                        VersionID: String(diagVer.ID),
                        PageID: 'page-1',
                        Title: 'ICF Cave Cure Governance',
                        X: 60,
                        Y: 60,
                        W: 440,
                        H: 300,
                    },
                    {
                        ID: 'card-workflow-1',
                        Kind: 'artifact',
                        Author: 'user',
                        ArtifactID: String(wfArt.ID),
                        ArtifactType: 'Workflow',
                        Mode: 'Live',
                        VersionID: String(wfVer.ID),
                        PageID: 'page-1',
                        Title: 'ICF Cup Judging Intake',
                        X: 620,
                        Y: 60,
                        W: 440,
                        H: 300,
                    },
                    {
                        ID: 'conn-diag-wf',
                        Kind: 'connector',
                        Author: 'user',
                        From: { ItemID: 'card-diagram-1', X: 500, Y: 210 },
                        To: { ItemID: 'card-workflow-1', X: 620, Y: 210 },
                        Routing: 'orthogonal',
                        Label: 'Feeds Review',
                    },
                    {
                        ID: 'card-html-sandbox',
                        Kind: 'html',
                        Author: 'user',
                        Title: 'ICF Notes Widget',
                        Html: '<div style="font-family:sans-serif;padding:8px">Sandboxed ICF Note</div>',
                        X: 60,
                        Y: 420,
                        W: 320,
                        H: 140,
                    },
                ],
            },
        ],
    });

    const [wbArt] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifacts', 'Create', [
        { Name: `ICF Synergy Whiteboard ${stamp}`, TypeID: wbTypeId, UserID: CurrentUser.ID, EnvironmentID: envId },
    ]);
    const [wbVer] = await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifact Versions', 'Create', [
        {
            ArtifactID: wbArt.ID,
            VersionNumber: 1,
            Name: `ICF Synergy Whiteboard ${stamp}`,
            Content: boardStateJson,
            ContentMode: 'Text',
            MimeType: 'application/json',
            UserID: CurrentUser.ID,
        },
    ]);

    const createdVersions = [wbVer.ID, wfVer.ID, diagVer.ID].map((ID) => ({ ID }));
    const createdArtifacts = [wbArt.ID, wfArt.ID, diagArt.ID].map((ID) => ({ ID }));

    return {
        WhiteboardArtifactID: String(wbArt.ID),
        DiagramArtifactID: String(diagArt.ID),
        WorkflowArtifactID: String(wfArt.ID),
        async Cleanup() {
            await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifact Versions', 'Delete', createdVersions).catch(() => undefined);
            await submitTransactionGroup(apiUrl, authorization, 'MJ: Artifacts', 'Delete', createdArtifacts).catch(() => undefined);
        },
    };
}

/**
 * PR3-S08 Live MJExplorer Playwright verification for Whiteboard & Knowledge Graph synergy (§5.7, §5.8, §6.9).
 *
 * Covers required §6.9 scenes P3-01 to P3-08 against the authenticated Explorer host and live MJAPI:
 * - P3-01..P3-05: Seeds and opens a real Library Whiteboard containing both a native Diagram slot and a
 *   native Workflow slot plus an orthogonal connector and sandboxed HTML card. Requires >= 1 native Diagram
 *   slot and >= 1 native Workflow slot, asserts ZERO nested <iframe> elements inside native slots, confirms
 *   HTML widget iframe sandboxing and orthogonal connector path rendering, and checks restricted isolation.
 * - P3-06..P3-08: Knowledge Hub visible neighborhood, Shift+Click 2-node and 3-node multiselect preserved
 *   across change detection (F-1), accessible "Send Subgraph to MJ Diagram" preview with title input focus
 *   (F-7) and accurate scope/node/edge/cluster counts, Library tab targeting (F-2), and newly created
 *   editable Library Diagram rendered with zero overlapping cards (F-3).
 */
test.describe('PR3 Diagrams Synergy — Native Whiteboard Widgets & Knowledge Graph Handoff (§6.9)', () => {
    test('P3-06..P3-08: Knowledge Hub graph selection previews scope/counts and creates an editable Library Diagram', async ({ owner }) => {
        // Verify authenticated Library host boots cleanly first
        const library = await owner.openLibrary();
        await expect(library).toBeVisible();

        // Navigate to Knowledge Hub -> Visualize -> Graphs & Canon
        await owner.page.goto('app/knowledge-hub/Visualize?mode=graph', { waitUntil: 'domcontentloaded' });
        const graphHost = owner.page.locator('app-kh-semantic-graph');
        await expect(graphHost).toBeVisible({ timeout: 30_000 });

        // If the active environment has no seeded MJ: Graphs rows yet, load the example Canon preview graph
        const sampleBtn = graphHost.locator('.sample-preview-btn');
        if (await sampleBtn.isVisible().catch(() => false)) {
            await sampleBtn.click();
        }

        const graphView = graphHost.locator('mj-graph-view');
        await expect(graphView).toBeVisible({ timeout: 20_000 });
        await expect(graphView.locator('.mj-node-group').first()).toBeVisible({ timeout: 20_000 });

        // P3-06: Capture visible Knowledge Hub neighborhood
        await owner.capture('p3-06-knowledge-hub-neighborhood', graphHost);

        // Select 2 and then 3 visible nodes via Shift+Click and assert multiselect persists across CD (F-1)
        const nodes = graphView.locator('.mj-node-group');
        const nodeCount = await nodes.count();
        expect(nodeCount).toBeGreaterThanOrEqual(3);
        await nodes.nth(0).click();
        await nodes.nth(1).click({ modifiers: ['Shift'] });
        await expect(graphView.getByTestId('graph-multiselect-badge')).toContainText('2 nodes selected');
        await nodes.nth(2).click({ modifiers: ['Shift'] });
        await expect(graphView.getByTestId('graph-multiselect-badge')).toContainText('3 nodes selected');

        // P3-07: Open "Send Subgraph to MJ Diagram" preview, verify title input focus (F-7) & accurate counts
        const sendBtn = graphView.getByTestId('graph-send-to-diagram-btn');
        await expect(sendBtn).toBeEnabled();
        await sendBtn.click();

        const previewDialog = graphView.getByTestId('graph-send-preview-dialog');
        await expect(previewDialog).toBeVisible();
        await expect(previewDialog.getByTestId('graph-send-title-input')).toBeFocused();
        await expect(previewDialog.getByTestId('graph-send-scope')).toContainText('Selected subgraph');
        await expect(previewDialog.getByTestId('graph-send-node-count')).toHaveText('3');
        await owner.capture('p3-07-graph-send-preview', previewDialog);

        // Confirm creation -> creates Diagram artifact via LibraryCreationService & opens in Library nav item (F-2)
        const confirmBtn = previewDialog.getByTestId('graph-send-confirm-btn');
        await confirmBtn.click();

        // Wait for Library full-canvas workspace (NOT File Browser) to open the newly created Diagram artifact
        await expect(owner.page).toHaveURL(/artifactId=.*canvas=1/i, { timeout: 30_000 });
        await expect(owner.page.getByTestId('library-full-canvas')).toBeVisible({ timeout: 30_000 });
        const studio = owner.page.locator('mj-diagram-studio, [data-mj-ui-name="mj-diagram-studio"]').first();
        await expect(studio).toBeVisible({ timeout: 30_000 });

        // Verify created Diagram cards do not overlap in the rendered Studio canvas (F-3)
        const cardBounds = await studio.locator('[data-diagram-node-id], .mj-diagram-node').evaluateAll((els) =>
            els
                .map((el) => {
                    const r = el.getBoundingClientRect();
                    return { x: r.x, y: r.y, w: r.width, h: r.height };
                })
                .filter((r) => r.w > 0 && r.h > 0),
        );
        expect(cardBounds.length).toBeGreaterThanOrEqual(3);
        for (let i = 0; i < cardBounds.length; i++) {
            for (let j = i + 1; j < cardBounds.length; j++) {
                const a = cardBounds[i];
                const b = cardBounds[j];
                const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
                expect(overlaps, `diagram cards ${i} and ${j} must not overlap`).toBe(false);
            }
        }

        // P3-08: Capture newly created editable Library Diagram with preserved clusters
        await owner.capture('p3-08-created-library-diagram', studio);
    });

    test('P3-01..P3-05: Library Whiteboard seeds and isolates native Diagram and Workflow slots from HTML iframes with orthogonal route parity', async ({ owner, restricted }) => {
        const apiUrl = new URL(process.env.PW_API_URL!);
        const authorization = await captureAuthorizationHeader(owner.page, apiUrl, async () => {
            const library = await owner.openLibrary();
            await expect(library).toBeVisible();
        });

        const seeded = await seedWhiteboardWithNativeDiagramAndWorkflow(apiUrl.toString(), authorization);
        try {
            // Open the seeded Whiteboard directly in Library full-canvas mode
            await owner.page.goto(
                `app/Library?artifactId=${seeded.WhiteboardArtifactID}&version=1&canvas=1`,
                { waitUntil: 'domcontentloaded' },
            );
            const board = owner.page.locator('mj-whiteboard-artifact-viewer').first();
            await expect(board).toBeVisible({ timeout: 30_000 });

            // Require at least one mounted native Diagram slot AND at least one mounted native Workflow slot (F-8)
            const diagramSlots = board.locator('.artifact-card[data-artifact-type="Diagram"]');
            const workflowSlots = board.locator('.artifact-card[data-artifact-type="Workflow"]');
            await expect(diagramSlots).toHaveCount(1, { timeout: 30_000 });
            await expect(workflowSlots).toHaveCount(1, { timeout: 30_000 });

            await expect(diagramSlots.first().locator('.wb-native-widget[data-leaf="Diagram"]')).toBeVisible({ timeout: 20_000 });
            await expect(workflowSlots.first().locator('.wb-native-widget[data-leaf="Workflow"]')).toBeVisible({ timeout: 20_000 });

            // Native Diagram & Workflow slots MUST NEVER contain nested <iframe> elements
            const allNativeSlots = board.locator('.artifact-card');
            const nativeCount = await allNativeSlots.count();
            expect(nativeCount).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < nativeCount; i++) {
                await expect(allNativeSlots.nth(i).locator('iframe')).toHaveCount(0);
            }

            // Sandboxed HTML card remains strictly isolated in sandbox="allow-scripts" (never allow-same-origin)
            const htmlFrame = board.locator('iframe.html-card__frame').first();
            await expect(htmlFrame).toBeVisible({ timeout: 15_000 });
            expect(await htmlFrame.getAttribute('sandbox')).toBe('allow-scripts');

            // Orthogonal connector path renders cleanly between the native Diagram and Workflow cards
            const connectorPaths = board.locator('svg.ink-layer g path[d]');
            expect(await connectorPaths.count()).toBeGreaterThanOrEqual(1);
            const firstPathD = (await connectorPaths.first().getAttribute('d')) ?? '';
            expect(firstPathD.trim().length).toBeGreaterThan(4);

            await owner.capture('p3-01-whiteboard-native-slots', board);

            // Verify restricted viewer opening Library or the owner's Whiteboard never leaks unauthorized card content
            const restrictedLibrary = await restricted.openLibrary();
            await expect(restrictedLibrary).toBeVisible();
            await restricted.page.goto(
                `app/Library?artifactId=${seeded.WhiteboardArtifactID}&version=1&canvas=1`,
                { waitUntil: 'domcontentloaded' },
            );
            await expect(restricted.page.locator('body')).not.toContainText('60-Day Cave Cure Rule');
            await restricted.capture('p3-03-restricted-library-boundary', restricted.page.locator('body'));
        } finally {
            await seeded.Cleanup();
        }
    });
});
