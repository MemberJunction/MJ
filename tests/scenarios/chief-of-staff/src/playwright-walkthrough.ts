import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { chromium, type Page } from '@playwright/test';
import { CEO_PERSONAL_COS_INSTANCE } from '../fixtures/world-model';

interface WalkthroughCliOptions {
    baseUrl: string;
    outputDir: string;
    envPath: string | null;
    summaryJsonPath: string | null;
}

function parseWalkthroughArgs(argv: readonly string[]): WalkthroughCliOptions {
    const rootDir = process.cwd();
    const opts: WalkthroughCliOptions = {
        baseUrl: process.env['MJ_EXPLORER_URL'] ?? 'http://localhost:4201',
        outputDir:
            process.env['COS_SCENARIO_SCREENSHOT_DIR'] ??
            path.join(rootDir, '.playwright-cli', 'cos-ceo-scenario'),
        envPath: null,
        summaryJsonPath: process.env['COS_SCENARIO_REPORT_JSON'] ?? null,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--base-url' && next) {
            opts.baseUrl = next;
            i++;
        } else if (arg === '--out-dir' && next) {
            opts.outputDir = next;
            i++;
        } else if (arg === '--env' && next) {
            opts.envPath = next;
            i++;
        } else if (arg === '--summary-json' && next) {
            opts.summaryJsonPath = next;
            i++;
        }
    }
    return opts;
}

async function waitForAppSettle(page: Page, extraMs = 2500): Promise<void> {
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(
        () => {
            const spinners = document.querySelectorAll(
                '.k-i-loading, .mj-loading-spinner, [aria-busy="true"]'
            );
            return spinners.length === 0;
        },
        undefined,
        { timeout: 20000 }
    );
    await page.waitForTimeout(extraMs);
}

async function ensureSignedIn(
    page: Page,
    targetUrl: string,
    baseUrl: string,
    email: string,
    password: string
): Promise<void> {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);

    const inAppLogin = page
        .locator('button:has-text("Log In"), button:has-text("Log in"), a:has-text("Log In")')
        .first();
    if (
        !page.url().includes('auth0.com') &&
        (await page.locator('input[type="password"]').count()) === 0 &&
        (await inAppLogin.count()) > 0
    ) {
        await inAppLogin.click();
        await page.waitForTimeout(5000);
    }

    if (
        page.url().includes('auth0.com') ||
        (await page.locator('input[name="username"], input#username, input[type="email"]').count()) > 0
    ) {
        const emailField = page
            .locator('input[name="username"], input#username, input[type="email"]')
            .first();
        await emailField.waitFor({ state: 'visible', timeout: 20000 });
        await emailField.fill(email);
        const passField = page
            .locator('input[name="password"], input#password, input[type="password"]')
            .first();
        await passField.fill(password);
        await page.locator('button[type="submit"], button[name="action"]').first().click();
        await page.waitForTimeout(6000);

        if (page.url().includes('auth0.com')) {
            const acceptBtn = page
                .locator('button[value="accept"], button:has-text("Accept"), button:has-text("Allow")')
                .first();
            if ((await acceptBtn.count()) > 0) {
                await acceptBtn.click();
                await page.waitForTimeout(6000);
            }
        }
    }

    await page.waitForURL(new RegExp(baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), {
        timeout: 45000,
    });
    await waitForAppSettle(page, 6000);
}

async function captureViewportShot(page: Page, outputDir: string, fileName: string): Promise<string> {
    const outPath = path.join(outputDir, fileName);
    await page.screenshot({ path: outPath, fullPage: false });
    console.log(`  [SHOT] Saved ${outPath}`);
    return outPath;
}

