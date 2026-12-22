import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { MJAPIKeyEntity, MJAPIKeyScopeEntity } from '@memberjunction/core-entities';
import { APIKeysEngineBase } from '@memberjunction/api-keys-base';
import { APIKeysResourceComponent } from '../api-keys-resource.component';

/**
 * Regression tests for GitHub Issue #7354:
 * 1. "Active" KPI card shows 100% when TotalKeys is 0 (should hide badge or show neutral dash).
 * 2. Create API key wizard step 2 gives no way forward when no scopes exist (should explain
 *    that scopes are created on the Scopes tab and link to it).
 * 3. Health score ignores scopes and expiry (a single key with no scopes and no expiry scored 90,
 *    "Excellent Security"; should deduct for never-expiring keys and keys with no scopes and show
 *    a separate "no scopes" count).
 *
 * Written strictly against the existing public surface (and real templates on disk) so it runs in
 * the dashboards (node) vitest project, compiles and fails behaviorally on unmodified base, and
 * passes after the fix.
 */

const API_KEYS_DIR = path.resolve(__dirname, '..');

function readFile(name: string): string {
    return fs.readFileSync(path.join(API_KEYS_DIR, name), 'utf8');
}

interface MockKeyRow {
    ID: string;
    Label: string;
    Status: MJAPIKeyEntity['Status'];
    User: string;
    CreatedByUser: string;
    Hash: string;
    ExpiresAt: Date | null;
    LastUsedAt: Date | null;
    __mj_CreatedAt: Date;
    __mj_UpdatedAt: Date;
}

interface MockKeyScopeRow {
    ID: string;
    APIKeyID: string;
    ScopeID: string;
}

function makeKey(overrides: Partial<MockKeyRow> = {}): MockKeyRow {
    const now = new Date();
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        Label: 'Test Key',
        Status: 'Active',
        User: 'admin@example.com',
        CreatedByUser: 'admin@example.com',
        Hash: 'abcdef0123456789abcdef0123456789',
        ExpiresAt: null,
        LastUsedAt: null,
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
        ...overrides,
    };
}

interface MockRunViewParams {
    EntityName?: string;
    Fields?: string[];
    IgnoreMaxRows?: boolean;
    MaxRows?: number;
    ResultType?: string;
}

/** Matches MJ: API Key Scopes UserViewMaxRows metadata cap. */
const ENTITY_USER_VIEW_MAX_ROWS = 1000;

function mockRunViewData(
    keys: MockKeyRow[],
    keyScopes: MockKeyScopeRow[],
): { runViewsCalls: MockRunViewParams[][] } {
    const runViewsCalls: MockRunViewParams[][] = [];
    const resolveEntity = (params: MockRunViewParams) => {
        if (params.EntityName === 'MJ: API Keys') {
            return { Success: true, Results: keys as unknown as MJAPIKeyEntity[], ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: API Key Scopes') {
            const limit = params.IgnoreMaxRows ? keyScopes.length : (params.MaxRows ?? ENTITY_USER_VIEW_MAX_ROWS);
            return {
                Success: true,
                Results: keyScopes.slice(0, limit) as unknown as MJAPIKeyScopeEntity[],
                ErrorMessage: '',
            };
        }
        return { Success: true, Results: [], ErrorMessage: '' };
    };

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: MockRunViewParams) => resolveEntity(params)),
        RunViews: vi.fn(async (paramsList: MockRunViewParams[]) => {
            runViewsCalls.push(paramsList);
            return paramsList.map(resolveEntity);
        }),
    } as unknown as RunView);

    return { runViewsCalls };
}

function createComponent(): APIKeysResourceComponent {
    const comp = Object.create(APIKeysResourceComponent.prototype) as APIKeysResourceComponent;
    Object.assign(comp, {
        cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
        md: { Entities: [], CurrentUser: {} },
        NotifyLoadComplete: vi.fn(),
        APIKeys: [],
        RecentActivity: [],
        ScopeStats: [],
        TopUsedKeys: [],
        TotalKeys: 0,
        ActiveKeys: 0,
        RevokedKeys: 0,
        ExpiringSoonCount: 0,
        ExpiredKeys: 0,
        NeverUsedKeys: 0,
        categoryUIConfigs: new Map(),
        defaultUIConfig: { icon: 'fa-solid fa-ellipsis', color: 'var(--mj-text-muted)' },
    });
    return comp;
}

