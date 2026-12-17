import { describe, expect, it } from 'vitest';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AdminAuthorizationsResourceComponent } from './admin-authorizations-resource.component';
import { AdminUsageAnalyticsService } from './services/admin-usage-analytics.service';
import { BuildWatchlistSignals } from './widgets/admin-security-watchlist-widget.component';

describe('BuildWatchlistSignals (DOM)', () => {
    it('emits UNAVAILABLE instead of CLEAR when MJ: Audit Logs could not be read', () => {
        const svc = new AdminUsageAnalyticsService();
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now: new Date('2026-12-15T12:00:00.000Z'),
            users: [],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
            sources: {
                AuditLogs: {
                    Ok: false,
                    Truncated: false,
                    RowCount: 0,
                    MaxRows: 1000,
                    UnavailableReason: 'Read permission denied',
                },
            },
        });

        const signals = BuildWatchlistSignals(snap, null);
        const auditSignal = signals.find((s) => s.Id === 'failed-logins');
        expect(auditSignal).toBeDefined();
        expect(auditSignal?.Badge).toBe('UNAVAILABLE');
        expect(auditSignal?.Tone).toBe('warning');
        expect(auditSignal?.Detail).toContain('Read permission denied');
    });

    it('emits CLEAR when MJ: Audit Logs succeeded with zero failed logins', () => {
        const svc = new AdminUsageAnalyticsService();
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now: new Date('2026-12-15T12:00:00.000Z'),
            users: [],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
        });

        const signals = BuildWatchlistSignals(snap, null);
        const auditSignal = signals.find((s) => s.Id === 'failed-logins');
        expect(auditSignal?.Badge).toBe('CLEAR');
        expect(auditSignal?.Tone).toBe('success');
    });
});

describe('AdminAuthorizationsResourceComponent Owner-only gating (DOM)', () => {
    function makeComponent(isOwner: boolean): AdminAuthorizationsResourceComponent {
        const comp = Object.create(AdminAuthorizationsResourceComponent.prototype) as AdminAuthorizationsResourceComponent;
        comp.Provider = CreateFakeProvider({ currentUser: { IsOwner: isOwner } });
        return comp;
    }

    it('returns false for all mutation gates when the user is a non-Owner Developer', () => {
        const comp = makeComponent(false);
        expect(comp.CanEditAuthorizations).toBe(false);
        expect(comp.CanCreateRoleGrant).toBe(false);
        expect(comp.CanUpdateRoleGrant).toBe(false);
        expect(comp.CanDeleteRoleGrant).toBe(false);
    });

    it('returns true for all mutation gates when the user is an Owner', () => {
        const comp = makeComponent(true);
        expect(comp.CanEditAuthorizations).toBe(true);
        expect(comp.CanCreateRoleGrant).toBe(true);
        expect(comp.CanUpdateRoleGrant).toBe(true);
        expect(comp.CanDeleteRoleGrant).toBe(true);
    });
});
