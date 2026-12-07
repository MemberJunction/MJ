---
"@memberjunction/actions": minor
"@memberjunction/actions-base": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/cli": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/computer-use": minor
"@memberjunction/conversations-runtime": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/task-graph": minor
"@memberjunction/testing-integration": minor
---

Record names, mentions and record-event principals for users with narrower access, plus task-graph, CodeGen, dev-workspace and integration-check fixes found running MJ under an Open App host.

**Record names and mentions for a user who cannot read an entity**

- GetEntityRecordName and GetEntityRecordNames answer a record of an entity the caller cannot read as not found, instead of failing the request (or the whole batch).
- Mention autocomplete offers no #query candidates, instead of logging an error, to a user whose QueryEngine is permission-constrained (no read on any one of the entities it loads, such as MJ: Queries or MJ: Query Categories).

**EntityAction.RunAsUserID**

- `EntityAction.RunAsUserID` (new column, migration `V202612071900__v6.3.x__EntityAction_RunAsUserID`) names a service principal a binding runs as, inline or durable, instead of the user who saved the record. It applies only to record events the database provider's lifecycle dispatch fires (`Validate`, `Before*`, `After*`, marked by the new `EntityActionInvocationParams.DispatchedByRecordEvent`); `RunEntityAction`, View/List fan-outs and direct calls run as their caller. `WellKnownUserSource.GetServicePrincipal` resolves only an active user that is neither the system user nor an Owner, and a principal that does not resolve stops the binding rather than falling back to the saving user. The new `MJEntityActionEntityServer` refuses a non-Owner save that sets, changes or clears `RunAsUserID`, `ReplayOnly` included.

**Actions**

