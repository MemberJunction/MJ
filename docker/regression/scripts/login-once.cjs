/**
 * Logs in to MJ Explorer one time with the test user (Auth0 form) and writes the
 * browser storage state to a file. The Computer Use test driver starts each
 * browser context from that file when MJ_TEST_AUTH_STATE_FILE points to it, so a
 * run needs no model to log in.
 *
 * Usage: node login-once.cjs <output file>
 * Reads MJ_TEST_VAR_authUsername, MJ_TEST_VAR_authPassword and, optionally,
 * MJ_TEST_VAR_baseUrl (default http://localhost:4200).
 */
const { createRequire } = require('module');
const requireFromComputerUse = createRequire('/app/packages/AI/ComputerUse/package.json');
const { chromium } = requireFromComputerUse('playwright');

const STEP_TIMEOUT_MS = 60000;

(async () => {
    const outputFile = process.argv[2];
    if (!outputFile) {
        throw new Error('no output file given');
    }
    const baseUrl = process.env.MJ_TEST_VAR_baseUrl || 'http://localhost:4200';
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        const page = await context.newPage();
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Log in' }).click({ timeout: STEP_TIMEOUT_MS });
        await page.locator('input[name="username"]').fill(process.env.MJ_TEST_VAR_authUsername || '', { timeout: STEP_TIMEOUT_MS });
        await page.locator('input[name="password"]').fill(process.env.MJ_TEST_VAR_authPassword || '');
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.locator('mj-shell').first().waitFor({ state: 'visible', timeout: 2 * STEP_TIMEOUT_MS });
        // The identity provider writes its tokens a moment after the shell shows.
        await page.waitForTimeout(3000);
        await context.storageState({ path: outputFile });
        console.log(`  ✓ login-once: storage state written to ${outputFile}`);
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(`  ✗ login-once failed: ${error.message}`);
    process.exit(1);
});
