import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserInfo } from '../../MJCore/dist/index.js';
import { CreatePagesWorldProvider, CountSeededPagesWorldRecords, SeedPagesWorld } from '../world/pages-world.mjs';
import { runPagesSlice7Check } from './pages-slice7.check.mjs';

describe('MJ Pages (Slice 7) Cross-Stack Integration Suite', () => {
  it('seeds a realistic world', () => {
    const world = CreatePagesWorldProvider({ UserInfo });
    SeedPagesWorld(world.Provider);
    assert.ok(CountSeededPagesWorldRecords(world.Provider) >= 6);
  });

  it('runs create → clone variant → publish (BrandKit pin) → domain SSR → flicker-free split → beacon → metrics', async () => {
    const report = await runPagesSlice7Check(CreatePagesWorldProvider({ UserInfo }));
    assert.equal(report.passed, true);
    assert.equal(report.assertionsPassed, 6);
  });
});
