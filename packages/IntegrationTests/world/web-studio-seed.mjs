/**
 * Web Studio world seed — a synthetic, non-PII "Northstar Labs · Summit 2027" world for the
 * Web Studio app (Pages · Brand Kits · Split Tests · Visitors), written to a REAL SQL Server
 * database so every dashboard KPI, Bayesian statistic, chart and stream row comes from actual rows.
 *
 *   node packages/IntegrationTests/world/web-studio-seed.mjs
 *
 * Reads the repo-root `.env` (`DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`,
 * `MJ_CORE_SCHEMA`). Requires a migrated database; the `Web Studio` application row comes from
 * `metadata/applications/.web-studio-application.json` (`mj sync push`) — without it the
 * `MJ: User Applications` row is skipped with a warning.
 *
 * Deterministic + idempotent: every row has a deterministic UUID and is written with a
 * parameterized `MERGE` (insert or update), so re-running converges on the same world. Rows that
 * carry a natural unique key other seeds may have created first (user email, brand slug, domain
 * hostname, split-test slug, page slug) are ADOPTED by that key instead of duplicated. Timestamps
 * are relative to the run (the test started 28 days ago), so a re-run re-anchors the timeline to
 * "now" while the structure (who was assigned, exposed and converted) stays identical — a seeded
 * PRNG decides it.
 *
 * Privacy: every person is invented and every address uses the reserved `.example` TLD
 * (RFC 2606). No real organization, customer or tenant name appears anywhere.
 *
 * `MJ: Engagement Events` has `AllowCreateAPI = false`, so — like every other table here — it is
 * written with parameterized SQL through `SQLServerDataProvider.ExecuteSQL`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Reserved, non-routable domain used for every synthetic address and hostname. */
export const WEB_STUDIO_DEMO_DOMAIN = 'northstar-demo.example';
/** `MJ: Applications` ID of Web Studio (metadata/applications/.web-studio-application.json). */
export const WEB_STUDIO_APPLICATION_ID = '9BB3C4DA-062B-49A2-B11F-65807FC3C226';

const DAY_MS = 86_400_000; // 24h in milliseconds
const MINUTE_MS = 60_000; // 1 minute in milliseconds
/** SQL Server allows 2100 parameters per request; stay safely below it per MERGE batch. */
const MAX_PARAMS_PER_STATEMENT = 2000; // SQL Server hard limit is 2100
/** Monte Carlo draws for the seeded snapshot statistics (matches the server engine default). */
const SNAPSHOT_MONTE_CARLO_SAMPLES = 10_000; // SplitTests StatisticsEngine DEFAULT_MONTE_CARLO_SAMPLES

// ── Deterministic identifiers ────────────────────────────────────────────────────────────────

/** Stable UUID (v5-shaped, upper-case) derived from a seed-scoped name. */
export function DeterministicUUID(name) {
    const h = createHash('sha1').update(`mj-web-studio-world:${name}`).digest('hex');
    const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

/** 64-char synthetic visitor key digest (never a hash of a real browser key). */
function visitorKeyHash(name) {
    return createHash('sha256').update(`mj-web-studio-visitor-key:${name}`).digest('hex');
}

/** Mulberry32 — deterministic uniform PRNG in (0, 1). */
function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        const raw = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        return raw <= 0 ? 1e-12 : raw >= 1 ? 1 - 1e-12 : raw;
    };
}

const id = (name) => DeterministicUUID(name);

// ── Static world ─────────────────────────────────────────────────────────────────────────────

const PRIMARY_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 80" role="img" aria-label="Northstar Labs"><rect width="320" height="80" fill="none"/><g transform="translate(14 10)"><circle cx="30" cy="30" r="28" fill="#1747A6"/><path d="M30 8 L35 25 L52 30 L35 35 L30 52 L25 35 L8 30 L25 25 Z" fill="#F2A93B"/></g><text x="86" y="38" font-family="Avenir Next, Helvetica Neue, Arial, sans-serif" font-size="26" font-weight="700" fill="#0E1A33">Northstar</text><text x="86" y="62" font-family="Avenir Next, Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="600" letter-spacing="3" fill="#4A5671">LABS</text></svg>`;
const LIGHT_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 80" role="img" aria-label="Northstar Labs"><rect width="320" height="80" fill="none"/><g transform="translate(14 10)"><circle cx="30" cy="30" r="28" fill="none" stroke="#FFFFFF" stroke-width="3"/><path d="M30 8 L35 25 L52 30 L35 35 L30 52 L25 35 L8 30 L25 25 Z" fill="#F2A93B"/></g><text x="86" y="38" font-family="Avenir Next, Helvetica Neue, Arial, sans-serif" font-size="26" font-weight="700" fill="#FFFFFF">Northstar</text><text x="86" y="62" font-family="Avenir Next, Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="600" letter-spacing="3" fill="#D5DCEA">LABS</text></svg>`;
const toDataUrl = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

const PALETTE_V3 = [
    { Name: 'Primary', Value: '#1747A6', Usage: 'Buttons, links and key highlights' },
    { Name: 'Accent', Value: '#F2A93B', Usage: 'Badges, countdowns and secondary CTAs' },
    { Name: 'Background', Value: '#FFFFFF', Usage: 'Page canvas' },
    { Name: 'Surface', Value: '#F2F5FB', Usage: 'Cards, agenda panels and form wells' },
    { Name: 'Text', Value: '#0E1A33', Usage: 'Headings and body copy' },
    { Name: 'Muted', Value: '#4A5671', Usage: 'Captions and helper text' },
    { Name: 'Border', Value: '#D5DCEA', Usage: 'Dividers and card outlines' },
];
const TYPOGRAPHY_V3 = [
    { Role: 'Display', FontFamily: 'Avenir Next', Weight: 700 },
    { Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700 },
    { Role: 'Subhead', FontFamily: 'Avenir Next', Weight: 600 },
    { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400 },
    { Role: 'Caption', FontFamily: 'Helvetica Neue', Weight: 400 },
];
const NEVER_INVENT = [
    'Speaker names, titles or affiliations not on the confirmed agenda',
    'Ticket prices, discounts or registration deadlines',
    'Continuing-education credits or certification claims',
    'Attendance, member or customer counts',
    'Sponsor or partner endorsements and quotes',
];
const GENERATION_POLICY = { AllowGeneratedImages: true, AllowGeneratedVideo: true, AllowSyntheticPeople: false, MaxGenerationCostPerRun: 4.0, AvoidSubjects: ['Competitor logos', 'Real attendee likenesses'] };
const EDITORIAL_VOICE = {
    ToneTraits: ['Curious', 'Precise', 'Welcoming'],
    VoiceDescription: 'Plain-spoken and practical: we explain what attendees will learn and do, never hype.',
    KeyMessagingPillars: ['Practical sessions you can use on Monday', 'Peer learning across the community'],
    TargetAudience: 'Program leaders and practitioners at member organizations',
    ReadingLevel: 'Grade 9',
    BannedPhrases: ['once-in-a-lifetime', 'world-class', 'game-changing'],
};
const WEB_TOKENS = { BorderRadiusPx: 10, ButtonStyle: 'pill', Density: 'comfortable' };

