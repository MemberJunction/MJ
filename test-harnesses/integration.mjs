#!/usr/bin/env node
/**
 * Dual-DBMS integration test harness for Phase 0 MJ Docs Unification checks (and later slices,
 * e.g. `workflow-enrollment-slice6`).
 *
 * Usage:
 *   node test-harnesses/integration.mjs --check record-artifact-permissions
 *   node test-harnesses/integration.mjs
 */

import 'dotenv/config';
import { runRecordArtifactPermissionsCheck } from '../packages/IntegrationTests/checks/record-artifact-permissions.check.mjs';
import { runPromoteAndRecordDocsCheck } from '../packages/IntegrationTests/checks/promote-and-record-docs.check.mjs';
import { runDelegatedSearchAndCitationsCheck } from '../packages/IntegrationTests/checks/delegated-search-and-citations.check.mjs';
import { runS1LibsComponentResolutionCheck } from '../packages/IntegrationTests/checks/s1-libs-component-resolution.check.mjs';
import { runDataExplorerUserViewsCheck } from '../packages/IntegrationTests/checks/data-explorer-user-views.check.mjs';
import { runLiveKitRoomRegistryCheck } from '../packages/IntegrationTests/checks/livekit-room-registry.check.mjs';
import { runMeetingChatRlsAndCaptionsCheck } from '../packages/IntegrationTests/checks/meeting-chat-rls-and-captions.check.mjs';
import { runGuestWaitingRoomAndRlsCheck } from '../packages/IntegrationTests/checks/guest-waiting-room-and-rls.check.mjs';
import { runBrowserExtensionContextCheck } from '../packages/IntegrationTests/checks/browser-extension-context.check.mjs';
import { runBrandCoreSlice1DbCheck } from '../packages/IntegrationTests/checks/brand-core-slice1.check.mjs';
import { runPublicEdgeSecurityDbCheck } from '../packages/IntegrationTests/checks/public-edge-security.check.mjs';
import { runCommsV2ConsentBridgeDbCheck } from '../packages/IntegrationTests/checks/comms-v2-consent-bridge.check.mjs';
import { runVisitorEngagementLifecycleDbCheck } from '../packages/IntegrationTests/checks/visitors-engagement-lifecycle.check.mjs';
import { runWorkflowEnrollmentSlice6DbCheck } from '../packages/IntegrationTests/checks/workflow-enrollment-slice6.check.mjs';
import { runPagesSlice7DbCheck } from '../packages/IntegrationTests/checks/pages-slice7.check.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runRealtimeWaitForReadyCheck } from '../packages/IntegrationTests/checks/realtime-wait-for-ready.check.mjs';
import { runCoAgentPromptRunRlsCheck } from '../packages/IntegrationTests/checks/coagent-prompt-run-rls.check.mjs';
import { runRealtimeGreetingAndRoomCloseCheck } from '../packages/IntegrationTests/checks/realtime-greeting-and-room-close.check.mjs';
import { runRoomObservationInterventionCheck } from '../packages/IntegrationTests/checks/room-observation-intervention.check.mjs';
import { runRoomHandoffContextCheck } from '../packages/IntegrationTests/checks/room-handoff-context.check.mjs';
import { runEgressRecordingRegistrationCheck } from '../packages/IntegrationTests/checks/egress-recording-registration.check.mjs';

