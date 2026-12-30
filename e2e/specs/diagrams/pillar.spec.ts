import type { Locator, Page } from '@playwright/test';
import { expect, test, type DiagramSession } from './fixture';

interface ExplorerLayoutPoint {
    readonly X: number;
    readonly Y: number;
}

interface ExplorerLayoutJobResult {
    readonly Revision: number;
    readonly NodePositions: Record<string, ExplorerLayoutPoint>;
    readonly Metrics: { readonly ExecutionMode: string };
}

interface ExplorerLayoutWorkerClient {
    RunJob(request: unknown): Promise<ExplorerLayoutJobResult>;
    Dispose(): void;
}

interface ExplorerSceneNode {
    readonly Bounds: { readonly X: number; readonly Y: number; readonly Width: number; readonly Height: number };
}

interface ExplorerDiagramScene {
    readonly ViewBox: { readonly X: number; readonly Y: number; readonly Width: number; readonly Height: number };
    readonly Nodes: readonly ExplorerSceneNode[];
}

interface ExplorerDiagramHostRuntimeBridge {
    readonly SchemaVersion: number;
    GetRegisteredWorkerFactory(): (() => Worker) | null;
    CreateWorkerClient(options?: {
        WorkerFactory?: (() => Worker) | null;
        IdleTerminateMs?: number;
        MaxSyncFallbackNodes?: number;
    }): ExplorerLayoutWorkerClient;
    BuildLayoutJobRequest(
        document: unknown,
        options: {
            JobID: string;
            Revision: number;
            Kind: 'layout' | 'route' | 'layout-and-route';
            PageID: string;
            Direction: 'vertical' | 'horizontal';
        },
    ): unknown;
    BuildScene(document: unknown, pageId: string, theme: unknown): ExplorerDiagramScene;
    ResolveExportTheme(options?: { Appearance?: 'light' | 'dark' | 'system'; EnforceContrast?: boolean }): unknown;
    ExportPng(
        scene: ExplorerDiagramScene,
        options?: { Scale?: number },
    ): Promise<{ readonly Bytes: Uint8Array; readonly Width: number; readonly Height: number }>;
}

const STUDIO_TIMEOUT_MS = 25_000;
const SYNC_TIMEOUT_MS = 20_000;

/**
 * SVG fixture with two ICF shapes plus an unattached connector path so `ImportDiagram` produces
 * a valid diagram AND a deterministic `SVG_UNATTACHED_CONNECTOR` fidelity loss that must be
 * explicitly acknowledged before applying.
 */
const ICF_LOSSY_SVG_FIXTURE = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320">',
    '  <g id="node-intake"><rect x="40" y="40" width="180" height="72" rx="8"/><text x="130" y="82">ICF Entry Intake</text></g>',
    '  <g id="node-award"><rect x="340" y="40" width="180" height="72" rx="8"/><text x="430" y="82">ICF Judging Award</text></g>',
    '  <path id="dangling-edge" d="M 10 240 L 140 290" fill="none" stroke="currentColor"/>',
    '</svg>',
].join('\n');

