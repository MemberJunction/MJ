#!/usr/bin/env node
/**
 * High-DPI Playwright screenshot capture script for User Views & Data Explorer.
 *
 * Captures all 9 target screenshots into `guides/images/user-views/*.png` from a
 * running, authenticated MJ Explorer instance at `deviceScaleFactor: 2`.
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

async function selectViewType(page, label) {
  const switcherBtn = page.locator('mj-view-type-switcher button').first();
  if (!(await switcherBtn.count())) return false;
  await switcherBtn.click();
  await page.waitForTimeout(400);
  const option = page
    .locator(
      `mj-view-type-switcher button:has-text("${label}"), [role="menuitem"]:has-text("${label}"), [role="option"]:has-text("${label}")`
    )
    .first();
  if (await option.count()) {
    await option.click();
    await page.waitForTimeout(1600);
    return true;
  }
  return false;
}

/**
 * Ordered capture manifest targeting all 9 `guides/images/user-views/*.png` assets.
 * Selectors intentionally prefer semantic `data-testid` hooks and stable ARIA roles.
 */
export const CAPTURE_TARGETS = [
  {
    file: 'workspace-grid.png',
    title: 'Data Explorer Workspace, Clean Toolbar, Just Ask Bar & Spreadsheet Grid',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-view-workspace, mj-entity-data-grid',
    prepare: null,
  },
  {
    file: 'filter-pills-and-ai.png',
    title: 'Just Ask View AI Bar, Prompt History Popover, Applied Pills Underneath & Alternate Base Views',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-ai-filter-bar',
    prepare: async (page) => {
      const historyBtn = page.locator('mj-ai-filter-bar button[aria-label*="history" i], mj-ai-filter-bar input').first();
      if (await historyBtn.count()) {
        await historyBtn.click();
        await page.waitForTimeout(600);
      }
    },
  },
  {
    file: 'filter-builder-dialog.png',
    title: 'Structured AND/OR Filter Builder Dialog',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      const configBtn = page
        .locator('button[title*="Configure view settings" i], [data-testid="configure-view-btn"], button:has-text("Configure")')
        .first();
      if (await configBtn.count()) {
        await configBtn.click();
        await page.waitForTimeout(1000);
        const filtersTab = page.locator('mj-view-config-panel button:has-text("Filters")').first();
        if (await filtersTab.isVisible().catch(() => false)) {
          await filtersTab.click();
          await page.waitForTimeout(600);
        }
        const openBuilderBtn = page
          .locator('mj-view-config-panel button:has-text("Edit Rules"), mj-view-config-panel button:has-text("Filter Builder")')
          .first();
        if (await openBuilderBtn.isVisible().catch(() => false)) {
          await openBuilderBtn.click();
          await page.waitForTimeout(800);
        }
      }
    },
  },
  {
    file: 'record-inspector-drawer.png',
    title: 'Form-Section Record Inspector Drawer (Quick Preview/Edit, Field Comments, History & Tags)',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-data-grid',
    prepare: async (page) => {
      const firstRow = page.locator('.ag-center-cols-container .ag-row').first();
      if (await firstRow.count()) {
        await firstRow.click();
        await page.waitForTimeout(1400);
      }
    },
  },
  {
    file: 'pluggable-view-types.png',
    title: 'Pluggable ViewType Switcher Overlay & Kanban Board Renderer',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await selectViewType(page, 'Kanban');
    },
  },
  {
    file: 'chart-view-type.png',
    title: 'Pie Chart with Top-N + Other Rollup, Right Legend & Color-Matched Multi-Tab Drill-Down',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await selectViewType(page, 'Chart');
      const settingsBtn = page.locator('mj-chart-view-renderer button[aria-label="Chart settings"]').first();
      if (await settingsBtn.isVisible().catch(() => false)) {
        await settingsBtn.click();
        await page.waitForTimeout(500);
        const typeSelect = page.locator('[data-testid="chart-type-select"]').first();
        if (await typeSelect.isVisible().catch(() => false)) {
          await typeSelect.click();
          await page.waitForTimeout(300);
          const pieOpt = page.locator('[role="option"]:has-text("Pie")').first();
          if (await pieOpt.isVisible().catch(() => false)) {
            await pieOpt.click();
            await page.waitForTimeout(600);
          }
        }
        await settingsBtn.click();
        await page.waitForTimeout(500);
      }
      // Click up to two legend items to open color-matched multi-tab drill-downs.
      const legendItems = page.locator('[data-testid="chart-legend-item"]');
      const count = await legendItems.count();
      for (let i = 0; i < Math.min(2, count); i++) {
        await legendItems.nth(i).click();
        await page.waitForTimeout(600);
      }
    },
  },
  {
    file: 'pivot-view-type.png',
    title: 'Pivot Two-Dimensional Cross-Tabulation with Filterable Pickers & Multi-Tab Drill-Down',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await selectViewType(page, 'Pivot');
      const dataCells = page.locator('mj-pivot-view-renderer td button, mj-pivot-view-renderer .pivot-cell-btn');
      const count = await dataCells.count();
      for (let i = 0; i < Math.min(2, count); i++) {
        await dataCells.nth(i).click();
        await page.waitForTimeout(600);
      }
    },
  },
  {
    file: 'sharing-and-categories.png',
    title: 'Unified View Studio Sharing Panel & User View Categories',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      const configBtn = page
        .locator('button[title*="Configure view settings" i], [data-testid="configure-view-btn"], button:has-text("Configure")')
        .first();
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
    title: 'Standalone UserViewResource Tab (/resource/view/:viewId)',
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
