/**
 * Unit tests for ScopeEvaluator
 * Tests two-level scope evaluation: Application Ceiling -> Key Scopes
 * Uses alias-based mock for APIKeysEngineBase cached metadata
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { ScopeEvaluator } from '../ScopeEvaluator';
import { UserInfo } from '../__mocks__/core';
import { UserInfo as RequestUser } from '@memberjunction/core';
import {
    MJAPIScopeEntity,
    MJAPIApplicationScopeEntity,
    MJAPIKeyScopeEntity,
    MJAPIKeyApplicationEntity,
} from '../__mocks__/core-entities';
import {
    setMockBaseScopes,
    setMockBaseApplicationScopes,
    setMockBaseKeyApplications,
    setMockBaseKeyScopes,
    clearMockBaseState,
} from '../__mocks__/api-keys-base';
import type { AuthorizationRequest } from '../interfaces';

describe('ScopeEvaluator', () => {
    let evaluator: ScopeEvaluator;
    let contextUser: UserInfo;

    const baseRequest: AuthorizationRequest = {
        APIKeyId: 'key-1',
        UserId: 'user-1',
        ApplicationId: 'app-1',
        ScopePath: 'entity:read',
        Resource: 'Users',
    };

    beforeEach(() => {
        clearMockBaseState();
        evaluator = new ScopeEvaluator('deny');
        contextUser = new UserInfo({ ID: 'test-user' });

        // Default: single active scope
        setMockBaseScopes([
            new MJAPIScopeEntity({ ID: 'scope-1', FullPath: 'entity:read', IsActive: true }),
        ]);
    });

    describe.each(['action-id', 'Example'])('equivalent action identifiers matching %s', pattern => {
        it.each(['Include', 'Exclude', 'Deny'])('evaluates %s once across all aliases', async mode => {
            const rule = {
                ScopeID: 'scope-1', ResourcePattern: pattern, Priority: 0,
                PatternType: mode === 'Exclude' ? 'Exclude' as const : 'Include' as const, IsDeny: mode === 'Deny',
            };
            setMockBaseApplicationScopes([new MJAPIApplicationScopeEntity({
                ...rule, ID: 'app-rule', ApplicationID: 'app-1', ResourcePattern: '*', PatternType: 'Include', IsDeny: false,
            })]);
            const key = { ...rule, ID: 'key-rule', APIKeyID: 'key-1' };
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity(key),
                ...(rule.IsDeny ? [new MJAPIKeyScopeEntity({ ...key, ID: 'allow', ResourcePattern: '*', IsDeny: false })] : []),
            ]);
            const user = Object.assign(new RequestUser(), { ID: 'user-1' });
            for (const Resource of [['action-id', 'Example'], ['Example', 'action-id'], ['binding', 'action-id', 'Example']]) {
                const result = await evaluator.EvaluateAccess({ ...baseRequest, Resource }, user);
                expect(result.Allowed).toBe(mode === 'Include');
            }
            const unrelated = await evaluator.EvaluateAccess({ ...baseRequest, Resource: ['another-id', 'Other'] }, user);
            expect(unrelated.Allowed).toBe(mode !== 'Include');
        });
    });

    // =========================================================================
    // CONSTRUCTOR
    // =========================================================================

    describe('constructor', () => {
        it('should default to allow when no argument given', () => {
            const allowEval = new ScopeEvaluator();
            expect(allowEval).toBeDefined();
        });

        it('should accept deny default', () => {
            const denyEval = new ScopeEvaluator('deny');
            expect(denyEval).toBeDefined();
        });
    });

    // =========================================================================
    // APPLICATION BINDING
    // =========================================================================

    describe('EvaluateAccess() - application binding', () => {
        it('should deny if key is bound to a different application', async () => {
            setMockBaseKeyApplications([
                new MJAPIKeyApplicationEntity({ APIKeyID: 'key-1', ApplicationID: 'other-app' }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('not authorized for this application');
        });

        it('should proceed if key is bound to the requested application', async () => {
            setMockBaseKeyApplications([
                new MJAPIKeyApplicationEntity({ APIKeyID: 'key-1', ApplicationID: 'app-1' }),
            ]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });

        it('should allow global keys (no application bindings)', async () => {
            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });
    });

    // =========================================================================
    // APPLICATION CEILING
    // =========================================================================

    describe('EvaluateAccess() - application ceiling', () => {
        beforeEach(() => {
            setMockBaseKeyApplications([]);
        });

        it('should deny if scope path is not found', async () => {
            setMockBaseScopes([]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
        });

        it('should deny if application has no scope rules for the requested scope', async () => {
            setMockBaseApplicationScopes([]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('Application does not allow');
        });

        it('should allow if app ceiling includes the exact resource', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedAppRule).toBeDefined();
            expect(result.MatchedAppRule?.Pattern).toBe('Users');
        });

        it('should deny if app ceiling has a deny rule', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: true, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('denies access');
        });

        it('should support wildcard patterns in app ceiling', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: 'User*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });

        it('should deny if wildcard does not match resource', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Admin*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
        });
    });

    // =========================================================================
    // KEY SCOPES
    // =========================================================================

    describe('EvaluateAccess() - key scopes', () => {
        beforeEach(() => {
            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
        });

        it('should deny with no key scope rules (default: deny)', async () => {
            setMockBaseKeyScopes([]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
        });

        it('should allow with no key scope rules (default: allow)', async () => {
            const allowEval = new ScopeEvaluator('allow');
            setMockBaseKeyScopes([]);

            const result = await allowEval.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.Reason).toContain('no scope restrictions');
        });

        it('should allow if key scope includes the resource', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedKeyRule).toBeDefined();
        });

        it('should deny if key scope has deny rule', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: true, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
            expect(result.Reason).toContain('Key denies access');
        });

        it('should support Exclude pattern type (grant when NOT matching)', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'AdminData', PatternType: 'Exclude', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });

        it('should deny with Exclude pattern type when resource matches', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Exclude', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
        });
    });

    // =========================================================================
    // PRIORITY ORDERING
    // =========================================================================

    describe('EvaluateAccess() - priority ordering', () => {
        beforeEach(() => {
            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
        });

        it('should respect priority (higher priority wins)', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-deny', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: true, Priority: 0,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-allow', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 10,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });

        it('should prefer deny at same priority', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-allow', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-deny', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: true, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
        });

        it('should prioritize app ceiling rules too', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-deny', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: true, Priority: 0,
                }),
                new MJAPIApplicationScopeEntity({
                    ID: 'as-allow', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 10,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
        });
    });

    // =========================================================================
    // EVALUATED RULES TRACKING
    // =========================================================================

    describe('EvaluateAccess() - evaluated rules', () => {
        it('should include evaluated rules in result', async () => {
            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.EvaluatedRules.length).toBeGreaterThanOrEqual(2);

            const appRules = result.EvaluatedRules.filter(r => r.Level === 'application');
            const keyRules = result.EvaluatedRules.filter(r => r.Level === 'key');
            expect(appRules.length).toBeGreaterThanOrEqual(1);
            expect(keyRules.length).toBeGreaterThanOrEqual(1);
        });
    });

    // =========================================================================
    // MULTIPLE SCOPES
    // =========================================================================

    describe('EvaluateAccess() - agent scope', () => {
        it('should evaluate agent:execute scope', async () => {
            const agentScope = new MJAPIScopeEntity({ ID: 'scope-agent', FullPath: 'agent:execute', IsActive: true });
            setMockBaseScopes([agentScope]);

            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-agent',
                    ResourcePattern: 'Skip*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-agent',
                    ResourcePattern: 'Skip*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const request: AuthorizationRequest = {
                ...baseRequest,
                ScopePath: 'agent:execute',
                Resource: 'SkipAnalysisAgent',
            };

            const result = await evaluator.EvaluateAccess(request, contextUser as never);
            expect(result.Allowed).toBe(true);
        });
    });

    // =========================================================================
    // UTILITY
    // =========================================================================

    describe('GetKeyApplications()', () => {
        it('should return key applications from Base', async () => {
            setMockBaseKeyApplications([
                new MJAPIKeyApplicationEntity({ APIKeyID: 'key-1', ApplicationID: 'app-1' }),
                new MJAPIKeyApplicationEntity({ APIKeyID: 'key-1', ApplicationID: 'app-2' }),
            ]);

            const apps = await evaluator.GetKeyApplications('key-1', contextUser as never);
            expect(apps).toHaveLength(2);
        });

        it('should return empty for global keys', async () => {
            setMockBaseKeyApplications([]);
            const apps = await evaluator.GetKeyApplications('key-1', contextUser as never);
            expect(apps).toHaveLength(0);
        });
    });

    describe('ClearCache()', () => {
        it('should not throw', () => {
            expect(() => evaluator.ClearCache()).not.toThrow();
        });
    });

    // =========================================================================
    // ROW FILTER COLLECTION (plan §5.4 — most-restrictive-wins)
    // =========================================================================

    describe('EvaluateAccess() - row filter collection', () => {
        beforeEach(() => {
            setMockBaseKeyApplications([]);
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'as-1', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
        });

        it('should carry the RowFilterID of a matching filtered allow rule', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-1',
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedRowFilterIDs).toEqual(['filter-1']);
            expect(result.MatchedKeyRule?.RowFilterID).toBe('filter-1');
        });

        it('shadowing: a higher-priority unfiltered allow must NOT shadow a lower-priority filtered allow', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-broad', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'User*', PatternType: 'Include', IsDeny: false, Priority: 10,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-filtered', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-1',
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            // Both allowed AND the filter collected — the filter cannot be silently
            // defeated by a priority number.
            expect(result.Allowed).toBe(true);
            expect(result.MatchedRowFilterIDs).toEqual(['filter-1']);
            // MatchedKeyRule stays the highest-priority matching allow rule for compatibility.
            expect(result.MatchedKeyRule?.Id).toBe('ks-broad');
            expect(result.MatchedKeyRule?.RowFilterID).toBeNull();
            // The shadowed rule now appears in EvaluatedRules (it used to be absent).
            const filteredEval = result.EvaluatedRules.find(er => er.Rule.Id === 'ks-filtered');
            expect(filteredEval?.Matched).toBe(true);
            expect(filteredEval?.Result).toBe('Allowed');
        });

        it('two filtered matching rules → both filters collected, deduped and sorted', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 5,
                    RowFilterID: 'filter-b',
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-2', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'User*', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-a',
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-3', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-b', // duplicate — must dedupe
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedRowFilterIDs).toEqual(['filter-a', 'filter-b']);
        });

        it('unfiltered matching rules → empty MatchedRowFilterIDs', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedRowFilterIDs).toEqual([]);
        });

        it('a filter on a NON-matching rule is not collected', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-1', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-2', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Orders', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-1',
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(true);
            expect(result.MatchedRowFilterIDs).toEqual([]);
        });

        it('deny at highest priority still trumps and collects no filters', async () => {
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'ks-deny', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: true, Priority: 10,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'ks-filtered', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Include', IsDeny: false, Priority: 0,
                    RowFilterID: 'filter-1',
                }),
            ]);

            const result = await evaluator.EvaluateAccess(baseRequest, contextUser as never);
            expect(result.Allowed).toBe(false);
            expect(result.MatchedRowFilterIDs).toEqual([]);
        });

        it('keeps deny + Exclude as "deny everything except the pattern" across aliases', async () => {
            setMockBaseApplicationScopes([
                new MJAPIApplicationScopeEntity({
                    ID: 'app-rule', ApplicationID: 'app-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
            ]);
            setMockBaseKeyScopes([
                new MJAPIKeyScopeEntity({
                    ID: 'allow-all', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: '*', PatternType: 'Include', IsDeny: false, Priority: 0,
                }),
                new MJAPIKeyScopeEntity({
                    ID: 'deny-all-but', APIKeyID: 'key-1', ScopeID: 'scope-1',
                    ResourcePattern: 'Users', PatternType: 'Exclude', IsDeny: true, Priority: 10,
                }),
            ]);

            for (const Resource of ['Roles', ['some-id', 'Roles']] as const) {
                expect((await evaluator.EvaluateAccess({ ...baseRequest, Resource }, contextUser as never)).Allowed).toBe(false);
            }
            expect((await evaluator.EvaluateAccess({ ...baseRequest, Resource: ['some-id', 'Users'] }, contextUser as never)).Allowed).toBe(true);
        });
    });
});