async function scrollMessageBubbleToTopOrThrow(page: Page, needle: string): Promise<void> {
    const findAndAlign = async (): Promise<boolean> =>
        page.evaluate((search: string) => {
            const lower = search.toLowerCase();
            const items = Array.from(document.querySelectorAll<HTMLElement>('.message-item'));
            const target = items.find((el) => (el.innerText ?? '').toLowerCase().includes(lower));
            if (!target) {
                return false;
            }
            const scroller = document.querySelector<HTMLElement>('.chat-messages-container');
            if (scroller) {
                const scrollerRect = scroller.getBoundingClientRect();
                const targetRect = target.getBoundingClientRect();
                scroller.scrollTop += targetRect.top - scrollerRect.top - 14;
            } else {
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
            }
            return true;
        }, needle);

    let found = await findAndAlign();
    if (!found) {
        // Scan from top of the virtualized/paginated message container down in increments
        await page.evaluate(() => {
            const scroller = document.querySelector<HTMLElement>('.chat-messages-container');
            if (scroller) {
                scroller.scrollTop = 0;
            }
        });
        await page.waitForTimeout(1400);
        found = await findAndAlign();

        for (let step = 0; !found && step < 25; step++) {
            const atBottom = await page.evaluate(() => {
                const scroller = document.querySelector<HTMLElement>('.chat-messages-container');
                if (!scroller) {
                    return true;
                }
                const prev = scroller.scrollTop;
                const delta = Math.max(360, Math.floor(scroller.clientHeight * 0.6));
                scroller.scrollTop = Math.min(scroller.scrollHeight, prev + delta);
                return scroller.scrollTop === prev;
            });
            await page.waitForTimeout(450);
            found = await findAndAlign();
            if (atBottom) {
                break;
            }
        }
    }

    if (!found) {
        throw new Error(`Expected Home Thread content containing "${needle}" was not rendered on the page.`);
    }

    // Expand any "Show more" toggle strictly inside the matched message bubble (and its immediate reply)
    // so clicking unrelated toggles further down the thread cannot jump scroll position away from the target.
    await page.evaluate((search: string) => {
        const lower = search.toLowerCase();
        const items = Array.from(document.querySelectorAll<HTMLElement>('.message-item'));
        const idx = items.findIndex((el) => (el.innerText ?? '').toLowerCase().includes(lower));
        if (idx < 0) {
            return;
        }
        for (const item of items.slice(idx, idx + 2)) {
            const buttons = Array.from(item.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
                /show more/i.test(b.innerText ?? '')
            );
            for (const btn of buttons) {
                btn.click();
            }
        }
    }, needle);
    await page.waitForTimeout(450);

    // Re-align matched message bubble cleanly at the top of the scroll viewport
    await findAndAlign();
    await page.waitForTimeout(700);
}

