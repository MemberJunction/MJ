/**
 * ════════════════════════════════════════════════════════════════════════════
 *  MJ Pages — server-side rendering against a running MJAPI
 * ════════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS COVERS (public, pre-auth — no signed-in profile needed):
 *   • A published page renders 200 at `${PW_API_URL}/pages/<slug>` with zero console errors,
 *     zero page errors, and zero CSP violations.
 *   • The `Content-Security-Policy` nonce matches every inline <style>/<script> nonce and
 *     rotates on every request.
 *   • BrandKit `--mj-page-*` custom properties are compiled onto :root.
 *   • Every lazy `<mj-page-island>` reaches `data-island-state="hydrated"` on intersection with real
 *     interactive DOM (form inputs + submit, checkout CTA, widget disclosure controls, and a custom
 *     element that actually UPGRADED and rendered content — or the block's visible fallback text;
 *     an empty, never-upgraded element fails) and no `.mjp-island-fallback` left behind; no raw
 *     Markdown in visible text. Source-less custom elements named in PW_PAGES_TEST_ELEMENTS
 *     (default `x-countdown`) are defined before page scripts run, as a host site's bundle would.
 *   • Optional: a split-tested page serves BOTH arms correctly to fresh visitors when
 *     PW_PAGES_SPLIT_SLUG + PW_PAGES_CONTROL_TEXT are set: control visitors get the control copy and
 *     `data-variant-key` = PW_PAGES_CONTROL_KEY (default `A`) — H4 stamps the control key even with
 *     no override — and treatment visitors get PW_PAGES_TREATMENT_TEXT (optional) with key
 *     PW_PAGES_TREATMENT_KEY (default `B`) and never a flash of control copy. Attribution is
 *     REQUIRED (PW_PAGES_CONSENT_COOKIE, e.g. `mj_consent=all`, must be set or the test is skipped
 *     with that reason): every visit must render the consented `<mj-pages-beacon>`, show a visible
 *     known CTA (PW_PAGES_CTA_SELECTOR, default `[data-mj-cta][href^="#"]`), and clicking it must
 *     emit at least one beacon whose VariantKey / VariantID / SplitTestID are non-empty and match
 *     that arm's stamped attribution — for BOTH control and treatment. An emitted `{}` fails.
 *
 * The same assertions run offline (ephemeral router + in-memory world, no MJAPI) in
 * packages/MJServer/src/__tests__/pages/PagesPlaywrightRender.e2e.mjs.
 *
 * PREREQUISITES (NOT started by these tests):
 *   • MJAPI running (default http://localhost:4001 — override PW_API_URL).
 *   • A published MJ Page; set PW_PAGES_SLUG to its slug (the spec is skipped otherwise).
 *
 * RUN:
 *   PW_PAGES_SLUG=spring-gala npx playwright test --config e2e/playwright.config.ts e2e/specs/pages-ssr-render.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';

const API_URL = (process.env.PW_API_URL ?? 'http://localhost:4001').replace(/\/+$/, '');
const SLUG = process.env.PW_PAGES_SLUG ?? '';
const SPLIT_SLUG = process.env.PW_PAGES_SPLIT_SLUG ?? '';
const CONTROL_TEXT = process.env.PW_PAGES_CONTROL_TEXT ?? '';
const TREATMENT_TEXT = process.env.PW_PAGES_TREATMENT_TEXT ?? '';
const CONTROL_KEY = process.env.PW_PAGES_CONTROL_KEY ?? 'A';
const TREATMENT_KEY = process.env.PW_PAGES_TREATMENT_KEY ?? 'B';
/** `name=value` consent cookie that makes the page emit its analytics beacon (e.g. `mj_consent=all`). */
const CONSENT_COOKIE = process.env.PW_PAGES_CONSENT_COOKIE ?? '';
/** The known in-page CTA every split-arm visit must show and click to emit an attributed beacon. */
const CTA_SELECTOR = process.env.PW_PAGES_CTA_SELECTOR ?? '[data-mj-cta][href^="#"]';
/** Source-less custom-island tags the test defines (a host site's bundle would) so they really upgrade. */
const TEST_ELEMENTS = (process.env.PW_PAGES_TEST_ELEMENTS ?? 'x-countdown').split(',').map((t) => t.trim()).filter((t) => /^[a-z][a-z0-9]*-[a-z0-9-]*$/.test(t));
/**
 * Fresh visitors sampled before giving up on observing both split arms. With a 50/50 allocation the
 * chance of never seeing one arm in 24 independent assignments is 2 × 0.5^24 ≈ 1.2e-7.
 */
const MAX_ARM_SAMPLES = 24;
/** A desktop browser UA: headless Chromium's default UA is treated as a bot (served control, not assigned). */
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

