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
 *      disclosure, a custom element that actually UPGRADED and rendered content), no
 *      `.mjp-island-fallback` left behind, and the interactions work (checkout starts, widget
 *      opens); no raw Markdown (`**`, `##`, fences) in visible text;
 *   4b. native form submission is confirmed ONLY by a real acknowledgement: a host listener that
 *      claims `mj-page-island-submit` and calls Acknowledge() → success; a host Reject() → error
 *      with the entered values kept and Retry enabled; no handler at all → error (never a false
 *      "Thanks!"); an ActionUrl endpoint → error on HTTP 500, success on retry with a 2xx;
 *   5. `data-island-src` islands: a module exporting `mount()` hydrates through it, a module that
 *      defines the island's custom element is awaited and mounted, and a module that fails to load
 *      ends in `data-island-state="error"` with an accessible alert + Retry that recovers; a
 *      source-less custom island whose element is never defined and has no fallback text ends in
 *      `error` (never an empty "hydrated" shell), while one with fallback text shows that text;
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
      { ID: 'endpoint', Type: 'form-embed', Props: { Headline: 'Endpoint form', FormKey: 'pk_endpoint', ActionUrl: '/pages/_lab/forms' } },
      { ID: 'orphan', Type: 'custom-island', Props: { Component: 'x-lab-never-defined' } },
      { ID: 'fallback', Type: 'custom-island', Props: { Component: 'x-lab-also-undefined', FallbackText: 'Countdown starts soon' } },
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

/**
 * A real `x-countdown` implementation, defined the way a host site's own bundle would (before the
 * page scripts run), so the summit's source-less custom island must actually UPGRADE and render.
 */
function defineCountdownElement() {
  customElements.define('x-countdown', class extends HTMLElement {
    connectedCallback() {
      const target = JSON.parse(this.getAttribute('data-island-config') || '{}').Target || 'soon';
      const out = document.createElement('p');
      out.className = 'countdown-ready';
      out.textContent = 'Countdown to ' + target;
      this.appendChild(out);
    }
  });
}

const SUMMIT_FORM = 'mj-page-island[data-island-kind="form"]';

async function fillSummitForm(page) {
  await page.locator(SUMMIT_FORM).scrollIntoViewIfNeeded();
  await page.waitForSelector(`${SUMMIT_FORM}[data-island-state="hydrated"] form`, { timeout: 5000 });
  await page.fill(`${SUMMIT_FORM} input[name="Name"]`, 'Ada Harbor');
  await page.fill(`${SUMMIT_FORM} input[name="Email"]`, 'ada@example.org');
}

async function readSummitForm(page) {
  return page.evaluate((selector) => {
    const form = document.querySelector(`${selector} form`);
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.mjp-island-status');
    return {
      State: form.dataset.formState,
      Error: form.dataset.formError ?? null,
      Name: form.querySelector('input[name="Name"]').value,
      Email: form.querySelector('input[name="Email"]').value,
      InputsDisabled: [...form.querySelectorAll('input')].some((i) => i.disabled),
      ButtonEnabled: !button.disabled,
      ButtonText: button.textContent,
      StatusRole: status.getAttribute('role'),
      StatusText: status.textContent,
    };
  }, SUMMIT_FORM);
}

