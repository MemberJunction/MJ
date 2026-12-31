// Tests for ci/back-merge.mjs — run with: node --test "ci/*.test.mjs"
// (also run in CI by .github/workflows/ci-scripts.yml, install-free)
//
// The behaviour under test is the back-merge's refusal to guess. It replaced a blind
// `-X theirs`, which was invisible only while `next` was assumed frozen for the release.
// Releases ship from a release/* prep branch cut at an earlier commit, so `next` has hours
// of merges main never saw — and `-X theirs` would silently discard all of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeManifestConflict,
  analyzeMetadataJsonConflict,
  classifyMergeConflicts,
  computeMetadataRecordChecksum,
  isMetadataJsonPath,
  findStaleVersions,
  isManifestPath,
  mergeMainIntoNext,
  refreshLockfile,
  nextPushRemote,
  LOCKFILE,
} from './back-merge.mjs';

/** Escapes every regex metacharacter so a literal string can sit inside a RegExp. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);

/**
 * Minimal simple-git stand-in. Records every call so a test can assert on what the
 * back-merge did to the working tree, not just on what it returned.
 */
function fakeGit({ branch = 'next', mergeResults = [], status = {}, blobs = {} } = {}) {
  const calls = [];
  const merges = [...mergeResults];
  return {
    calls,
    client: {
      revparse: async () => `${branch}\n`,
      fetch: async (...args) => void calls.push(['fetch', ...args]),
      merge: async (args) => {
        calls.push(['merge', ...args]);
        const outcome = merges.shift();
        if (outcome instanceof Error) throw outcome;
      },
      status: async () => ({ conflicted: [], modified: [], not_added: [], ...status }),
      raw: async (args) => {
        // `git show :<stage>:<path>` reads one side of a conflict; everything else is recorded.
        if (args[0] === 'show') {
          if (!(args[1] in blobs)) throw new Error(`fatal: path '${args[1]}' does not exist`);
          return blobs[args[1]];
        }
        calls.push(['raw', ...args]);
      },
      add: async (path) => void calls.push(['add', path]),
      commit: async (message) => void calls.push(['commit', message]),
    },
  };
}

const names = (calls) => calls.map((c) => c.join(' '));

test('classifyMergeConflicts: the lockfile is regenerable, manifests need a look, nothing else is', () => {
  assert.deepEqual(classifyMergeConflicts([]), {
    unresolvable: [],
    manifests: [],
    metadataFiles: [],
    lockfileConflicted: false,
  });
  assert.deepEqual(classifyMergeConflicts([LOCKFILE]), {
    unresolvable: [],
    manifests: [],
    metadataFiles: [],
    lockfileConflicted: true,
  });
  assert.deepEqual(classifyMergeConflicts(['packages/MJCore/src/index.ts']), {
    unresolvable: ['packages/MJCore/src/index.ts'],
    manifests: [],
    metadataFiles: [],
    lockfileConflicted: false,
  });
  assert.deepEqual(classifyMergeConflicts([LOCKFILE, 'turbo.json', 'packages/MJCore/package.json', 'metadata/inbox-channel-types/.inbox-channel-types.json']), {
    unresolvable: ['turbo.json'],
    manifests: ['packages/MJCore/package.json'],
    metadataFiles: ['metadata/inbox-channel-types/.inbox-channel-types.json'],
    lockfileConflicted: true,
  });
});

test('classifyMergeConflicts: tolerates an absent conflict list', () => {
  assert.deepEqual(classifyMergeConflicts(), {
    unresolvable: [],
    manifests: [],
    metadataFiles: [],
    lockfileConflicted: false,
  });
});

test('isManifestPath: only files named package.json', () => {
  assert.equal(isManifestPath('package.json'), true);
  assert.equal(isManifestPath('packages/MJCore/package.json'), true);
  assert.equal(isManifestPath('packages/MJCore/package.json.bak'), false);
  assert.equal(isManifestPath('packages/MJCore/my-package.json'), false);
  assert.equal(isManifestPath('metadata/prompts/.rubric-evaluator-prompt.json'), false);
});

test('mergeMainIntoNext: a clean merge needs no lockfile regeneration', async () => {
  const { client, calls } = fakeGit({ mergeResults: [null] });
  assert.deepEqual(await mergeMainIntoNext(client), {
    lockfileConflicted: false,
    manifestsResolved: [],
    metadataResolved: [],
  });
  assert.deepEqual(names(calls), ['fetch origin main', 'merge --no-edit origin/main']);
});

test('mergeMainIntoNext: refuses to run anywhere but next', async () => {
  const { client, calls } = fakeGit({ branch: 'main' });
  await assert.rejects(() => mergeMainIntoNext(client), /must run on next, but HEAD is 'main'/);
  assert.deepEqual(calls, [], 'must not fetch or merge from the wrong branch');
});

