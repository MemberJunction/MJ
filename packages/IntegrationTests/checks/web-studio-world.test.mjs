/**
 * Pure checks for the Web Studio world seed (no database): fixture hygiene, deterministic IDs and
 * traffic, the four-tab app contract, both brands and their WCAG 2.1 AA kits, all ten pages and their
 * specs, the four split tests in three lifecycles (Running 3-arm with holdout, Completed with a promoted
 * winner, Paused with an armed guardrail in its warning band, Running 6-arm adaptive Thompson Sampling), multi-touch journeys and identity
 * progression, jurisdiction-aware consent, the GDPR tombstone (replayed through the real
 * `CoreVisitorService`), machine-traffic exclusion (real `BotEventClassifier` + sensitivity probes),
 * outcome counting checked against the real `SplitTestEngine` / `StatisticsEngine`, immutable kit
 * snapshots, seed-owned event pruning, canonical SubjectKeys with real visitor → principal promotion,
 * and an idempotent full seed (incl. reseeding over legacy / promoted rows) against a recording DB.
 * Requires the built MJGlobal, MJCore, PublicPagesCore, SplitTests, SplitTestsClient and MJServer packages.
 *
 *   node --test packages/IntegrationTests/checks/web-studio-world.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { UserInfo } from '../../MJCore/dist/index.js';
import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { CompileBrandKitCssVariables, RenderPageDocument, ValidatePageSpec } from '../../PublicPagesCore/dist/index.js';
import { ComputeBanditWeights, ComputeGoalStatistics, HashStringToSeed, SplitTestEngine } from '../../SplitTests/dist/index.js';
import { FormatCanonicalSubjectKey } from '../../SplitTestsClient/dist/index.js';
// The classifier's own leaf module: `visitors/index.js` also loads the server config (needs a database).
import { BotEventClassifier } from '../../MJServer/dist/visitors/BotEventClassifier.js';
import { CoreVisitorService } from '../../MJServer/dist/visitors/CoreVisitorService.js';
import {
    BuildBrandKitVersionAssetSnapshot,
    BuildBrandKitVersionConfiguration,
    BuildDailyCumulativeTrajectories,
    BuildPageSpec,
    BuildPageVersionPlan,
    BuildSummitLandingSpec,
    BuildTraffic,
    ComputeArmStatistics,
    CountGoalOutcomes,
    CountSplitTestOutcomes,
    CountWebStudioWorldPlan,
    DeterministicUUID,
    EvaluateGuardrails,
    IsInBurnIn,
    IsLegacyOriginNextSeedEvent,
    IsWebStudioSeedOwnedEvent,
    LegacyVisitorSubjectKey,
    ListWebStudioBrands,
    ListWebStudioDomains,
    ListWebStudioSplitTests,
    ReconcileSeedAssignments,
    ResolveTrafficIDs,
    SeedWebStudioWorld,
    SelectStaleSeedEvents,
    TeamPassesBanditShares,
    WebStudioGdprTombstoneFixture,
    WEB_STUDIO_APPLICATION_ID,
    WEB_STUDIO_EVENT_URL_PREFIXES,
    WEB_STUDIO_HUMAN_USER_AGENT,
    WEB_STUDIO_SEED_EVENT_MARKER,
    WEB_STUDIO_SECONDARY_DEMO_DOMAIN,
    WEB_STUDIO_WORLD,
} from '../world/web-studio-seed.mjs';
import { WEB_STUDIO_WORLD as REEXPORTED_WORLD } from '../world/marketing-core-world.mjs';
import { CreatePagesWorldProvider } from '../world/pages-world.mjs';
import { ComputeWebStudioEngineGoalMetrics, EvaluateEngineGuardrails, InjectMachineConversionProbe, OutcomeTuples, UnflagProbe } from './marketing-core-slice8.check.mjs';

const SEED_FILE = fileURLToPath(new URL('../world/web-studio-seed.mjs', import.meta.url));
const APP_FILE = fileURLToPath(new URL('../../../metadata/applications/.web-studio-application.json', import.meta.url));

/** Same guard patterns as the Marketing Core fixture test (character classes avoid self-matching). */
const DISALLOWED_TENANT_PATTERNS = [/b[l]ue\s*-?c[y]press/i, /c[i]matri/i, /s[o]und\s*-?post/i, /\ba[m]ith\b/i];
const SECRET_OR_PII_PATTERNS = [/\bsk-[A-Za-z0-9]{16,}/, /\bAKIA[0-9A-Z]{16}\b/, /\b\d{3}-\d{2}-\d{4}\b/, /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/];

const DAY_MS = 86_400_000; // 24h in milliseconds
const NOW = Date.UTC(2027, 2, 2, 15, 0, 0); // fixed clock for determinism checks (minute-aligned)
const IDS = {
    test: 'T0000000-0000-4000-8000-000000000001', variantA: 'VA000000-0000-4000-8000-000000000001', variantB: 'VB000000-0000-4000-8000-000000000001',
    landingPage: 'PL000000-0000-4000-8000-000000000001', agendaPage: 'PA000000-0000-4000-8000-000000000001', pagesEntity: 'EP000000-0000-4000-8000-000000000001',
    usersEntity: 'EU000000-0000-4000-8000-000000000001', owner: WEB_STUDIO_WORLD.owner.ID,
};
const TRAFFIC = BuildTraffic(NOW, IDS);
const RESOLVED = ResolveTrafficIDs(IDS);
const visitorID = (key) => DeterministicUUID(`visitor:${key}`);
const splitTest = (key) => ListWebStudioSplitTests().find((t) => t.Key === key);
const eventsOf = (id) => TRAFFIC.Events.filter((e) => e.VisitorID === id);
const parse = (json) => (json ? JSON.parse(json) : null);

/** Traffic over the world's own deterministic (valid) UUIDs — what the real engine and provider see. */
const WORLD_TRAFFIC = BuildTraffic(NOW, {});
const WORLD_IDS = ResolveTrafficIDs({});
const HOUR_MS = 3_600_000; // 1h in milliseconds

