import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Shared helpers for the `*.styles.dom.test.ts` stylesheet contract tests. They read the Tier 3 vocabulary
 * straight from `plans/ui-foundation/NAMING.md`, so a heading change there is fixed in this one file.
 */

/** Reads `plans/ui-foundation/NAMING.md` from the repo root. */
export function ReadNamingMd(): string {
  return readFileSync(resolve(__dirname, '../../../../../../plans/ui-foundation/NAMING.md'), 'utf8');
}

/**
 * Extracts only the Tier 3 Property Vocabulary markdown table's first column ("Word") from NAMING.md,
 * ignoring column 3 rationales and prose elsewhere in the file (which mention forbidden words such
 * as `fill` and `btn` in backticks).
 */
export function ParseTier3PropertyWords(namingMd: string): Set<string> {
  const startMarker = 'Property vocabulary. Fixed list;';
  const endMarker = '\nWorked examples,';
  const startIdx = namingMd.indexOf(startMarker);
  const endIdx = namingMd.indexOf(endMarker, startIdx);
  if (startIdx === -1 || endIdx === -1) {
    throw new Error('Could not locate Tier 3 Property vocabulary table in NAMING.md');
  }

  const section = namingMd.slice(startIdx, endIdx);
  const words = new Set<string>();
  for (const line of section.split('\n')) {
    const rowMatch = /^\|([^|]+)\|/.exec(line.trim());
    if (!rowMatch) {
      continue;
    }
    const firstCol = rowMatch[1].trim();
    if (firstCol === 'Word' || /^-+$/.test(firstCol)) {
      continue;
    }
    for (const tokenMatch of firstCol.matchAll(/`([a-z-]+)`/g)) {
      words.add(tokenMatch[1]);
    }
  }
  return words;
}

/** Extracts the declaration block body for an exact top-level selector inside CSS text. */
export function ExtractRuleBody(source: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(source);
  return match ? match[1] : null;
}