test('mergeMainIntoNext: a lockfile-only conflict resolves to a placeholder', async () => {
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS: pnpm-lock.yaml:content')],
    status: { conflicted: [LOCKFILE] },
  });

  assert.deepEqual(await mergeMainIntoNext(client), {
    lockfileConflicted: true,
    manifestsResolved: [],
    metadataResolved: [],
  });
  assert.deepEqual(names(calls), [
    'fetch origin main',
    'merge --no-edit origin/main',
    `raw checkout --ours -- ${LOCKFILE}`,
    `add ${LOCKFILE}`,
    'raw commit --no-edit',
  ]);
});

test('mergeMainIntoNext: a conflict outside the lockfile aborts rather than picking a side', async () => {
  // This is the regression the whole change exists for: under `-X theirs` this merge
  // succeeded silently with main's copy, dropping whatever landed on next after the pin.
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS: packages/MJCore/src/index.ts:content'), null],
    status: { conflicted: ['packages/MJCore/src/index.ts', LOCKFILE] },
  });

  await assert.rejects(
    () => mergeMainIntoNext(client),
    (err) => {
      assert.match(err.message, /not a lockfile, a version-only package\.json bump, or a clean 3-way metadata JSON merge/);
      assert.match(err.message, /packages\/MJCore\/src\/index\.ts/);
      assert.match(err.message, /already published/, 'must say the release itself is fine');
      return true;
    }
  );
  assert.ok(names(calls).includes('merge --abort'), 'must leave next unchanged');
});

// --- package.json conflicts -----------------------------------------------------------
// `changeset version` rewrites every internal version line on main. When next edited a
// dependency list between the release cut and the publish, the two sides overlap and git
// stops — a conflict whose main side carries nothing but "bump to X". Each fixture below is
// modelled on a back-merge that had to be finished by hand.

const OLD = '6.1.0';
const NEW = '6.2.0-edge.0';

/** A manifest as text, laid out the way `changeset version` writes it. */
function manifest(fields) {
  return JSON.stringify(fields, null, 2) + '\n';
}

/** The merge base: the package as it stood when the release was cut. */
function basePackage() {
  return {
    name: '@memberjunction/ng-core-entity-forms',
    version: OLD,
    description: 'Forms',
    dependencies: {
      '@memberjunction/core': OLD,
      '@memberjunction/core-entities': OLD,
      '@memberjunction/global': OLD,
      '@memberjunction/skyway-core': '^0.7.1',
      rxjs: '^7.8.1',
    },
    devDependencies: { '@memberjunction/unit-testing': OLD },
    peerDependencies: { '@angular/core': '21.1.3' },
  };
}

/** Main's side: base after `changeset version` moved every internal version to NEW. */
function bumped(pkg) {
  const internal = (deps) =>
    Object.fromEntries(
      Object.entries(deps).map(([k, v]) => [k, k.startsWith('@memberjunction/') && v === OLD ? NEW : v])
    );
  return {
    ...pkg,
    version: NEW,
    dependencies: internal(pkg.dependencies),
    devDependencies: internal(pkg.devDependencies),
  };
}

const PKG = 'packages/Angular/Explorer/core-entity-forms/package.json';

/** Index stages for one conflicted manifest: 1 = merge base, 2 = next, 3 = main. */
function stages(path, { base, ours, theirs }) {
  return { [`:1:${path}`]: base, [`:2:${path}`]: ours, [`:3:${path}`]: theirs };
}

test('analyzeManifestConflict: a bump-only main side resolves to next with the new version', () => {
  // next changed a third-party line next to the internal ones after the cut.
  const ours = basePackage();
  ours.dependencies.rxjs = '^7.8.2';

  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(ours),
    theirs: manifest(bumped(basePackage())),
  });

  assert.equal(verdict.resolvable, true);
  assert.equal(verdict.releaseVersion, NEW);
  assert.deepEqual(verdict.oldVersions, [OLD]);
  const expected = bumped(basePackage());
  expected.dependencies.rxjs = '^7.8.2';
  assert.equal(verdict.content, manifest(expected), "next's structure, the release's versions");
});

test('analyzeManifestConflict: an internal dependency next added after the cut is bumped too', () => {
  // The case main's side cannot know about: next added a new @memberjunction dependency at
  // the pre-release version. Taking either side as-is would leave it stale or drop it.
  const ours = basePackage();
  ours.dependencies = {
    '@memberjunction/core': OLD,
    '@memberjunction/core-entities': OLD,
    '@memberjunction/feature-pipelines': OLD,
    '@memberjunction/global': OLD,
    '@memberjunction/skyway-core': '^0.7.1',
    rxjs: '^7.8.1',
  };

  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(ours),
    theirs: manifest(bumped(basePackage())),
  });

  assert.equal(verdict.resolvable, true);
  const resolved = JSON.parse(verdict.content);
  assert.deepEqual(Object.keys(resolved.dependencies), Object.keys(ours.dependencies), 'order kept');
  assert.equal(resolved.dependencies['@memberjunction/feature-pipelines'], NEW);
  assert.equal(resolved.version, NEW);
  assert.equal(resolved.devDependencies['@memberjunction/unit-testing'], NEW);
});