async function main(): Promise<void> {
    const initialOpts = parseWalkthroughArgs(process.argv.slice(2));
    const envFile = initialOpts.envPath ?? path.join(process.cwd(), '.env');
    if (fs.existsSync(envFile)) {
        dotenv.config({ path: envFile, override: Boolean(initialOpts.envPath) });
    }
    // Re-parse after loading env file so MJ_EXPLORER_URL / COS_SCENARIO_* defaults from --env take effect
    const opts = parseWalkthroughArgs(process.argv.slice(2));

    const email = process.env['MJ_TEST_USER'] ?? process.env['HEADLESS_AUTH0_TEST_UID'] ?? '';
    const password = process.env['MJ_TEST_PWD'] ?? process.env['HEADLESS_AUTH0_TEST_PWD'] ?? '';
    if (!email || !password) {
        throw new Error(
            'Missing Auth0 test credentials. Set HEADLESS_AUTH0_TEST_UID and HEADLESS_AUTH0_TEST_PWD in .env.'
        );
    }

    let homeConversationId: string | null = null;
    if (opts.summaryJsonPath && fs.existsSync(opts.summaryJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(opts.summaryJsonPath, 'utf8')) as {
            homeConversationId?: string;
        };
        homeConversationId = parsed.homeConversationId ?? null;
    }

    fs.mkdirSync(opts.outputDir, { recursive: true });

    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
        viewport: { width: 1520, height: 960 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);

    try {
        console.log(`\n=== Playwright End-User MJ Explorer Walkthrough (${opts.baseUrl}) ===`);
        const chatUrl = homeConversationId
            ? `${opts.baseUrl}/app/Chat/Conversations?conversationId=${encodeURIComponent(homeConversationId)}`
            : `${opts.baseUrl}/app/Chat/Conversations`;
        await ensureSignedIn(page, chatUrl, opts.baseUrl, email, password);

        // 1. Capture Morgan's durable CEO Home Thread turns first (before switching to My Agents)
        if (!page.url().toLowerCase().includes('/chat/conversations')) {
            await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
            await waitForAppSettle(page, 4500);
        }

        const firstMsg = page.locator('.message-item').first();
        if ((await firstMsg.count()) === 0) {
            const homeItem = page
                .getByText(`${CEO_PERSONAL_COS_INSTANCE.instanceName} Home Thread`, { exact: false })
                .or(page.getByText('Alex Mercer — Chief of Staff Home Thread', { exact: false }))
                .first();
            if ((await homeItem.count()) > 0) {
                await homeItem.click();
                await waitForAppSettle(page, 3500);
            }
        }
        await firstMsg.waitFor({ state: 'visible', timeout: 25000 });
        await page.waitForTimeout(1500);

        // Collapse left sidebar if open so executive cards and Markdown tables render at full reading width
        const collapseBtn = page.locator('button[title*="sidebar" i], button[aria-label*="sidebar" i]').first();
        if ((await collapseBtn.count()) > 0 && (await page.locator('.sidebar-panel, .conversations-sidebar').isVisible().catch(() => false))) {
            await collapseBtn.click().catch(() => undefined);
            await page.waitForTimeout(500);
        }

        // Trigger scroll-to-top so earlier turns in the paginated message list load
        for (let pass = 0; pass < 3; pass++) {
            await page.evaluate(() => {
                const scroller = document.querySelector<HTMLElement>('.chat-messages-container');
                if (scroller) {
                    scroller.scrollTop = 0;
                    scroller.dispatchEvent(new Event('scroll'));
                }
            });
            await page.waitForTimeout(1200);
        }

        // Screenshot 02: Day 1 Airport SMS wake-up + Morgan's crisp 3-bullet morning briefing
        await scrollMessageBubbleToTopOrThrow(page, 'Running to the airport');
        await captureViewportShot(page, opts.outputDir, '02-home-thread-morning-briefing-sms.png');

        // Screenshot 03: Day 1 Executive Research Brief (US Association Market Size & Headcount)
        await scrollMessageBubbleToTopOrThrow(page, 'Executive Research Brief');
        await captureViewportShot(page, opts.outputDir, '03-home-thread-research-brief.png');

        // Screenshot 04: Day 1 Propose-mode 1-click Research Proposal Card
        await scrollMessageBubbleToTopOrThrow(page, 'Proactive Research Proposal');
        await captureViewportShot(page, opts.outputDir, '04-home-thread-research-proposal.png');

        // Screenshot 05: Day 7 Email Draft Only Triage & Team Pulse follow-up
        await scrollMessageBubbleToTopOrThrow(page, 'association pricing deck');
        await captureViewportShot(page, opts.outputDir, '05-home-thread-email-triage-and-signals.png');

        // Screenshot 06: Day 21 Strategic Plan Divergence Alert (Target vs. Actual Markdown table)
        await scrollMessageBubbleToTopOrThrow(page, 'Strategic Plan Divergence Alert');
        await captureViewportShot(page, opts.outputDir, '06-home-thread-strategic-divergence.png');

        // 2. Navigate to My Agents -> Morgan (Alex Mercer's Chief of Staff) Persona & Governance
        await page.goto(`${opts.baseUrl}/app/My%20Agents/Agents`, { waitUntil: 'domcontentloaded' });
        await waitForAppSettle(page, 4500);
        const morganRow = page
            .getByText(CEO_PERSONAL_COS_INSTANCE.instanceName, { exact: false })
            .or(page.getByText(CEO_PERSONAL_COS_INSTANCE.personaName, { exact: false }))
            .first();
        await morganRow.waitFor({ state: 'visible', timeout: 15000 });
        await morganRow.click();
        await waitForAppSettle(page, 2500);

        const personaTab = page.getByText('Persona & Instructions', { exact: false }).first();
        await personaTab.waitFor({ state: 'visible', timeout: 15000 });
        await personaTab.click();
        await waitForAppSettle(page, 2500);
        await captureViewportShot(page, opts.outputDir, '01-morgan-my-agents-overview.png');

        // Screenshot 07: Governance Policy / Ancestor Policy Ceiling & Channel Guardrails
        const govTab = page.getByText('Governance Policy', { exact: false }).first();
        await govTab.waitFor({ state: 'visible', timeout: 15000 });
        await govTab.click();
        await waitForAppSettle(page, 2500);
        await captureViewportShot(page, opts.outputDir, '07-end-user-tasks-or-approvals.png');

        console.log('=== Playwright End-User MJ Explorer Walkthrough Complete ===\n');
    } finally {
        await context.close().catch(() => undefined);
        await browser.close();
    }
}

main().catch((err) => {
    console.error('[cos-ceo-ui-walkthrough] Fatal error:', err);
    process.exit(1);
});