const CHECKS = {
    'record-artifact-permissions': runRecordArtifactPermissionsCheck,
    'promote-and-record-docs': runPromoteAndRecordDocsCheck,
    'delegated-search-and-citations': runDelegatedSearchAndCitationsCheck,
    's1-libs-component-resolution': runS1LibsComponentResolutionCheck,
    'data-explorer-user-views': runDataExplorerUserViewsCheck,
    'livekit-room-registry': runLiveKitRoomRegistryCheck,
    'meeting-chat-rls-and-captions': runMeetingChatRlsAndCaptionsCheck,
    'mj-meet-world': async () => {
        const { runMjMeetWorldCheck } = await import('../packages/IntegrationTests/checks/mj-meet-world.check.mjs');
        return runMjMeetWorldCheck();
    },
    'guest-waiting-room-and-rls': runGuestWaitingRoomAndRlsCheck,
    'browser-extension-context': runBrowserExtensionContextCheck,
    'brand-core-slice1': runBrandCoreSlice1DbCheck,
    'public-edge-security': runPublicEdgeSecurityDbCheck,
    'comms-v2-consent-bridge': runCommsV2ConsentBridgeDbCheck,
    'visitors-engagement-lifecycle': runVisitorEngagementLifecycleDbCheck,
    'workflow-enrollment-slice6': () => runWorkflowEnrollmentSlice6DbCheck(),
    'pages-slice7': () => runPagesSlice7DbCheck(),
    'pages-slice7-multi-brand': async () => {
        const checkUrl = new URL('../packages/IntegrationTests/checks/pages-slice7.check.mjs', import.meta.url).href;
        const worldUrl = new URL('../packages/IntegrationTests/world/pages-world.mjs', import.meta.url).href;
        const coreUrl = new URL('../packages/MJCore/dist/index.js', import.meta.url).href;
        const bkeUrl = new URL('../packages/MJCoreEntities/dist/index.js', import.meta.url).href;
        const script = `import { runPagesSlice7MultiBrandCheck } from ${JSON.stringify(checkUrl)}; import { CreateSqlDialectPagesProvider } from ${JSON.stringify(worldUrl)}; import { UserInfo } from ${JSON.stringify(coreUrl)}; import { BrandKitEngine } from ${JSON.stringify(bkeUrl)}; BrandKitEngine.Instance._provider = undefined; BrandKitEngine.Instance._loaded = false; const world = CreateSqlDialectPagesProvider({ UserInfo }); const report = await runPagesSlice7MultiBrandCheck(world); console.log(JSON.stringify({ check: "pages-slice7-multi-brand", platform: "world", passed: Boolean(report.passed), assertionsPassed: report.assertionsPassed }));`;
        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
        return JSON.parse(stdout.trim().split('\n').pop());
    },
    'marketing-core-slice8': async () => {
        const checkUrl = new URL('../packages/IntegrationTests/checks/marketing-core-slice8.check.mjs', import.meta.url).href;
        const provUrl = new URL('../packages/IntegrationTests/checks/marketing-core-slice8.provider.mjs', import.meta.url).href;
        const bkeUrl = new URL('../packages/MJCoreEntities/dist/index.js', import.meta.url).href;
        const script = `import { runMarketingCoreSlice8Check, buildMarketingCoreContextUser } from ${JSON.stringify(checkUrl)}; import { createMarketingCoreWorldProvider } from ${JSON.stringify(provUrl)}; import { BrandKitEngine } from ${JSON.stringify(bkeUrl)}; const provider = createMarketingCoreWorldProvider(); await BrandKitEngine.Instance.Config(true, buildMarketingCoreContextUser(), provider); const report = await runMarketingCoreSlice8Check(provider); console.log(JSON.stringify({ check: "marketing-core-slice8", platform: "world", passed: Boolean(report.passed), stages: report.stages }));`;
        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
        return JSON.parse(stdout.trim().split('\n').pop());
    },
    'marketing-core-web-studio': async () => {
        const { runMarketingCoreWebStudioCrossPillarCheck } = await import('../packages/IntegrationTests/checks/marketing-core-slice8.check.mjs');
        return runMarketingCoreWebStudioCrossPillarCheck();
    },
    'realtime-wait-for-ready': runRealtimeWaitForReadyCheck,
    'coagent-prompt-run-rls': runCoAgentPromptRunRlsCheck,
    'realtime-greeting-and-room-close': runRealtimeGreetingAndRoomCloseCheck,
    'room-observation-intervention': runRoomObservationInterventionCheck,
    'room-handoff-context': runRoomHandoffContextCheck,
    'egress-recording-registration': runEgressRecordingRegistrationCheck,
};

function parseArgs(argv) {
    const selected = [];
    for (let i = 2; i < argv.length; i++) {
        if (argv[i] === '--check' && argv[i + 1]) {
            selected.push(argv[i + 1]);
            i++;
        } else if (argv[i].startsWith('--check=')) {
            selected.push(argv[i].slice('--check='.length));
        }
    }
    return selected.length > 0 ? selected : Object.keys(CHECKS);
}

const selectedNames = parseArgs(process.argv);
const results = [];
let allPassed = true;

for (const name of selectedNames) {
    const fn = CHECKS[name];
    if (!fn) {
        console.error(`[integration-harness] Unknown check '${name}'. Available: ${Object.keys(CHECKS).join(', ')}`);
        process.exit(2);
    }
    try {
        const res = await fn();
        results.push(res);
    } catch (err) {
        allPassed = false;
        results.push({
            check: name,
            platform: (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
            passed: false,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

console.log(
    JSON.stringify(
        {
            passed: allPassed,
            platform: (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase(),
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
