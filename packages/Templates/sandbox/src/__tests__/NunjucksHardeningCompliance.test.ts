import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

function findTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__' || entry.name === 'generated') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('NunjucksHardeningCompliance', () => {
  it('requires every non-test file constructing new nunjucks.Environment(...) to call HardenNunjucksRuntime()', () => {
    const packagesRoot = path.resolve(__dirname, '../../../..');
    const offenders: string[] = [];
    for (const file of findTsFiles(packagesRoot)) {
      const content = fs.readFileSync(file, 'utf8');
      if (/new\s+(?:nunjucks\.)?Environment\s*\(/.test(content) && !content.includes('HardenNunjucksRuntime')) {
        offenders.push(path.relative(packagesRoot, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
