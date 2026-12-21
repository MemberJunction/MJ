import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('shell template: per-app shell layout structure', () => {
  const html = readFileSync(fileURLToPath(new URL('./shell.component.html', import.meta.url)), 'utf8');

  it('keeps the skip link ahead of the top region', () => {
    const skipLink = html.indexOf('class="mj-skip-link"');
    const topRegionIf = html.indexOf('@if (TopRegionType)');
    const topRegionDiv = html.indexOf('shell-region-top');

    expect(skipLink).toBeGreaterThanOrEqual(0);
    expect(topRegionIf).toBeGreaterThan(skipLink);
    expect(topRegionDiv).toBeGreaterThan(topRegionIf);
  });

  it('gates the stock header, search popup, and mobile drawer inside the @else branch before main content', () => {
    const topRegionIf = html.indexOf('@if (TopRegionType)');
    const elseBranch = html.indexOf('@else {', topRegionIf);
    const stockHeader = html.indexOf('<header class="shell-header">');
    const searchPopup = html.indexOf('class="search-popup"');
    const mobileDrawer = html.indexOf('class="mobile-nav-drawer"');
    const mainComment = html.indexOf('<!-- Main Content:');

    expect(topRegionIf).toBeGreaterThanOrEqual(0);
    expect(elseBranch).toBeGreaterThan(topRegionIf);
    expect(stockHeader).toBeGreaterThan(elseBranch);
    expect(searchPopup).toBeGreaterThan(stockHeader);
    expect(mobileDrawer).toBeGreaterThan(searchPopup);
    expect(mainComment).toBeGreaterThan(mobileDrawer);
  });

  it('keeps mj-tab-container intact with id="mj-main-content" and role="main"', () => {
    const tabContainerMatch = html.match(/<mj-tab-container[\s\S]*?>/);
    expect(tabContainerMatch).not.toBeNull();
    const tag = tabContainerMatch![0];
    expect(tag).toContain('id="mj-main-content"');
    expect(tag).toContain('role="main"');
    expect(tag).toContain('tabindex="-1"');
  });

  it('places the bottom region after mj-tab-container and before the loading state', () => {
    const tabContainer = html.indexOf('<mj-tab-container');
    const bottomRegion = html.indexOf('shell-region-bottom');
    const loadingState = html.indexOf('<!-- Loading State -->');

    expect(tabContainer).toBeGreaterThanOrEqual(0);
    expect(bottomRegion).toBeGreaterThan(tabContainer);
    expect(loadingState).toBeGreaterThan(bottomRegion);
  });
});
