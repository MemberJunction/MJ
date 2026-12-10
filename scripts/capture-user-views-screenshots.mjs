#!/usr/bin/env node
/**
 * High-DPI Playwright screenshot capture script for User Views & Data Explorer.
 *
 * Captures screenshots into `guides/images/user-views/*.png` from a running,
 * authenticated MJ Explorer instance.
 *
 * Usage:
 *   node scripts/capture-user-views-screenshots.mjs --url http://localhost:4201 --storage-state /tmp/mj-auth.json
 *   node scripts/capture-user-views-screenshots.mjs --url http://localhost:4201 --profile .playwright-cli/profile
 *   node scripts/capture-user-views-screenshots.mjs --dry-run
 */
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

/**
 * Ordered capture manifest targeting `guides/images/user-views/*.png`.
 * Selectors intentionally prefer semantic `data-testid` hooks and stable ARIA roles.
 */
export const CAPTURE_TARGETS = [
  {
    file: 'workspace-grid.png',
    title: 'Data Explorer Workspace & Spreadsheet Grid',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-view-workspace, mj-entity-data-grid',
    prepare: null,
  },
  {
    file: 'filter-pills-and-ai.png',
    title: 'Filter Pill Bar, AI Smart Filter Bar & Alternate Base Views',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-filter-pill-bar, mj-ai-filter-bar',
    prepare: null,
  },
  {
    file: 'record-inspector-drawer.png',
    title: 'Tabbed Record Inspector Drawer',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-data-grid',
    prepare: async (page) => {
      const firstRow = page.locator('.ag-center-cols-container .ag-row').first();
      if (await firstRow.count()) {
        await firstRow.click();
        await page.waitForTimeout(1200);
      }
    },
  },
  {
    file: 'pluggable-view-types.png',
    title: 'Pluggable ViewTypes Switcher & Kanban/Chart/Pivot Renderers',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      const switcherBtn = page.locator('mj-view-type-switcher button').first();
      if (await switcherBtn.count()) {
        await switcherBtn.click();
        await page.waitForTimeout(500);
        const kanbanBtn = page.locator('mj-view-type-switcher button:has-text("Kanban"), [role="menuitem"]:has-text("Kanban")').first();
        if (await kanbanBtn.count()) {
          await kanbanBtn.click();
          await page.waitForTimeout(1800);
        }
      }
    },
  },
  {
    file: 'sharing-and-categories.png',
    title: 'Unified View Studio Sharing & Categories',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      const configBtn = page.locator('button[title*="Configure view settings" i], [data-testid="configure-view-btn"], button:has-text("Configure")').first();
      if (await configBtn.count()) {
        await configBtn.click();
        await page.waitForTimeout(1200);
        const sharingBtn = page.locator('mj-view-config-panel button:has-text("Sharing")').first();
        if (await sharingBtn.isVisible().catch(() => false)) {
          await sharingBtn.click();
          await page.waitForTimeout(1200);
        }
      }
    },
  },
  {
    file: 'user-view-resource.png',
    title: 'UserViewResource Tab & Pin/Dashboard Actions',
    route: '/app/data-explorer?entity=MJ%3A%20Users',
    waitForSelector: 'mj-view-workspace',
    prepare: null,
  },
];

function parseCliArgs(argv) {
  const opts = {
    url: process.env.PW_BASE_URL || 'http://localhost:4201',
    outDir: resolve(REPO_ROOT, 'guides/images/user-views'),
    storageState: process.env.PW_STORAGE_STATE || null,
    profileDir: process.env.PW_USER_DATA_DIR || null,
    headed: process.env.PW_HEADED === '1',
    dryRun: false,
    timeoutMs: 30_000,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(process.cwd(), argv[++i]);
    else if (arg === '--storage-state' && argv[i + 1]) opts.storageState = resolve(process.cwd(), argv[++i]);
    else if (arg === '--profile' && argv[i + 1]) opts.profileDir = resolve(process.cwd(), argv[++i]);
    else if (arg === '--timeout-ms' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/capture-user-views-screenshots.mjs [--url URL] [--storage-state FILE | --profile DIR] [--out DIR] [--headed] [--dry-run]'
      );
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const baseUrl = opts.url.replace(/\/+$/, '');

  if (opts.dryRun) {
    console.log(`[dry-run] Base URL: ${baseUrl}`);
    console.log(`[dry-run] Output directory: ${opts.outDir}`);
    for (const target of CAPTURE_TARGETS) {
      console.log(`  - ${target.file}: ${baseUrl}${target.route} (${target.title})`);
    }
    return;
  }

  mkdirSync(opts.outDir, { recursive: true });

  let browser = null;
  let context = null;
  try {
    if (opts.profileDir) {
      if (!existsSync(opts.profileDir)) {
        throw new Error(`Profile directory does not exist: ${opts.profileDir}`);
      }
      context = await chromium.launchPersistentContext(opts.profileDir, {
        headless: !opts.headed,
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
    } else {
      browser = await chromium.launch({ headless: !opts.headed });
      const contextOptions = {
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      };
      if (opts.storageState) {
        if (!existsSync(opts.storageState)) {
          throw new Error(`Storage state file does not exist: ${opts.storageState}`);
        }
        contextOptions.storageState = opts.storageState;
      }
      context = await browser.newContext(contextOptions);
    }

    const page = context.pages()[0] ?? (await context.newPage());
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // Probe root URL to confirm Explorer is reachable and authenticated.
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    await page.waitForTimeout(3000);
    const bodyText = (await page.innerText('body')).trim();
    if (/sign in to continue|welcome back/i.test(bodyText) && !(await page.locator('mj-shell, mj-app-switcher').count())) {
      throw new Error(
        `MJ Explorer at ${baseUrl} requires authentication. Supply --storage-state <file> or --profile <dir> from a signed-in session.`
      );
    }

    for (const target of CAPTURE_TARGETS) {
      const targetUrl = `${baseUrl}${target.route}`;
      console.log(`Capturing ${target.file} -> ${targetUrl}`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
      await page.locator(target.waitForSelector).first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
      await page.waitForTimeout(1000);
      if (target.prepare) {
        await target.prepare(page);
      }
      const outPath = resolve(opts.outDir, target.file);
      await page.screenshot({ path: outPath, fullPage: false });
      console.log(`  Saved ${outPath}`);
    }

    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      console.warn(`Captured with pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}`);
    }
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
  }
}

main().catch((err) => {
  console.error(`[capture-user-views-screenshots] ${err.message}`);
  process.exit(1);
});