describe('Web Studio world fixture', () => {
    it('contains zero tenant names, secrets or real-looking personal data, and only .example addresses', () => {
        const text = readFileSync(SEED_FILE, 'utf8');
        for (const p of [...DISALLOWED_TENANT_PATTERNS, ...SECRET_OR_PII_PATTERNS]) assert.equal(p.test(text), false, `seed matches ${p}`);
        for (const email of text.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /@(northstar-demo|harborline-demo)\.example$/, email);
        // Template hosts (`${…}`) are built from the reserved-domain constants, which are asserted above.
        for (const [, host] of text.matchAll(/https?:\/\/([A-Za-z0-9.${}_-]+)/g)) assert.ok(/\.example$|^www\.w3\.org$|\$\{/.test(host), `non-reserved host ${host}`);
        const generatedHosts = JSON.stringify(TRAFFIC).match(/https?:\/\/[A-Za-z0-9.-]+/g) ?? [];
        assert.ok(generatedHosts.length > 0 && generatedHosts.every((h) => h.endsWith('.example')), 'every generated URL uses a reserved .example host');
        const serialized = JSON.stringify(TRAFFIC);
        for (const p of DISALLOWED_TENANT_PATTERNS) assert.equal(p.test(serialized), false, `traffic matches ${p}`);
        for (const email of serialized.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /@northstar-demo\.example$/, email);
    });

    it('is re-exported from the Marketing Core world without changing it', () => {
        assert.equal(REEXPORTED_WORLD, WEB_STUDIO_WORLD);
        assert.equal(WEB_STUDIO_WORLD.owner.Email, `elena.vance@${WEB_STUDIO_WORLD.demoDomain}`);
        assert.equal(WEB_STUDIO_WORLD.secondaryDemoDomain, WEB_STUDIO_SECONDARY_DEMO_DOMAIN);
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
        const again = BuildTraffic(NOW, IDS);
        assert.deepEqual(TRAFFIC, again);
        for (const table of ['Visitors', 'Assignments', 'Events']) {
            assert.equal(new Set(TRAFFIC[table].map((r) => r.ID)).size, TRAFFIC[table].length, `${table} IDs are unique`);
            assert.equal(new Set(TRAFFIC[table].map((r) => Object.keys(r).join(','))).size, 1, `${table} rows share one column set (the MERGE reads row 0)`);
        }
        assert.equal(new Set(TRAFFIC.Visitors.map((v) => v.VisitorKeyHash)).size, TRAFFIC.Visitors.length, 'visitor key hashes are unique');
        assert.equal(new Set(TRAFFIC.Assignments.map((a) => `${a.SplitTestID}|${a.SubjectKey}`)).size, TRAFFIC.Assignments.length, 'one assignment per (test, subject)');
        assert.equal(TRAFFIC.Visitors.length, CountWebStudioWorldPlan().Visitors);
        const oldest = Math.max(...ListWebStudioSplitTests().map((t) => t.Test.StartedDaysAgo));
        assert.ok(TRAFFIC.Events.every((e) => e.OccurredAt.getTime() <= NOW), 'no event is in the future');
        assert.ok(TRAFFIC.Events.every((e) => e.OccurredAt.getTime() >= NOW - (oldest + 1) * DAY_MS), 'events span the oldest test window');
        const heroStart = NOW - (WEB_STUDIO_WORLD.splitTest.StartedDaysAgo + 1) * DAY_MS;
        assert.ok(TRAFFIC.Events.filter((e) => e.SplitTestID === IDS.test).every((e) => e.OccurredAt.getTime() >= heroStart), 'hero events span the 30-day test');
        assert.ok(TRAFFIC.Events.every((e) => WEB_STUDIO_EVENT_URL_PREFIXES.some((p) => e.PageURL?.startsWith(p))), 'every event lives under a seed-owned URL prefix (prune covers it)');
    });

    it('produces a winning treatment, healthy guardrails and machine traffic on the hero test', () => {
        const outcomes = CountGoalOutcomes(TRAFFIC, IDS);
        const [a, b, h] = outcomes['Form Submit'];
        assert.deepEqual([a.Key, b.Key, h.Key], ['A', 'B', 'H']);
        assert.ok(b.Conversions / b.Exposed > a.Conversions / a.Exposed, 'B converts better than A');
        const stats = ComputeArmStatistics(outcomes['Form Submit'], 'Maximize', 1);
        assert.ok(stats.B.PBest > 0.95, `P(B best) = ${stats.B.PBest}`);
        for (const goal of WEB_STUDIO_WORLD.goals.filter((g) => g.GoalRole === 'Guardrail')) {
            for (const arm of outcomes[goal.Name].filter((x) => !x.IsHoldout)) assert.ok(arm.Conversions / arm.Exposed < goal.GuardrailKillThreshold, `${goal.Name} ${arm.Key} within limit`);
        }
        assert.ok(outcomes['Checkout errors'].some((x) => x.Conversions > 0), 'the checkout-error guardrail has real (sub-threshold) data');
        const expectedMachine = 2 + WEB_STUDIO_WORLD.machineVisitors.reduce((n, bot) => n + bot.Events.length, 0);
        assert.equal(TRAFFIC.Events.filter((e) => e.IsMachineEvent).length, expectedMachine);
        assert.equal(TRAFFIC.Visitors.filter((v) => v.IdentityConfidence !== 'Anonymous').length, WEB_STUDIO_WORLD.namedVisitors.length);
    });

    it('ships a 10-block Summit landing spec with Variant B and Variant C overrides that validates and renders without a control flash', () => {
        const spec = BuildSummitLandingSpec(3);
        assert.deepEqual(spec.Blocks.map((x) => x.Type), ['nav', 'hero', 'stats', 'split-feature', 'split-feature', 'form-embed', 'custom-island', 'checkout-embed', 'faq', 'footer']);
        assert.equal(spec.Blocks.find((x) => x.Type === 'faq').Props.Items.length, 5);
        assert.equal(spec.VariantOverrides.B.BlockPropOverrides.hero.CtaLabel, 'Save my early-bird seat');
        assert.equal(spec.VariantOverrides.C.BlockPropOverrides.hero.CtaLabel, 'Price a team pass');
        const result = ValidatePageSpec(spec);
        assert.equal(result.Valid, true, JSON.stringify(result.Errors));
        assert.deepEqual(result.Warnings, []);
        const render = (key) => RenderPageDocument({ Spec: spec, Title: 'Summit', VariantKey: key });
        const control = render('A');
        assert.equal(control.AppliedVariantKey, null, 'A is the control layout');
        assert.deepEqual(control.Islands.sort(), ['checkout', 'custom', 'form']);
        const b = render('B');
        assert.equal(b.AppliedVariantKey, 'B');
        assert.ok(b.Html.includes('Save my early-bird seat') && !b.Html.includes('Reserve your seat'), 'B renders without control flash');
        const c = render('C');
        assert.ok(c.Html.includes('Price a team pass') && !c.Html.includes('Reserve your seat') && !c.Html.includes('x-countdown'), 'C renders its hero and hides the countdown');
        assert.equal(c.Title, 'Northstar Summit 2027 · Team passes');
        assert.deepEqual(BuildSummitLandingSpec(1).Blocks.length, 4, 'v1 is the shorter launch page');
        assert.equal(BuildSummitLandingSpec(1).VariantOverrides, undefined, 'v1 predates the hero test');
        assert.deepEqual(Object.keys(BuildSummitLandingSpec(2).VariantOverrides), ['B']);
        assert.equal(BuildSummitLandingSpec(4).Blocks.length, 10, 'the v4 draft keeps all 10 blocks');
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

describe('Web Studio world: brands, brand kits and domains', () => {
    it('declares two brands, each with a complete, distinct brand kit', () => {
        const brands = ListWebStudioBrands();
        assert.deepEqual(brands.map((b) => b.Brand.Name), ['Northstar Labs', 'Harborline Events']);
        assert.deepEqual(WEB_STUDIO_WORLD.brandKitVersions.map((v) => v.Status), ['Superseded', 'Superseded', 'Published']);
        assert.deepEqual(WEB_STUDIO_WORLD.secondaryBrandKitVersions.map((v) => v.Status), ['Published', 'Draft']);
        assert.notEqual(brands[0].Brand.ID, brands[1].Brand.ID);
        assert.notEqual(brands[0].Kit.ID, brands[1].Kit.ID);
        for (const { Key, Kit, Versions } of brands) {
            assert.ok(Kit.NeverInvent.length >= 4, `${Key} NeverInvent guardrails`);
            assert.equal(Kit.GenerationPolicy.AllowSyntheticPeople, false, `${Key} never generates synthetic people`);
            assert.ok(Kit.Configuration.EditorialVoice.ToneTraits.length >= 3 && Kit.Configuration.EditorialVoice.BannedPhrases.length >= 3, `${Key} EditorialVoice`);
            assert.ok(['pill', 'rounded', 'square'].includes(Kit.Configuration.WebTokens.ButtonStyle), `${Key} WebTokens`);
            for (const v of Versions) {
                const config = BuildBrandKitVersionConfiguration(Key, v.VersionNumber);
                assert.deepEqual(config.Style.Typography.map((t) => t.Role), ['Display', 'Headline', 'Subhead', 'Body', 'Caption'], `${Key} v${v.VersionNumber} full typography scale`);
                assert.ok(config.Style.Typography.every((t) => t.Weight && t.Notes), `${Key} v${v.VersionNumber} sizes and weights`);
            }
            assert.equal(Versions.filter((v) => v.Status === 'Published').length, 1, `${Key} has exactly one Published kit version`);
        }
        assert.throws(() => BuildBrandKitVersionConfiguration('harborline', 3), /Unknown brand kit version/);
    });

    it('audits every kit version and both dark-mode palettes as WCAG 2.1 AA via CompileBrandKitCssVariables', () => {
        const primaries = {};
        for (const { Key, Kit, Versions } of ListWebStudioBrands()) {
            for (const v of Versions) {
                const config = BuildBrandKitVersionConfiguration(Key, v.VersionNumber);
                const compiled = CompileBrandKitCssVariables({ Style: config.Style, WebTokens: config.WebTokens });
                assert.equal(compiled.Contrast.PassesAA, true, `${Key} v${v.VersionNumber}: ${compiled.Contrast.Warnings.join('; ')}`);
                assert.ok(compiled.Contrast.Checks.every((check) => check.Passes), `${Key} v${v.VersionNumber} every audited pair passes`);
                primaries[`${Key}:${v.VersionNumber}`] = compiled.Variables['--mj-page-primary'];
            }
            assert.equal(CompileBrandKitCssVariables({ Style: { Palette: Kit.DarkModePalette } }).Contrast.PassesAA, true, `${Key} dark-mode palette`);
            const liveStyle = CompileBrandKitCssVariables({ Style: Kit.Style, WebTokens: Kit.Configuration.WebTokens });
            assert.equal(liveStyle.Contrast.PassesAA, true, `${Key} live kit style`);
        }
        assert.equal(primaries['northstar:3'], '#1747a6');
        assert.equal(primaries['harborline:1'], '#0f6b5c');
        assert.notEqual(primaries['harborline:1'], primaries['harborline:2'], 'the Harborline draft really changes the primary');
        assert.notEqual(primaries['northstar:2'], primaries['northstar:3'], 'the Summit refresh really changes the Northstar primary');
    });

    it('ships bespoke primary and dark-mode SVG logos per brand, each backed by a file', () => {
        for (const { Key, Brand, Assets } of ListWebStudioBrands()) {
            assert.deepEqual(Assets.map((a) => a.Configuration.ColorScheme).sort(), ['dark', 'light'], `${Key} primary + dark-mode logo`);
            assert.equal(Assets.filter((a) => a.IsPrimary).length, 1, `${Key} exactly one primary logo`);
            for (const asset of Assets) {
                const svg = Buffer.from(asset.Configuration.PublicURL.replace(/^data:image\/svg\+xml;base64,/, ''), 'base64').toString('utf8');
                assert.ok(svg.startsWith('<svg') && svg.includes(`aria-label="${Brand.Name}"`), `${asset.Name} is an accessible ${Brand.Name} SVG`);
                assert.ok(!/<script|on\w+=/i.test(svg), `${asset.Name} carries no script`);
                assert.ok(WEB_STUDIO_WORLD.files.some((f) => DeterministicUUID(asset.FileKey) === f.ID && f.BrandKey === Key), `${asset.Name} file row`);
            }
        }
    });

    it('declares two verified domains; Harborline carries redirects and response headers', () => {
        const domains = ListWebStudioDomains();
        assert.deepEqual(domains.map((d) => d.Hostname), ['summit.northstar-demo.example', 'events.harborline-demo.example']);
        assert.ok(domains.every((d) => d.Status === 'Verified'));
        const harborline = domains.find((d) => d.Key === 'harborline');
        assert.equal(harborline.Configuration.Redirects.length, 2);
        assert.ok(harborline.Configuration.Redirects.every((r) => r.FromPath.startsWith('/') && [301, 302].includes(r.StatusCode)));
        assert.equal(harborline.Configuration.ResponseHeaders['X-Harborline-Edge'], 'demo-edge-1');
        assert.equal(domains.find((d) => d.Key === 'northstar').Configuration, null);
        assert.deepEqual(domains.map((d) => d.DefaultPageKey), ['landing', 'workshops']);
    });
});

describe('Web Studio world: pages and page versions', () => {
    it('declares all ten pages across both domains with their lifecycles', () => {
        const pages = Object.fromEntries(WEB_STUDIO_WORLD.pages.map((p) => [p.Name, p]));
        const expected = {
            'Summit 2027 Landing': ['Published', 'northstar', null], 'Summit Agenda & Tracks': ['Published', 'northstar', null], 'Call for Speakers': ['Draft', 'northstar', 'landing'],
            'Enterprise Team Passes': ['Published', 'northstar', 'landing'], 'Annual Member Renewal 2027': ['Published', null, null], 'Partner Ecosystem Directory': ['Draft', null, null],
            'Spring Builders Webinar Series': ['Paused', null, null], 'Harborline Workshop Series': ['Published', 'harborline', null], 'Harborline Leadership Forum': ['Published', 'harborline', null],
            'Annual Impact Report 2026': ['Archived', null, null],
        };
        assert.equal(WEB_STUDIO_WORLD.pages.length, 10);
        for (const [name, [status, domain, parent]] of Object.entries(expected)) {
            assert.ok(pages[name], `${name} exists`);
            assert.deepEqual([pages[name].Status, pages[name].Domain, pages[name].Parent], [status, domain, parent], name);
            assert.equal(pages[name].OnDomain, domain !== null, `${name} legacy OnDomain flag`);
        }
        assert.ok(WEB_STUDIO_WORLD.pages.filter((p) => p.Domain === 'harborline').every((p) => p.Brand === 'harborline'), 'Harborline pages belong to Harborline');
        assert.deepEqual(WEB_STUDIO_WORLD.pages.filter((p) => p.SplitTestKey).map((p) => `${p.Key}:${p.SplitTestKey}`), ['landing:hero', 'teams:teamPasses', 'renew:renewal', 'webinars:webinar']);
        assert.equal(new Set(WEB_STUDIO_WORLD.pages.map((p) => `${p.Domain}|${p.Slug}`)).size, 10, 'slugs are unique per domain');
    });

    it('gives the landing page 4 versions and validates every page version spec', () => {
        const plan = BuildPageVersionPlan();
        assert.deepEqual(plan.filter((v) => v.PageKey === 'landing').map((v) => v.Status), ['Superseded', 'Superseded', 'Published', 'Draft']);
        for (const v of plan) {
            const result = ValidatePageSpec(BuildPageSpec(v.PageKey, v.VersionNumber));
            assert.equal(result.Valid, true, `${v.PageKey} v${v.VersionNumber}: ${JSON.stringify(result.Errors)}`);
            assert.deepEqual(result.Warnings, [], `${v.PageKey} v${v.VersionNumber} has no warnings`);
        }
        assert.equal(plan.length, CountWebStudioWorldPlan().PageVersions);
        for (const page of WEB_STUDIO_WORLD.pages) {
            const published = plan.filter((v) => v.PageKey === page.Key && v.Status === 'Published');
            assert.equal(published.length, ['Draft', 'Archived'].includes(page.Status) ? 0 : 1, `${page.Key} published version count`);
        }
        assert.throws(() => BuildPageSpec('missing'), /No spec builder/);
    });

    it('pins each live page version to its own brand\'s newest non-draft kit version at publish time (drafts pin nothing)', () => {
        for (const v of BuildPageVersionPlan()) {
            const page = WEB_STUDIO_WORLD.pages.find((p) => p.Key === v.PageKey);
            if (v.Status === 'Draft' || !page.PinKit) {
                assert.equal(v.PinnedKitVersion, null, `${v.PageKey} v${v.VersionNumber} pins nothing`);
                continue;
            }
            const brand = ListWebStudioBrands().find((b) => b.Key === page.Brand);
            assert.ok(brand.Versions.includes(v.PinnedKitVersion), `${v.PageKey} v${v.VersionNumber} pins its own brand`);
            assert.notEqual(v.PinnedKitVersion.Status, 'Draft');
            assert.ok(v.PinnedKitVersion.DaysAgo >= v.DaysAgo, `${v.PageKey} v${v.VersionNumber} pins a kit published before it went live`);
        }
        const pinOf = (key, n) => BuildPageVersionPlan().find((v) => v.PageKey === key && v.VersionNumber === n).PinnedKitVersion?.VersionNumber;
        assert.deepEqual([pinOf('landing', 1), pinOf('landing', 2), pinOf('landing', 3)], [2, 2, 3], 'older landing versions keep their older kit pin');
        assert.deepEqual([pinOf('workshops', 1), pinOf('forum', 2)], [1, 1], 'Harborline pages pin v1, never the v2 draft');
    });
});

describe('Web Studio world: split-test lifecycles', () => {
    it('runs the hero test as Running Thompson Sampling with A / B / Holdout H and isolates the holdout', () => {
        const hero = splitTest('hero');
        assert.equal(hero.Test.Status, 'Running');
        assert.equal(hero.Test.PartitionStrategy, 'Thompson Sampling');
        assert.equal(hero.Test.StartedDaysAgo, 30);
        assert.deepEqual(hero.Variants.map((v) => [v.VariantKey, v.IsHoldout]), [['A', false], ['B', false], ['H', true]]);
        assert.equal(hero.Test.HoldoutPct, hero.Variants.find((v) => v.IsHoldout).TrafficWeight);
        const holdoutID = RESOLVED.arms.hero.H;
        const holdout = TRAFFIC.Assignments.filter((a) => a.SplitTestVariantID === holdoutID);
        assert.ok(holdout.length > 50, 'a realistic holdout cohort');
        assert.ok(holdout.every((a) => a.FirstExposedAt === null && a.ExposureCount === 0), 'holdout assignees are never exposed');
        const holdoutVisitors = new Set(holdout.map((a) => a.VisitorID));
        const leaked = TRAFFIC.Events.filter((e) => !e.IsMachineEvent && holdoutVisitors.has(e.VisitorID) && (e.EventType === 'Split Test Expose' || (e.SplitTestVariantID && e.SplitTestVariantID !== holdoutID)));
        assert.deepEqual(leaked, [], 'holdout visitors never see an exposure or a treatment');
        const outcomes = CountGoalOutcomes(TRAFFIC, IDS)['Form Submit'];
        const stats = ComputeArmStatistics(outcomes, 'Maximize', 7);
        assert.equal(stats.H.PBest, null, 'the holdout never competes for P(best)');
        assert.equal(stats.H.PValue, null);
        assert.ok(stats.H.Rate > 0 && stats.H.Rate < stats.B.Rate, 'holdout baseline is measured over assigned visitors and trails B');
        assert.ok(Math.abs(stats.A.PBest + stats.B.PBest - 1) < 1e-9, 'P(best) is shared by the competing arms only');
    });

    it('ramps the bandit toward B over the 30 days', () => {
        const start = NOW - 30 * DAY_MS;
        const competing = TRAFFIC.Assignments.filter((a) => a.SplitTestID === IDS.test && a.SplitTestVariantID !== RESOLVED.arms.hero.H && a.SubjectKey && a.AssignedAt.getTime() < NOW - DAY_MS);
        const share = (from, to) => {
            const slice = competing.filter((a) => a.AssignedAt.getTime() >= from && a.AssignedAt.getTime() < to);
            return slice.filter((a) => a.SplitTestVariantID === IDS.variantB).length / slice.length;
        };
        const early = share(start, start + 10 * DAY_MS);
        const late = share(NOW - 10 * DAY_MS, NOW);
        assert.ok(late > early + 0.1, `B share grows (early ${early.toFixed(2)}, late ${late.toFixed(2)})`);
    });

    it('completes the renewal test with a promoted Treatment B winner and sticky returning visitors', () => {
        const renewal = splitTest('renewal');
        assert.equal(renewal.Test.Status, 'Completed');
        assert.equal(renewal.Test.WinnerVariantKey, 'B');
        assert.ok(renewal.Test.EndedDaysAgo < renewal.Test.StartedDaysAgo);
        const outcomes = CountSplitTestOutcomes(TRAFFIC, 'renewal', IDS);
        const stats = ComputeArmStatistics(outcomes['Renewal Checkout'], 'Maximize', 11);
        assert.ok(stats.B.PBest > 0.95, `promoted winner is decisive: P(B best) = ${stats.B.PBest}`);
        const assignments = TRAFFIC.Assignments.filter((a) => a.SplitTestID === RESOLVED.tests.renewal);
        assert.equal(assignments.length, WEB_STUDIO_WORLD.renewalVisitorCount);
        const returning = assignments.filter((a) => a.ExposureCount > 1);
        assert.ok(returning.length > assignments.length / 3, `${returning.length} returning visitors`);
        const endedAt = NOW - renewal.Test.EndedDaysAgo * DAY_MS;
        for (const a of returning) {
            const visits = eventsOf(a.VisitorID).filter((e) => e.EventType === 'Page View');
            assert.equal(visits.length, a.ExposureCount, 'one page view per returning visit');
            assert.equal(new Set(visits.map((e) => e.SessionID)).size, visits.length, 'each visit is its own session');
            assert.ok(eventsOf(a.VisitorID).every((e) => e.SplitTestVariantID === a.SplitTestVariantID), 'a returning visitor always sees the same arm (stickiness)');
            assert.ok(a.LastExposedAt > a.FirstExposedAt && a.LastExposedAt.getTime() <= endedAt, 'repeat exposures fall inside the test window');
        }
    });

    it('pauses the webinar test mid-flight with Form Abandonment in its warning band (not breached)', () => {
        const webinar = splitTest('webinar');
        assert.equal(webinar.Test.Status, 'Paused');
        assert.match(webinar.Test.Configuration.Custom.PauseReason, /Form Abandonment/);
        const pausedAt = NOW - webinar.Test.PausedDaysAgo * DAY_MS;
        assert.ok(TRAFFIC.Events.filter((e) => e.SplitTestID === RESOLVED.tests.webinar && !e.IsMachineEvent).every((e) => e.OccurredAt.getTime() < pausedAt), 'no human traffic after the pause');
        const guardrails = EvaluateGuardrails(CountSplitTestOutcomes(TRAFFIC, 'webinar', IDS), webinar.Goals);
        const control = guardrails.find((g) => g.Goal === 'Form Abandonment' && g.Key === 'A');
        assert.ok(control.Warning && !control.Breach, `A abandonment ${control.Rate} sits between ${control.WarningThreshold} and ${control.KillThreshold}`);
        assert.equal(guardrails.find((g) => g.Key === 'B').Warning, false, 'the short form is healthy');
        const register = CountSplitTestOutcomes(TRAFFIC, 'webinar', IDS)['Webinar Registration'];
        assert.ok(register[1].Conversions / register[1].Exposed > register[0].Conversions / register[0].Exposed, 'the short form converts better');
    });
});

describe('Web Studio world: journeys, consent, GDPR and machine traffic', () => {
    it('walks Devon Cole through a full multi-touch journey: ad → view → expose → form → checkout', () => {
        const events = eventsOf(visitorID('devon')).filter((e) => e.SplitTestID === IDS.test || e.Channel === 'Ad').sort((x, y) => x.OccurredAt - y.OccurredAt);
        const steps = events.map((e) => (e.EventType === 'Custom' ? parse(e.Properties).EventName : e.EventType)).filter((step, i, all) => step !== 'Split Test Expose' || all[i - 1] !== step);
        assert.deepEqual(steps, ['ad-click', 'Page View', 'Split Test Expose', 'Form Start', 'Form Submit', 'Checkout Start', 'Checkout Complete'], 'repeat exposures collapse to one funnel step');
        assert.equal(events[0].Channel, 'Ad');
        assert.ok(events[0].ClickID, 'the ad touch carries a click ID');
        assert.ok(events.slice(1).every((e) => e.SplitTestVariantID === events[1].SplitTestVariantID), 'one arm across the funnel');
        assert.equal(new Set(events.map((e) => e.SessionID)).size, 1, 'one session');
        const visitor = TRAFFIC.Visitors.find((v) => v.ID === visitorID('devon'));
        const firstTouch = parse(visitor.FirstTouchAttribution);
        assert.equal(firstTouch.UTMMedium, 'cpc', 'first-touch attribution is the paid-search touch');
        assert.equal(firstTouch.CapturedAt, events[0].OccurredAt.toISOString(), 'first touch is the ad click itself');
        assert.equal(visitor.FirstSeenAt.getTime(), events[0].OccurredAt.getTime(), 'Devon is first seen at the ad click, not the landing view');
    });

    it('derives every visitor\'s FirstSeenAt, LastSeenAt and touch attribution from the complete journey', () => {
        const byVisitor = new Map(TRAFFIC.Visitors.map((v) => [v.ID, v]));
        for (const e of TRAFFIC.Events) {
            const v = byVisitor.get(e.VisitorID);
            assert.ok(v, `${e.ID} belongs to a seeded visitor`);
            assert.ok(e.OccurredAt >= v.FirstSeenAt, `${e.ID} must not precede ${v.ID}'s FirstSeenAt`);
            assert.ok(e.OccurredAt <= v.LastSeenAt, `${e.ID} must not follow ${v.ID}'s LastSeenAt`);
        }
        for (const v of TRAFFIC.Visitors.filter((x) => x.FirstTouchAttribution)) {
            assert.equal(parse(v.FirstTouchAttribution).CapturedAt, v.FirstSeenAt.toISOString(), `${v.ID} first touch is when it was first seen`);
            assert.ok(new Date(parse(v.LastTouchAttribution).CapturedAt) <= v.LastSeenAt, `${v.ID} last touch is not after LastSeenAt`);
        }
        const marcus = byVisitor.get(visitorID('marcus'));
        const harborline = eventsOf(visitorID('marcus')).find((e) => e.PageURL.startsWith(`https://events.${WEB_STUDIO_SECONDARY_DEMO_DOMAIN}/`));
        assert.equal(marcus.FirstSeenAt.getTime(), harborline.OccurredAt.getTime(), 'Marcus is first seen on the Harborline forum (his earliest touch)');
        assert.equal(parse(marcus.FirstTouchAttribution).PageURL, harborline.PageURL);
        assert.equal(parse(marcus.Configuration).Custom.IdentityTimeline[0].At, marcus.FirstSeenAt.toISOString(), 'his identity timeline starts there too');
    });

    it('records identity confidence progression (Anonymous → Self Asserted → Verified) for every persona', () => {
        assert.deepEqual(WEB_STUDIO_WORLD.namedVisitors.map((n) => n.FullName), ['Elena Vance', 'Marcus Hale', 'Priya Raman', 'Theo Brandt', 'Ana Ruiz', 'Devon Cole']);
        for (const named of WEB_STUDIO_WORLD.namedVisitors) {
            const visitor = TRAFFIC.Visitors.find((v) => v.ID === visitorID(named.Key));
            const timeline = parse(visitor.Configuration).Custom.IdentityTimeline;
            assert.deepEqual(timeline.map((t) => t.Confidence), named.Identity, `${named.Key} progression`);
            assert.equal(timeline[0].Confidence, 'Anonymous', `${named.Key} starts anonymous`);
            assert.equal(timeline.at(-1).Confidence, visitor.IdentityConfidence, `${named.Key} ends at the stored confidence`);
            assert.ok(timeline.every((t, i) => i === 0 || t.At > timeline[i - 1].At), `${named.Key} timeline ascends`);
        }
        const devon = parse(TRAFFIC.Visitors.find((v) => v.ID === visitorID('devon')).Configuration).Custom.IdentityTimeline;
        assert.deepEqual(devon.map((t) => t.Confidence), ['Anonymous', 'Self Asserted', 'Verified']);
        assert.ok(eventsOf(visitorID('marcus')).some((e) => e.PageURL.startsWith(`https://events.${WEB_STUDIO_SECONDARY_DEMO_DOMAIN}/`)), 'Marcus also browses the Harborline domain');
    });

    it('keeps jurisdiction-aware consent boundaries: only Granted visitors are tracked or assigned', () => {
        const codes = new Set(TRAFFIC.Visitors.map((v) => parse(v.Configuration)?.Custom?.Jurisdiction?.Code).filter(Boolean));
        for (const code of ['US', 'DE', 'EU', 'GB']) assert.ok(codes.has(code), `jurisdiction ${code} present`);
        const states = new Set(TRAFFIC.Visitors.map((v) => v.TrackingConsentState));
        assert.deepEqual([...states].sort(), ['Denied', 'Granted', 'Unknown']);
        const untracked = new Set(TRAFFIC.Visitors.filter((v) => v.TrackingConsentState !== 'Granted').map((v) => v.ID));
        assert.deepEqual(TRAFFIC.Events.filter((e) => !e.IsMachineEvent && untracked.has(e.VisitorID)).map((e) => e.ID), [], 'no human event for a non-consented visitor');
        assert.deepEqual(TRAFFIC.Assignments.filter((a) => untracked.has(a.VisitorID)).map((a) => a.ID), [], 'no assignment for a non-consented visitor');
        for (const persona of WEB_STUDIO_WORLD.consentPersonas) {
            const visitor = TRAFFIC.Visitors.find((v) => v.ID === visitorID(persona.Key));
            const config = parse(visitor.Configuration);
            assert.equal(visitor.TrackingConsentState, persona.State);
            assert.equal(config.Custom.Jurisdiction.Code, persona.JurisdictionCode);
            assert.equal(config.ConsentCategories.Analytics, persona.State === 'Granted');
            assert.equal(visitor.FirstTouchAttribution === null, persona.State !== 'Granted', `${persona.Key} attribution only when Granted`);
        }
        const optInGranted = TRAFFIC.Visitors.filter((v) => v.TrackingConsentState === 'Granted' && ['DE', 'EU', 'GB'].includes(parse(v.Configuration)?.Custom?.Jurisdiction?.Code));
        assert.ok(optInGranted.length > 0 && optInGranted.every((v) => parse(v.Configuration).Custom.Jurisdiction.ConsentCookie === 'all'), 'opt-in jurisdictions are Granted only with an explicit opt-in');
    });

    it('turns a /forget request into the exact tombstone CoreVisitorService leaves, and a replayed event for its key cannot revive it', async () => {
        const fixture = WebStudioGdprTombstoneFixture(NOW);
        const tombstone = TRAFFIC.Visitors.find((v) => v.ID === fixture.VisitorID);
        assert.equal(tombstone.IsErased, true);
        assert.equal(tombstone.TrackingConsentState, 'Denied');
        assert.equal(tombstone.IdentityConfidence, 'Anonymous');
        for (const field of ['EnrichmentProfile', 'FirstTouchAttribution', 'LastTouchAttribution', 'Configuration', 'PrincipalEntityID', 'PrincipalRecordID', 'ResolutionSource', 'ResolvedAt']) assert.equal(tombstone[field], null, `tombstone ${field}`);
        assert.equal(tombstone.VisitorKeyHash, fixture.VisitorKeyHash, 'the original synthetic key hash is preserved, never rotated');
        assert.match(fixture.ErasureBasis, /GDPR Art\. 17/, 'erasure metadata lives on the fixture object, not the row');
        assert.ok(!JSON.stringify(tombstone).includes('@'), 'no email survives');
        assert.equal(eventsOf(fixture.VisitorID).length, 0);
        assert.equal(TRAFFIC.Assignments.filter((a) => a.VisitorID === fixture.VisitorID).length, 0);
        assert.equal(TRAFFIC.Visitors.filter((v) => v.IsErased).length, 1, 'exactly one erased visitor');

        // Replay a buffered event for the ORIGINAL key through the real CoreVisitorService.
        const { Provider: provider, User: user } = CreatePagesWorldProvider({ UserInfo });
        provider.Insert('MJ: Visitors', { ...tombstone, MergedIntoVisitorID: null, JurisdictionID: null });
        const replay = await CoreVisitorService.Instance.GetOrCreateVisitor({ VisitorKeyHash: fixture.VisitorKeyHash, TrackingConsentState: 'Granted', JurisdictionCode: null, SeenAt: new Date(NOW) }, user, provider);
        assert.equal(replay.Created, false, 'no new visitor is created for the erased key');
        assert.equal(replay.IsErased, true, 'the replay resolves to the erased tombstone');
        assert.equal(provider.Rows('MJ: Visitors').length, 1, 'still exactly one visitor row');
        const stored = provider.Rows('MJ: Visitors')[0];
        assert.deepEqual([stored.IsErased, stored.TrackingConsentState, stored.Configuration, stored.FirstTouchAttribution], [true, 'Denied', null, null], 'the tombstone is not reactivated or re-attributed');
        // Counterfactual: a rotated hash would NOT have blocked the replay — a brand-new active visitor appears.
        const rotated = await CoreVisitorService.Instance.GetOrCreateVisitor({ VisitorKeyHash: 'b'.repeat(64), TrackingConsentState: 'Granted', SeenAt: new Date(NOW) }, user, provider);
        assert.deepEqual([rotated.Created, rotated.IsErased], [true, false], 'an unknown key creates an active visitor — which is why the key must not rotate');
    });

    it('flags BotEventClassifier-aligned machine traffic and excludes it from every split-test statistic', async () => {
        const machine = TRAFFIC.Events.filter((e) => e.IsMachineEvent);
        assert.equal(BotEventClassifier.Classify({ UserAgent: WEB_STUDIO_HUMAN_USER_AGENT }).Category, 'Human');
        for (const event of machine) {
            const props = parse(event.Properties);
            assert.ok(props.ClassifierCategory && props.ClassifierRule, `${event.ID} records its classifier verdict`);
            const verdict = BotEventClassifier.Classify({ UserAgent: props.UserAgent, PurposeHeader: props.PurposeHeader });
            assert.deepEqual([verdict.IsMachineEvent, verdict.Category, verdict.MatchedRule], [true, props.ClassifierCategory, props.ClassifierRule], `${props.UserAgent || 'no UA'}`);
        }
        assert.deepEqual([...new Set(machine.map((e) => parse(e.Properties).ClassifierCategory))].sort(), ['Crawler', 'HeadlessBrowser', 'HttpClient', 'LinkScanner', 'MissingUserAgent', 'Prefetch']);
        assert.ok(TRAFFIC.Events.filter((e) => !e.IsMachineEvent).every((e) => !parse(e.Properties)?.ClassifierCategory), 'human rows carry no machine verdict');
        const machineVisitors = new Set(machine.map((e) => e.VisitorID));
        assert.ok(TRAFFIC.Assignments.every((a) => !machineVisitors.has(a.VisitorID)), 'machine visitors are never assigned');
        const humanOnly = { ...TRAFFIC, Events: TRAFFIC.Events.filter((e) => !e.IsMachineEvent) };
        for (const t of ListWebStudioSplitTests()) assert.deepEqual(CountSplitTestOutcomes(TRAFFIC, t.Key, IDS), CountSplitTestOutcomes(humanOnly, t.Key, IDS), `${t.Key} stats ignore machine rows`);
        const botSubmits = machine.filter((e) => e.EventType === 'Form Submit' && e.SplitTestID === IDS.test);
        assert.ok(botSubmits.length >= 2, 'machine rows include conversions on real hero arms');
        const unflagged = { ...TRAFFIC, Events: TRAFFIC.Events.map((e) => ({ ...e, IsMachineEvent: false })) };
        assert.deepEqual(CountGoalOutcomes(unflagged, IDS), CountGoalOutcomes(TRAFFIC, IDS), 'unassigned machine visitors cannot convert even if a flag were lost');
    });

    for (const [testKey, armKey] of [['hero', 'B'], ['hero', 'A'], ['renewal', 'B'], ['webinar', 'A'], ['teamPasses', 'D'], ['teamPasses', 'F']]) {
        it(`a flagged in-window conversion for an exposed ${testKey}/${armKey} non-converter is excluded until its IsMachineEvent flag is lost (fixture + real SplitTestEngine)`, async () => {
            const probe = InjectMachineConversionProbe(WORLD_TRAFFIC, testKey, armKey);
            assert.ok(probe.Assignment.ExposureCount > 0, 'the probe targets an already exposed assignee');
            assert.ok(UUIDsEqual(probe.Event.SplitTestVariantID, WORLD_IDS.arms[testKey][armKey]), 'on the target arm');
            const window = splitTest(testKey).Test.AttributionWindowHours * HOUR_MS;
            assert.ok(probe.Event.OccurredAt - probe.Assignment.FirstExposedAt > 0 && probe.Event.OccurredAt - probe.Assignment.FirstExposedAt < window, 'inside the attribution window');
            const arm = (counts) => counts[probe.GoalName].find((a) => a.Key === armKey);
            const engineArm = async (traffic) => (await ComputeWebStudioEngineGoalMetrics(traffic, testKey)).Metrics[probe.GoalName].find((a) => a.VariantKey === armKey);
            const baseline = arm(CountSplitTestOutcomes(WORLD_TRAFFIC, testKey));
            assert.deepEqual(arm(CountSplitTestOutcomes(probe.Traffic, testKey)), baseline, 'flagged: every count unchanged');
            assert.equal(arm(CountSplitTestOutcomes(UnflagProbe(probe), testKey)).Conversions, baseline.Conversions + 1, 'unflagged: exactly +1 conversion');
            assert.equal((await engineArm(probe.Traffic)).ConversionsCount, baseline.Conversions, 'the real engine excludes the flagged conversion');
            assert.equal((await engineArm(UnflagProbe(probe))).ConversionsCount, baseline.Conversions + 1, 'and counts it once unflagged');
        });
    }
});

/**
 * A DB double that records every statement and answers the seed's lookups like an empty, migrated
 * database. `answers` may override a query: `[{ Match: (sql) => boolean, Rows: [...] }]`.
 */
function recordingDb(answers = []) {
    const calls = [];
    return {
        calls,
        schema: '__mj',
        table: (t) => `[__mj].[${t}]`,
        quote: (c) => `[${c.replace(/]/g, ']]')}]`,
        exec: async (sql, params) => {
            calls.push({ sql, params: JSON.parse(JSON.stringify(params ?? null)) });
            const answer = answers.find((a) => a.Match(sql));
            if (answer) return answer.Rows;
            if (sql.includes('FROM [__mj].[Entity]')) return [{ ID: DeterministicUUID(`entity:${params.name}`) }];
            if (sql.includes('FROM [__mj].[Application]')) return [{ Count: 1 }];
            if (sql.includes('COUNT(*)')) return [{ Count: 0 }];
            return [];
        },
    };
}

/** The rows a recorded MERGE wrote into `table`, reassembled from its parameters. */
function mergedRows(db, table) {
    return db.calls.filter((c) => c.sql.startsWith(`MERGE [__mj].[${table}]`)).flatMap((c) => {
        const cols = /AS s \(([^)]*)\)/.exec(c.sql)[1].split(', ').map((q) => q.slice(1, -1));
        const rowCount = Object.keys(c.params).filter((k) => k.endsWith('c0')).length;
        return Array.from({ length: rowCount }, (_, r) => Object.fromEntries(cols.map((col, k) => [col, c.params[`r${r}c${k}`]])));
    });
}

const isAssignmentLookup = (sql) => sql.startsWith('SELECT ID, SplitTestID, SubjectKind, SubjectKey');
const isStaleEventLookup = (sql) => sql.startsWith('SELECT e.ID, e.VisitorID, e.PageURL, e.Properties');

describe('Web Studio world: idempotent seed against a recording database', () => {

    it('writes the whole two-brand world, prunes only seed-owned events on both domains, and converges on a re-run', async () => {
        const first = recordingDb();
        const summary = await SeedWebStudioWorld(first, NOW);
        const second = recordingDb();
        await SeedWebStudioWorld(second, NOW + 30_000); // same minute → same anchored timeline
        assert.deepEqual(second.calls, first.calls, 'a re-run issues byte-identical statements and parameters');
        assert.equal(summary.Visitors, CountWebStudioWorldPlan().Visitors);
        assert.deepEqual(Object.keys(summary.SplitTests), ['hero', 'renewal', 'webinar', 'teamPasses']);
        assert.deepEqual(Object.keys(summary.PageIDs).length, 10);
        assert.equal(summary.BrandKitID, WEB_STUDIO_WORLD.brandKit.ID);
        assert.equal(summary.Outcomes, summary.SplitTests.hero.Outcomes, 'legacy Outcomes is the hero test');
        for (const call of first.calls) assert.ok(Object.keys(call.params ?? {}).length <= 2100, 'every statement stays under the SQL Server parameter limit');
        const merged = (table) => first.calls.filter((c) => c.sql.startsWith(`MERGE [__mj].[${table}]`));
        for (const table of ['Brand', 'BrandKit', 'BrandKitVersion', 'BrandKitAsset', 'PageDomain', 'SplitTest', 'SplitTestVariant', 'SplitTestGoal', 'Page', 'PageVersion', 'Visitor', 'SplitTestAssignment', 'EngagementEvent', 'SplitTestSnapshot']) {
            assert.ok(merged(table).length > 0, `${table} is upserted`);
        }
        const rows = (table) => merged(table).reduce((n, c) => n + Object.keys(c.params).filter((k) => k.endsWith('c0')).length, 0);
        const plan = CountWebStudioWorldPlan();
        assert.equal(rows('Brand'), plan.Brands);
        assert.equal(rows('BrandKitVersion'), plan.BrandKitVersions);
        assert.equal(rows('PageVersion'), plan.PageVersions);
        assert.equal(rows('SplitTestVariant'), plan.SplitTestVariants);
        assert.equal(rows('SplitTestSnapshot'), ListWebStudioSplitTests().reduce((n, t) => n + t.Goals.length * t.Variants.length, 0));
        const teamSnapshots = mergedRows(first, 'SplitTestSnapshot').filter((r) => r.SplitTestID === WEB_STUDIO_WORLD.teamPassesSplitTest.ID);
        assert.equal(teamSnapshots.length, 18, '6 arms × 3 goals of the team-pass test');
        const prune = first.calls.filter((c) => c.sql.startsWith('SELECT e.ID, e.VisitorID, e.PageURL, e.Properties FROM [__mj].[EngagementEvent]'));
        assert.equal(prune.length, 1, 'one candidate query for stale events');
        assert.equal(prune[0].params.marker, `%"WebStudioSeed":"${WEB_STUDIO_SEED_EVENT_MARKER}"%`, 'candidates must carry the seed ownership marker');
        assert.equal(JSON.parse(prune[0].params.visitors).length, plan.Visitors, 'candidates are scoped to the seed\'s own visitors');
        assert.equal(first.calls.filter((c) => c.sql.startsWith('DELETE')).length, 0, 'nothing is deleted when no stale seed-owned event exists');
        assert.ok(first.calls.some((c) => c.sql.includes('SET WinnerVariantID = @v') && c.params.v === splitTest('renewal').Variants.find((v) => v.VariantKey === 'B').ID), 'the renewal winner is promoted');
        assert.ok(first.calls.some((c) => c.sql.includes('[PageDomain] SET DefaultPageID') && c.params.p === DeterministicUUID('page:workshops')), 'Harborline root serves the workshops page');
    });
});

// ---------------------------------------------------------------------------------------------
// Split-test counting vs. the production SplitTestEngine / StatisticsEngine
// ---------------------------------------------------------------------------------------------

/** The first `testKey`/`armKey` assignee matching `pick` that never converted on the primary goal. */
function nonConverter(testKey, armKey, pick = () => true) {
    const goal = splitTest(testKey).Goals.find((g) => g.GoalRole === 'Primary');
    const converters = new Set(WORLD_TRAFFIC.Events.filter((e) => !e.IsMachineEvent && e.EventType === goal.Configuration.EventType && UUIDsEqual(e.SplitTestID, WORLD_IDS.tests[testKey])).map((e) => e.VisitorID));
    return WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms[testKey][armKey]) && !converters.has(a.VisitorID) && pick(a));
}

/** `traffic` plus one HUMAN primary-goal conversion for `assignment` at `at`. */
function withConversion(testKey, assignment, at, overrides = {}) {
    const goal = splitTest(testKey).Goals.find((g) => g.GoalRole === 'Primary');
    const event = {
        ...WORLD_TRAFFIC.Events[0], ID: DeterministicUUID(`probe:${assignment.ID}:${at.getTime()}`), VisitorID: assignment.VisitorID, PrincipalEntityID: null, PrincipalRecordID: null,
        EventType: goal.Configuration.EventType, Channel: goal.Configuration.Channel, SplitTestID: assignment.SplitTestID, SplitTestVariantID: assignment.SplitTestVariantID, IsMachineEvent: false, Properties: null, OccurredAt: at, ...overrides,
    };
    return { ...WORLD_TRAFFIC, Events: [...WORLD_TRAFFIC.Events, event] };
}

/** Primary-goal conversions of one arm, from the fixture and from the real engine. */
async function primaryConversions(traffic, testKey, armKey) {
    const goal = splitTest(testKey).Goals.find((g) => g.GoalRole === 'Primary').Name;
    const fixture = CountSplitTestOutcomes(traffic, testKey)[goal].find((a) => a.Key === armKey).Conversions;
    const engine = (await ComputeWebStudioEngineGoalMetrics(traffic, testKey)).Metrics[goal].find((a) => a.VariantKey === armKey).ConversionsCount;
    return { Fixture: fixture, Engine: engine };
}

const shiftMs = (date, ms) => new Date(new Date(date).getTime() + ms);

describe('Web Studio world: split-test counting matches the production SplitTestEngine', () => {
    it('counts every goal × arm of all four tests exactly as the real SplitTestEngine does, and agrees on the winners with the real StatisticsEngine', async () => {
        for (const t of ListWebStudioSplitTests()) {
            const fixture = CountSplitTestOutcomes(WORLD_TRAFFIC, t.Key);
            const engine = await ComputeWebStudioEngineGoalMetrics(WORLD_TRAFFIC, t.Key);
            for (const goal of t.Goals) assert.deepEqual(OutcomeTuples(engine.Metrics[goal.Name]), OutcomeTuples(fixture[goal.Name]), `${t.Key} ${goal.Name}`);
            const primary = t.Goals.find((g) => g.GoalRole === 'Primary');
            const real = ComputeGoalStatistics(engine.Metrics[primary.Name], { Direction: primary.Direction, Seed: 1 });
            const ours = ComputeArmStatistics(fixture[primary.Name], primary.Direction, 1);
            const leader = (rows) => rows.filter((r) => r.PBest != null).sort((a, b) => b.PBest - a.PBest)[0].Key;
            assert.equal(leader(real.map((r) => ({ Key: r.VariantKey, PBest: r.BayesianProbBeatBest }))), leader(Object.entries(ours).map(([Key, r]) => ({ Key, PBest: r.PBest }))), `${t.Key}: same leader`);
            for (const r of real) assert.equal(r.ConversionRate, ours[r.VariantKey].Rate, `${t.Key} ${r.VariantKey} rate`);
        }
    });

    it('compares UUIDs case-insensitively (mixed-case assignment, event and arm IDs count identically)', async () => {
        const flip = (v) => (typeof v === 'string' ? (v === v.toUpperCase() ? v.toLowerCase() : v.toUpperCase()) : v);
        const mixed = {
            ...WORLD_TRAFFIC,
            Assignments: WORLD_TRAFFIC.Assignments.map((a, i) => (i % 2 ? { ...a, SplitTestID: flip(a.SplitTestID), SplitTestVariantID: flip(a.SplitTestVariantID), VisitorID: flip(a.VisitorID) } : a)),
            Events: WORLD_TRAFFIC.Events.map((e, i) => (i % 3 ? { ...e, SplitTestID: flip(e.SplitTestID), SplitTestVariantID: flip(e.SplitTestVariantID), VisitorID: flip(e.VisitorID) } : e)),
        };
        for (const t of ListWebStudioSplitTests()) {
            assert.deepEqual(CountSplitTestOutcomes(mixed, t.Key), CountSplitTestOutcomes(WORLD_TRAFFIC, t.Key), `${t.Key} fixture counts ignore UUID case`);
            const engine = await ComputeWebStudioEngineGoalMetrics(mixed, t.Key);
            const fixture = CountSplitTestOutcomes(WORLD_TRAFFIC, t.Key);
            for (const goal of t.Goals) assert.deepEqual(OutcomeTuples(engine.Metrics[goal.Name]), OutcomeTuples(fixture[goal.Name]), `${t.Key} ${goal.Name} engine counts ignore UUID case`);
        }
        const lowerIDs = { test: WORLD_IDS.tests.hero.toLowerCase(), variantA: WORLD_IDS.arms.hero.A.toLowerCase(), variantB: WORLD_IDS.arms.hero.B.toLowerCase(), variantH: WORLD_IDS.arms.hero.H.toLowerCase() };
        assert.deepEqual(OutcomeTuples(CountGoalOutcomes(WORLD_TRAFFIC, lowerIDs)['Form Submit']), OutcomeTuples(CountGoalOutcomes(WORLD_TRAFFIC, {})['Form Submit']), 'lower-cased resolved IDs match upper-case rows');
    });

    it('excludes a conversion before FirstExposedAt and counts it just after (competing arm anchor)', async () => {
        const a = nonConverter('hero', 'B', (x) => x.ExposureCount > 0);
        const base = await primaryConversions(WORLD_TRAFFIC, 'hero', 'B');
        assert.deepEqual(await primaryConversions(withConversion('hero', a, shiftMs(a.FirstExposedAt, -1000)), 'hero', 'B'), base, 'a pre-exposure conversion never counts');
        assert.deepEqual(await primaryConversions(withConversion('hero', a, shiftMs(a.FirstExposedAt, 1000)), 'hero', 'B'), { Fixture: base.Fixture + 1, Engine: base.Engine + 1 }, 'one second after exposure it counts');
        const unexposed = nonConverter('hero', 'B', (x) => x.ExposureCount === 0);
        assert.deepEqual(await primaryConversions(withConversion('hero', unexposed, shiftMs(unexposed.AssignedAt, 60_000)), 'hero', 'B'), base, 'an assigned-but-never-exposed visitor never counts on a competing arm');
    });

    it('excludes a conversion after AttributionWindowHours and counts one just inside it', async () => {
        for (const testKey of ['hero', 'renewal', 'webinar', 'teamPasses']) {
            const windowMs = splitTest(testKey).Test.AttributionWindowHours * HOUR_MS;
            const a = nonConverter(testKey, 'A', (x) => x.ExposureCount > 0);
            const base = await primaryConversions(WORLD_TRAFFIC, testKey, 'A');
            assert.deepEqual(await primaryConversions(withConversion(testKey, a, shiftMs(a.FirstExposedAt, windowMs + 60_000)), testKey, 'A'), base, `${testKey}: an expired-window conversion never counts`);
            assert.deepEqual(await primaryConversions(withConversion(testKey, a, shiftMs(a.FirstExposedAt, windowMs - 60_000)), testKey, 'A'), { Fixture: base.Fixture + 1, Engine: base.Engine + 1 }, `${testKey}: inside the window it counts`);
        }
    });

    it('anchors the holdout arm at AssignedAt (it is never exposed)', async () => {
        const a = nonConverter('hero', 'H');
        assert.equal(a.FirstExposedAt, null);
        const base = await primaryConversions(WORLD_TRAFFIC, 'hero', 'H');
        assert.deepEqual(await primaryConversions(withConversion('hero', a, shiftMs(a.AssignedAt, -60_000)), 'hero', 'H'), base, 'before assignment: excluded');
        assert.deepEqual(await primaryConversions(withConversion('hero', a, shiftMs(a.AssignedAt, HOUR_MS)), 'hero', 'H'), { Fixture: base.Fixture + 1, Engine: base.Engine + 1 }, 'after assignment: counted');
        const windowMs = splitTest('hero').Test.AttributionWindowHours * HOUR_MS;
        assert.deepEqual(await primaryConversions(withConversion('hero', a, shiftMs(a.AssignedAt, windowMs + 60_000)), 'hero', 'H'), base, 'after the window: excluded');
    });

    it('takes the hero test out of burn-in on both competing arms, consistent with the bandit shift toward B', async () => {
        const hero = splitTest('hero');
        const outcomes = CountSplitTestOutcomes(WORLD_TRAFFIC, 'hero')['Form Submit'];
        const [a, b] = outcomes;
        assert.ok(a.Exposed >= hero.Test.MinSampleSizePerVariant && b.Exposed >= hero.Test.MinSampleSizePerVariant, `A ${a.Exposed} and B ${b.Exposed} exposed ≥ MinSampleSizePerVariant ${hero.Test.MinSampleSizePerVariant}`);
        assert.equal(IsInBurnIn(outcomes, hero.Test.MinSampleSizePerVariant), false);
        assert.equal((await ComputeWebStudioEngineGoalMetrics(WORLD_TRAFFIC, 'hero')).InBurnIn, false, 'the real engine agrees: InBurnIn === false, so bandit weights may move');
        const weight = (k) => hero.Variants.find((v) => v.VariantKey === k).TrafficWeight;
        assert.ok(weight('B') > weight('A') && b.Assigned > a.Assigned, 'post-burn-in weights and assignments both favour B');
    });

    it('keeps ExposureCount, FirstExposedAt and LastExposedAt identical to the Split Test Expose events and ends bounced hero journeys at +9s', () => {
        const exposes = WORLD_TRAFFIC.Events.filter((e) => !e.IsMachineEvent && e.EventType === 'Split Test Expose');
        for (const a of WORLD_TRAFFIC.Assignments) {
            const mine = exposes.filter((e) => UUIDsEqual(e.VisitorID, a.VisitorID) && UUIDsEqual(e.SplitTestID, a.SplitTestID)).map((e) => e.OccurredAt.getTime()).sort((x, y) => x - y);
            assert.equal(a.ExposureCount, mine.length, `${a.ID} ExposureCount = expose events`);
            assert.equal(a.FirstExposedAt?.getTime() ?? null, mine[0] ?? null, `${a.ID} FirstExposedAt = first expose`);
            assert.equal(a.LastExposedAt?.getTime() ?? null, mine.at(-1) ?? null, `${a.ID} LastExposedAt = last expose`);
        }
        assert.ok(WORLD_TRAFFIC.Assignments.some((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.hero) && a.ExposureCount > 1), 'hero visitors return to the hero block (repeat exposures)');
        const heroBounces = new Map(
            WORLD_TRAFFIC.Events
                .filter((e) => !e.IsMachineEvent && UUIDsEqual(e.SplitTestID, WORLD_IDS.tests.hero) && e.EventType === 'Custom' && parse(e.Properties)?.EventName === 'bounce')
                .map((e) => [e.VisitorID, e.OccurredAt.getTime()]),
        );
        assert.ok(heroBounces.size > 0);
        const afterBounce = WORLD_TRAFFIC.Events.filter((e) => !e.IsMachineEvent && heroBounces.has(e.VisitorID) && e.OccurredAt.getTime() > heroBounces.get(e.VisitorID));
        assert.equal(afterBounce.length, 0, 'bounced hero visitors never emit repeat exposures or downstream page views after bouncing');
    });

    it('arms the paused webinar guardrail (enough exposed visitors), sits in the warning band, and stays within the real engine kill threshold', async () => {
        const webinar = splitTest('webinar');
        assert.equal(webinar.Test.Status, 'Paused');
        const outcomes = CountSplitTestOutcomes(WORLD_TRAFFIC, 'webinar');
        assert.ok(webinar.Test.MinSampleSizePerVariant >= 100, 'at least the engine default guardrail floor (100)');
        for (const arm of outcomes['Form Abandonment']) assert.ok(arm.Exposed >= webinar.Test.MinSampleSizePerVariant, `${arm.Key}: ${arm.Exposed} exposed ≥ ${webinar.Test.MinSampleSizePerVariant}`);
        const guardrails = EvaluateGuardrails(outcomes, webinar.Goals, webinar.Test.MinSampleSizePerVariant);
        const control = guardrails.find((g) => g.Key === 'A');
        assert.ok(control.Armed, 'the kill switch is armed for control A');
        assert.ok(control.Rate > control.WarningThreshold && control.Rate < control.KillThreshold, `A ${control.Rate}: above the 25% display warning, below the 35% kill`);
        assert.ok(control.Warning && !control.Breach);
        const engine = await ComputeWebStudioEngineGoalMetrics(WORLD_TRAFFIC, 'webinar');
        assert.deepEqual(EvaluateEngineGuardrails(engine), [], 'real EvaluateGuardrailBreaches: no breach at the 35% kill threshold');
        assert.deepEqual(EvaluateEngineGuardrails(engine, control.WarningThreshold).map((b) => b.VariantKey), ['A'], 'the warning threshold is NOT the kill threshold: the engine would kill A only if it were');
        const underSampled = { ...engine, Projections: { ...engine.Projections, SplitTest: { ...engine.Projections.SplitTest, MinSampleSizePerVariant: 10_000 } } };
        assert.deepEqual(EvaluateEngineGuardrails(underSampled, control.WarningThreshold), [], 'without enough exposed visitors the engine could not act at all — the sample size matters');
    });
});

// ---------------------------------------------------------------------------------------------
// 6-arm adaptive Thompson Sampling test (Enterprise Team Passes, arms A–F)
// ---------------------------------------------------------------------------------------------

const TEAM_ARMS = ['A', 'B', 'C', 'D', 'E', 'F'];
const teamPasses = () => splitTest('teamPasses');
const teamPrimary = () => CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses')['Team Pass Checkout'];
/** Pooled share of NEW assignments per arm across a slice of trajectory days. */
const pooledTeamShares = (days) => {
    const totals = Object.fromEntries(TEAM_ARMS.map((k) => [k, days.reduce((n, d) => n + d.Arms[k].AssignedToday, 0)]));
    const all = Object.values(totals).reduce((n, v) => n + v, 0);
    return Object.fromEntries(TEAM_ARMS.map((k) => [k, totals[k] / all]));
};

describe('Web Studio world: 6-arm adaptive Thompson Sampling team-pass test', () => {
    it('declares six arms A–F (A the control), a checkout primary goal and two guardrails on the Enterprise Team Passes page', () => {
        const t = teamPasses();
        assert.deepEqual([t.Test.Name, t.Test.Slug, t.Test.TargetKind, t.Test.PartitionStrategy, t.Test.Status], ['Enterprise Team Passes Offer & Layout', 'enterprise-team-passes-6way', 'Page', 'Thompson Sampling', 'Running']);
        assert.deepEqual([t.Test.StartedDaysAgo, t.Test.AttributionWindowHours, t.Test.ConfidenceThreshold, t.Test.MinSampleSizePerVariant], [28, 168, 0.95, 120]);
        assert.equal(t.PageKey, 'teams');
        assert.equal(WEB_STUDIO_WORLD.pages.find((p) => p.Key === 'teams').SplitTestKey, 'teamPasses');
        assert.deepEqual(t.Variants.map((v) => [v.VariantKey, v.Name, v.IsControl]), [
            ['A', 'Standard Team Seat Grid', true], ['B', 'Volume Tier Calculator', false], ['C', 'Executive ROI Brief + 5-Pack', false],
            ['D', 'Interactive Seat Bundler + Priority Workshop', false], ['E', 'All-Inclusive VIP Team Pass', false], ['F', 'Early-Bird Invoice Request Path', false],
        ]);
        assert.equal(t.Variants.reduce((n, v) => n + v.TrafficWeight, 0), 100, 'current bandit weights sum to 100');
        assert.deepEqual(t.Goals.map((g) => [g.Name, g.GoalRole, g.Direction, g.GuardrailKillThreshold, g.Configuration.EventType, g.Configuration.Channel, g.Configuration.Custom?.EventName ?? null]), [
            ['Team Pass Checkout', 'Primary', 'Maximize', null, 'Checkout Complete', 'Product', null],
            ['Team Pass Bounce Rate', 'Guardrail', 'Minimize', 0.65, 'Custom', 'Web', 'bounce'],
            ['Team Pass Checkout Errors', 'Guardrail', 'Minimize', 0.03, 'Custom', 'Product', 'checkout-error'],
        ]);
    });

    it('ships the 6-path team-pass page spec (B–F overrides on control A) that validates and renders each arm without a control flash', () => {
        const spec = BuildPageSpec('teams');
        assert.deepEqual(Object.keys(spec.VariantOverrides), ['B', 'C', 'D', 'E', 'F']);
        const result = ValidatePageSpec(spec);
        assert.equal(result.Valid, true, JSON.stringify(result.Errors));
        assert.deepEqual(result.Warnings, []);
        const cta = (key) => (key === 'A' ? spec.Blocks.find((b) => b.ID === 'hero').Props.CtaLabel : spec.VariantOverrides[key].BlockPropOverrides.hero.CtaLabel);
        for (const key of TEAM_ARMS) {
            const html = RenderPageDocument({ Spec: spec, Title: 'Enterprise Team Passes', VariantKey: key }).Html;
            for (const other of TEAM_ARMS) assert.equal(html.includes(cta(other)), other === key, `${key} renders ${other === key ? 'its own' : `no ${other}`} CTA '${cta(other)}'`);
        }
        assert.notEqual(BuildPageSpec('teams').VariantOverrides, spec.VariantOverrides, 'every build returns a fresh overrides object');
    });

    it('assigns ~2,000 consented visitors with canonical SubjectKeys and seed-marked events, exposing each arm past MinSampleSizePerVariant', () => {
        const t = teamPasses();
        const assignments = TRAFFIC.Assignments.filter((a) => a.SplitTestID === RESOLVED.tests.teamPasses);
        assert.equal(assignments.length, WEB_STUDIO_WORLD.teamPassesVisitorCount);
        assert.ok(assignments.every((a) => a.SubjectKey === FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: a.VisitorID })), 'canonical SplitTestEngine SubjectKeys');
        const events = TRAFFIC.Events.filter((e) => e.SplitTestID === RESOLVED.tests.teamPasses);
        assert.ok(events.length > assignments.length && events.every((e) => IsWebStudioSeedOwnedEvent(e)), 'every team-pass event carries the seed ownership marker');
        assert.ok(events.every((e) => e.PageURL === `https://summit.${WEB_STUDIO_WORLD.demoDomain}/team-passes`), 'all on the team-pass page');
        const outcomes = teamPrimary();
        assert.deepEqual(outcomes.map((a) => a.Key), TEAM_ARMS);
        for (const arm of outcomes) assert.ok(arm.Exposed >= t.Test.MinSampleSizePerVariant + 10, `${arm.Key}: ${arm.Exposed} exposed comfortably ≥ ${t.Test.MinSampleSizePerVariant}`);
        assert.ok(outcomes.find((a) => a.Key === 'D').Exposed >= 450, 'the leading arm D has the most exposed visitors (≥ 450)');
        assert.equal(IsInBurnIn(outcomes, t.Test.MinSampleSizePerVariant), false);
    });

    it('lets D lead decisively with clearly separated conversion rates, Σ P(best) = 1 and valid 95% credible intervals on all six arms', () => {
        const outcomes = teamPrimary();
        const stats = ComputeArmStatistics(outcomes, 'Maximize', WEB_STUDIO_WORLD.rngSeed);
        assert.ok(stats.D.PBest > 0.9, `P(D best) = ${stats.D.PBest}`);
        assert.ok(Math.abs(TEAM_ARMS.reduce((n, k) => n + stats[k].PBest, 0) - 1) < 1e-4, 'P(best) sums to 1 across the six arms');
        for (const k of TEAM_ARMS) {
            assert.ok(stats[k].Low < stats[k].Rate && stats[k].Rate < stats[k].High, `${k}: ${stats[k].Low} < ${stats[k].Rate} < ${stats[k].High}`);
            const designed = teamPasses().Variants.find((v) => v.VariantKey === k).ConversionRate;
            assert.ok(Math.abs(stats[k].Rate - designed) < 0.01, `${k}: observed ${stats[k].Rate} ≈ designed ${designed}`);
        }
        assert.deepEqual([...TEAM_ARMS].sort((a, b) => stats[b].Rate - stats[a].Rate), ['D', 'C', 'B', 'E', 'A', 'F'], 'D > C > B > E > A > F');
        assert.ok(stats.D.Low > stats.A.High, 'D\'s interval sits entirely above control A\'s');
        assert.equal(stats.A.PValue, null, 'the control has no p-value against itself');
        assert.ok(stats.D.PValue < 0.001, `D vs control A p = ${stats.D.PValue}`);
    });

    it('keeps both guardrails armed and healthy on all six arms (fixture and real engine)', async () => {
        const t = teamPasses();
        const guardrails = EvaluateGuardrails(CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses'), t.Goals, t.Test.MinSampleSizePerVariant);
        assert.equal(guardrails.length, 12);
        for (const g of guardrails) assert.ok(g.Armed && !g.Breach && !g.Warning && g.Rate > 0 && g.Rate < g.KillThreshold, `${g.Goal} ${g.Key}: 0 < ${g.Rate} < ${g.KillThreshold}`);
        const engine = await ComputeWebStudioEngineGoalMetrics(WORLD_TRAFFIC, 'teamPasses');
        assert.deepEqual(EvaluateEngineGuardrails(engine), [], 'real EvaluateGuardrailBreaches: no breach on any arm');
    });

    it('matches the real SplitTestEngine on all goals/channels (no Custom.EventName divergence), ComputeBanditWeights (WeightsShifted=false), and StatisticsEngine', async () => {
        const engine = await ComputeWebStudioEngineGoalMetrics(WORLD_TRAFFIC, 'teamPasses');
        const fixture = CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses');
        for (const goal of teamPasses().Goals) assert.deepEqual(OutcomeTuples(engine.Metrics[goal.Name]), OutcomeTuples(fixture[goal.Name]), goal.Name);
        assert.equal(engine.InBurnIn, false, 'the real engine: every arm has exited burn-in');
        const real = ComputeGoalStatistics(engine.Metrics['Team Pass Checkout'], { Direction: 'Maximize', Seed: WEB_STUDIO_WORLD.rngSeed });
        const ours = ComputeArmStatistics(fixture['Team Pass Checkout'], 'Maximize', WEB_STUDIO_WORLD.rngSeed);
        assert.equal([...real].sort((a, b) => b.BayesianProbBeatBest - a.BayesianProbBeatBest)[0].VariantKey, 'D');
        assert.ok(real.find((r) => r.VariantKey === 'D').BayesianProbBeatBest > 0.9);
        assert.ok(Math.abs(real.reduce((n, r) => n + r.BayesianProbBeatBest, 0) - 1) < 1e-4);
        for (const r of real) {
            assert.equal(r.ConversionRate, ours[r.VariantKey].Rate, `${r.VariantKey} rate`);
            assert.ok(r.CredibleIntervalLow < r.ConversionRate && r.ConversionRate < r.CredibleIntervalHigh, `${r.VariantKey} engine interval brackets the rate`);
        }

        // M-3: seeded TrafficWeight values equal real ComputeBanditWeights output under production default seeds (WeightsShifted === false).
        const t = teamPasses();
        const primaryGoal = t.Goals[0];
        const prodStats = ComputeGoalStatistics(engine.Metrics[primaryGoal.Name], { Direction: 'Maximize', Seed: HashStringToSeed(`${t.Test.ID}:${primaryGoal.ID}`) });
        const banditArms = t.Variants.map((v, i) => ({
            VariantID: v.ID, VariantKey: v.VariantKey, IsHoldout: v.IsHoldout === true, TrafficWeight: v.TrafficWeight,
            ExposedCount: engine.Metrics['Team Pass Checkout'][i].ExposedCount, ConversionsCount: engine.Metrics['Team Pass Checkout'][i].ConversionsCount,
            BayesianProbBeatBest: prodStats[i].BayesianProbBeatBest,
        }));
        const bandit = ComputeBanditWeights(banditArms, {
            Strategy: t.Test.PartitionStrategy, Direction: 'Maximize', MinSampleSizePerVariant: t.Test.MinSampleSizePerVariant,
            MinWeightFloor: t.Test.Configuration.BanditMinWeightFloor, Seed: HashStringToSeed(`${t.Test.ID}:bandit`),
        });
        assert.equal(bandit.InBurnIn, false);
        assert.equal(bandit.WeightsShifted, false, 'persisted TrafficWeight already matches ComputeBanditWeights with production seeds');
        assert.deepEqual(bandit.Weights.map((w) => w.NewWeight), t.Variants.map((v) => v.TrafficWeight));

        // H-2: fixture CountSplitTestOutcomes uses the exact same matching semantics as SplitTestEngine (even for other Custom.EventName payloads),
        // and the world carries zero unrelated Custom events on any test's (EventType, Channel).
        const customCollisions = ListWebStudioSplitTests().flatMap((st) => st.Goals.filter((g) => g.Configuration.Custom?.EventName).flatMap((g) => WORLD_TRAFFIC.Events.filter((e) => !e.IsMachineEvent && UUIDsEqual(e.SplitTestID, st.Test.ID) && e.EventType === g.Configuration.EventType && e.Channel === g.Configuration.Channel && parse(e.Properties)?.EventName !== g.Configuration.Custom.EventName)));
        assert.equal(customCollisions.length, 0, 'no unrelated human Custom event collides with any guardrail channel');
        const fNonErr = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms.teamPasses.F) && a.ExposureCount > 0 && !WORLD_TRAFFIC.Events.some((e) => UUIDsEqual(e.VisitorID, a.VisitorID) && e.EventType === 'Custom' && e.Channel === 'Product'));
        const extraCustom = { ...WORLD_TRAFFIC, Events: [...WORLD_TRAFFIC.Events, { ...WORLD_TRAFFIC.Events[0], ID: DeterministicUUID('probe:custom-other-name'), VisitorID: fNonErr.VisitorID, PrincipalEntityID: null, PrincipalRecordID: null, EventType: 'Custom', Channel: 'Product', SplitTestID: WORLD_IDS.tests.teamPasses, SplitTestVariantID: WORLD_IDS.arms.teamPasses.F, IsMachineEvent: false, Properties: JSON.stringify({ EventName: 'promo-tooltip' }), OccurredAt: shiftMs(fNonErr.FirstExposedAt, 30_000) }] };
        assert.deepEqual(OutcomeTuples((await ComputeWebStudioEngineGoalMetrics(extraCustom, 'teamPasses')).Metrics['Team Pass Checkout Errors']), OutcomeTuples(CountSplitTestOutcomes(extraCustom, 'teamPasses')['Team Pass Checkout Errors']), 'fixture and SplitTestEngine agree identically on Custom events');
    });

    it('a flagged machine conversion on teamPasses/D is excluded until its flag is lost (InjectMachineConversionProbe)', async () => {
        const probe = InjectMachineConversionProbe(WORLD_TRAFFIC, 'teamPasses', 'D');
        const conversions = (counts) => counts['Team Pass Checkout'].find((a) => a.Key === 'D').Conversions;
        const baseline = conversions(CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses'));
        assert.equal(conversions(CountSplitTestOutcomes(probe.Traffic, 'teamPasses')), baseline);
        assert.equal(conversions(CountSplitTestOutcomes(UnflagProbe(probe), 'teamPasses')), baseline + 1);
        const engine = async (traffic) => (await ComputeWebStudioEngineGoalMetrics(traffic, 'teamPasses')).Metrics['Team Pass Checkout'].find((a) => a.VariantKey === 'D').ConversionsCount;
        assert.deepEqual([await engine(probe.Traffic), await engine(UnflagProbe(probe))], [baseline, baseline + 1]);
    });

    it('ramps the bandit from uniform 1/6 exploration toward D (leader) and C (runner-up) over the 28 days', () => {
        const t = teamPasses();
        const explore = t.Test.Configuration.Custom.UniformExplorationDays;
        for (const day of [0, explore / 2, explore]) assert.ok(Object.values(TeamPassesBanditShares(day)).every((s) => Math.abs(s - 1 / 6) < 1e-12), `day ${day}: exactly uniform`);
        for (const day of [0, 10, 15, 20, 28]) assert.ok(Math.abs(Object.values(TeamPassesBanditShares(day)).reduce((n, s) => n + s, 0) - 1) < 1e-12, `day ${day}: shares sum to 1`);
        const end = TeamPassesBanditShares(t.Test.StartedDaysAgo);
        for (const v of t.Variants) assert.ok(Math.abs(end[v.VariantKey] - v.TrafficWeight / 100) < 1e-12, `${v.VariantKey} ends at its TrafficWeight`);
        const trajectory = BuildDailyCumulativeTrajectories(TRAFFIC, 'teamPasses', { Now: NOW, IDs: IDS });
        const early = pooledTeamShares(trajectory.Days.slice(0, 7));
        const late = pooledTeamShares(trajectory.Days.slice(-7));
        for (const k of TEAM_ARMS) assert.ok(Math.abs(early[k] - 1 / 6) < 0.06, `first week ${k} ${early[k].toFixed(3)} ≈ 1/6`);
        assert.deepEqual(Object.entries(late).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k), ['D', 'C'], 'final week: D then C get the most traffic');
        assert.ok(late.D > 0.35 && late.F < 0.1, `final week D ${late.D.toFixed(3)}, F ${late.F.toFixed(3)}`);
        const rampStart = trajectory.Days[explore - 1];
        for (const k of TEAM_ARMS) assert.ok(rampStart.Arms[k].Exposed >= t.Test.MinSampleSizePerVariant, `${k} exited burn-in (${rampStart.Arms[k].Exposed}) before traffic moved`);
    });

    it('builds daily cumulative conversion trajectories for all six arms: monotone, D ahead after exploration, ending at the live counts', () => {
        assert.throws(() => BuildDailyCumulativeTrajectories(TRAFFIC, 'teamPasses'), /requires options\.Now/);
        const trajectory = BuildDailyCumulativeTrajectories(TRAFFIC, 'teamPasses', { Now: NOW, IDs: IDS });
        assert.equal(trajectory.GoalName, 'Team Pass Checkout');
        assert.equal(trajectory.Days.length, 28);
        assert.equal(trajectory.StartedAt.getTime(), NOW - 28 * DAY_MS);
        assert.equal(trajectory.Days.at(-1).EndsAt.getTime(), NOW);
        assert.equal(trajectory.Days.reduce((n, d) => n + TEAM_ARMS.reduce((m, k) => m + d.Arms[k].AssignedToday, 0), 0), WEB_STUDIO_WORLD.teamPassesVisitorCount, 'every assignment lands on exactly one day');
        for (const k of TEAM_ARMS) {
            trajectory.Days.forEach((d, i) => {
                const arm = d.Arms[k];
                assert.ok(arm.Conversions <= arm.Exposed && arm.Exposed <= arm.Assigned, `${k} day ${d.Day} conversions ≤ exposed ≤ assigned`);
                if (i > 0) {
                    const prev = trajectory.Days[i - 1].Arms[k];
                    assert.ok(arm.Assigned >= prev.Assigned && arm.Exposed >= prev.Exposed && arm.Conversions >= prev.Conversions, `${k} day ${d.Day} is cumulative`);
                }
            });
            assert.ok(trajectory.Days.at(-1).Arms[k].Conversions > trajectory.Days[6].Arms[k].Conversions, `${k} keeps converting after the first week`);
        }
        const explore = teamPasses().Test.Configuration.Custom.UniformExplorationDays;
        for (const d of trajectory.Days.slice(explore - 1)) {
            const leader = TEAM_ARMS.reduce((best, k) => (d.Arms[k].Rate > d.Arms[best].Rate ? k : best), 'A');
            assert.equal(leader, 'D', `day ${d.Day}: D has the highest cumulative conversion rate`);
        }
        const live = CountSplitTestOutcomes(TRAFFIC, 'teamPasses', IDS)['Team Pass Checkout'];
        assert.deepEqual(TEAM_ARMS.map((k) => { const a = trajectory.Days.at(-1).Arms[k]; return [k, a.Assigned, a.Exposed, a.Conversions]; }), OutcomeTuples(live));

        // L-2: bounced team-pass visitors leave cleanly (single exposure, zero checkouts); arm C checkouts buy the 5-pack (Seats: 5).
        const teamEvents = TRAFFIC.Events.filter((e) => e.SplitTestID === RESOLVED.tests.teamPasses);
        const bouncedVisitors = new Set(teamEvents.filter((e) => e.EventType === 'Custom' && parse(e.Properties)?.EventName === 'bounce').map((e) => e.VisitorID));
        assert.ok(bouncedVisitors.size > 0);
        for (const a of TRAFFIC.Assignments.filter((x) => x.SplitTestID === RESOLVED.tests.teamPasses && bouncedVisitors.has(x.VisitorID))) {
            assert.equal(a.ExposureCount, 1, `bounced visitor ${a.VisitorID} never has a repeat exposure`);
        }
        const cCompletes = teamEvents.filter((e) => e.EventType === 'Checkout Complete' && e.SplitTestVariantID === RESOLVED.arms.teamPasses.C);
        assert.ok(cCompletes.length > 0 && cCompletes.every((e) => parse(e.Properties)?.Seats === 5), 'every Executive ROI Brief + 5-Pack checkout buys 5 seats');

        // L-3: an exact midnight boundary belongs to [day 14 start, day 15 start), never both days.
        const boundary = new Date(NOW - 14 * DAY_MS);
        const probeAssignment = { ...TRAFFIC.Assignments.find((a) => a.SplitTestID === RESOLVED.tests.teamPasses && a.ExposureCount > 0), ID: DeterministicUUID('probe:boundary-assignment'), VisitorID: DeterministicUUID('probe:boundary-visitor'), SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: DeterministicUUID('probe:boundary-visitor') }), SplitTestVariantID: RESOLVED.arms.teamPasses.A, AssignedAt: boundary, FirstExposedAt: boundary, LastExposedAt: boundary, ExposureCount: 1 };
        const probeConv = { ...teamEvents.find((e) => e.EventType === 'Checkout Complete'), ID: DeterministicUUID('probe:boundary-event'), VisitorID: probeAssignment.VisitorID, SplitTestVariantID: RESOLVED.arms.teamPasses.A, OccurredAt: boundary };
        const shifted = BuildDailyCumulativeTrajectories({ ...TRAFFIC, Assignments: [...TRAFFIC.Assignments, probeAssignment], Events: [...TRAFFIC.Events, probeConv] }, 'teamPasses', { Now: NOW, IDs: IDS });
        assert.equal(shifted.Days[13].Arms.A.AssignedToday, trajectory.Days[13].Arms.A.AssignedToday);
        assert.equal(shifted.Days[13].Arms.A.Assigned, trajectory.Days[13].Arms.A.Assigned);
        assert.equal(shifted.Days[14].Arms.A.AssignedToday, trajectory.Days[14].Arms.A.AssignedToday + 1);
        assert.equal(shifted.Days[14].Arms.A.Assigned, trajectory.Days[14].Arms.A.Assigned + 1);
        assert.equal(shifted.Days[14].Arms.A.Conversions, trajectory.Days[14].Arms.A.Conversions + 1);
    });

    it('seeds 18 team-pass snapshots (6 arms × 3 goals) computed with ComputeArmStatistics, idempotently', async () => {
        const db = recordingDb();
        await SeedWebStudioWorld(db, NOW);
        const snapshots = mergedRows(db, 'SplitTestSnapshot').filter((r) => r.SplitTestID === WEB_STUDIO_WORLD.teamPassesSplitTest.ID);
        assert.equal(snapshots.length, 18);
        const t = teamPasses();
        const outcomes = CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses');
        t.Goals.forEach((goal, gi) => {
            const stats = ComputeArmStatistics(outcomes[goal.Name], goal.Direction, HashStringToSeed(`${t.Test.ID}:${goal.ID}`));
            for (const arm of outcomes[goal.Name]) {
                const row = snapshots.find((r) => r.ID === DeterministicUUID(`snapshot:teamPasses:${goal.Name}:${arm.Key}`));
                assert.ok(row, `${goal.Name} ${arm.Key} snapshot`);
                assert.deepEqual([row.SplitTestVariantID, row.SplitTestGoalID, row.ExposedCount, row.ConversionsCount], [arm.VariantID, goal.ID, arm.Exposed, arm.Conversions]);
                assert.deepEqual([row.ConversionRate, row.BayesianProbBeatBest, row.CredibleIntervalLow, row.CredibleIntervalHigh], [stats[arm.Key].Rate, stats[arm.Key].PBest, stats[arm.Key].Low, stats[arm.Key].High]);
            }
        });
        // Persisted snapshot BayesianProbBeatBest values themselves require zero bandit weight shift.
        const primaryGoal = t.Goals[0];
        const persistedBandit = ComputeBanditWeights(
            t.Variants.map((v) => {
                const snap = snapshots.find((r) => r.SplitTestGoalID === primaryGoal.ID && r.SplitTestVariantID === v.ID);
                return { VariantID: v.ID, VariantKey: v.VariantKey, IsHoldout: false, TrafficWeight: v.TrafficWeight, ExposedCount: snap.ExposedCount, ConversionsCount: snap.ConversionsCount, BayesianProbBeatBest: snap.BayesianProbBeatBest };
            }),
            { Strategy: t.Test.PartitionStrategy, Direction: primaryGoal.Direction, MinSampleSizePerVariant: t.Test.MinSampleSizePerVariant, MinWeightFloor: t.Test.Configuration.BanditMinWeightFloor, Seed: HashStringToSeed(`${t.Test.ID}:bandit`) },
        );
        assert.equal(persistedBandit.WeightsShifted, false, 'persisted snapshot rows produce WeightsShifted === false under ComputeBanditWeights');
        const d = snapshots.find((r) => r.ID === DeterministicUUID('snapshot:teamPasses:Team Pass Checkout:D'));
        assert.ok(d.BayesianProbBeatBest > 0.9, 'the persisted primary snapshot shows D leading');
        const page = mergedRows(db, 'Page').find((r) => r.ID === DeterministicUUID('page:teams'));
        assert.equal(page.SplitTestID, WEB_STUDIO_WORLD.teamPassesSplitTest.ID, 'the team-pass page row points at the 6-arm test');
        assert.ok(db.calls.some((c) => c.sql.includes('SET OwnerEntityID = @e, OwnerRecordID = @r') && c.params.t === WEB_STUDIO_WORLD.teamPassesSplitTest.ID && c.params.r === DeterministicUUID('page:teams')), 'the test is owned by the team-pass page');
        for (const call of db.calls) assert.ok(Object.keys(call.params ?? {}).length <= 2100, 'under the SQL Server parameter limit');
    });
});