test('analyzeManifestConflict: internal packages main did not move keep next\'s value', () => {
  // Some @memberjunction packages ship from other repos on their own versions; the release
  // never touches them, so neither may the resolution.
  const ours = basePackage();
  ours.dependencies['@memberjunction/skyway-core'] = '^0.8.0';

  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(ours),
    theirs: manifest(bumped(basePackage())),
  });

  assert.equal(verdict.resolvable, true);
  assert.equal(JSON.parse(verdict.content).dependencies['@memberjunction/skyway-core'], '^0.8.0');
});

test('analyzeManifestConflict: a non-version change on main\'s side is a real conflict', () => {
  const theirs = bumped(basePackage());
  theirs.dependencies.rxjs = '^7.9.0';
  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(basePackage()),
    theirs: manifest(theirs),
  });
  assert.equal(verdict.resolvable, false);
  assert.match(verdict.reason, /more than version strings/);
});

test('analyzeManifestConflict: main adding, removing or reordering entries is a real conflict', () => {
  const base = manifest(basePackage());
  const ours = manifest(basePackage());

  const added = bumped(basePackage());
  added.dependencies['@memberjunction/ai'] = NEW;
  assert.match(analyzeManifestConflict({ base, ours, theirs: manifest(added) }).reason, /main added/);

  const removed = bumped(basePackage());
  delete removed.dependencies['@memberjunction/global'];
  assert.match(analyzeManifestConflict({ base, ours, theirs: manifest(removed) }).reason, /main removed/);

  const reordered = bumped(basePackage());
  const { description, ...rest } = reordered;
  const moved = analyzeManifestConflict({ base, ours, theirs: manifest({ ...rest, description }) });
  assert.equal(moved.resolvable, false);
});

test('analyzeManifestConflict: main changing an internal version by hand is a real conflict', () => {
  // Two different targets means main's side is not the one release bump.
  const theirs = bumped(basePackage());
  theirs.dependencies['@memberjunction/core'] = '6.1.1';
  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(basePackage()),
    theirs: manifest(theirs),
  });
  assert.equal(verdict.resolvable, false);
  assert.match(verdict.reason, /more than one value/);
});

test('analyzeManifestConflict: unparseable sides and no-bump sides are not resolved', () => {
  const base = manifest(basePackage());
  assert.match(
    analyzeManifestConflict({ base, ours: '{ "name": <<<<<<<', theirs: base }).reason,
    /not valid JSON/
  );
  assert.match(analyzeManifestConflict({ base, ours: base, theirs: base }).reason, /no version strings/);
});

test('analyzeManifestConflict: keeps next\'s indent and trailing newline', () => {
  const tabbed = JSON.stringify(basePackage(), null, '\t');
  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: tabbed,
    theirs: manifest(bumped(basePackage())),
  });
  assert.equal(verdict.content, JSON.stringify(bumped(basePackage()), null, '\t'));
});

test('analyzeManifestConflict: changes only the version strings in next\'s text', () => {
  // next's own layout (inline arrays, compact objects) must survive the resolution.
  const ours =
    manifest(basePackage()).replace('"description": "Forms",', '"description": "Forms",\n  "files": ["/dist"],');
  const base = manifest({ ...basePackage() });
  const verdict = analyzeManifestConflict({ base, ours, theirs: manifest(bumped(basePackage())) });
  assert.equal(verdict.resolvable, true);
  assert.equal(verdict.content, ours.replaceAll(`"${OLD}"`, () => `"${NEW}"`));
  assert.match(verdict.content, /"files": \["\/dist"\]/);
});

test('analyzeManifestConflict: rewrites the whole file when a text edit would touch other keys', () => {
  // A nested `version` at the old value is not the package's own version; the text edit
  // would move it too, so the result is rebuilt from the parsed manifest instead.
  const ours = { ...basePackage(), nested: { version: OLD } };
  const verdict = analyzeManifestConflict({
    base: manifest(basePackage()),
    ours: manifest(ours),
    theirs: manifest(bumped(basePackage())),
  });
  assert.equal(verdict.resolvable, true);
  const resolved = JSON.parse(verdict.content);
  assert.equal(resolved.nested.version, OLD, 'a nested key is not a version entry');
  assert.equal(resolved.version, NEW);
});

test('findStaleVersions: names every internal entry still at a pre-release version', () => {
  const pkg = bumped(basePackage());
  assert.deepEqual(findStaleVersions(pkg, new Set([OLD])), []);
  pkg.dependencies['@memberjunction/feature-pipelines'] = OLD;
  pkg.version = OLD;
  assert.deepEqual(findStaleVersions(pkg, new Set([OLD])), [
    `version@${OLD}`,
    `dependencies:@memberjunction/feature-pipelines@${OLD}`,
  ]);
});

