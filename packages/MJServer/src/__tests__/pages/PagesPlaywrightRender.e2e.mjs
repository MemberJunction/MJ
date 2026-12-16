#!/usr/bin/env node
/**
 * Headless Chromium verification of MJ Pages SSR (Slice 7).
 *
 * Boots an ephemeral `PagesEdgeRouter` HTTP server over the in-memory Pages world (no database, no
 * running MJAPI) and drives real Chromium through it, asserting:
 *   1. 200 OK, zero console errors, zero page errors, zero CSP violations;
 *   2. the per-request CSP nonce matches every inline <style>/<script> nonce and rotates per request;
 *   3. BrandKit `--mj-page-*` custom properties compute to the pinned palette/typography;
 *   4. lazy web-component islands are defined and hydrate on intersection, with no raw Markdown
 *      (`**`, `##`, fences) in visible text;
 *   5. a split-tested page renders treatment B on the first byte — the control copy never
 *      appears in the HTML or in the DOM at any point (MutationObserver from document start).
 *
 * Run (after building PublicPagesCore + MJServer):
 *   node packages/MJServer/src/__tests__/pages/PagesPlaywrightRender.e2e.mjs
 * Requires the repo's installed `@playwright/test` (1.58.x) and its Chromium build.
 */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { UserInfo } from '../../../../MJCore/dist/index.js';
import { DefaultPagesVisitorResolver } from '../../../dist/pages/index.js';
import {
  BuildSummitSpec,
  CreatePagesWorldProvider,
  CreateTreatmentAssigner,
  PAGES_WORLD,
  PagesWorldBrandResolver,
  SeedPagesWorld,
} from '../../../../IntegrationTests/world/pages-world.mjs';
import { StartPagesServer } from '../../../../IntegrationTests/checks/pages-slice7.check.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function seedSummit(provider) {
  const domain = provider.Rows('MJ: Page Domains')[0];
  const page = provider.Insert('MJ: Pages', {
    Name: 'Harbor Summit 2027', Slug: 'summit', Status: 'Published', PageKind: 'Event', PageGoal: 'Form Submit', RobotsPolicy: 'Index, Follow',
    PageDomainID: domain.ID, ParentPageID: null, BrandID: null, BrandKitID: null, SplitTestID: null, Configuration: JSON.stringify({ EnableBeacon: true }),
  });
  const version = provider.Insert('MJ: Page Versions', {
    PageID: page.ID, VersionNumber: 1, Status: 'Published', Title: 'Harbor Summit 2027', MetaDescription: 'Three days of harbor learning.',
    SpecJSON: JSON.stringify(BuildSummitSpec()), Configuration: null, PinnedBrandKitVersionID: PAGES_WORLD.brandKitVersion.ID, PublishedAt: new Date(),
  });
  page.CurrentPublishedVersionID = version.ID;
  domain.DefaultPageID = page.ID;
}

