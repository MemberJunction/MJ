import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CssSelector, SelectorMatcher, TmplAstElement, TmplAstRecursiveVisitor, parseTemplate, tmplAstVisitAll,
} from '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { EXPLORER_TAB_NAVIGATION_POLICY } from '../lib/shared-tab-navigation-policy';

/**
 * Ties the live voice agent's selectors to the templates they target. The selectors live in this
 * package and the markup lives in others, so a markup change can otherwise blind the agent silently.
 * Reads source templates only: it cannot tell whether one element visually covers another.
 */
const EXPLORER = join(__dirname, '..', '..', '..');
const HEADER = 'explorer-core/src/lib/shell/components/header';
const DATA_EXPLORER = 'dashboards/src/DataExplorer';

/** Component tags that scope a selector, and the template each one renders. */
const COMPONENT_TEMPLATES: Record<string, string> = {
  'mj-app-nav': `${HEADER}/app-nav.component.html`,
  'mj-app-switcher': `${HEADER}/app-switcher.component.html`,
};
const PAGE_TEMPLATES = [
  'explorer-core/src/lib/shell/shell.component.html',
  `${DATA_EXPLORER}/data-explorer-dashboard.component.html`,
  `${DATA_EXPLORER}/components/navigation-panel/navigation-panel.component.html`,
  `${DATA_EXPLORER}/views-library/user-views-library-resource.component.html`,
];

class ElementCollector extends TmplAstRecursiveVisitor {
  public readonly Elements: TmplAstElement[] = [];
  public override visitElement(element: TmplAstElement): void {
    this.Elements.push(element);
    super.visitElement(element);
  }
}

function elementsIn(templates: string[]): TmplAstElement[] {
  return templates.flatMap((path) => {
    const { nodes, errors } = parseTemplate(readFileSync(join(EXPLORER, path), 'utf8'), path);
    expect(errors ?? []).toEqual([]);
    const collector = new ElementCollector();
    tmplAstVisitAll(collector, nodes);
    return collector.Elements;
  });
}

function matches(element: TmplAstElement, selector: string): boolean {
  const matcher = new SelectorMatcher<void>();
  matcher.addSelectables(CssSelector.parse(selector));
  const target = new CssSelector();
  target.setElement(element.name);
  for (const { name, value } of element.attributes) {
    target.addAttribute(name, value);
    if (name === 'class') value.split(/\s+/).filter(Boolean).forEach((c) => target.addClassName(c));
  }
  return matcher.match(target, null);
}

/** Elements a policy selector reaches, resolving `mj-component .descendant` to that component's template. */
function targetsOf(selector: string): TmplAstElement[] {
  const parts = selector.trim().split(/\s+/);
  const compound = parts[parts.length - 1];
  if (parts.length === 1) {
    return elementsIn(PAGE_TEMPLATES).filter((element) => matches(element, compound));
  }
  const template = COMPONENT_TEMPLATES[parts[0]];
  if (!template) {
    throw new Error(`"${selector}" is scoped to <${parts[0]}>, which has no entry in COMPONENT_TEMPLATES. Add its template path.`);
  }
  return elementsIn([template]).filter((element) => matches(element, compound));
}

const { NavigationSelector, CardSelector } = EXPLORER_TAB_NAVIGATION_POLICY;
const SELECTORS = [NavigationSelector, CardSelector].filter(Boolean).join(',').split(',');

describe('EXPLORER_TAB_NAVIGATION_POLICY', () => {
  it.each(SELECTORS)('%s matches elements that handle the click themselves', (selector) => {
    const targets = targetsOf(selector);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(target.outputs.map((output) => output.name)).toContain('click');
    }
  });

  it.each(['.rail-shortcut-item', '.rail-view-item', '.svc-open-btn', '.vlc-preview-btn', '.studio-pill'])(
    'offers every %s in Data Explorer', (selector) => {
      const elements = elementsIn(PAGE_TEMPLATES).filter((element) => matches(element, selector));
      expect(elements.length).toBeGreaterThan(0);
      for (const element of elements) {
        expect(SELECTORS.some((candidate) => !candidate.includes(' ') && matches(element, candidate))).toBe(true);
      }
    });
});