/** Every deterministic ID, static row and parameter of the world (pure data — no DB access). */
export const WEB_STUDIO_WORLD = Object.freeze({
    demoDomain: WEB_STUDIO_DEMO_DOMAIN,
    applicationID: WEB_STUDIO_APPLICATION_ID,
    /** Same persona + IDs as `MARKETING_CORE_WORLD` so both seeds describe one world. */
    owner: { ID: 'A8200000-0000-4000-8000-000000000001', Name: 'Elena Vance', FirstName: 'Elena', LastName: 'Vance', Title: 'Director of Events', Email: `elena.vance@${WEB_STUDIO_DEMO_DOMAIN}` },
    brand: { ID: 'A8300000-0000-4000-8000-000000000001', Name: 'Northstar Labs', Slug: 'northstar-labs', Status: 'Active', WebsiteURL: `https://www.${WEB_STUDIO_DEMO_DOMAIN}` },
    brandKit: {
        ID: id('brand-kit'), Name: 'Northstar Labs Brand Kit', Status: 'Active',
        Description: 'Summit 2027 identity: deep navy + amber, Avenir Next headings, pill buttons.',
        Style: { Palette: PALETTE_V3, Typography: TYPOGRAPHY_V3, ImageryStyle: 'Bright documentary photography of hands-on workshops; no staged stock smiles.' },
        NeverInvent: NEVER_INVENT,
        GenerationPolicy: GENERATION_POLICY,
        Configuration: { EditorialVoice: EDITORIAL_VOICE, WebTokens: WEB_TOKENS },
    },
    brandKitVersions: [
        { ID: id('brand-kit-version-1'), VersionNumber: 1, Status: 'Superseded', DaysAgo: 120, ChangeSummary: 'Initial Northstar palette and logo set' },
        { ID: id('brand-kit-version-2'), VersionNumber: 2, Status: 'Superseded', DaysAgo: 64, ChangeSummary: 'Accessible muted text and Helvetica Neue body copy' },
        { ID: id('brand-kit-version-3'), VersionNumber: 3, Status: 'Published', DaysAgo: 31, ChangeSummary: 'Summit 2027 palette, typography & pill web tokens' },
    ],
    storageProvider: { ID: id('file-storage-provider'), Name: 'Local File Storage', ServerDriverKey: 'Local Storage', ClientDriverKey: 'Local Storage' },
    files: [
        { ID: id('file-primary-logo'), Name: 'northstar-primary-logo.svg', ProviderKey: 'web-studio/northstar-primary-logo.svg' },
        { ID: id('file-light-logo'), Name: 'northstar-light-logo.svg', ProviderKey: 'web-studio/northstar-light-logo.svg' },
    ],
    brandKitAssets: [
        { ID: id('asset-primary-logo'), FileKey: 'file-primary-logo', Name: 'Northstar Primary Logo', AssetType: 'Logo', IsPrimary: true, IsGenerationReference: true, Sequence: 1, Usage: 'Default mark on light backgrounds', Configuration: { ColorScheme: 'light', AltText: 'Northstar Labs primary logo', Dimensions: { Width: 320, Height: 80 }, PublicURL: toDataUrl(PRIMARY_LOGO_SVG) } },
        { ID: id('asset-light-logo'), FileKey: 'file-light-logo', Name: 'Northstar Light Logo', AssetType: 'Logo', IsPrimary: false, IsGenerationReference: true, Sequence: 2, Usage: 'Reversed mark for dark heroes and footers', Configuration: { ColorScheme: 'dark', AltText: 'Northstar Labs light logo', Dimensions: { Width: 320, Height: 80 }, PublicURL: toDataUrl(LIGHT_LOGO_SVG) } },
    ],
    domain: { ID: id('page-domain'), Hostname: `summit.${WEB_STUDIO_DEMO_DOMAIN}`, Status: 'Verified', SSLMode: 'Reverse Proxy', VerificationToken: 'mj-verify-northstar-summit-2027' },
    splitTest: {
        ID: id('split-test'), Name: 'Summit 2027 Hero CTA', Slug: 'summit-2027-hero-cta', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling', Status: 'Running',
        Description: 'Hero call-to-action copy on the Summit 2027 landing page.', MinSampleSizePerVariant: 1000, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedDaysAgo: 28,
    },
    variants: [
        { ID: id('variant-a'), VariantKey: 'A', Name: 'Reserve your seat', IsControl: true, TrafficWeight: 34, ConversionRate: 0.092 },
        { ID: id('variant-b'), VariantKey: 'B', Name: 'Save my early-bird seat', IsControl: false, TrafficWeight: 66, ConversionRate: 0.131 },
    ],
    goals: [
        { ID: id('goal-form-submit'), Name: 'Form Submit', GoalRole: 'Primary', Direction: 'Maximize', GuardrailKillThreshold: null, Configuration: { EventType: 'Form Submit', Channel: 'Web' } },
        { ID: id('goal-bounce'), Name: 'Bounce rate', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.65, Configuration: { EventType: 'Custom', Channel: 'Web', Custom: { EventName: 'bounce' } } },
        { ID: id('goal-checkout-errors'), Name: 'Checkout errors', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.02, Configuration: { EventType: 'Custom', Channel: 'Product', Custom: { EventName: 'checkout-error' } } },
    ],
    pages: [
        { Key: 'landing', Name: 'Summit 2027 Landing', Slug: 'summit-2027', OnDomain: true, Parent: null, Status: 'Published', PageKind: 'Landing', PageGoal: 'Form Submit', PinKit: true, SplitTest: true },
        { Key: 'agenda', Name: 'Summit 2027 Agenda', Slug: 'agenda-2027', OnDomain: true, Parent: null, Status: 'Published', PageKind: 'Event', PageGoal: 'CTA Click', PinKit: true, SplitTest: false },
        { Key: 'speak', Name: 'Call for Speakers', Slug: 'speak', OnDomain: true, Parent: 'landing', Status: 'Draft', PageKind: 'Conversion', PageGoal: 'Form Submit', PinKit: true, SplitTest: false },
        { Key: 'renew', Name: 'Member Renewal 2027', Slug: 'renew', OnDomain: false, Parent: null, Status: 'Published', PageKind: 'Conversion', PageGoal: 'Checkout Complete', PinKit: true, SplitTest: false },
        { Key: 'webinars', Name: 'Spring Webinar Series', Slug: 'webinars-spring', OnDomain: false, Parent: null, Status: 'Paused', PageKind: 'Event', PageGoal: 'Form Submit', PinKit: true, SplitTest: false },
        { Key: 'partners', Name: 'Partner Directory', Slug: 'partners', OnDomain: false, Parent: null, Status: 'Draft', PageKind: 'Content', PageGoal: 'CTA Click', PinKit: false, SplitTest: false },
        { Key: 'report', Name: 'Annual Report 2026', Slug: 'report-2026', OnDomain: false, Parent: null, Status: 'Archived', PageKind: 'Content', PageGoal: 'Custom', PinKit: false, SplitTest: false },
    ],
    namedVisitors: [
        { Key: 'elena', FullName: 'Elena Vance', IdentityConfidence: 'Verified', ResolutionSource: 'Login', LinkToOwner: true, UTMSource: 'newsletter', UTMMedium: 'email' },
        { Key: 'marcus', FullName: 'Marcus Hale', IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', UTMSource: 'linkedin', UTMMedium: 'social' },
        { Key: 'priya', FullName: 'Priya Raman', IdentityConfidence: 'Verified', ResolutionSource: 'Magic Link', UTMSource: 'newsletter', UTMMedium: 'email' },
        { Key: 'theo', FullName: 'Theo Brandt', IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', UTMSource: 'search', UTMMedium: 'cpc' },
        { Key: 'ana', FullName: 'Ana Ruiz', IdentityConfidence: 'Verified', ResolutionSource: 'Checkout', UTMSource: 'partner', UTMMedium: 'referral' },
    ],
    /** Anonymous, consented showcase visitors (the last one is a crawler whose hits are machine traffic). */
    anonymousShowcaseCount: 6,
    /** Synthetic assigned traffic on the landing page over the 28-day test. */
    trafficVisitorCount: 1100,
    /** Visitors with no tracking consent (never assigned, no events). */
    unconsentedVisitors: { Unknown: 18, Denied: 7 },
    rngSeed: 20270302,
});

/** Number of rows the seed writes per table (for logs and assertions). */
export function CountWebStudioWorldPlan() {
    const w = WEB_STUDIO_WORLD;
    const unconsented = w.unconsentedVisitors.Unknown + w.unconsentedVisitors.Denied;
    return {
        Pages: w.pages.length,
        BrandKitVersions: w.brandKitVersions.length,
        BrandKitAssets: w.brandKitAssets.length,
        SplitTestVariants: w.variants.length,
        SplitTestGoals: w.goals.length,
        Visitors: w.namedVisitors.length + w.anonymousShowcaseCount + w.trafficVisitorCount + unconsented,
    };
}

// ── Page specs ───────────────────────────────────────────────────────────────────────────────

/** The rich 7-block landing spec (version 3+), with a Variant B hero override. */
export function BuildSummitLandingSpec(versionNumber) {
    const headline = versionNumber >= 3 ? 'Build what is next, together' : 'Northstar Summit 2027';
    return {
        SchemaVersion: 1,
        Layout: 'landing',
        Blocks: [
            { ID: 'nav', Type: 'nav', Props: { BrandName: 'Northstar Labs', Links: [{ Label: 'Agenda', Href: 'agenda-2027' }, { Label: 'Register', Href: '#mjp-block-register' }], CtaLabel: 'Register', CtaHref: '#mjp-block-register' } },
            { ID: 'hero', Type: 'hero', Props: { Eyebrow: 'Northstar Summit 2027', Headline: headline, Subheadline: 'Three days of hands-on workshops, field visits and peer roundtables for program leaders.', CtaLabel: 'Reserve your seat', CtaHref: '#mjp-block-register', SecondaryCtaLabel: 'See the agenda', SecondaryCtaHref: 'agenda-2027' } },
            { ID: 'register', Type: 'form-embed', Props: { Headline: 'Register your interest', FormKey: 'pk_northstar_summit_2027_registration', FallbackText: 'Loading the registration form…' } },
            { ID: 'stats', Type: 'stats', Props: { Headline: 'The summit at a glance', Items: [{ Value: '3', Label: 'Days' }, { Value: '4', Label: 'Learning tracks' }, { Value: '1', Label: 'City' }] } },
            { ID: 'countdown', Type: 'custom-island', Props: { Component: 'x-countdown', Height: 160, FallbackText: 'Doors open soon.', Config: { Label: 'Doors open in' } } },
            { ID: 'checkout', Type: 'checkout-embed', Props: { Headline: 'Already registered? Add a workshop', CheckoutKey: 'pk_northstar_summit_2027_workshops' } },
            { ID: 'footer', Type: 'footer', Props: { Text: 'Practical sessions you can use on Monday.', LegalName: 'Northstar Labs (demo)', Links: [{ Label: 'Summit Home', Href: 'summit-2027' }, { Label: 'Agenda', Href: 'agenda-2027' }] } },
        ],
        VariantOverrides: {
            B: { BlockPropOverrides: { hero: { CtaLabel: 'Save my early-bird seat' } } },
        },
    };
}

/** A compact published spec for the other pages. */
function buildSimpleSpec(page) {
    return {
        SchemaVersion: 1,
        Blocks: [
            { ID: 'nav', Type: 'nav', Props: { BrandName: 'Northstar Labs', Links: [{ Label: 'Summit 2027', Href: 'summit-2027' }] } },
            { ID: 'hero', Type: 'hero', Props: { Headline: page.Name, Subheadline: 'Northstar Labs · synthetic demo content', CtaLabel: 'Learn more', CtaHref: '#mjp-block-body' } },
            { ID: 'body', Type: 'rich-text', Props: { Markdown: `## ${page.Name}\n\nThis page is part of the **Web Studio demo world**. Everything here is synthetic.` } },
            { ID: 'footer', Type: 'footer', Props: { Text: 'Northstar Labs (demo)', LegalName: 'Northstar Labs (demo)' } },
        ],
    };
}

/** Page versions per page: [VersionNumber, Status, DaysAgo]. */
const PAGE_VERSION_PLAN = {
    landing: [[1, 'Superseded', 45], [2, 'Superseded', 34], [3, 'Published', 29], [4, 'Draft', 1]],
    agenda: [[1, 'Published', 30]],
    speak: [[1, 'Draft', 3]],
    renew: [[1, 'Superseded', 90], [2, 'Published', 40]],
    webinars: [[1, 'Published', 75]],
    partners: [[1, 'Draft', 12]],
    report: [[1, 'Archived', 200]],
};

// ── Snapshot statistics (Beta-Binomial, seeded; mirrors the server StatisticsEngine) ─────────

function sampleGamma(shape, rand) {
    if (shape < 1) return sampleGamma(shape + 1, rand) * Math.pow(rand(), 1 / shape);
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
        let x;
        let v;
        do {
            x = Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
            v = 1 + c * x;
        } while (v <= 0);
        v = v * v * v;
        const u = rand();
        if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
}

function erfc(x) {
    const z = Math.abs(x);
    const t = 1 / (1 + 0.5 * z);
    const poly = -1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
    const ans = t * Math.exp(-z * z + poly);
    return x >= 0 ? ans : 2 - ans;
}

const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Per-arm statistics for one goal: { [variantKey]: { Rate, PBest, PValue, Low, High } }. */
export function ComputeArmStatistics(arms, direction, seed) {
    const rand = seededRandom(seed);
    const draws = arms.map((a) => {
        const alpha = 1 + a.Conversions;
        const beta = 1 + Math.max(0, a.Exposed - a.Conversions);
        return Array.from({ length: SNAPSHOT_MONTE_CARLO_SAMPLES }, () => {
            const g1 = sampleGamma(alpha, rand);
            const g2 = sampleGamma(beta, rand);
            return g1 / (g1 + g2);
        });
    });
    const wins = arms.map(() => 0);
    for (let s = 0; s < SNAPSHOT_MONTE_CARLO_SAMPLES; s++) {
        let best = 0;
        for (let i = 1; i < arms.length; i++) if (direction === 'Minimize' ? draws[i][s] < draws[best][s] : draws[i][s] > draws[best][s]) best = i;
        wins[best]++;
    }
    const control = arms.find((a) => a.IsControl) ?? arms[0];
    const result = {};
    arms.forEach((a, i) => {
        const sorted = [...draws[i]].sort((x, y) => x - y);
        const n = sorted.length - 1;
        let pValue = null;
        if (a !== control && a.Exposed > 0 && control.Exposed > 0) {
            const pooled = (a.Conversions + control.Conversions) / (a.Exposed + control.Exposed);
            const variance = pooled * (1 - pooled) * (1 / a.Exposed + 1 / control.Exposed);
            pValue = variance > 0 ? round6(erfc(Math.abs(a.Conversions / a.Exposed - control.Conversions / control.Exposed) / Math.sqrt(variance) / Math.SQRT2)) : 1;
        }
        result[a.Key] = { Rate: a.Exposed > 0 ? round6(a.Conversions / a.Exposed) : 0, PBest: round6(wins[i] / SNAPSHOT_MONTE_CARLO_SAMPLES), PValue: pValue, Low: round6(sorted[Math.floor(0.025 * n)]), High: round6(sorted[Math.ceil(0.975 * n)]) };
    });
    return result;
}

// ── Synthetic traffic (pure, deterministic given `now`) ──────────────────────────────────────

const UTM_MIX = [
    { UTMSource: 'newsletter', UTMMedium: 'email', ReferrerHost: `mail.${WEB_STUDIO_DEMO_DOMAIN}`, Weight: 0.38 },
    { UTMSource: 'linkedin', UTMMedium: 'social', ReferrerHost: 'social.example', Weight: 0.27 },
    { UTMSource: 'search', UTMMedium: 'cpc', ReferrerHost: 'search.example', Weight: 0.21 },
    { UTMSource: 'partner', UTMMedium: 'referral', ReferrerHost: `partners.${WEB_STUDIO_DEMO_DOMAIN}`, Weight: 0.14 },
];

function pickUtm(r) {
    let acc = 0;
    for (const u of UTM_MIX) {
        acc += u.Weight;
        if (r < acc) return u;
    }
    return UTM_MIX[UTM_MIX.length - 1];
}

/**
 * Generates visitors, assignments and engagement events for the split test, relative to `now`.
 * `ids` supplies resolved database IDs (`variantA`, `variantB`, `test`, `landingPage`,
 * `agendaPage`, `pagesEntity`, `owner`). Returns plain rows keyed by table.
 */
export function BuildTraffic(now, ids) {
    const w = WEB_STUDIO_WORLD;
    const rand = seededRandom(w.rngSeed);
    const start = now - w.splitTest.StartedDaysAgo * DAY_MS;
    const roster = buildRoster(w);
    const ctx = { now, start, ids, rosterLength: roster.length, visitors: [], assignments: [], events: [] };
    roster.forEach((person, index) => addPerson(ctx, person, index, rand));
    addUnconsentedVisitors(ctx, w);
    return { Visitors: ctx.visitors, Assignments: ctx.assignments, Events: ctx.events };
}

/** Everyone who is assigned: traffic first (older), then the showcase visitors (most recent activity). */
function buildRoster(w) {
    const roster = [];
    for (let i = 0; i < w.trafficVisitorCount; i++) roster.push({ Key: `traffic-${i}`, Kind: 'traffic' });
    for (let i = 0; i < w.anonymousShowcaseCount; i++) roster.push({ Key: `anon-${i + 1}`, Kind: i === w.anonymousShowcaseCount - 1 ? 'crawler' : 'showcase' });
    for (const n of w.namedVisitors) roster.push({ Key: n.Key, Kind: 'named', Named: n });
    return roster;
}

function addPerson(ctx, person, index, rand) {
    const isShowcase = person.Kind !== 'traffic';
    // Showcase + named visitors are the newest activity (named last → newest); traffic ends 4h ago.
    const rank = ctx.rosterLength - 1 - index;
    const assignedAt = isShowcase ? ctx.now - (12 + rank * 9) * MINUTE_MS : ctx.start + Math.pow(rand(), 0.85) * (ctx.now - ctx.start - 4 * 60 * MINUTE_MS);
    const arm = rand() < 0.34 ? 0 : 1;
    const utm = person.Named ? (UTM_MIX.find((u) => u.UTMSource === person.Named.UTMSource) ?? UTM_MIX[0]) : pickUtm(rand());
    const visitorID = id(`visitor:${person.Key}`);
    ctx.visitors.push(buildVisitorRow(ctx, person, visitorID, assignedAt, utm));
    if (person.Kind === 'crawler') {
        addCrawlerEvents(ctx, visitorID, assignedAt, arm);
        return;
    }
    const exposed = person.Named || person.Kind === 'showcase' ? true : rand() < 0.93;
    const firstExposedAt = exposed ? assignedAt + (2 + rand() * 20) * 1000 : null;
    ctx.assignments.push({
        ID: id(`assignment:${person.Key}`), SplitTestID: ctx.ids.test, SplitTestVariantID: arm === 0 ? ctx.ids.variantA : ctx.ids.variantB, SubjectKind: 'Visitor', VisitorID: visitorID,
        SubjectKey: `visitor:${visitorID.toLowerCase()}`, AssignmentSource: 'Bandit', AssignedAt: new Date(assignedAt), FirstExposedAt: firstExposedAt ? new Date(firstExposedAt) : null,
        LastExposedAt: firstExposedAt ? new Date(firstExposedAt) : null, ExposureCount: exposed ? 1 + Math.floor(rand() * 3) : 0,
    });
    addVisitEvents(ctx, { person, visitorID, assignedAt, firstExposedAt, arm, utm, rand });
}

function buildVisitorRow(ctx, person, visitorID, assignedAt, utm) {
    const named = person.Named;
    const landingURL = `https://${WEB_STUDIO_WORLD.domain.Hostname}/summit-2027?utm_source=${utm.UTMSource}&utm_medium=${utm.UTMMedium}&utm_campaign=summit-2027`;
    const touch = { CapturedAt: new Date(assignedAt).toISOString(), PageURL: landingURL, ReferrerHost: utm.ReferrerHost, UTMSource: utm.UTMSource, UTMMedium: utm.UTMMedium, UTMCampaign: 'summit-2027' };
    const lastTouch = { ...touch, CapturedAt: new Date(Math.min(ctx.now - MINUTE_MS, assignedAt + DAY_MS)).toISOString(), PageURL: `https://${WEB_STUDIO_WORLD.domain.Hostname}/agenda-2027` };
    const email = named ? `${named.FullName.toLowerCase().replace(/\s+/g, '.')}@${WEB_STUDIO_DEMO_DOMAIN}` : null;
    return {
        ID: visitorID, VisitorKeyHash: visitorKeyHash(person.Key),
        PrincipalEntityID: named?.LinkToOwner ? ctx.ids.usersEntity : null, PrincipalRecordID: named?.LinkToOwner ? ctx.ids.owner : null,
        IdentityConfidence: named ? named.IdentityConfidence : 'Anonymous', ResolutionSource: named ? named.ResolutionSource : null,
        ResolvedAt: named ? new Date(assignedAt + 10 * MINUTE_MS) : null,
        EnrichmentProfile: named ? JSON.stringify({ Provider: 'Northstar Demo Enrichment', MatchedAt: new Date(assignedAt + 10 * MINUTE_MS).toISOString(), Confidence: 0.92, FullName: named.FullName, Email: email, CompanyName: 'Synthetic Member Org', CompanyDomain: WEB_STUDIO_DEMO_DOMAIN }) : null,
        TrackingConsentState: 'Granted', FirstTouchAttribution: JSON.stringify(touch), LastTouchAttribution: JSON.stringify(lastTouch),
        Configuration: JSON.stringify({ ConsentCategories: { Analytics: true, Marketing: true }, Locale: 'en-US', Timezone: 'America/Chicago' }),
        FirstSeenAt: new Date(assignedAt), LastSeenAt: new Date(Math.min(ctx.now - MINUTE_MS, assignedAt + DAY_MS)), IsErased: false,
    };
}

/** One event row (all synthetic). */
function eventRow(ctx, key, fields) {
    return {
        ID: id(`event:${key}`), VisitorID: null, PrincipalEntityID: null, PrincipalRecordID: null, EventType: 'Page View', Channel: 'Web', SourceEntityID: null, SourceRecordID: null,
        SplitTestID: null, SplitTestVariantID: null, CampaignCode: 'summit-2027', UTMSource: null, UTMMedium: null, UTMCampaign: null, ReferrerHost: null, PageURL: null,
        SessionID: null, IsMachineEvent: false, Properties: null, OccurredAt: null, ...fields,
    };
}

function addVisitEvents(ctx, v) {
    const { person, visitorID, assignedAt, firstExposedAt, arm, utm, rand } = v;
    const variantID = arm === 0 ? ctx.ids.variantA : ctx.ids.variantB;
    const session = `ws-session-${person.Key}`;
    const landing = { SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.landingPage, PageURL: `https://${WEB_STUDIO_WORLD.domain.Hostname}/summit-2027`, SessionID: session, UTMSource: utm.UTMSource, UTMMedium: utm.UTMMedium, UTMCampaign: 'summit-2027', ReferrerHost: utm.ReferrerHost, VisitorID: visitorID, SplitTestID: ctx.ids.test, SplitTestVariantID: variantID };
    const principal = person.Named?.LinkToOwner ? { PrincipalEntityID: ctx.ids.usersEntity, PrincipalRecordID: ctx.ids.owner } : {};
    const at = (ms) => new Date(Math.min(ctx.now - 30 * 1000, ms));
    // Showcase visitors are recent, so their visit unfolds over minutes instead of hours.
    const pace = person.Kind === 'traffic' ? 1 : 0.12;
    ctx.events.push(eventRow(ctx, `${person.Key}:view`, { ...landing, ...principal, EventType: 'Page View', OccurredAt: at(assignedAt) }));
    if (firstExposedAt == null) return;
    ctx.events.push(eventRow(ctx, `${person.Key}:expose`, { ...landing, ...principal, EventType: 'Split Test Expose', OccurredAt: at(firstExposedAt) }));
    const willConvert = person.Named ? person.Named.Key !== 'theo' : rand() < WEB_STUDIO_WORLD.variants[arm].ConversionRate;
    if (willConvert) {
        const submitAt = firstExposedAt + (3 + rand() * 40) * pace * MINUTE_MS;
        ctx.events.push(eventRow(ctx, `${person.Key}:form-start`, { ...landing, ...principal, EventType: 'Form Start', OccurredAt: at(submitAt - 2 * pace * MINUTE_MS) }));
        ctx.events.push(eventRow(ctx, `${person.Key}:form-submit`, { ...landing, ...principal, EventType: 'Form Submit', Properties: JSON.stringify({ FormKey: 'pk_northstar_summit_2027_registration' }), OccurredAt: at(submitAt) }));
        addCheckoutEvents(ctx, person, landing, principal, submitAt, rand, at, pace);
    } else if (rand() < 0.44) {
        ctx.events.push(eventRow(ctx, `${person.Key}:bounce`, { ...landing, ...principal, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'bounce', DwellSeconds: Math.round(3 + rand() * 9) }), OccurredAt: at(firstExposedAt + 9 * 1000) }));
    }
    if (rand() < 0.35 || person.Kind !== 'traffic') {
        ctx.events.push(eventRow(ctx, `${person.Key}:agenda`, { VisitorID: visitorID, ...principal, EventType: 'Page View', SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.agendaPage, PageURL: `https://${WEB_STUDIO_WORLD.domain.Hostname}/agenda-2027`, SessionID: session, OccurredAt: at(firstExposedAt + (5 + rand() * 50) * pace * MINUTE_MS) }));
    }
}

