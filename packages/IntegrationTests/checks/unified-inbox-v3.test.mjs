import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    buildLoomAppendItems,
    countSeededUnifiedInboxWorldRecords,
    loadUnifiedInboxFixture,
    UNIFIED_INBOX_WORLD,
} from '../world/unified-inbox-world.mjs';
import { runUnifiedInboxV3LiveCheck } from './unified-inbox-v3.check.mjs';

const RFC4122_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Unified Inbox v3 — Deterministic Integration Test World & Live DB Suite', () => {
    it('defines a complete, deterministic RFC-4122 world with reserved .example domains and all 4+1 sources', () => {
        const fixture = loadUnifiedInboxFixture();
        assert.equal(fixture.Mailbox, 'inbox.exec@meridian.example');
        assert.equal(UNIFIED_INBOX_WORLD.principals.exec.Email, 'inbox.exec@meridian.example');
        assert.equal(UNIFIED_INBOX_WORLD.principals.restricted.Email, 'inbox.restricted@meridian.example');

        // Verify all deterministic UUIDs are valid RFC-4122 and distinct
        const uuids = [
            UNIFIED_INBOX_WORLD.principals.exec.ID,
            UNIFIED_INBOX_WORLD.principals.restricted.ID,
            UNIFIED_INBOX_WORLD.principals.collaborator.ID,
            UNIFIED_INBOX_WORLD.roles.execGovernanceRole.ID,
            UNIFIED_INBOX_WORLD.roles.restrictedAnalystRole.ID,
            UNIFIED_INBOX_WORLD.connectedAccount.UserConnectedAccountID,
            UNIFIED_INBOX_WORLD.collaboration.ConversationID,
            UNIFIED_INBOX_WORLD.collaboration.ResourcePermissionID,
            ...UNIFIED_INBOX_WORLD.collaboration.Details.map((d) => d.ID),
            UNIFIED_INBOX_WORLD.confidentialTarget.ID,
            UNIFIED_INBOX_WORLD.governancePolicies.OrgPolicyID,
            UNIFIED_INBOX_WORLD.governancePolicies.RolePolicyID,
            UNIFIED_INBOX_WORLD.governancePolicies.UserPolicyID,
            UNIFIED_INBOX_WORLD.rules.SecurityRuleID,
            UNIFIED_INBOX_WORLD.prompts.OrgTriagePromptID,
            UNIFIED_INBOX_WORLD.prompts.UserTriagePromptID,
            UNIFIED_INBOX_WORLD.agent.AgentID,
            UNIFIED_INBOX_WORLD.agent.AgentRunID,
            UNIFIED_INBOX_WORLD.agent.ActionExecutionLogID,
        ];
        assert.equal(new Set(uuids.map((id) => id.toLowerCase())).size, uuids.length, 'World UUIDs must be unique');
        for (const id of uuids) {
            assert.match(id, RFC4122_UUID_REGEX, `Invalid RFC-4122 UUID: ${id}`);
        }

        // Verify all 4 virtual sources exist in the checked-in fixture bundle
        assert.ok(fixture.Messages.length >= 3, 'Fixture must include Fake Email threads');
        assert.ok(fixture.Events.length >= 2, 'Fixture must include Fake Calendar events');
        assert.ok(
            fixture.Events.some((e) => Array.isArray(e.ConflictsWithEventIDs) && e.ConflictsWithEventIDs.length > 0),
            'Fixture must include a Calendar conflict',
        );
        assert.ok(
            fixture.SlackChannels.some((c) => c.IsBusy === true),
            'Fixture must include a busy Fake Slack channel',
        );
        assert.ok(fixture.SlackMessages.length >= 7, 'Fixture must include Fake Slack messages');
        assert.ok(
            fixture.TeamsChats.some((c) => c.ChatType === 'OneOnOne'),
            'Fixture must include a 1:1 Fake Teams chat',
        );
        assert.ok(fixture.TeamsMessages.length >= 1, 'Fixture must include Fake Teams messages');

        // Verify all email domains in the fixture & world are reserved `.example` domains
        const serialized = JSON.stringify({ world: UNIFIED_INBOX_WORLD, fixture, loom: buildLoomAppendItems() });
        for (const [, domain] of serialized.matchAll(/[a-z0-9._+-]+@([a-z0-9-]+\.[a-z0-9.-]+)/gi)) {
            assert.ok(
                domain.endsWith('.example'),
                `Non-reserved domain found in synthetic fixture: ${domain}`,
            );
        }
        assert.ok(countSeededUnifiedInboxWorldRecords() >= 25);
    });

    const dbOnlyOptOut = process.env.UNIFIED_INBOX_IT_SKIP_LIVE_API === '1';
    let liveReport = null;

    it('passes all 7 Unified Inbox v3 deterministic checks + Loom continuous-append sync against live DB & live MJAPI', async () => {
        liveReport = await runUnifiedInboxV3LiveCheck({
            requireLiveApi: !dbOnlyOptOut,
            skipLiveApi: dbOnlyOptOut,
        });
        assert.equal(liveReport.passed, true);
        assert.ok(liveReport.assertionsPassed >= 10, `Expected >= 10 core assertions, got ${liveReport.assertionsPassed}`);
        for (const requiredAssertion of [
            'check-1a-multi-source-sync-and-uca-binding',
            'check-1b-loom-continuous-append-preserves-state',
            'check-2-ro3-full-round-trip-and-bidirectional-writeback',
            'check-2b-ro3-typed-slack-teams-compose-and-calendar-rsvp',
            'check-3-external-audience-guardrail-and-10s-undo-outbox',
            'check-3b-discard-draft-personal-and-org-shared',
            'check-4-3tier-monotonic-governance-and-agent-action-approval',
            'check-4b-bound-reply-forward-source-immutability-and-direct-create-guard',
            'check-5-t0-self-linking-and-live-fls-rls-isolation',
            'check-6-private-link-vs-click-to-redact-shared-snapshot',
            'check-6b-attach-skips-unsent-and-discard-handles-links',
            'check-7a-deterministic-rules-zero-ai-calls',
            'check-7b-swappable-ai-triage-hook-before-agent-extensions',
        ]) {
            assert.ok(
                liveReport.assertions.includes(requiredAssertion),
                `Missing required assertion: ${requiredAssertion}`,
            );
        }
    });

    it('executes authenticated GraphQL RO-3 checks against live MJAPI on GRAPHQL_PORT=4135', (t) => {
        if (dbOnlyOptOut) {
            t.skip('Explicit DB-only opt-out via UNIFIED_INBOX_IT_SKIP_LIVE_API=1 (live MJAPI wire check skipped)');
            return;
        }
        assert.ok(liveReport, 'Expected live integration report to be populated');
        assert.equal(liveReport.liveMjApiSkipped, false);
        assert.equal(liveReport.liveMjApiReached, true, 'Live MJAPI must be reachable on GRAPHQL_PORT=4135');
        assert.equal(liveReport.liveMjApiAuthenticated, true, 'Live MJAPI probe must execute authenticated GraphQL checks');
        for (const wireAssertion of [
            'graphql-ro3-fail-closed-unauthenticated',
            'graphql-ro3-Inbox.ListChannels',
            'graphql-ro3-Inbox.ListThreads',
            'graphql-ro3-Inbox.GetEffectiveGovernancePolicy',
        ]) {
            assert.ok(
                liveReport.assertions.includes(wireAssertion),
                `Missing required live MJAPI GraphQL assertion: ${wireAssertion}`,
            );
        }
    });
});