test('mergeMainIntoNext: a version-only package.json conflict is resolved and committed', async () => {
  const ours = basePackage();
  ours.dependencies['@memberjunction/feature-pipelines'] = OLD;
  const written = new Map();
  const { client, calls } = fakeGit({
    mergeResults: [new Error(`CONFLICTS: ${PKG}:content`)],
    status: { conflicted: [PKG, LOCKFILE] },
    blobs: stages(PKG, {
      base: manifest(basePackage()),
      ours: manifest(ours),
      theirs: manifest(bumped(basePackage())),
    }),
  });

  const result = await mergeMainIntoNext(client, { writeFile: (p, c) => written.set(p, c) });

  assert.deepEqual(result, { lockfileConflicted: true, manifestsResolved: [PKG], metadataResolved: [] });
  const resolved = JSON.parse(written.get(PKG));
  assert.equal(resolved.version, NEW);
  assert.equal(resolved.dependencies['@memberjunction/feature-pipelines'], NEW);
  assert.deepEqual(findStaleVersions(resolved, new Set([OLD])), []);
  assert.deepEqual(names(calls), [
    'fetch origin main',
    'merge --no-edit origin/main',
    `add ${PKG}`,
    `raw checkout --ours -- ${LOCKFILE}`,
    `add ${LOCKFILE}`,
    'raw commit --no-edit',
  ]);
});

test('mergeMainIntoNext: one real conflict aborts the merge with nothing written', async () => {
  // A bump-only manifest next to hand-authored conflicts (code, metadata): the manifest
  // alone would be resolvable, but the merge still needs a human, so none of it is applied.
  const ts = 'packages/Angular/Explorer/core-entity-forms/src/lib/custom/form.component.ts';
  const meta = 'metadata/prompts/.evaluator-prompt.json';
  const written = new Map();
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS'), null],
    status: { conflicted: [meta, ts, PKG] },
    blobs: stages(PKG, {
      base: manifest(basePackage()),
      ours: manifest(basePackage()),
      theirs: manifest(bumped(basePackage())),
    }),
  });

  await assert.rejects(
    () => mergeMainIntoNext(client, { writeFile: (p, c) => written.set(p, c) }),
    (err) => {
      assert.ok(err.message.includes(meta) && err.message.includes(ts), "both unresolvable paths must be reported");
      assert.ok(!err.message.includes(PKG), 'the resolvable manifest is not blamed');
      return true;
    }
  );
  assert.equal(written.size, 0);
  assert.ok(names(calls).includes('merge --abort'));
  assert.ok(!names(calls).some((c) => c.startsWith('add ') || c.includes('commit')));
});

test('mergeMainIntoNext: a package.json with a real change on main aborts and says why', async () => {
  const theirs = bumped(basePackage());
  theirs.scripts = { build: 'tsc' };
  const written = new Map();
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS'), null],
    status: { conflicted: [PKG] },
    blobs: stages(PKG, {
      base: manifest(basePackage()),
      ours: manifest(basePackage()),
      theirs: manifest(theirs),
    }),
  });

  await assert.rejects(
    () => mergeMainIntoNext(client, { writeFile: (p, c) => written.set(p, c) }),
    (err) => {
      assert.match(err.message, new RegExp(`${escapeRegExp(PKG)}: main changed more than version strings`));
      assert.match(err.message, /already published/);
      return true;
    }
  );
  assert.equal(written.size, 0);
  assert.ok(names(calls).includes('merge --abort'));
});

test('mergeMainIntoNext: a package.json added or deleted on one side aborts', async () => {
  // No merge-base stage: there is no "only a bump" to compare against.
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS'), null],
    status: { conflicted: [PKG] },
    blobs: { [`:2:${PKG}`]: manifest(basePackage()), [`:3:${PKG}`]: manifest(bumped(basePackage())) },
  });
  await assert.rejects(() => mergeMainIntoNext(client), /a side is missing/);
  assert.ok(names(calls).includes('merge --abort'));
});

test('mergeMainIntoNext: a non-conflict merge failure is raised, not aborted', async () => {
  const { client, calls } = fakeGit({ mergeResults: [new Error('fatal: refusing to merge')] });
  await assert.rejects(() => mergeMainIntoNext(client), /no conflicts to resolve/);
  assert.ok(!names(calls).includes('merge --abort'), 'there is no merge in progress to abort');
});

test('refreshLockfile: a failed regeneration is fatal when it is load-bearing', async () => {
  const { client } = fakeGit();
  const boom = () => {
    throw new Error('ERR_PNPM_NO_MATCHING_VERSION');
  };

  await assert.rejects(
    () => refreshLockfile(client, { required: true, runInstall: boom }),
    (err) => {
      assert.match(err.message, /Refusing to push it/);
      assert.match(err.message, /ERR_PNPM_NO_MATCHING_VERSION/, 'must surface the cause');
      return true;
    }
  );
});