/** A third of registrants add a workshop; ~6% of those checkouts log an error (Product channel). */
function addCheckoutEvents(ctx, person, landing, principal, submitAt, rand, at, pace) {
    if (rand() >= 0.34 && person.Named?.Key !== 'ana') return;
    const checkout = { ...landing, ...principal, Channel: 'Product' };
    ctx.events.push(eventRow(ctx, `${person.Key}:checkout-start`, { ...checkout, EventType: 'Checkout Start', OccurredAt: at(submitAt + 4 * pace * MINUTE_MS) }));
    if (rand() < 0.06) {
        ctx.events.push(eventRow(ctx, `${person.Key}:checkout-error`, { ...checkout, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'checkout-error', Code: 'card_declined' }), OccurredAt: at(submitAt + 6 * pace * MINUTE_MS) }));
        return;
    }
    ctx.events.push(eventRow(ctx, `${person.Key}:checkout-complete`, { ...checkout, EventType: 'Checkout Complete', Properties: JSON.stringify({ Item: 'Workshop add-on' }), OccurredAt: at(submitAt + 7 * pace * MINUTE_MS) }));
}

/** The crawler: two machine-classified hits (a page view and an exposure) that every statistic excludes. */
function addCrawlerEvents(ctx, visitorID, seenAt, arm) {
    const base = { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.landingPage, PageURL: `https://${WEB_STUDIO_WORLD.domain.Hostname}/summit-2027`, IsMachineEvent: true, SessionID: 'ws-session-crawler', Properties: JSON.stringify({ UserAgentClass: 'crawler' }) };
    ctx.events.push(eventRow(ctx, 'crawler:view', { ...base, EventType: 'Page View', OccurredAt: new Date(seenAt) }));
    ctx.events.push(eventRow(ctx, 'crawler:expose', { ...base, EventType: 'Split Test Expose', SplitTestID: ctx.ids.test, SplitTestVariantID: arm === 0 ? ctx.ids.variantA : ctx.ids.variantB, OccurredAt: new Date(seenAt + 2000) }));
}

