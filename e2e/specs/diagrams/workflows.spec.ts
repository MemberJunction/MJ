import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixture';

interface ShippedFlowSceneSpec {
    readonly Name: string;
    readonly Slug: string;
    readonly PhaseLabels: readonly string[];
    readonly EdgePills: readonly string[];
    readonly AnnotationSnippet: string;
    readonly MinAnnotations: number;
    readonly CaptureDarkMode?: boolean;
    readonly ExpectedDisconnectedStep?: string;
}

const CATALOG_LOAD_TIMEOUT_MS = 25_000;
const STUDIO_LOAD_TIMEOUT_MS = 25_000;

const SHIPPED_FLOW_SCENES: ReadonlyArray<ShippedFlowSceneSpec> = [
    {
        Name: 'Inbox: Message Triage Workflow',
        Slug: 'p1-13-inbox-triage-workflow',
        PhaseLabels: ['1. Load & Policy Rules', '2. Tiered AI Triage', '3. Persist Outcomes & VIP Escalation'],
        EdgePills: ['High Confidence', 'Escalate to LLM', 'Urgent / VIP'],
        AnnotationSnippet: 'Tier 1: Explicit MJ: Inbox Rules',
        MinAnnotations: 2,
        CaptureDarkMode: true,
    },
    {
        Name: 'Schema Documentation Sweep',
        Slug: 'p1-14-schema-doc-sweep',
        PhaseLabels: ['1. Discover', '2. Propose Descriptions', '3. Human Approval Gate'],
        EdgePills: ['Undocumented Fields', 'Draft Descriptions'],
        AnnotationSnippet: 'ForEach runs a Prompt body',
        MinAnnotations: 2,
    },
    {
        Name: 'Content Pipeline',
        Slug: 'p1-15-content-pipeline',
        PhaseLabels: ['1. Sequential Research', '2. Draft & Brand Loop', '3. Exclusive Closeout'],
        EdgePills: ['Brand Approved', 'Max Retries Hit'],
        AnnotationSnippet: 'Bounded While loop',
        MinAnnotations: 2,
    },
    {
        Name: 'User Onboarding Flow Agent',
        Slug: 'p1-16-user-onboarding-flow',
        PhaseLabels: ['1. Permission Checks', '2. Intake & Validation', '3. Account Provisioning'],
        EdgePills: ['Users Permitted', 'Unique + Employee'],
        AnnotationSnippet: 'Permission Denied - Employees',
        MinAnnotations: 1,
        ExpectedDisconnectedStep: 'Permission Denied - Employees',
    },
];

async function openWorkflowsCatalog(page: Page): Promise<Locator> {
    await page.goto('app/Workflows', { waitUntil: 'domcontentloaded' });
    const catalog = page.locator('mj-workflows-resource').first();
    await expect(catalog).toBeVisible({ timeout: CATALOG_LOAD_TIMEOUT_MS });
    // Wait until WorkflowsDashboardComponent finishes loadData() and clears <mj-loading>.
    await expect(catalog.locator('mj-loading')).toBeHidden({ timeout: CATALOG_LOAD_TIMEOUT_MS });
    return catalog;
}

async function openShippedFlow(page: Page, catalog: Locator, flowName: string): Promise<Locator> {
    const card = catalog.locator('.wf-bp-card, .wf-ops-row').filter({ hasText: flowName }).first();
    await expect(card, `Expected shipped workflow '${flowName}' to be visible in Workflows catalog`).toBeVisible({
        timeout: CATALOG_LOAD_TIMEOUT_MS,
    });
    await card.click();

    const studio = page.locator('mj-workflow-studio').first();
    await expect(studio).toBeVisible({ timeout: STUDIO_LOAD_TIMEOUT_MS });
    await expect(studio.locator('.mj-diagram-node').first()).toBeVisible({ timeout: STUDIO_LOAD_TIMEOUT_MS });
    return studio;
}

/**
 * PR1-S50 Shipped MJ Core Flows & Workflow Studio end-to-end verification (§5.4, §6.9, P1-13 to P1-18).
 *
 * Verifies on a live authenticated MJExplorer + MJAPI host at @2x:
 *  - Shipped C1-C8 Core Workflow (`Inbox: Message Triage Workflow`) and Demo Flow baselines
 *    (`Schema Documentation Sweep`, `Content Pipeline`, `User Onboarding Flow Agent`) load without skipping
 *    and render TB vertical layouts with shaded phase zones, crisp 2-5 word connector pills, and annotations.
 *  - `User Onboarding Flow Agent` preserves its known disconnected "Permission Denied - Employees" step
 *    and surfaces its unreachable warning in Diagnostics.
 *  - TB <-> LR layout direction toggle persists across save and reopen (then restores TB).
 *  - Decorative annotation palette adds and edits a sticky note overlay with zero execution drift.
 *  - Studio -> published `MJ: AI Agents` entity form (`mj-flow-agent-form-section`) -> Studio round-trip.
 */