test('refreshLockfile: a failed regeneration is survivable when the merge was clean', async () => {
  const { client, calls } = fakeGit();
  const boom = () => {
    throw new Error('registry timeout');
  };

  // An already-published release must not be failed by a lockfile hiccup.
  assert.equal(await refreshLockfile(client, { required: false, runInstall: boom }), false);
  assert.deepEqual(calls, [], 'nothing committed');
});

test('refreshLockfile: an unchanged lockfile produces no commit', async () => {
  const { client, calls } = fakeGit({ status: { modified: [], not_added: [] } });
  assert.equal(await refreshLockfile(client, { required: false, runInstall: () => {} }), false);
  assert.deepEqual(calls, []);
});

// --- nextPushRemote -------------------------------------------------------------------
// `next` is protected and the release PAT's account can never hold a ruleset bypass (it is
// an outside collaborator, and bypass accepts only roles, teams and Apps). The push is
// therefore redirected to an App-authenticated remote in CI — but a developer running
// `pnpm run mergemain` by hand must keep the old behaviour.

test('nextPushRemote defaults to origin so a local mergemain is unchanged', () => {
  const prior = process.env.MJ_NEXT_PUSH_REMOTE;
  delete process.env.MJ_NEXT_PUSH_REMOTE;
  try {
    assert.equal(nextPushRemote(), 'origin');
  } finally {
    if (prior !== undefined) process.env.MJ_NEXT_PUSH_REMOTE = prior;
  }
});

test('nextPushRemote honours the override CI sets', () => {
  const prior = process.env.MJ_NEXT_PUSH_REMOTE;
  process.env.MJ_NEXT_PUSH_REMOTE = 'next-push';
  try {
    assert.equal(nextPushRemote(), 'next-push');
  } finally {
    if (prior === undefined) delete process.env.MJ_NEXT_PUSH_REMOTE;
    else process.env.MJ_NEXT_PUSH_REMOTE = prior;
  }
});

test('nextPushRemote treats an empty or blank override as unset', () => {
  // An unset secret or a `with:` that resolved to nothing yields '' — falling back to
  // origin fails loudly on the protection rather than pushing to a remote named ''.
  const prior = process.env.MJ_NEXT_PUSH_REMOTE;
  for (const blank of ['', '   ']) {
    process.env.MJ_NEXT_PUSH_REMOTE = blank;
    assert.equal(nextPushRemote(), 'origin');
  }
  if (prior === undefined) delete process.env.MJ_NEXT_PUSH_REMOTE;
  else process.env.MJ_NEXT_PUSH_REMOTE = prior;
});

// --- Edge.8-style metadata/**/*.json 3-way record/key merge + MetadataSync checksum ---

const INBOX_META_PATH = 'metadata/inbox-channel-types/.inbox-channel-types.json';

function inboxBaseRecords() {
  return [
    {
      fields: {
        Name: 'OutlookGraph',
        DisplayName: 'Outlook',
        DriverClass: 'OutlookGraph',
        CapabilitiesJSON: {
          Shape: 'Mail',
          SupportsThreads: true,
          CachePolicy: 'EncryptedBodyCache',
          MaxCacheDays: 180,
        },
        IsActive: true,
      },
      primaryKey: { ID: '2DBE890C-D677-4B0A-932A-80651EA6A669' },
      sync: {
        lastModified: '2026-12-28T10:00:00.000Z',
        checksum: 'base-outlook-checksum',
      },
    },
    {
      fields: {
        Name: 'GmailOAuth',
        DisplayName: 'Gmail',
        DriverClass: 'GmailOAuth',
        CapabilitiesJSON: {
          Shape: 'Mail',
          SupportsThreads: true,
          CachePolicy: 'EncryptedBodyCache',
          MaxCacheDays: 180,
        },
        IsActive: true,
      },
      primaryKey: { ID: 'C260BFB6-136E-483A-AB12-48CEDFC22B3F' },
      sync: {
        lastModified: '2026-12-28T10:00:00.000Z',
        checksum: 'base-gmail-checksum',
      },
    },
  ];
}

test('isMetadataJsonPath matches metadata entity files and excludes sync config files', () => {
  assert.equal(isMetadataJsonPath(INBOX_META_PATH), true);
  assert.equal(isMetadataJsonPath('metadata/agents/.agent-manager.json'), true);
  assert.equal(isMetadataJsonPath('metadata/.mj-sync.json'), false);
  assert.equal(isMetadataJsonPath('metadata/agents/.mj-folder.json'), false);
  assert.equal(isMetadataJsonPath('packages/MJCore/package.json'), false);
});