function addUnconsentedVisitors(ctx, w) {
    for (const [state, count] of Object.entries(w.unconsentedVisitors)) {
        for (let i = 0; i < count; i++) {
            const key = `unconsented-${state.toLowerCase()}-${i}`;
            const seen = new Date(ctx.now - (1 + i) * 0.9 * DAY_MS);
            ctx.visitors.push({
                ID: id(`visitor:${key}`), VisitorKeyHash: visitorKeyHash(key), PrincipalEntityID: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', ResolutionSource: null, ResolvedAt: null,
                EnrichmentProfile: null, TrackingConsentState: state, FirstTouchAttribution: null, LastTouchAttribution: null, Configuration: null, FirstSeenAt: seen, LastSeenAt: seen, IsErased: false,
            });
        }
    }
}

/** Live counts per goal × arm from generated traffic, using the server engine's matching rules. */
export function CountGoalOutcomes(traffic, ids) {
    const exposedByVisitor = new Map();
    for (const a of traffic.Assignments) if (a.FirstExposedAt) exposedByVisitor.set(a.VisitorID, a);
    const arms = WEB_STUDIO_WORLD.variants.map((v, i) => ({ Key: v.VariantKey, IsControl: v.IsControl, VariantID: i === 0 ? ids.variantA : ids.variantB }));
    const counts = {};
    for (const goal of WEB_STUDIO_WORLD.goals) {
        counts[goal.Name] = arms.map((arm) => {
            const assigned = traffic.Assignments.filter((a) => a.SplitTestVariantID === arm.VariantID);
            const exposed = assigned.filter((a) => a.FirstExposedAt);
            const converted = new Set(traffic.Events.filter((e) => !e.IsMachineEvent && e.SplitTestVariantID === arm.VariantID && e.EventType === goal.Configuration.EventType && e.Channel === goal.Configuration.Channel && exposedByVisitor.has(e.VisitorID)).map((e) => e.VisitorID));
            return { ...arm, Assigned: assigned.length, Exposed: exposed.length, Conversions: converted.size };
        });
    }
    return counts;
}

