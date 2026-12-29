# Dependency patches

The root `package.json` registers each patch under `pnpm.patchedDependencies`.
Run `pnpm install` from the workspace root after changing it. Commit the patch and the
updated hash in `pnpm-lock.yaml` together. A frozen install verifies the hash.

## `type-graphql@2.0.0-beta.3.patch`

### What it fixes
`buildSchemaSync` (called once at MJAPI boot in `src/index.ts`) is **super-linear in
entity count**. Two O(N²) hotspots inside type-graphql dominate at scale:

1. **`schema/schema-generator.js`** — the per-field config thunk recomputed a
   loop-invariant (`getMetadataStorage().fieldResolvers.filter(...)` + a `.find()` scan)
   once per field × per object type. Replaced with a lazily-built, memoized index for each
   schema build (`Set` of applicable resolvers + `Map<target, Map<method, meta>>`),
   so the per-field step is an O(1) `Map` lookup. Each schema keeps its own
   resolver set and the first matching registration wins.
2. **`metadata/metadata-storage.js`** — `buildClassMetadata` / `buildResolversMetadata` /
   `buildFieldResolverMetadata` / `findFieldRoles` each did
   `this.<array>.filter(x => x.target === … && x.name === …)` **per field and per def**
   over the global `fields` / `params` / `middlewares` / `fieldDirectives` /
   `authorizedFields` arrays. A one-time `_mjBuildIndexes()` (called in `build()`) pre-groups
   each into `target → (name → list)` maps; the hot filters become O(1) lookups.

3. **Input conversion** uses the first registration for each input target. With a
   built schema, the converter looks it up directly for each field. Before a build
   and after an append or list replacement it uses the original ordered search.
   Conversion trees, including cached misses, expire when the input list changes
   identity or length, or a new build replaces the index. Rebuild after editing
   metadata in place. Type resolution, nested conversion and request objects stay
   per call. Recursive shapes still expand only as the data requires.

Both `build/esm/**` and `build/cjs/**` are patched (MJAPI's ESM loader uses the `esm`
build; `cjs` is patched for parity/safety).

### Measured effect (1,380-entity scale environment)

| | `buildSchemaSync` | schema phase | total cold boot |
|---|---:|---:|---:|
| stock type-graphql | 66,261 ms | 23.3 s | 95.6 s |
| **patched** | **1,230 ms** | **2.9 s** | **32.1 s** |

→ **54× faster `buildSchemaSync` (−98.1%)**, total boot **−66%**. The win grows at higher
entity counts (the removed cost is super-linear). It is a **one-time boot cost** — per-request
serving latency is unaffected.

### Why it's safe
The two schema-build changes preserve the original lookup keys, grouping order
and first-match order. The input index uses the same first-match rule. Verify both
installed entry points with `pnpm test typeGraphQL.inputIndex.test.ts` from
`packages/MJServer`. The regression cases cover inheritance, duplicate inputs,
recursive arrays, nulls, fresh objects, append, replacement, rebuild and clear.

### Re-verifying / regenerating
- The patch is validated to apply cleanly against a pristine `type-graphql@2.0.0-beta.3`
  (`npm pack type-graphql@2.0.0-beta.3` → `git apply --check`).
- To profile boot after a change, set `MJ_SCHEMA_PROFILE=1` (emits a `[SCHEMA-PROFILE] …`
  line with per-sub-step ms + metadata cardinality) or `MJ_SCHEMA_CPUPROF=1` (writes a
  `.cpuprofile` of just `buildSchemaSync`). Both are no-ops when unset — see `src/index.ts`.

### Upstream
This is a generic type-graphql scaling bug (not MJ-specific). Status of each half upstream:

- **`metadata-storage.js` (fix #2)** is **already fixed in type-graphql `2.0.0-rc.4`** — rc.4
  added an `initCache()` (called in `build()`) with the equivalent `target → …` lookup caches.
  MJ pins `2.0.0-beta.3`, which predates that, so this half of the patch is still required until
  MJ upgrades type-graphql to rc.4+.
- **`schema-generator.js` (fix #1)** is **still present in rc.4** and is submitted upstream as
  **MichalLytek/type-graphql#1813** (`perf(schema): remove O(N²) field-resolver lookup in
  buildTypesInfo`).

On a dependency upgrade, evaluate each change separately. Retire only the hunks
whose behavior the target release covers, and check the input paths as well as
schema-build time.

## `@analogjs__vite-plugin-angular@2.6.1.patch`

### What it fixes
This plugin compiles Angular components for the DOM tests (`vitest.dom.shared.ts`). It compiles
the whole package once at startup, then keeps the TypeScript program and every parsed source file
until Vitest exits, in case a file changes. `vitest run` never recompiles, so that memory is wasted.
For `ng-dashboards` it is about 2 GB, which left the main Vitest process close to Node's 4 GB heap
limit on CI and sometimes over it ("JavaScript heap out of memory", exit 134).

The patch releases the program and its caches after that one compile. The compiled output stays.
Watch mode (`vitest` without `run`) is unchanged, because it does recompile.

### On upgrade
pnpm refuses to install while a patch names a version that is no longer used, so an upgrade has to
deal with this entry. Drop it if the new version releases the program after a one-off test
compile. In 3.2.1, `releaseCompilation()` in `ngtsc-compile-plugin.js` clears the same state, but
`buildEnd` only calls it outside watch mode, so check that it runs under `vitest run`.

To check, run the whole `ng-dashboards` suite with `NODE_OPTIONS=--max-old-space-size=3000`. Without
the patch it runs out of memory partway through, even at 3500. Much below 3000, the compile itself
runs out, with or without the patch.

## `@hyperframes/engine` — Decision D15 status (`plans/video-studio.md` §7.3)

`plans/video-studio.md` §7.3 (Decision D15) specifies offering `@hyperframes/engine` an additive request-interception / `onPageCreated` hook upstream with a `pnpm.patchedDependencies` fallback if needed, while explicitly requiring that security never depend on the hook.

- **Current status:** No patch is applied to `@hyperframes/engine@0.8.134` (`pnpm.patchedDependencies` in the root `package.json` has no entry for it).
- **Why security does not depend on a patch:** Network isolation for untrusted, model-written compositions is enforced by `DockerRenderDriver` (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`), which is the only driver that reports `Driver.IsNetworkIsolated = true`. In `LocalWorker` and `Remote` modes (`Driver.IsNetworkIsolated = false`), defense-in-depth comes from the static URL / media check (`Check()`), the injected Content-Security-Policy (`COMPOSITION_CSP` with `connect-src 'none'`), and unprivileged per-render temporary directories.

