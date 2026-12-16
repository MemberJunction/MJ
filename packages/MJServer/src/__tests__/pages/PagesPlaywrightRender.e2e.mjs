#!/usr/bin/env node
/**
 * Headless Chromium verification of MJ Pages SSR (Slice 7).
 *
 * Boots an ephemeral `PagesEdgeRouter` HTTP server over the in-memory Pages world (no database, no
 * running MJAPI) and drives real Chromium through it, asserting:
 *   1. 200 OK, zero console errors, zero page errors, zero CSP violations;
 *   2. the per-request CSP nonce matches every inline <style>/<script> nonce and rotates per request;
 *   3. BrandKit `--mj-page-*` custom properties compute to the pinned palette/typography;
 *   4. all four lazy islands (form, checkout, widget, custom) reach `data-island-state="hydrated"`
 *      on intersection with real interactive DOM (form inputs + submit, checkout CTA, widget
 *      disclosure, mounted custom element), no `.mjp-island-fallback` left behind, and the
 *      interactions work (form submits, checkout starts, widget opens); no raw Markdown
 *      (`**`, `##`, fences) in visible text;
 *   5. `data-island-src` islands: a module exporting `mount()` hydrates through it, a module that
 *      defines the island's custom element is awaited and mounted, and a module that fails to load
 *      ends in `data-island-state="error"` with an accessible alert + Retry that recovers;
 *   6. a split-tested page renders treatment B on the first byte — the control copy never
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

/** A page whose islands load `data-island-src` modules (served by Playwright routes in {@link verifySrcIslands}). */
function seedIslandLab(provider) {
  const page = provider.Insert('MJ: Pages', {
    Name: 'Island Lab', Slug: 'island-lab', Status: 'Published', PageKind: 'Landing', PageGoal: 'Form Submit', RobotsPolicy: 'Noindex, Follow',
    PageDomainID: null, ParentPageID: null, BrandID: null, BrandKitID: null, SplitTestID: null, Configuration: JSON.stringify({ EnableBeacon: false }),
  });
  const spec = {
    SchemaVersion: 1,
    Blocks: [
      { ID: 'mounted', Type: 'form-embed', Props: { Headline: 'Mounted form', FormKey: 'pk_mount', Src: '/islands/mount.js' } },
      { ID: 'element', Type: 'custom-island', Props: { Component: 'x-lab-card', Src: '/islands/define.js', Config: { Label: 'Lab card' } } },
      { ID: 'broken', Type: 'widget-embed', Props: { WidgetKey: 'pk_broken', Src: '/islands/broken.js' } },
    ],
  };
  const version = provider.Insert('MJ: Page Versions', {
    PageID: page.ID, VersionNumber: 1, Status: 'Published', Title: 'Island Lab', MetaDescription: null,
    SpecJSON: JSON.stringify(spec), Configuration: null, PinnedBrandKitVersionID: null, PublishedAt: new Date(),
  });
  page.CurrentPublishedVersionID = version.ID;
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
  for (const kind of ['form', 'checkout', 'widget', 'custom']) {
    await page.locator(`mj-page-island[data-island-kind="${kind}"]`).scrollIntoViewIfNeeded();
    await page.waitForSelector(`mj-page-island[data-island-kind="${kind}"][data-island-state="hydrated"]`, { timeout: 5000 });
  }
  const islandKinds = await page.evaluate(() => [...document.querySelectorAll('mj-page-island')].map((el) => `${el.dataset.islandKind}:${el.dataset.islandState}`));
  assert.deepEqual(islandKinds.sort(), ['checkout:hydrated', 'custom:hydrated', 'form:hydrated', 'widget:hydrated'], 'all four islands hydrated');
  const islandDom = await page.evaluate(() => ({
    Fallbacks: document.querySelectorAll('.mjp-island-fallback').length,
    LoadingText: [...document.querySelectorAll('mj-page-island')].some((el) => /Loading/.test(el.textContent ?? '')),
    FormKey: document.querySelector('mj-page-island[data-island-kind="form"] form.mjp-island-form')?.getAttribute('data-form-key') ?? null,
    FormInputs: [...document.querySelectorAll('mj-page-island[data-island-kind="form"] form input')].map((i) => `${i.name}:${i.type}:${i.required}`),
    FormLabels: document.querySelectorAll('mj-page-island[data-island-kind="form"] form label[for]').length,
    FormSubmit: document.querySelectorAll('mj-page-island[data-island-kind="form"] form button[type="submit"]').length,
    CheckoutKey: document.querySelector('mj-page-island[data-island-kind="checkout"] .mjp-island-checkout')?.getAttribute('data-checkout-key') ?? null,
    CheckoutButton: document.querySelectorAll('mj-page-island[data-island-kind="checkout"] button[data-mj-checkout]').length,
    WidgetToggle: document.querySelector('mj-page-island[data-island-kind="widget"] button[aria-controls]')?.getAttribute('aria-expanded') ?? null,
    WidgetPanelHidden: document.querySelector('mj-page-island[data-island-kind="widget"] .mjp-widget-panel')?.hidden ?? null,
    CustomElement: document.querySelector('mj-page-island[data-island-kind="custom"] x-countdown')?.getAttribute('data-island-config') ?? null,
  }));
  assert.equal(islandDom.Fallbacks, 0, 'zero .mjp-island-fallback left behind');
  assert.equal(islandDom.LoadingText, false, 'no permanent Loading… spinner text');
  assert.equal(islandDom.FormKey, 'pk_live_summit_form');
  assert.deepEqual(islandDom.FormInputs, ['Name:text:true', 'Email:email:true'], 'form renders labelled interactive inputs');
  assert.equal(islandDom.FormLabels, 2);
  assert.equal(islandDom.FormSubmit, 1);
  assert.equal(islandDom.CheckoutKey, 'pk_live_summit_checkout');
  assert.equal(islandDom.CheckoutButton, 1);
  assert.equal(islandDom.WidgetToggle, 'false');
  assert.equal(islandDom.WidgetPanelHidden, true);
  assert.equal(islandDom.CustomElement, JSON.stringify({ Target: '2027-05-01T09:00:00Z' }), 'custom element mounted with its config');

  const widgetToggle = page.locator('mj-page-island[data-island-kind="widget"] button[aria-controls]');
  await widgetToggle.click();
  assert.equal(await widgetToggle.getAttribute('aria-expanded'), 'true', 'widget opens');
  assert.equal(await page.locator('mj-page-island[data-island-kind="widget"] .mjp-widget-panel').isVisible(), true);

  const submitted = page.evaluate(() => new Promise((resolve) => document.addEventListener('mj-page-form-submit', (e) => resolve(e.detail), { once: true })));
  await page.fill('mj-page-island[data-island-kind="form"] input[name="Name"]', 'Ada Harbor');
  await page.fill('mj-page-island[data-island-kind="form"] input[name="Email"]', 'ada@example.org');
  await page.click('mj-page-island[data-island-kind="form"] button[type="submit"]');
  const submitDetail = await submitted;
  assert.deepEqual(submitDetail, { IslandID: 'form', FormKey: 'pk_live_summit_form', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } });
  await page.waitForSelector('mj-page-island[data-island-kind="form"] form[data-form-state="submitted"]', { timeout: 5000 });
  const formStatus = await page.locator('mj-page-island[data-island-kind="form"] .mjp-island-status').textContent();
  assert.ok(/Thanks/.test(formStatus ?? ''), 'form shows a submitted confirmation');

  const checkoutStarted = page.evaluate(() => new Promise((resolve) => document.addEventListener('mj-page-checkout-start', (e) => resolve(e.detail), { once: true })));
  await page.click('mj-page-island[data-island-kind="checkout"] button[data-mj-checkout]');
  assert.deepEqual(await checkoutStarted, { IslandID: 'checkout', CheckoutKey: 'pk_live_summit_checkout' });
  assert.equal(await page.locator('mj-page-island[data-island-kind="checkout"] .mjp-island-checkout').getAttribute('data-checkout-state'), 'started');
  const visibleText = await page.evaluate(() => document.body.innerText);
  assert.ok(!/\*\*|##|```/.test(visibleText), 'no raw Markdown in visible text');
  assert.ok(visibleText.includes('Keynote'), 'Markdown rendered as formatted text');
  const strongCount = await page.locator('.mjp-prose strong').count();
  assert.ok(strongCount >= 1);

  const second = await page.request.get(`${baseURL}/pages/domain/${PAGES_WORLD.domain.Hostname}`, { headers: { 'user-agent': BROWSER_UA } });
  const secondNonce = /'nonce-([^']+)'/.exec(second.headers()['content-security-policy'])[1];
  assert.notEqual(secondNonce, nonce, 'nonce rotates per request');

  assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] }, 'zero console errors, page errors, or CSP violations');
  report.Summit = { Status: 200, Nonce: nonce, SecondNonce: secondNonce, InlineNonceCount: inlineNonces.length, Tokens: tokens, Islands: islandKinds, IslandDom: islandDom, Problems: problems };
  await context.close();
}