// ── Database access (CLI path only) ──────────────────────────────────────────────────────────

/** Minimal `.env` reader (handles quotes + CRLF); never overrides variables already set. */
function loadRootEnv() {
    const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
    let text = '';
    try {
        text = readFileSync(envPath, 'utf8');
    } catch {
        return;
    }
    for (const raw of text.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
        if (!m || m[1] in process.env) continue;
        let value = m[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
        process.env[m[1]] = value;
    }
}

/**
 * Connects a `SQLServerDataProvider`. The provider packages are loaded lazily (dynamic import) so
 * importing this module for its pure world data never requires the built database stack.
 */
async function connect() {
    loadRootEnv();
    const require = createRequire(import.meta.url);
    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const { SQLServerDataProvider, SQLServerProviderConfigData } = await import('../../SQLServerDataProvider/dist/index.js');
    const database = process.env.DB_DATABASE ?? '';
    if (!database) throw new Error('DB_DATABASE is not set (repo-root .env).');
    const schema = process.env.MJ_CORE_SCHEMA ?? '__mj';
    const pool = await new mssql.ConnectionPool({
        server: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 1433), database,
        user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, options: { encrypt: false, trustServerCertificate: true }, requestTimeout: 120_000,
    }).connect();
    const provider = new SQLServerDataProvider();
    await provider.Config(new SQLServerProviderConfigData(pool, schema, 0, undefined, undefined, false));
    const q = (name) => `[${name.replace(/]/g, ']]')}]`;
    return {
        database, schema, provider,
        table: (name) => `${q(schema)}.${q(name)}`,
        quote: q,
        exec: (sql, params) => provider.ExecuteSQL(sql, params ?? null, { description: 'web-studio-seed', isMutation: true }),
        close: () => pool.close(),
    };
}

