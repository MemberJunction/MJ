// Load the JIT compiler BEFORE any Angular library evaluates: npm-published Angular
// packages ship partial declarations whose static initializers need the compiler facade.
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import * as publicApi from '../public-api';
import { MJExplorerAppModule, MJExplorerAppComponent } from '../public-api';

/**
 * Entry-point smoke test: importing the public entry must succeed (catches
 * broken exports / import-graph breakage) and the load-bearing symbols the
 * package exists to provide must be real constructors.
 */
describe('@memberjunction/ng-explorer-app', () => {
  it('exposes a non-empty public export surface', () => {
    expect(Object.keys(publicApi).length).toBeGreaterThan(0);
  });

  it('exports its load-bearing classes as constructors', () => {
    expect(MJExplorerAppModule).toBeTypeOf('function');
    expect(MJExplorerAppComponent).toBeTypeOf('function');
  });
});

/**
 * Login-surface contract: the sign-in page is themable end to end through the
 * --mj-login-* token group (see packages/Angular/Generic/shared/THEMING.md), so its
 * stylesheet must stay expressed in tokens and its copy must stay host-bindable.
 * These read the shipped sources, because the regressions they guard against —
 * a hardcoded color, a primitive token, copy welded into the template — compile
 * clean and render fine on the default brand; they only break white-labelling.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const componentCss = readFileSync(fileURLToPath(new URL('../lib/explorer-app.component.css', import.meta.url)), 'utf8');
const componentHtml = readFileSync(fileURLToPath(new URL('../lib/explorer-app.component.html', import.meta.url)), 'utf8');
const componentTs = readFileSync(fileURLToPath(new URL('../lib/explorer-app.component.ts', import.meta.url)), 'utf8');

describe('login surface theming contract', () => {
  it('references no primitive tokens (they do not adapt to dark mode or theming)', () => {
    // The banner text used to pin --mj-color-neutral-0; it now reads --mj-login-banner-text.
    expect(componentCss).not.toMatch(/--mj-color-/);
  });

  it('hardcodes no colors (hex / rgb / hsl)', () => {
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
    expect(componentCss).not.toMatch(colorLiteral);
  });

  it('paints the story panel and sign-in column from the login token group', () => {
    expect(componentCss).toContain('background: var(--mj-login-banner-bg)');
    expect(componentCss).toContain('color: var(--mj-login-banner-text)');
    expect(componentCss).toContain('color: var(--mj-login-banner-text-secondary)');
    expect(componentCss).toContain('var(--mj-login-panel-bg');
    expect(componentCss).toContain('var(--mj-login-banner-logo');
  });

  it('paints the configured cards from the login token group, both surfaces', () => {
    expect(componentCss).toContain('var(--mj-login-card-bg)');
    expect(componentCss).toContain('var(--mj-login-banner-card-bg)');
    expect(componentCss).toContain('var(--mj-login-centered-card-width');
  });

  it('binds the banner copy and logo label to host inputs instead of hardcoding them', () => {
    expect(componentHtml).toContain('{{ LoginBannerTitle }}');
    expect(componentHtml).toContain('{{ LoginBannerSubtitle }}');
    expect(componentHtml).toContain('[attr.aria-label]="LoginBannerLogoLabel || null"');
  });

  it('treats an empty logo label as decorative rather than an unnamed image', () => {
    // role="img" with no accessible name is worse than no role: a screen reader announces an image
    // and can say nothing about it. A deployment that leaves the label blank is saying the logo is
    // decoration and the title carries the brand, so honour that instead of emitting a nameless role.
    expect(componentHtml).toContain(`[attr.role]="LoginBannerLogoLabel ? 'img' : null"`);
    expect(componentHtml).toContain(`[attr.aria-hidden]="LoginBannerLogoLabel ? null : 'true'"`);
    // The defaults live on the component as input initializers, not in the template.
    expect(componentHtml).not.toContain('Welcome back');
    expect(componentHtml).not.toContain('Sign in to continue');
  });
});

/**
 * Composition contract: the screen must stay rearrangeable and extensible from outside.
 * Each assertion pins a property a host depends on and that a refactor could silently drop —
 * a slot stops being consulted, a region disappears from a layout, or a card link loses the
 * tab-nap protection that makes external links safe to configure.
 */
