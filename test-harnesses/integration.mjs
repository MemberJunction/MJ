#!/usr/bin/env node
/**
 * Unified Dual-DBMS & World Integration Check Harness for MemberJunction.
 *
 * Registers EVERY `packages/IntegrationTests/checks/*.check.mjs` file under an
 * explicit execution tier so no security/RLS/domain check is ever orphaned:
 *   - `world`    : self-contained deterministic world-provider checks (zero DB required)
 *   - `db`       : dual-DBMS (SQL Server + PostgreSQL) real-database checks
 *   - `live-api` : checks requiring a live MJAPI endpoint alongside the database
 *
 * Usage:
 *   node test-harnesses/integration.mjs --list
 *   node test-harnesses/integration.mjs --tier world
 *   node test-harnesses/integration.mjs --tier db --shard=1/3
 *   node test-harnesses/integration.mjs --tier live-api
 *   node test-harnesses/integration.mjs --check public-edge-security
 *   node test-harnesses/integration.mjs --in-process --check editable-erd-and-live-diagrams
 */

import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHECKS_DIR = path.join(REPO_ROOT, 'packages/IntegrationTests/checks');

/**
 * Authoritative registry mapping every `*.check.mjs` check in
 * `packages/IntegrationTests/checks/` to its tier, source filename, and runner.
 * Enforced by `.github/scripts/check-unwired-integration-checks.mjs`.
 */