/**
 * Parameterized `MERGE` upsert of `rows` into `table`, matching on `key` columns. Matched rows are
 * updated (key and `ID` columns excluded); new rows are inserted with their deterministic ID.
 */
async function upsert(db, table, rows, key = ['ID']) {
    if (rows.length === 0) return;
    const cols = Object.keys(rows[0]);
    const batch = Math.max(1, Math.floor(MAX_PARAMS_PER_STATEMENT / cols.length));
    const updatable = cols.filter((c) => c !== 'ID' && !key.includes(c));
    for (let i = 0; i < rows.length; i += batch) {
        const params = {};
        const values = rows.slice(i, i + batch).map((row, r) => `(${cols.map((c, k) => {
            params[`r${r}c${k}`] = toSqlValue(row[c]);
            return `@r${r}c${k}`;
        }).join(', ')})`);
        const set = updatable.length ? `WHEN MATCHED THEN UPDATE SET ${updatable.map((c) => `t.${db.quote(c)} = s.${db.quote(c)}`).join(', ')}` : '';
        await db.exec(
            `MERGE ${db.table(table)} WITH (HOLDLOCK) AS t USING (VALUES ${values.join(', ')}) AS s (${cols.map(db.quote).join(', ')})
             ON ${key.map((k) => `t.${db.quote(k)} = s.${db.quote(k)}`).join(' AND ')}
             ${set}
             WHEN NOT MATCHED THEN INSERT (${cols.map(db.quote).join(', ')}) VALUES (${cols.map((c) => `s.${db.quote(c)}`).join(', ')});`,
            params,
        );
    }
}

function toSqlValue(value) {
    if (value === undefined) return null;
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
    return value;
}

async function scalar(db, sql, params) {
    const rows = await db.exec(sql, params);
    const first = Array.isArray(rows) ? rows[0] : null;
    return first ? Object.values(first)[0] ?? null : null;
}

/** Returns the deterministic ID when vacant or owned by this seed; throws if a foreign row owns the natural key. */
async function adoptID(db, table, where, params, expectedID) {
    const existing = await scalar(db, `SELECT TOP 1 ID FROM ${db.table(table)} WHERE ${where}`, params);
    if (existing != null && String(existing).trim().toLowerCase() !== expectedID.trim().toLowerCase()) {
        throw new Error(`Refusing to overwrite non-seed ${table} row '${existing}' matching (${where}). Run the Web Studio seed against an isolated database.`);
    }
    return expectedID;
}

async function entityID(db, name) {
    const found = await scalar(db, `SELECT ID FROM ${db.table('Entity')} WHERE Name = @name`, { name });
    if (!found) throw new Error(`Entity '${name}' was not found — is the database migrated?`);
    return found;
}

// ── Seed stages ──────────────────────────────────────────────────────────────────────────────

async function seedOwner(db) {
    const w = WEB_STUDIO_WORLD;
    const ownerID = await adoptID(db, 'User', 'Email = @email', { email: w.owner.Email }, w.owner.ID);
    await upsert(db, 'User', [{ ID: ownerID, Name: w.owner.Name, FirstName: w.owner.FirstName, LastName: w.owner.LastName, Title: w.owner.Title, Email: w.owner.Email, Type: 'Owner', IsActive: true, LinkedRecordType: 'None' }]);
    for (const roleName of ['UI', 'Developer', 'Integration']) {
        const roleID = await scalar(db, `SELECT TOP 1 ID FROM ${db.table('Role')} WHERE Name = @r`, { r: roleName });
        if (roleID) {
            const urID = await adoptID(db, 'UserRole', 'UserID = @u AND RoleID = @r', { u: ownerID, r: roleID }, id(`user-role:${roleName}`));
            await upsert(db, 'UserRole', [{ ID: urID, UserID: ownerID, RoleID: roleID }]);
        }
    }
    const appExists = await scalar(db, `SELECT COUNT(*) FROM ${db.table('Application')} WHERE ID = @id`, { id: w.applicationID });
    if (!appExists) {
        console.warn("  ! 'Web Studio' application row is missing — run `mj sync push` for metadata/applications first. Skipping MJ: User Applications.");
        return ownerID;
    }
    const uaID = await adoptID(db, 'UserApplication', 'UserID = @u AND ApplicationID = @a', { u: ownerID, a: w.applicationID }, id('user-application'));
    await upsert(db, 'UserApplication', [{ ID: uaID, UserID: ownerID, ApplicationID: w.applicationID, Sequence: 0, IsActive: true }]);
    return ownerID;
}