test('analyzeMetadataJsonConflict resolves edge.8-style sync + feature field conflict and regenerates checksums', () => {
  const base = inboxBaseRecords();

  // next (ours): added SupportsSnoozeFolderMirror on OutlookGraph & GmailOAuth after release cut
  const ours = structuredClone(base);
  ours[0].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror = true;
  ours[0].sync = { lastModified: '2026-12-29T18:02:17.000Z', checksum: 'ours-outlook-cs' };
  ours[1].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror = true;
  ours[1].sync = { lastModified: '2026-12-29T18:02:17.000Z', checksum: 'ours-gmail-cs' };

  // main (theirs): release-time mj sync push updated sync timestamps/checksums and a disjoint field (DisplayName)
  const theirs = structuredClone(base);
  theirs[0].fields.DisplayName = 'Microsoft Outlook';
  theirs[0].sync = { lastModified: '2026-12-29T23:41:15.640Z', checksum: 'theirs-outlook-cs' };
  theirs[1].sync = { lastModified: '2026-12-29T23:41:15.660Z', checksum: 'theirs-gmail-cs' };

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });

  assert.equal(verdict.resolvable, true);
  assert.equal(verdict.recordsMerged, 2);
  const merged = JSON.parse(verdict.content);

  // Both next's feature field AND main's disjoint DisplayName edit survive
  assert.equal(merged[0].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror, true);
  assert.equal(merged[0].fields.DisplayName, 'Microsoft Outlook');
  assert.equal(merged[1].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror, true);

  // Preserve-dirty incremental safety: merged record 0 combines unpushed next edit + main edit,
  // so sync stays at main's last-released DB checksum (ensuring mj sync push --incremental pushes it!).
  assert.equal(merged[0].sync.checksum, 'theirs-outlook-cs');
  assert.equal(merged[0].sync.lastModified, '2026-12-29T23:41:15.640Z');
  // Record 1 only changed on next (main only bumped sync), so next's record is kept verbatim!
  assert.equal(merged[1].sync.checksum, 'ours-gmail-cs');

  // Explicit regenerate strategy still computes exact MetadataSync SHA-256 checksums!
  const regen = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
    syncStrategy: 'regenerate',
  });
  assert.equal(regen.resolvable, true);
  const regenMerged = JSON.parse(regen.content);
  const expectedCs0 = computeMetadataRecordChecksum(regenMerged[0]);
  assert.equal(expectedCs0.ok, true);
  assert.equal(regenMerged[0].sync.checksum, expectedCs0.checksum);
});

test('analyzeMetadataJsonConflict preserves new records added independently on next and main', () => {
  const base = inboxBaseRecords();
  const ours = structuredClone(base);
  ours.push({
    fields: { Name: 'Slack', DisplayName: 'Slack', IsActive: true },
    primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
    sync: { lastModified: '2026-12-29T19:00:00.000Z', checksum: 'old-slack' },
  });
  const theirs = structuredClone(base);
  theirs.push({
    fields: { Name: 'Teams', DisplayName: 'Teams', IsActive: true },
    primaryKey: { ID: '22222222-2222-2222-2222-222222222222' },
    sync: { lastModified: '2026-12-29T20:00:00.000Z', checksum: 'old-teams' },
  });

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });
  assert.equal(verdict.resolvable, true);
  const merged = JSON.parse(verdict.content);
  assert.deepEqual(merged.map((r) => r.fields.Name), ['OutlookGraph', 'GmailOAuth', 'Slack', 'Teams']);
});

test('analyzeMetadataJsonConflict fails closed on concurrent conflicting edits to the same leaf key', () => {
  const base = inboxBaseRecords();
  const ours = structuredClone(base);
  ours[0].fields.CapabilitiesJSON.CachePolicy = 'NoCache';
  const theirs = structuredClone(base);
  theirs[0].fields.CapabilitiesJSON.CachePolicy = 'MetadataOnly';

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });
  assert.equal(verdict.resolvable, false);
  assert.match(verdict.reason, /concurrent conflicting edits.*CachePolicy/);
});

test('analyzeMetadataJsonConflict fails closed when one side deletes a record modified on the other', () => {
  const base = inboxBaseRecords();
  const ours = [structuredClone(base[0])]; // deleted GmailOAuth
  const theirs = structuredClone(base);
  theirs[1].fields.MaxCacheDays = 90; // modified GmailOAuth

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });
  assert.equal(verdict.resolvable, false);
  assert.match(verdict.reason, /deleted on next but modified on main/);
});