export const CHECK_REGISTRY = {
    // ── Tier: world (pure deterministic world-provider checks, no DB required) ──
    'editable-erd-and-live-diagrams': {
        file: 'editable-erd-and-live-diagrams.check.mjs',
        tier: 'world',
        run: async () => {
            const { runEditableErdAndLiveDiagramsCheck } = await import('../packages/IntegrationTests/checks/editable-erd-and-live-diagrams.check.mjs');
            return runEditableErdAndLiveDiagramsCheck((process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase());
        },
    },
    'livekit-green-room-gallery': {
        file: 'livekit-green-room-gallery.check.mjs',
        tier: 'world',
        run: async () => {
            const { runLiveKitGreenRoomGalleryCheck } = await import('../packages/IntegrationTests/checks/livekit-green-room-gallery.check.mjs');
            return runLiveKitGreenRoomGalleryCheck();
        },
    },
    'livekit-media-diagnostics': {
        file: 'livekit-media-diagnostics.check.mjs',
        tier: 'world',
        run: async () => {
            const { runLiveKitMediaDiagnosticsCheck } = await import('../packages/IntegrationTests/checks/livekit-media-diagnostics.check.mjs');
            return runLiveKitMediaDiagnosticsCheck();
        },
    },
    'livekit-protocol-bridge': {
        file: 'livekit-protocol-bridge.check.mjs',
        tier: 'world',
        run: async () => {
            const { runLiveKitProtocolBridgeCheck } = await import('../packages/IntegrationTests/checks/livekit-protocol-bridge.check.mjs');
            return runLiveKitProtocolBridgeCheck();
        },
    },
    'livekit-screen-share-annotations': {
        file: 'livekit-screen-share-annotations.check.mjs',
        tier: 'world',
        run: async () => {
            const { runLiveKitScreenShareAnnotationsCheck } = await import('../packages/IntegrationTests/checks/livekit-screen-share-annotations.check.mjs');
            return runLiveKitScreenShareAnnotationsCheck();
        },
    },
    'split-tests-slice4': {
        file: 'split-tests-slice4.check.mjs',
        tier: 'world',
        run: async () => {
            const testFile = path.join(CHECKS_DIR, 'split-tests-slice4.test.mjs');
            execFileSync(process.execPath, ['--test', testFile], {
                encoding: 'utf8',
                cwd: REPO_ROOT,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return { check: 'split-tests-slice4', platform: 'world', passed: true };
        },
    },
    'pages-slice7-multi-brand': {
        file: 'pages-slice7.check.mjs',
        tier: 'world',
        run: async () => {
            const checkUrl = new URL('../packages/IntegrationTests/checks/pages-slice7.check.mjs', import.meta.url).href;
            const worldUrl = new URL('../packages/IntegrationTests/world/pages-world.mjs', import.meta.url).href;
            const coreUrl = new URL('../packages/MJCore/dist/index.js', import.meta.url).href;
            const bkeUrl = new URL('../packages/MJCoreEntities/dist/index.js', import.meta.url).href;
            const script = `import { runPagesSlice7MultiBrandCheck } from ${JSON.stringify(checkUrl)}; import { CreateSqlDialectPagesProvider } from ${JSON.stringify(worldUrl)}; import { UserInfo } from ${JSON.stringify(coreUrl)}; import { BrandKitEngine } from ${JSON.stringify(bkeUrl)}; BrandKitEngine.Instance._provider = undefined; BrandKitEngine.Instance._loaded = false; const world = CreateSqlDialectPagesProvider({ UserInfo }); const report = await runPagesSlice7MultiBrandCheck(world); console.log(JSON.stringify({ check: "pages-slice7-multi-brand", platform: "world", passed: Boolean(report.passed), assertionsPassed: report.assertionsPassed }));`;
            const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: REPO_ROOT });
            return JSON.parse(stdout.trim().split('\n').pop());
        },
    },
    'marketing-core-slice8': {
        file: 'marketing-core-slice8.check.mjs',
        tier: 'world',
        worldGroup: 'marketing-core',
        run: async () => {
            const checkUrl = new URL('../packages/IntegrationTests/checks/marketing-core-slice8.check.mjs', import.meta.url).href;
            const provUrl = new URL('../packages/IntegrationTests/checks/marketing-core-slice8.provider.mjs', import.meta.url).href;
            const bkeUrl = new URL('../packages/MJCoreEntities/dist/index.js', import.meta.url).href;
            const script = `import { runMarketingCoreSlice8Check, buildMarketingCoreContextUser } from ${JSON.stringify(checkUrl)}; import { createMarketingCoreWorldProvider } from ${JSON.stringify(provUrl)}; import { BrandKitEngine } from ${JSON.stringify(bkeUrl)}; const provider = createMarketingCoreWorldProvider(); await BrandKitEngine.Instance.Config(true, buildMarketingCoreContextUser(), provider); const report = await runMarketingCoreSlice8Check(provider); console.log(JSON.stringify({ check: "marketing-core-slice8", platform: "world", passed: Boolean(report.passed), stages: report.stages }));`;
            const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: REPO_ROOT });
            return JSON.parse(stdout.trim().split('\n').pop());
        },
    },
    'marketing-core-web-studio': {
        file: 'marketing-core-slice8.check.mjs',
        tier: 'world',
        worldGroup: 'marketing-core',
        dependsOn: ['marketing-core-slice8'],
        run: async () => {
            const { runMarketingCoreWebStudioCrossPillarCheck } = await import('../packages/IntegrationTests/checks/marketing-core-slice8.check.mjs');
            return runMarketingCoreWebStudioCrossPillarCheck();
        },
    },

    // ── Tier: db (dual-DBMS SQL Server + PostgreSQL real-database checks) ───────
    'record-artifact-permissions': {
        file: 'record-artifact-permissions.check.mjs',
        tier: 'db',
        worldGroup: 'artifacts-docs',
        run: async () => {
            const { runRecordArtifactPermissionsCheck } = await import('../packages/IntegrationTests/checks/record-artifact-permissions.check.mjs');
            return runRecordArtifactPermissionsCheck();
        },
    },
    'promote-and-record-docs': {
        file: 'promote-and-record-docs.check.mjs',
        tier: 'db',
        worldGroup: 'artifacts-docs',
        dependsOn: ['record-artifact-permissions'],
        run: async () => {
            const { runPromoteAndRecordDocsCheck } = await import('../packages/IntegrationTests/checks/promote-and-record-docs.check.mjs');
            return runPromoteAndRecordDocsCheck();
        },
    },
    'delegated-search-and-citations': {
        file: 'delegated-search-and-citations.check.mjs',
        tier: 'db',
        worldGroup: 'artifacts-docs',
        dependsOn: ['promote-and-record-docs'],
        run: async () => {
            const { runDelegatedSearchAndCitationsCheck } = await import('../packages/IntegrationTests/checks/delegated-search-and-citations.check.mjs');
            return runDelegatedSearchAndCitationsCheck();
        },
    },
    's1-libs-component-resolution': {
        file: 's1-libs-component-resolution.check.mjs',
        tier: 'db',
        run: async () => {
            const { runS1LibsComponentResolutionCheck } = await import('../packages/IntegrationTests/checks/s1-libs-component-resolution.check.mjs');
            return runS1LibsComponentResolutionCheck();
        },
    },
    'data-explorer-user-views': {
        file: 'data-explorer-user-views.check.mjs',
        tier: 'db',
        run: async () => {
            const { runDataExplorerUserViewsCheck } = await import('../packages/IntegrationTests/checks/data-explorer-user-views.check.mjs');
            return runDataExplorerUserViewsCheck();
        },
    },
    'livekit-room-registry': {
        file: 'livekit-room-registry.check.mjs',
        tier: 'db',
        worldGroup: 'meet-livekit',
        dependsOn: ['mj-meet-world'],
        run: async () => {
            const { runLiveKitRoomRegistryCheck } = await import('../packages/IntegrationTests/checks/livekit-room-registry.check.mjs');
            return runLiveKitRoomRegistryCheck();
        },
    },
    'meeting-chat-rls-and-captions': {
        file: 'meeting-chat-rls-and-captions.check.mjs',
        tier: 'db',
        worldGroup: 'meet-livekit',
        dependsOn: ['livekit-room-registry'],
        run: async () => {
            const { runMeetingChatRlsAndCaptionsCheck } = await import('../packages/IntegrationTests/checks/meeting-chat-rls-and-captions.check.mjs');
            return runMeetingChatRlsAndCaptionsCheck();
        },
    },
    'mj-meet-world': {
        file: 'mj-meet-world.check.mjs',
        tier: 'db',
        worldGroup: 'meet-livekit',
        run: async () => {
            const { runMjMeetWorldCheck } = await import('../packages/IntegrationTests/checks/mj-meet-world.check.mjs');
            return runMjMeetWorldCheck();
        },
    },
    'guest-waiting-room-and-rls': {
        file: 'guest-waiting-room-and-rls.check.mjs',
        tier: 'db',
        worldGroup: 'meet-livekit',
        dependsOn: ['mj-meet-world'],
        run: async () => {
            const { runGuestWaitingRoomAndRlsCheck } = await import('../packages/IntegrationTests/checks/guest-waiting-room-and-rls.check.mjs');
            return runGuestWaitingRoomAndRlsCheck();
        },
    },
    'browser-extension-context': {
        file: 'browser-extension-context.check.mjs',
        tier: 'db',
        run: async () => {
            const { runBrowserExtensionContextCheck } = await import('../packages/IntegrationTests/checks/browser-extension-context.check.mjs');
            return runBrowserExtensionContextCheck();
        },
    },
    'brand-core-slice1': {
        file: 'brand-core-slice1.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        run: async () => {
            const { runBrandCoreSlice1DbCheck } = await import('../packages/IntegrationTests/checks/brand-core-slice1.check.mjs');
            return runBrandCoreSlice1DbCheck();
        },
    },
    'public-edge-security': {
        file: 'public-edge-security.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        dependsOn: ['brand-core-slice1'],
        run: async () => {
            const { runPublicEdgeSecurityDbCheck } = await import('../packages/IntegrationTests/checks/public-edge-security.check.mjs');
            return runPublicEdgeSecurityDbCheck();
        },
    },
    'comms-v2-consent-bridge': {
        file: 'comms-v2-consent-bridge.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        dependsOn: ['brand-core-slice1'],
        run: async () => {
            const { runCommsV2ConsentBridgeDbCheck } = await import('../packages/IntegrationTests/checks/comms-v2-consent-bridge.check.mjs');
            return runCommsV2ConsentBridgeDbCheck();
        },
    },
    'visitors-engagement-lifecycle': {
        file: 'visitors-engagement-lifecycle.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        dependsOn: ['brand-core-slice1'],
        run: async () => {
            const { runVisitorEngagementLifecycleDbCheck } = await import('../packages/IntegrationTests/checks/visitors-engagement-lifecycle.check.mjs');
            return runVisitorEngagementLifecycleDbCheck();
        },
    },
    'workflow-enrollment-slice6': {
        file: 'workflow-enrollment-slice6.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        dependsOn: ['visitors-engagement-lifecycle'],
        run: async () => {
            const { runWorkflowEnrollmentSlice6DbCheck } = await import('../packages/IntegrationTests/checks/workflow-enrollment-slice6.check.mjs');
            return runWorkflowEnrollmentSlice6DbCheck();
        },
    },
    'pages-slice7': {
        file: 'pages-slice7.check.mjs',
        tier: 'db',
        worldGroup: 'marketing-pages',
        dependsOn: ['brand-core-slice1'],
        run: async () => {
            const { runPagesSlice7DbCheck } = await import('../packages/IntegrationTests/checks/pages-slice7.check.mjs');
            return runPagesSlice7DbCheck();
        },
    },
    'realtime-wait-for-ready': {
        file: 'realtime-wait-for-ready.check.mjs',
        tier: 'db',
        worldGroup: 'realtime-rooms',
        run: async () => {
            const { runRealtimeWaitForReadyCheck } = await import('../packages/IntegrationTests/checks/realtime-wait-for-ready.check.mjs');
            return runRealtimeWaitForReadyCheck();
        },
    },
    'coagent-prompt-run-rls': {
        file: 'coagent-prompt-run-rls.check.mjs',
        tier: 'db',
        run: async () => {
            const { runCoAgentPromptRunRlsCheck } = await import('../packages/IntegrationTests/checks/coagent-prompt-run-rls.check.mjs');
            return runCoAgentPromptRunRlsCheck();
        },
    },
    'realtime-greeting-and-room-close': {
        file: 'realtime-greeting-and-room-close.check.mjs',
        tier: 'db',
        worldGroup: 'realtime-rooms',
        dependsOn: ['realtime-wait-for-ready'],
        run: async () => {
            const { runRealtimeGreetingAndRoomCloseCheck } = await import('../packages/IntegrationTests/checks/realtime-greeting-and-room-close.check.mjs');
            return runRealtimeGreetingAndRoomCloseCheck();
        },
    },
    'room-observation-intervention': {
        file: 'room-observation-intervention.check.mjs',
        tier: 'db',
        worldGroup: 'realtime-rooms',
        dependsOn: ['realtime-greeting-and-room-close'],
        run: async () => {
            const { runRoomObservationInterventionCheck } = await import('../packages/IntegrationTests/checks/room-observation-intervention.check.mjs');
            return runRoomObservationInterventionCheck();
        },
    },
    'room-handoff-context': {
        file: 'room-handoff-context.check.mjs',
        tier: 'db',
        worldGroup: 'realtime-rooms',
        dependsOn: ['room-observation-intervention'],
        run: async () => {
            const { runRoomHandoffContextCheck } = await import('../packages/IntegrationTests/checks/room-handoff-context.check.mjs');
            return runRoomHandoffContextCheck();
        },
    },
    'egress-recording-registration': {
        file: 'egress-recording-registration.check.mjs',
        tier: 'db',
        worldGroup: 'meet-livekit',
        dependsOn: ['mj-meet-world'],
        run: async () => {
            const { runEgressRecordingRegistrationCheck } = await import('../packages/IntegrationTests/checks/egress-recording-registration.check.mjs');
            return runEgressRecordingRegistrationCheck();
        },
    },
    'inbox-background-sync': {
        file: 'inbox-background-sync.check.mjs',
        tier: 'db',
        run: async () => {
            const checkFile = path.join(CHECKS_DIR, 'inbox-background-sync.check.mjs');
            const platform = (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase();
            execFileSync(process.execPath, [checkFile], {
                encoding: 'utf8',
                cwd: REPO_ROOT,
                maxBuffer: 32 * 1024 * 1024,
                env: {
                    ...process.env,
                    DB_PLATFORM: platform,
                    MJ_LIVE_DB_INTEGRATION_TEST: '1',
                },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return {
                check: 'inbox-background-sync',
                platform,
                passed: true,
            };
        },
    },

    // ── Tier: live-api (DB + live MJAPI/Inbox checks) ───────────────────────────
    'inbox-front-door-revocation': {
        file: 'inbox-front-door-revocation.check.mjs',
        tier: 'live-api',
        worldGroup: 'inbox-live',
        dependsOn: ['unified-inbox-v3'],
        run: async () => {
            const { runInboxFrontDoorLiveCheck } = await import('../packages/IntegrationTests/checks/inbox-front-door-revocation.check.mjs');
            const report = await runInboxFrontDoorLiveCheck();
            const hasFailures =
                report?.passed === false ||
                Number(report?.failed ?? 0) > 0 ||
                (Array.isArray(report?.checksFailed) && report.checksFailed.length > 0) ||
                (Array.isArray(report?.errors) && report.errors.length > 0);
            const hasPassSignal =
                report?.passed === true ||
                (Array.isArray(report?.checksPassed) && report.checksPassed.length > 0);
            return {
                check: 'inbox-front-door-revocation',
                platform: (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
                passed: !hasFailures && hasPassSignal,
                checksPassed: report?.checksPassed ?? [],
            };
        },
    },
    'unified-inbox-v3': {
        file: 'unified-inbox-v3.check.mjs',
        tier: 'live-api',
        worldGroup: 'inbox-live',
        run: async () => {
            const { runUnifiedInboxV3LiveCheck } = await import('../packages/IntegrationTests/checks/unified-inbox-v3.check.mjs');
            const report = await runUnifiedInboxV3LiveCheck();
            const hasFailures =
                report?.passed === false ||
                Number(report?.failed ?? 0) > 0 ||
                (Array.isArray(report?.checksFailed) && report.checksFailed.length > 0) ||
                (Array.isArray(report?.errors) && report.errors.length > 0);
            const hasPassSignal =
                report?.passed === true ||
                Number(report?.passedCount ?? 0) > 0 ||
                (Array.isArray(report?.checksPassed) && report.checksPassed.length > 0);
            return {
                check: 'unified-inbox-v3',
                platform: (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
                passed: !hasFailures && hasPassSignal,
                report,
            };
        },
    },
};

/**
 * Parse a 1-indexed shard spec of the form `K/N` (e.g. `1/3`).
 */
export function ParseShardSpec(spec) {
    if (typeof spec !== 'string' || !/^\d+\/\d+$/.test(spec.trim())) {
        throw new Error(`Invalid --shard spec '${String(spec)}'. Expected K/N (1-indexed), e.g. 1/3.`);
    }
    const [indexStr, totalStr] = spec.trim().split('/');
    const index = Number(indexStr);
    const total = Number(totalStr);
    if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
        throw new Error(`Invalid --shard bounds '${spec}': index must satisfy 1 <= index <= total.`);
    }
    return { index, total };
}

/**
 * Deterministic topological ordering of `names` respecting `entry.dependsOn`
 * edges within `names` (preserves input order as tie-breaker). Throws on
 * unknown dependencies or cycles so broken DAGs fail loudly.
 */
export function ResolveExecutionOrder(names, registry = CHECK_REGISTRY) {
    const selectedSet = new Set(names);
    const orderIndex = new Map(names.map((n, i) => [n, i]));
    const inDegree = new Map();
    const dependents = new Map();

    for (const name of names) {
        const entry = registry[name];
        if (!entry) {
            throw new Error(`Unknown check '${name}' in execution order resolution.`);
        }
        inDegree.set(name, 0);
        dependents.set(name, []);
    }

    for (const name of names) {
        const deps = Array.isArray(registry[name].dependsOn) ? registry[name].dependsOn : [];
        for (const dep of deps) {
            if (!registry[dep]) {
                throw new Error(`Check '${name}' depends on unknown check '${dep}'.`);
            }
            if (!selectedSet.has(dep)) {
                continue;
            }
            inDegree.set(name, (inDegree.get(name) ?? 0) + 1);
            dependents.get(dep).push(name);
        }
    }

    const ready = names
        .filter((n) => (inDegree.get(n) ?? 0) === 0)
        .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const ordered = [];

    while (ready.length > 0) {
        const current = ready.shift();
        ordered.push(current);
        for (const next of dependents.get(current) ?? []) {
            const deg = (inDegree.get(next) ?? 0) - 1;
            inDegree.set(next, deg);
            if (deg === 0) {
                ready.push(next);
                ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
            }
        }
    }

    if (ordered.length !== names.length) {
        const stuck = names.filter((n) => !ordered.includes(n));
        throw new Error(`Dependency cycle detected among integration checks: ${stuck.join(', ')}`);
    }
    return ordered;
}

/**
 * Partition topologically-ordered checks into `totalShards` balanced shards
 * while keeping every connected `worldGroup` / `dependsOn` component intact
 * on a single shard in strict topological order.
 */
export function PartitionIntoShards(names, totalShards, registry = CHECK_REGISTRY) {
    if (!Number.isInteger(totalShards) || totalShards < 1) {
        throw new Error(`totalShards must be a positive integer, got ${String(totalShards)}`);
    }
    const ordered = ResolveExecutionOrder(names, registry);
    const parent = new Map(ordered.map((n) => [n, n]));
    const find = (x) => {
        let root = x;
        while (parent.get(root) !== root) root = parent.get(root);
        let cur = x;
        while (cur !== root) {
            const nxt = parent.get(cur);
            parent.set(cur, root);
            cur = nxt;
        }
        return root;
    };
    const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(rb, ra);
    };

    const groupLeader = new Map();
    const orderedSet = new Set(ordered);
    for (const name of ordered) {
        const entry = registry[name];
        if (entry.worldGroup) {
            if (groupLeader.has(entry.worldGroup)) {
                union(groupLeader.get(entry.worldGroup), name);
            } else {
                groupLeader.set(entry.worldGroup, name);
            }
        }
        for (const dep of entry.dependsOn ?? []) {
            if (orderedSet.has(dep)) {
                union(dep, name);
            }
        }
    }

    // Collect atomic units preserving topological order inside each unit.
    const unitMap = new Map();
    for (const name of ordered) {
        const root = find(name);
        if (!unitMap.has(root)) unitMap.set(root, []);
        unitMap.get(root).push(name);
    }

    // Longest-Processing-Time-First (largest unit first, deterministic tie-break by first check name)
    const units = [...unitMap.values()].sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
    const shards = Array.from({ length: totalShards }, () => []);
    for (const unit of units) {
        let bestIdx = 0;
        for (let i = 1; i < shards.length; i++) {
            if (shards[i].length < shards[bestIdx].length) {
                bestIdx = i;
            }
        }
        shards[bestIdx].push(...unit);
    }
    return shards;
}

function parseArgs(argv) {
    const selected = [];
    let tier = null;
    let listOnly = false;
    let inProcess = false;
    let shard = null;
    for (let i = 2; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--check') {
            if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
                console.error('[integration-harness] --check requires a check name.');
                process.exit(2);
            }
            selected.push(argv[++i]);
        } else if (arg.startsWith('--check=')) {
            selected.push(arg.slice('--check='.length));
        } else if (arg === '--tier') {
            if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
                console.error('[integration-harness] --tier requires a tier name (world, db, live-api, all).');
                process.exit(2);
            }
            tier = argv[++i];
        } else if (arg.startsWith('--tier=')) {
            tier = arg.slice('--tier='.length);
        } else if (arg === '--shard') {
            if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
                console.error('[integration-harness] --shard requires a K/N value (e.g. --shard 1/3).');
                process.exit(2);
            }
            shard = ParseShardSpec(argv[++i]);
        } else if (arg.startsWith('--shard=')) {
            shard = ParseShardSpec(arg.slice('--shard='.length));
        } else if (arg === '--list') {
            listOnly = true;
        } else if (arg === '--in-process') {
            inProcess = true;
        }
    }
    return { selected, tier, listOnly, inProcess, shard };
}

