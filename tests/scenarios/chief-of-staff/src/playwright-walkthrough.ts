import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { chromium, type Page } from '@playwright/test';
import { CEO_PERSONAL_COS_INSTANCE } from '../fixtures/world-model';

interface WalkthroughCliOptions {
    baseUrl: string;
    outputDir: string;
    profileDir: string;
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
        profileDir:
            process.env['PW_PROFILE_DIR'] ??
            path.join(rootDir, '.playwright-cli', 'cos-ceo-profile'),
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
        } else if (arg === '--profile-dir' && next) {
            opts.profileDir = next;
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
    baseUrl: string,
    email: string,
    password: string
): Promise<void> {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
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

async function expandAllShowMoreButtons(page: Page): Promise<void> {
    const buttons = page.locator('button:has-text("Show more")');
    const count = await buttons.count();
    for (let i = 0; i < count; i++) {
        await buttons.nth(0).click();
        await page.waitForTimeout(400);
    }
}

async function scrollMessageToTopOrThrow(page: Page, needle: string): Promise<void> {
    const found = await page.evaluate((search: string) => {
        const lower = search.toLowerCase();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node: Node | null = walker.nextNode();
        while (node) {
            const text = node.textContent ?? '';
            if (text.toLowerCase().includes(lower) && node.parentElement) {
                node.parentElement.scrollIntoView({ behavior: 'instant', block: 'start' });
                return true;
            }
            node = walker.nextNode();
        }
        return false;
    }, needle);
    if (!found) {
        throw new Error(`Expected Home Thread content containing "${needle}" was not rendered on the page.`);
    }
    await page.waitForTimeout(1000);
}

async function scrollChatToTop(page: Page): Promise<void> {
    await page.evaluate(() => {
        const candidates = Array.from(document.querySelectorAll<HTMLElement>('div, section, main'));
        for (const el of candidates) {
            if (el.scrollHeight > el.clientHeight + 200) {
                const style = window.getComputedStyle(el);
                if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
                    el.scrollTop = 0;
                }
            }
        }
        window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1200);
}

async function openEntityInDataExplorer(page: Page, baseUrl: string, entityName: string): Promise<boolean> {
    await page.goto(`${baseUrl}/app/Data%20Explorer/Data`, { waitUntil: 'domcontentloaded' });
    await waitForAppSettle(page, 3500);

    if (!page.url().toLowerCase().includes('data')) {
        const card = page.locator('text=Data Explorer').first();
        if ((await card.count()) > 0) {
            await card.click();
            await waitForAppSettle(page, 4000);
        }
    }

    const gotItBtn = page.locator('button:has-text("Got it")').first();
    if ((await gotItBtn.count()) > 0) {
        await gotItBtn.click();
        await page.waitForTimeout(300);
    }

    const displayName = entityName.replace(/^MJ:\s*/i, '').replace(/^MJ_BizApps_Tasks:\s*/i, '');

    const searchInput = page
        .locator(
            'input[placeholder*="Search your data" i], input[placeholder*="Search entities" i], input[placeholder*="Filter" i]'
        )
        .first();
    if ((await searchInput.count()) === 0) {
        throw new Error(`Data Explorer search bar was not rendered when locating "${entityName}".`);
    }
    await searchInput.click();
    await searchInput.fill('');
    await searchInput.fill(entityName);
    await page.waitForTimeout(1800);

    // Match exact DisplayName or full EntityName — NEVER fall back to an arbitrary unrelated entity card
    const displayCard = page.getByText(displayName, { exact: true }).first();
    if ((await displayCard.count()) > 0) {
        await displayCard.click();
        await waitForAppSettle(page, 5000);
        return true;
    }

    const fullCard = page.getByText(entityName, { exact: true }).first();
    if ((await fullCard.count()) > 0) {
        await fullCard.click();
        await waitForAppSettle(page, 5000);
        return true;
    }

    return false;
}

async function openEntityInDataExplorerOrThrow(page: Page, baseUrl: string, entityName: string): Promise<void> {
    const opened = await openEntityInDataExplorer(page, baseUrl, entityName);
    if (!opened) {
        throw new Error(`Failed to open expected entity "${entityName}" in MJ Explorer Data Explorer.`);
    }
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

    const nonCeoEmail = process.env['COS_SCENARIO_NON_CEO_EMAIL'] ?? '';
    const nonCeoPassword = process.env['COS_SCENARIO_NON_CEO_PWD'] ?? '';

    let homeConversationId: string | null = null;
    if (opts.summaryJsonPath && fs.existsSync(opts.summaryJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(opts.summaryJsonPath, 'utf8')) as {
            homeConversationId?: string;
        };
        homeConversationId = parsed.homeConversationId ?? null;
    }

    fs.mkdirSync(opts.outputDir, { recursive: true });
    fs.mkdirSync(opts.profileDir, { recursive: true });

    const context = await chromium.launchPersistentContext(opts.profileDir, {
        headless: true,
        viewport: { width: 1520, height: 960 },
    });
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(30000);

    try {
        console.log(`\n=== Playwright MJ Explorer Walkthrough (${opts.baseUrl}) ===`);
        await ensureSignedIn(page, opts.baseUrl, email, password);

        // 1. Open CEO Home Thread in Conversations workspace
        const chatUrl = homeConversationId
            ? `${opts.baseUrl}/app/Chat/Conversations?conversationId=${encodeURIComponent(homeConversationId)}`
            : `${opts.baseUrl}/app/Chat/Conversations`;
        await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
        await waitForAppSettle(page, 5000);

        const homeItem = page
            .getByText(`${CEO_PERSONAL_COS_INSTANCE.instanceName} Home Thread`, { exact: false })
            .or(page.getByText('Alex Mercer — Chief of Staff Home Thread', { exact: false }))
            .first();
        if ((await homeItem.count()) > 0) {
            await homeItem.click();
            await waitForAppSettle(page, 3500);
        }

        // Expand any truncated cards so executive briefs & alerts display in full
        await expandAllShowMoreButtons(page);

        // Screenshot 01: Day 1 Morning Briefing + CEO Airport SMS Wake-Up (top of durable Home Thread)
        await scrollChatToTop(page);
        await captureViewportShot(page, opts.outputDir, '01-ceo-home-thread-briefing-and-sms-wake.png');

        // Screenshot 02: Proactive Research Agent US Association Market Brief + Propose-mode card
        await scrollMessageToTopOrThrow(page, 'Executive Research Brief');
        await captureViewportShot(
            page,
            opts.outputDir,
            '02-proactive-research-agent-report-and-proposal.png'
        );

        // Screenshot 06: Multi-week Strategic Plan Divergence Alert + Executive Recovery Memo
        await scrollMessageToTopOrThrow(page, 'Strategic Plan Divergence Alert');
        await captureViewportShot(page, opts.outputDir, '06-strategic-plan-divergence-alert.png');

        // 2. Data Explorer -> MJ: Work Activities (Summary-only observed Email/Calendar/Teams/Slack)
        await openEntityInDataExplorerOrThrow(page, opts.baseUrl, 'MJ: Work Activities');
        await captureViewportShot(page, opts.outputDir, '03-work-activities-summary-only.png');

        // 3. Data Explorer -> MJ: Transcripts (5 ingested multi-speaker transcripts, Private & Shared)
        await openEntityInDataExplorerOrThrow(page, opts.baseUrl, 'MJ: Transcripts');
        await captureViewportShot(page, opts.outputDir, '04-meeting-transcripts.png');

        // 4. Data Explorer -> MJ: Field Suggestions (Evidence-bound Task updates + Undo lineage)
        await openEntityInDataExplorerOrThrow(page, opts.baseUrl, 'MJ: Field Suggestions');
        await captureViewportShot(page, opts.outputDir, '05-field-suggestions.png');

        // 5. Screenshot 07: True non-CEO browser session when second-user credentials are provided;
        //    otherwise honestly capture whichever view actually opened without mislabelling.
        if (nonCeoEmail && nonCeoPassword) {
            const nonCeoBrowser = await chromium.launch({ headless: true });
            try {
                const nonCeoContext = await nonCeoBrowser.newContext({
                    viewport: { width: 1520, height: 960 },
                });
                const nonCeoPage = await nonCeoContext.newPage();
                nonCeoPage.setDefaultTimeout(30000);
                await ensureSignedIn(nonCeoPage, opts.baseUrl, nonCeoEmail, nonCeoPassword);
                await openEntityInDataExplorerOrThrow(nonCeoPage, opts.baseUrl, 'MJ: Work Activities');
                await captureViewportShot(nonCeoPage, opts.outputDir, '07-rls-isolation-non-ceo-view.png');
            } finally {
                await nonCeoBrowser.close();
            }
        } else {
            const openedNotes = await openEntityInDataExplorer(
                page,
                opts.baseUrl,
                'MJ_BizApps_Tasks: Meeting Notes'
            );
            if (openedNotes) {
                await captureViewportShot(page, opts.outputDir, '07-private-vs-shared-meeting-notes.png');
            } else {
                await openEntityInDataExplorerOrThrow(page, opts.baseUrl, 'MJ: Row Level Security Filters');
                await captureViewportShot(page, opts.outputDir, '07-row-level-security-filters.png');
            }
        }

        // 6. My Agents -> Agents -> Morgan (Alex Mercer's personalized Chief of Staff instance) -> Governance Policy
        await page.goto(`${opts.baseUrl}/app/My%20Agents/Agents`, { waitUntil: 'domcontentloaded' });
        await waitForAppSettle(page, 4000);
        const morganRow = page.getByText('Morgan', { exact: false }).first();
        const cosRow =
            (await morganRow.count()) > 0
                ? morganRow
                : page.getByText('Chief of Staff', { exact: false }).first();
        await cosRow.waitFor({ state: 'visible', timeout: 15000 });
        await cosRow.click();
        await waitForAppSettle(page, 2500);
        const govTab = page.getByText('Governance Policy', { exact: false }).first();
        if ((await govTab.count()) > 0) {
            await govTab.click();
            await waitForAppSettle(page, 3000);
        }
        await captureViewportShot(page, opts.outputDir, '08-chief-of-staff-governance-policy.png');

        console.log('=== Playwright MJ Explorer Walkthrough Complete ===\n');
    } finally {
        await context.close();
    }
}

main().catch((err) => {
    console.error('[cos-ceo-ui-walkthrough] Fatal error:', err);
    process.exit(1);
});