async function newMonitoredPage(browser) {
  const context = await browser.newContext({ userAgent: BROWSER_UA, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const problems = { ConsoleErrors: [], PageErrors: [], CspViolations: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.ConsoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => problems.PageErrors.push(err.message));
  await page.exposeFunction('__reportCsp', (v) => problems.CspViolations.push(v));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => window.__reportCsp(`${e.violatedDirective} ${e.blockedURI}`));
    window.__sawControl = false;
    new MutationObserver(() => {
      if (document.documentElement.textContent.includes('Control headline')) window.__sawControl = true;
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  return { context, page, problems };
}

async function verifySummit(browser, baseURL, report) {
  const { context, page, problems } = await newMonitoredPage(browser);
  const response = await page.goto(`${baseURL}/pages/domain/${PAGES_WORLD.domain.Hostname}`, { waitUntil: 'load' });
  assert.equal(response.status(), 200, 'summit status');
  const csp = response.headers()['content-security-policy'];
  const nonce = /'nonce-([^']+)'/.exec(csp)[1];
  const html = await response.text();
  const inlineNonces = [...html.matchAll(/<(?:style|script)[^>]*\snonce="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(inlineNonces.length >= 3, 'style + JSON-LD + bootstrap script are nonce-protected');
  assert.ok(inlineNonces.every((n) => n === nonce), 'every inline nonce matches the CSP header');
  const domNonces = await page.evaluate(() => [...document.querySelectorAll('style,script')].map((el) => el.nonce));
  assert.ok(domNonces.every((n) => n === nonce), 'DOM nonces match the header');

  const tokens = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const h1 = document.querySelector('h1');
    const button = document.querySelector('.mjp-button-primary');
    return {
      Primary: root.getPropertyValue('--mj-page-primary').trim(),
      OnPrimary: root.getPropertyValue('--mj-page-on-primary').trim(),
      Accent: root.getPropertyValue('--mj-page-accent').trim(),
      OnAccent: root.getPropertyValue('--mj-page-on-accent').trim(),
      HeadingFont: root.getPropertyValue('--mj-page-font-heading').trim(),
      ButtonRadius: root.getPropertyValue('--mj-page-button-radius').trim(),
      H1Font: getComputedStyle(h1).fontFamily,
      ButtonBackground: getComputedStyle(button).backgroundColor,
    };
  });
  assert.equal(tokens.Primary, '#0b5fff');
  assert.equal(tokens.OnPrimary, '#ffffff');
  assert.equal(tokens.Accent, '#ffc94a');
  assert.equal(tokens.OnAccent, '#111111', 'light accent gets the accessible dark on-color');
  assert.ok(tokens.HeadingFont.startsWith('"Georgia"'));
  assert.equal(tokens.ButtonRadius, '999px');
  assert.ok(/Georgia/.test(tokens.H1Font));
  assert.equal(tokens.ButtonBackground, 'rgb(11, 95, 255)');

  const islandsDefined = await page.evaluate(() => Boolean(customElements.get('mj-page-island')) && Boolean(customElements.get('mj-pages-beacon')));
  assert.ok(islandsDefined, 'island custom elements defined by the nonce bootstrapper');
  await page.locator('mj-page-island[data-island-kind="form"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('mj-page-island[data-island-kind="form"][data-island-state="visible"]', { timeout: 5000 });
  await page.locator('mj-page-island[data-island-kind="custom"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('mj-page-island[data-island-kind="custom"][data-island-state="visible"]', { timeout: 5000 });
  const islandKinds = await page.evaluate(() => [...document.querySelectorAll('mj-page-island')].map((el) => `${el.dataset.islandKind}:${el.dataset.islandState}`));
  const visibleText = await page.evaluate(() => document.body.innerText);
  assert.ok(!/\*\*|##|```/.test(visibleText), 'no raw Markdown in visible text');
  assert.ok(visibleText.includes('Keynote'), 'Markdown rendered as formatted text');
  const strongCount = await page.locator('.mjp-prose strong').count();
  assert.ok(strongCount >= 1);

  const second = await page.request.get(`${baseURL}/pages/domain/${PAGES_WORLD.domain.Hostname}`, { headers: { 'user-agent': BROWSER_UA } });
  const secondNonce = /'nonce-([^']+)'/.exec(second.headers()['content-security-policy'])[1];
  assert.notEqual(secondNonce, nonce, 'nonce rotates per request');

  assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] }, 'zero console errors, page errors, or CSP violations');
  report.Summit = { Status: 200, Nonce: nonce, SecondNonce: secondNonce, InlineNonceCount: inlineNonces.length, Tokens: tokens, Islands: islandKinds, Problems: problems };
  await context.close();
}

async function verifySplit(browser, baseURL, report) {
  const { context, page, problems } = await newMonitoredPage(browser);
  const response = await page.goto(`${baseURL}/pages/join`, { waitUntil: 'load' });
  assert.equal(response.status(), 200);
  const firstByteHtml = await response.text();
  assert.ok(firstByteHtml.includes('Treatment headline: 20% off your first year'), 'treatment in first-byte HTML');
  assert.ok(!firstByteHtml.includes('Control headline'), 'control copy never sent');
  const state = await page.evaluate(() => ({ H1: document.querySelector('h1').textContent, Title: document.title, SawControl: window.__sawControl, Variant: document.body.dataset.variantKey }));
  assert.equal(state.H1, 'Treatment headline: 20% off your first year');
  assert.equal(state.Title, 'Treatment title');
  assert.equal(state.SawControl, false, 'no flash of original content');
  assert.equal(state.Variant, 'B');
  assert.equal(response.headers()['cache-control'], 'private, no-store');
  assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] });
  report.Split = { Status: 200, ...state, CacheControl: response.headers()['cache-control'], Problems: problems };
  await context.close();
}

async function main() {
  const world = CreatePagesWorldProvider({ UserInfo });
  SeedPagesWorld(world.Provider);
  seedSummit(world.Provider);
  const server = await StartPagesServer({
    CreateRequestContext: async () => ({ Provider: world.Provider, ContextUser: world.User }),
    BrandResolver: PagesWorldBrandResolver,
    SplitTestAssigner: CreateTreatmentAssigner(),
    VisitorResolver: new DefaultPagesVisitorResolver(),
    BeaconURL: '/pages/_beacon',
  });
  const browser = await chromium.launch({ headless: true });
  const report = { Browser: `chromium ${browser.version()}`, BaseURL: server.baseURL };
  try {
    await verifySummit(browser, server.baseURL, report);
    await verifySplit(browser, server.baseURL, report);
    report.Passed = true;
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error('PAGES SSR PLAYWRIGHT VERIFICATION FAILED');
  console.error(error);
  process.exit(1);
});