describe('login surface composition contract', () => {
  const SLOTS = ['bannerContent', 'bannerFooter', 'panelHeader', 'panelFooter'];

  it('consults every declared slot, and renders a default when one is unfilled', () => {
    for (const slot of SLOTS) {
      expect(componentHtml).toContain(`LoginSlotTemplate('${slot}')`);
    }
    // The two replaceable regions must keep an @else — an unfilled slot renders the stock
    // content, never a hole. bannerContent falls back to the brand block; the footers to cards.
    expect(componentHtml).toMatch(/LoginSlotTemplate\('bannerContent'\)[\s\S]*?\} @else \{/);
    expect(componentHtml).toMatch(/LoginSlotTemplate\('bannerFooter'\)[\s\S]*?\} @else if \(LoginBannerCards\.length\)/);
    expect(componentHtml).toMatch(/LoginSlotTemplate\('panelFooter'\)[\s\S]*?\} @else if \(LoginPanelCards\.length\)/);
  });

  it('keeps the picker outside the slots — a host surrounds sign-in, never replaces it', () => {
    expect(componentHtml).toContain('<mj-login-picker');
    const pickerAt = componentHtml.indexOf('<mj-login-picker');
    const stackAt = componentHtml.indexOf('login-panel-stack');
    expect(stackAt).toBeGreaterThan(-1);
    expect(pickerAt).toBeGreaterThan(stackAt);
  });

  it('gives every layout a class the stylesheet actually implements', () => {
    for (const [binding, rule] of [
      ['login-wrapper--split-reverse', '.login-wrapper--split-reverse'],
      ['login-wrapper--centered', '.login-wrapper--centered'],
    ]) {
      expect(componentHtml).toContain(binding);
      expect(componentCss).toContain(rule);
    }
  });

  it('keeps the story copy visible in the centered layout', () => {
    // The ≤900px stacked rules display:none the copy; the centered layout is auto-height and
    // must win. Same specificity, so it only holds while this block stays after them.
    const centeredCopyAt = componentCss.indexOf('.login-wrapper--centered .main-banner .banner-welcome');
    const stackedCopyAt = componentCss.indexOf('.login-wrapper .main-banner .banner-welcome');
    expect(centeredCopyAt).toBeGreaterThan(stackedCopyAt);
    expect(componentCss.slice(centeredCopyAt)).toMatch(/display: block/);
  });

  it('keeps split-reverse from surviving into the stacked layout', () => {
    // Mirroring a split has no meaning once the panes stack, so the breakpoint rule must win.
    const reverseAt = componentCss.indexOf('.login-wrapper--split-reverse');
    const stackAt = componentCss.indexOf('Responsive Breakpoints');
    expect(reverseAt).toBeLessThan(stackAt);
  });

  it('draws the card focus ring on the card, not on the anchor box', () => {
    // `border-radius: inherit` here resolved to 0: the property is not inherited, and on a
    // pseudo-element `inherit` takes from the ORIGINATING element (the anchor, which has no
    // radius) rather than the positioned ancestor the overlay is sized to. The ring rendered
    // square around a rounded card. Naming the token is the fix; this pins it.
    const overlay = componentCss.slice(componentCss.indexOf('.login-wrapper .login-card__anchor::after'));
    const body = overlay.slice(overlay.indexOf('{') + 1, overlay.indexOf('}'));
    expect(body).toContain('border-radius: var(--mj-login-card-radius)');
    expect(body).not.toMatch(/border-radius:\s*inherit/);
  });

  it('keeps the card affordances alive under forced-colors', () => {
    // Under Windows High Contrast the card's fill, border token and color-mix hover tint are all
    // substituted away, so a link card would read identically to a static one without this.
    const fc = componentCss.slice(componentCss.indexOf('@media (forced-colors: active)'));
    expect(fc).toContain('border-color: CanvasText');
    expect(fc).toContain('border-color: Highlight');
  });

  it('makes a configured external card link tab-nap safe', () => {
    expect(componentHtml).toContain(`card.newTab ? 'noopener noreferrer' : null`);
    expect(componentHtml).toContain(`card.newTab ? '_blank' : null`);
  });
});