test('mergeMainIntoNext resolves an edge.8 metadata JSON conflict cleanly alongside lockfile & manifest', async () => {
  const base = inboxBaseRecords();
  const ours = structuredClone(base);
  ours[0].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror = true;
  const theirs = structuredClone(base);
  theirs[0].sync.lastModified = '2026-12-30T01:00:00.000Z';

  const written = new Map();
  const { client, calls } = fakeGit({
    mergeResults: [new Error('CONFLICTS: metadata/inbox-channel-types/.inbox-channel-types.json')],
    status: { conflicted: [INBOX_META_PATH, LOCKFILE] },
    blobs: stages(INBOX_META_PATH, {
      base: JSON.stringify(base, null, 2) + '\n',
      ours: JSON.stringify(ours, null, 2) + '\n',
      theirs: JSON.stringify(theirs, null, 2) + '\n',
    }),
  });

  const res = await mergeMainIntoNext(client, { writeFile: (p, c) => written.set(p, c) });
  assert.deepEqual(res, {
    lockfileConflicted: true,
    manifestsResolved: [],
    metadataResolved: [INBOX_META_PATH],
  });
  assert.equal(written.has(INBOX_META_PATH), true);
  const parsed = JSON.parse(written.get(INBOX_META_PATH));
  assert.equal(parsed[0].fields.CapabilitiesJSON.SupportsSnoozeFolderMirror, true);
  assert.ok(names(calls).includes(`add ${INBOX_META_PATH}`));
  assert.ok(names(calls).includes('raw commit --no-edit'));
});

test('analyzeMetadataJsonConflict preserves nested fields.sync and relatedEntities sync blocks', () => {
  const base = [
    {
      fields: { Name: 'Conn', Config: { sync: { intervalMinutes: 15, enabled: true } } },
      primaryKey: { ID: 'AAAA0000-0000-0000-0000-000000000001' },
      relatedEntities: {
        'MJ: Child Items': [
          {
            fields: { Name: 'Child1', Flag: false },
            primaryKey: { ID: 'BBBB0000-0000-0000-0000-000000000001' },
            sync: { lastModified: '2026-12-28T00:00:00.000Z', checksum: 'child-base-cs' },
          },
        ],
      },
      sync: { lastModified: '2026-12-28T00:00:00.000Z', checksum: 'parent-base-cs' },
    },
  ];
  const ours = structuredClone(base);
  ours[0].fields.Config.sync.intervalMinutes = 30;
  const theirs = structuredClone(base);
  theirs[0].fields.Description = 'Updated on main';
  theirs[0].sync = { lastModified: '2026-12-29T00:00:00.000Z', checksum: 'parent-main-cs' };

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });
  assert.equal(verdict.resolvable, true);
  const merged = JSON.parse(verdict.content);
  assert.deepEqual(merged[0].fields.Config.sync, { intervalMinutes: 30, enabled: true }, 'fields.sync MUST NOT be deleted');
  assert.equal(merged[0].fields.Description, 'Updated on main');
  assert.deepEqual(merged[0].relatedEntities['MJ: Child Items'][0].sync, {
    lastModified: '2026-12-28T00:00:00.000Z',
    checksum: 'child-base-cs',
  });
});

test('analyzeMetadataJsonConflict fails closed on duplicate fields.Name added under different keys on both sides', () => {
  const base = inboxBaseRecords();
  const ours = structuredClone(base);
  ours.push({ fields: { Name: 'NewChannel' }, primaryKey: { ID: 'AAAA1111-1111-1111-1111-111111111111' } });
  const theirs = structuredClone(base);
  theirs.push({ fields: { Name: 'NewChannel' }, primaryKey: { ID: 'BBBB2222-2222-2222-2222-222222222222' } });

  const verdict = analyzeMetadataJsonConflict({
    base: JSON.stringify(base, null, 2) + '\n',
    ours: JSON.stringify(ours, null, 2) + '\n',
    theirs: JSON.stringify(theirs, null, 2) + '\n',
    filePath: INBOX_META_PATH,
  });
  assert.equal(verdict.resolvable, false);
  assert.match(verdict.reason, /duplicate record added on both sides.*NewChannel/);
});