function resolveSelectedNames(selected, tier, shard = null) {
    let rawNames;
    if (selected.length > 0) {
        for (const name of selected) {
            if (!CHECK_REGISTRY[name]) {
                console.error(`[integration-harness] Unknown check '${name}'. Available: ${Object.keys(CHECK_REGISTRY).join(', ')}`);
                process.exit(2);
            }
        }
        rawNames = selected;
    } else if (!tier || tier === 'all') {
        rawNames = Object.keys(CHECK_REGISTRY);
    } else {
        const validTiers = new Set(['world', 'db', 'live-api']);
        if (!validTiers.has(tier)) {
            console.error(`[integration-harness] Unknown tier '${tier}'. Valid: world, db, live-api, all`);
            process.exit(2);
        }
        rawNames = Object.entries(CHECK_REGISTRY)
            .filter(([, meta]) => meta.tier === tier)
            .map(([name]) => name);
    }

    // Note: `worldGroup` co-locates checks touching the same domain schema/world on one shard
    // to prevent cross-shard DDL/fixture contention, while `dependsOn` enforces deterministic
    // base-slice-first ordering inside full tier runs; each check remains self-contained when
    // invoked individually via `--check`.
    const ordered = ResolveExecutionOrder(rawNames, CHECK_REGISTRY);
    if (!shard) {
        return ordered;
    }
    const shards = PartitionIntoShards(ordered, shard.total, CHECK_REGISTRY);
    return shards[shard.index - 1] ?? [];
}

