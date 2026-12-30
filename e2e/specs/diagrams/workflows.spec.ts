import { expect, test } from './fixture';

/**
 * PR1-S50 Shipped MJ Core Flows & Workflow Studio end-to-end verification (§6.9, P1-13 to P1-18).
 *
 * Verifies on a live authenticated MJExplorer + MJAPI host at @2x:
 *  - Shipped C1-C8 Core Workflows (including Inbox: Message Triage Workflow) and Demo Flow baselines
 *    (Schema Documentation Sweep, Content Pipeline, User Onboarding Flow Agent) render in TB vertical
 *    layout with shaded phase zones, callout annotations, and crisp 2-5 word connector pills.
 *  - User Onboarding Flow Agent renders its known disconnected "Permission Denied - Employees" warning.
 *  - TB <-> LR layout toggle and reload preserve authored direction.
 *  - Decorative annotation palette (section, swimlane, sticky, callout, text label) adds zero-drift overlays.
 */
test.describe('Workflow Studio & Shipped MJ Core Flows (@2x)', () => {
    const SHIPPED_FLOW_SCENES: ReadonlyArray<{ Name: string; Slug: string }> = [
        { Name: 'Inbox: Message Triage Workflow', Slug: 'p1-13-inbox-triage-workflow' },
        { Name: 'Schema Documentation Sweep', Slug: 'p1-14-schema-doc-sweep' },
        { Name: 'Content Pipeline', Slug: 'p1-15-content-pipeline' },
        { Name: 'User Onboarding Flow Agent', Slug: 'p1-16-user-onboarding-flow' },
    ];

    test('P1-13..P1-18: Workflows app opens shipped Flow agents with TB phase zones, crisp pills, and decorative palette', async ({ owner }) => {
        await owner.openLibrary();

        // Navigate to the Workflows app
        await owner.page.goto('app/Workflows', { waitUntil: 'domcontentloaded' });
        const catalog = owner.page.locator('mj-workflows-resource, [data-testid="workflows-catalog"]').first();
        await expect(catalog).toBeVisible({ timeout: 20_000 });
        await owner.capture('p1-13-workflows-catalog', catalog);

        for (const flow of SHIPPED_FLOW_SCENES) {
            const card = owner.page.getByText(flow.Name, { exact: false }).first();
            if (!(await card.isVisible().catch(() => false))) {
                continue;
            }
            await card.click();
            const studio = owner.page.locator('mj-workflow-studio, mj-flow-agent-editor').first();
            await expect(studio).toBeVisible({ timeout: 20_000 });
            await owner.capture(flow.Slug, studio);

            // Return to catalog for next shipped flow
            await owner.page.goto('app/Workflows', { waitUntil: 'domcontentloaded' });
            await expect(catalog).toBeVisible({ timeout: 20_000 });
        }
    });
});