test('converged unpushed metadata edits preserve released sync block and preserve 2-space array indentation', () => {
    const base = JSON.stringify([
        {
            fields: { Name: 'Email', Description: 'Original' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            sync: { lastModified: '2026-01-01T00:00:00.000Z', checksum: 'orig-db-checksum' },
        },
    ], null, 2) + '\n';

    const ours = JSON.stringify([
        {
            fields: { Name: 'Email', Description: 'Same unpushed edit on both sides' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            sync: { lastModified: '2026-01-01T00:00:00.000Z', checksum: 'orig-db-checksum' },
        },
    ], null, 2) + '\n';

    const theirs = JSON.stringify([
        {
            fields: { Name: 'Email', Description: 'Same unpushed edit on both sides' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            sync: { lastModified: '2026-01-02T00:00:00.000Z', checksum: 'main-db-checksum' },
        },
    ], null, 2) + '\n';

    const res = analyzeMetadataJsonConflict({
        base,
        ours,
        theirs,
        filePath: 'metadata/channels/.channels.json',
    });
    assert.equal(res.resolvable, true);
    const parsed = JSON.parse(res.content);
    // Must preserve main's sync checksum (NOT regenerate a matching clean checksum that incremental push skips!)
    assert.equal(parsed[0].sync.checksum, 'main-db-checksum');
    // Must preserve 2-space indentation (`  {`), never re-indenting to 4 spaces (`    {`)
    assert.match(res.content, /^\[\n  \{\n    "fields":/);
});

test('analyzeMetadataJsonConflict: normalizes UUID case in primaryKey to avoid false duplicates across SQL Server and Postgres', () => {
    const base = JSON.stringify([
        {
            fields: { RoleID: 'A', SortOrder: 1 },
            primaryKey: { ID: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE' },
            sync: { lastModified: '2026-01-01T00:00:00.000Z', checksum: 'base-cs' },
        },
    ], null, 2) + '\n';

    const ours = JSON.stringify([
        {
            fields: { RoleID: 'A', SortOrder: 2 },
            primaryKey: { ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
            sync: { lastModified: '2026-01-02T00:00:00.000Z', checksum: 'ours-cs' },
        },
    ], null, 2) + '\n';

    const theirs = JSON.stringify([
        {
            fields: { RoleID: 'A', SortOrder: 1 },
            primaryKey: { ID: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE' },
            sync: { lastModified: '2026-01-03T00:00:00.000Z', checksum: 'main-cs' },
        },
    ], null, 2) + '\n';

    const res = analyzeMetadataJsonConflict({ base, ours, theirs, filePath: 'metadata/join/.join.json' });
    assert.equal(res.resolvable, true);
    const parsed = JSON.parse(res.content);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].fields.SortOrder, 2);
});

test('analyzeMetadataJsonConflict: fails closed when one side sets deleteRecord and the other edits the record', () => {
    const base = JSON.stringify([
        {
            fields: { Name: 'Channel', Description: 'Original' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            sync: { lastModified: '2026-01-01T00:00:00.000Z', checksum: 'base-cs' },
        },
    ], null, 2) + '\n';

    const ours = JSON.stringify([
        {
            fields: { Name: 'Channel', Description: 'Original' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            deleteRecord: { delete: true },
            sync: { lastModified: '2026-01-02T00:00:00.000Z', checksum: 'ours-cs' },
        },
    ], null, 2) + '\n';

    const theirs = JSON.stringify([
        {
            fields: { Name: 'Channel', Description: 'Updated on main' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            sync: { lastModified: '2026-01-03T00:00:00.000Z', checksum: 'main-cs' },
        },
    ], null, 2) + '\n';

    const res = analyzeMetadataJsonConflict({ base, ours, theirs, filePath: 'metadata/channels/.channels.json' });
    assert.equal(res.resolvable, false);
    assert.match(res.reason, /deleteRecord/i);
});

test('analyzeMetadataJsonConflict: fails closed when both sides add the same relatedEntities child record with differing content', () => {
    const base = JSON.stringify([
        {
            fields: { Name: 'Parent' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            relatedEntities: { 'MJ: Children': [] },
            sync: { lastModified: '2026-01-01T00:00:00.000Z', checksum: 'base-cs' },
        },
    ], null, 2) + '\n';

    const ours = JSON.stringify([
        {
            fields: { Name: 'Parent' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            relatedEntities: {
                'MJ: Children': [
                    { primaryKey: { ID: '22222222-2222-2222-2222-222222222222' }, fields: { Name: 'ChildA', Role: 'next-only' } },
                ],
            },
            sync: { lastModified: '2026-01-02T00:00:00.000Z', checksum: 'ours-cs' },
        },
    ], null, 2) + '\n';

    const theirs = JSON.stringify([
        {
            fields: { Name: 'Parent' },
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            relatedEntities: {
                'MJ: Children': [
                    { primaryKey: { ID: '22222222-2222-2222-2222-222222222222' }, fields: { Name: 'ChildA', Priority: 1 } },
                ],
            },
            sync: { lastModified: '2026-01-03T00:00:00.000Z', checksum: 'main-cs' },
        },
    ], null, 2) + '\n';

    const res = analyzeMetadataJsonConflict({ base, ours, theirs, filePath: 'metadata/parent/.parent.json' });
    assert.equal(res.resolvable, false);
    assert.match(res.reason, /concurrent add/i);
});

test('analyzeMetadataJsonConflict: allows concurrent identical add whose primaryKey UUIDs differ only by case', () => {
    const base = JSON.stringify([], null, 2) + '\n';
    const ours = JSON.stringify([
        {
            fields: { Name: 'JoinRow', Value: 42 },
            primaryKey: { ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
            sync: { lastModified: '2026-01-02T00:00:00.000Z', checksum: 'ours-cs' },
        },
    ], null, 2) + '\n';
    const theirs = JSON.stringify([
        {
            fields: { Name: 'JoinRow', Value: 42 },
            primaryKey: { ID: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE' },
            sync: { lastModified: '2026-01-03T00:00:00.000Z', checksum: 'main-cs' },
        },
    ], null, 2) + '\n';

    const res = analyzeMetadataJsonConflict({ base, ours, theirs, filePath: 'metadata/join/.join.json' });
    assert.equal(res.resolvable, true);
    const parsed = JSON.parse(res.content);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].fields.Value, 42);
});