/** Form islands with no ActionUrl: no handler and a host rejection must never show success. */
async function verifyFormFailureModes(browser, baseURL, report) {
  const results = {};
  for (const mode of ['absent', 'rejected']) {
    const { context, page, problems } = await newMonitoredPage(browser);
    await page.addInitScript(defineCountdownElement);
    if (mode === 'rejected') {
      await page.addInitScript(() => {
        document.addEventListener('mj-page-island-submit', (event) => {
          event.preventDefault();
          setTimeout(() => event.detail.Reject('Registration service is down.'), 50);
        });
      });
    }
    let confirmations = 0;
    await page.exposeFunction('__formConfirmed', () => { confirmations += 1; });
    await page.addInitScript(() => document.addEventListener('mj-page-form-submit', () => window.__formConfirmed()));
    const response = await page.goto(`${baseURL}/pages/domain/${PAGES_WORLD.domain.Hostname}`, { waitUntil: 'load' });
    assert.equal(response.status(), 200);
    await fillSummitForm(page);
    await page.click(`${SUMMIT_FORM} button[type="submit"]`);
    await page.waitForSelector(`${SUMMIT_FORM} form[data-form-state="error"]`, { timeout: 5000 });
    const state = await readSummitForm(page);
    assert.equal(state.Error, mode === 'absent' ? 'no-handler' : 'rejected', `${mode}: error code`);
    assert.equal(state.Name, 'Ada Harbor', `${mode}: entered name preserved`);
    assert.equal(state.Email, 'ada@example.org', `${mode}: entered email preserved`);
    assert.equal(state.InputsDisabled, false, `${mode}: inputs stay editable`);
    assert.equal(state.ButtonEnabled, true, `${mode}: Retry enabled`);
    assert.equal(state.ButtonText, 'Retry');
    assert.equal(state.StatusRole, 'alert', `${mode}: visible accessible error`);
    assert.ok(!/Thanks/.test(state.StatusText), `${mode}: no false success`);
    if (mode === 'rejected') assert.equal(state.StatusText, 'Registration service is down.');
    else assert.ok(/not connected/.test(state.StatusText), 'absent handler explains nothing was sent');
    assert.equal(confirmations, 0, `${mode}: no mj-page-form-submit confirmation`);
    assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] }, `${mode}: no errors`);
    results[mode] = state;
    await context.close();
  }
  report.FormFailureModes = results;
}