// ---------------------------------------------------------------------------------------------
// Brand-kit version snapshots
// ---------------------------------------------------------------------------------------------

describe('Web Studio world: immutable brand-kit version snapshots', () => {
    it('returns a deep clone that shares no mutable reference with the live kit or another snapshot', () => {
        const first = BuildBrandKitVersionConfiguration('northstar', 3);
        const second = BuildBrandKitVersionConfiguration('northstar', 3);
        assert.deepEqual(first, second);
        const kit = WEB_STUDIO_WORLD.brandKit;
        for (const [a, b] of [[first.Style.Palette, second.Style.Palette], [first.Style.Palette, kit.Style.Palette], [first.EditorialVoice, kit.Configuration.EditorialVoice], [first.GenerationPolicy, kit.GenerationPolicy], [first.NeverInvent, kit.NeverInvent], [first.WebTokens, kit.Configuration.WebTokens]]) {
            assert.notEqual(a, b, 'no shared reference');
        }
        first.Style.Palette[0].Value = '#000000';
        first.EditorialVoice.ToneTraits.push('Loud');
        assert.equal(BuildBrandKitVersionConfiguration('northstar', 3).Style.Palette[0].Value, '#1747A6', 'mutating one snapshot never leaks into the next');
        assert.equal(kit.Style.Palette[0].Value, '#1747A6', 'or into the live kit');
    });

    it('keeps published snapshots and asset snapshots intact through nested live-kit edits and logo asset edits', () => {
        const before = ListWebStudioBrands().flatMap((b) => b.Versions.map((v) => ({ Key: `${b.Key}:${v.VersionNumber}`, Config: BuildBrandKitVersionConfiguration(b.Key, v.VersionNumber), Assets: BuildBrandKitVersionAssetSnapshot(b.Key, v.VersionNumber) })));
        const frozen = JSON.stringify(before);
        const kit = WEB_STUDIO_WORLD.secondaryBrandKit;
        const asset = WEB_STUDIO_WORLD.secondaryBrandKitAssets.find((a) => a.IsPrimary);
        const saved = JSON.stringify({ Style: kit.Style, Configuration: kit.Configuration, GenerationPolicy: kit.GenerationPolicy, NeverInvent: kit.NeverInvent, Asset: asset.Configuration });
        try {
            kit.Style.Palette.find((c) => c.Name === 'Primary').Value = '#FF00FF';
            kit.Style.Typography[0].FontFamily = 'Comic Sans';
            kit.Configuration.EditorialVoice.BannedPhrases.push('edited-after-publish');
            kit.Configuration.WebTokens.ButtonStyle = 'pill';
            kit.GenerationPolicy.AvoidSubjects.push('edited-after-publish');
            kit.NeverInvent.push('edited-after-publish');
            asset.Configuration.PublicURL = 'data:image/svg+xml;base64,ZWRpdGVk';
            asset.Configuration.AltText = 'edited after publish';
            assert.equal(JSON.stringify(before), frozen, 'snapshots taken before the edits are untouched');
            const after = ListWebStudioBrands().flatMap((b) => b.Versions.map((v) => ({ Key: `${b.Key}:${v.VersionNumber}`, Config: BuildBrandKitVersionConfiguration(b.Key, v.VersionNumber), Assets: BuildBrandKitVersionAssetSnapshot(b.Key, v.VersionNumber) })));
            assert.equal(JSON.stringify(after), frozen, 'and so are snapshots built after them: versions never read the live kit');
        } finally {
            const restore = JSON.parse(saved);
            Object.assign(kit, { Style: restore.Style, Configuration: restore.Configuration, GenerationPolicy: restore.GenerationPolicy, NeverInvent: restore.NeverInvent });
            asset.Configuration = restore.Asset;
        }
    });

    it('captures primary and dark-mode logos in the exact BrandKitEngine AssetSnapshot item shape', () => {
        for (const { Key, Versions, Assets } of ListWebStudioBrands()) {
            for (const v of Versions) {
                const snapshot = BuildBrandKitVersionAssetSnapshot(Key, v.VersionNumber);
                assert.equal(snapshot.length, 2, `${Key} v${v.VersionNumber} primary + dark-mode logo`);
                for (const item of snapshot) {
                    assert.deepEqual(Object.keys(item), ['AssetID', 'FileID', 'Name', 'AssetType', 'IsPrimary', 'PublicURL', 'AltText'], 'BrandKitEngine.toAssetSnapshotItem key order');
                    const asset = Assets.find((a) => a.ID === item.AssetID);
                    assert.ok(asset, `${item.Name} references a real asset`);
                    assert.deepEqual([item.FileID, item.Name, item.AssetType, item.IsPrimary, item.PublicURL, item.AltText], [DeterministicUUID(asset.FileKey), asset.Name, asset.AssetType, asset.IsPrimary, asset.Configuration.PublicURL, asset.Configuration.AltText]);
                }
                assert.deepEqual(snapshot.map((i) => Assets.find((a) => a.ID === i.AssetID).Configuration.ColorScheme).sort(), ['dark', 'light']);
            }
        }
    });

    it('writes Configuration AND AssetSnapshot on every seeded MJ: Brand Kit Versions row', async () => {
        const db = recordingDb();
        await SeedWebStudioWorld(db, NOW);
        const rows = mergedRows(db, 'BrandKitVersion');
        assert.equal(rows.length, CountWebStudioWorldPlan().BrandKitVersions);
        for (const row of rows) {
            const assets = JSON.parse(row.AssetSnapshot);
            assert.equal(assets.length, 2, `${row.ID} snapshot carries both logos`);
            assert.ok(assets.some((a) => a.IsPrimary) && assets.some((a) => !a.IsPrimary));
            assert.ok(JSON.parse(row.Configuration).Style.Palette.length > 0);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// Seed ownership, reseeding and visitor → principal promotion
// ---------------------------------------------------------------------------------------------

describe('Web Studio world: seed ownership, reseeding and visitor → principal promotion', () => {
    const elena = () => WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.VisitorID, DeterministicUUID('visitor:elena')) && UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.hero));

    it('stamps positive seed ownership on every generated event', () => {
        assert.ok(WORLD_TRAFFIC.Events.every(IsWebStudioSeedOwnedEvent), 'every seed event carries the marker');
        assert.equal(IsWebStudioSeedOwnedEvent({ Properties: JSON.stringify({ EventName: 'bounce' }) }), false);
        assert.equal(IsWebStudioSeedOwnedEvent({ Properties: JSON.stringify({ WebStudioSeed: 'someone-else' }) }), false);
        assert.equal(IsWebStudioSeedOwnedEvent({ Properties: 'not json' }), false);
        assert.ok(WORLD_TRAFFIC.Events.every((e) => WEB_STUDIO_EVENT_URL_PREFIXES.some((p) => e.PageURL.startsWith(p))));
    });

    it('prunes only stale seed-owned events: an unrelated event with the same fixture VisitorID and PageURL survives', async () => {
        const current = WORLD_TRAFFIC.Events.find((e) => e.EventType === 'Form Submit' && UUIDsEqual(e.VisitorID, DeterministicUUID('visitor:devon')));
        const unrelated = { ID: 'AAAAAAAA-0000-4000-8000-000000000001', VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: JSON.stringify({ EventName: 'partner-widget-click' }) };
        const lookalike = { ID: 'AAAAAAAA-0000-4000-8000-000000000002', VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: JSON.stringify({ WebStudioSeed: 'another-seed' }) };
        const unparseable = { ID: 'AAAAAAAA-0000-4000-8000-000000000003', VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: '{"WebStudioSeed":"mj-web-studio-world"' };
        const stale = { ID: 'AAAAAAAA-0000-4000-8000-000000000004', VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: JSON.stringify({ EventName: 'old-step', WebStudioSeed: WEB_STUDIO_SEED_EVENT_MARKER }) };
        const legacyUnmarked = { ID: DeterministicUUID('event:traffic-0:bounce'), VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: JSON.stringify({ EventName: 'bounce', DwellSeconds: 5 }) };
        const stillGenerated = { ID: current.ID.toLowerCase(), VisitorID: current.VisitorID, PageURL: current.PageURL, Properties: current.Properties };
        const candidates = [unrelated, lookalike, unparseable, stale, legacyUnmarked, stillGenerated];
        assert.equal(IsLegacyOriginNextSeedEvent(legacyUnmarked), true);
        assert.equal(IsLegacyOriginNextSeedEvent(unrelated), false);
        assert.equal(IsLegacyOriginNextSeedEvent({ ID: DeterministicUUID('event:traffic-0:checkout-error'), Properties: null }), false, 'traffic-0 never checked out in origin/next');
        assert.equal(IsLegacyOriginNextSeedEvent({ ID: DeterministicUUID('event:theo:form-submit'), Properties: null }), false, 'theo never submitted a form in origin/next');
        assert.equal(IsLegacyOriginNextSeedEvent({ ID: DeterministicUUID('event:traffic-0:custom'), Properties: JSON.stringify({ EventName: 'partner-widget-click' }) }), false);
        assert.equal(IsLegacyOriginNextSeedEvent({ ID: DeterministicUUID('event:anon-6:view'), Properties: null }), false, 'anon-6 was crawler, never a human view');
        assert.equal(IsLegacyOriginNextSeedEvent({ ID: DeterministicUUID('event:traffic-0:view'), Properties: JSON.stringify({ CustomKey: 'third-party' }) }), false);
        assert.deepEqual(SelectStaleSeedEvents(candidates, WORLD_TRAFFIC).map((e) => e.ID), [stale.ID, legacyUnmarked.ID]);
        // Even if the SQL pre-filter returned every row, the seed deletes only the stale seed-owned / legacy origin/next ones.
        const db = recordingDb([{ Match: isStaleEventLookup, Rows: candidates }]);
        await SeedWebStudioWorld(db, NOW);
        const deletes = db.calls.filter((c) => c.sql.startsWith('DELETE'));
        assert.equal(deletes.length, 1);
        assert.match(deletes[0].sql, /^DELETE FROM \[__mj\]\.\[EngagementEvent\] WHERE ID IN/, 'delete by explicit ID only');
        assert.deepEqual(JSON.parse(deletes[0].params.ids), [stale.ID, legacyUnmarked.ID], 'the unrelated event sharing VisitorID + PageURL survives');
    });

    it('writes canonical SplitTestEngine SubjectKeys (v:<lower-case visitor id>)', () => {
        for (const a of WORLD_TRAFFIC.Assignments) {
            assert.equal(a.SubjectKey, FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: a.VisitorID }));
            assert.match(a.SubjectKey, /^v:[0-9a-f-]{36}$/);
        }
    });

    it('lets the real SplitTestEngine promote a seeded visitor assignment to its principal, and keeps counting it', async () => {
        const { Provider: provider, User: user } = CreatePagesWorldProvider({ UserInfo });
        const assignment = elena();
        const promote = () => SplitTestEngine.Instance.PromoteVisitorAssignments({ VisitorID: assignment.VisitorID, PrincipalEntityID: WORLD_IDS.usersEntity, PrincipalRecordID: WORLD_IDS.owner, SplitTestID: WORLD_IDS.tests.hero }, { ContextUser: user, Provider: provider });
        provider.Insert('MJ: Split Test Assignments', { ...assignment, SubjectKey: LegacyVisitorSubjectKey(assignment.VisitorID) });
        assert.equal((await promote()).PromotedCount, 0, 'a legacy visitor:<uuid> key is invisible to the engine — why the seed must write canonical keys');
        provider.Tables.set('MJ: Split Test Assignments', []);
        provider.Insert('MJ: Split Test Assignments', { ...assignment });
        const result = await promote();
        assert.equal(result.PromotedCount, 1, 'the canonical key is found and promoted in place');
        const promoted = provider.Rows('MJ: Split Test Assignments')[0];
        assert.equal(promoted.ID, assignment.ID, 'promotion keeps the row (and its deterministic ID)');
        assert.equal(promoted.SubjectKind, 'Principal');
        assert.equal(promoted.SubjectKey, FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner }));
        assert.ok(UUIDsEqual(promoted.PromotedFromVisitorID, assignment.VisitorID));
        const promotedTraffic = { ...WORLD_TRAFFIC, Assignments: WORLD_TRAFFIC.Assignments.map((a) => (a.ID === assignment.ID ? { ...promoted } : a)) };
        for (const goal of splitTest('hero').Goals) {
            assert.deepEqual(OutcomeTuples(CountGoalOutcomes(promotedTraffic, {})[goal.Name]), OutcomeTuples(CountGoalOutcomes(WORLD_TRAFFIC, {})[goal.Name]), `${goal.Name}: promotion changes no count (fixture)`);
            assert.deepEqual(OutcomeTuples((await ComputeWebStudioEngineGoalMetrics(promotedTraffic, 'hero')).Metrics[goal.Name]), OutcomeTuples(CountGoalOutcomes(WORLD_TRAFFIC, {})[goal.Name]), `${goal.Name}: promotion changes no count (engine)`);
        }
    });

    it('reseeds after a promotion without undoing it, rewrites legacy keys in place, and never collides', async () => {
        const assignment = elena();
        const promoted = {
            ID: assignment.ID.toLowerCase(), SplitTestID: assignment.SplitTestID, SubjectKind: 'Principal', SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner }),
            VisitorID: assignment.VisitorID, EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner, PromotedFromVisitorID: assignment.VisitorID,
        };
        const legacySource = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.renewal));
        const legacy = { ID: legacySource.ID, SplitTestID: legacySource.SplitTestID, SubjectKind: 'Visitor', SubjectKey: LegacyVisitorSubjectKey(legacySource.VisitorID), VisitorID: legacySource.VisitorID, EntityID: null, RecordID: null, PromotedFromVisitorID: null };
        const db = recordingDb([{ Match: isAssignmentLookup, Rows: [promoted, legacy] }]);
        await SeedWebStudioWorld(db, NOW);
        assert.ok(db.calls.filter((c) => c.sql.startsWith('MERGE [__mj].[SplitTestAssignment]')).every((c) => /ON t\.\[ID\] = s\.\[ID\]/.test(c.sql)), 'assignments upsert by deterministic ID');
        const rows = mergedRows(db, 'SplitTestAssignment');
        assert.equal(rows.length, WORLD_TRAFFIC.Assignments.length);
        const elenaRow = rows.find((r) => r.ID === assignment.ID);
        assert.deepEqual([elenaRow.SubjectKind, elenaRow.SubjectKey, elenaRow.PromotedFromVisitorID, elenaRow.EntityID, elenaRow.RecordID], ['Principal', promoted.SubjectKey, assignment.VisitorID, WORLD_IDS.usersEntity, WORLD_IDS.owner], 'the promotion survives the reseed');
        assert.equal(elenaRow.ExposureCount, assignment.ExposureCount, 'measured columns are still refreshed');
        const legacyRow = rows.find((r) => r.ID === legacy.ID);
        assert.equal(legacyRow.SubjectKey, FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: legacy.VisitorID }), 'the legacy key is rewritten to the canonical key on the same row');
        assert.equal(rows.filter((r) => r.ID === legacy.ID).length, 1, 'never a second row');
    });

    it('refuses a reseed when a foreign assignment owns a planned (SplitTestID, SubjectKey) or a seed ID carries a foreign subject or another test', async () => {
        const assignment = elena();
        const foreign = { ID: 'BBBBBBBB-0000-4000-8000-000000000001', SplitTestID: assignment.SplitTestID.toLowerCase(), SubjectKind: 'Visitor', SubjectKey: assignment.SubjectKey, VisitorID: assignment.VisitorID, EntityID: null, RecordID: null, PromotedFromVisitorID: null };
        await assert.rejects(SeedWebStudioWorld(recordingDb([{ Match: isAssignmentLookup, Rows: [foreign] }]), NOW), /Refusing to overwrite non-seed SplitTestAssignment row 'BBBBBBBB/);
        const foreignOtherTestSameID = { ...foreign, ID: assignment.ID, SplitTestID: 'DDDDDDDD-0000-4000-8000-000000000001' };
        const dbForeignOtherTest = recordingDb([{ Match: isAssignmentLookup, Rows: [foreignOtherTestSameID] }]);
        await assert.rejects(SeedWebStudioWorld(dbForeignOtherTest, NOW), /belongs to split test/);
        const lookup = dbForeignOtherTest.calls.find((c) => isAssignmentLookup(c.sql));
        assert.match(lookup.sql, /OR ID IN/, 'assignment lookup checks deterministic IDs across all tests');
        const hijacked = { ...foreign, ID: assignment.ID, SubjectKey: 'v:cccccccc-0000-4000-8000-000000000001', VisitorID: 'CCCCCCCC-0000-4000-8000-000000000001' };
        assert.throws(() => ReconcileSeedAssignments(WORLD_TRAFFIC.Assignments, [hijacked]), /is not the seed's visitor/);
        const otherTest = { ...foreign, ID: assignment.ID, SplitTestID: WORLD_IDS.tests.renewal };
        assert.throws(() => ReconcileSeedAssignments(WORLD_TRAFFIC.Assignments, [otherTest]), /belongs to split test/);
        assert.deepEqual(ReconcileSeedAssignments(WORLD_TRAFFIC.Assignments, []), WORLD_TRAFFIC.Assignments, 'an empty database takes the plan as is');
    });

    it('does not resurrect a visitor assignment after SplitTestEngine merges it into an existing principal assignment (MergedCount = 1)', async () => {
        const { Provider: provider, User: user } = CreatePagesWorldProvider({ UserInfo });
        const assignment = elena();
        const existingPrincipal = {
            ID: 'EEEEEEEE-0000-4000-8000-000000000001', SplitTestID: WORLD_IDS.tests.hero, SplitTestVariantID: assignment.SplitTestVariantID,
            SubjectKind: 'Principal', SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner }),
            EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner, VisitorID: null, PromotedFromVisitorID: null, AssignmentSource: 'Hash', AssignedAt: new Date(NOW), ExposureCount: 1,
        };
        provider.Insert('MJ: Split Test Assignments', { ...existingPrincipal });
        provider.Insert('MJ: Split Test Assignments', { ...assignment });
        const merged = await SplitTestEngine.Instance.PromoteVisitorAssignments({ VisitorID: assignment.VisitorID, PrincipalEntityID: WORLD_IDS.usersEntity, PrincipalRecordID: WORLD_IDS.owner, SplitTestID: WORLD_IDS.tests.hero }, { ContextUser: user, Provider: provider });
        assert.equal(merged.MergedCount, 1, 'real engine merges into the existing principal and deletes the visitor row');
        const surviving = provider.Rows('MJ: Split Test Assignments');
        assert.equal(surviving.length, 1);
        assert.ok(UUIDsEqual(surviving[0].PromotedFromVisitorID, assignment.VisitorID));

        const db = recordingDb([{ Match: isAssignmentLookup, Rows: surviving }]);
        await SeedWebStudioWorld(db, NOW);
        const rows = mergedRows(db, 'SplitTestAssignment');
        assert.equal(rows.some((r) => UUIDsEqual(r.ID, assignment.ID)), false, 'deleted visitor assignment is not resurrected');
        assert.equal(rows.length, WORLD_TRAFFIC.Assignments.length - 1);
        const expectedHeroCounts = CountSplitTestOutcomes({ ...WORLD_TRAFFIC, Assignments: [...WORLD_TRAFFIC.Assignments.filter((a) => !UUIDsEqual(a.ID, assignment.ID)), surviving[0]] }, 'hero')['Form Submit'];
        const heroPrimarySnapshots = mergedRows(db, 'SplitTestSnapshot').filter((r) => UUIDsEqual(r.SplitTestID, WORLD_IDS.tests.hero) && r.SplitTestGoalID === splitTest('hero').Goals[0].ID);
        for (const arm of expectedHeroCounts) {
            const snap = heroPrimarySnapshots.find((r) => UUIDsEqual(r.SplitTestVariantID, arm.VariantID));
            assert.deepEqual([snap.AssignedCount, snap.ExposedCount, snap.ConversionsCount], [arm.Assigned, arm.Exposed, arm.Conversions], `${arm.Key}: snapshot matches surviving DB assignments (including pre-existing principal)`);
        }

        const existingEventLookup = (sql) => sql.startsWith('SELECT ID, SplitTestID, SplitTestVariantID, VisitorID');
        const otherPrincipal = {
            ID: 'EEEEEEEE-2222-4000-8000-000000000001', SplitTestID: WORLD_IDS.tests.hero, SplitTestVariantID: existingPrincipal.SplitTestVariantID,
            SubjectKind: 'Principal', SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: 'EEEEEEEE-3333-4000-8000-000000000001' }),
            EntityID: WORLD_IDS.usersEntity, RecordID: 'EEEEEEEE-3333-4000-8000-000000000001', VisitorID: null, PromotedFromVisitorID: null, AssignmentSource: 'Hash',
            AssignedAt: new Date(NOW), FirstExposedAt: new Date(NOW), ExposureCount: 1,
        };
        const priorConversion = {
            ID: 'EEEEEEEE-1111-4000-8000-000000000001', SplitTestID: WORLD_IDS.tests.hero, SplitTestVariantID: existingPrincipal.SplitTestVariantID,
            VisitorID: null, PrincipalEntityID: WORLD_IDS.usersEntity, PrincipalRecordID: otherPrincipal.RecordID,
            EventType: 'Form Submit', Channel: 'Web', SourceEntityID: WORLD_IDS.pagesEntity, SourceRecordID: WORLD_IDS.pages.landing,
            IsMachineEvent: false, OccurredAt: new Date(NOW + 60_000),
        };
        const dbWithExistingConv = recordingDb([
            { Match: isAssignmentLookup, Rows: [...surviving, otherPrincipal] },
            { Match: existingEventLookup, Rows: [priorConversion] },
        ]);
        await SeedWebStudioWorld(dbWithExistingConv, NOW);
        const snapWithPrior = mergedRows(dbWithExistingConv, 'SplitTestSnapshot').filter((r) => UUIDsEqual(r.SplitTestID, WORLD_IDS.tests.hero) && r.SplitTestGoalID === splitTest('hero').Goals[0].ID);
        assert.equal(
            snapWithPrior.find((r) => UUIDsEqual(r.SplitTestVariantID, existingPrincipal.SplitTestVariantID)).ConversionsCount,
            expectedHeroCounts.find((a) => UUIDsEqual(a.VariantID, existingPrincipal.SplitTestVariantID)).Conversions + 1,
            'existing DB conversion on a surviving principal is included in the seeded snapshot',
        );
    });

    it('preserves same-variant merged exposure metrics, keeps promoted variant sticky across reseed revisions, and preserves aligned zero-exposure aliases', async () => {
        const { Provider: provider, User: user } = CreatePagesWorldProvider({ UserInfo });
        const dAssignment = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.teamPasses) && UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms.teamPasses.D) && a.ExposureCount === 1);
        const fAssignment = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.teamPasses) && UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms.teamPasses.F) && a.ExposureCount === 1);
        const sameArmAssignment = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.teamPasses) && UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms.teamPasses.D) && !UUIDsEqual(a.ID, dAssignment.ID) && a.ExposureCount === 1);
        const existingPromoted = {
            ...dAssignment, SubjectKind: 'Principal', SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner }),
            EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner, PromotedFromVisitorID: dAssignment.VisitorID,
        };
        provider.Insert('MJ: Split Test Assignments', { ...existingPromoted });
        provider.Insert('MJ: Split Test Assignments', { ...sameArmAssignment });
        provider.Insert('MJ: Split Test Assignments', { ...fAssignment });
        await SplitTestEngine.Instance.PromoteVisitorAssignments({ VisitorID: sameArmAssignment.VisitorID, PrincipalEntityID: WORLD_IDS.usersEntity, PrincipalRecordID: WORLD_IDS.owner, SplitTestID: WORLD_IDS.tests.teamPasses }, { ContextUser: user, Provider: provider });
        const merged = await SplitTestEngine.Instance.PromoteVisitorAssignments({ VisitorID: fAssignment.VisitorID, PrincipalEntityID: WORLD_IDS.usersEntity, PrincipalRecordID: WORLD_IDS.owner, SplitTestID: WORLD_IDS.tests.teamPasses }, { ContextUser: user, Provider: provider });
        assert.equal(merged.MergedCount, 1, 'real engine keeps secondary visitor aligned to principal D with ExposureCount = 0');
        const surviving = provider.Rows('MJ: Split Test Assignments');
        assert.equal(surviving.length, 3);
        const promotedPrincipal = surviving.find((r) => UUIDsEqual(r.ID, dAssignment.ID));
        assert.equal(promotedPrincipal.ExposureCount, 2, 'same-variant merge transferred exposure onto the principal');
        const aligned = surviving.find((r) => UUIDsEqual(r.ID, fAssignment.ID));
        assert.equal(aligned.SubjectKind, 'Visitor');
        assert.ok(UUIDsEqual(aligned.SplitTestVariantID, dAssignment.SplitTestVariantID));
        assert.equal(aligned.ExposureCount, 0);

        const db = recordingDb([{ Match: isAssignmentLookup, Rows: surviving }]);
        await SeedWebStudioWorld(db, NOW);
        const rows = mergedRows(db, 'SplitTestAssignment');
        assert.equal(rows.find((r) => UUIDsEqual(r.ID, dAssignment.ID)).ExposureCount, 2, 'reseed keeps engine-merged ExposureCount = 2 on the principal');
        const reseededAlias = rows.find((r) => UUIDsEqual(r.ID, fAssignment.ID));
        assert.ok(UUIDsEqual(reseededAlias.SplitTestVariantID, dAssignment.SplitTestVariantID), 'reseed keeps the aligned variant D rather than reverting to F');
        assert.deepEqual([reseededAlias.ExposureCount, reseededAlias.FirstExposedAt, reseededAlias.LastExposedAt], [0, null, null], 'reseed keeps ExposureCount = 0 on the retained alias');

        // Cross-revision sticky principal: if a principal was promoted on C while current planned is E, reseed keeps BOTH principal and alias sticky on C.
        const cPrincipal = { ...dAssignment, SubjectKind: 'Principal', SubjectKey: existingPromoted.SubjectKey, EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner, PromotedFromVisitorID: dAssignment.VisitorID, SplitTestVariantID: WORLD_IDS.arms.teamPasses.C, ExposureCount: 2 };
        const cAlias = { ...fAssignment, SplitTestVariantID: WORLD_IDS.arms.teamPasses.C, ExposureCount: 0, FirstExposedAt: null, LastExposedAt: null };
        const firstPass = ReconcileSeedAssignments(WORLD_TRAFFIC.Assignments, [cPrincipal, cAlias]);
        const secondPass = ReconcileSeedAssignments(WORLD_TRAFFIC.Assignments, firstPass.filter((r) => UUIDsEqual(r.ID, cPrincipal.ID) || UUIDsEqual(r.ID, cAlias.ID)));
        for (const pass of [firstPass, secondPass]) {
            assert.ok(UUIDsEqual(pass.find((r) => UUIDsEqual(r.ID, cPrincipal.ID)).SplitTestVariantID, WORLD_IDS.arms.teamPasses.C), 'promoted principal stays sticky on C');
            const aliasRow = pass.find((r) => UUIDsEqual(r.ID, cAlias.ID));
            assert.ok(UUIDsEqual(aliasRow.SplitTestVariantID, WORLD_IDS.arms.teamPasses.C), 'alias stays aligned to C across multiple reseeds');
            assert.equal(aliasRow.ExposureCount, 0);
        }

        const fSnapshot = mergedRows(db, 'SplitTestSnapshot').find((r) => UUIDsEqual(r.SplitTestID, WORLD_IDS.tests.teamPasses) && r.SplitTestGoalID === splitTest('teamPasses').Goals[0].ID && UUIDsEqual(r.SplitTestVariantID, WORLD_IDS.arms.teamPasses.F));
        const dSnapshot = mergedRows(db, 'SplitTestSnapshot').find((r) => UUIDsEqual(r.SplitTestID, WORLD_IDS.tests.teamPasses) && r.SplitTestGoalID === splitTest('teamPasses').Goals[0].ID && UUIDsEqual(r.SplitTestVariantID, WORLD_IDS.arms.teamPasses.D));
        const baseOutcomes = CountSplitTestOutcomes(WORLD_TRAFFIC, 'teamPasses')['Team Pass Checkout'];
        assert.equal(fSnapshot.AssignedCount, baseOutcomes.find((a) => a.Key === 'F').Assigned - 1, 'snapshot reflects alias moving off arm F');
        assert.equal(fSnapshot.ExposedCount, baseOutcomes.find((a) => a.Key === 'F').Exposed - 1, 'snapshot reflects zero exposure on the moved alias');
        assert.equal(dSnapshot.AssignedCount, baseOutcomes.find((a) => a.Key === 'D').Assigned + 1, 'snapshot reflects alias moving onto arm D');
        assert.equal(dSnapshot.ExposedCount, baseOutcomes.find((a) => a.Key === 'D').Exposed - 1, 'same-variant merge transfers exposure onto the principal and zeros the retained secondary alias');

        // Sticky holdout promotion: if a visitor was previously promoted on holdout H while current planned is treatment B, reseed keeps ExposureCount=0 and drops planned treatment events.
        const bPlanned = WORLD_TRAFFIC.Assignments.find((a) => UUIDsEqual(a.SplitTestID, WORLD_IDS.tests.hero) && UUIDsEqual(a.SplitTestVariantID, WORLD_IDS.arms.hero.B) && a.ExposureCount > 0);
        const hPromoted = {
            ...bPlanned, SubjectKind: 'Principal', SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Principal', EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner }),
            EntityID: WORLD_IDS.usersEntity, RecordID: WORLD_IDS.owner, PromotedFromVisitorID: bPlanned.VisitorID,
            SplitTestVariantID: WORLD_IDS.arms.hero.H, ExposureCount: 0, FirstExposedAt: null, LastExposedAt: null,
        };
        const dbHoldout = recordingDb([{ Match: isAssignmentLookup, Rows: [hPromoted] }]);
        await SeedWebStudioWorld(dbHoldout, NOW);
        const reseededHoldout = mergedRows(dbHoldout, 'SplitTestAssignment').find((r) => UUIDsEqual(r.ID, bPlanned.ID));
        assert.ok(UUIDsEqual(reseededHoldout.SplitTestVariantID, WORLD_IDS.arms.hero.H), 'sticky holdout variant H survives');
        assert.deepEqual([reseededHoldout.ExposureCount, reseededHoldout.FirstExposedAt, reseededHoldout.LastExposedAt], [0, null, null], 'sticky holdout never acquires planned treatment exposures');
        const leakedEvents = mergedRows(dbHoldout, 'EngagementEvent').filter((e) => UUIDsEqual(e.VisitorID, bPlanned.VisitorID) && UUIDsEqual(e.SplitTestID, WORLD_IDS.tests.hero));
        assert.equal(leakedEvents.length, 0, 'contradicting planned treatment events are omitted when sticky holdout is kept');

        // Different-ID merge into a pre-existing holdout H principal: deleted visitor assignment ALSO drops planned treatment events.
        const mergedHoldout = {
            ...hPromoted, ID: 'EEEEEEEE-4444-4000-8000-000000000001',
        };
        const dbMergedHoldout = recordingDb([{ Match: isAssignmentLookup, Rows: [mergedHoldout] }]);
        await SeedWebStudioWorld(dbMergedHoldout, NOW);
        assert.equal(mergedRows(dbMergedHoldout, 'SplitTestAssignment').some((r) => UUIDsEqual(r.ID, bPlanned.ID)), false);
        assert.equal(mergedRows(dbMergedHoldout, 'EngagementEvent').filter((e) => UUIDsEqual(e.VisitorID, bPlanned.VisitorID) && UUIDsEqual(e.SplitTestID, WORLD_IDS.tests.hero)).length, 0, 'merged different-ID holdout drops planned treatment events');
    });
});