async function seedBrandAndKit(db, now) {
    const w = WEB_STUDIO_WORLD;
    const brandID = await adoptID(db, 'Brand', 'Slug = @slug', { slug: w.brand.Slug }, w.brand.ID);
    await upsert(db, 'Brand', [{ ID: brandID, Name: w.brand.Name, Slug: w.brand.Slug, Description: 'Synthetic demo brand for the Web Studio world.', WebsiteURL: w.brand.WebsiteURL, Status: w.brand.Status }]);
    const k = w.brandKit;
    const kitID = await adoptID(db, 'BrandKit', 'BrandID = @b AND Name = @n', { b: brandID, n: k.Name }, k.ID);
    const otherDefault = await scalar(db, `SELECT COUNT(*) FROM ${db.table('BrandKit')} WHERE IsDefault = 1 AND ID <> @id`, { id: kitID });
    await upsert(db, 'BrandKit', [{ ID: kitID, Name: k.Name, Description: k.Description, IsDefault: !otherDefault, Status: k.Status, Style: k.Style, GenerationPolicy: k.GenerationPolicy, NeverInvent: k.NeverInvent, BrandID: brandID, Configuration: k.Configuration }]);
    const versionIDs = await seedKitVersions(db, kitID, now);
    await db.exec(`UPDATE ${db.table('BrandKit')} SET CurrentPublishedVersionID = @v WHERE ID = @id`, { v: versionIDs[3], id: kitID });
    return { brandID, kitID, publishedKitVersionID: versionIDs[3] };
}

async function seedKitVersions(db, kitID, now) {
    const w = WEB_STUDIO_WORLD;
    const ids = {};
    for (const v of w.brandKitVersions) {
        const palette = v.VersionNumber === 1 ? PALETTE_V3.map((c) => (c.Name === 'Muted' ? { ...c, Value: '#7A8499' } : c)) : PALETTE_V3;
        const typography = v.VersionNumber === 1 ? TYPOGRAPHY_V3.map((t) => ({ ...t, FontFamily: 'Avenir Next' })) : TYPOGRAPHY_V3;
        const config = { Style: { Palette: palette, Typography: typography }, GenerationPolicy: GENERATION_POLICY, NeverInvent: NEVER_INVENT, EditorialVoice: EDITORIAL_VOICE, WebTokens: v.VersionNumber === 3 ? WEB_TOKENS : { ...WEB_TOKENS, ButtonStyle: 'rounded' } };
        ids[v.VersionNumber] = await adoptID(db, 'BrandKitVersion', 'BrandKitID = @k AND VersionNumber = @n', { k: kitID, n: v.VersionNumber }, v.ID);
        await upsert(db, 'BrandKitVersion', [{ ID: ids[v.VersionNumber], BrandKitID: kitID, VersionNumber: v.VersionNumber, Status: v.Status, Configuration: config, ChangeSummary: v.ChangeSummary, PublishedAt: new Date(now - v.DaysAgo * DAY_MS) }]);
    }
    return ids;
}

async function seedFilesAndAssets(db, kitID) {
    const w = WEB_STUDIO_WORLD;
    let providerID = await scalar(db, `SELECT TOP 1 ID FROM ${db.table('FileStorageProvider')} ORDER BY IsActive DESC, CASE WHEN Name LIKE '%Local%' THEN 0 ELSE 1 END, Priority, Name`);
    if (!providerID) {
        providerID = w.storageProvider.ID;
        await upsert(db, 'FileStorageProvider', [{ ID: providerID, Name: w.storageProvider.Name, Description: 'Synthetic provider created by the Web Studio seed.', ServerDriverKey: w.storageProvider.ServerDriverKey, ClientDriverKey: w.storageProvider.ClientDriverKey, Priority: 0, IsActive: false, SupportsSearch: false, RequiresOAuth: false }]);
    }
    for (const f of w.files) {
        await upsert(db, 'File', [{ ID: f.ID, Name: f.Name, Description: 'Synthetic Northstar Labs logo (Web Studio seed).', ProviderID: providerID, ContentType: 'image/svg+xml', ProviderKey: f.ProviderKey, Status: 'Uploaded' }]);
    }
    const rows = w.brandKitAssets.map((a) => ({
        ID: a.ID, BrandKitID: kitID, Name: a.Name, AssetType: a.AssetType, FileID: id(a.FileKey), Usage: a.Usage, IsPrimary: a.IsPrimary, Sequence: a.Sequence, IsGenerationReference: a.IsGenerationReference, Configuration: a.Configuration,
    }));
    await upsert(db, 'BrandKitAsset', rows);
}

async function seedDomainAndTest(db, brandID, now) {
    const w = WEB_STUDIO_WORLD;
    const domainID = await adoptID(db, 'PageDomain', 'Hostname = @h', { h: w.domain.Hostname }, w.domain.ID);
    await upsert(db, 'PageDomain', [{ ID: domainID, Hostname: w.domain.Hostname, BrandID: brandID, VerificationToken: w.domain.VerificationToken, Status: w.domain.Status, SSLMode: w.domain.SSLMode }]);
    const t = w.splitTest;
    const testID = await adoptID(db, 'SplitTest', 'Slug = @s', { s: t.Slug }, t.ID);
    await upsert(db, 'SplitTest', [{
        ID: testID, Name: t.Name, Slug: t.Slug, Description: t.Description, TargetKind: t.TargetKind, PartitionStrategy: t.PartitionStrategy, AllocationMode: 'Percentage', HoldoutPct: 0,
        AttributionWindowHours: t.AttributionWindowHours, MinSampleSizePerVariant: t.MinSampleSizePerVariant, ConfidenceThreshold: t.ConfidenceThreshold, Status: t.Status,
        WinnerVariantID: null, KillReason: null, StartedAt: new Date(now - t.StartedDaysAgo * DAY_MS), EndedAt: null,
    }]);
    const variantIDs = [];
    for (const v of w.variants) {
        const vid = await adoptID(db, 'SplitTestVariant', 'SplitTestID = @t AND VariantKey = @k', { t: testID, k: v.VariantKey }, v.ID);
        await upsert(db, 'SplitTestVariant', [{ ID: vid, SplitTestID: testID, VariantKey: v.VariantKey, Name: v.Name, IsControl: v.IsControl, IsHoldout: false, TrafficWeight: v.TrafficWeight }]);
        variantIDs.push(vid);
    }
    const goalIDs = [];
    for (const g of w.goals) {
        const gid = await adoptID(db, 'SplitTestGoal', 'SplitTestID = @t AND Name = @n', { t: testID, n: g.Name }, g.ID);
        await upsert(db, 'SplitTestGoal', [{ ID: gid, SplitTestID: testID, Name: g.Name, GoalRole: g.GoalRole, GoalKind: 'Engagement Event', Configuration: g.Configuration, Direction: g.Direction, GuardrailKillThreshold: g.GuardrailKillThreshold }]);
        goalIDs.push(gid);
    }
    return { domainID, testID, variantA: variantIDs[0], variantB: variantIDs[1], goalIDs };
}