function normalizeResult(name, entry, res, durationMs) {
    const passed = Boolean(res && (res.passed === true || (res.passed !== false && res.ok === true)));
    return {
        check: name,
        file: entry.file,
        tier: entry.tier,
        platform: res?.platform ?? (entry.tier === 'world' ? 'world' : (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase()),
        passed,
        durationMs,
        ...(res && typeof res === 'object' ? res : {}),
        passed, // ensure normalized boolean wins
    };
}

async function runSingleCheckInProcess(name) {
    const entry = CHECK_REGISTRY[name];
    if (!entry) {
        console.error(`[integration-harness] Unknown check '${name}'. Available: ${Object.keys(CHECK_REGISTRY).join(', ')}`);
        process.exit(2);
    }
    const started = Date.now();
    try {
        const res = await entry.run();
        return normalizeResult(name, entry, res, Date.now() - started);
    } catch (err) {
        return {
            check: name,
            file: entry.file,
            tier: entry.tier,
            platform: entry.tier === 'world' ? 'world' : (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
            passed: false,
            durationMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}

function runCheckInSubprocess(name) {
    const entry = CHECK_REGISTRY[name];
    const started = Date.now();
    try {
        const stdout = execFileSync(
            process.execPath,
            [fileURLToPath(import.meta.url), '--in-process', '--check', name],
            {
                encoding: 'utf8',
                cwd: REPO_ROOT,
                maxBuffer: 32 * 1024 * 1024,
                env: process.env,
            }
        );
        const parsed = extractLastJsonObject(stdout);
        if (parsed && Array.isArray(parsed.results) && parsed.results.length > 0) {
            return parsed.results[0];
        }
        return {
            check: name,
            file: entry.file,
            tier: entry.tier,
            platform: entry.tier === 'world' ? 'world' : (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
            passed: false,
            durationMs: Date.now() - started,
            error: 'Subprocess produced no parseable JSON summary',
        };
    } catch (err) {
        const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
        const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
        const parsed = extractLastJsonObject(stdout);
        const childDiag = parsed && Array.isArray(parsed.results) && parsed.results.length > 0 ? parsed.results[0] : null;
        const exitDetail = err?.signal ? `signal ${err.signal}` : `exit code ${err?.status ?? 1}`;
        // H7: A subprocess exiting non-zero or by signal MUST always fail — preserve parsed JSON only as diagnostics.
        return {
            check: name,
            file: entry.file,
            tier: entry.tier,
            platform: childDiag?.platform ?? (entry.tier === 'world' ? 'world' : (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase()),
            passed: false,
            durationMs: childDiag?.durationMs ?? (Date.now() - started),
            error: childDiag?.error || `Subprocess exited unsuccessfully (${exitDetail}): ${(stderr || err?.message || 'unknown error').trim().slice(0, 800)}`,
            ...(childDiag ? { diagnostics: childDiag } : {}),
        };
    }
}

function extractLastJsonObject(text) {
    const marker = text.lastIndexOf('\n{\n');
    const fromStart = marker >= 0 ? text.slice(marker + 1) : text.trim();
    // Background work can still log after the summary, so stop at the summary's own closing brace.
    const close = fromStart.search(/\n\}(?:\r?\n|$)/);
    const candidate = close >= 0 ? fromStart.slice(0, close + 2) : fromStart;
    try {
        return JSON.parse(candidate);
    } catch {
        return null;
    }
}

async function main() {
    const { selected, tier, listOnly, inProcess, shard } = parseArgs(process.argv);
    const names = resolveSelectedNames(selected, tier, shard);

    if (listOnly) {
        const listing = names.map((name) => ({
            check: name,
            file: CHECK_REGISTRY[name].file,
            tier: CHECK_REGISTRY[name].tier,
            ...(CHECK_REGISTRY[name].worldGroup ? { worldGroup: CHECK_REGISTRY[name].worldGroup } : {}),
            ...(CHECK_REGISTRY[name].dependsOn ? { dependsOn: CHECK_REGISTRY[name].dependsOn } : {}),
        }));
        console.log(
            JSON.stringify(
                {
                    total: listing.length,
                    ...(shard ? { shard: `${shard.index}/${shard.total}` } : {}),
                    checks: listing,
                },
                null,
                2
            )
        );
        return;
    }

    const isolate = !inProcess && names.length > 1;
    const results = [];
    let allPassed = true;

    for (const name of names) {
        if (!CHECK_REGISTRY[name]) {
            console.error(`[integration-harness] Unknown check '${name}'. Available: ${Object.keys(CHECK_REGISTRY).join(', ')}`);
            process.exit(2);
        }
        const res = isolate ? runCheckInSubprocess(name) : await runSingleCheckInProcess(name);
        if (!res.passed) {
            allPassed = false;
        }
        results.push(res);
    }

    console.log(
        JSON.stringify(
            {
                passed: allPassed,
                platform: (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
                tier: tier ?? (selected.length > 0 ? 'custom' : 'all'),
                ...(shard ? { shard: `${shard.index}/${shard.total}` } : {}),
                checksRun: results.length,
                checksPassed: results.filter((r) => r.passed).length,
                checksFailed: results.filter((r) => !r.passed).length,
                results,
            },
            null,
            2
        )
    );

    if (!allPassed) {
        process.exit(1);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    await main();
}
