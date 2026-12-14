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
 *   node scripts/capture-user-views-screenshots.mjs --url http://localhost:4201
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
  await page.waitForTimeout(450);
  const option = page
    .locator(
      `[role="menuitem"]:has-text("${label}"), [role="option"]:has-text("${label}"), mj-view-type-switcher button:has-text("${label}")`
    )
    .first();
  if (await option.isVisible().catch(() => false)) {
    await option.click();
    await page.waitForTimeout(2000);
    return true;
  }
  return false;
}

async function selectDropdownOption(page, testId, optionText) {
  const host = page.locator(`[data-testid="${testId}"]`).first();
  if (!(await host.isVisible().catch(() => false))) return false;
  const trigger = host.locator('button, .mj-dropdown-trigger, [role="combobox"], input').first();
  await (await trigger.count() ? trigger : host).click();
  await page.waitForTimeout(400);
  const filterInput = page.locator('.mj-dropdown-panel input, .mj-dropdown-search input, [role="listbox"] input').first();
  if (await filterInput.isVisible().catch(() => false)) {
    await filterInput.fill(optionText);
    await page.waitForTimeout(350);
  }
  const exactOption = page
    .locator('[role="option"], .mj-dropdown-option, .mj-dropdown-item')
    .filter({ hasText: new RegExp(`^\\s*${optionText}\\s*$`, 'i') })
    .first();
  const fallbackOption = page
    .locator('[role="option"], .mj-dropdown-option, .mj-dropdown-item')
    .filter({ hasText: new RegExp(optionText, 'i') })
    .first();
  const target = (await exactOption.isVisible().catch(() => false)) ? exactOption : fallbackOption;
  if (await target.isVisible().catch(() => false)) {
    await target.click();
    await page.waitForTimeout(700);
    return true;
  }
  return false;
}

async function waitForGridRows(page, timeoutMs = 15_000) {
  await page
    .locator('.ag-center-cols-container .ag-row')
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .catch(() => {});
  await page.waitForTimeout(800);
}

/**
 * Ordered capture manifest targeting all 9 `guides/images/user-views/*.png` assets.
 * Selectors intentionally prefer semantic `data-testid` hooks and stable ARIA roles.
 */
