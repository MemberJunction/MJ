/**
 * Pure checks for the Web Studio world seed (no database): fixture hygiene, deterministic IDs and
 * traffic, the four-tab app contract, and that the generated traffic produces the statistics the
 * Web Studio dashboards are built to show (B beats A, healthy guardrails, machine traffic present).
 *
 *   node --test packages/IntegrationTests/checks/web-studio-world.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    BuildSummitLandingSpec,
    BuildTraffic,
    ComputeArmStatistics,
    CountGoalOutcomes,
    CountWebStudioWorldPlan,
    DeterministicUUID,
    SeedWebStudioWorld,
    WEB_STUDIO_APPLICATION_ID,
    WEB_STUDIO_WORLD,
} from '../world/web-studio-seed.mjs';
import { WEB_STUDIO_WORLD as REEXPORTED_WORLD } from '../world/marketing-core-world.mjs';

const SEED_FILE = fileURLToPath(new URL('../world/web-studio-seed.mjs', import.meta.url));
const APP_FILE = fileURLToPath(new URL('../../../metadata/applications/.web-studio-application.json', import.meta.url));

/** Same guard patterns as the Marketing Core fixture test (character classes avoid self-matching). */
const DISALLOWED_TENANT_PATTERNS = [/b[l]ue\s*-?c[y]press/i, /c[i]matri/i, /s[o]und\s*-?post/i, /\ba[m]ith\b/i];
const SECRET_OR_PII_PATTERNS = [/\bsk-[A-Za-z0-9]{16,}/, /\bAKIA[0-9A-Z]{16}\b/, /\b\d{3}-\d{2}-\d{4}\b/, /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/];

const NOW = Date.UTC(2027, 2, 2, 15, 0, 0); // fixed clock for determinism checks
const IDS = {
    test: 'T0000000-0000-4000-8000-000000000001', variantA: 'VA000000-0000-4000-8000-000000000001', variantB: 'VB000000-0000-4000-8000-000000000001',
    landingPage: 'PL000000-0000-4000-8000-000000000001', agendaPage: 'PA000000-0000-4000-8000-000000000001', pagesEntity: 'EP000000-0000-4000-8000-000000000001',
    usersEntity: 'EU000000-0000-4000-8000-000000000001', owner: WEB_STUDIO_WORLD.owner.ID,
};

describe('Web Studio world fixture', () => {
    it('contains zero tenant names, secrets or real-looking personal data, and only .example addresses', () => {
        const text = readFileSync(SEED_FILE, 'utf8');
        for (const p of [...DISALLOWED_TENANT_PATTERNS, ...SECRET_OR_PII_PATTERNS]) assert.equal(p.test(text), false, `seed matches ${p}`);
        for (const email of text.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /@(\$\{WEB_STUDIO_DEMO_DOMAIN\}|northstar-demo\.example)$/, email);
        const traffic = BuildTraffic(NOW, IDS);
        const serialized = JSON.stringify(traffic);
        for (const p of DISALLOWED_TENANT_PATTERNS) assert.equal(p.test(serialized), false, `traffic matches ${p}`);
    });

    it('is re-exported from the Marketing Core world without changing it', () => {
        assert.equal(REEXPORTED_WORLD, WEB_STUDIO_WORLD);
        assert.equal(WEB_STUDIO_WORLD.owner.Email, `elena.vance@${WEB_STUDIO_WORLD.demoDomain}`);
    });

    it('declares the Web Studio app with exactly four tabs and no Workflows tab', () => {
        const app = JSON.parse(readFileSync(APP_FILE, 'utf8'));
        assert.equal(app.primaryKey.ID, WEB_STUDIO_APPLICATION_ID);
        assert.deepEqual(app.fields.DefaultNavItems.map((n) => n.Label), ['Pages', 'Brand Kits', 'Split Tests', 'Visitors']);
        assert.deepEqual(app.fields.DefaultNavItems.map((n) => n.DriverClass), ['PagesResource', 'BrandKitsResource', 'SplitTestsResource', 'VisitorsResource']);
        assert.equal(app.sync, undefined);
    });

    it('generates deterministic IDs and traffic for a fixed clock', () => {
        assert.equal(DeterministicUUID('brand-kit'), WEB_STUDIO_WORLD.brandKit.ID);
        assert.match(DeterministicUUID('x'), /^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
        const a = BuildTraffic(NOW, IDS);
        const b = BuildTraffic(NOW, IDS);
        assert.deepEqual(a, b);
        assert.equal(new Set(a.Events.map((e) => e.ID)).size, a.Events.length, 'event IDs are unique');
        assert.equal(new Set(a.Visitors.map((v) => v.VisitorKeyHash)).size, a.Visitors.length, 'visitor key hashes are unique');
        assert.equal(a.Visitors.length, CountWebStudioWorldPlan().Visitors);
        assert.ok(a.Events.every((e) => e.OccurredAt.getTime() <= NOW), 'no event is in the future');
        assert.ok(a.Events.every((e) => e.OccurredAt.getTime() >= NOW - 29 * 86_400_000), 'events span the 28-day test');
    });

    it('produces a winning treatment, healthy guardrails and a little machine traffic', () => {
        const traffic = BuildTraffic(NOW, IDS);
        const outcomes = CountGoalOutcomes(traffic, IDS);
        const [a, b] = outcomes['Form Submit'];
        assert.ok(b.Conversions / b.Exposed > a.Conversions / a.Exposed, 'B converts better than A');
        const stats = ComputeArmStatistics(outcomes['Form Submit'], 'Maximize', 1);
        assert.ok(stats.B.PBest > 0.95, `P(B best) = ${stats.B.PBest}`);
        for (const goal of WEB_STUDIO_WORLD.goals.filter((g) => g.GoalRole === 'Guardrail')) {
            for (const arm of outcomes[goal.Name]) assert.ok(arm.Conversions / arm.Exposed < goal.GuardrailKillThreshold, `${goal.Name} ${arm.Key} within limit`);
        }
        assert.equal(traffic.Events.filter((e) => e.IsMachineEvent).length, 2);
        assert.equal(traffic.Visitors.filter((v) => v.IdentityConfidence !== 'Anonymous').length, 5);
    });

    it('ships a 7-block landing spec with a Variant B hero override', () => {
        const spec = BuildSummitLandingSpec(3);
        assert.deepEqual(spec.Blocks.map((x) => x.Type), ['nav', 'hero', 'form-embed', 'stats', 'custom-island', 'checkout-embed', 'footer']);
        assert.equal(spec.VariantOverrides.B.BlockPropOverrides.hero.CtaLabel, 'Save my early-bird seat');
    });

    it('refuses to overwrite an unrelated existing row sharing a natural key', async () => {
        const fakeDb = {
            schema: '__mj',
            table: (t) => `[__mj].[${t}]`,
            quote: (c) => `[${c}]`,
            exec: async (sql) => {
                if (sql.includes('FROM [__mj].[User]') && sql.includes('Email = @email')) {
                    return [{ ID: 'FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF' }];
                }
                return [];
            },
        };
        await assert.rejects(() => SeedWebStudioWorld(fakeDb, NOW), /Refusing to overwrite non-seed User row/);
    });
});