test.use({ userAgent: BROWSER_UA });

declare global {
  interface Window {
    __mjReportCsp(violation: string): void;
    __sawControl: boolean;
    __sawTreatment: boolean;
  }
}

interface PageProblems {
  ConsoleErrors: string[];
  PageErrors: string[];
  CspViolations: string[];
}

async function monitor(page: Page): Promise<PageProblems> {
  const problems: PageProblems = { ConsoleErrors: [], PageErrors: [], CspViolations: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.ConsoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => problems.PageErrors.push(err.message));
  await page.exposeFunction('__mjReportCsp', (violation: string) => problems.CspViolations.push(violation));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__mjReportCsp(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  await page.addInitScript((tags: string[]) => {
    for (const tag of tags) {
      if (customElements.get(tag)) continue;
      customElements.define(tag, class extends HTMLElement {
        connectedCallback(): void {
          const out = document.createElement('p');
          out.className = 'pw-upgraded';
          out.textContent = `${tag} upgraded`;
          this.appendChild(out);
        }
      });
    }
  }, TEST_ELEMENTS);
  return problems;
}

/**
 * A custom island must show REAL content: an element that upgraded and rendered something, or the
 * block's non-empty fallback text. An empty, never-upgraded element fails.
 */
async function expectCustomIslandContent(island: Locator): Promise<void> {
  const state = await island.evaluate((el) => {
    const tag = el.getAttribute('data-island-component');
    const node = tag ? el.querySelector(tag) : null;
    const slot = el.querySelector('.mjp-island-slot');
    return {
      Tag: tag,
      Mounted: node !== null,
      Upgrade: node?.getAttribute('data-upgrade-state') ?? null,
      Defined: tag ? customElements.get(tag) !== undefined : false,
      Content: (node?.textContent ?? '').trim().length > 0 || (node?.childElementCount ?? 0) > 0 || (node?.shadowRoot?.childElementCount ?? 0) > 0,
      SlotText: (slot?.textContent ?? '').trim(),
    };
  });
  if (state.Tag) {
    expect(state.Mounted, `custom element <${state.Tag}> mounted`).toBe(true);
    const upgraded = state.Defined && state.Upgrade === 'upgraded' && state.Content;
    expect(upgraded || state.SlotText.length > 0, `<${state.Tag}> upgraded with content or shows fallback text (upgrade=${state.Upgrade})`).toBe(true);
  } else {
    expect(state.SlotText.length, 'source-less custom island shows its fallback text').toBeGreaterThan(0);
  }
}

/**
 * Asserts the hydrated island holds real interactive DOM for its kind. Islands whose `data-island-src`
 * module owns rendering (via `mount`/`hydrate`) only have to be non-empty.
 */
async function expectInteractiveIsland(island: Locator): Promise<void> {
  const kind = await island.getAttribute('data-island-kind');
  if (await island.getAttribute('data-island-src')) {
    expect(await island.evaluate((el) => el.childElementCount)).toBeGreaterThan(0);
    return;
  }
  switch (kind) {
    case 'form': {
      const form = island.locator('form.mjp-island-form');
      await expect(form).toHaveCount(1);
      expect(await form.locator('input, textarea').count()).toBeGreaterThan(0);
      await expect(form.locator('label[for]').first()).toBeVisible();
      await expect(form.locator('button[type="submit"]')).toBeEnabled();
      break;
    }
    case 'checkout':
      await expect(island.locator('.mjp-island-checkout[data-checkout-state="ready"] button[data-mj-checkout]')).toBeEnabled();
      break;
    case 'widget': {
      const toggle = island.locator('button[aria-controls]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(island.locator('.mjp-widget-panel')).toBeVisible();
      break;
    }
    case 'custom':
      await expectCustomIslandContent(island);
      break;
    default:
      throw new Error(`Unexpected island kind '${kind}'.`);
  }
}

function nonceFrom(csp: string | undefined): string {
  const match = /'nonce-([^']+)'/.exec(csp ?? '');
  expect(match, `CSP carries a nonce: ${csp}`).not.toBeNull();
  return match![1];
}