/**
 * Overflow contract. The app shell sets `html, body { overflow: hidden }`, so a login column that
 * does not scroll its own content simply loses it — and a scroller that centres with
 * `justify-content: center` strands the overflow above the scroll origin, where no amount of
 * scrolling reaches it. Both columns therefore scroll and centre with auto margins instead.
 * This regressed silently once (many configured cards, and any tenant with many identity
 * providers on a short viewport), which is why it is pinned here rather than left to review.
 */
describe('login surface overflow contract', () => {
  /**
   * Comments come out of the WHOLE sheet before any rule is located, not out of an extracted
   * body. These comments quote CSS — `html, body { overflow: hidden }` — so a brace inside one
   * truncates naive rule extraction, and the leftover prose then matches the very pattern an
   * assertion is trying to rule out. Both failure modes bit while writing this.
   */
  const css = componentCss.replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of the first rule whose selector list contains `selector`. */
  function ruleBody(selector: string): string {
    const at = css.indexOf(selector);
    if (at < 0) return '';
    const open = css.indexOf('{', at);
    const close = css.indexOf('}', open);
    return css.slice(open + 1, close);
  }

  for (const [column, child] of [
    ['.login-wrapper .main-banner', '.login-wrapper .banner-brand'],
    ['.login-wrapper .login-btn', '.login-wrapper .login-panel-stack'],
  ]) {
    it(`${column} scrolls its own content and never centres a scroller`, () => {
      const body = ruleBody(column);
      expect(body).toContain('overflow-y: auto');
      expect(body).not.toMatch(/justify-content:\s*center/);
      expect(ruleBody(child)).toContain('margin-block: auto');
    });
  }

  /** The body of the first @media block whose prelude matches `query`, brace-counted so nested
   *  rules survive. `ruleBody` above finds the FIRST match of a selector, which is the base rule —
   *  these assertions are about what the BREAKPOINTS override, so they need the block. */
  function mediaBody(query: string): string {
    const at = css.indexOf(query);
    if (at < 0) return '';
    let depth = 0;
    const open = css.indexOf('{', at);
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') {
        depth--;
        if (depth === 0) return css.slice(open + 1, i);
      }
    }
    return '';
  }

  /*
   * The regression these two exist for, because the suite above could not see it.
   *
   * `.main-banner` carries `flex: var(--mj-login-banner-flex, 1.05)`, and that shorthand sets
   * flex-basis to 0% — so the banner is sized by the grow ratio and every `height` in the stacked
   * breakpoints is dead. It stayed invisible while `.login-btn` had no overflow, because its
   * automatic minimum size was its content height. Giving that column `overflow-y: auto` dropped
   * the minimum to zero and handed the layout to the ratio: a landscape phone got a 183px banner
   * on a 390px viewport with one of three sign-in rows reachable. The contract test right above
   * asserts the overflow declaration EXISTS, which is exactly why it passed throughout.
   */
  it('the stacked banner is sized by its height rule, not by a grow ratio', () => {
    const stacked = mediaBody('@media (max-width: 900px) {');
    expect(stacked).toMatch(/\.main-banner\s*\{[^}]*flex:\s*0 0 auto/);
    expect(stacked).toMatch(/\.main-banner\s*\{[^}]*height:\s*\d+dvh/);
  });

  it('the short-screen copy-hide is width-scoped, so a wide short window keeps its copy', () => {
    // Unscoped, this hid the welcome copy at 1280x470 in the split layout — a 470px column with
    // room for it. Short AND narrow is the case that needs the room; short alone is not.
    expect(mediaBody('@media (max-height: 480px) {')).not.toContain('banner-welcome');
    expect(mediaBody('@media (max-width: 900px) and (max-height: 480px) {')).toContain('banner-welcome');
  });

  it('the centered layout scrolls at the wrapper, not in the columns it stacks', () => {
    const wrapper = ruleBody('.login-wrapper--centered {');
    expect(wrapper).toContain('overflow-y: auto');
    expect(wrapper).not.toMatch(/justify-content:\s*center/);
    expect(ruleBody('.login-wrapper--centered .main-banner')).toContain('margin-top: auto');
    expect(ruleBody('.login-wrapper--centered .login-btn')).toContain('margin-bottom: auto');
  });
});

