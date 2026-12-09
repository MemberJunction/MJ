import { afterEach, describe, expect, it } from 'vitest';
import { FindRegionLandmarkProblems, IsFocusInSwappableChrome } from './app-shell-region-a11y';

describe('app-shell-region-a11y (DOM)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('IsFocusInSwappableChrome', () => {
    it('returns true for elements inside .shell-header, .mobile-nav-drawer, and .shell-region', () => {
      document.body.innerHTML = `
        <header class="shell-header"><button id="hdr-btn">Switch</button></header>
        <div class="mobile-nav-drawer"><button id="drawer-btn">Close</button></div>
        <div class="shell-region shell-region-top"><button id="region-btn">Nav</button></div>
        <div id="mj-main-content" role="main"><button id="content-btn">Content</button></div>
      `;

      expect(IsFocusInSwappableChrome(document.getElementById('hdr-btn'))).toBe(true);
      expect(IsFocusInSwappableChrome(document.getElementById('drawer-btn'))).toBe(true);
      expect(IsFocusInSwappableChrome(document.getElementById('region-btn'))).toBe(true);
      expect(IsFocusInSwappableChrome(document.getElementById('content-btn'))).toBe(false);
      expect(IsFocusInSwappableChrome(null)).toBe(false);
    });
  });

  describe('FindRegionLandmarkProblems', () => {
    it('reports no problems for a top region with one header and a bottom region with a nav', () => {
      document.body.innerHTML = `
        <div id="top"><header><nav aria-label="Primary"></nav></header></div>
        <div id="bottom"><nav aria-label="Tabs"></nav></div>
      `;

      expect(FindRegionLandmarkProblems(document.getElementById('top'), document.getElementById('bottom'))).toEqual([]);
    });

    it('reports one problem when a top region has zero or two banner landmarks', () => {
      document.body.innerHTML = `
        <div id="top-zero"><nav aria-label="Primary"></nav></div>
        <div id="top-two"><header>One</header><div role="banner">Two</div></div>
      `;

      const zeroProblems = FindRegionLandmarkProblems(document.getElementById('top-zero'), null);
      expect(zeroProblems).toHaveLength(1);
      expect(zeroProblems[0]).toContain('found 0');

      const twoProblems = FindRegionLandmarkProblems(document.getElementById('top-two'), null);
      expect(twoProblems).toHaveLength(1);
      expect(twoProblems[0]).toContain('found 2');
    });

    it('does not count a header nested inside a section as a banner landmark', () => {
      document.body.innerHTML = `
        <div id="top-nested">
          <section><header>Card header</header></section>
        </div>
        <div id="top-valid-plus-nested">
          <header>Banner</header>
          <section><header>Card header</header></section>
        </div>
      `;

      const nestedOnly = FindRegionLandmarkProblems(document.getElementById('top-nested'), null);
      expect(nestedOnly).toHaveLength(1);
      expect(nestedOnly[0]).toContain('found 0');

      expect(FindRegionLandmarkProblems(document.getElementById('top-valid-plus-nested'), null)).toEqual([]);
    });

    it('reports a problem when the bottom region renders a banner landmark', () => {
      document.body.innerHTML = `
        <div id="bottom-banner"><header>Oops</header></div>
      `;

      const problems = FindRegionLandmarkProblems(null, document.getElementById('bottom-banner'));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('bottom region');
      expect(problems[0]).toContain('banner');
    });

    it('reports a problem when either region renders a main landmark', () => {
      document.body.innerHTML = `
        <div id="top-main"><header>Ok</header><main>Bad</main></div>
        <div id="bottom-main"><div role="main">Bad</div></div>
      `;

      const topProblems = FindRegionLandmarkProblems(document.getElementById('top-main'), null);
      expect(topProblems).toHaveLength(1);
      expect(topProblems[0]).toContain('top region');
      expect(topProblems[0]).toContain('main');

      const bottomProblems = FindRegionLandmarkProblems(null, document.getElementById('bottom-main'));
      expect(bottomProblems).toHaveLength(1);
      expect(bottomProblems[0]).toContain('bottom region');
      expect(bottomProblems[0]).toContain('main');
    });
  });
});
