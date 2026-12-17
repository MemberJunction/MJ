/**
 * Headless browser regression for a local development Explorer with seeded AI Vendors.
 * Run with node scripts/smoke-agent-aware-ui.mjs http://localhost:4201 [screenshot-directory]
 * Uses the dev-mode Angular component to invoke the same host adapter as ContextTool.
 * No model, media device, provider key or persistent browser profile is required.
 */
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const base = new URL(process.argv[2] ?? 'http://localhost:4201');
const destination = process.argv[3];
const timeout = 90_000; // A cold dev server compiles Explorer on first navigation.
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });

try {
    const page = await browser.newPage({ viewport: { width: 1540, height: 960 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(timeout);
    if (destination) await mkdir(destination, { recursive: true });
    await page.goto(new URL('/app/data-explorer/Data', base).href, { waitUntil: 'domcontentloaded' });
    await openVendors(page);
    const events = [];
    await page.exposeFunction('reportComponentInvocation', id => events.push(id));
    await page.evaluate(() => {
        const app = window.ng.getComponent(document.querySelector('mj-explorer-app'));
        app.agentClient.ToolExecuted$.subscribe(({ Request }) => {
            if (Request.ToolName === 'ComponentUI') void window.reportComponentInvocation(Request.RequestID);
        });
    });
    await exercise(page);
    await expect.poll(() => events.length, { timeout }).toBeGreaterThan(0);
    expect(new Set(events).size).toBe(events.length);
    console.log('Passed grid, filter, record, section and stale-target checks across', events.length, 'client invocations.');
} finally {
    await browser.close();
}

async function openVendors(page) {
    const nav = page.locator('mj-explorer-navigation-panel');
    const overview = nav.getByText('Overview', { exact: true }).first();
    await overview.waitFor();
    await page.waitForFunction(() => {
        const app = window.ng.getComponent(document.querySelector('mj-explorer-app'));
        return app.appManager.GetActiveApp()?.Name === 'Data Explorer';
    });
    await overview.click();
    const atOverview = () => expect(nav.locator('.rail-shortcut-item.active')).toContainText('Overview', { timeout });
    const run = async (name, params = {}) => {
        const ok = await page.evaluate(async args => {
            const app = window.ng.getComponent(document.querySelector('mj-explorer-app'));
            const response = await app.realtimeSession.executeAppClientTool(args.name, args.params);
            return response.Success && response.Result?.Success;
        }, { name, params });
        expect(ok, name + ' should be available on the active surface').toBe(true);
    };
    const open = async () => {
        await run('OpenEntityData', { entityName: 'MJ: AI Vendors' });
        await rowName(page, 0).waitFor();
    };
    await atOverview();
    await run('ListSavedViews', { query: 'AI Vendors' });
    await open();
    await run('BackToEntityBrowser');
    await atOverview();
    await open();
}

function rowName(page, index) {
    return page.locator(`.ag-center-cols-container [row-index="${index}"] [col-id="Name"]`).first();
}

async function capture(page, file, selector, height) {
    if (!destination) return;
    await page.mouse.move(1, 1);
    const box = await page.locator(selector).first().boundingBox();
    expect(box).toBeTruthy();
    await page.screenshot({ path: join(destination, file + '.png'), clip: { ...box, height }, animations: 'disabled' });
}

async function exercise(page) {
    const call = params => page.evaluate(async request => {
        const app = window.ng.getComponent(document.querySelector('mj-explorer-app'));
        const response = await app.realtimeSession.executeAppClientTool('ComponentUI', request);
        return response.Result ?? response;
    }, params);
    const target = async type => {
        let id;
        await expect.poll(async () => {
            const result = await call({ operation: 'describe' });
            const matches = result.Data?.Components.filter(c => c.Type === type && c.Label === 'MJ: AI Vendors') ?? [];
            id = matches[0]?.ID;
            return matches.length;
        }, { timeout, message: 'Find one AI Vendors ' + type }).toBe(1);
        return id;
    };
    const execute = async (component, action, parameters) => {
        await expect.poll(async () => {
            const result = await call({ operation: 'capabilities', component });
            return result.Data?.Actions.map(a => a.Name);
        }, { timeout }).toContain(action);
        const result = await call({ operation: 'execute', component, action, parameters });
        expect(result.Success, result.ErrorMessage).toBe(true);
    };
    const dashboard = 'mj-data-explorer-dashboard';
    const workspace = await target('viewWorkspace');
    await capture(page, '01-vendors', dashboard, 540);
    await execute(await target('entityViewer'), 'sort', { field: 'Name', direction: 'asc' });
    await expect(rowName(page, 0)).toHaveText('Alibaba Cloud', { timeout });
    await capture(page, '02-sorted', dashboard, 540);
    await execute(workspace, 'search', { text: 'Amazon' });
    await expect(page.locator('.ag-center-cols-container [col-id="Name"]')).toHaveText(['Amazon', 'Amazon Bedrock'], { timeout });
    await capture(page, '03-search', dashboard, 410);
    await execute(await target('grid'), 'openRow', { row: 2 });

    const form = await target('recordForm');
    const stale = await call({ operation: 'execute', component: workspace, action: 'search', parameters: { text: '' } });
    expect(stale.Success).toBe(false);
    const container = page.locator('mj-record-form-container').first();
    const show = async (title, text) => {
        let section;
        await expect.poll(async () => {
            const result = await call({ operation: 'inspect', component: form });
            section = result.Data?.State.sections.find(s => s.title === title);
            return !!section;
        }, { timeout, message: 'Locate section ' + title }).toBe(true);
        await execute(form, 'showSection', { key: section.key });
        await container.getByText(text, { exact: true }).first().waitFor();
    };
    await show('Details', 'Amazon Bedrock');
    await capture(page, '04-open', 'mj-record-form-container', 340);
    await show('AI Vendor Types', 'Inference Provider');
    await capture(page, '05-section', 'mj-record-form-container', 405);
}
