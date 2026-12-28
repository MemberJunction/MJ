import { describe, it, expect } from 'vitest';
import {
    ControlLeaseManager,
    ControlPolicyCascade,
    CreateSanitizedControlAuditEntry,
    DEFAULT_CONTROL_LEASE_DURATION_MS,
    FormatPermissionLevelLabel,
    IsAllowedNavigationUrlScheme,
    MapDesktopTierToPermissionLevel,
    MapPermissionLevelToDesktopTier,
    MatchesExternallyConnectable,
    MatchWildcardPattern,
    MAX_CONTROL_LEASE_DURATION_MS,
    MIN_CONTROL_LEASE_DURATION_MS,
    REDACTED_SENTINEL,
    SensitiveTargetGuard,
    SUPPORT_PERMISSION_ORDER,
    SupportPermissionLadder,
} from '../index.js';

describe('@memberjunction/ai-control-security-core', () => {
    describe('SupportPermissionLadder', () => {
        it('enforces canonical 5-tier ordering and clamps user requests to enterprise MDM ceiling', () => {
            expect(SUPPORT_PERMISSION_ORDER).toEqual([
                'Disabled',
                'SeeOnly',
                'CoBrowseHighlight',
                'ActWithApproval',
                'ActSupervised',
            ]);
            const resolved = SupportPermissionLadder.Resolve({
                BrandDefaultLevel: 'SeeOnly',
                UserRequestedLevel: 'ActSupervised',
                EnterpriseCeiling: 'CoBrowseHighlight',
            });
            expect(resolved.EffectiveLevel).toBe('CoBrowseHighlight');
            expect(resolved.ClampedByOrgCeiling).toBe(true);
            expect(resolved.AllowRead).toBe(true);
            expect(resolved.AllowHighlight).toBe(true);
            expect(resolved.AllowMutating).toBe(false);
        });

        it('classifies browser and desktop verbs accurately and fails closed on unknown verbs', () => {
            expect(SupportPermissionLadder.GetVerbCategory('GetPageContext')).toBe('read');
            expect(SupportPermissionLadder.GetVerbCategory('snapshot')).toBe('read');
            expect(SupportPermissionLadder.GetVerbCategory('getActiveWindowInfo')).toBe('read');
            expect(SupportPermissionLadder.GetVerbCategory('HighlightElement')).toBe('highlight');
            expect(SupportPermissionLadder.GetVerbCategory('suggestTarget')).toBe('highlight');
            expect(SupportPermissionLadder.GetVerbCategory('mouseClick')).toBe('mutating');
            expect(SupportPermissionLadder.GetVerbCategory('typeText')).toBe('mutating');
            expect(SupportPermissionLadder.GetVerbCategory('moveActiveWindowToDisplay')).toBe('mutating');
            expect(SupportPermissionLadder.GetVerbCategory('setElementValue')).toBe('mutating');
            expect(SupportPermissionLadder.GetVerbCategory('totallyUnknownVerb')).toBe('mutating');
        });

        it('evaluates desktop mutating actions across all 5 tiers and requires approval in ActWithApproval', () => {
            expect(SupportPermissionLadder.EvaluateVerb('mouseClick', 'Disabled').Allowed).toBe(false);
            expect(SupportPermissionLadder.EvaluateVerb('snapshot', 'SeeOnly').Allowed).toBe(true);
            expect(SupportPermissionLadder.EvaluateVerb('mouseClick', 'SeeOnly').Allowed).toBe(false);
            expect(SupportPermissionLadder.EvaluateVerb('suggestTarget', 'CoBrowseHighlight').Allowed).toBe(true);
            expect(SupportPermissionLadder.EvaluateVerb('mouseClick', 'CoBrowseHighlight').Allowed).toBe(false);

            const unapproved = SupportPermissionLadder.EvaluateVerb('mouseClick', 'ActWithApproval');
            expect(unapproved.Allowed).toBe(false);
            expect(unapproved.ErrorCode).toBe('approval_required');

            const approved = SupportPermissionLadder.EvaluateVerb('mouseClick', 'ActWithApproval', {
                ApprovedByUser: true,
            });
            expect(approved.Allowed).toBe(true);

            const mdmBlocked = SupportPermissionLadder.EvaluateVerb('mouseClick', 'ActSupervised', {
                EnterpriseCeiling: 'SeeOnly',
            });
            expect(mdmBlocked.Allowed).toBe(false);
            expect(mdmBlocked.ErrorCode).toBe('support_permission_mutating_blocked');
        });

        it('maps desktop tiers and labels round-trip', () => {
            expect(MapDesktopTierToPermissionLevel('off')).toBe('Disabled');
            expect(MapDesktopTierToPermissionLevel('view-only')).toBe('SeeOnly');
            expect(MapDesktopTierToPermissionLevel('suggest')).toBe('CoBrowseHighlight');
            expect(MapDesktopTierToPermissionLevel('guided-click')).toBe('ActWithApproval');
            expect(MapDesktopTierToPermissionLevel('autonomous')).toBe('ActSupervised');
            expect(MapPermissionLevelToDesktopTier('ActWithApproval')).toBe('guided-click');
            expect(FormatPermissionLevelLabel('ActSupervised')).toContain('Supervised');
        });
    });

    describe('ControlPolicyCascade (MDM)', () => {
        it('enforces AllowDesktopControl: false and clamps exposure, server URL, and permission ceilings', () => {
            const res = ControlPolicyCascade.ResolveManagedPolicy({
                IsDesktopControl: true,
                UserRequestedSupportPermission: 'ActSupervised',
                UserRequestedExposure: 'pixels',
                RequestedServerUrl: 'https://rogue.example.com/graphql',
                ManagedPolicy: {
                    AllowDesktopControl: false,
                    LockedExposureCeiling: 'state',
                    LockedServerUrl: 'https://api.northstar-ops.example/graphql',
                    TenantOrganizationID: 'org-northstar-1',
                },
            });
            expect(res.DesktopControlPermittedByPolicy).toBe(false);
            expect(res.EffectiveSupportPermission).toBe('Disabled');
            expect(res.SupportPermissionLockedByManagedPolicy).toBe(true);
            expect(res.EffectiveExposure).toBe('state');
            expect(res.ExposureLockedByManagedPolicy).toBe(true);
            expect(res.ServerUrlAllowed).toBe(false);
            expect(res.EffectiveServerUrl).toBe('https://api.northstar-ops.example/graphql');
            expect(res.TenantOrganizationID).toBe('org-northstar-1');
            expect(res.ManagedPolicyActive).toBe(true);
        });

        it('fails closed on empty AllowedServerUrls and path-traversal URLs', () => {
            const emptyAllow = ControlPolicyCascade.ResolveManagedServerUrlPolicy(
                'https://api.northstar-ops.example',
                undefined,
                { AllowedServerUrls: [] }
            );
            expect(emptyAllow.ServerUrlAllowed).toBe(false);
            expect(emptyAllow.EffectiveServerUrl).toBeNull();

            const traversal = ControlPolicyCascade.ResolveManagedServerUrlPolicy(
                'https://api.northstar-ops.example/../admin',
                undefined,
                { AllowedServerUrls: ['https://api.northstar-ops.example/'] }
            );
            expect(traversal.ServerUrlAllowed).toBe(false);
        });
    });

    describe('ControlLeaseManager', () => {
        it('defaults to off and refuses all OS actions until explicitly approved', () => {
            let now = 1_000_000;
            const mgr = new ControlLeaseManager({ Clock: () => now });
            expect(mgr.GetActiveLease()).toBeNull();

            const preDecision = mgr.EvaluateAction('mouseClick');
            expect(preDecision.Allowed).toBe(false);
            expect(preDecision.ErrorCode).toBe('lease_not_active');

            const pending = mgr.RequestLease({
                RequestId: 'req-1',
                SessionId: 'sess-1',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            expect(pending.Status).toBe('pending');
            expect(pending.RequestedDurationMs).toBe(DEFAULT_CONTROL_LEASE_DURATION_MS);

            // Still blocked while pending!
            expect(mgr.EvaluateAction('mouseClick').Allowed).toBe(false);

            const active = mgr.ApproveLease('req-1', { DurationMs: 10 * 60 * 1000 });
            expect(active.Status).toBe('active');
            expect(active.ApprovedDurationMs).toBe(10 * 60 * 1000);
            expect(mgr.EvaluateAction('mouseClick').Allowed).toBe(true);

            // Auto-expires after duration elapses
            now += 10 * 60 * 1000;
            const expiredDecision = mgr.EvaluateAction('mouseClick');
            expect(expiredDecision.Allowed).toBe(false);
            expect(expiredDecision.ErrorCode).toBe('lease_expired');
            expect(mgr.LastEndedLease?.Status).toBe('expired');
        });

        it('clamps lease duration to [1 min, 30 min] and respects MDM max duration and ceiling', () => {
            const now = 2_000_000;
            const mgr = new ControlLeaseManager({
                Clock: () => now,
                ManagedPolicy: {
                    LockedSupportPermissionCeiling: 'ActWithApproval',
                    MaxDesktopLeaseDurationMs: 12 * 60 * 1000,
                },
            });

            const pending = mgr.RequestLease({
                RequestId: 'req-mdm',
                SessionId: 'sess-mdm',
                RequesterName: 'Contoso Support Specialist',
                RequesterKind: 'operator',
                RequestedLevel: 'ActSupervised',
                RequestedDurationMs: 90 * 60 * 1000, // exceeds 30 min and MDM 12 min
            });
            expect(pending.EffectiveLevel).toBe('ActWithApproval');
            expect(pending.ClampedByMdm).toBe(true);
            expect(pending.RequestedDurationMs).toBe(12 * 60 * 1000);

            const active = mgr.ApproveLease('req-mdm', {
                ApprovedLevel: 'ActSupervised',
                DurationMs: 45 * 60 * 1000,
            });
            expect(active.EffectiveLevel).toBe('ActWithApproval');
            expect(active.ApprovedDurationMs).toBe(12 * 60 * 1000);
            expect(active.ApprovedDurationMs).toBeLessThanOrEqual(MAX_CONTROL_LEASE_DURATION_MS);
            expect(active.ApprovedDurationMs).toBeGreaterThanOrEqual(MIN_CONTROL_LEASE_DURATION_MS);

            // Without per-action user approval, ActWithApproval blocks mutating click
            expect(mgr.EvaluateAction('mouseClick').ErrorCode).toBe('approval_required');
            expect(mgr.EvaluateAction('mouseClick', { ApprovedByUser: true }).Allowed).toBe(true);
        });

        it('immediately blocks actions when paused, revoked, or when MDM disables desktop control mid-session', () => {
            const now = 3_000_000;
            const mgr = new ControlLeaseManager({ Clock: () => now });
            mgr.RequestLease({
                RequestId: 'req-2',
                SessionId: 'sess-2',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            mgr.ApproveLease('req-2');

            mgr.PauseLease('mouse-takeover');
            expect(mgr.EvaluateAction('mouseClick').ErrorCode).toBe('lease_paused');

            mgr.ResumeLease();
            expect(mgr.EvaluateAction('mouseClick').Allowed).toBe(true);

            // Runtime MDM policy flip revokes active lease immediately
            mgr.SetManagedPolicy({ AllowDesktopControl: false });
            expect(mgr.GetActiveLease()).toBeNull();
            expect(mgr.LastEndedLease?.LastTransitionReason).toBe('mdm-revoked');
            expect(mgr.EvaluateAction('mouseClick').ErrorCode).toBe('mdm_desktop_control_disabled');
        });

        it('denies or clamps a pending lease when SetManagedPolicy tightens MDM policy before user responds', () => {
            const mgr = new ControlLeaseManager();
            const pending = mgr.RequestLease({
                RequestId: 'req-pending-mdm',
                SessionId: 'sess-mdm',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
                RequestedDurationMs: 20 * 60 * 1000,
            });
            expect(mgr.PendingLease?.Status).toBe('pending');

            // Tightening ceiling & max duration clamps pending lease in place
            mgr.SetManagedPolicy({
                LockedSupportPermissionCeiling: 'SeeOnly',
                MaxDesktopLeaseDurationMs: 5 * 60 * 1000,
            });
            expect(mgr.PendingLease?.EffectiveLevel).toBe('SeeOnly');
            expect(mgr.PendingLease?.RequestedDurationMs).toBe(5 * 60 * 1000);
            expect(mgr.PendingLease?.ClampedByMdm).toBe(true);

            // Disabling desktop control denies & clears pending lease immediately
            mgr.SetManagedPolicy({ AllowDesktopControl: false });
            expect(mgr.PendingLease).toBeNull();
            expect(mgr.LastEndedLease?.Status).toBe('denied');
            expect(mgr.LastEndedLease?.LastTransitionReason).toBe('mdm-blocked');
            expect(mgr.LastEndedLease?.LeaseId).toBe(pending.LeaseId);
        });

        it('rejects consent approval or denial when ExpectedLeaseId does not match the pending lease', () => {
            const mgr = new ControlLeaseManager();
            const pending = mgr.RequestLease({
                RequestId: 'req-lease-check',
                SessionId: 'sess-lc',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'SeeOnly',
            });
            expect(() =>
                mgr.ApproveLease('req-lease-check', { ExpectedLeaseId: 'forged-lease-id' })
            ).toThrow(/LeaseId mismatch/i);
            expect(() => mgr.DenyLease('req-lease-check', 'user-denied', 'forged-lease-id')).toThrow(
                /LeaseId mismatch/i
            );
            const approved = mgr.ApproveLease('req-lease-check', { ExpectedLeaseId: pending.LeaseId });
            expect(approved.Status).toBe('active');
        });

        it('rejects a new RequestLease while another lease request is still pending', () => {
            const mgr = new ControlLeaseManager({ Clock: () => 4_000_000 });
            const first = mgr.RequestLease({
                RequestId: 'req-open-1',
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'SeeOnly',
            });

            expect(() =>
                mgr.RequestLease({
                    RequestId: 'req-open-1',
                    SessionId: 'sess-a',
                    RequesterName: 'Assistant',
                    RequesterKind: 'agent',
                    RequestedLevel: 'ActSupervised',
                })
            ).toThrow(/already pending/i);

            expect(() =>
                mgr.RequestLease({
                    RequestId: 'req-open-2',
                    SessionId: 'sess-a',
                    RequesterName: 'Assistant',
                    RequesterKind: 'agent',
                    RequestedLevel: 'ActWithApproval',
                })
            ).toThrow(/already pending/i);

            expect(mgr.PendingLease?.LeaseId).toBe(first.LeaseId);
            expect(mgr.PendingLease?.EffectiveLevel).toBe('SeeOnly');

            const approved = mgr.ApproveLease('req-open-1');
            expect(approved.LeaseId).toBe(first.LeaseId);
            expect(approved.EffectiveLevel).toBe('SeeOnly');
        });

        it('enforces RequestId uniqueness across the manager lifecycle', () => {
            const mgr = new ControlLeaseManager({ Clock: () => 5_000_000 });
            mgr.RequestLease({
                RequestId: 'req-unique-1',
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'SeeOnly',
            });
            mgr.DenyLease('req-unique-1');

            expect(() =>
                mgr.RequestLease({
                    RequestId: 'req-unique-1',
                    SessionId: 'sess-a',
                    RequesterName: 'Assistant',
                    RequesterKind: 'agent',
                    RequestedLevel: 'ActSupervised',
                })
            ).toThrow(/already been used/i);
        });

        it('ends a request that nobody answers within 2 minutes, so a new request can start', () => {
            let now = 7_000_000;
            const mgr = new ControlLeaseManager({ Clock: () => now });
            const request = {
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent' as const,
                RequestedLevel: 'SeeOnly' as const,
            };
            const unanswered = mgr.RequestLease({ ...request, RequestId: 'req-wait-1' });

            now += 2 * 60 * 1000 - 1;
            expect(mgr.PendingLease?.RequestId).toBe('req-wait-1');
            expect(() => mgr.RequestLease({ ...request, RequestId: 'req-wait-2' })).toThrow(/already pending/i);

            now += 1;
            expect(mgr.PendingLease).toBeNull();
            expect(mgr.RequestLease({ ...request, RequestId: 'req-wait-3' }).Status).toBe('pending');
            expect(mgr.LastEndedLease).toMatchObject({
                LeaseId: unanswered.LeaseId,
                Status: 'expired',
                LastTransitionReason: 'request-expired',
                EndedAtEpochMs: now,
            });
        });

        it('refuses an approval that comes after the waiting time of the request', () => {
            let now = 8_000_000;
            const mgr = new ControlLeaseManager({ Clock: () => now });
            mgr.RequestLease({
                RequestId: 'req-late',
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });

            now += 2 * 60 * 1000;

            expect(() => mgr.ApproveLease('req-late')).toThrow(/no pending desktop control request/i);
            expect(mgr.GetActiveLease()).toBeNull();
        });

        it('records the prior active lease as revoked in LastEndedLease when approving a replacement lease', () => {
            let now = 6_000_000;
            const mgr = new ControlLeaseManager({ Clock: () => now });

            const firstPending = mgr.RequestLease({
                RequestId: 'req-active-1',
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'SeeOnly',
            });
            const firstActive = mgr.ApproveLease('req-active-1', { ExpectedLeaseId: firstPending.LeaseId });
            const genAfterFirst = mgr.Generation;

            now += 10_000;
            const secondPending = mgr.RequestLease({
                RequestId: 'req-active-2',
                SessionId: 'sess-a',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActWithApproval',
            });
            const secondActive = mgr.ApproveLease('req-active-2', { ExpectedLeaseId: secondPending.LeaseId });

            expect(mgr.GetActiveLease()?.LeaseId).toBe(secondActive.LeaseId);
            expect(mgr.LastEndedLease?.LeaseId).toBe(firstActive.LeaseId);
            expect(mgr.LastEndedLease?.Status).toBe('revoked');
            expect(mgr.LastEndedLease?.EndedAtEpochMs).toBe(now);
            expect(mgr.Generation).toBeGreaterThan(genAfterFirst + 1);
        });
    });

    describe('SensitiveTargetGuard', () => {
        const guard = new SensitiveTargetGuard();

        it('blocks password managers, Keychain Access, macOS SecurityAgent, Windows UAC/Credential UI, and secure desktops', () => {
            expect(guard.EvaluateTarget({ AppBundleId: 'com.apple.keychainaccess' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ AppBundleId: 'com.1password.1password' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ ProcessName: 'Bitwarden.exe' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ AppBundleId: 'com.apple.SecurityAgent' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ ProcessName: 'consent.exe' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ ProcessName: 'CredentialUIBroker.exe' }).Blocked).toBe(true);
            expect(guard.EvaluateTarget({ IsSecureDesktop: true }).Category).toBe('secure-desktop');
            expect(guard.EvaluateTarget({ WindowTitle: 'Online Banking — Wire Transfer' }).Category).toBe(
                'blocked-window-title'
            );
            expect(guard.EvaluateTarget({ Url: 'https://vault.1password.com/login' }).Category).toBe('blocked-domain');
        });

        it('blocks OS AXSecureTextField and HTML password/OTP fields while permitting ordinary work apps', () => {
            const secureFieldEval = guard.EvaluateTarget({
                AppBundleId: 'com.apple.Safari',
                WindowTitle: 'Acme Member Hub — Workspace',
                FocusedField: { Role: 'AXTextField', Subrole: 'AXSecureTextField' },
            });
            expect(secureFieldEval.Blocked).toBe(true);
            expect(secureFieldEval.Category).toBe('password-field');

            const normalWorkApp = guard.EvaluateTarget({
                AppBundleId: 'com.northstar.workspace',
                WindowTitle: 'Acme Member Hub — Q4 Pipeline Report',
                FocusedField: { Role: 'AXTextField', Name: 'Notes' },
            });
            expect(normalWorkApp.Blocked).toBe(false);

            // Sensitive controls ("Reveal", "Copy Password", "Always Allow") and multi-word secret labels are blocked
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXTextField', Name: 'API Secret' })
            ).toBe(true);
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXTextField', Name: 'Credit Card' })
            ).toBe(true);
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXButton', Name: 'Reveal' })
            ).toBe(true);
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXButton', Name: 'Copy Password' })
            ).toBe(true);
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXButton', Name: 'Allow' })
            ).toBe(true);
            expect(
                guard.IsSensitiveFieldDescriptor({ Role: 'AXButton', Name: 'Save' })
            ).toBe(false);
        });

        it('recursively sanitizes accessibility trees masking sensitive child values', () => {
            const sanitized = guard.SanitizeAccessibilityTree({
                Role: 'AXWindow',
                Name: 'Acme Member Hub',
                Children: [
                    { Role: 'AXTextField', Name: 'API Secret', Value: 'sk-live-99999' },
                    { Role: 'AXTextField', Subrole: 'AXSecureTextField', Name: 'Vault Pin', Value: '123456' },
                    { Role: 'AXTextField', Name: 'Notes', Value: 'Quarterly planning' },
                ],
            });
            expect(sanitized.Children?.[0]?.Value).toBe(REDACTED_SENTINEL);
            expect(sanitized.Children?.[0]?.IsPasswordField).toBe(true);
            expect(sanitized.Children?.[1]?.Value).toBe(REDACTED_SENTINEL);
            expect(sanitized.Children?.[1]?.IsPasswordField).toBe(true);
            expect(sanitized.Children?.[2]?.Value).toBe('Quarterly planning');
        });

        it('preserves wildcard matching, externally_connectable validation, and URL scheme safety', () => {
            expect(MatchWildcardPattern('*.1password.com', 'my.1password.com')).toBe(true);
            expect(IsAllowedNavigationUrlScheme('https://app.northstar-ops.example')).toBe(true);
            expect(IsAllowedNavigationUrlScheme('javascript:alert(1)')).toBe(false);
            expect(
                MatchesExternallyConnectable('https://portal.acme.example/home', ['https://*.acme.example/*'])
            ).toBe(true);
            expect(MatchesExternallyConnectable('https://evil.example/', ['<all_urls>'])).toBe(false);
        });
    });

    describe('CreateSanitizedControlAuditEntry', () => {
        it('redacts typed text, secret metadata keys, and sensitive window titles', () => {
            const entry = CreateSanitizedControlAuditEntry({
                AuditId: 'aud-1',
                SessionId: 'sess-1',
                LeaseId: 'lease-1',
                Actor: 'Northstar Ops Assistant',
                ActorKind: 'agent',
                PermissionTier: 'ActSupervised',
                ActionVerb: 'typeText',
                ActionSummary: 'Should never show secret12345',
                TypedTextLength: 11,
                TargetApp: '1Password',
                TargetWindowTitle: '1Password — Unlock Vault',
                Outcome: 'blocked',
                ErrorCode: 'sensitive_app_blocked',
                Metadata: {
                    Password: 'super-secret-value',
                    X: 120,
                },
            });

            expect(Object.isFrozen(entry)).toBe(true);
            expect(entry.ActionSummary).not.toContain('secret12345');
            expect(entry.ActionSummary).toContain(REDACTED_SENTINEL);
            expect(entry.TargetWindowTitle).toContain('Redacted');
            expect(entry.Metadata?.Password).toBe(REDACTED_SENTINEL);
            expect(entry.Metadata?.X).toBe(120);
        });
    });
});