describe('Issue #7354: API Keys admin defects', () => {
    beforeEach(() => {
        vi.spyOn(APIKeysEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('1. Active card badge when there are no keys', () => {
        it('does not evaluate the Active card BadgeText to "100%" when TotalKeys is 0', () => {
            const html = readFile('api-keys-resource.component.html');
            const activeTileAttrs = html
                .split('<mj-stat-tile')
                .slice(1)
                .map(chunk => chunk.split('/>')[0])
                .find(attrs => /\bLabel="Active"/.test(attrs));
            expect(activeTileAttrs, 'Active mj-stat-tile should exist').toBeDefined();

            const badgeExprMatch = activeTileAttrs!.match(/\[BadgeText\]="([^"]+)"/);
            expect(badgeExprMatch, 'Active tile should bind [BadgeText]').not.toBeNull();

            const evaluateBadge = new Function(
                'TotalKeys',
                'ActiveKeys',
                `return (${badgeExprMatch![1]});`,
            ) as (totalKeys: number, activeKeys: number) => string | null | undefined;

            const emptyBadge = evaluateBadge(0, 0);
            expect(emptyBadge).not.toBe('100%');
            expect(emptyBadge === null || emptyBadge === undefined || emptyBadge === '' || emptyBadge === '—').toBe(true);

            expect(evaluateBadge(4, 3)).toBe('75%');
        });
    });

    describe('2. Create API key wizard step 2 when no scopes exist', () => {
        it('handles an empty ScopeCategories list by explaining scopes are created on the Scopes tab and linking to it', () => {
            const dialogHtml = readFile('api-key-create-dialog.component.html');
            const dialogTs = readFile('api-key-create-dialog.component.ts');
            const resourceHtml = readFile('api-keys-resource.component.html');

            expect(dialogHtml).toMatch(/ScopeCategories\.length\s*===\s*0/);
            expect(dialogHtml).toMatch(/Scopes<\/strong>\s*tab|Scopes tab/i);
            expect(dialogHtml).toMatch(/Go to Scopes tab/i);
            expect(dialogTs).toMatch(/@Output\(\)\s+\w*Scopes\w*\s*=\s*new EventEmitter/);
            expect(resourceHtml).toMatch(/\(NavigateToScopes\)|SwitchTab\('scopes'\)/);
        });
    });

    describe('3. Health score accounts for scopes and expiry', () => {
        it('flags a single key with no scopes and no expiry instead of scoring 90 Excellent Security', async () => {
            mockRunViewData([makeKey({ ExpiresAt: null, LastUsedAt: null })], []);
            const comp = createComponent();

            await comp.loadData();

            const score = comp.GetHealthScore();
            expect(score).not.toBeNull();
            expect(score!).toBeLessThan(75);
            expect(comp.GetHealthLabel()).not.toBe('Excellent Security');

            const html = readFile('api-keys-resource.component.html');
            expect(html).toMatch(/no scopes/i);
            expect(html).toMatch(/never expir/i);
        });

        it('deducts for a key with no scopes even when it expires and has been used', async () => {
            const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
            mockRunViewData([makeKey({ ExpiresAt: future, LastUsedAt: new Date() })], []);
            const comp = createComponent();

            await comp.loadData();

            const score = comp.GetHealthScore();
            expect(score).not.toBeNull();
            expect(score!).toBeLessThan(90);
        });

        it('deducts for a key that never expires even when it has scopes and has been used', async () => {
            const keyId = '11111111-1111-1111-1111-111111111111';
            mockRunViewData(
                [makeKey({ ID: keyId, ExpiresAt: null, LastUsedAt: new Date() })],
                [{ ID: 'ks-1', APIKeyID: keyId.toUpperCase(), ScopeID: 's1' }],
            );
            const comp = createComponent();

            await comp.loadData();

            const score = comp.GetHealthScore();
            expect(score).not.toBeNull();
            expect(score!).toBeLessThan(90);
        });

        it('scores 100 Excellent Security when all active keys have expiry, scopes, and recent usage', async () => {
            const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
            const keyId = '11111111-1111-1111-1111-111111111111';
            mockRunViewData(
                [makeKey({ ID: keyId, ExpiresAt: future, LastUsedAt: new Date() })],
                [{ ID: 'ks-1', APIKeyID: keyId, ScopeID: 's1' }],
            );
            const comp = createComponent();

            await comp.loadData();

            expect(comp.GetHealthScore()).toBe(100);
            expect(comp.GetHealthLabel()).toBe('Excellent Security');
        });

        it('requests MJ: API Key Scopes with IgnoreMaxRows: true so keys beyond the 1000-row cap keep their scopes', async () => {
            const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
            const keyId = '22222222-2222-2222-2222-222222222222';
            const fillerScopes: MockKeyScopeRow[] = Array.from({ length: ENTITY_USER_VIEW_MAX_ROWS }, (_, i) => ({
                ID: `ks-filler-${i}`,
                APIKeyID: '11111111-1111-1111-1111-111111111111',
                ScopeID: `s-${i}`,
            }));
            const targetScope: MockKeyScopeRow = {
                ID: 'ks-target',
                APIKeyID: keyId,
                ScopeID: 's-target',
            };
            const { runViewsCalls } = mockRunViewData(
                [makeKey({ ID: keyId, ExpiresAt: future, LastUsedAt: new Date() })],
                [...fillerScopes, targetScope],
            );
            const comp = createComponent();

            await comp.loadData();

            const keyScopesCall = runViewsCalls.flat().find(p => p.EntityName === 'MJ: API Key Scopes');
            expect(keyScopesCall, 'Expected RunViews call for MJ: API Key Scopes').toBeDefined();
            expect(keyScopesCall?.IgnoreMaxRows).toBe(true);
            expect(comp.GetHealthScore()).toBe(100);
            expect(comp.GetHealthLabel()).toBe('Excellent Security');
        });

        it('returns null when there are no keys', async () => {
            mockRunViewData([], []);
            const comp = createComponent();

            await comp.loadData();

            expect(comp.GetHealthScore()).toBeNull();
            expect(comp.GetHealthLabel()).toBe('No API keys yet');
        });
    });
});