test.describe('MJ Pages SSR', () => {
  test.skip(!SLUG, 'Set PW_PAGES_SLUG to a published MJ Page slug to run.');

  test('renders a published page with a nonce-matched strict CSP and no errors', async ({ page }) => {
    const problems = await monitor(page);
    const response = await page.goto(`${API_URL}/pages/${SLUG}`, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    const csp = response!.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("'strict-dynamic'");
    const nonce = nonceFrom(csp);
    const html = await response!.text();
    const inline = [...html.matchAll(/<(?:style|script)[^>]*\snonce="([^"]+)"/g)].map((m) => m[1]);
    expect(inline.length).toBeGreaterThan(0);
    expect(new Set(inline)).toEqual(new Set([nonce]));

    const again = await page.request.get(`${API_URL}/pages/${SLUG}`);
    expect(nonceFrom(again.headers()['content-security-policy'])).not.toBe(nonce);

    const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mj-page-primary').trim());
    expect(primary).toMatch(/^#[0-9a-f]{6}$/);

    const islands = page.locator('mj-page-island');
    for (let i = 0; i < (await islands.count()); i++) {
      const island = islands.nth(i);
      await island.scrollIntoViewIfNeeded();
      await expect(island).toHaveAttribute('data-island-state', 'hydrated');
      await expect(island.locator('.mjp-island-fallback')).toHaveCount(0);
      await expectInteractiveIsland(island);
    }
    await expect(page.locator('.mjp-island-fallback')).toHaveCount(0);
    const text = await page.evaluate(() => document.body.innerText);
    expect(text).not.toMatch(/\*\*|##|```/);
    expect(problems).toEqual({ ConsoleErrors: [], PageErrors: [], CspViolations: [] });
  });

  test('serves both split-test arms correctly with per-arm attribution', async ({ browser }) => {
    test.skip(!SPLIT_SLUG || !CONTROL_TEXT, 'Set PW_PAGES_SPLIT_SLUG and PW_PAGES_CONTROL_TEXT to run.');
    test.skip(!CONSENT_COOKIE.includes('='), 'Set PW_PAGES_CONSENT_COOKIE (e.g. mj_consent=all): per-arm beacon attribution is required, not optional.');
    const seen = new Map<string, ArmObservation>();
    for (let i = 0; i < MAX_ARM_SAMPLES && !(seen.has(CONTROL_KEY) && seen.has(TREATMENT_KEY)); i++) {
      const observation = await visitAsFreshVisitor(browser);
      expect([CONTROL_KEY, TREATMENT_KEY], `assigned arm '${observation.Key}' is one of the configured arms`).toContain(observation.Key);
      if (observation.Key === CONTROL_KEY) expectControlArm(observation);
      else expectTreatmentArm(observation);
      if (!seen.has(observation.Key)) seen.set(observation.Key, observation);
    }
    expect([...seen.keys()].sort(), `both arms observed within ${MAX_ARM_SAMPLES} fresh visitors`).toEqual([CONTROL_KEY, TREATMENT_KEY].sort());
    const control = seen.get(CONTROL_KEY)!.Beacon;
    const treatment = seen.get(TREATMENT_KEY)!.Beacon;
    expect(control.SplitTestID, 'both arms attribute to the same split test').toBe(treatment.SplitTestID);
    expect(control.VariantID, 'arms attribute to distinct variants').not.toBe(treatment.VariantID);
  });
});

/** Attribution fields carried by one emitted beacon payload (null when the payload omitted them). */
interface EmittedBeacon {
  EventType: string | null;
  VariantKey: string | null;
  VariantID: string | null;
  SplitTestID: string | null;
}

interface BeaconAttribution {
  VariantKey: string | null;
  VariantID: string | null;
  SplitTestID: string | null;
  /** Every beacon payload the page POSTed after the CTA click (must be non-empty). */
  Emitted: EmittedBeacon[];
}

interface ArmObservation {
  Key: string;
  Html: string;
  CacheControl: string | undefined;
  SawControl: boolean;
  SawTreatment: boolean;
  /** Always present: a missing beacon element / CTA / emission fails inside readBeaconAttribution. */
  Beacon: BeaconAttribution;
}

/** One brand-new visitor (fresh context = no visitor/assignment cookies) loading the split page. */
async function visitAsFreshVisitor(browser: Browser): Promise<ArmObservation> {
  const context = await browser.newContext({ userAgent: BROWSER_UA });
  try {
    if (CONSENT_COOKIE.includes('=')) {
      const [name, ...rest] = CONSENT_COOKIE.split('=');
      await context.addCookies([{ name: name.trim(), value: rest.join('=').trim(), url: API_URL }]);
    }
    const page = await context.newPage();
    await page.addInitScript(([control, treatment]: string[]) => {
      window.__sawControl = false;
      window.__sawTreatment = false;
      new MutationObserver(() => {
        const text = document.documentElement.textContent ?? '';
        if (text.includes(control)) window.__sawControl = true;
        if (treatment && text.includes(treatment)) window.__sawTreatment = true;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    }, [CONTROL_TEXT, TREATMENT_TEXT]);
    const response = await page.goto(`${API_URL}/pages/${SPLIT_SLUG}`, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    const html = await response!.text();
    const key = await page.evaluate(() => document.body.dataset['variantKey'] ?? '');
    const flags = await page.evaluate(() => ({ SawControl: window.__sawControl, SawTreatment: window.__sawTreatment }));
    return { Key: key, Html: html, CacheControl: response!.headers()['cache-control'], ...flags, Beacon: await readBeaconAttribution(page) };
  } finally {
    await context.close();
  }
}

/** Parses an emitted beacon body; an absent or empty body yields all-null fields (which then fail attribution). */
function parseBeaconPayload(body: string | null): EmittedBeacon {
  const parsed = JSON.parse(body && body.length > 0 ? body : '{}') as Partial<Record<keyof EmittedBeacon, string | null>>;
  return { EventType: parsed.EventType ?? null, VariantKey: parsed.VariantKey ?? null, VariantID: parsed.VariantID ?? null, SplitTestID: parsed.SplitTestID ?? null };
}

/**
 * Reads the consented beacon's attributes, then clicks the known CTA and captures every beacon the
 * page emits. The beacon element, a visible CTA, and at least one emitted payload are all REQUIRED.
 */
async function readBeaconAttribution(page: Page): Promise<BeaconAttribution> {
  const attrs = await page.evaluate(() => {
    const el = document.querySelector('mj-pages-beacon[data-endpoint]');
    if (!(el instanceof HTMLElement)) return null;
    return { Endpoint: el.dataset['endpoint'] ?? '', VariantKey: el.dataset['variantKey'] ?? null, VariantID: el.dataset['variantId'] ?? null, SplitTestID: el.dataset['splitTestId'] ?? null };
  });
  expect(attrs, 'consented visitor receives the <mj-pages-beacon> element').not.toBeNull();
  const endpointPath = new URL(attrs!.Endpoint, API_URL).pathname;
  const beaconPayloads: EmittedBeacon[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === endpointPath) beaconPayloads.push(parseBeaconPayload(r.postData()));
  });
  const cta = page.locator(CTA_SELECTOR).first();
  await expect(cta, `known CTA '${CTA_SELECTOR}' is visible`).toBeVisible();
  await cta.click();
  await expect.poll(() => beaconPayloads.length, { message: 'clicking the CTA emits a consented beacon' }).toBeGreaterThan(0);
  return { VariantKey: attrs!.VariantKey, VariantID: attrs!.VariantID, SplitTestID: attrs!.SplitTestID, Emitted: beaconPayloads };
}

function expectPrivate(observation: ArmObservation): void {
  expect(observation.CacheControl, 'split-tested responses are never shared-cacheable').toBe('private, no-store');
}

/** Stamped AND emitted attribution must carry this arm's non-empty VariantKey / VariantID / SplitTestID. */
function expectBeaconForArm(observation: ArmObservation): void {
  const beacon = observation.Beacon;
  expect(beacon.VariantKey, `beacon attributes arm ${observation.Key}`).toBe(observation.Key);
  expect(beacon.VariantID ?? '', 'beacon carries the assigned variant ID').not.toBe('');
  expect(beacon.SplitTestID ?? '', 'beacon carries the split test ID').not.toBe('');
  expect(beacon.Emitted.length, 'at least one beacon was emitted').toBeGreaterThan(0);
  expect(beacon.Emitted.some((p) => p.EventType === 'Page CTA'), 'the CTA click emitted a Page CTA beacon').toBe(true);
  for (const payload of beacon.Emitted) {
    expect(payload.VariantKey, `emitted beacon payload attributes arm ${observation.Key}`).toBe(observation.Key);
    expect(payload.VariantID, 'emitted beacon payload carries the stamped variant ID').toBe(beacon.VariantID);
    expect(payload.SplitTestID, 'emitted beacon payload carries the stamped split test ID').toBe(beacon.SplitTestID);
  }
}

/** Control (H4): the control key is stamped even without an override entry, and it shows control copy. */
function expectControlArm(observation: ArmObservation): void {
  expectPrivate(observation);
  expect(observation.Html, 'control visitor receives the control copy').toContain(CONTROL_TEXT);
  if (TREATMENT_TEXT) {
    expect(observation.Html, 'control visitor never receives treatment copy').not.toContain(TREATMENT_TEXT);
    expect(observation.SawTreatment).toBe(false);
  }
  expectBeaconForArm(observation);
}

/** Treatment: treatment copy on the first byte, never a flash of control copy. */
function expectTreatmentArm(observation: ArmObservation): void {
  expectPrivate(observation);
  expect(observation.Html, 'treatment visitor never receives control copy').not.toContain(CONTROL_TEXT);
  expect(observation.SawControl, 'no flash of control copy').toBe(false);
  if (TREATMENT_TEXT) expect(observation.Html, 'treatment copy on the first byte').toContain(TREATMENT_TEXT);
  expectBeaconForArm(observation);
}