async function seedPages(db, refs, ownerID, now) {
    const w = WEB_STUDIO_WORLD;
    const pageIDs = {};
    for (const p of w.pages) {
        const domainID = p.OnDomain ? refs.domainID : null;
        const where = domainID ? 'Slug = @s AND PageDomainID = @d' : 'Slug = @s AND PageDomainID IS NULL';
        pageIDs[p.Key] = await adoptID(db, 'Page', where, domainID ? { s: p.Slug, d: domainID } : { s: p.Slug }, id(`page:${p.Key}`));
        await upsert(db, 'Page', [{
            ID: pageIDs[p.Key], Name: p.Name, Slug: p.Slug, PageDomainID: domainID, ParentPageID: p.Parent ? pageIDs[p.Parent] : null, PageKind: p.PageKind, BrandID: refs.brandID,
            BrandKitID: p.PinKit ? refs.kitID : null, Status: p.Status, SplitTestID: p.SplitTest ? refs.testID : null, PageGoal: p.PageGoal, RobotsPolicy: p.Status === 'Published' ? 'Index, Follow' : 'Noindex, Nofollow',
        }]);
        await seedPageVersions(db, p, pageIDs[p.Key], refs, ownerID, now);
    }
    await db.exec(`UPDATE ${db.table('PageDomain')} SET DefaultPageID = @p WHERE ID = @d`, { p: pageIDs.landing, d: refs.domainID });
    await db.exec(`UPDATE ${db.table('SplitTest')} SET OwnerEntityID = @e, OwnerRecordID = @r WHERE ID = @t`, { e: refs.pagesEntity, r: pageIDs.landing, t: refs.testID });
    return pageIDs;
}

async function seedPageVersions(db, page, pageID, refs, ownerID, now) {
    let publishedID = null;
    for (const [n, status, daysAgo] of PAGE_VERSION_PLAN[page.Key]) {
        const vid = await adoptID(db, 'PageVersion', 'PageID = @p AND VersionNumber = @n', { p: pageID, n }, id(`page-version:${page.Key}:${n}`));
        const spec = page.Key === 'landing' ? BuildSummitLandingSpec(n) : buildSimpleSpec(page);
        const live = status === 'Published' || status === 'Superseded' || status === 'Archived';
        await upsert(db, 'PageVersion', [{
            ID: vid, PageID: pageID, VersionNumber: n, Status: status, PinnedBrandKitVersionID: live && page.PinKit ? refs.publishedKitVersionID : null,
            Title: `${page.Name} · Northstar Labs`, MetaDescription: `${page.Name} — synthetic Web Studio demo page.`, SpecJSON: spec,
            Configuration: { CacheTTLSeconds: 60 }, PublishedAt: live ? new Date(now - daysAgo * DAY_MS) : null, PublishedByUserID: live ? ownerID : null,
        }]);
        if (status === 'Published') publishedID = vid;
    }
    await db.exec(`UPDATE ${db.table('Page')} SET CurrentPublishedVersionID = @v WHERE ID = @p`, { v: publishedID, p: pageID });
}

async function seedTraffic(db, refs, now) {
    const ids = { test: refs.testID, variantA: refs.variantA, variantB: refs.variantB, landingPage: refs.pageIDs.landing, agendaPage: refs.pageIDs.agenda, pagesEntity: refs.pagesEntity, usersEntity: refs.usersEntity, owner: refs.ownerID };
    const traffic = BuildTraffic(now, ids);
    await upsert(db, 'Visitor', traffic.Visitors);
    await upsert(db, 'SplitTestAssignment', traffic.Assignments, ['SplitTestID', 'SubjectKey']);
    await upsert(db, 'EngagementEvent', traffic.Events);
    await pruneStaleEvents(db, traffic);
    const outcomes = CountGoalOutcomes(traffic, ids);
    await seedSnapshots(db, refs, outcomes, now);
    return { traffic, outcomes };
}

/**
 * Deletes only synthetic seed-originated events (`PageURL LIKE 'https://summit.northstar-demo.example/%'`)
 * for the seed's own visitors when the current world no longer generates them, never touching real traffic or other visitors.
 */
async function pruneStaleEvents(db, traffic) {
    const result = await db.exec(
        `DELETE e FROM ${db.table('EngagementEvent')} e
         WHERE e.VisitorID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@visitors))
           AND e.PageURL LIKE 'https://summit.${WEB_STUDIO_DEMO_DOMAIN}/%'
           AND e.ID NOT IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@events));
         SELECT @@ROWCOUNT AS Deleted;`,
        { visitors: JSON.stringify(traffic.Visitors.map((v) => v.ID)), events: JSON.stringify(traffic.Events.map((e) => e.ID)) },
    );
    const deleted = Array.isArray(result) ? (result[0]?.Deleted ?? 0) : 0;
    if (deleted > 0) console.log(`  Pruned ${deleted} stale engagement event(s) from a previous seed run.`);
}

async function seedSnapshots(db, refs, outcomes, now) {
    const rows = [];
    WEB_STUDIO_WORLD.goals.forEach((goal, gi) => {
        const arms = outcomes[goal.Name];
        const stats = ComputeArmStatistics(arms, goal.Direction, WEB_STUDIO_WORLD.rngSeed + gi);
        for (const arm of arms) {
            const s = stats[arm.Key];
            rows.push({
                ID: id(`snapshot:${goal.Name}:${arm.Key}`), SplitTestID: refs.testID, SplitTestVariantID: arm.VariantID, SplitTestGoalID: refs.goalIDs[gi],
                AssignedCount: arm.Assigned, ExposedCount: arm.Exposed, ConversionsCount: arm.Conversions, ValueSum: 0, ConversionRate: s.Rate,
                BayesianProbBeatBest: s.PBest, FrequentistPValue: s.PValue, CredibleIntervalLow: s.Low, CredibleIntervalHigh: s.High, SnapshotAt: new Date(now),
            });
        }
    });
    await upsert(db, 'SplitTestSnapshot', rows);
}

/** Seeds (or re-converges) the whole Web Studio world. Returns a summary of what was written. */
export async function SeedWebStudioWorld(db, now = Date.now()) {
    const anchoredNow = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    const ownerID = await seedOwner(db);
    const { brandID, kitID, publishedKitVersionID } = await seedBrandAndKit(db, anchoredNow);
    await seedFilesAndAssets(db, kitID);
    const test = await seedDomainAndTest(db, brandID, anchoredNow);
    const refs = { ...test, brandID, kitID, publishedKitVersionID, ownerID, pagesEntity: await entityID(db, 'MJ: Pages'), usersEntity: await entityID(db, 'MJ: Users') };
    refs.pageIDs = await seedPages(db, refs, ownerID, anchoredNow);
    const { traffic, outcomes } = await seedTraffic(db, refs, anchoredNow);
    return {
        Visitors: traffic.Visitors.length, Assignments: traffic.Assignments.length, EngagementEvents: traffic.Events.length,
        MachineEvents: traffic.Events.filter((e) => e.IsMachineEvent).length, Outcomes: outcomes, SplitTestID: refs.testID, BrandKitID: kitID, LandingPageID: refs.pageIDs.landing,
    };
}

async function main() {
    const started = Date.now();
    const db = await connect();
    console.log(`Seeding the Web Studio world into ${db.database} (schema ${db.schema})…`);
    try {
        const summary = await SeedWebStudioWorld(db);
        for (const [goal, arms] of Object.entries(summary.Outcomes)) {
            console.log(`  ${goal}: ${arms.map((a) => `${a.Key} ${a.Conversions}/${a.Exposed} exposed (${a.Assigned} assigned)`).join(' · ')}`);
        }
        console.log(`  Visitors ${summary.Visitors} · assignments ${summary.Assignments} · engagement events ${summary.EngagementEvents} (${summary.MachineEvents} machine)`);
        console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s. Pages: /pages/domain/${WEB_STUDIO_WORLD.domain.Hostname}/summit-2027 and /pages/renew`);
    } finally {
        await db.close();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().then(() => process.exit(0), (err) => {
        console.error(`Web Studio seed failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
        process.exit(1);
    });
}
