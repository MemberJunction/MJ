import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserInfo } from '../../MJCore/dist/index.js';
import { CreatePagesWorldProvider, CountSeededPagesWorldRecords, SeedPagesWorld } from '../world/pages-world.mjs';
import { runPagesSlice7Check, runPagesSlice7DbCheck } from './pages-slice7.check.mjs';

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

  it('DB lifecycle check requires 200 + variant HTML + persisted events + metrics, and cleans up every row it created', async () => {
    const world = CreatePagesWorldProvider({ UserInfo });
    const report = await runPagesSlice7DbCheck(world.Provider, world.User);
    assert.equal(report.passed, true);
    for (const entityName of ['MJ: Pages', 'MJ: Page Versions', 'MJ: Engagement Events', 'MJ: Split Tests', 'MJ: Split Test Variants']) {
      assert.equal(world.Provider.Rows(entityName).length, 0, `${entityName} left behind`);
    }
  });

  it('DB lifecycle check never accepts a 404 after publishing', async () => {
    const world = CreatePagesWorldProvider({ UserInfo });
    const original = world.Provider.RunView;
    // Sabotage: slug lookups find nothing, so the freshly published page answers 404.
    world.Provider.RunView = async (params, user) => (params.EntityName === 'MJ: Pages' ? { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' } : original(params, user));
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /must serve 200, got 404/);
    assert.equal(world.Provider.Rows('MJ: Pages').length, 0, 'cleanup still ran after the failure');
  });

  it('DB check cleanup unlinks the published version before deleting versions and reports failed deletes', async () => {
    const world = CreatePagesWorldProvider({ UserInfo });
    const original = world.Provider.GetEntityObject;
    world.Provider.GetEntityObject = async (name, user) => {
      const entity = await original(name, user);
      if (name === 'MJ: Split Tests') entity.Delete = async () => false;
      return entity;
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /cleanup failed: MJ: Split Tests/);
    assert.equal(world.Provider.Rows('MJ: Pages').length, 0);
    assert.equal(world.Provider.Rows('MJ: Page Versions').length, 0);
  });
});
