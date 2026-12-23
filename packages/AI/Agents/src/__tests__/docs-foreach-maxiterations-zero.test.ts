import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const GUIDE_PATH = resolve(TEST_DIR, '../../docs/guide-to-iterative-operations-in-agents.md');

function readGuide(): string {
    return readFileSync(GUIDE_PATH, 'utf8');
}

function getSection(markdown: string, heading: string): string {
    const headingPattern = new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
    const match = headingPattern.exec(markdown);
    if (!match) {
        throw new Error(`Section not found: ${heading}`);
    }
    const start = match.index + match[0].length;
    const nextHeading = markdown.slice(start).search(/^#{2,3}\s+/m);
    return nextHeading === -1 ? markdown.slice(start) : markdown.slice(start, start + nextHeading);
}

describe('guide-to-iterative-operations-in-agents.md maxIterations=0 contract (#7433)', () => {
    it('documents ForEach maxIterations=0 as zero iterations rather than unlimited', () => {
        const section = getSection(readGuide(), '### ForEach Configuration');
        const maxIterRow = section.split(/\r?\n/).find(line => line.startsWith('| `maxIterations` |'));

        expect(maxIterRow).toBeDefined();
        expect(maxIterRow).not.toMatch(/0\s*=\s*unlimited|unlimited/i);
        expect(maxIterRow).toMatch(/zero iterations/i);
    });

    it('documents While maxIterations=0 as zero iterations rather than unlimited', () => {
        const section = getSection(readGuide(), '### While Configuration');
        const maxIterRow = section.split(/\r?\n/).find(line => line.startsWith('| `maxIterations` |'));

        expect(maxIterRow).toBeDefined();
        expect(maxIterRow).not.toMatch(/0\s*=\s*unlimited|unlimited/i);
        expect(maxIterRow).toMatch(/zero iterations/i);
    });

    it('documents maxIterations=0 in the MaxIterations Behavior table as zero iterations', () => {
        const section = getSection(readGuide(), '### MaxIterations Behavior');
        const zeroRow = section.split(/\r?\n/).find(line => line.startsWith('| `0` |'));

        expect(zeroRow).toBeDefined();
        expect(zeroRow).not.toMatch(/unlimited iterations/i);
        expect(zeroRow).toMatch(/zero iterations/i);
    });

    it('does not present maxIterations: 0 as unlimited in the Set Safe Limits example', () => {
        const section = getSection(readGuide(), '### 2. Set Safe Limits');

        expect(section).not.toMatch(/\/\/\s*Dangerous:\s*Unlimited/i);
        expect(section).not.toMatch(/No limit/i);
        expect(section).toMatch(/0\s+iterations/i);
    });
});
