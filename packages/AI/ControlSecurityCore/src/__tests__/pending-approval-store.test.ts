import { describe, expect, it } from "vitest";
import {
    ControlLeaseManager,
    CreateSanitizedControlAuditEntry,
    PendingApprovalStore,
    type PendingApprovalBinding,
} from "../index.js";

function makeBinding(overrides: Partial<PendingApprovalBinding> = {}): PendingApprovalBinding {
    return {
        PrincipalID: "user-1",
        WorkspaceID: "ws-1",
        CallID: "call-1",
        LeaseID: "lease-1",
        Generation: 1,
        ObservationID: "obs-1",
        ActionVerb: "click",
        OperationFingerprint: "fp-save-enterprise-c17",
        DestinationID: "display-2:window-42",
        EffectID: "effect-1",
        ...overrides,
    };
}

describe("PendingApprovalStore (Phase 0B)", () => {
    it("enforces host-owned approval, expiry, cross-user/cross-target isolation, and one-shot consumption", () => {
        let now = 10_000;
        const store = new PendingApprovalStore({ Clock: () => now });
        const binding = makeBinding();

        const created = store.CreatePendingApproval(binding, { TtlMs: 5_000 });
        expect(created.Status).toBe("pending");
        expect(created.ApprovalID).toBeTruthy();

        // Cannot consume while still pending (caller cannot forge approval)
        const preApprove = store.ConsumeApprovedAction(created.ApprovalID, binding);
        expect(preApprove.Allowed).toBe(false);
        expect(preApprove.Reason).toBe("not_approved");

        // Cross-user / wrong-principal cannot decide
        const wrongUserDecision = store.DecideApproval(created.ApprovalID, "approved", {
            PrincipalID: "user-2",
            WorkspaceID: "ws-1",
            CallID: "call-1",
            LeaseID: "lease-1",
            Generation: 1,
        });
        expect(wrongUserDecision.Accepted).toBe(false);

        // Authorized host UI approves once
        const approved = store.DecideApproval(created.ApprovalID, "approved", {
            PrincipalID: "user-1",
            WorkspaceID: "ws-1",
            CallID: "call-1",
            LeaseID: "lease-1",
            Generation: 1,
        });
        expect(approved.Accepted).toBe(true);
        expect(approved.Record?.Status).toBe("approved");

        // Cross-target / drifted observation / drifted operation fingerprint is rejected
        expect(store.ConsumeApprovedAction(created.ApprovalID, makeBinding({ DestinationID: "display-1:window-99" })).Allowed).toBe(false);
        expect(store.ConsumeApprovedAction(created.ApprovalID, makeBinding({ ObservationID: "obs-2" })).Allowed).toBe(false);
        expect(store.ConsumeApprovedAction(created.ApprovalID, makeBinding({ OperationFingerprint: "fp-other" })).Allowed).toBe(false);
        expect(store.ConsumeApprovedAction(created.ApprovalID, makeBinding({ Generation: 2 })).Allowed).toBe(false);

        // Exact matching binding succeeds ONCE
        const firstConsume = store.ConsumeApprovedAction(created.ApprovalID, binding);
        expect(firstConsume.Allowed).toBe(true);

        // Second concurrent/duplicate consume MUST fail deterministically
        const secondConsume = store.ConsumeApprovedAction(created.ApprovalID, binding);
        expect(secondConsume.Allowed).toBe(false);
        expect(secondConsume.Reason).toBe("already_consumed");
    });

    it("rejects expired approvals deterministically with an injected clock", () => {
        let now = 1_000;
        const store = new PendingApprovalStore({ Clock: () => now });
        const binding = makeBinding();
        const rec = store.CreatePendingApproval(binding, { TtlMs: 3_000 });
        store.DecideApproval(rec.ApprovalID, "approved", {
            PrincipalID: binding.PrincipalID,
            WorkspaceID: binding.WorkspaceID,
            CallID: binding.CallID,
            LeaseID: binding.LeaseID,
            Generation: binding.Generation,
        });

        now = 4_000; // at/past expiry
        const res = store.ConsumeApprovedAction(rec.ApprovalID, binding);
        expect(res.Allowed).toBe(false);
        expect(res.Reason).toBe("expired");
    });

    it("invalidates pending and approved records synchronously on generation bump or lease revocation", () => {
        const now = 5_000;
        const store = new PendingApprovalStore({ Clock: () => now });
        const binding = makeBinding({ Generation: 2 });
        const rec = store.CreatePendingApproval(binding, { TtlMs: 30_000 });
        store.DecideApproval(rec.ApprovalID, "approved", {
            PrincipalID: binding.PrincipalID,
            WorkspaceID: binding.WorkspaceID,
            CallID: binding.CallID,
            LeaseID: binding.LeaseID,
            Generation: 2,
        });

        store.InvalidateByGeneration(binding.LeaseID, 3);
        const res = store.ConsumeApprovedAction(rec.ApprovalID, binding);
        expect(res.Allowed).toBe(false);
        expect(res.Reason).toBe("revoked");
    });

    it("ControlLeaseManager increments Generation synchronously across lease transitions", () => {
        const mgr = new ControlLeaseManager({ Clock: () => 1_000 });
        const g0 = mgr.Generation;
        const pending = mgr.RequestLease({
            RequestId: "req-1",
            SessionId: "sess-1",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        });
        mgr.ApproveLease("req-1", { ExpectedLeaseId: pending.LeaseId });
        const g1 = mgr.Generation;
        expect(g1).toBeGreaterThan(g0);

        mgr.PauseLease("user-paused");
        const g2 = mgr.Generation;
        expect(g2).toBeGreaterThan(g1);

        mgr.RevokeLease("user-stop");
        const g3 = mgr.Generation;
        expect(g3).toBeGreaterThan(g2);
    });

    it("keeps Generation when a pending request is denied while another lease is active", () => {
        const mgr = new ControlLeaseManager();
        const request = (RequestId: string) => ({
            RequestId,
            SessionId: "s",
            RequesterName: "agent",
            RequesterKind: "agent" as const,
            RequestedLevel: "ActSupervised" as const,
        });
        mgr.RequestLease(request("active-1"));
        mgr.ApproveLease("active-1");
        const active = mgr.Generation;

        mgr.RequestLease(request("other-1"));
        expect(mgr.DenyLease("other-1")?.Status).toBe("denied");

        expect(mgr.Generation).toBe(active);
        expect(mgr.GetActiveLease()?.RequestId).toBe("active-1");
    });

    it("keeps Generation when an unanswered request ends while another lease is active", () => {
        let now = 1_000_000;
        const mgr = new ControlLeaseManager({ Clock: () => now });
        const request = (RequestId: string) => ({
            RequestId,
            SessionId: "s",
            RequesterName: "agent",
            RequesterKind: "agent" as const,
            RequestedLevel: "ActSupervised" as const,
        });
        mgr.RequestLease(request("active-1"));
        mgr.ApproveLease("active-1");
        const active = mgr.Generation;
        mgr.RequestLease(request("other-1"));

        now += 2 * 60 * 1000;
        mgr.RequestLease(request("other-2"));

        expect(mgr.Generation).toBe(active);
        expect(mgr.GetActiveLease()?.RequestId).toBe("active-1");
    });

    it("increments Generation when a pending request is denied after the active lease has expired", () => {
        let now = 1_000;
        const mgr = new ControlLeaseManager({ Clock: () => now });
        const request = {
            SessionId: "sess-1",
            RequesterName: "Agent",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        } as const;
        mgr.RequestLease({ ...request, RequestId: "active-1" });
        const active = mgr.ApproveLease("active-1", { DurationMs: 60_000 });
        mgr.RequestLease({ ...request, RequestId: "other-1" });
        const whileActive = mgr.Generation;

        now = active.ExpiresAtEpochMs!;
        expect(mgr.DenyLease("other-1")?.Status).toBe("denied");

        expect(mgr.Generation).toBeGreaterThan(whileActive);
    });

    it("increments Generation when SetManagedPolicy clamps an active lease so PendingApprovalStore revokes stale approvals", () => {
        let now = 20_000;
        const mgr = new ControlLeaseManager({ Clock: () => now });
        const store = new PendingApprovalStore({ Clock: () => now });

        const pending = mgr.RequestLease({
            RequestId: "req-clamp-1",
            SessionId: "sess-a",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActWithApproval",
            RequestedDurationMs: 20 * 60 * 1000,
        });
        const active = mgr.ApproveLease("req-clamp-1", { ExpectedLeaseId: pending.LeaseId });
        const genAtApproval = mgr.Generation;

        const binding = makeBinding({
            PrincipalID: "user-a",
            WorkspaceID: "ws-a",
            CallID: "call-a",
            LeaseID: active.LeaseId,
            Generation: genAtApproval,
            OperationFingerprint: "fp-item-1",
        });
        const rec = store.CreatePendingApproval(binding, { TtlMs: 30_000 });

        // Tighten permission ceiling to SeeOnly
        mgr.SetManagedPolicy({ LockedSupportPermissionCeiling: "SeeOnly" });
        expect(mgr.GetActiveLease()?.EffectiveLevel).toBe("SeeOnly");
        const genAfterLevelClamp = mgr.Generation;
        expect(genAfterLevelClamp).toBeGreaterThan(genAtApproval);

        const revokedCount = store.InvalidateByGeneration(active.LeaseId, genAfterLevelClamp);
        expect(revokedCount).toBe(1);
        const decision = store.DecideApproval(rec.ApprovalID, "approved", {
            PrincipalID: binding.PrincipalID,
            WorkspaceID: binding.WorkspaceID,
            CallID: binding.CallID,
            LeaseID: binding.LeaseID,
            Generation: binding.Generation,
        });
        expect(decision.Accepted).toBe(false);
        expect(decision.Reason).toBe("revoked");

        // Tighten max duration on active lease
        mgr.SetManagedPolicy({
            LockedSupportPermissionCeiling: "SeeOnly",
            MaxDesktopLeaseDurationMs: 5 * 60 * 1000,
        });
        expect(mgr.Generation).toBeGreaterThan(genAfterLevelClamp);
    });

    it("increments Generation on pending lease policy clamping, pending policy denial, and ApproveLease policy denial", () => {
        const now = 30_000;
        const mgr = new ControlLeaseManager({ Clock: () => now });
        mgr.RequestLease({
            RequestId: "req-pend-1",
            SessionId: "sess-a",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
            RequestedDurationMs: 20 * 60 * 1000,
        });
        const g0 = mgr.Generation;

        mgr.SetManagedPolicy({
            LockedSupportPermissionCeiling: "SeeOnly",
            MaxDesktopLeaseDurationMs: 5 * 60 * 1000,
        });
        const g1 = mgr.Generation;
        expect(g1).toBeGreaterThan(g0);

        mgr.SetManagedPolicy({ AllowDesktopControl: false });
        const g2 = mgr.Generation;
        expect(g2).toBeGreaterThan(g1);
        expect(mgr.LastEndedLease?.Status).toBe("denied");

        const mgr2 = new ControlLeaseManager({ Clock: () => now });
        const pending2 = mgr2.RequestLease({
            RequestId: "req-pend-2",
            SessionId: "sess-b",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActWithApproval",
        });
        const gBeforeDeny = mgr2.Generation;
        const deniedOnApprove = mgr2.ApproveLease("req-pend-2", {
            ExpectedLeaseId: pending2.LeaseId,
            ApprovedLevel: "Disabled",
        });
        expect(deniedOnApprove.Status).toBe("denied");
        expect(mgr2.Generation).toBeGreaterThan(gBeforeDeny);
    });

    it("ControlAuditSanitizer strips base64 media payloads and query token secrets", () => {
        const entry = CreateSanitizedControlAuditEntry({
            AuditId: "a1",
            SessionId: "s1",
            LeaseId: "l1",
            Actor: "Assistant",
            ActorKind: "agent",
            PermissionTier: "ActSupervised",
            ActionVerb: "click",
            ActionSummary: "Clicked with data:image/png;base64,iVBORw0KGgoAAAANSUhEUg== and token=SECRET_CANARY_42",
            Reason: "Failed on https://portal.example.com/auth?code=CANARY_URL_SECRET_77",
            Outcome: "error",
        });
        expect(entry.ActionSummary).not.toContain("iVBORw0KGgo");
        expect(entry.ActionSummary).not.toContain("SECRET_CANARY_42");
        expect(entry.Reason ?? "").not.toContain("CANARY_URL_SECRET_77");
    });
});