test.describe('Workflow Studio & Shipped MJ Core Flows (@2x)', () => {
    test('P1-13..P1-18: Workflows app verifies shipped flows, TB/LR persistence, decorative notes, and form return', async ({ owner }) => {
        await owner.openLibrary();

        let catalog = await openWorkflowsCatalog(owner.page);
        await owner.capture('p1-13-workflows-catalog', catalog);

        for (const flow of SHIPPED_FLOW_SCENES) {
            const studio = await openShippedFlow(owner.page, catalog, flow.Name);

            // Assert shaded phase/stage zone labels
            for (const phaseLabel of flow.PhaseLabels) {
                await expect(
                    studio.locator('.mj-diagram-group-title', { hasText: phaseLabel }).first(),
                    `Expected phase zone '${phaseLabel}' on '${flow.Name}'`,
                ).toBeVisible();
            }

            // Assert crisp 2-5 word connector pill labels
            for (const pill of flow.EdgePills) {
                await expect(
                    studio.locator('.mj-diagram-edge-label', { hasText: pill }).first(),
                    `Expected connector pill '${pill}' on '${flow.Name}'`,
                ).toBeVisible();
            }

            // Assert authored callout/sticky annotations
            const annotations = studio.locator('[data-annotation-id]');
            const annotationCount = await annotations.count();
            expect(annotationCount, `Expected >= ${flow.MinAnnotations} annotations on '${flow.Name}'`).toBeGreaterThanOrEqual(
                flow.MinAnnotations,
            );
            await expect(annotations.filter({ hasText: flow.AnnotationSnippet }).first()).toBeVisible();

            await owner.capture(flow.Slug, studio);

            if (flow.CaptureDarkMode) {
                await owner.page.evaluate(() => {
                    document.documentElement.dataset.theme = 'dark';
                });
                await owner.capture(flow.Slug, studio);
                await owner.page.evaluate(() => {
                    document.documentElement.dataset.theme = 'light';
                });
            }

            if (flow.ExpectedDisconnectedStep) {
                await expect(
                    studio.locator('.mj-diagram-node', { hasText: flow.ExpectedDisconnectedStep }).first(),
                ).toBeVisible();
                await studio.getByRole('button', { name: 'Pro Mode' }).click();
                await studio.getByRole('button', { name: 'Diagnostics' }).click();
                await expect(studio.locator('.ws-inspector')).toContainText(flow.ExpectedDisconnectedStep);
            }

            catalog = await openWorkflowsCatalog(owner.page);
        }

        // Reopen Inbox: Message Triage Workflow to verify TB <-> LR persistence, decorative palette, and form return
        const inboxStudio = await openShippedFlow(owner.page, catalog, 'Inbox: Message Triage Workflow');

        // 1. TB -> LR -> Save -> Reopen -> verify LR persisted -> restore TB -> Save
        const dirBtn = inboxStudio.locator('[data-ws-direction]');
        await expect(dirBtn).toContainText('TB');
        await dirBtn.click();
        await expect(dirBtn).toContainText('LR');

        const saveBtn = inboxStudio.getByRole('button', { name: 'Save draft' });
        await expect(saveBtn).toBeEnabled();
        await saveBtn.click();
        await expect(saveBtn).toBeDisabled({ timeout: STUDIO_LOAD_TIMEOUT_MS });

        catalog = await openWorkflowsCatalog(owner.page);
        const reopenedStudio = await openShippedFlow(owner.page, catalog, 'Inbox: Message Triage Workflow');
        const reopenedDirBtn = reopenedStudio.locator('[data-ws-direction]');
        await expect(reopenedDirBtn).toContainText('LR');

        // Restore TB cleanly
        await reopenedDirBtn.click();
        await expect(reopenedDirBtn).toContainText('TB');
        const restoreSaveBtn = reopenedStudio.getByRole('button', { name: 'Save draft' });
        await expect(restoreSaveBtn).toBeEnabled();
        await restoreSaveBtn.click();
        await expect(restoreSaveBtn).toBeDisabled({ timeout: STUDIO_LOAD_TIMEOUT_MS });

        // 2. Decorative palette add + edit + cleanup
        const notesBefore = await reopenedStudio.locator('[data-annotation-id]').count();
        await reopenedStudio.locator('[data-ws-add-note]').click();
        await expect(reopenedStudio.locator('[data-annotation-id]')).toHaveCount(notesBefore + 1);
        const noteTextArea = reopenedStudio.locator('.ws-decor-inspector [aria-label="Annotation text"]');
        await expect(noteTextArea).toBeVisible();
        await noteTextArea.fill('ICF triage reviewer callout');
        await noteTextArea.blur();
        await owner.capture('p1-17-workflow-decorative-note', reopenedStudio);

        await reopenedStudio.getByRole('button', { name: 'Delete note' }).click();
        await expect(reopenedStudio.locator('[data-annotation-id]')).toHaveCount(notesBefore);

        // 3. Studio -> published Flow Agent entity form -> Edit Draft in Workflow Studio return
        await reopenedStudio.getByRole('button', { name: 'Pro Mode' }).click();
        await reopenedStudio.getByRole('button', { name: 'Governance' }).click();
        const openPublishedBtn = reopenedStudio.getByRole('button', { name: 'Open published workflow' });
        await expect(openPublishedBtn).toBeVisible();
        await openPublishedBtn.click();

        const formSection = owner.page.locator('mj-flow-agent-form-section').first();
        await expect(formSection).toBeVisible({ timeout: STUDIO_LOAD_TIMEOUT_MS });
        const editDraftBtn = formSection.getByRole('button', { name: 'Edit Draft in Workflow Studio' });
        await expect(editDraftBtn).toBeVisible();
        await owner.capture('p1-18-flow-agent-form-return', formSection);

        await editDraftBtn.click();
        const returnedStudio = owner.page.locator('mj-workflow-studio').first();
        await expect(returnedStudio).toBeVisible({ timeout: STUDIO_LOAD_TIMEOUT_MS });
        await expect(returnedStudio.locator('.mj-diagram-node').first()).toBeVisible({
            timeout: STUDIO_LOAD_TIMEOUT_MS,
        });
    });
});
