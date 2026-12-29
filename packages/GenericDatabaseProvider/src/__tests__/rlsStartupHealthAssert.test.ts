import { describe, expect, it, vi } from 'vitest';
import {
    AssertRLSEnforcementStartupHealth,
    type RLSEnforcementHealthReport,
    type RLSStartupPolicyCheckConfig,
} from '../GenericDatabaseProvider';

const VIEW_DEFINITION_WARNING = "SQL Server login 'MJ_Connect' lacks VIEW DEFINITION on schema(s) [__mj].";
const VIEW_DEFINITION_FIX = 'Run `GRANT VIEW DEFINITION ON SCHEMA::[__mj] TO [MJ_Connect];`';

function makeReport(overrides: Partial<RLSEnforcementHealthReport> = {}): RLSEnforcementHealthReport {
    return {
        Status: 'healthy',
        Mode: 'sensitive',
        ActivePolicyCount: 67,
        MissingEntities: [],
        UnexpectedPolicyTables: [],
        DriftedEntities: [],
        LoginName: 'MJ_Connect',
        LoginExempt: false,
        UnstampedProbeRan: true,
        UnstampedProbePassed: true,
        UnstampedProbeStatus: 'passed',
        Errors: [],
        Warnings: [],
        ...overrides,
    };
}

/** An unreadable catalog reports zero policies whether or not any exist. */
function makeBlindReport(mode: RLSEnforcementHealthReport['Mode']): RLSEnforcementHealthReport {
    return makeReport({
        Status: 'degraded',
        Mode: mode,
        ActivePolicyCount: 0,
        CatalogWarning: VIEW_DEFINITION_WARNING,
        FixHint: VIEW_DEFINITION_FIX,
    });
}

function makeConfig(overrides: Partial<RLSStartupPolicyCheckConfig> = {}): RLSStartupPolicyCheckConfig {
    return { Mode: 'sensitive', EnableRLSSessionStamping: true, BypassRoleName: 'mj_rls_bypass', ...overrides };
}

describe('AssertRLSEnforcementStartupHealth: policies present while stamping is off', () => {
    it('is fatal when unexpected policy tables exist, even with strictStartupCheck=false', () => {
        const report = makeReport({ Status: 'misconfigured', Mode: 'off', UnexpectedPolicyTables: ['__mj.conversation'] });
        expect(() =>
            AssertRLSEnforcementStartupHealth(report, makeConfig({ Mode: 'off', EnableRLSSessionStamping: false, StrictStartupCheck: false }))
        ).toThrow(/FATAL regardless of strictStartupCheck[\s\S]*mj rls reconcile --mode off[\s\S]*mode: 'sensitive'/);
    });

    it('is fatal when ActivePolicyCount > 0 even if UnexpectedPolicyTables is empty', () => {
        const report = makeReport({ Status: 'misconfigured', Mode: 'off', ActivePolicyCount: 5 });
        expect(() =>
            AssertRLSEnforcementStartupHealth(report, makeConfig({ Mode: 'off', EnableRLSSessionStamping: false, StrictStartupCheck: false }))
        ).toThrow(/5 active MJ RLS polic\(ies\)/);
    });

    it('allows mode=off when the readable catalog shows no policies', () => {
        const report = makeReport({ Mode: 'off', ActivePolicyCount: 0 });
        expect(() => AssertRLSEnforcementStartupHealth(report, makeConfig({ Mode: 'off', EnableRLSSessionStamping: false }))).not.toThrow();
    });

    it('allows mode=off with an entity override (stamping on) when a policy exists', () => {
        const report = makeReport({ Mode: 'off', ActivePolicyCount: 1 });
        expect(() => AssertRLSEnforcementStartupHealth(report, makeConfig({ Mode: 'off', StrictStartupCheck: true }))).not.toThrow();
    });
});

