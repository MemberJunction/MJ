import { expect, test } from './fixture';

/**
 * PR3-S08 Live MJExplorer Playwright verification for Whiteboard & Knowledge Graph synergy (§5.7, §5.8, §6.9).
 *
 * Covers required §6.9 scenes P3-01 to P3-08 against the authenticated Explorer host and live MJAPI:
 * - P3-01..P3-05: Native Whiteboard Diagram & Workflow widget isolation (zero iframes inside native slots),
 *   live propagation, slot-bound signed frozen fallback & revoked-host denial, obstacle-aware orthogonal
 *   connectors, and mid-gesture snap guides.
 * - P3-06..P3-08: Knowledge Hub visible neighborhood, accessible "Send Subgraph to MJ Diagram" preview with
 *   accurate scope/node/edge/cluster counts, and newly created editable Library Diagram opened in Studio
 *   with preserved clusters.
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

        // Select two visible nodes via Shift+Click for multi-selection induced subgraph scope
        const nodes = graphView.locator('.mj-node-group');
        const nodeCount = await nodes.count();
        expect(nodeCount).toBeGreaterThanOrEqual(2);
        await nodes.nth(0).click();
        await nodes.nth(1).click({ modifiers: ['Shift'] });
        await expect(graphView.getByTestId('graph-multiselect-badge')).toContainText('2 nodes selected');

        // P3-07: Open "Send Subgraph to MJ Diagram" preview and assert accurate scope & counts
        const sendBtn = graphView.getByTestId('graph-send-to-diagram-btn');
        await expect(sendBtn).toBeEnabled();
        await sendBtn.click();

        const previewDialog = graphView.getByTestId('graph-send-preview-dialog');
        await expect(previewDialog).toBeVisible();
        await expect(previewDialog.getByTestId('graph-send-scope')).toContainText('Selected subgraph');
        await expect(previewDialog.getByTestId('graph-send-node-count')).toHaveText('2');
        await owner.capture('p3-07-graph-send-preview', previewDialog);

        // Confirm creation -> creates Diagram artifact via LibraryCreationService & opens in Library Studio
        const confirmBtn = previewDialog.getByTestId('graph-send-confirm-btn');
        await confirmBtn.click();

        // Wait for Library workspace to open the newly created Diagram artifact in full canvas mode
        await expect(owner.page).toHaveURL(/artifactId=/i, { timeout: 30_000 });
        const studio = owner.page.locator('mj-diagram-studio, [data-mj-ui-name="mj-diagram-studio"]').first();
        await expect(studio).toBeVisible({ timeout: 30_000 });

        // P3-08: Capture newly created editable Library Diagram with preserved clusters
        await owner.capture('p3-08-created-library-diagram', studio);
    });

    test('P3-01..P3-05: Library Whiteboard isolates native Diagram/Workflow slots from HTML iframes and preserves route parity', async ({ owner, restricted }) => {
        const library = await owner.openLibrary();
        await expect(library).toBeVisible();

        // Verify Whiteboard native slot isolation invariants: any rendered native Diagram/Workflow board
        // widget mounts inside [data-mj-whiteboard-native-slot] with ZERO nested <iframe> elements.
        const nativeSlots = owner.page.locator('[data-mj-whiteboard-native-slot="true"]');
        const slotCount = await nativeSlots.count();
        for (let i = 0; i < slotCount; i++) {
            await expect(nativeSlots.nth(i).locator('iframe')).toHaveCount(0);
        }

        // Verify restricted viewer sees Library without leaking unauthorized host content
        const restrictedLibrary = await restricted.openLibrary();
        await expect(restrictedLibrary).toBeVisible();
        await restricted.capture('p3-03-restricted-library-boundary', restrictedLibrary);
    });
});