export const CAPTURE_TARGETS = [
  {
    file: 'workspace-grid.png',
    title: 'Data Explorer Workspace, Clean Toolbar, Personal Auto-Save, Just Ask Bar & Spreadsheet Grid',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Models&viewId=4AFBA8F1-216F-4A92-A6E5-10875CC4DC80',
    waitForSelector: 'mj-view-workspace, mj-entity-data-grid',
    prepare: async (page) => {
      await waitForGridRows(page);
      // Expand the left entity navigation rail if collapsed (visible >> button in the header)
      const expandRailBtn = page
        .locator('.entity-header button:has(.fa-angles-right), .entity-header button:has(.fa-chevron-right), button[aria-label*="Expand navigation" i], button[title*="Show entities" i], button[title*="Show navigation" i]')
        .first();
      if (await expandRailBtn.isVisible().catch(() => false)) {
        await expandRailBtn.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(700);
      }
      // Prefer Comfortable density so many crisp rows fill the viewport cleanly
      const comfortableBtn = page.locator('mj-view-workspace button:has-text("Comfortable")').first();
      if (await comfortableBtn.isVisible().catch(() => false)) {
        await comfortableBtn.click();
        await page.waitForTimeout(600);
      }
    },
  },
  {
    file: 'filter-pills-and-ai.png',
    title: 'Just Ask View AI Bar, Prompt History Popover, Applied Pills Underneath & Alternate Base Views',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-ai-filter-bar',
    prepare: async (page) => {
      await waitForGridRows(page);
      // Run a live Just Ask prompt so applied AI filter pill renders underneath Just Ask and populates history
      const aiInput = page.locator('mj-ai-filter-bar input, mj-ai-filter-bar textarea').first();
      if (await aiInput.isVisible().catch(() => false)) {
        await aiInput.click();
        await aiInput.fill('active agents only');
        await page.waitForTimeout(300);
        const askBtn = page.locator('mj-ai-filter-bar button:has-text("Just Ask")').first();
        if (await askBtn.isVisible().catch(() => false)) {
          await askBtn.click();
        } else {
          await page.keyboard.press('Enter');
        }
        // Wait for Just Ask updating overlay to complete and applied pill to appear
        await page.waitForTimeout(1500);
        await page
          .locator('.workspace-updating-overlay')
          .waitFor({ state: 'hidden', timeout: 25_000 })
          .catch(() => {});
        await page.waitForTimeout(1500);
      }
      // Open the per-entity Prompt History popover while the applied AI pill sits underneath Just Ask
      const historyBtn = page
        .locator('mj-ai-filter-bar [data-ai-history-trigger="true"], mj-ai-filter-bar button[aria-label*="Recent prompts" i]')
        .first();
      if (await historyBtn.isVisible().catch(() => false)) {
        await historyBtn.click();
        await page.waitForTimeout(800);
      }
    },
  },
  {
    file: 'filter-builder-dialog.png',
    title: 'Structured AND/OR Filter Builder Dialog',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Models&viewId=4AFBA8F1-216F-4A92-A6E5-10875CC4DC80',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      await waitForGridRows(page);
      // Clicking a structured filter pill opens <mj-filter-builder-dialog> directly
      const filterPill = page.locator('mj-filter-pill-bar .filter-pill, mj-filter-pill-bar button').first();
      if (await filterPill.isVisible().catch(() => false)) {
        await filterPill.click();
        await page.waitForTimeout(900);
      }
      // Fallback via View Studio -> Filters -> Edit Rules
      if (!(await page.locator('mj-filter-builder-dialog, mj-filter-builder').isVisible().catch(() => false))) {
        const configBtn = page
          .locator('button[title*="Configure view" i], [data-testid="configure-view-btn"], button[aria-label*="Configure" i]')
          .first();
        if (await configBtn.isVisible().catch(() => false)) {
          await configBtn.click();
          await page.waitForTimeout(1000);
          const filtersTab = page.locator('mj-view-config-panel button:has-text("Filters")').first();
          if (await filtersTab.isVisible().catch(() => false)) {
            await filtersTab.click();
            await page.waitForTimeout(600);
          }
          const openBuilderBtn = page
            .locator('mj-view-config-panel button:has-text("Edit Rules"), mj-view-config-panel button:has-text("Filter Builder"), mj-view-config-panel button:has-text("Add Filter")')
            .first();
          if (await openBuilderBtn.isVisible().catch(() => false)) {
            await openBuilderBtn.click();
            await page.waitForTimeout(900);
          }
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
      await waitForGridRows(page);
      const preferredRow = page.locator('.ag-center-cols-container .ag-row:has-text("Query Builder")').first();
      const firstRow = page.locator('.ag-center-cols-container .ag-row').first();
      const targetRow = (await preferredRow.isVisible().catch(() => false)) ? preferredRow : firstRow;
      if (await targetRow.count()) {
        await targetRow.click();
        await page.waitForTimeout(2000);
      }
    },
  },
  {
    file: 'pluggable-view-types.png',
    title: 'Pluggable ViewType Switcher Overlay & Kanban Board Renderer',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await waitForGridRows(page);
      await selectViewType(page, 'Kanban');
      await page.waitForTimeout(1000);
      // Re-open the ViewType switcher overlay so both the zero-overlap overlay menu AND live Kanban board show
      const switcherBtn = page.locator('mj-view-type-switcher button').first();
      if (await switcherBtn.isVisible().catch(() => false)) {
        await switcherBtn.click();
        await page.waitForTimeout(600);
      }
    },
  },
  {
    file: 'chart-view-type.png',
    title: 'Pie Chart with Top-N + Other Rollup, Right Legend & Color-Matched Multi-Tab Drill-Down',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Models',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await waitForGridRows(page);
      await selectViewType(page, 'Chart');
      const settingsBtn = page.locator('mj-chart-view-renderer button[aria-label="Chart settings"]').first();
      if (await settingsBtn.isVisible().catch(() => false)) {
        await settingsBtn.click();
        await page.waitForTimeout(600);
        await selectDropdownOption(page, 'chart-type-select', 'Pie');
        await selectDropdownOption(page, 'chart-category-field-select', 'Vendor');
        await page.waitForTimeout(800);
        await settingsBtn.click();
        await page.waitForTimeout(600);
      }
      // Close any previously persisted drill-down tabs so we capture a clean set of 3 named slices
      const closeAllBtn = page.locator('mj-chart-view-renderer button[aria-label*="Close all" i], mj-chart-view-renderer button[title*="Close all" i]').first();
      if (await closeAllBtn.isVisible().catch(() => false)) {
        await closeAllBtn.click();
        await page.waitForTimeout(400);
      }
      // Click 3 named legend items (2 top named vendors + "Other") to showcase color-matched multi-tab drill-down
      const legendItems = page.locator('[data-testid="chart-legend-item"]');
      const count = await legendItems.count();
      let clickedNamed = 0;
      for (let i = 0; i < count && clickedNamed < 2; i++) {
        const item = legendItems.nth(i);
        const txt = (await item.innerText().catch(() => '')).trim();
        if (txt && !/^\(Blank\)/i.test(txt) && !/^Other\b/i.test(txt)) {
          await item.click();
          await page.waitForTimeout(800);
          clickedNamed++;
        }
      }
      const otherItem = legendItems.filter({ hasText: /^Other\b/i }).first();
      if (await otherItem.isVisible().catch(() => false)) {
        await otherItem.click();
        await page.waitForTimeout(900);
      }
      await waitForGridRows(page, 10_000);
    },
  },
  {
    file: 'pivot-view-type.png',
    title: 'Pivot Two-Dimensional Cross-Tabulation with Filterable Pickers & Multi-Tab Drill-Down',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Models',
    waitForSelector: 'mj-entity-viewer',
    prepare: async (page) => {
      await waitForGridRows(page);
      await selectViewType(page, 'Pivot');
      await page.waitForTimeout(1000);
      // Open Pivot settings and pick a clean categorical Column dimension ("Is Active") so columns are crisp
      const pivotSettingsBtn = page.locator('mj-pivot-view-renderer button[aria-label="Pivot settings"]').first();
      if (await pivotSettingsBtn.isVisible().catch(() => false)) {
        await pivotSettingsBtn.click();
        await page.waitForTimeout(600);
        await selectDropdownOption(page, 'pivot-column-field-select', 'Is Active');
        await page.waitForTimeout(900);
      }
      // Click two non-empty pivot data cells to open multi-tab drill-down grid beneath the vertical split-pane
      const dataCells = page.locator('mj-pivot-view-renderer td.pivot-data-cell');
      const count = await dataCells.count();
      let clicked = 0;
      for (let i = 0; i < count && clicked < 2; i++) {
        const cell = dataCells.nth(i);
        const text = (await cell.innerText().catch(() => '')).trim();
        if (text && text !== '0' && text !== '—' && text !== '-') {
          await cell.click();
          await page.waitForTimeout(900);
          clicked++;
        }
      }
      await waitForGridRows(page, 10_000);
    },
  },
  {
    file: 'sharing-and-categories.png',
    title: 'Unified View Studio Sharing Panel & User View Categories',
    route: '/app/data-explorer?entity=MJ%3A%20AI%20Agents&viewId=33333333-7533-4000-8000-000000000001',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      await waitForGridRows(page);
      const configBtn = page
        .locator('button[title*="Configure view" i], [data-testid="configure-view-btn"], button[aria-label*="Configure" i]')
        .first();
      if (await configBtn.isVisible().catch(() => false)) {
        await configBtn.click();
        await page.waitForTimeout(1200);
        const sharingBtn = page.locator('mj-view-config-panel button:has-text("Sharing")').first();
        if (await sharingBtn.isVisible().catch(() => false)) {
          await sharingBtn.click();
          await page.waitForTimeout(1000);
          // Wait for <mj-resource-permissions> loading spinner to finish cleanly
          await page
            .locator('mj-view-sharing-panel mj-loading, mj-resource-permissions mj-loading')
            .first()
            .waitFor({ state: 'hidden', timeout: 15_000 })
            .catch(() => {});
          await page.waitForTimeout(1200);
        }
      }
    },
  },
  {
    file: 'user-view-resource.png',
    title: 'Standalone UserViewResource Tab (/resource/view/:viewId)',
    route: '/resource/view/33333333-7533-4000-8000-000000000001',
    waitForSelector: 'mj-view-workspace',
    prepare: async (page) => {
      await waitForGridRows(page);
    },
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
    timeoutMs: 35_000,
    only: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(process.cwd(), argv[++i]);
    else if (arg === '--storage-state' && argv[i + 1]) opts.storageState = resolve(process.cwd(), argv[++i]);
    else if (arg === '--profile' && argv[i + 1]) opts.profileDir = resolve(process.cwd(), argv[++i]);
    else if (arg === '--timeout-ms' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--only' && argv[i + 1]) opts.only = new Set(argv[++i].split(',').map((s) => s.trim()));
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/capture-user-views-screenshots.mjs [--url URL] [--storage-state FILE | --profile DIR] [--out DIR] [--only a.png,b.png] [--headed] [--dry-run]'
      );
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const baseUrl = opts.url.replace(/\/+$/, '');
  const targets = opts.only ? CAPTURE_TARGETS.filter((t) => opts.only.has(t.file)) : CAPTURE_TARGETS;

  if (opts.dryRun) {
    console.log(`[dry-run] Base URL: ${baseUrl}`);
    console.log(`[dry-run] Output directory: ${opts.outDir}`);
    for (const target of targets) {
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
    await page.waitForTimeout(4000);
    const bodyText = (await page.innerText('body')).trim();
    if (/sign in to continue|welcome back/i.test(bodyText) && !(await page.locator('mj-shell, mj-app-switcher').count())) {
      throw new Error(
        `MJ Explorer at ${baseUrl} requires authentication. Supply --storage-state <file> or --profile <dir> from a signed-in session (or enable MJ_DEV_AUTH_ENABLED=true locally).`
      );
    }

    for (const target of targets) {
      const targetUrl = `${baseUrl}${target.route}`;
      console.log(`Capturing ${target.file} -> ${targetUrl}`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
      await page.locator(target.waitForSelector).first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
      await page.waitForTimeout(1200);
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