/**
 * First-paint brand overlay: the org brand's persisted CSS must be re-injected before the login
 * screen or the shell's loading screen paints. The only code that runs that early is this
 * component's constructor, so it must call the theme service's restore. Pinned on the source,
 * like the login contract above: the component takes ~20 injected services and no harness
 * here builds it with DI.
 */
describe('first-paint brand overlay restore', () => {
  it('the constructor restores the persisted org brand overlay before anything renders', () => {
    const ctor = componentTs.slice(componentTs.indexOf('  constructor('));
    const body = ctor.slice(ctor.indexOf(') {'), ctor.indexOf('\n  }\n'));
    // A live statement, not a substring: a commented-out call would still `toContain`.
    expect(body).toMatch(/^\s*this\.themeService\.RestorePersistedBrandOverlay\(\);/m);
  });
});

describe('global stylesheet and typography contract (WS4)', () => {
  const stylesScss = readFileSync(fileURLToPath(new URL('../lib/styles.scss', import.meta.url)), 'utf8');
  const typographyScss = readFileSync(fileURLToPath(new URL('../lib/styles/_typography.scss', import.meta.url)), 'utf8');
  const pkgJson = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
    version?: string;
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };

  it('bundles Font Awesome Free 6.7.2 from explorer-app without requiring host package.json edits', () => {
    expect(pkgJson.dependencies?.['@fortawesome/fontawesome-free']).toBe('6.7.2');
    expect(pkgJson.scripts?.['copy-assets']).toContain('node_modules/@fortawesome/fontawesome-free/css/all.min.css');
    expect(pkgJson.scripts?.['copy-assets']).toContain('node_modules/@fortawesome/fontawesome-free/webfonts/*');
    expect(stylesScss).toContain("@import './styles/fontawesome/css/all.min';");
  });

  it('imports card-grid styles alongside the other ng-ui-components primitives', () => {
    expect(stylesScss).toContain("@import '@memberjunction/ng-ui-components/dist/lib/card-grid/card-grid';");
  });

  it('bundles @memberjunction/ui-primitives-core tokens.css and primitives.css under the @layer cascade', () => {
    expect(pkgJson.version).toBeTruthy();
    expect(pkgJson.dependencies?.['@memberjunction/ui-primitives-core']).toBe(pkgJson.version);
    expect(pkgJson.scripts?.['copy-assets']).toContain('node_modules/@memberjunction/ui-primitives-core/styles/tokens.css');
    expect(pkgJson.scripts?.['copy-assets']).toContain('node_modules/@memberjunction/ui-primitives-core/styles/primitives.css');
    expect(stylesScss).toContain('@layer reset, foundation, tokens, primitives, components, utilities;');
    expect(stylesScss).toContain("@import './styles/ui-primitives/tokens';");
    expect(stylesScss).toContain("@import './styles/ui-primitives/primitives';");
    const withoutNeutralShadowRgba = stylesScss.replace(/rgba\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*,[^)]+\)/g, '');
    expect(withoutNeutralShadowRgba).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  });

  it('binds headings to --mj-font-family-display with --mj-font-family fallback', () => {
    expect(typographyScss).toContain('var(--mj-font-family-display, var(--mj-font-family, "Montserrat", sans-serif))');
  });
});
