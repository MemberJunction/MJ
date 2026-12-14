import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('pnpm-lock.yaml workspace importers', () => {
  const lock = readFileSync(resolve(__dirname, '../../../../pnpm-lock.yaml'), 'utf8');
  it.each(['packages/SplitTests:', 'packages/SplitTestsClient:'])('records importer %s', (importer) => {
    expect(lock).toContain(`\n  ${importer}\n`);
  });
});