async function createBlankDiagramFromLibrary(
    owner: DiagramSession,
    title: string,
    captureFourPillarsSlug?: string,
): Promise<{ studio: Locator; diagramUrl: string }> {
    const library = await owner.openLibrary();
    const createBtn = library.getByTestId('library-create-btn');
    await expect(createBtn).toBeVisible({ timeout: STUDIO_TIMEOUT_MS });
    await createBtn.click();

    const dialog = owner.page.getByTestId('library-create-dialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });

    // P1-01: Assert all four content pillars are present together in Library Create
    await expect(dialog.getByTestId('dialog-starter-document')).toBeVisible();
    await expect(dialog.getByTestId('dialog-starter-spreadsheet')).toBeVisible();
    await expect(dialog.getByTestId('dialog-starter-presentation')).toBeVisible();
    await expect(dialog.getByTestId('dialog-starter-diagram')).toBeVisible();

    if (captureFourPillarsSlug) {
        await owner.capture(captureFourPillarsSlug, dialog);
    }

    await dialog.getByTestId('dialog-starter-diagram').click();
    await dialog.getByTestId('library-create-title-input').fill(title);
    await dialog.getByTestId('library-create-submit-btn').click();

    const studio = owner.page.getByTestId('diagram-studio-root');
    await expect(studio).toBeVisible({ timeout: STUDIO_TIMEOUT_MS });
    await expect(owner.page).toHaveURL(/artifactId=/, { timeout: 15_000 });
    return { studio, diagramUrl: owner.page.url() };
}

/**
 * Discovers the authenticated user's email for `session` from an explicit env var when configured,
 * or from the live `CurrentUser` GraphQL response emitted during `session.openLibrary()`.
 */
async function openLibraryAndResolveEmail(session: DiagramSession, envKey: string): Promise<string> {
    const configured = process.env[envKey]?.trim();
    let discoveredEmail = configured ?? '';
    const api = new URL(process.env['PW_API_URL'] ?? 'http://localhost:4000/graphql');

    const listener = async (response: {
        url(): string;
        ok(): boolean;
        headers(): Record<string, string>;
        json(): Promise<unknown>;
    }) => {
        if (discoveredEmail) return;
        try {
            const url = new URL(response.url());
            if (url.origin !== api.origin || !response.ok() || !response.headers()['content-type']?.includes('json')) {
                return;
            }
            const body = (await response.json()) as {
                data?: { CurrentUser?: { Email?: string | null } | null };
            };
            const email = body?.data?.CurrentUser?.Email?.trim();
            if (email) {
                discoveredEmail = email;
            }
        } catch {
            // Ignore non-JSON or unrelated responses
        }
    };

    session.page.on('response', listener);
    try {
        await session.openLibrary();
    } finally {
        session.page.off('response', listener);
    }

    expect(
        discoveredEmail,
        `Could not determine authenticated email for ${envKey}; set ${envKey} or ensure CurrentUser returns Email`,
    ).toBeTruthy();
    return discoveredEmail;
}

async function shareDiagramWithUser(ownerPage: Page, recipientEmail: string, canEdit: boolean): Promise<void> {
    const studioShareBtn = ownerPage.getByTestId('studio-share-btn');
    if (await studioShareBtn.isVisible().catch(() => false)) {
        await studioShareBtn.click();
    } else {
        await ownerPage.getByTestId('panel-more-actions-btn').click();
        await ownerPage.locator('.share-btn').first().click();
    }

    const addSection = ownerPage.getByTestId('artifact-share-add-section');
    await expect(addSection).toBeVisible({ timeout: 15_000 });

    const searchInput = addSection.locator('mj-user-picker .user-search-input');
    await searchInput.fill(recipientEmail);
    await searchInput.press('Enter');

    const resultItem = addSection.locator('.user-search-item', { hasText: recipientEmail }).first();
    await expect(resultItem).toBeVisible({ timeout: 15_000 });
    await resultItem.click();

    const editLabel = addSection.locator('label.permission-checkbox', { hasText: 'Edit' });
    if (await editLabel.isVisible().catch(() => false)) {
        const editCheckbox = editLabel.locator('input[type="checkbox"]');
        if (canEdit) {
            await editCheckbox.check();
        } else {
            await editCheckbox.uncheck();
        }
    }

    await addSection.getByRole('button', { name: /Add User/i }).click();
    await expect(ownerPage.locator('mj-artifact-share-modal').getByText(recipientEmail).first()).toBeVisible({
        timeout: 15_000,
    });
    await ownerPage.locator('mj-artifact-share-modal').getByRole('button', { name: /^Close$/i }).click();
    await expect(addSection).toBeHidden({ timeout: 10_000 });
}

async function verifyIntegratedStudioWorkerRuntime(page: Page): Promise<void> {
    const probe = await page.evaluate(async () => {
        const runtime = (globalThis as typeof globalThis & { __mjDiagramHostRuntime?: ExplorerDiagramHostRuntimeBridge })
            .__mjDiagramHostRuntime;
        if (!runtime) {
            throw new Error('Explorer Studio host did not expose __mjDiagramHostRuntime.');
        }
        const factory = runtime.GetRegisteredWorkerFactory();
        if (!factory) {
            throw new Error('Explorer Studio host did not register a bundled diagram layout Worker factory.');
        }

        const makeDoc = (count: number) => ({
            SchemaVersion: runtime.SchemaVersion,
            ID: `icf-studio-worker-${count}`,
            Title: 'ICF Standards Review',
            Direction: 'vertical' as const,
            DefaultRouting: 'orthogonal' as const,
            Pages: [{ ID: 'page-1', Name: 'Review', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: count }, (_, idx) => ({
                ID: `n-${idx + 1}`,
                Kind: (idx === 0 ? 'start-end' : 'process') as 'start-end' | 'process',
                Label: idx === 0 ? 'ICF Intake' : `Committee Step ${idx + 1}`,
                Position: { X: 0, Y: 0 },
                Size: { Width: 200, Height: 72 },
                Ports: [
                    { ID: `in-${idx + 1}`, Direction: 'input' as const, Side: 'top' as const },
                    { ID: `out-${idx + 1}`, Direction: 'output' as const, Side: 'bottom' as const },
                ],
                PageID: 'page-1',
                LayerID: 'layer-1',
            })),
            Edges: Array.from({ length: Math.max(0, count - 1) }, (_, idx) => ({
                ID: `e-${idx + 1}`,
                SourceNodeID: `n-${idx + 1}`,
                SourcePortID: `out-${idx + 1}`,
                TargetNodeID: `n-${idx + 2}`,
                TargetPortID: `in-${idx + 2}`,
                Label: `Stage ${idx + 1}`,
                PageID: 'page-1',
                LayerID: 'layer-1',
            })),
        });

        const doc = makeDoc(3);
        const workerClient = runtime.CreateWorkerClient({ WorkerFactory: factory, IdleTerminateMs: 0 });
        const workerRes = await workerClient.RunJob(
            runtime.BuildLayoutJobRequest(doc, {
                JobID: 'studio-w-1',
                Revision: 1,
                Kind: 'layout-and-route',
                PageID: 'page-1',
                Direction: 'vertical',
            }),
        );

        const supersededPromise = workerClient
            .RunJob(
                runtime.BuildLayoutJobRequest(doc, {
                    JobID: 'studio-sup-old',
                    Revision: 2,
                    Kind: 'layout-and-route',
                    PageID: 'page-1',
                    Direction: 'vertical',
                }),
            )
            .then(
                () => ({ cancelled: false, code: '' }),
                (err: { Code?: string }) => ({ cancelled: true, code: err?.Code ?? 'ERR' }),
            );
        const freshPromise = workerClient.RunJob(
            runtime.BuildLayoutJobRequest(doc, {
                JobID: 'studio-sup-new',
                Revision: 3,
                Kind: 'layout-and-route',
                PageID: 'page-1',
                Direction: 'horizontal',
            }),
        );
        const [superseded, fresh] = await Promise.all([supersededPromise, freshPromise]);
        workerClient.Dispose();

        const fallbackClient = runtime.CreateWorkerClient({ WorkerFactory: null, MaxSyncFallbackNodes: 4 });
        const fbRes = await fallbackClient.RunJob(
            runtime.BuildLayoutJobRequest(doc, {
                JobID: 'studio-fb-small',
                Revision: 1,
                Kind: 'layout-and-route',
                PageID: 'page-1',
                Direction: 'vertical',
            }),
        );
        const largeGuardCode = await fallbackClient
            .RunJob(
                runtime.BuildLayoutJobRequest(makeDoc(6), {
                    JobID: 'studio-fb-large',
                    Revision: 2,
                    Kind: 'layout',
                    PageID: 'page-1',
                    Direction: 'vertical',
                }),
            )
            .then(
                () => '',
                (err: { Code?: string }) => err?.Code ?? 'ERR',
            );
        fallbackClient.Dispose();

        const positioned = {
            ...doc,
            Nodes: doc.Nodes.map((n) => ({ ...n, Position: workerRes.NodePositions[n.ID] ?? n.Position })),
        };
        const theme = runtime.ResolveExportTheme({ Appearance: 'light', EnforceContrast: true });
        const scene = runtime.BuildScene(positioned, 'page-1', theme);
        const png = await runtime.ExportPng(scene, { Scale: 2 });
        const view = new DataView(png.Bytes.buffer, png.Bytes.byteOffset, png.Bytes.byteLength);
        const hasPngSig = png.Bytes.length > 24 && view.getUint32(0, false) === 0x89504e47;

        const bitmap = await createImageBitmap(new Blob([png.Bytes.slice()], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const firstNode = scene.Nodes[0]!;
        const sx = Math.max(0, Math.floor((firstNode.Bounds.X - scene.ViewBox.X) * 2));
        const sy = Math.max(0, Math.floor((firstNode.Bounds.Y - scene.ViewBox.Y) * 2));
        const sw = Math.min(canvas.width - sx, Math.max(4, Math.floor(firstNode.Bounds.Width * 2)));
        const sh = Math.min(canvas.height - sy, Math.max(4, Math.floor(firstNode.Bounds.Height * 2)));
        const pixels = ctx.getImageData(sx, sy, sw, sh).data;
        const distinctRgb = new Set<number>();
        for (let i = 0; i < pixels.length; i += 4) {
            distinctRgb.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
        }

        return {
            dpr: window.devicePixelRatio,
            workerMode: workerRes.Metrics.ExecutionMode,
            supersededCancelled: superseded.cancelled,
            supersededCode: superseded.code,
            freshMode: fresh.Metrics.ExecutionMode,
            fallbackMode: fbRes.Metrics.ExecutionMode,
            fallbackMatchesWorker: JSON.stringify(fbRes.NodePositions) === JSON.stringify(workerRes.NodePositions),
            largeGuardCode,
            hasPngSig,
            distinctRgbCount: distinctRgb.size,
        };
    });

    expect(probe.dpr).toBe(2);
    expect(probe.workerMode).toBe('worker');
    expect(probe.supersededCancelled).toBe(true);
    expect(probe.supersededCode).toBe('CANCELLED');
    expect(probe.freshMode).toBe('worker');
    expect(probe.fallbackMode).toBe('sync-fallback');
    expect(probe.fallbackMatchesWorker).toBe(true);
    expect(probe.largeGuardCode).toBe('LARGE_SYNC_FALLBACK_REQUIRED');
    expect(probe.hasPngSig).toBe(true);
    expect(probe.distinctRgbCount).toBeGreaterThan(2);
}

/**
 * PR1-S50 MJ Diagrams Pillar end-to-end verification (§5.2, §6.9).
 *
 * Covers on a live authenticated MJExplorer + MJAPI host at @2x:
 *  - P1-01: Four-pillar Library Create dialog (MJ Document, MJ Spreadsheet, MJ Presentation, MJ Diagram)
 *  - P1-02 + §5.2 integrated-Studio worker check: Full Diagram Studio canvas (stencils, Auto-Layout,
 *    inspector, page tabs, keyboard controls, and bundled layout Web Worker + supersession + fallback + @2x PNG)
 *  - P1-03: 680px slideover drawer collapse + 480px/900px responsive thresholds
 *  - P1-04: Dark-mode semantic token fidelity
 *  - P1-05: Real-time two-peer collaboration (`owner` + `peer` fixtures with Edit permission, presence & convergence)
 *  - P1-06: Suggesting mode, anchored comment thread posting in Review rail, and Clean Preview toggle
 *  - P1-07: Import fidelity summary & explicit loss acknowledgment + Export control
 *  - P1-10..P1-11: Restricted viewer (`restricted` fixture) denied edits & disabled/absent mutation controls
 *  - P1-12: Version comparison UI (`mj-artifact-version-compare` / `mj-diagram-diff`)
 *
 * Explicit `test.fixme` scenes (not claimed above):
 *  - P1-08: Brand Kit selector control on the standalone Studio toolbar (covered by unit/integration checks)
 *  - P1-09: Cross-app Docs/Sheets/Slides embed insertion flow (covered by `diagram-embed-hosts.dom.test.ts` & IT170/IT171)
 */
test.describe('MJ Diagrams Pillar & Four-Pillar Library (@2x)', () => {
    test('P1-01..P1-04: Library Create exposes all four pillars, mounts Diagram Studio + bundled worker, responsive 680px drawer, and dark mode', async ({
        owner,
    }) => {
        const title = `ICF Artisan Cup Flow ${Date.now()}`;
        const { studio } = await createBlankDiagramFromLibrary(owner, title, 'p1-01-library-four-pillars');

        // P1-02: Verify Studio panels, add stencils, run Auto-Layout, and verify §5.2 integrated worker runtime
        await expect(studio.getByTestId('diagram-stencil-palette')).toBeVisible();
        await expect(studio.getByTestId('diagram-studio-rail')).toBeVisible();
        await expect(studio.getByTestId('diagram-page-strip')).toBeVisible();

        const palette = studio.getByTestId('diagram-stencil-palette');
        await palette.locator('button[data-stencil-kind="start-end"]').first().click();
        await palette.locator('button[data-stencil-kind="process"]').first().click();
        await palette.locator('button[data-stencil-kind="decision"]').first().click();

        const nodes = studio.locator('.mj-diagram-node');
        await expect(nodes).toHaveCount(3, { timeout: 15_000 });

        const autoLayoutBtn = studio.getByTestId('studio-auto-layout-btn');
        await autoLayoutBtn.click();
        await expect(autoLayoutBtn).toContainText('Auto-Layout', { timeout: 15_000 });
        await expect(studio.getByTestId('studio-layout-error')).toBeHidden();

        // §5.2 integrated-Studio bundled layout worker + supersession + fallback + @2x PNG check
        await verifyIntegratedStudioWorkerRuntime(owner.page);

        // Keyboard fit & escape inside Studio
        await studio.getByTestId('diagram-canvas-host').click({ position: { x: 12, y: 12 } });
        await owner.page.keyboard.press('0');
        await owner.page.keyboard.press('Escape');
        await owner.capture('p1-02-diagram-studio-desktop', studio);

        // P1-03: 680px drawer collapse keeps Shapes drawer, Undo, Zoom, Export, and Overflow reachable
        await owner.page.setViewportSize({ width: 680, height: 900 });
        await expect(studio.getByTestId('studio-palette-toggle')).toBeVisible();
        await expect(studio.getByTestId('studio-overflow-toggle')).toBeVisible();
        await expect(studio.getByTestId('studio-undo-btn')).toBeVisible();
        await expect(studio.getByTestId('studio-zoom-fit')).toBeVisible();
        await expect(studio.getByTestId('studio-export-btn')).toBeVisible();

        await studio.getByTestId('studio-palette-toggle').click();
        await expect(studio.getByTestId('diagram-stencil-palette')).toBeVisible();
        await studio.getByRole('button', { name: 'Close stencils' }).click();
        await owner.capture('p1-03-diagram-studio-680-drawer', studio);

        // Also confirm 480px and 900px responsive bounds mount cleanly
        await owner.page.setViewportSize({ width: 480, height: 900 });
        await expect(studio).toBeVisible();
        await owner.page.setViewportSize({ width: 900, height: 900 });
        await expect(studio).toBeVisible();

        // P1-04: Dark-mode semantic token fidelity at 1440x900
        await owner.page.setViewportSize({ width: 1440, height: 900 });
        await owner.page.evaluate(() => {
            document.documentElement.dataset.theme = 'dark';
        });
        await expect(studio).toBeVisible();
        await owner.capture('p1-04-diagram-studio-dark', studio);

        await owner.page.evaluate(() => {
            document.documentElement.dataset.theme = 'light';
        });
    });

    test('P1-05..P1-07, P1-10..P1-12: Multi-peer collaboration, review threads, lossy import, restricted denied edits, and version compare', async ({
        owner,
        peer,
        restricted,
    }) => {
        const peerEmail = await openLibraryAndResolveEmail(peer, 'PW_PEER_EMAIL');
        const restrictedEmail = await openLibraryAndResolveEmail(restricted, 'PW_RESTRICTED_EMAIL');

        const title = `ICF Collab Standards Map ${Date.now()}`;
        const { studio: ownerStudio, diagramUrl } = await createBlankDiagramFromLibrary(owner, title);

        // Add an initial shape so the Diagram has concrete content before sharing
        await ownerStudio.getByTestId('diagram-stencil-palette').locator('button[data-stencil-kind="process"]').first().click();
        await expect(ownerStudio.locator('.mj-diagram-node')).toHaveCount(1, { timeout: 15_000 });

        // Grant Edit permission to peer and Read-only permission to restricted viewer
        await shareDiagramWithUser(owner.page, peerEmail, true);
        await shareDiagramWithUser(owner.page, restrictedEmail, false);

        // P1-05: Peer opens the same Diagram and both sessions converge live edits + collaborator presence
        await peer.page.goto(diagramUrl, { waitUntil: 'domcontentloaded' });
        const peerStudio = peer.page.getByTestId('diagram-studio-root');
        await expect(peerStudio).toBeVisible({ timeout: STUDIO_TIMEOUT_MS });
        await expect(peerStudio.locator('.mj-diagram-node')).toHaveCount(1, { timeout: SYNC_TIMEOUT_MS });

        // Owner adds a second stencil and renames it via Inspector -> peer receives live update & presence
        await ownerStudio.getByTestId('diagram-stencil-palette').locator('button[data-stencil-kind="decision"]').first().click();
        await expect(ownerStudio.locator('.mj-diagram-node')).toHaveCount(2, { timeout: 15_000 });
        await ownerStudio.locator('.mj-diagram-node').nth(1).click();
        const ownerNodeLabel = ownerStudio.getByTestId('inspector-node-label');
        await expect(ownerNodeLabel).toBeVisible();
        await ownerNodeLabel.fill('Claire Board Gate');
        await ownerNodeLabel.press('Enter');

        await expect(peerStudio.locator('.mj-diagram-node')).toHaveCount(2, { timeout: SYNC_TIMEOUT_MS });
        await expect(peerStudio.locator('.mj-diagram-node', { hasText: 'Claire Board Gate' }).first()).toBeVisible({
            timeout: SYNC_TIMEOUT_MS,
        });
        await expect(ownerStudio.getByTestId('studio-presence-bar').or(peerStudio.getByTestId('studio-presence-bar')).first()).toBeVisible({
            timeout: SYNC_TIMEOUT_MS,
        });

        // Peer adds a Sticky Note annotation -> owner observes convergence
        await peerStudio.getByTestId('diagram-stencil-palette').getByRole('button', { name: 'Sticky Note' }).click();
        await expect(ownerStudio.locator('[data-annotation-id]')).toHaveCount(1, { timeout: SYNC_TIMEOUT_MS });
        await owner.capture('p1-05-collab-owner', ownerStudio);
        await peer.capture('p1-05-collab-peer', peerStudio);

        // P1-06: Suggesting mode, anchored comment thread in Review rail, and Clean Preview toggle
        await ownerStudio.getByTestId('studio-mode-suggest').click();
        await ownerStudio.getByTestId('rail-tab-review').click();
        await expect(ownerStudio.getByTestId('diagram-review-rail')).toBeVisible();

        await ownerStudio.getByTestId('review-tab-threads').click();
        const commentBody = `Confirm blind judging quorum ${Date.now()}`;
        await ownerStudio.getByTestId('thread-composer-input').fill(commentBody);
        await ownerStudio.getByTestId('thread-submit-btn').click();
        await expect(ownerStudio.getByTestId('diagram-threads-panel')).toContainText(commentBody, {
            timeout: 15_000,
        });

        await ownerStudio.getByTestId('review-tab-suggestions').click();
        await expect(ownerStudio.getByTestId('diagram-suggestions-list')).toBeVisible();
        await owner.capture('p1-06-review-and-threads', ownerStudio);

        await ownerStudio.getByTestId('studio-mode-clean').click();
        await expect(ownerStudio.getByTestId('diagram-suggestion-overlays')).toBeHidden();
        await ownerStudio.getByTestId('studio-mode-edit').click();

        // P1-07: Import fidelity preview with explicit loss acknowledgment + Export control
        await ownerStudio.getByTestId('studio-import-btn').click();
        const importModal = owner.page.getByTestId('diagram-import-modal');
        await expect(importModal).toBeVisible({ timeout: 10_000 });
        await importModal.getByTestId('import-text-input').fill(ICF_LOSSY_SVG_FIXTURE);
        await importModal.getByTestId('import-preview-btn').click();

        await expect(importModal.getByTestId('import-fidelity-summary')).toBeVisible({ timeout: 10_000 });
        await expect(importModal.getByTestId('import-losses-list')).toBeVisible();
        const applyImportBtn = importModal.getByTestId('import-apply-btn');
        await expect(applyImportBtn).toBeDisabled();
        await owner.capture('p1-07-import-fidelity-summary', importModal);

        await importModal.getByTestId('import-accept-losses-checkbox').check();
        await expect(applyImportBtn).toBeEnabled();
        await applyImportBtn.click();
        await expect(importModal).toBeHidden({ timeout: 15_000 });
        await expect(ownerStudio.locator('.mj-diagram-node', { hasText: 'ICF Entry Intake' }).first()).toBeVisible({
            timeout: 15_000,
        });
        await expect(ownerStudio.getByTestId('studio-export-btn')).toBeEnabled();

        // P1-10..P1-11: Restricted read-only viewer opens shared Diagram and all mutation controls are denied
        await restricted.page.goto(diagramUrl, { waitUntil: 'domcontentloaded' });
        const restrictedStudio = restricted.page.getByTestId('diagram-studio-root');
        await expect(restrictedStudio).toBeVisible({ timeout: STUDIO_TIMEOUT_MS });
        await expect(restrictedStudio.locator('.mj-diagram-node').first()).toBeVisible({ timeout: SYNC_TIMEOUT_MS });

        await expect(restrictedStudio.getByTestId('studio-undo-btn')).toBeDisabled();
        await expect(restrictedStudio.getByTestId('studio-import-btn')).toBeDisabled();
        await expect(restrictedStudio.getByTestId('studio-auto-layout-btn')).toBeDisabled();
        await expect(restrictedStudio.getByTestId('studio-add-live-data-btn')).toHaveCount(0);
        await expect(restrictedStudio.getByTestId('studio-add-page-btn')).toHaveCount(0);
        await expect(restrictedStudio.getByTestId('diagram-stencil-palette').locator('button[data-stencil-kind]').first()).toBeDisabled();

        // Inspector document title input is read-only/disabled for restricted viewer
        await restrictedStudio.getByTestId('rail-tab-inspector').click();
        const restrictedTitleInput = restrictedStudio.getByTestId('inspector-doc-title');
        if (await restrictedTitleInput.isVisible().catch(() => false)) {
            await expect(restrictedTitleInput).toBeDisabled();
        }
        await restricted.capture('p1-10-restricted-denied-edits', restrictedStudio);

        // P1-12: Version comparison after multi-version edits (create + import created v1 and v2+)
        const versionSelector = owner.page.locator('.version-selector').first();
        await expect(versionSelector).toBeEnabled({ timeout: SYNC_TIMEOUT_MS });
        await versionSelector.click();
        const compareOption = owner.page.getByTestId('open-version-compare-option');
        await expect(compareOption).toBeVisible({ timeout: 10_000 });
        await compareOption.click();

        const versionCompare = owner.page.locator('mj-artifact-version-compare, mj-diagram-diff').first();
        await expect(versionCompare).toBeVisible({ timeout: 15_000 });
        await owner.capture('p1-12-version-compare', versionCompare);

        await versionSelector.click();
        await owner.page.getByTestId('exit-version-compare-option').click();
        await expect(ownerStudio).toBeVisible();
    });

    test.fixme(
        'P1-08: Brand Kit selector control on standalone Diagram Studio toolbar (not yet exposed in diagram-inspector; Brand Kit theming is verified by unit and integration checks)',
        async () => {
            // Tracked follow-up: wire Brand Kit picker into DiagramInspectorComponent so live E2E can switch kits interactively.
        },
    );

    test.fixme(
        'P1-09: Cross-app Docs/Sheets/Slides embed insertion flow (host embed rendering, refresh, and frozen-snapshot masking are verified by diagram-embed-hosts.dom.test.ts and IT170/IT171)',
        async () => {
            // Tracked follow-up: add end-to-end Docs/Sheets/Slides diagram-embed insertion flow once host picker action ships.
        },
    );
});
