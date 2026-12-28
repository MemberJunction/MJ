import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInboxFrontDoorLiveCheck } from './inbox-front-door-revocation.check.mjs';

describe('Inbox Front Door Phase 1 & Phase 2 — Real DB Deterministic Integration Suite', () => {
    it('enforces Personal Graph RLS + outbound-only + agent binding guard, MJ: User Views, ExtendedType=Email, zero-prose vectors, and revocation cleanup against live DB', async () => {
        const report = await runInboxFrontDoorLiveCheck();
        console.log(`[InboxFrontDoor Live DB=${process.env.DB_PLATFORM ?? "sqlserver"}] p50=${report.frontDoorP50Ms}ms p95=${report.frontDoorP95Ms}ms concurrentP95=${report.frontDoorConcurrentP95Ms}ms browserP95=${report.browserOpenRenderP95Ms}ms combinedE2EP95=${report.combinedEndToEndOpenRenderP95Ms}ms checks=${report.checksPassed.join(",")}`);
        assert.ok(report.checksPassed.includes('personal_graph_rls_outbound_only_and_agent_binding_guard'));
        assert.ok(report.checksPassed.includes('mj_user_views_standard_and_custom_inbox_views'));
        assert.ok(report.checksPassed.includes('one_line_email_zero_prose_vector_and_revocation_killer'));
    });
});
