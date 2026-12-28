import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// jsdom does not resolve color-mix() or evaluate axe's contrast rule. Read the shipped
// semantic aliases from the foundation layer and blend sRGB channels as the widget does.
export function ThemeColor(theme: string): (name: string) => number[] {
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync(resolve(import.meta.dirname, '../../../../primitives-core/styles/tokens.css'), 'utf8');
  document.head.appendChild(sheet);
  const foundation = sheet.sheet!.cssRules[0] as CSSGroupingRule;
  const rules = Array.from(foundation.cssRules).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
  const light = rules.find(rule => rule.selectorText === ':root')!.style;
  const dark = rules.find(rule => rule.selectorText === '[data-theme="dark"]')!.style;
  sheet.remove();
  return (name) => {
    const reference = (theme === 'dark' && dark.getPropertyValue(name)) || light.getPropertyValue(name);
    const primitive = reference.match(/var\((--mj-[\w-]+)\)/)![1]!;
    const hex = light.getPropertyValue(primitive).trim().slice(1);
    return [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16));
  };
}

export function Contrast(foreground: number[], background: number[]): number {
  const luminance = (channels: number[]): number => {
    const linear = channels.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