async function verifySummit(browser, baseURL, report) {
  const { context, page, problems } = await newMonitoredPage(browser);
  await page.addInitScript(defineCountdownElement);
  await page.addInitScript(() => {
    // The host integration: claims the submission and acknowledges it asynchronously (as after a CRM write).
    document.addEventListener('mj-page-island-submit', (event) => {
      event.preventDefault();
      window.__hostSubmission = { ...event.detail, Acknowledge: undefined, Reject: undefined };
      setTimeout(() => event.detail.Acknowledge(), 250); // long enough to observe the pre-ack "submitting" state
    });
  });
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
    CustomUpgrade: document.querySelector('mj-page-island[data-island-kind="custom"] x-countdown')?.getAttribute('data-upgrade-state') ?? null,
    CustomContent: document.querySelector('mj-page-island[data-island-kind="custom"] x-countdown .countdown-ready')?.textContent ?? null,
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
  assert.equal(islandDom.CustomUpgrade, 'upgraded', 'custom element actually upgraded (not an empty undefined element)');
  assert.equal(islandDom.CustomContent, 'Countdown to 2027-05-01T09:00:00Z', 'upgraded custom element rendered visible content');

  const widgetToggle = page.locator('mj-page-island[data-island-kind="widget"] button[aria-controls]');
  await widgetToggle.click();
  assert.equal(await widgetToggle.getAttribute('aria-expanded'), 'true', 'widget opens');
  assert.equal(await page.locator('mj-page-island[data-island-kind="widget"] .mjp-widget-panel').isVisible(), true);

  const submitted = page.evaluate(() => new Promise((resolve) => document.addEventListener('mj-page-form-submit', (e) => resolve(e.detail), { once: true })));
  await fillSummitForm(page);
  await page.click(`${SUMMIT_FORM} button[type="submit"]`);
  assert.equal((await readSummitForm(page)).State, 'submitting', 'no success before the host acknowledges');
  const submitDetail = await submitted;
  assert.deepEqual(submitDetail, { IslandID: 'form', FormKey: 'pk_live_summit_form', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } });
  await page.waitForSelector(`${SUMMIT_FORM} form[data-form-state="submitted"]`, { timeout: 5000 });
  const hostSubmission = await page.evaluate(() => window.__hostSubmission);
  assert.equal(hostSubmission.IslandID, 'form');
  assert.equal(hostSubmission.FormKey, 'pk_live_summit_form');
  assert.deepEqual(hostSubmission.Fields, { Name: 'Ada Harbor', Email: 'ada@example.org' }, 'host received the submitted values');
  const acknowledged = await readSummitForm(page);
  assert.ok(/Thanks/.test(acknowledged.StatusText), 'form shows a confirmation only after the host acknowledged');
  assert.equal(acknowledged.InputsDisabled, true, 'acknowledged form locks');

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
  await page.locator('mj-page-island[data-island-id="fallback"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('mj-page-island[data-island-id="fallback"][data-island-state="hydrated"]', { timeout: 5000 });
  // The orphan's element is never defined and it has no fallback text: while the bounded upgrade wait
  // runs it stays "visible" (never an empty "hydrated" shell), then it fails to an accessible error.
  await page.locator('mj-page-island[data-island-id="orphan"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('mj-page-island[data-island-id="orphan"][data-island-state="visible"]', { timeout: 5000 });
  await page.waitForSelector('mj-page-island[data-island-id="orphan"][data-island-state="error"]', { timeout: 15000 });
  const state = await page.evaluate(() => ({
    Mounted: document.querySelector('mj-page-island[data-island-id="mounted"] .lab-mounted')?.textContent ?? null,
    Element: document.querySelector('mj-page-island[data-island-id="element"] x-lab-card .lab-card-button')?.textContent ?? null,
    ElementUpgrade: document.querySelector('mj-page-island[data-island-id="element"] x-lab-card')?.getAttribute('data-upgrade-state') ?? null,
    ErrorAlert: document.querySelector('mj-page-island[data-island-id="broken"] [role="alert"]')?.textContent ?? null,
    Fallbacks: document.querySelectorAll('.mjp-island-fallback').length,
    OrphanAlert: document.querySelector('mj-page-island[data-island-id="orphan"] [role="alert"]')?.textContent ?? null,
    OrphanRetry: document.querySelectorAll('mj-page-island[data-island-id="orphan"] .mjp-island-retry').length,
    FallbackText: document.querySelector('mj-page-island[data-island-id="fallback"] x-lab-also-undefined .mjp-island-slot')?.textContent ?? null,
  }));
  assert.ok(/unavailable/.test(state.OrphanAlert ?? ''), 'un-upgradable custom island shows an accessible error');
  assert.equal(state.OrphanRetry, 1, 'un-upgradable custom island offers Retry');
  assert.equal(state.FallbackText, 'Countdown starts soon', 'custom island with fallback text shows it while the element is undefined');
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
  const endpoint = await verifyEndpointForm(page, problems);
  assert.deepEqual(problems, { ConsoleErrors: [], PageErrors: [], CspViolations: [] }, 'src islands load under the strict nonce CSP');
  report.SrcIslands = { ...state, Retried: true, BrokenRequests: brokenRequests, Endpoint: endpoint, Problems: problems };
  await context.close();
}

/** ActionUrl form: an HTTP 500 keeps values + Retry; the retried POST's 2xx is what confirms. */
async function verifyEndpointForm(page, problems) {
  const island = 'mj-page-island[data-island-id="endpoint"]';
  const posts = [];
  await page.route('**/pages/_lab/forms', (route) => {
    posts.push(JSON.parse(route.request().postData() ?? '{}'));
    return route.fulfill(posts.length === 1 ? { status: 500, body: 'down' } : { status: 201, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.locator(island).scrollIntoViewIfNeeded();
  await page.waitForSelector(`${island}[data-island-state="hydrated"] form`, { timeout: 5000 });
  await page.fill(`${island} input[name="Name"]`, 'Grace Pier');
  await page.fill(`${island} input[name="Email"]`, 'grace@example.org');
  await page.click(`${island} button[type="submit"]`);
  await page.waitForSelector(`${island} form[data-form-state="error"][data-form-error="http"]`, { timeout: 5000 });
  const failed = await page.evaluate((sel) => ({
    Name: document.querySelector(`${sel} input[name="Name"]`).value,
    Status: document.querySelector(`${sel} .mjp-island-status`).textContent,
    Retry: document.querySelector(`${sel} button[type="submit"]`).textContent,
  }), island);
  assert.equal(failed.Name, 'Grace Pier', 'HTTP failure keeps entered values');
  assert.ok(!/Thanks/.test(failed.Status), 'HTTP failure never shows success');
  assert.equal(failed.Retry, 'Retry');
  await page.click(`${island} button[type="submit"]`);
  await page.waitForSelector(`${island} form[data-form-state="submitted"]`, { timeout: 5000 });
  assert.equal(posts.length, 2, 'retry re-posts to the endpoint');
  assert.deepEqual(posts[1].Fields, { Name: 'Grace Pier', Email: 'grace@example.org' });
  // Chromium logs the intentional 500 as a resource-load console error; it is the scenario under test.
  problems.ConsoleErrors = problems.ConsoleErrors.filter((m) => !/status of 500/.test(m));
  return { Posts: posts.length, FailedThenRetried: true };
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
    await verifyFormFailureModes(browser, server.baseURL, report);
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