describe('AssertRLSEnforcementStartupHealth: elevated DDL login', () => {
    const elevated = makeReport({
        Status: 'degraded',
        HasElevatedDDLPrivilege: true,
        ElevatedDDLPrivilegeReason: "SQL Server 'sysadmin' server role and 'db_owner'/'dbo' database ownership",
    });

    it('refuses when strictStartupCheck is omitted and stamping is on', () => {
        expect(() => AssertRLSEnforcementStartupHealth(elevated, makeConfig())).toThrow(/MJAPI startup refused[\s\S]*MJ_Connect[\s\S]*db_owner/);
    });

    it('logs a critical warning instead when strictStartupCheck is explicitly false', () => {
        const logError = vi.fn();
        expect(() => AssertRLSEnforcementStartupHealth(elevated, makeConfig({ StrictStartupCheck: false }), logError)).not.toThrow();
        expect(logError).toHaveBeenCalledTimes(1);
        expect(logError.mock.calls[0][0]).toContain('CRITICAL WARNING');
        expect(logError.mock.calls[0][0]).toContain('sysadmin');
    });
});

describe('AssertRLSEnforcementStartupHealth: unreadable policy catalog', () => {
    it('refuses when stamping is on and strictStartupCheck is omitted', () => {
        expect(() => AssertRLSEnforcementStartupHealth(makeBlindReport('sensitive'), makeConfig())).toThrow(
            /MJAPI startup refused: RLS catalog inspection cannot verify database security policies[\s\S]*VIEW DEFINITION[\s\S]*Fix: Run `GRANT VIEW DEFINITION/
        );
    });

    it('warns when stamping is on and strictStartupCheck is explicitly false', () => {
        const logError = vi.fn();
        expect(() =>
            AssertRLSEnforcementStartupHealth(makeBlindReport('sensitive'), makeConfig({ StrictStartupCheck: false }), logError)
        ).not.toThrow();
        expect(logError).toHaveBeenCalledTimes(1);
        expect(logError.mock.calls[0][0]).toContain('RLS catalog inspection is incomplete');
    });

    it('refuses with mode=off and strictStartupCheck omitted, because it cannot confirm no policies remain', () => {
        const logError = vi.fn();
        expect(() =>
            AssertRLSEnforcementStartupHealth(makeBlindReport('off'), makeConfig({ Mode: 'off', EnableRLSSessionStamping: false }), logError)
        ).toThrow(
            /session identity stamping is off \(rlsEnforcement\.mode='off'\)[\s\S]*cannot confirm that no MJ RLS policies are active[\s\S]*GRANT VIEW DEFINITION[\s\S]*strictStartupCheck: false/
        );
        expect(logError).not.toHaveBeenCalled();
    });

    it('refuses with mode=off and strictStartupCheck=true', () => {
        expect(() =>
            AssertRLSEnforcementStartupHealth(makeBlindReport('off'), makeConfig({ Mode: 'off', EnableRLSSessionStamping: false, StrictStartupCheck: true }))
        ).toThrow(/RLS catalog inspection cannot verify database security policies/);
    });

    it('only warns with mode=off when strictStartupCheck is explicitly false', () => {
        const logError = vi.fn();
        expect(() =>
            AssertRLSEnforcementStartupHealth(
                makeBlindReport('off'),
                makeConfig({ Mode: 'off', EnableRLSSessionStamping: false, StrictStartupCheck: false }),
                logError
            )
        ).not.toThrow();
        expect(logError).toHaveBeenCalledTimes(1);
        expect(logError.mock.calls[0][0]).toContain('CRITICAL WARNING');
    });
});

describe('AssertRLSEnforcementStartupHealth: misconfigured status', () => {
    const misconfigured = makeReport({ Status: 'misconfigured', Errors: ['missing: MJ: Conversations'], FixHint: 'run `mj rls reconcile`' });

    it('refuses when stamping is on and strictStartupCheck is omitted', () => {
        expect(() => AssertRLSEnforcementStartupHealth(misconfigured, makeConfig())).toThrow(
            /misconfiguration: missing: MJ: Conversations Fix: run `mj rls reconcile`/
        );
    });

    it('does not refuse with mode=off when strictStartupCheck is omitted and the catalog is readable', () => {
        const report = makeReport({ Status: 'misconfigured', Mode: 'off', ActivePolicyCount: 0, Errors: ['drift'] });
        expect(() => AssertRLSEnforcementStartupHealth(report, makeConfig({ Mode: 'off', EnableRLSSessionStamping: false }))).not.toThrow();
    });
});