- `ActionEngineServer` resolves an action's class by `DriverClass`, then by `Name`. Core actions such as Delay (`__Delay`) and CSV Parser (`__CSVParser`) register by name only, so keying on `DriverClass` alone left them unrunnable on every host ("Could not find a class for action Delay").
- A Durable `After*` binding that a process can neither queue (no durable submitter, such as a CLI or check harness) nor run (the action's class is not registered there) now returns `NOT_HOSTED` instead of scheduling a run that could only fail. The result is written to the action execution log like any other failed run, and reported once per binding per process. A process with a submitter still queues it. `ActionEngineServer.IsActionHostedHere` answers whether this process registers the action's class.

**Agents**

- Agent run step payload deduplication no longer depends on how fast the database answers. A step finalized while its INSERT was in flight was re-hydrated by that INSERT (`SaveReturnMode: 'datestamps_only'` merges the values the save started with) and read `Running`, with its creation-time end, until its finalize UPDATE re-applied the real state; a dedup lookup in that window skipped it and stored a full payload copy. `BaseAgent` now records the end each step finished with and dedups against that. An unchanged end whose source step is still INSERTing now keeps its pointer: the finalize UPDATE (and a completed-at-creation step's INSERT) waits for the source's INSERT through the new `BaseEntitySaveQueue.UpdateAfter` / `AgentRunStepSaveQueue.QueueUpdateAfter`, and stores the end inline if that INSERT failed.
- A Flow agent run as a task-graph step of a graph no agent submitted (a schedule, an app's durable workflow) now runs in-run. It had no parent run, so it chose `dispatch` and re-submitted the flow as a second graph: the step's payload never reached it and the step was reported done before any of it ran. A run carrying a task-graph `SecurityEnvelope` runs in-run unless dispatch is requested explicitly.

**Core and provider**

- `LocalCacheManager.ApplyRowChanges` no longer rescans every row of a slot for its newest `__mj_UpdatedAt` when an upsert replaces the row that held it with one as new or newer — the case for every ordinary save, which moves the stamp forward. The delta's own stamp already gives the slot's new maximum; a rescan is still done when the replacement is older or unstamped, or the row is removed. On a 2,000-row slot this halves the cost of an in-place delta (PB17: 50 deltas 31 ms → 16 ms).
- `BaseEntity.GetAll()` on an IS-A child: when the child declares a field with the same name as a virtual field of its parent (e.g. a subtype's own `Status` beside the parent's virtual `Status`), the child's own value is returned, so the child's change is no longer hidden from Record Changes.
- An audited query run (`AuditQueryRuns`, or `ForceAuditLog`) writes its audit log row with a null `EntityID`. It passed `''`, which is not a GUID, so every such insert failed ("Invalid GUID") and logged "Error saving audit log record". `CreateAuditLogRecord`'s entity ID is now optional.

**Task graph**

- `TaskGraphDispatcher` now enforces a step's `policy.timeoutSeconds`. A claimed Action, Agent, Prompt, Decision or loop step that runs past its budget is abandoned and treated as a failed run (`ResultCode: 'TIMEOUT'`): the step's retry policy and `onError` apply as for any other failure, and the guarded completion write releases the claim and stops its heartbeat, so a hung executor no longer renews its lease forever. Waiting steps (Human, Wait, External) keep their own deadlines and ignore `timeoutSeconds`.
- A step that outlives `policy.timeoutSeconds` keeps its concurrency slot until its body stops running, and `Stop()` waits for such bodies up to its drain deadline. The runners cannot be cancelled, so the body keeps running after the step is recorded `Failed` with `TIMEOUT`; it now counts against `MaxConcurrentTasks`, and the step's error message says its effects may still land.
- `TaskGraphService` now treats a failed read of the `AI Workflow` task type as an error instead of "no such type". A transient read failure previously sent `ensureTaskType` on to insert a duplicate row, so Submit failed with `Cannot insert duplicate key row ... UQ_TaskType_Name`; and Cancel/Retry/breakpoint paths read a graph's children without their task-type scope. The operation is now refused with the real read error.
- A dispatcher rollup pass reads its graphs in bulk: children, parents and dependency edges for each chunk of 100 graphs in three queries instead of three per graph, with a per-graph fallback if a bulk read fails. Every graph read, and every arm of the active-graph sweep, is unbounded (`IgnoreMaxRows`), so the entities' 1,000-row cap can no longer drop steps or graphs from a pass. Before blocking a step or settling a parent from bulk-read rows, which can be as old as the processing of the graphs ahead in the chunk, the graph is re-read on its own and the decision follows the fresh rows.
- `TaskGraphDispatcher` no longer reads and parses the `InputPayload` of every graph that settled in the last 24 hours on every poll pass. The rescue for graphs that reached terminal without settling now runs on the reconcile timer (and, as before, in the wide startup sweep) and queues what it finds for the next pass, so a pass's cost scales with open work rather than recent throughput. Graphs this instance is mid-retry on are still reviewed every pass. An instance with no continuation deliverer still leaves a graph it settled cleanly to a capable peer for the delivery window, and the reconcile scan forgets that deferral once the graph is no longer unsettled.
- `TaskGraphAgentRunner` now passes a task's `InputPayload` to the agent run as its starting `payload` (a copy, when the input is a name → value object) in addition to the prompt text. Deterministic Flow agents can now read step inputs such as `HookRunID` through payload bindings; LLM agents still receive the input in their prompt.
- `mj.config.cjs` `taskGraphDispatcher.maxConcurrentTasks` and `pollIntervalSeconds` now reach the task-graph dispatcher MJServer starts; unset keys keep its defaults (5 concurrent steps, 5s poll). A host with long durable steps can give short ones room instead of queueing them behind the long ones.

**CodeGen and the class manifest**

- CodeGen: the run that first declares an IS-A relationship through additionalSchemaInfo `ISARelationships` now generates the child's views and procedures correctly. ManageMetadata set `Entity.ParentID` from config only after the first field sync, so the child's inherited fields were not synced before the SQL pass, and its spCreate/spUpdate and the views joining it were generated from columns a migration had just dropped. Those statements failed until a second run. The IS-A config now applies before the field sync. The IS-A field sync also no longer reports a collision for the stale, still non-virtual EntityField row of a child column that is gone from the base table; it converts that row into the inherited field.
- The class-registration manifest treats `export { X } from './m'` as making only `X` public. It collected every class `m` exports, so a registered class a package keeps private was written into the host manifest as a named import from the package root and the host failed to compile (TS2305).
- With `fileEmit.dirtySchemaOnly` (the default), a schema is now also re-emitted when the metadata its generators read changed outside CodeGen — e.g. `AuditRecordAccess` set by `mj sync push`, an API flag or value list edited by hand. Previously only entities CodeGen's own metadata pass created or modified dirtied a schema, so generated GraphQL resolvers and entity classes silently went stale until a `--skipdb` run. CodeGen now fingerprints each schema's generator-relevant entity metadata (entity settings, fields with value lists and field permissions, relationships, permissions, settings, field categories, keys, alternate base views; `__mj_*` stamps and caches excluded) and compares it with the fingerprint recorded after the last successful file-generation phase, kept in `node_modules/.cache/mj-codegen/schema-fingerprints.json` beside `mj.config`. The first run after upgrading re-emits every schema once (write-if-changed keeps unchanged files untouched).
- A CodeGen command whose working directory is missing (the default AFTER commands are MJ-monorepo paths, absent in an Open App repo) is now reported as that command failing. Its spawn produced no child, and passing the undefined pid to `tree-kill` threw out of the event handler and crashed CodeGen after all its work was written.
Class-registration manifest generation no longer degrades silently.

- The lazy feature config is never written from an incomplete dependency tree: when any of the app's declared dependencies cannot be resolved from its directory (e.g. MJExplorer removed from a dev workspace with `mj dev workspace --drop`, so it has no `node_modules`), generation fails with the unresolved names and leaves the existing file untouched — previously it wrote a 1-entry config over the ~150-entry one and Explorer could lazy-load no dashboard. The eager manifest now warns (always, not only with `--verbose`) when app dependencies are not installed.
- The dependency walk honours Open App package roles: a package an app declares client-only (`mj-app.json` `packages.client`, not `server`/`shared`) is never entered through a package any app declares server-side. A server package that depends on its client bundle only to locate an asset (`@mj-biz-apps/forms-server` → `@mj-biz-apps/forms-ng`) no longer pulls Angular classes into MJAPI's manifest. Roles come from every `mj-app.json` found above a walked package and from mj.config `dynamicPackages` (passed by `mj codegen manifest`), which covers published installs.
- `mj codegen manifest` skips an app shell that the enclosing `mj dev workspace` dropped (`--drop MJ=packages/MJAPI,packages/MJExplorer`), instead of failing MJ's root `postbuild` and with it the whole workspace build. The dropped shell is never installed, so there is no dependency tree to scan; the host shell that replaces it generates its own manifest.

**CLI dev workspace and builds**

- `mj dev workspace --drop <member>=<path>[,<path>]` removes named packages from a member, so a distribution host's `--apps` shells (`apps/MJAPI`, `apps/MJExplorer`) can replace the MJ monorepo's same-named dev shells instead of the generator refusing the collision.
`mj dev workspace`: a lockfile-derived pin no longer breaks another member's packages, and the parent `build` no longer runs member roots' whole-repo builds.

- A pin is an override every consumer in its major receives, so it now never goes below an at-depth resolution a non-family package in any member's committed graph depends on (e.g. `parse5-sax-parser@8.0.1` → `parse5 8.1.1`). Above that floor it is the highest known version that satisfies every specifier the included importers declare; when none can (members exact-pin different versions, or a declared range sits below the floor) the highest version is pinned as before and the overridden specifiers are reported. A pin raised above every direct resolution is reported. Previously `parse5@^8: 8.0.1` (one member's direct dependency) broke Explorer's build.
- The generated root `build` script excludes every member root (`--filter=!<root name>`), so a member's own whole-repo `build` (MJ's turbo build) no longer runs inside the recursion, duplicating and racing the per-package builds. A nameless root with a `build` script is reported.
- `mj dev workspace doctor` no longer reports packages the parent `pnpm-workspace.yaml` negates (MJ's MJAPI, MJExplorer and Generated* shells under `--drop`) as not built. The negated globs are read into `WorkspaceStatus.ExcludedPackageGlobs` and the build-output census skips them.
- Builds no longer leave a package's source newer than its output, so `mj dev workspace doctor` stops reporting these packages stale right after a full build. MJCLI's `copy-regression-assets` now copies the citizen-builder template into `src/init-templates/` before `dist/`, and ComputerUse's `generate-prompt-parts` rewrites `prompt-parts.generated.ts` only when its content changed.

**Integration checks**

- IT128's teardown deletes a run's steps before its sub-agent runs. Deleting an `MJ: AI Agent Run Steps` row loads the record its `TargetLogID` points at, and the purge deleted each sub-agent run first, so every parent Sub-Agent step logged `Error in BaseEntity.Load(MJ: AI Agent Runs, …)` (one per sub-agent: PB8, PB9, PB11). The purge is `PurgeBenchmarkRunTree` in `benchmark-run-purge.ts`, with a unit test of its order.
- `fls-closeout.CO12` selects `EntityID` on its ViewID-only read of the audit trail, as CO19 already did. Without it the Record Changes projection cannot resolve the entity a row is about and fails closed for any caller denied a field on any field-security-enabled entity; on a host that enables field security elsewhere (`MJ: AI Agents`, BizApps Common's People) the unrestricted writer is such a caller, so its control read returned `ID` alone and the check failed.
- The scripted (TestLLM) agent runs of PB7–PB9 turn decision discovery off per run (`data.__agentTypePromptParams`, trusted run data), keeping the rest of the agent's own params. MJ ships Sage with `decisionsEnabled` and `decisionDiscovery` on, so every PB7 run started an `Agent discovery` decision call that reached the same TestLLM: it either took a scripted reply meant for a turn or timed out and added a failed Decision step, and PB7's step tree and stored bytes (PB18's ceiling) no longer matched what the benchmark measures.
- PB17's in-memory Redis L2 takes `WithKeyLock(key, category, work)`, the provider's real signature. It took `(key, fn)`, so `LocalCacheManager` passed the category string as the work: every one of PB17's 50 row deltas threw `fn is not a function`, was logged as `the in-place update of "MJ: Action Categories|_|_|0|0|pb17" failed`, and invalidated the slot, so PB17 timed the fallback instead of the in-place delta. The mock now lives in `pb17-mock-l2.ts`, typed with `satisfies` against the `RedisLocalStorageProvider` members it stands in for, so a drifted signature fails to compile.
- The RLS fixture discovery prefers an entity whose reads are cached (`AllowCaching`, a trusted server cache, no external data source) for its two-user divergent pair, and records the choice as `RlsFixture.CacheEligible`. RLS4 and RLS7 assert that the first user's read writes a RunViewCache slot; on a database whose first divergent entity is uncached (a host's `Committees: Committees`, `AllowCaching = 0`) no slot is ever written and both checks failed on that precondition. They now run against a cached entity, and skip with the reason only when no cached divergent entity exists.
