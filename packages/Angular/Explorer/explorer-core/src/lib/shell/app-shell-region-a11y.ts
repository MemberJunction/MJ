/** Selector for chrome that an application switch can remove from the page. */
const SWAPPABLE_CHROME_SELECTOR = '.shell-header, .mobile-nav-drawer, .shell-region';

/**
 * True when focus sits in chrome that is about to be replaced. The shell then moves focus to
 * the main region, because a focused element that is destroyed drops focus to <body> and the
 * next Tab starts from the top of the page. Focus in the content is left alone.
 */
export function IsFocusInSwappableChrome(active: Element | null): boolean {
  return !!active && active.closest(SWAPPABLE_CHROME_SELECTOR) !== null;
}

const BANNER_SELECTOR = 'header, [role="banner"]';
const BANNER_BLOCKING_ANCESTORS = 'article, aside, main, nav, section';
const MAIN_SELECTOR = 'main, [role="main"]';

/** Banner landmarks inside `host`: a header only counts when no sectioning element contains it. */
function countBanners(host: Element): number {
  return Array.from(host.querySelectorAll(BANNER_SELECTOR)).filter(el => {
    if (el.getAttribute('role') === 'banner') {
      return true;
    }
    const blocker = el.closest(BANNER_BLOCKING_ANCESTORS);
    return !blocker || !host.contains(blocker);
  }).length;
}

/**
 * Checks the landmark contract of mounted regions. Returns one message per problem, empty
 * when the regions are fine. Called by the shell in dev mode only.
 */
export function FindRegionLandmarkProblems(topHost: Element | null, bottomHost: Element | null): string[] {
  const problems: string[] = [];
  if (topHost) {
    const banners = countBanners(topHost);
    if (banners !== 1) {
      problems.push(`The top region must render exactly one banner landmark; found ${banners}.`);
    }
  }
  if (bottomHost && countBanners(bottomHost) > 0) {
    problems.push('The bottom region must not render a banner landmark.');
  }
  for (const [name, host] of [['top', topHost], ['bottom', bottomHost]] as const) {
    if (host && host.querySelector(MAIN_SELECTOR)) {
      problems.push(`The ${name} region must not render a main landmark; the shell owns it.`);
    }
  }
  return problems;
}