const MOUNT_MODULE = `export function mount(el, ctx) {
  const p = document.createElement('p');
  p.className = 'lab-mounted';
  p.textContent = 'Mounted ' + ctx.Kind + ':' + ctx.Key;
  el.appendChild(p);
}`;
const DEFINE_MODULE = `customElements.define('x-lab-card', class extends HTMLElement {
  connectedCallback() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lab-card-button';
    b.textContent = JSON.parse(this.getAttribute('data-island-config') || '{}').Label || 'card';
    this.appendChild(b);
  }
});`;

async function verifySrcIslands(browser, baseURL, report) {
  const { context, page, problems } = await newMonitoredPage(browser);
  let brokenRequests = 0;
  await page.route('**/islands/mount.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: MOUNT_MODULE }));
  await page.route('**/islands/define.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: DEFINE_MODULE }));
  await page.route('**/islands/broken.js*', (route) => {
    brokenRequests += 1;
    return brokenRequests === 1
      ? route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export const x = ;' })
      : route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export function hydrate(el) { const s = document.createElement("span"); s.className = "lab-recovered"; s.textContent = "Recovered"; el.appendChild(s); }' });
  });
  const response = await page.goto(`${baseURL}/pages/island-lab`, { waitUntil: 'load' });
  assert.equal(response.status(), 200, 'island lab status');
  await page.waitForSelector('mj-page-island[data-island-id="mounted"][data-island-state="hydrated"]', { timeout: 5000 });
  await page.waitForSelector('mj-page-island[data-island-id="element"][data-island-state="hydrated"]', { timeout: 5000 });
  await page.waitForSelector('mj-page-island[data-island-id="broken"][data-island-state="error"]', { timeout: 5000 });
  const state = await page.evaluate(() => ({
    Mounted: document.querySelector('mj-page-island[data-island-id="mounted"] .lab-mounted')?.textContent ?? null,
    Element: document.querySelector('mj-page-island[data-island-id="element"] x-lab-card .lab-card-button')?.textContent ?? null,
    ElementUpgrade: document.querySelector('mj-page-island[data-island-id="element"] x-lab-card')?.getAttribute('data-upgrade-state') ?? null,
    ErrorAlert: document.querySelector('mj-page-island[data-island-id="broken"] [role="alert"]')?.textContent ?? null,
    Fallbacks: document.querySelectorAll('.mjp-island-fallback').length,
  }));
  assert.equal(state.Mounted, 'Mounted form:pk_mount', 'module mount() export owns the island');
  assert.equal(state.Element, 'Lab card', 'module-defined custom element awaited and mounted');
  assert.equal(state.ElementUpgrade, 'upgraded');
  assert.ok(/could not be loaded/.test(state.ErrorAlert ?? ''), 'failed module shows an accessible error');
  assert.equal(state.Fallbacks, 0);
  // The intentional syntax error in broken.js is the scenario under test; should Chromium surface
  // it as a console/page error it is removed before the zero-problem assertion.
  problems.PageErrors = problems.PageErrors.filter((m) => !/Unexpected token/.test(m));
  problems.ConsoleErrors = problems.ConsoleErrors.filter((m) => !/Unexpected token/.test(m));
  await page.click('mj-page-island[data-island-id="broken"] .mjp-island-retry');
  await page.waitForSelector('mj-page-island[data-island-id="broken"][data-island-state="hydrated"] .lab-recovered', { timeout: 5000 });
  assert.equal(brokenRequests, 2, 'retry re-requests the module with a cache-busting query');
  assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] }, 'src islands load under the strict nonce CSP');
  report.SrcIslands = { ...state, Retried: true, BrokenRequests: brokenRequests, Problems: problems };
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
  seedIslandLab(world.Provider);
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
    await verifySrcIslands(browser, server.baseURL, report);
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
