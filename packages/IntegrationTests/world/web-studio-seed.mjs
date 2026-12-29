// @world-module core-mj/web-studio-seed
/**
 * Web Studio world seed — a synthetic, non-PII, two-brand world for the Web Studio app
 * (Pages · Brand Kits · Split Tests · Visitors), written to a REAL SQL Server database so every
 * dashboard KPI, Bayesian statistic, chart and stream row comes from actual rows.
 *
 *   node packages/IntegrationTests/world/web-studio-seed.mjs
 *
 * The world:
 *   - Two brands, each with a WCAG 2.1 AA brand kit, full typography scale, primary + dark-mode SVG
 *     logos, NeverInvent guardrails, GenerationPolicy, EditorialVoice and WebTokens:
 *       · Northstar Labs     — kit v1 Superseded → v2 Superseded → v3 Published
 *       · Harborline Events  — kit v1 Published → v2 Draft (the live kit is ahead of every pinned page)
 *   - Two verified domains: `summit.northstar-demo.example` and `events.harborline-demo.example`
 *     (the latter with redirects + custom response headers).
 *   - Ten pages across both domains (and the domain-less member site), every PageSpec valid, with
 *     the 10-block Summit 2027 landing page carrying Variant B and Variant C overrides.
 *   - Four split tests in three lifecycles: a Running 3-arm Thompson Sampling hero test with a
 *     holdout arm, a Completed renewal headline test with a promoted winner and returning visitors,
 *     a Paused webinar form-length test whose Form Abandonment guardrail sits in its warning band, and
 *     a Running 6-arm (A–F) Thompson Sampling team-pass offer & layout test whose bandit has ramped
 *     from uniform exploration toward the leading arm D.
 *   - Multi-touch visitor journeys (ad → page view → expose → form → checkout), identity confidence
 *     progression, jurisdiction-aware consent (US / DE / EU / GB), a GDPR `/forget` tombstone, and
 *     BotEventClassifier-aligned machine traffic that every conversion statistic excludes.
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
 * are relative to the run, so a re-run re-anchors the timeline to "now" while the structure (who
 * was assigned, exposed and converted) stays identical — seeded PRNGs decide it.
 *
 * Split-test assignments carry the SplitTestEngine's canonical `v:<visitor id>` SubjectKey and are
 * upserted by deterministic ID after {@link ReconcileSeedAssignments}: legacy `visitor:<id>` rows are
 * rewritten in place, engine-promoted (visitor → principal) rows keep their promotion, and a foreign
 * row owning a planned `(SplitTestID, SubjectKey)` aborts the seed. Every engagement event carries a
 * positive seed-ownership marker in `Properties`; stale-event pruning deletes only marked rows.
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

import { GroupByUUID, UUIDSet, UUIDsEqual } from '../../MJGlobal/dist/index.js';
// The same canonical `SplitTestAssignment.SubjectKey` formatter the SplitTestEngine assigns, promotes and matches with.
import { FormatCanonicalSubjectKey } from '../../SplitTestsClient/dist/index.js';

/** Reserved, non-routable domain used for every Northstar address and hostname. */
export const WEB_STUDIO_DEMO_DOMAIN = 'northstar-demo.example';
/** Reserved, non-routable domain used for every Harborline Events hostname. */
export const WEB_STUDIO_SECONDARY_DEMO_DOMAIN = 'harborline-demo.example';
/** `MJ: Applications` ID of Web Studio (metadata/applications/.web-studio-application.json). */
export const WEB_STUDIO_APPLICATION_ID = '9BB3C4DA-062B-49A2-B11F-65807FC3C226';
/** The desktop browser User-Agent every human event in the world was captured with (classifies as Human). */
export const WEB_STUDIO_HUMAN_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const DAY_MS = 86_400_000; // 24h in milliseconds
const HOUR_MS = 3_600_000; // 1h in milliseconds
const MINUTE_MS = 60_000; // 1 minute in milliseconds
const SECOND_MS = 1_000; // 1 second in milliseconds
/** SQL Server allows 2100 parameters per request; stay safely below it per MERGE batch. */
const MAX_PARAMS_PER_STATEMENT = 2000; // SQL Server hard limit is 2100
/** Monte Carlo draws for the seeded snapshot statistics (matches the server engine default). */
const SNAPSHOT_MONTE_CARLO_SAMPLES = 10_000; // SplitTests StatisticsEngine DEFAULT_MONTE_CARLO_SAMPLES
/** Golden-ratio conjugate: a low-discrepancy sequence spreads quota outcomes evenly across an arm. */
const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949; // (sqrt(5) - 1) / 2
/** Gap between a visitor's repeat `Split Test Expose` hits on the hero page (scaled by the visit pace). */
const REPEAT_EXPOSURE_GAP_MS = 4 * MINUTE_MS; // a return to the hero within the same visit

/**
 * Positive ownership marker stamped into every seed-generated `MJ: Engagement Events.Properties`
 * (`{ "WebStudioSeed": "<marker>" }`). Stale-event pruning deletes ONLY rows carrying it, so an
 * unrelated event that happens to share a fixture VisitorID and PageURL is never touched.
 */
export const WEB_STUDIO_SEED_EVENT_MARKER = 'mj-web-studio-world';
/** Property name of {@link WEB_STUDIO_SEED_EVENT_MARKER} inside `Properties`. */
export const WEB_STUDIO_SEED_EVENT_MARKER_PROPERTY = 'WebStudioSeed';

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

/** FNV-1a deterministic seed matching `StatisticsEngine.HashStringToSeed` (so persisted snapshots match the engine). */
export function HashStringToSeed(input) {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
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

/** Evenly spread value in [0, 1) for the j-th member of an arm (exact quota rates, no clumping). */
const quota = (j) => ((j + 0.5) * GOLDEN_RATIO_CONJUGATE) % 1;

const id = (name) => DeterministicUUID(name);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ── Brand identity: Northstar Labs ───────────────────────────────────────────────────────────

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
/** v2: a brighter royal primary (still AA) before the Summit 2027 refresh. */
const NORTHSTAR_PALETTE_V2 = PALETTE_V3.map((c) => (c.Name === 'Primary' ? { ...c, Value: '#1D4ED8' } : c));
/** v1: the launch palette — lighter muted text (passes AA, tightened in v2). */
const NORTHSTAR_PALETTE_V1 = NORTHSTAR_PALETTE_V2.map((c) => (c.Name === 'Muted' ? { ...c, Value: '#5E6880' } : c));
/** The palette the reversed (dark-mode) Northstar logo is designed against. */
const NORTHSTAR_DARK_PALETTE = [
    { Name: 'Primary', Value: '#8FB2FF', Usage: 'Links and buttons on dark canvases' },
    { Name: 'Accent', Value: '#F2A93B', Usage: 'Badges and countdowns' },
    { Name: 'Background', Value: '#0B1426', Usage: 'Dark page canvas' },
    { Name: 'Surface', Value: '#14213D', Usage: 'Dark cards' },
    { Name: 'Text', Value: '#F2F5FB', Usage: 'Copy on dark' },
    { Name: 'Muted', Value: '#B8C2D9', Usage: 'Captions on dark' },
    { Name: 'Border', Value: '#2A3A5C', Usage: 'Dividers on dark' },
];
const TYPOGRAPHY_V3 = [
    { Role: 'Display', FontFamily: 'Avenir Next', Weight: 700, Notes: '56px / 64px line height, -0.5px tracking; hero headlines only' },
    { Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700, Notes: '36px / 44px line height; section headings' },
    { Role: 'Subhead', FontFamily: 'Avenir Next', Weight: 600, Notes: '22px / 30px line height; card titles and eyebrows' },
    { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400, Notes: '17px / 28px line height; all running copy' },
    { Role: 'Caption', FontFamily: 'Helvetica Neue', Weight: 400, Notes: '13px / 18px line height; helper text and legal lines' },
];
/** v1 set every role in Avenir Next; v2 moved running copy to Helvetica Neue. */
const NORTHSTAR_TYPOGRAPHY_V1 = TYPOGRAPHY_V3.map((t) => ({ ...t, FontFamily: 'Avenir Next' }));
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

// ── Brand identity: Harborline Events ────────────────────────────────────────────────────────

const HARBORLINE_PRIMARY_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 80" role="img" aria-label="Harborline Events"><rect width="320" height="80" fill="none"/><g transform="translate(12 12)"><rect width="56" height="56" rx="14" fill="#0F6B5C"/><path d="M8 34 C16 26 24 26 32 34 S48 42 56 34" fill="none" stroke="#FFFDF8" stroke-width="4" stroke-linecap="round"/><path d="M8 44 C16 36 24 36 32 44 S48 52 56 44" fill="none" stroke="#C2410C" stroke-width="4" stroke-linecap="round"/><circle cx="40" cy="16" r="5" fill="#FFFDF8"/></g><text x="82" y="40" font-family="Georgia, serif" font-size="26" font-weight="700" fill="#1C2421">Harborline</text><text x="82" y="62" font-family="Source Sans 3, Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="600" letter-spacing="3" fill="#4E5A55">EVENTS</text></svg>`;
const HARBORLINE_DARK_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 80" role="img" aria-label="Harborline Events"><rect width="320" height="80" fill="none"/><g transform="translate(12 12)"><rect width="56" height="56" rx="14" fill="none" stroke="#5FD4BE" stroke-width="3"/><path d="M8 34 C16 26 24 26 32 34 S48 42 56 34" fill="none" stroke="#F3EFE6" stroke-width="4" stroke-linecap="round"/><path d="M8 44 C16 36 24 36 32 44 S48 52 56 44" fill="none" stroke="#F59E0B" stroke-width="4" stroke-linecap="round"/><circle cx="40" cy="16" r="5" fill="#F3EFE6"/></g><text x="82" y="40" font-family="Georgia, serif" font-size="26" font-weight="700" fill="#F3EFE6">Harborline</text><text x="82" y="62" font-family="Source Sans 3, Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="600" letter-spacing="3" fill="#B9C4BF">EVENTS</text></svg>`;

const HARBORLINE_PALETTE_V1 = [
    { Name: 'Primary', Value: '#0F6B5C', Usage: 'Buttons, links and wave mark' },
    { Name: 'Accent', Value: '#C2410C', Usage: 'Session badges and highlights' },
    { Name: 'Background', Value: '#FFFDF8', Usage: 'Warm paper canvas' },
    { Name: 'Surface', Value: '#F3EFE6', Usage: 'Cards and schedule wells' },
    { Name: 'Text', Value: '#1C2421', Usage: 'Headings and body copy' },
    { Name: 'Muted', Value: '#4E5A55', Usage: 'Captions and helper text' },
    { Name: 'Border', Value: '#D9D2C3', Usage: 'Dividers and card outlines' },
];
/** v2 (Draft, the live working copy): deeper teal + amber, not yet published to any page. */
const HARBORLINE_PALETTE_V2 = HARBORLINE_PALETTE_V1.map((c) => (c.Name === 'Primary' ? { ...c, Value: '#0B5C4F' } : c.Name === 'Accent' ? { ...c, Value: '#B45309' } : c));
const HARBORLINE_DARK_PALETTE = [
    { Name: 'Primary', Value: '#5FD4BE', Usage: 'Links and buttons on dark canvases' },
    { Name: 'Accent', Value: '#F59E0B', Usage: 'Badges on dark' },
    { Name: 'Background', Value: '#0E1917', Usage: 'Dark harbor canvas' },
    { Name: 'Surface', Value: '#17262A', Usage: 'Dark cards' },
    { Name: 'Text', Value: '#F3EFE6', Usage: 'Copy on dark' },
    { Name: 'Muted', Value: '#B9C4BF', Usage: 'Captions on dark' },
    { Name: 'Border', Value: '#2D403C', Usage: 'Dividers on dark' },
];
const HARBORLINE_TYPOGRAPHY = [
    { Role: 'Display', FontFamily: 'Georgia', Weight: 700, Notes: '52px / 60px line height; hero headlines only' },
    { Role: 'Headline', FontFamily: 'Georgia', Weight: 700, Notes: '34px / 42px line height; section headings' },
    { Role: 'Subhead', FontFamily: 'Source Sans 3', Weight: 600, Notes: '21px / 28px line height; session titles' },
    { Role: 'Body', FontFamily: 'Source Sans 3', Weight: 400, Notes: '17px / 27px line height; running copy' },
    { Role: 'Caption', FontFamily: 'Source Sans 3', Weight: 400, Notes: '13px / 18px line height; schedule meta and legal lines' },
];
const HARBORLINE_NEVER_INVENT = [
    'Facilitator names or credentials not on the published roster',
    'Venue names, room numbers or session times',
    'Seat counts, waitlist positions or sell-out claims',
    'Workshop fees, bundles or refund terms',
];
const HARBORLINE_GENERATION_POLICY = { AllowGeneratedImages: true, AllowGeneratedVideo: false, AllowSyntheticPeople: false, MaxGenerationCostPerRun: 2.5, AvoidSubjects: ['Identifiable attendees', 'Real vessel names'] };
const HARBORLINE_EDITORIAL_VOICE = {
    ToneTraits: ['Warm', 'Grounded', 'Hands-on'],
    VoiceDescription: 'Like a facilitator welcoming you to the room: concrete about what you will practice, calm, never salesy.',
    KeyMessagingPillars: ['Small-group practice over lectures', 'Leaders learning from leaders'],
    TargetAudience: 'Team leads and emerging managers',
    ReadingLevel: 'Grade 8',
    BannedPhrases: ['synergy', 'disruptive', 'limited time only'],
};
const HARBORLINE_WEB_TOKENS = { BorderRadiusPx: 4, ButtonStyle: 'square', Density: 'spacious' };

/** Per-kit, per-version style snapshots: [Palette, Typography, WebTokens]. */
const KIT_VERSION_STYLES = {
    northstar: {
        1: { Palette: NORTHSTAR_PALETTE_V1, Typography: NORTHSTAR_TYPOGRAPHY_V1, WebTokens: { ...WEB_TOKENS, ButtonStyle: 'rounded' } },
        2: { Palette: NORTHSTAR_PALETTE_V2, Typography: TYPOGRAPHY_V3, WebTokens: { ...WEB_TOKENS, ButtonStyle: 'rounded' } },
        3: { Palette: PALETTE_V3, Typography: TYPOGRAPHY_V3, WebTokens: WEB_TOKENS },
    },
    harborline: {
        1: { Palette: HARBORLINE_PALETTE_V1, Typography: HARBORLINE_TYPOGRAPHY, WebTokens: HARBORLINE_WEB_TOKENS },
        2: { Palette: HARBORLINE_PALETTE_V2, Typography: HARBORLINE_TYPOGRAPHY, WebTokens: HARBORLINE_WEB_TOKENS },
    },
};

const NORTHSTAR_IMAGERY_STYLE = 'Bright documentary photography of hands-on workshops; no staged stock smiles.';
const HARBORLINE_IMAGERY_STYLE = 'Natural-light photos of small working groups near the water; candid hands and whiteboards, no faces in focus.';

/**
 * The editorial half of every kit version snapshot. Version snapshots read ONLY these module
 * constants (never the live `brandKit` objects below), and every snapshot is a deep clone, so a later
 * edit to the live kit — however deeply nested — can never reach a published, pinned version.
 */
const KIT_VERSION_EDITORIAL = {
    northstar: { ImageryStyle: NORTHSTAR_IMAGERY_STYLE, GenerationPolicy: GENERATION_POLICY, NeverInvent: NEVER_INVENT, EditorialVoice: EDITORIAL_VOICE },
    harborline: { ImageryStyle: HARBORLINE_IMAGERY_STYLE, GenerationPolicy: HARBORLINE_GENERATION_POLICY, NeverInvent: HARBORLINE_NEVER_INVENT, EditorialVoice: HARBORLINE_EDITORIAL_VOICE },
};

/**
 * Bespoke logo set per brand (primary + dark-mode). Asset rows and every version's `AssetSnapshot`
 * are derived from these immutable string definitions, so editing a live asset row never changes a
 * snapshot that was already taken.
 */
const BRAND_LOGOS = {
    northstar: [
        { AssetKey: 'asset-primary-logo', FileKey: 'file-primary-logo', Name: 'Northstar Primary Logo', IsPrimary: true, Sequence: 1, ColorScheme: 'light', Usage: 'Default mark on light backgrounds', AltText: 'Northstar Labs primary logo', Svg: PRIMARY_LOGO_SVG },
        { AssetKey: 'asset-light-logo', FileKey: 'file-light-logo', Name: 'Northstar Light Logo', IsPrimary: false, Sequence: 2, ColorScheme: 'dark', Usage: 'Reversed mark for dark heroes and footers', AltText: 'Northstar Labs light logo', Svg: LIGHT_LOGO_SVG },
    ],
    harborline: [
        { AssetKey: 'asset-harborline-primary-logo', FileKey: 'file-harborline-primary-logo', Name: 'Harborline Primary Logo', IsPrimary: true, Sequence: 1, ColorScheme: 'light', Usage: 'Default wave mark on warm paper backgrounds', AltText: 'Harborline Events primary logo', Svg: HARBORLINE_PRIMARY_LOGO_SVG },
        { AssetKey: 'asset-harborline-dark-logo', FileKey: 'file-harborline-dark-logo', Name: 'Harborline Dark-Mode Logo', IsPrimary: false, Sequence: 2, ColorScheme: 'dark', Usage: 'Outlined wave mark for dark-mode pages and evening-session slides', AltText: 'Harborline Events dark-mode logo', Svg: HARBORLINE_DARK_LOGO_SVG },
    ],
};

/** A fresh `MJ: Brand Kit Assets` row definition for one logo (callers may mutate it freely). */
const logoAsset = (logo) => ({
    ID: id(logo.AssetKey), FileKey: logo.FileKey, Name: logo.Name, AssetType: 'Logo', IsPrimary: logo.IsPrimary, IsGenerationReference: true, Sequence: logo.Sequence, Usage: logo.Usage,
    Configuration: { ColorScheme: logo.ColorScheme, AltText: logo.AltText, Dimensions: { Width: 320, Height: 80 }, PublicURL: toDataUrl(logo.Svg) },
});

// ── Static world ─────────────────────────────────────────────────────────────────────────────

const NORTHSTAR_HOST = `summit.${WEB_STUDIO_DEMO_DOMAIN}`;
const HARBORLINE_HOST = `events.${WEB_STUDIO_SECONDARY_DEMO_DOMAIN}`;
const MEMBER_SITE_BASE = `https://www.${WEB_STUDIO_DEMO_DOMAIN}/pages`;

/** Every deterministic ID, static row and parameter of the world (pure data — no DB access). */
export const WEB_STUDIO_WORLD = Object.freeze({
    demoDomain: WEB_STUDIO_DEMO_DOMAIN,
    secondaryDemoDomain: WEB_STUDIO_SECONDARY_DEMO_DOMAIN,
    applicationID: WEB_STUDIO_APPLICATION_ID,
    /** Same persona + IDs as `MARKETING_CORE_WORLD` so both seeds describe one world. */
    owner: { ID: 'A8200000-0000-4000-8000-000000000001', Name: 'Elena Vance', FirstName: 'Elena', LastName: 'Vance', Title: 'Director of Events', Email: `elena.vance@${WEB_STUDIO_DEMO_DOMAIN}` },
    brand: { ID: 'A8300000-0000-4000-8000-000000000001', Name: 'Northstar Labs', Slug: 'northstar-labs', Status: 'Active', WebsiteURL: `https://www.${WEB_STUDIO_DEMO_DOMAIN}` },
    brandKit: {
        ID: id('brand-kit'), Name: 'Northstar Labs Brand Kit', Status: 'Active',
        Description: 'Summit 2027 identity: deep navy + amber, Avenir Next headings, pill buttons.',
        // The live (mutable) kit holds its own deep copies; published version snapshots never share them.
        Style: structuredClone({ Palette: PALETTE_V3, Typography: TYPOGRAPHY_V3, ImageryStyle: NORTHSTAR_IMAGERY_STYLE }),
        DarkModePalette: structuredClone(NORTHSTAR_DARK_PALETTE),
        NeverInvent: [...NEVER_INVENT],
        GenerationPolicy: structuredClone(GENERATION_POLICY),
        Configuration: structuredClone({ EditorialVoice: EDITORIAL_VOICE, WebTokens: WEB_TOKENS }),
    },
    brandKitVersions: [
        { ID: id('brand-kit-version-1'), VersionNumber: 1, Status: 'Superseded', DaysAgo: 120, ChangeSummary: 'Initial Northstar palette and logo set' },
        { ID: id('brand-kit-version-2'), VersionNumber: 2, Status: 'Superseded', DaysAgo: 64, ChangeSummary: 'Accessible muted text and Helvetica Neue body copy' },
        { ID: id('brand-kit-version-3'), VersionNumber: 3, Status: 'Published', DaysAgo: 31, ChangeSummary: 'Summit 2027 palette, typography & pill web tokens' },
    ],
    secondaryBrand: { ID: id('brand:harborline'), Name: 'Harborline Events', Slug: 'harborline-events', Status: 'Active', WebsiteURL: `https://www.${WEB_STUDIO_SECONDARY_DEMO_DOMAIN}` },
    secondaryBrandKit: {
        ID: id('brand-kit:harborline'), Name: 'Harborline Events Brand Kit', Status: 'Active',
        Description: 'Workshop-series identity: harbor teal + rust, Georgia headings, square buttons. v2 is a draft.',
        // The live kit is the v2 DRAFT working copy; every published page stays pinned to v1.
        Style: structuredClone({ Palette: HARBORLINE_PALETTE_V2, Typography: HARBORLINE_TYPOGRAPHY, ImageryStyle: HARBORLINE_IMAGERY_STYLE }),
        DarkModePalette: structuredClone(HARBORLINE_DARK_PALETTE),
        NeverInvent: [...HARBORLINE_NEVER_INVENT],
        GenerationPolicy: structuredClone(HARBORLINE_GENERATION_POLICY),
        Configuration: structuredClone({ EditorialVoice: HARBORLINE_EDITORIAL_VOICE, WebTokens: HARBORLINE_WEB_TOKENS }),
    },
    secondaryBrandKitVersions: [
        { ID: id('brand-kit-version:harborline:1'), VersionNumber: 1, Status: 'Published', DaysAgo: 52, ChangeSummary: 'Harborline launch kit: harbor teal, rust accents, Georgia headings' },
        { ID: id('brand-kit-version:harborline:2'), VersionNumber: 2, Status: 'Draft', DaysAgo: 2, ChangeSummary: 'Deeper teal + amber accent for the autumn series (draft, unpublished)' },
    ],
    storageProvider: { ID: id('file-storage-provider'), Name: 'Local File Storage', ServerDriverKey: 'Local Storage', ClientDriverKey: 'Local Storage' },
    files: [
        { ID: id('file-primary-logo'), Name: 'northstar-primary-logo.svg', ProviderKey: 'web-studio/northstar-primary-logo.svg', BrandKey: 'northstar', Description: 'Synthetic Northstar Labs logo (Web Studio seed).' },
        { ID: id('file-light-logo'), Name: 'northstar-light-logo.svg', ProviderKey: 'web-studio/northstar-light-logo.svg', BrandKey: 'northstar', Description: 'Synthetic Northstar Labs logo (Web Studio seed).' },
        { ID: id('file-harborline-primary-logo'), Name: 'harborline-primary-logo.svg', ProviderKey: 'web-studio/harborline-primary-logo.svg', BrandKey: 'harborline', Description: 'Synthetic Harborline Events logo (Web Studio seed).' },
        { ID: id('file-harborline-dark-logo'), Name: 'harborline-dark-logo.svg', ProviderKey: 'web-studio/harborline-dark-logo.svg', BrandKey: 'harborline', Description: 'Synthetic Harborline Events dark-mode logo (Web Studio seed).' },
    ],
    brandKitAssets: BRAND_LOGOS.northstar.map(logoAsset),
    secondaryBrandKitAssets: BRAND_LOGOS.harborline.map(logoAsset),
    domain: { ID: id('page-domain'), Hostname: NORTHSTAR_HOST, Status: 'Verified', SSLMode: 'Reverse Proxy', VerificationToken: 'mj-verify-northstar-summit-2027', Configuration: null },
    secondaryDomain: {
        ID: id('page-domain:harborline'), Hostname: HARBORLINE_HOST, Status: 'Verified', SSLMode: 'Reverse Proxy', VerificationToken: 'mj-verify-harborline-events-2027',
        Configuration: {
            Redirects: [
                { FromPath: '/workshops-2026', ToURL: '/pages/domain/events.harborline-demo.example/workshops', StatusCode: 301 },
                { FromPath: '/forum', ToURL: `https://${HARBORLINE_HOST}/leadership-forum`, StatusCode: 302 },
            ],
            ResponseHeaders: {
                'X-Harborline-Edge': 'demo-edge-1',
                'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
                // Protected header: the edge must drop it rather than let a domain weaken the frame policy.
                'X-Frame-Options': 'ALLOWALL',
            },
            Custom: { Series: 'Harborline Workshops 2027' },
        },
    },
    splitTest: {
        ID: id('split-test'), Name: 'Summit 2027 Hero CTA', Slug: 'summit-2027-hero-cta', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling', Status: 'Running',
        Description: 'Hero call-to-action copy on the Summit 2027 landing page (A/B with a 10% holdout).', MinSampleSizePerVariant: 300, ConfidenceThreshold: 0.95, AttributionWindowHours: 168,
        StartedDaysAgo: 30, HoldoutPct: 10,
        Configuration: { BanditMinWeightFloor: 0.1, SnapshotIntervalMinutes: 60, AutoPromoteWinner: false, AutoKillOnGuardrailBreach: true },
    },
    variants: [
        { ID: id('variant-a'), VariantKey: 'A', Name: 'Reserve your seat', IsControl: true, IsHoldout: false, TrafficWeight: 30, ConversionRate: 0.092 },
        { ID: id('variant-b'), VariantKey: 'B', Name: 'Save my early-bird seat', IsControl: false, IsHoldout: false, TrafficWeight: 60, ConversionRate: 0.131 },
        { ID: id('variant-h'), VariantKey: 'H', Name: 'Holdout (never exposed)', IsControl: false, IsHoldout: true, TrafficWeight: 10, ConversionRate: 0.071 },
    ],
    goals: [
        { ID: id('goal-form-submit'), Name: 'Form Submit', GoalRole: 'Primary', Direction: 'Maximize', GuardrailKillThreshold: null, Configuration: { EventType: 'Form Submit', Channel: 'Web' } },
        { ID: id('goal-bounce'), Name: 'Bounce rate', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.65, Configuration: { EventType: 'Custom', Channel: 'Web', Custom: { EventName: 'bounce' } } },
        { ID: id('goal-checkout-errors'), Name: 'Checkout errors', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.02, Configuration: { EventType: 'Custom', Channel: 'Product', Custom: { EventName: 'checkout-error' } } },
    ],
    renewalSplitTest: {
        ID: id('split-test:renewal'), Key: 'renewal', Name: 'Annual Renewal Value Headline', Slug: 'annual-renewal-value-headline', TargetKind: 'Page', PartitionStrategy: 'Random', Status: 'Completed',
        Description: 'Value-led renewal headline vs. the plain renewal ask. Completed; Treatment B promoted.', MinSampleSizePerVariant: 250, ConfidenceThreshold: 0.95, AttributionWindowHours: 336,
        StartedDaysAgo: 40, EndedDaysAgo: 12, HoldoutPct: 0, WinnerVariantKey: 'B', PageKey: 'renew', CampaignCode: 'renewal-2027',
        Configuration: { SnapshotIntervalMinutes: 240, AutoPromoteWinner: true, AutoKillOnGuardrailBreach: true },
        Variants: [
            { ID: id('variant:renewal:A'), VariantKey: 'A', Name: 'Renew your membership', IsControl: true, IsHoldout: false, TrafficWeight: 50, ConversionRate: 0.055 },
            { ID: id('variant:renewal:B'), VariantKey: 'B', Name: 'Keep your member pricing', IsControl: false, IsHoldout: false, TrafficWeight: 50, ConversionRate: 0.105 },
        ],
        Goals: [
            { ID: id('goal:renewal:checkout'), Name: 'Renewal Checkout', GoalRole: 'Primary', Direction: 'Maximize', GuardrailKillThreshold: null, Configuration: { EventType: 'Checkout Complete', Channel: 'Web' } },
            { ID: id('goal:renewal:bounce'), Name: 'Renewal bounce rate', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.6, Configuration: { EventType: 'Custom', Channel: 'Web', Custom: { EventName: 'bounce' } } },
        ],
    },
    webinarSplitTest: {
        ID: id('split-test:webinar'), Key: 'webinar', Name: 'Webinar Registration Form Length', Slug: 'webinar-registration-form-length', TargetKind: 'Page', PartitionStrategy: 'Random', Status: 'Paused',
        Description: 'Nine-field vs. three-field webinar registration. Paused mid-flight while the Form Abandonment guardrail sits in its warning band.',
        // Both arms clear MinSampleSizePerVariant (~240 exposed each), so the engine's guardrail kill switch is ARMED for them.
        MinSampleSizePerVariant: 200, ConfidenceThreshold: 0.95, AttributionWindowHours: 72, StartedDaysAgo: 21, PausedDaysAgo: 6, HoldoutPct: 0, PageKey: 'webinars', CampaignCode: 'spring-webinars',
        Configuration: {
            SnapshotIntervalMinutes: 60, AutoPromoteWinner: false, AutoKillOnGuardrailBreach: true,
            Custom: { PauseReason: 'Paused manually: Form Abandonment on control A crossed the dashboard warning threshold (25%, a Web Studio display setting) but is still inside the engine kill threshold (35%).' },
        },
        Variants: [
            { ID: id('variant:webinar:A'), VariantKey: 'A', Name: 'Full 9-field form', IsControl: true, IsHoldout: false, TrafficWeight: 50, ConversionRate: 0.24, AbandonRate: 0.29, FieldCount: 9 },
            { ID: id('variant:webinar:B'), VariantKey: 'B', Name: 'Short 3-field form', IsControl: false, IsHoldout: false, TrafficWeight: 50, ConversionRate: 0.31, AbandonRate: 0.17, FieldCount: 3 },
        ],
        Goals: [
            { ID: id('goal:webinar:register'), Name: 'Webinar Registration', GoalRole: 'Primary', Direction: 'Maximize', GuardrailKillThreshold: null, Configuration: { EventType: 'Form Submit', Channel: 'Web' } },
            { ID: id('goal:webinar:abandon'), Name: 'Form Abandonment', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.35, Configuration: { EventType: 'Custom', Channel: 'Web', Custom: { EventName: 'form-abandon', GuardrailWarningThreshold: 0.25 } } },
        ],
    },
    /**
     * Six-path Thompson Sampling test on Enterprise Team Passes: control A plus five distinct offer /
     * layout challengers. The bandit explores uniformly (1/6 each) for `UniformExplorationDays`, then
     * shifts traffic toward the leader D and runner-up C. `TrafficWeight` is the bandit's CURRENT
     * allocation (sums to 100); every arm — even the lowest-weight F — clears MinSampleSizePerVariant.
     * `ConversionRate`, `BounceRate` and `CheckoutErrorRate` are the designed per-exposure rates.
     */
    teamPassesSplitTest: {
        ID: id('split-test:teamPasses'), Key: 'teamPasses', Name: 'Enterprise Team Passes Offer & Layout', Slug: 'enterprise-team-passes-6way', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling', Status: 'Running',
        Description: 'Six offer and layout paths for enterprise team passes. Running; the bandit has shifted traffic toward the interactive seat bundler (D).',
        MinSampleSizePerVariant: 120, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedDaysAgo: 28, HoldoutPct: 0, PageKey: 'teams', CampaignCode: 'team-passes-2027',
        Configuration: {
            BanditMinWeightFloor: 0.05, SnapshotIntervalMinutes: 60, AutoPromoteWinner: false, AutoKillOnGuardrailBreach: true,
            Custom: { UniformExplorationDays: 14, RampExponent: 0.5, ExposeRate: 0.96 },
        },
        Variants: [
            { ID: id('variant:teamPasses:A'), VariantKey: 'A', Name: 'Standard Team Seat Grid', IsControl: true, IsHoldout: false, TrafficWeight: 5, ConversionRate: 0.065, BounceRate: 0.44, CheckoutErrorRate: 0.01 },
            { ID: id('variant:teamPasses:B'), VariantKey: 'B', Name: 'Volume Tier Calculator', IsControl: false, IsHoldout: false, TrafficWeight: 5.021, ConversionRate: 0.095, BounceRate: 0.39, CheckoutErrorRate: 0.012 },
            { ID: id('variant:teamPasses:C'), VariantKey: 'C', Name: 'Executive ROI Brief + 5-Pack', IsControl: false, IsHoldout: false, TrafficWeight: 7.534, ConversionRate: 0.138, BounceRate: 0.35, CheckoutErrorRate: 0.009 },
            { ID: id('variant:teamPasses:D'), VariantKey: 'D', Name: 'Interactive Seat Bundler + Priority Workshop', IsControl: false, IsHoldout: false, TrafficWeight: 72.438, ConversionRate: 0.185, BounceRate: 0.28, CheckoutErrorRate: 0.008 },
            { ID: id('variant:teamPasses:E'), VariantKey: 'E', Name: 'All-Inclusive VIP Team Pass', IsControl: false, IsHoldout: false, TrafficWeight: 5.007, ConversionRate: 0.082, BounceRate: 0.41, CheckoutErrorRate: 0.014 },
            { ID: id('variant:teamPasses:F'), VariantKey: 'F', Name: 'Early-Bird Invoice Request Path', IsControl: false, IsHoldout: false, TrafficWeight: 5, ConversionRate: 0.052, BounceRate: 0.47, CheckoutErrorRate: 0.018 },
        ],
        Goals: [
            { ID: id('goal:teamPasses:checkout'), Name: 'Team Pass Checkout', GoalRole: 'Primary', Direction: 'Maximize', GuardrailKillThreshold: null, Configuration: { EventType: 'Checkout Complete', Channel: 'Product' } },
            { ID: id('goal:teamPasses:bounce'), Name: 'Team Pass Bounce Rate', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.65, Configuration: { EventType: 'Custom', Channel: 'Web', Custom: { EventName: 'bounce' } } },
            { ID: id('goal:teamPasses:checkout-errors'), Name: 'Team Pass Checkout Errors', GoalRole: 'Guardrail', Direction: 'Minimize', GuardrailKillThreshold: 0.03, Configuration: { EventType: 'Custom', Channel: 'Product', Custom: { EventName: 'checkout-error' } } },
        ],
    },
    /**
     * Ten pages. `Domain`: `northstar` (summit.*), `harborline` (events.*) or null (member site).
     * `OnDomain` / `SplitTest` stay for older readers; `SplitTestKey` names the test it carries.
     */
    pages: [
        { Key: 'landing', Name: 'Summit 2027 Landing', Slug: 'summit-2027', Domain: 'northstar', OnDomain: true, Brand: 'northstar', Parent: null, Status: 'Published', PageKind: 'Landing', PageGoal: 'Form Submit', PinKit: true, SplitTest: true, SplitTestKey: 'hero' },
        { Key: 'agenda', Name: 'Summit Agenda & Tracks', Slug: 'agenda-2027', Domain: 'northstar', OnDomain: true, Brand: 'northstar', Parent: null, Status: 'Published', PageKind: 'Event', PageGoal: 'CTA Click', PinKit: true, SplitTest: false, SplitTestKey: null },
        { Key: 'speak', Name: 'Call for Speakers', Slug: 'speak', Domain: 'northstar', OnDomain: true, Brand: 'northstar', Parent: 'landing', Status: 'Draft', PageKind: 'Conversion', PageGoal: 'Form Submit', PinKit: true, SplitTest: false, SplitTestKey: null },
        { Key: 'teams', Name: 'Enterprise Team Passes', Slug: 'team-passes', Domain: 'northstar', OnDomain: true, Brand: 'northstar', Parent: 'landing', Status: 'Published', PageKind: 'Conversion', PageGoal: 'Checkout Complete', PinKit: true, SplitTest: true, SplitTestKey: 'teamPasses' },
        { Key: 'renew', Name: 'Annual Member Renewal 2027', Slug: 'renew', Domain: null, OnDomain: false, Brand: 'northstar', Parent: null, Status: 'Published', PageKind: 'Conversion', PageGoal: 'Checkout Complete', PinKit: true, SplitTest: true, SplitTestKey: 'renewal' },
        { Key: 'partners', Name: 'Partner Ecosystem Directory', Slug: 'partners', Domain: null, OnDomain: false, Brand: 'northstar', Parent: null, Status: 'Draft', PageKind: 'Content', PageGoal: 'CTA Click', PinKit: false, SplitTest: false, SplitTestKey: null },
        { Key: 'webinars', Name: 'Spring Builders Webinar Series', Slug: 'webinars-spring', Domain: null, OnDomain: false, Brand: 'northstar', Parent: null, Status: 'Paused', PageKind: 'Event', PageGoal: 'Form Submit', PinKit: true, SplitTest: true, SplitTestKey: 'webinar' },
        { Key: 'workshops', Name: 'Harborline Workshop Series', Slug: 'workshops', Domain: 'harborline', OnDomain: true, Brand: 'harborline', Parent: null, Status: 'Published', PageKind: 'Event', PageGoal: 'Form Submit', PinKit: true, SplitTest: false, SplitTestKey: null },
        { Key: 'forum', Name: 'Harborline Leadership Forum', Slug: 'leadership-forum', Domain: 'harborline', OnDomain: true, Brand: 'harborline', Parent: null, Status: 'Published', PageKind: 'Event', PageGoal: 'CTA Click', PinKit: true, SplitTest: false, SplitTestKey: null },
        { Key: 'report', Name: 'Annual Impact Report 2026', Slug: 'report-2026', Domain: null, OnDomain: false, Brand: 'northstar', Parent: null, Status: 'Archived', PageKind: 'Content', PageGoal: 'Custom', PinKit: false, SplitTest: false, SplitTestKey: null },
    ],
    /**
     * Named personas. `Identity` lists the confidence progression the visitor walked through
     * (the last entry is the stored `IdentityConfidence`). `Jurisdiction` drives consent.
     */
    namedVisitors: [
        { Key: 'elena', FullName: 'Elena Vance', IdentityConfidence: 'Verified', ResolutionSource: 'Login', LinkToOwner: true, UTMSource: 'newsletter', UTMMedium: 'email', Jurisdiction: 'US', Identity: ['Anonymous', 'Verified'] },
        { Key: 'marcus', FullName: 'Marcus Hale', IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', UTMSource: 'linkedin', UTMMedium: 'social', Jurisdiction: 'GB', Identity: ['Anonymous', 'Self Asserted'] },
        { Key: 'priya', FullName: 'Priya Raman', IdentityConfidence: 'Verified', ResolutionSource: 'Magic Link', UTMSource: 'newsletter', UTMMedium: 'email', Jurisdiction: 'DE', Identity: ['Anonymous', 'Self Asserted', 'Verified'] },
        { Key: 'theo', FullName: 'Theo Brandt', IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', UTMSource: 'search', UTMMedium: 'cpc', Jurisdiction: 'US', Identity: ['Anonymous', 'Self Asserted'] },
        { Key: 'ana', FullName: 'Ana Ruiz', IdentityConfidence: 'Verified', ResolutionSource: 'Checkout', UTMSource: 'partner', UTMMedium: 'referral', Jurisdiction: 'EU', Identity: ['Anonymous', 'Self Asserted', 'Verified'], FullFunnel: true },
        { Key: 'devon', FullName: 'Devon Cole', IdentityConfidence: 'Verified', ResolutionSource: 'Magic Link', UTMSource: 'search', UTMMedium: 'cpc', Jurisdiction: 'US', Identity: ['Anonymous', 'Self Asserted', 'Verified'], FullFunnel: true, AdEntry: true },
    ],
    /** Anonymous, consented showcase visitors (the last one is a crawler whose hits are machine traffic). */
    anonymousShowcaseCount: 6,
    /** BotEventClassifier signals of the showcase crawler. */
    crawler: { UserAgent: 'Mozilla/5.0 (compatible; NorthstarDemoCrawler/1.0; +https://crawler.example/about)', PurposeHeader: null, ExpectedCategory: 'Crawler', ExpectedRule: 'known_crawler_ua' },
    /** Synthetic assigned traffic on the landing page over the 30-day hero test. */
    trafficVisitorCount: 1400,
    /** Renewal-test visitors (returning members; many visit 2–3 times). */
    renewalVisitorCount: 600,
    /** Webinar-test visitors (assigned before the pause) — enough for both arms to clear MinSampleSizePerVariant. */
    webinarVisitorCount: 480,
    /** Team-pass visitors over the 28-day 6-arm bandit (~71 a day: every arm clears MinSampleSizePerVariant during uniform exploration). */
    teamPassesVisitorCount: 2000,
    /** Harborline visitors (no split test; dual-domain traffic). */
    harborlineVisitorCount: 160,
    /**
     * Jurisdiction-aware consent personas (`jurisdiction_auto` consent mode). `ConsentCookie` is the
     * `mj_consent` cookie value they sent (null = no choice yet); `PrivacySignal` = DNT / Sec-GPC.
     */
    consentPersonas: [
        { Key: 'consent-us-default', JurisdictionCode: 'US', CountryCode: 'US', ConsentCookie: null, PrivacySignal: false, State: 'Granted' },
        { Key: 'consent-de-opted-in', JurisdictionCode: 'DE', CountryCode: 'DE', ConsentCookie: 'all', PrivacySignal: false, State: 'Granted' },
        { Key: 'consent-de-no-choice', JurisdictionCode: 'DE', CountryCode: 'DE', ConsentCookie: null, PrivacySignal: false, State: 'Unknown' },
        { Key: 'consent-eu-no-choice', JurisdictionCode: 'EU', CountryCode: 'FR', ConsentCookie: null, PrivacySignal: false, State: 'Unknown' },
        { Key: 'consent-gb-declined', JurisdictionCode: 'GB', CountryCode: 'GB', ConsentCookie: 'none', PrivacySignal: false, State: 'Denied' },
        { Key: 'consent-us-gpc', JurisdictionCode: 'US', CountryCode: 'US', ConsentCookie: null, PrivacySignal: true, State: 'Denied' },
    ],
    /**
     * Machine traffic aligned with the server `BotEventClassifier`: each row's signals classify as
     * `ExpectedCategory` / `ExpectedRule`. Their events carry real arm IDs (and even conversions)
     * so a statistic that forgot `IsMachineEvent` would visibly change.
     */
    machineVisitors: [
        { Key: 'bot-link-scanner', UserAgent: 'Mozilla/5.0 (compatible; SafeLinks-Demo/2.0; +https://scanner.example)', PurposeHeader: null, ExpectedCategory: 'LinkScanner', ExpectedRule: 'link_scanner_or_unfurler_ua', TestKey: 'renewal', Arm: 'A', Events: ['Page View', 'Split Test Expose', 'Page CTA'] },
        { Key: 'bot-headless', UserAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36', PurposeHeader: null, ExpectedCategory: 'HeadlessBrowser', ExpectedRule: 'headless_automation_ua', TestKey: 'hero', Arm: 'B', Events: ['Page View', 'Split Test Expose', 'Form Start', 'Form Submit', 'Checkout Start', 'Checkout Complete'] },
        { Key: 'bot-http-client', UserAgent: 'python-requests/2.32.3', PurposeHeader: null, ExpectedCategory: 'HttpClient', ExpectedRule: 'http_client_library_ua', TestKey: 'hero', Arm: 'A', Events: ['Page View', 'Form Submit'] },
        { Key: 'bot-prefetch', UserAgent: WEB_STUDIO_HUMAN_USER_AGENT, PurposeHeader: 'prefetch', ExpectedCategory: 'Prefetch', ExpectedRule: 'prefetch_or_preview_header', TestKey: 'hero', Arm: 'H', Events: ['Page View'] },
        { Key: 'bot-missing-ua', UserAgent: '', PurposeHeader: null, ExpectedCategory: 'MissingUserAgent', ExpectedRule: 'missing_user_agent', TestKey: 'webinar', Arm: 'A', Events: ['Page View', 'Split Test Expose', 'Form Submit'] },
    ],
    /** A GDPR Art. 17 `/forget` request turned this former registrant into an anonymized tombstone. */
    gdprTombstone: { Key: 'gdpr-erased-registrant', ErasedDaysAgo: 9, ErasureRequestKey: 'forget-req-demo-0001', ErasureBasis: 'GDPR Art. 17 erasure via /forget' },
    /** Visitors with no tracking consent (never assigned, no events). */
    unconsentedVisitors: { Unknown: 18, Denied: 7 },
    rngSeed: 20270302,
});

// ── Catalogs (one row per brand / domain / split test) ────────────────────────────────────────

/** Both brands with their kit, kit versions and assets. */
export function ListWebStudioBrands() {
    const w = WEB_STUDIO_WORLD;
    return [
        { Key: 'northstar', Brand: w.brand, Kit: w.brandKit, Versions: w.brandKitVersions, Assets: w.brandKitAssets, DomainKey: 'northstar' },
        { Key: 'harborline', Brand: w.secondaryBrand, Kit: w.secondaryBrandKit, Versions: w.secondaryBrandKitVersions, Assets: w.secondaryBrandKitAssets, DomainKey: 'harborline' },
    ];
}

/** Both verified domains with the brand they belong to and the page served at their root. */
export function ListWebStudioDomains() {
    const w = WEB_STUDIO_WORLD;
    return [
        { Key: 'northstar', BrandKey: 'northstar', DefaultPageKey: 'landing', ...w.domain },
        { Key: 'harborline', BrandKey: 'harborline', DefaultPageKey: 'workshops', ...w.secondaryDomain },
    ];
}

/** The four split tests (hero, renewal, webinar, teamPasses) in one shape: { Key, Test, Variants, Goals, PageKey }. */
export function ListWebStudioSplitTests() {
    const w = WEB_STUDIO_WORLD;
    return [
        { Key: 'hero', Test: { ...w.splitTest, Key: 'hero', CampaignCode: 'summit-2027', PageKey: 'landing' }, Variants: w.variants, Goals: w.goals, PageKey: 'landing' },
        { Key: 'renewal', Test: w.renewalSplitTest, Variants: w.renewalSplitTest.Variants, Goals: w.renewalSplitTest.Goals, PageKey: 'renew' },
        { Key: 'webinar', Test: w.webinarSplitTest, Variants: w.webinarSplitTest.Variants, Goals: w.webinarSplitTest.Goals, PageKey: 'webinars' },
        { Key: 'teamPasses', Test: w.teamPassesSplitTest, Variants: w.teamPassesSplitTest.Variants, Goals: w.teamPassesSplitTest.Goals, PageKey: 'teams' },
    ];
}

function splitTestEntry(testKey) {
    const entry = ListWebStudioSplitTests().find((t) => t.Key === testKey);
    if (!entry) throw new Error(`Unknown Web Studio split test '${testKey}'`);
    return entry;
}

function pageDef(pageKey) {
    const page = WEB_STUDIO_WORLD.pages.find((p) => p.Key === pageKey);
    if (!page) throw new Error(`Unknown Web Studio page '${pageKey}'`);
    return page;
}

/**
 * The immutable configuration snapshot of one brand-kit version (`MJ: Brand Kit Versions.Configuration`):
 * `{ Style, GenerationPolicy, NeverInvent, EditorialVoice, WebTokens }` — the `BrandKitEngine` shape.
 * Built only from module constants and returned as a deep clone: it never shares a mutable reference
 * with the live kit (or with any other snapshot), so editing either afterwards cannot alter it.
 */
export function BuildBrandKitVersionConfiguration(brandKey, versionNumber) {
    const style = KIT_VERSION_STYLES[brandKey]?.[versionNumber];
    const editorial = KIT_VERSION_EDITORIAL[brandKey];
    if (!style || !editorial) throw new Error(`Unknown brand kit version ${brandKey} v${versionNumber}`);
    return structuredClone({
        Style: { Palette: style.Palette, Typography: style.Typography, ImageryStyle: editorial.ImageryStyle },
        GenerationPolicy: editorial.GenerationPolicy,
        NeverInvent: editorial.NeverInvent,
        EditorialVoice: editorial.EditorialVoice,
        WebTokens: style.WebTokens,
    });
}

/**
 * The frozen asset references of one brand-kit version (`MJ: Brand Kit Versions.AssetSnapshot`), in
 * the exact item shape `BrandKitEngine` captures at publish time
 * (`{ AssetID, FileID, Name, AssetType, IsPrimary, PublicURL?, AltText? }`) — primary and dark-mode
 * logos alike. Every call returns fresh objects.
 */
export function BuildBrandKitVersionAssetSnapshot(brandKey, versionNumber) {
    if (!KIT_VERSION_STYLES[brandKey]?.[versionNumber]) throw new Error(`Unknown brand kit version ${brandKey} v${versionNumber}`);
    return BRAND_LOGOS[brandKey].map((logo) => ({
        AssetID: id(logo.AssetKey), FileID: id(logo.FileKey), Name: logo.Name, AssetType: 'Logo', IsPrimary: logo.IsPrimary, PublicURL: toDataUrl(logo.Svg), AltText: logo.AltText,
    }));
}

/** Public URL of a page: on its verified domain, or on the domain-less member site. */
export function WebStudioPageURL(pageKey) {
    const page = pageDef(pageKey);
    if (page.Domain === 'northstar') return `https://${NORTHSTAR_HOST}/${page.Slug}`;
    if (page.Domain === 'harborline') return `https://${HARBORLINE_HOST}/${page.Slug}`;
    return `${MEMBER_SITE_BASE}/${page.Slug}`;
}

/**
 * URL prefixes every synthetic engagement event lives under. Ownership for pruning is NOT inferred
 * from these: only events carrying {@link WEB_STUDIO_SEED_EVENT_MARKER} are ever deleted.
 */
export const WEB_STUDIO_EVENT_URL_PREFIXES = Object.freeze([`https://${NORTHSTAR_HOST}/`, `https://${HARBORLINE_HOST}/`, `${MEMBER_SITE_BASE}/`]);

/** Number of rows the seed writes per table (for logs and assertions). */
export function CountWebStudioWorldPlan() {
    const w = WEB_STUDIO_WORLD;
    const unconsented = w.unconsentedVisitors.Unknown + w.unconsentedVisitors.Denied;
    const tests = ListWebStudioSplitTests();
    const brands = ListWebStudioBrands();
    return {
        Brands: brands.length,
        BrandKits: brands.length,
        PageDomains: ListWebStudioDomains().length,
        Pages: w.pages.length,
        PageVersions: BuildPageVersionPlan().length,
        BrandKitVersions: brands.reduce((n, b) => n + b.Versions.length, 0),
        BrandKitAssets: brands.reduce((n, b) => n + b.Assets.length, 0),
        SplitTests: tests.length,
        SplitTestVariants: tests.reduce((n, t) => n + t.Variants.length, 0),
        SplitTestGoals: tests.reduce((n, t) => n + t.Goals.length, 0),
        Visitors: w.namedVisitors.length + w.anonymousShowcaseCount + w.trafficVisitorCount + w.renewalVisitorCount + w.webinarVisitorCount + w.teamPassesVisitorCount
            + w.harborlineVisitorCount + w.consentPersonas.length + w.machineVisitors.length + 1 + unconsented,
    };
}

// ── Page specs ───────────────────────────────────────────────────────────────────────────────

/** Mount path of the Pages edge router (`PAGES_MOUNT_PATH` in MJServer `pages/PagesEdgeRouter`). */
const PAGES_MOUNT_PATH = '/pages';

/**
 * Domain-safe link to a page on a verified domain: `/pages/domain/<host>/<slug>`, the router's
 * explicit-domain route (and the form the Harborline redirects already target). A bare relative
 * `agenda-2027` would 404 from a domain ROOT, because `/pages/domain/<host>` has no trailing slash
 * and the browser resolves it to `/pages/domain/agenda-2027`.
 */
const domainHref = (host) => (slug) => `${PAGES_MOUNT_PATH}/domain/${host}/${slug}`;
const northstarHref = domainHref(NORTHSTAR_HOST);
const harborlineHref = domainHref(HARBORLINE_HOST);
/** A verified domain's root (`/pages/domain/<host>`), which serves its default page. */
const NORTHSTAR_HOME = `${PAGES_MOUNT_PATH}/domain/${NORTHSTAR_HOST}`;
const HARBORLINE_HOME = `${PAGES_MOUNT_PATH}/domain/${HARBORLINE_HOST}`;
/** Domain-less member-site page link (`/pages/<slug>`). */
const memberHref = (slug) => `${PAGES_MOUNT_PATH}/${slug}`;

const block = (ID, Type, Props) => ({ ID, Type, Props });
/** Nav block; `HomeHref` (the brand mark's link) defaults to `/` in the renderer, so every nav sets its own domain-safe home. */
const navBlock = (BrandName, HomeHref, Links, cta) => block('nav', 'nav', { BrandName, HomeHref, Links, ...(cta ? { CtaLabel: cta.Label, CtaHref: cta.Href } : {}) });
const footerBlock = (Text, LegalName, Links = []) => block('footer', 'footer', { Text, LegalName, Links });
const faqBlock = (Headline, pairs) => block('faq', 'faq', { Headline, Items: pairs.map(([Question, Answer]) => ({ Question, Answer })) });

const NORTHSTAR_FOOTER = footerBlock('Practical sessions you can use on Monday.', 'Northstar Labs (demo)', [{ Label: 'Summit Home', Href: northstarHref('summit-2027') }, { Label: 'Agenda', Href: northstarHref('agenda-2027') }]);
const HARBORLINE_FOOTER = footerBlock('Small rooms. Real practice. Leaders learning from leaders.', 'Harborline Events (demo)', [{ Label: 'Workshops', Href: harborlineHref('workshops') }, { Label: 'Leadership Forum', Href: harborlineHref('leadership-forum') }]);

const SUMMIT_FAQ = faqBlock('Summit questions', [
    ['Who is the summit for?', 'Program leaders and practitioners at member organizations who want **hands-on** sessions.'],
    ['How do the learning tracks work?', 'Pick one primary track when you register; you can join sessions from any track on the day.'],
    ['Can I bring my team?', `Yes. Team passes keep your group together and simplify invoicing. See [Team passes](${northstarHref('team-passes')}).`],
    ['What does early-bird checkout include?', 'The same full-summit access as standard registration; the confirmed agenda lists every session.'],
    ['Is there a virtual option?', 'Keynotes are recorded for registrants; workshops and field visits are in person only.'],
]);

/** Blocks of the full Summit 2027 landing page (version 3+), keyed by block ID. */
function summitLandingBlocks(versionNumber) {
    const headline = versionNumber >= 3 ? 'Build what is next, together' : 'Northstar Summit 2027';
    const subheadline = versionNumber >= 4
        ? 'Three days of hands-on workshops, field visits and peer roundtables — built for program leaders and their teams.'
        : 'Three days of hands-on workshops, field visits and peer roundtables for program leaders.';
    return {
        nav: navBlock('Northstar Labs', NORTHSTAR_HOME, [{ Label: 'Agenda', Href: northstarHref('agenda-2027') }, { Label: 'Team passes', Href: northstarHref('team-passes') }, { Label: 'Register', Href: '#mjp-block-register' }], { Label: 'Register', Href: '#mjp-block-register' }),
        hero: block('hero', 'hero', { Eyebrow: 'Northstar Summit 2027', Headline: headline, Subheadline: subheadline, CtaLabel: 'Reserve your seat', CtaHref: '#mjp-block-register', SecondaryCtaLabel: 'See the agenda', SecondaryCtaHref: northstarHref('agenda-2027') }),
        stats: block('stats', 'stats', { Headline: 'The summit at a glance', Items: [{ Value: '3', Label: 'Days' }, { Value: '4', Label: 'Learning tracks' }, { Value: '2', Label: 'Field-visit afternoons' }, { Value: '1', Label: 'City' }] }),
        tracks: block('tracks', 'split-feature', { Headline: 'Four tracks, one practical agenda', Body: 'Every session ends with something you can try with your team the following week.', Bullets: ['Program design', 'Data & measurement', 'Member experience', 'Leading change'], ImagePosition: 'right', CtaLabel: 'Browse the tracks', CtaHref: northstarHref('agenda-2027') }),
        'field-visits': block('field-visits', 'split-feature', { Headline: 'Field visits and peer roundtables', Body: 'Small groups visit working programs and compare notes in facilitated roundtables.', Bullets: ['Groups of twelve or fewer', 'Facilitated debriefs', 'Shared notes after the summit'], ImagePosition: 'left' }),
        register: block('register', 'form-embed', { Headline: 'Register your interest', FormKey: 'pk_northstar_summit_2027_registration', FallbackText: 'Loading the registration form…', Config: { Steps: 2, Fields: ['FirstName', 'LastName', 'Email', 'Organization', 'Track'], ConsentCheckbox: true } }),
        countdown: block('countdown', 'custom-island', { Component: 'x-countdown', Height: 160, FallbackText: 'Doors open soon.', Config: { Label: 'Doors open in' } }),
        checkout: block('checkout', 'checkout-embed', { Headline: 'Early-bird checkout', CheckoutKey: 'pk_northstar_summit_2027_early_bird', FallbackText: 'Loading secure checkout…', Config: { Sku: 'summit-2027-early-bird' } }),
        faq: SUMMIT_FAQ,
        footer: NORTHSTAR_FOOTER,
    };
}

/** Block order per landing version: v1 launch → v2 islands → v3+ the full 10-block page. */
const SUMMIT_LANDING_LAYOUTS = {
    1: ['nav', 'hero', 'register', 'footer'],
    2: ['nav', 'hero', 'register', 'stats', 'countdown', 'checkout', 'footer'],
    3: ['nav', 'hero', 'stats', 'tracks', 'field-visits', 'register', 'countdown', 'checkout', 'faq', 'footer'],
};

/** Variant overrides: B (hero test treatment) from v2; C (queued team-pass challenger) from v3. */
function summitVariantOverrides(versionNumber) {
    if (versionNumber < 2) return undefined;
    const overrides = { B: { BlockPropOverrides: { hero: { CtaLabel: 'Save my early-bird seat' }, ...(versionNumber >= 3 ? { checkout: { Headline: 'Lock in early-bird pricing' } } : {}) } } };
    if (versionNumber >= 3) {
        overrides.C = {
            Title: 'Northstar Summit 2027 · Team passes',
            BlockPropOverrides: { hero: { Headline: 'Bring your whole team to Summit 2027', CtaLabel: 'Price a team pass', CtaHref: northstarHref('team-passes') } },
            HiddenBlockIDs: ['countdown'],
        };
    }
    return overrides;
}

/**
 * The Summit 2027 landing spec. Version 3+ is the full 10-block page (nav, hero, stats, two
 * split-features, registration form island, countdown island, early-bird checkout island, 5-item FAQ,
 * footer) with Variant B and Variant C overrides; earlier versions are its shorter predecessors.
 */
export function BuildSummitLandingSpec(versionNumber) {
    const blocks = summitLandingBlocks(versionNumber);
    const layout = SUMMIT_LANDING_LAYOUTS[Math.min(versionNumber, 3)] ?? SUMMIT_LANDING_LAYOUTS[1];
    const spec = { SchemaVersion: 1, Layout: 'landing', Blocks: layout.map((key) => blocks[key]) };
    const overrides = summitVariantOverrides(versionNumber);
    if (overrides) spec.VariantOverrides = overrides;
    return spec;
}

const NORTHSTAR_NAV = navBlock('Northstar Labs', NORTHSTAR_HOME, [{ Label: 'Summit 2027', Href: northstarHref('summit-2027') }, { Label: 'Agenda', Href: northstarHref('agenda-2027') }], { Label: 'Register', Href: northstarHref('summit-2027') });
/** Member-site nav: only live destinations (the draft Partners page and the paused webinar series are never linked). */
const MEMBER_NAV = navBlock('Northstar Labs', memberHref('renew'), [{ Label: 'Membership', Href: memberHref('renew') }, { Label: 'Summit 2027', Href: northstarHref('summit-2027') }]);
const HARBORLINE_NAV = navBlock('Harborline Events', HARBORLINE_HOME, [{ Label: 'Workshops', Href: harborlineHref('workshops') }, { Label: 'Leadership Forum', Href: harborlineHref('leadership-forum') }], { Label: 'Register', Href: '#mjp-block-register' });

/**
 * The five challenger paths of the 6-arm team-pass test (control A is the base layout). Each arm
 * changes the hero copy and CTA; some also retitle the page, re-headline the checkout island or hide
 * a block — so every arm renders visibly distinct copy on the first byte.
 */
const TEAM_PASSES_VARIANT_OVERRIDES = Object.freeze({
    B: {
        Title: 'Enterprise Team Passes · Volume tiers',
        BlockPropOverrides: {
            hero: { Headline: 'See your volume tier before you check out', Subheadline: 'Enter a seat count and the calculator shows the tier your delegation qualifies for.', CtaLabel: 'Calculate my team tier' },
            stats: { Headline: 'How the volume calculator works', Items: [{ Value: '1', Label: 'Seat count to enter' }, { Value: '1', Label: 'Tier shown instantly' }, { Value: '4', Label: 'Tracks to split across' }] },
        },
    },
    C: {
        Title: 'Enterprise Team Passes · Executive brief',
        BlockPropOverrides: {
            hero: { Eyebrow: 'For executive sponsors', Headline: 'Make the case with the executive ROI brief', Subheadline: 'A one-page brief for your sponsor plus a five-seat pack in a single checkout.', CtaLabel: 'Get the brief and 5-pack' },
            'team-checkout': { Headline: 'Five-seat pack checkout' },
        },
    },
    D: {
        Title: 'Enterprise Team Passes · Build your bundle',
        BlockPropOverrides: {
            hero: { Headline: 'Bundle your seats and reserve a priority workshop', Subheadline: 'Assign seats across the four tracks, then hold a priority workshop slot for your team.', CtaLabel: 'Build my seat bundle' },
            'team-checkout': { Headline: 'Seat bundle checkout', Config: { Mode: 'bundler', IncludesPriorityWorkshop: true } },
        },
        HiddenBlockIDs: ['stats'],
    },
    E: {
        Title: 'Enterprise Team Passes · VIP team pass',
        BlockPropOverrides: {
            hero: { Headline: 'One all-inclusive VIP pass for the whole team', Subheadline: 'Sessions, field visits and roundtables bundled into a single team pass.', CtaLabel: 'Choose the VIP team pass' },
        },
    },
    F: {
        Title: 'Enterprise Team Passes · Request an invoice',
        BlockPropOverrides: {
            hero: { Eyebrow: 'Pay by invoice', Headline: 'Request an invoice for your team', Subheadline: 'Send the seat count to finance first; pay by invoice once it is approved.', CtaLabel: 'Request a team invoice' },
            'team-checkout': { Headline: 'Invoice request' },
        },
        HiddenBlockIDs: ['faq'],
    },
});

/** Spec builders for every page other than the Summit landing page (pure data). */
const PAGE_SPEC_BUILDERS = {
    agenda: () => ({ SchemaVersion: 1, Layout: 'landing', Blocks: [
        NORTHSTAR_NAV,
        block('hero', 'hero', { Eyebrow: 'Summit 2027', Headline: 'Summit Agenda & Tracks', Subheadline: 'Four tracks across three days. Sessions are added here as speakers confirm.', CtaLabel: 'Register', CtaHref: northstarHref('summit-2027') }),
        block('tracks', 'rich-text', { Heading: 'Learning tracks', Markdown: '- **Program design** — from idea to pilot\n- **Data & measurement** — evidence your board trusts\n- **Member experience** — journeys that keep people\n- **Leading change** — bringing your team along' }),
        faqBlock('Agenda questions', [['When is the full agenda published?', 'Sessions appear as speakers confirm them.'], ['Can I switch tracks?', 'Yes, on the day, space permitting.']]),
        block('cta', 'cta', { Headline: 'Pick your track and register', ButtonLabel: 'Register', ButtonHref: northstarHref('summit-2027'), Tone: 'primary' }),
        NORTHSTAR_FOOTER,
    ] }),
    speak: () => ({ SchemaVersion: 1, Blocks: [
        NORTHSTAR_NAV,
        block('hero', 'hero', { Eyebrow: 'Summit 2027', Headline: 'Call for Speakers', Subheadline: 'Share a practice other program leaders can use.', CtaLabel: 'Submit a proposal', CtaHref: '#mjp-block-cfp' }),
        block('guidelines', 'rich-text', { Heading: 'What we look for', Markdown: 'Workshops with a **hands-on** exercise, honest lessons learned, and material attendees can reuse.' }),
        block('cfp', 'form-embed', { Headline: 'Submit a proposal', FormKey: 'pk_northstar_summit_2027_call_for_speakers', FallbackText: 'Loading the proposal form…' }),
        NORTHSTAR_FOOTER,
    ] }),
    teams: () => ({ SchemaVersion: 1, Layout: 'landing', Blocks: [
        NORTHSTAR_NAV,
        block('hero', 'hero', { Eyebrow: 'Summit 2027', Headline: 'Enterprise Team Passes', Subheadline: 'One checkout for your whole delegation, one contact for invoicing.', CtaLabel: 'Start a team checkout', CtaHref: '#mjp-block-team-checkout' }),
        block('stats', 'stats', { Headline: 'How team passes work', Items: [{ Value: '1', Label: 'Invoice' }, { Value: '1', Label: 'Group coordinator' }, { Value: '4', Label: 'Tracks to split across' }] }),
        block('team-checkout', 'checkout-embed', { Headline: 'Team checkout', CheckoutKey: 'pk_northstar_summit_2027_team_pass', FallbackText: 'Loading secure checkout…' }),
        faqBlock('Team pass questions', [['Can I name attendees later?', 'Yes, until the published name-change deadline.'], ['Do team members pick their own tracks?', 'Yes, each attendee chooses a primary track.']]),
        NORTHSTAR_FOOTER,
    ], VariantOverrides: structuredClone(TEAM_PASSES_VARIANT_OVERRIDES) }),
    renew: () => ({ SchemaVersion: 1, Layout: 'landing', Blocks: [
        MEMBER_NAV,
        block('hero', 'hero', { Eyebrow: 'Membership 2027', Headline: 'Renew your Northstar membership', Subheadline: 'Keep your member access to the summit, webinars and the peer directory.', CtaLabel: 'Renew now', CtaHref: '#mjp-block-renew-checkout' }),
        block('stats', 'stats', { Headline: 'Your membership includes', Items: [{ Value: '12', Label: 'Monthly webinars' }, { Value: '1', Label: 'Summit registration window' }, { Value: '1', Label: 'Peer directory listing' }] }),
        block('renew-checkout', 'checkout-embed', { Headline: 'Renew in two minutes', CheckoutKey: 'pk_northstar_member_renewal_2027', FallbackText: 'Loading secure checkout…' }),
        faqBlock('Renewal questions', [['When does my renewal take effect?', 'Immediately after checkout.'], ['Can my organization pay?', 'Yes, choose invoice at checkout.']]),
        block('footer', 'footer', { Text: 'Northstar Labs membership (demo).', LegalName: 'Northstar Labs (demo)', Links: [] }),
    ], VariantOverrides: { B: { BlockPropOverrides: { hero: { Headline: 'Keep your member pricing — renew in two minutes', CtaLabel: 'Keep my member pricing' } } } } }),
    partners: () => ({ SchemaVersion: 1, Blocks: [
        MEMBER_NAV,
        block('hero', 'hero', { Headline: 'Partner Ecosystem Directory', Subheadline: 'Organizations that build with Northstar Labs members (draft listing).', CtaLabel: 'Apply to be listed', CtaHref: '#mjp-block-apply' }),
        block('program', 'split-feature', { Headline: 'How the directory works', Body: 'Listings are reviewed by the programs team before they go live.', Bullets: ['Reviewed listings only', 'No paid placement'], ImagePosition: 'right' }),
        block('apply', 'cta', { Headline: 'List your organization', ButtonLabel: 'Apply', ButtonHref: '#mjp-block-program', Tone: 'surface' }),
        block('footer', 'footer', { Text: 'Northstar Labs partners (demo).', LegalName: 'Northstar Labs (demo)', Links: [] }),
    ] }),
    webinars: () => ({ SchemaVersion: 1, Blocks: [
        MEMBER_NAV,
        block('hero', 'hero', { Eyebrow: 'Spring Builders', Headline: 'Spring Builders Webinar Series', Subheadline: 'Six live sessions for builders of member programs.', CtaLabel: 'Save your seat', CtaHref: '#mjp-block-register' }),
        block('register', 'form-embed', { Headline: 'Register for the series', FormKey: 'pk_northstar_spring_webinars', FallbackText: 'Loading the registration form…', Config: { FieldCount: 9 } }),
        block('sessions', 'rich-text', { Heading: 'Sessions', Markdown: 'Session topics are published as presenters confirm them.' }),
        block('footer', 'footer', { Text: 'Northstar Labs webinars (demo).', LegalName: 'Northstar Labs (demo)', Links: [] }),
    ], VariantOverrides: { B: { BlockPropOverrides: { register: { Headline: 'Save your seat in three fields', Config: { FieldCount: 3 } } } } } }),
    workshops: () => ({ SchemaVersion: 1, Layout: 'landing', Blocks: [
        HARBORLINE_NAV,
        block('hero', 'hero', { Eyebrow: 'Harborline Workshop Series', Headline: 'Hands-on workshops by the water', Subheadline: 'Small-group practice sessions for team leads and emerging managers.', CtaLabel: 'Register for a workshop', CtaHref: '#mjp-block-register', SecondaryCtaLabel: 'Leadership Forum', SecondaryCtaHref: harborlineHref('leadership-forum') }),
        block('format', 'split-feature', { Headline: 'Practice, not lectures', Body: 'Each workshop pairs a short framing talk with facilitated practice in small groups.', Bullets: ['Small facilitated groups', 'Take-home practice guides', 'Follow-up peer circle'], ImagePosition: 'left' }),
        block('register', 'form-embed', { Headline: 'Register for a workshop', FormKey: 'pk_harborline_workshops_registration', FallbackText: 'Loading the registration form…' }),
        faqBlock('Workshop questions', [['Who facilitates?', 'Facilitators are listed on each workshop once confirmed.'], ['Is there homework?', 'A short practice guide you can use with your own team.']]),
        HARBORLINE_FOOTER,
    ] }),
    forum: () => ({ SchemaVersion: 1, Layout: 'landing', Blocks: [
        HARBORLINE_NAV,
        block('hero', 'hero', { Eyebrow: 'Harborline Events', Headline: 'Harborline Leadership Forum', Subheadline: 'A day of peer roundtables for leaders of growing teams.', CtaLabel: 'Request an invitation', CtaHref: '#mjp-block-cta' }),
        block('stats', 'stats', { Headline: 'The forum format', Items: [{ Value: '1', Label: 'Day' }, { Value: '6', Label: 'Roundtables' }] }),
        block('cta', 'cta', { Headline: 'Join the next forum', Body: 'Invitations open to workshop alumni first.', ButtonLabel: 'Request an invitation', ButtonHref: harborlineHref('workshops'), Tone: 'accent' }),
        faqBlock('Forum questions', [['Who attends?', 'Leaders of growing teams, many of them workshop alumni.'], ['Is it recorded?', 'No. Roundtables are off the record.']]),
        HARBORLINE_FOOTER,
    ] }),
    report: () => ({ SchemaVersion: 1, Blocks: [
        MEMBER_NAV,
        block('hero', 'hero', { Headline: 'Annual Impact Report 2026', Subheadline: 'Archived: what the community built together last year.' }),
        block('body', 'rich-text', { Heading: 'Highlights', Markdown: 'This archived report is part of the **Web Studio demo world**. Everything here is synthetic.' }),
        block('stats', 'stats', { Items: [{ Value: '4', Label: 'Programs piloted' }, { Value: '2', Label: 'Regional summits' }] }),
        block('footer', 'footer', { Text: 'Northstar Labs (demo)', LegalName: 'Northstar Labs (demo)', Links: [] }),
    ] }),
};

/** The spec of any page version (the landing page evolves by version; the others are stable). */
export function BuildPageSpec(pageKey, versionNumber = 1) {
    if (pageKey === 'landing') return BuildSummitLandingSpec(versionNumber);
    const builder = PAGE_SPEC_BUILDERS[pageKey];
    if (!builder) throw new Error(`No spec builder for Web Studio page '${pageKey}'`);
    return builder();
}

/** Page versions per page: [VersionNumber, Status, DaysAgo]. */
const PAGE_VERSION_PLAN = {
    landing: [[1, 'Superseded', 45], [2, 'Superseded', 34], [3, 'Published', 29], [4, 'Draft', 1]],
    agenda: [[1, 'Superseded', 38], [2, 'Published', 30]],
    speak: [[1, 'Draft', 3]],
    // Published the day before the 6-arm team-pass test started (28 days ago).
    teams: [[1, 'Published', 29]],
    renew: [[1, 'Superseded', 90], [2, 'Published', 40]],
    partners: [[1, 'Draft', 12]],
    webinars: [[1, 'Published', 75]],
    workshops: [[1, 'Published', 50]],
    forum: [[1, 'Superseded', 48], [2, 'Published', 20]],
    report: [[1, 'Archived', 200]],
};

/**
 * The kit version a page version pins: the brand's newest NON-draft kit version published on or
 * before the page version went live. Drafts and unpinned pages pin nothing.
 */
function pinnedKitVersionFor(page, status, daysAgo) {
    if (!page.PinKit || status === 'Draft') return null;
    const brand = ListWebStudioBrands().find((b) => b.Key === page.Brand);
    const candidates = brand.Versions.filter((v) => v.Status !== 'Draft' && v.DaysAgo >= daysAgo).sort((a, b) => a.DaysAgo - b.DaysAgo);
    return candidates[0] ?? null;
}

/**
 * Every page version: `{ ID, PageKey, VersionNumber, Status, DaysAgo, BrandKey, PinnedKitVersion }`
 * where `PinnedKitVersion` is the pinned kit-version row (or null).
 */
export function BuildPageVersionPlan() {
    return WEB_STUDIO_WORLD.pages.flatMap((page) => PAGE_VERSION_PLAN[page.Key].map(([VersionNumber, Status, DaysAgo]) => ({
        ID: id(`page-version:${page.Key}:${VersionNumber}`), PageKey: page.Key, VersionNumber, Status, DaysAgo, BrandKey: page.Brand,
        PinnedKitVersion: pinnedKitVersionFor(page, Status, DaysAgo),
    })));
}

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

/** Like the server engine: a holdout arm is measured over ASSIGNED visitors (it is never exposed). */
const armDenominator = (arm) => (arm.IsHoldout ? (arm.Assigned ?? 0) : arm.Exposed);

function drawPosteriors(arms, rand) {
    return arms.map((a) => {
        const alpha = 1 + a.Conversions;
        const beta = 1 + Math.max(0, armDenominator(a) - a.Conversions);
        return Array.from({ length: SNAPSHOT_MONTE_CARLO_SAMPLES }, () => {
            const g1 = sampleGamma(alpha, rand);
            const g2 = sampleGamma(beta, rand);
            return g1 / (g1 + g2);
        });
    });
}

/** P(best) wins over the competing (non-holdout) arms only. */
function countWins(arms, draws, direction) {
    const active = arms.map((_, i) => i).filter((i) => !arms[i].IsHoldout);
    const wins = arms.map(() => 0);
    for (let s = 0; s < SNAPSHOT_MONTE_CARLO_SAMPLES; s++) {
        let best = active[0];
        for (const i of active.slice(1)) if (direction === 'Minimize' ? draws[i][s] < draws[best][s] : draws[i][s] > draws[best][s]) best = i;
        wins[best]++;
    }
    return wins;
}

function twoProportionPValue(arm, control) {
    if (arm === control || arm.IsHoldout || arm.Exposed <= 0 || control.Exposed <= 0) return null;
    const pooled = (arm.Conversions + control.Conversions) / (arm.Exposed + control.Exposed);
    const variance = pooled * (1 - pooled) * (1 / arm.Exposed + 1 / control.Exposed);
    return variance > 0 ? round6(erfc(Math.abs(arm.Conversions / arm.Exposed - control.Conversions / control.Exposed) / Math.sqrt(variance) / Math.SQRT2)) : 1;
}

/**
 * Per-arm statistics for one goal: `{ [variantKey]: { Rate, PBest, PValue, Low, High } }`.
 * Holdout arms (`IsHoldout`) are measured over assigned visitors and never compete: `PBest` and
 * `PValue` are null for them, as in the server StatisticsEngine.
 */
export function ComputeArmStatistics(arms, direction, seed) {
    const rand = seededRandom(seed);
    const draws = drawPosteriors(arms, rand);
    const wins = countWins(arms, draws, direction);
    const control = arms.find((a) => a.IsControl && !a.IsHoldout) ?? arms.find((a) => !a.IsHoldout) ?? arms[0];
    const result = {};
    arms.forEach((a, i) => {
        const sorted = [...draws[i]].sort((x, y) => x - y);
        const n = sorted.length - 1;
        const denominator = armDenominator(a);
        result[a.Key] = {
            Rate: denominator > 0 ? round6(a.Conversions / denominator) : 0,
            PBest: a.IsHoldout ? null : round6(wins[i] / SNAPSHOT_MONTE_CARLO_SAMPLES),
            PValue: twoProportionPValue(a, control),
            Low: round6(sorted[Math.floor(0.025 * n)]),
            High: round6(sorted[Math.ceil(0.975 * n)]),
        };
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
const RENEWAL_UTM = { UTMSource: 'renewal-notice', UTMMedium: 'email', ReferrerHost: `mail.${WEB_STUDIO_DEMO_DOMAIN}` };
const WEBINAR_UTM = { UTMSource: 'newsletter', UTMMedium: 'email', ReferrerHost: `mail.${WEB_STUDIO_DEMO_DOMAIN}` };
const HARBORLINE_UTM = [
    { UTMSource: 'harborline-newsletter', UTMMedium: 'email', ReferrerHost: `mail.${WEB_STUDIO_SECONDARY_DEMO_DOMAIN}` },
    { UTMSource: 'linkedin', UTMMedium: 'social', ReferrerHost: 'social.example' },
];

/** Jurisdiction → locale hints; EU/EEA/UK jurisdictions run opt-in consent (they sent `mj_consent=all`). */
const JURISDICTIONS = {
    US: { CountryCode: 'US', Locale: 'en-US', Timezone: 'America/Chicago', OptIn: false },
    GB: { CountryCode: 'GB', Locale: 'en-GB', Timezone: 'Europe/London', OptIn: true },
    DE: { CountryCode: 'DE', Locale: 'de-DE', Timezone: 'Europe/Berlin', OptIn: true },
    EU: { CountryCode: 'FR', Locale: 'fr-FR', Timezone: 'Europe/Paris', OptIn: true },
};
const JURISDICTION_MIX = [['US', 0.7], ['GB', 0.12], ['DE', 0.1], ['EU', 0.08]];

function pickWeighted(r, entries, weightOf) {
    let acc = 0;
    for (const entry of entries) {
        acc += weightOf(entry);
        if (r < acc) return entry;
    }
    return entries[entries.length - 1];
}

const pickUtm = (r) => pickWeighted(r, UTM_MIX, (u) => u.Weight);
const pickJurisdiction = (r) => pickWeighted(r, JURISDICTION_MIX, ([, w]) => w)[0];

/**
 * Resolves the database IDs traffic references, falling back to the world's deterministic IDs.
 * Accepts the legacy flat keys (`test`, `variantA`, `variantB`, `landingPage`, `agendaPage`, …),
 * optional `variantH` / `renewalTest` / `renewalVariantA` / `webinarTest` / `teamPassesTest` /
 * `teamPassesVariantA`…`teamPassesVariantF` and `pages: { [key]: id }`.
 */
export function ResolveTrafficIDs(ids = {}) {
    const w = WEB_STUDIO_WORLD;
    const arm = (testKey, variantKey, legacy) => ids[legacy] ?? splitTestEntry(testKey).Variants.find((v) => v.VariantKey === variantKey).ID;
    return {
        pagesEntity: ids.pagesEntity ?? id('entity:MJ: Pages'),
        usersEntity: ids.usersEntity ?? id('entity:MJ: Users'),
        owner: ids.owner ?? w.owner.ID,
        tests: { hero: ids.test ?? w.splitTest.ID, renewal: ids.renewalTest ?? w.renewalSplitTest.ID, webinar: ids.webinarTest ?? w.webinarSplitTest.ID, teamPasses: ids.teamPassesTest ?? w.teamPassesSplitTest.ID },
        arms: {
            hero: { A: arm('hero', 'A', 'variantA'), B: arm('hero', 'B', 'variantB'), H: arm('hero', 'H', 'variantH') },
            renewal: { A: arm('renewal', 'A', 'renewalVariantA'), B: arm('renewal', 'B', 'renewalVariantB') },
            webinar: { A: arm('webinar', 'A', 'webinarVariantA'), B: arm('webinar', 'B', 'webinarVariantB') },
            teamPasses: Object.fromEntries(w.teamPassesSplitTest.Variants.map((v) => [v.VariantKey, arm('teamPasses', v.VariantKey, `teamPassesVariant${v.VariantKey}`)])),
        },
        pages: Object.fromEntries(w.pages.map((p) => [p.Key, ids.pages?.[p.Key] ?? ids[`${p.Key}Page`] ?? id(`page:${p.Key}`)])),
    };
}

/**
 * Generates visitors, assignments and engagement events for all four split tests, the Harborline
 * pages, the consent personas, machine traffic and the GDPR tombstone, relative to `now`. `ids`
 * supplies resolved database IDs (see {@link ResolveTrafficIDs}). Returns plain rows keyed by table.
 */
export function BuildTraffic(now, ids) {
    const ctx = { now, ids: ResolveTrafficIDs(ids), visitors: [], assignments: [], events: [], checkoutCount: 0 };
    addHeroTraffic(ctx);
    addRenewalTraffic(ctx);
    addWebinarTraffic(ctx);
    addTeamPassesTraffic(ctx);
    addHarborlineTraffic(ctx);
    addConsentPersonas(ctx);
    addMachineVisitors(ctx);
    addGdprTombstone(ctx);
    addUnconsentedVisitors(ctx);
    alignVisitorTimelines(ctx);
    return { Visitors: ctx.visitors, Assignments: ctx.assignments, Events: ctx.events };
}

/** Attribution touch captured from one engagement event. */
const eventTouch = (e) => ({ CapturedAt: e.OccurredAt.toISOString(), PageURL: e.PageURL, ReferrerHost: e.ReferrerHost, UTMSource: e.UTMSource, UTMMedium: e.UTMMedium, UTMCampaign: e.UTMCampaign });

/**
 * Derives every visitor's `FirstSeenAt` / `LastSeenAt` and touch attribution from its COMPLETE event
 * journey (every brand and domain), so no event precedes `FirstSeenAt` or follows `LastSeenAt`. When
 * an earlier touch exists — Devon's paid-search click, Marcus's Harborline visit — it becomes the
 * first touch and the start of the identity timeline.
 */
function alignVisitorTimelines(ctx) {
    const eventsByVisitor = GroupByUUID(ctx.events, (e) => e.VisitorID);
    for (const visitor of ctx.visitors) {
        const journey = [...(eventsByVisitor.Get(visitor.ID) ?? [])].sort((a, b) => a.OccurredAt - b.OccurredAt);
        if (journey.length === 0) continue;
        const [first, last] = [journey[0], journey[journey.length - 1]];
        if (first.OccurredAt < visitor.FirstSeenAt) {
            visitor.FirstSeenAt = new Date(first.OccurredAt);
            if (visitor.FirstTouchAttribution) visitor.FirstTouchAttribution = JSON.stringify(eventTouch(first));
            restampIdentityStart(visitor);
        }
        if (last.OccurredAt > visitor.LastSeenAt) {
            visitor.LastSeenAt = new Date(last.OccurredAt);
            // The session's campaign attribution carries over; only when and where the last touch happened move.
            if (visitor.LastTouchAttribution) visitor.LastTouchAttribution = JSON.stringify({ ...JSON.parse(visitor.LastTouchAttribution), CapturedAt: last.OccurredAt.toISOString(), PageURL: last.PageURL });
        }
    }
}

/** The identity timeline starts (Anonymous) when the visitor was first seen. */
function restampIdentityStart(visitor) {
    const config = visitor.Configuration ? JSON.parse(visitor.Configuration) : null;
    const timeline = config?.Custom?.IdentityTimeline;
    if (!Array.isArray(timeline) || timeline.length === 0) return;
    timeline[0].At = visitor.FirstSeenAt.toISOString();
    visitor.Configuration = JSON.stringify(config);
}

// ── Row builders (every row of a table has the same columns — the MERGE reads them off row 0) ──

function visitorRow(fields) {
    return {
        ID: null, VisitorKeyHash: null, PrincipalEntityID: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', ResolutionSource: null, ResolvedAt: null,
        EnrichmentProfile: null, TrackingConsentState: 'Granted', FirstTouchAttribution: null, LastTouchAttribution: null, Configuration: null,
        FirstSeenAt: null, LastSeenAt: null, IsErased: false, ...fields,
    };
}

function assignmentRow(ctx, testKey, armKey, personKey, visitorID, fields) {
    return {
        ID: id(testKey === 'hero' ? `assignment:${personKey}` : `assignment:${testKey}:${personKey}`), SplitTestID: ctx.ids.tests[testKey], SplitTestVariantID: ctx.ids.arms[testKey][armKey],
        SubjectKind: 'Visitor', VisitorID: visitorID, SubjectKey: FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: visitorID }), EntityID: null, RecordID: null, PromotedFromVisitorID: null,
        AssignmentSource: 'Bandit', AssignedAt: null, FirstExposedAt: null, LastExposedAt: null, ExposureCount: 0, ...fields,
    };
}

/** The pre-canonical SubjectKey earlier seed runs wrote (`visitor:<uuid>`); reseeding rewrites it in place. */
export const LegacyVisitorSubjectKey = (visitorID) => `visitor:${String(visitorID).toLowerCase()}`;

/** Parses an event `Properties` value (object, JSON string or null) into a plain object. */
function propertiesObject(value) {
    if (value == null || value === '') return {};
    if (typeof value === 'object') return { ...value };
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/** True when an event's `Properties` carry the Web Studio seed's positive ownership marker. */
export function IsWebStudioSeedOwnedEvent(event) {
    return propertiesObject(event?.Properties)[WEB_STUDIO_SEED_EVENT_MARKER_PROPERTY] === WEB_STUDIO_SEED_EVENT_MARKER;
}

/** One event row (all synthetic). */
function eventRow(ctx, key, fields) {
    return {
        ID: id(`event:${key}`), VisitorID: null, PrincipalEntityID: null, PrincipalRecordID: null, EventType: 'Page View', Channel: 'Web', SourceEntityID: null, SourceRecordID: null,
        SplitTestID: null, SplitTestVariantID: null, CampaignCode: 'summit-2027', UTMSource: null, UTMMedium: null, UTMCampaign: null, ClickID: null, ReferrerHost: null, PageURL: null,
        SessionID: null, IsMachineEvent: false, Properties: null, OccurredAt: null, ...fields,
        // Positive seed ownership: only rows carrying this marker are ever pruned by a later seed run.
        Properties: JSON.stringify({ ...propertiesObject(fields.Properties), [WEB_STUDIO_SEED_EVENT_MARKER_PROPERTY]: WEB_STUDIO_SEED_EVENT_MARKER }),
    };
}

function touch(at, pageURL, utm, campaign) {
    return { CapturedAt: new Date(at).toISOString(), PageURL: pageURL, ReferrerHost: utm.ReferrerHost, UTMSource: utm.UTMSource, UTMMedium: utm.UTMMedium, UTMCampaign: campaign };
}

/** Visitor `Configuration` for a consented human in `jurisdiction` (opt-in jurisdictions sent `mj_consent=all`). */
function consentedConfiguration(jurisdiction, extraCustom = {}) {
    const j = JURISDICTIONS[jurisdiction];
    return {
        ConsentCategories: { Analytics: true, Marketing: true }, GlobalPrivacyControl: false, Locale: j.Locale, Timezone: j.Timezone,
        Custom: { Jurisdiction: { Code: jurisdiction, CountryCode: j.CountryCode, ConsentMode: 'jurisdiction_auto', ConsentCookie: j.OptIn ? 'all' : null }, ...extraCustom },
    };
}

const emailFor = (fullName) => `${fullName.toLowerCase().replace(/\s+/g, '.')}@${WEB_STUDIO_DEMO_DOMAIN}`;

// ── Hero test (Running · Thompson Sampling · A / B / Holdout H) ──────────────────────────────

/** Everyone in the hero test: traffic first (older), then the showcase visitors (most recent activity). */
function buildRoster(w) {
    const roster = [];
    for (let i = 0; i < w.trafficVisitorCount; i++) roster.push({ Key: `traffic-${i}`, Kind: 'traffic' });
    for (let i = 0; i < w.anonymousShowcaseCount; i++) roster.push({ Key: `anon-${i + 1}`, Kind: i === w.anonymousShowcaseCount - 1 ? 'crawler' : 'showcase' });
    for (const n of w.namedVisitors) roster.push({ Key: n.Key, Kind: 'named', Named: n });
    return roster;
}

function addHeroTraffic(ctx) {
    const w = WEB_STUDIO_WORLD;
    const rand = seededRandom(w.rngSeed);
    const roster = buildRoster(w);
    const hero = { start: ctx.now - w.splitTest.StartedDaysAgo * DAY_MS, rosterLength: roster.length, rand };
    roster.forEach((person, index) => addHeroPerson(ctx, hero, person, index));
}

/**
 * Thompson Sampling ramp: the holdout keeps its fixed share; among competing arms the bandit
 * shifts traffic from 50/50 toward B (≈80% by the end) as B's posterior pulls ahead.
 */
function pickHeroArm(person, progress, rand) {
    if (person.Kind === 'traffic' && rand() < WEB_STUDIO_WORLD.splitTest.HoldoutPct / 100) return 'H';
    return rand() < 0.5 + 0.3 * progress ? 'B' : 'A';
}

function addHeroPerson(ctx, hero, person, index) {
    const { rand } = hero;
    const isShowcase = person.Kind !== 'traffic';
    // Showcase + named visitors are the newest activity (named last → newest); traffic ends 4h ago.
    const rank = hero.rosterLength - 1 - index;
    const assignedAt = isShowcase ? ctx.now - (12 + rank * 9) * MINUTE_MS : hero.start + Math.pow(rand(), 0.85) * (ctx.now - hero.start - 4 * HOUR_MS);
    const progress = clamp01((assignedAt - hero.start) / (ctx.now - hero.start));
    const arm = pickHeroArm(person, progress, rand);
    const utm = person.Named ? (UTM_MIX.find((u) => u.UTMSource === person.Named.UTMSource) ?? UTM_MIX[0]) : pickUtm(rand());
    const jurisdiction = person.Named?.Jurisdiction ?? pickJurisdiction(rand());
    const visitorID = id(`visitor:${person.Key}`);
    const visitor = buildHeroVisitorRow(ctx, person, visitorID, assignedAt, utm, jurisdiction);
    ctx.visitors.push(visitor);
    if (person.Kind === 'crawler') {
        addCrawlerEvents(ctx, visitorID, assignedAt, arm);
        return;
    }
    const exposed = arm !== 'H' && (person.Named || person.Kind === 'showcase' ? true : rand() < 0.93);
    const firstExposedAt = exposed ? assignedAt + (2 + rand() * 20) * SECOND_MS : null;
    const exposureTimes = exposed ? heroExposureTimes(ctx, person, firstExposedAt, 1 + Math.floor(rand() * 3)) : [];
    const assignment = assignmentRow(ctx, 'hero', arm, person.Key, visitorID, {
        AssignedAt: new Date(assignedAt), FirstExposedAt: exposed ? new Date(exposureTimes[0]) : null,
        LastExposedAt: exposed ? new Date(exposureTimes[exposureTimes.length - 1]) : null, ExposureCount: exposureTimes.length,
    });
    ctx.assignments.push(assignment);
    const visit = { person, visitor, assignment, visitorID, assignedAt, firstExposedAt, exposureTimes, arm, utm, rand, ramp: 0.8 + 0.4 * progress };
    if (arm === 'H') addHoldoutVisitEvents(ctx, visit);
    else addHeroVisitEvents(ctx, visit);
}

/** Showcase visitors are recent, so their visit unfolds over minutes instead of hours. */
const heroPace = (person) => (person.Kind === 'traffic' ? 1 : 0.12);
/** Latest moment a hero event may occur (just before `now`). */
const heroEventCeiling = (ctx) => ctx.now - 30 * SECOND_MS;

/** When each of a visitor's `count` hero exposures happened: the first, then returns to the hero block. */
function heroExposureTimes(ctx, person, firstExposedAt, count) {
    const gap = REPEAT_EXPOSURE_GAP_MS * heroPace(person);
    return Array.from({ length: count }, (_, k) => Math.min(heroEventCeiling(ctx), firstExposedAt + k * gap));
}

/** Identity confidence timeline: each stage the visitor reached, with when and how. */
function identityTimeline(named, assignedAt) {
    const offsets = { Anonymous: 0, 'Self Asserted': 6 * MINUTE_MS, Verified: 10 * MINUTE_MS };
    return named.Identity.map((stage, i) => ({
        Confidence: stage, At: new Date(assignedAt + offsets[stage]).toISOString(),
        Source: i === 0 ? null : stage === 'Self Asserted' && named.ResolutionSource !== 'Form Submit' ? 'Form Submit' : named.ResolutionSource,
    }));
}

function buildHeroVisitorRow(ctx, person, visitorID, assignedAt, utm, jurisdiction) {
    const named = person.Named;
    const landingURL = `${WebStudioPageURL('landing')}?utm_source=${utm.UTMSource}&utm_medium=${utm.UTMMedium}&utm_campaign=summit-2027`;
    const lastSeen = Math.min(ctx.now - MINUTE_MS, assignedAt + DAY_MS);
    const first = touch(assignedAt, landingURL, utm, 'summit-2027');
    const last = { ...first, CapturedAt: new Date(lastSeen).toISOString(), PageURL: WebStudioPageURL('agenda') };
    const resolvedAt = new Date(assignedAt + 10 * MINUTE_MS);
    const custom = named ? { IdentityTimeline: identityTimeline(named, assignedAt) } : {};
    return visitorRow({
        ID: visitorID, VisitorKeyHash: visitorKeyHash(person.Key),
        PrincipalEntityID: named?.LinkToOwner ? ctx.ids.usersEntity : null, PrincipalRecordID: named?.LinkToOwner ? ctx.ids.owner : null,
        IdentityConfidence: named ? named.IdentityConfidence : 'Anonymous', ResolutionSource: named ? named.ResolutionSource : null, ResolvedAt: named ? resolvedAt : null,
        EnrichmentProfile: named ? JSON.stringify({ Provider: 'Northstar Demo Enrichment', MatchedAt: resolvedAt.toISOString(), Confidence: 0.92, FullName: named.FullName, Email: emailFor(named.FullName), CompanyName: 'Synthetic Member Org', CompanyDomain: WEB_STUDIO_DEMO_DOMAIN }) : null,
        FirstTouchAttribution: JSON.stringify(first), LastTouchAttribution: JSON.stringify(last),
        Configuration: JSON.stringify(consentedConfiguration(jurisdiction, custom)),
        FirstSeenAt: new Date(assignedAt), LastSeenAt: new Date(lastSeen),
    });
}

function heroLanding(ctx, v, armKey) {
    return {
        SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.landing, PageURL: WebStudioPageURL('landing'), SessionID: `ws-session-${v.person.Key}`,
        UTMSource: v.utm.UTMSource, UTMMedium: v.utm.UTMMedium, UTMCampaign: 'summit-2027', ReferrerHost: v.utm.ReferrerHost, VisitorID: v.visitorID,
        SplitTestID: ctx.ids.tests.hero, SplitTestVariantID: ctx.ids.arms.hero[armKey],
    };
}

const principalOf = (ctx, person) => (person.Named?.LinkToOwner ? { PrincipalEntityID: ctx.ids.usersEntity, PrincipalRecordID: ctx.ids.owner } : {});

/** Paid-search entry touch that precedes Devon's landing-page visit (multi-touch attribution). */
function addAdEntryEvent(ctx, v, landing) {
    const clickID = `gclid-demo-${v.person.Key}`;
    ctx.events.push(eventRow(ctx, `${v.person.Key}:ad-click`, {
        VisitorID: v.visitorID, EventType: 'Custom', Channel: 'Ad', PageURL: `${landing.PageURL}?utm_source=search&utm_medium=cpc&utm_campaign=summit-2027`,
        UTMSource: 'search', UTMMedium: 'cpc', UTMCampaign: 'summit-2027', ClickID: clickID, ReferrerHost: 'search.example', SessionID: landing.SessionID,
        Properties: JSON.stringify({ EventName: 'ad-click', Network: 'search.example', AdGroup: 'summit-2027-brand' }), OccurredAt: new Date(v.assignedAt - 40 * SECOND_MS),
    }));
}

function addHeroVisitEvents(ctx, v) {
    const { person, visitor, assignment, assignedAt, firstExposedAt, arm, rand } = v;
    const landing = heroLanding(ctx, v, arm);
    const principal = principalOf(ctx, person);
    const at = (ms) => new Date(Math.min(heroEventCeiling(ctx), ms));
    const pace = heroPace(person);
    if (person.Named?.AdEntry) addAdEntryEvent(ctx, v, landing);
    ctx.events.push(eventRow(ctx, `${person.Key}:view`, { ...landing, ...principal, EventType: 'Page View', OccurredAt: at(assignedAt) }));
    if (firstExposedAt == null) return;
    const rate = WEB_STUDIO_WORLD.variants.find((x) => x.VariantKey === arm).ConversionRate * v.ramp;
    const willConvert = person.Named ? person.Named.Key !== 'theo' : rand() < rate;
    const willBounce = !willConvert && rand() < 0.44;
    // Bounced visitors leave cleanly at +9s without repeat exposures or downstream page views.
    const exposureTimes = willBounce ? [v.exposureTimes[0]] : v.exposureTimes;
    assignment.LastExposedAt = new Date(exposureTimes[exposureTimes.length - 1]);
    assignment.ExposureCount = exposureTimes.length;
    exposureTimes.forEach((exposedAt, k) => {
        ctx.events.push(eventRow(ctx, k === 0 ? `${person.Key}:expose` : `${person.Key}:expose:${k}`, { ...landing, ...principal, EventType: 'Split Test Expose', Properties: { ExposureNumber: k + 1 }, OccurredAt: new Date(exposedAt) }));
    });
    if (willConvert) {
        const submitAt = firstExposedAt + (3 + rand() * 40) * pace * MINUTE_MS;
        ctx.events.push(eventRow(ctx, `${person.Key}:form-start`, { ...landing, ...principal, EventType: 'Form Start', OccurredAt: at(submitAt - 2 * pace * MINUTE_MS) }));
        ctx.events.push(eventRow(ctx, `${person.Key}:form-submit`, { ...landing, ...principal, EventType: 'Form Submit', Properties: JSON.stringify({ FormKey: 'pk_northstar_summit_2027_registration' }), OccurredAt: at(submitAt) }));
        addCheckoutEvents(ctx, person, landing, principal, submitAt, rand, at, pace);
    } else if (willBounce) {
        const bounceAt = at(firstExposedAt + 9 * SECOND_MS);
        visitor.LastSeenAt = bounceAt;
        if (visitor.LastTouchAttribution) visitor.LastTouchAttribution = JSON.stringify({ ...JSON.parse(visitor.LastTouchAttribution), CapturedAt: bounceAt.toISOString(), PageURL: WebStudioPageURL('landing') });
        ctx.events.push(eventRow(ctx, `${person.Key}:bounce`, { ...landing, ...principal, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'bounce', DwellSeconds: Math.round(3 + rand() * 9) }), OccurredAt: bounceAt }));
        return;
    }
    if (rand() < 0.35 || person.Kind !== 'traffic') {
        ctx.events.push(eventRow(ctx, `${person.Key}:agenda`, { VisitorID: v.visitorID, ...principal, EventType: 'Page View', SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.agenda, PageURL: WebStudioPageURL('agenda'), SessionID: landing.SessionID, OccurredAt: at(firstExposedAt + (5 + rand() * 50) * pace * MINUTE_MS) }));
    }
}

/**
 * Holdout visitors see the unchanged page and are NEVER exposed (no `Split Test Expose`, no
 * `FirstExposedAt`); their organic registrations are still attributed to `H` so the lift vs.
 * no-test can be measured over assigned visitors.
 */
function addHoldoutVisitEvents(ctx, v) {
    const { person, visitor, assignedAt, rand } = v;
    const landing = heroLanding(ctx, v, 'H');
    const at = (ms) => new Date(Math.min(ctx.now - 30 * SECOND_MS, ms));
    ctx.events.push(eventRow(ctx, `${person.Key}:view`, { ...landing, EventType: 'Page View', OccurredAt: at(assignedAt) }));
    const holdout = WEB_STUDIO_WORLD.variants.find((x) => x.IsHoldout);
    if (rand() < holdout.ConversionRate * v.ramp) {
        const submitAt = assignedAt + (4 + rand() * 30) * MINUTE_MS;
        ctx.events.push(eventRow(ctx, `${person.Key}:form-start`, { ...landing, EventType: 'Form Start', OccurredAt: at(submitAt - 2 * MINUTE_MS) }));
        ctx.events.push(eventRow(ctx, `${person.Key}:form-submit`, { ...landing, EventType: 'Form Submit', Properties: JSON.stringify({ FormKey: 'pk_northstar_summit_2027_registration' }), OccurredAt: at(submitAt) }));
    } else if (rand() < 0.4) {
        const bounceAt = at(assignedAt + 9 * SECOND_MS);
        visitor.LastSeenAt = bounceAt;
        if (visitor.LastTouchAttribution) visitor.LastTouchAttribution = JSON.stringify({ ...JSON.parse(visitor.LastTouchAttribution), CapturedAt: bounceAt.toISOString(), PageURL: WebStudioPageURL('landing') });
        ctx.events.push(eventRow(ctx, `${person.Key}:bounce`, { ...landing, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'bounce', DwellSeconds: Math.round(3 + rand() * 9) }), OccurredAt: bounceAt }));
    }
}

/**
 * A third of registrants add the early-bird checkout; ~5% of those checkouts log an error (Product
 * channel). Full-funnel personas (Ana, Devon) always complete checkout.
 */
function addCheckoutEvents(ctx, person, landing, principal, submitAt, rand, at, pace) {
    const fullFunnel = person.Named?.FullFunnel === true;
    if (rand() >= 0.34 && !fullFunnel) return;
    const checkout = { ...landing, ...principal, Channel: 'Product' };
    ctx.events.push(eventRow(ctx, `${person.Key}:checkout-start`, { ...checkout, EventType: 'Checkout Start', OccurredAt: at(submitAt + 4 * pace * MINUTE_MS) }));
    // An exact ~5% of non-persona checkouts fail (quota, not chance) so the guardrail always has data.
    if (!fullFunnel && quota(ctx.checkoutCount++) < 0.05) {
        ctx.events.push(eventRow(ctx, `${person.Key}:checkout-error`, { ...checkout, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'checkout-error', Code: 'card_declined' }), OccurredAt: at(submitAt + 6 * pace * MINUTE_MS) }));
        return;
    }
    ctx.events.push(eventRow(ctx, `${person.Key}:checkout-complete`, { ...checkout, EventType: 'Checkout Complete', Properties: JSON.stringify({ Item: 'Early-bird registration' }), OccurredAt: at(submitAt + 7 * pace * MINUTE_MS) }));
}

/** BotEventClassifier signals stamped on a machine event's `Properties`. */
const machineProperties = (signals, extra = {}) => JSON.stringify({ UserAgent: signals.UserAgent, PurposeHeader: signals.PurposeHeader, ClassifierCategory: signals.ExpectedCategory, ClassifierRule: signals.ExpectedRule, ...extra });

/** The crawler: two machine-classified hits (a page view and an exposure) that every statistic excludes. */
function addCrawlerEvents(ctx, visitorID, seenAt, arm) {
    const base = { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.landing, PageURL: WebStudioPageURL('landing'), IsMachineEvent: true, SessionID: 'ws-session-crawler', Properties: machineProperties(WEB_STUDIO_WORLD.crawler, { UserAgentClass: 'crawler' }) };
    ctx.events.push(eventRow(ctx, 'crawler:view', { ...base, EventType: 'Page View', OccurredAt: new Date(seenAt) }));
    ctx.events.push(eventRow(ctx, 'crawler:expose', { ...base, EventType: 'Split Test Expose', SplitTestID: ctx.ids.tests.hero, SplitTestVariantID: ctx.ids.arms.hero[arm], OccurredAt: new Date(seenAt + 2 * SECOND_MS) }));
}

// ── Renewal test (Completed · winner B · returning visitors) ─────────────────────────────────

function addRenewalTraffic(ctx) {
    const w = WEB_STUDIO_WORLD;
    const t = w.renewalSplitTest;
    const rand = seededRandom(w.rngSeed + 101);
    const window = { start: ctx.now - t.StartedDaysAgo * DAY_MS, end: ctx.now - t.EndedDaysAgo * DAY_MS };
    const armCounts = { A: 0, B: 0 };
    for (let i = 0; i < w.renewalVisitorCount; i++) {
        const arm = rand() < 0.5 ? 'A' : 'B';
        addRenewalVisitor(ctx, { i, arm, j: armCounts[arm]++, rand, window });
    }
}

/** 1–3 visits: returning members always see the SAME arm (sticky assignment across sessions). */
function renewalVisitTimes(rand, window) {
    const first = window.start + rand() * (window.end - window.start) * 0.8;
    const count = 1 + Math.floor(rand() * 3);
    const times = [first];
    for (let k = 1; k < count; k++) times.push(Math.min(window.end - HOUR_MS, times[k - 1] + (1 + rand() * 3) * DAY_MS));
    return times;
}

function addRenewalVisitor(ctx, r) {
    const t = WEB_STUDIO_WORLD.renewalSplitTest;
    const key = `renewal-${r.i}`;
    const visitorID = id(`visitor:${key}`);
    const times = renewalVisitTimes(r.rand, r.window);
    const last = times[times.length - 1];
    const url = WebStudioPageURL('renew');
    ctx.visitors.push(visitorRow({
        ID: visitorID, VisitorKeyHash: visitorKeyHash(key), FirstTouchAttribution: JSON.stringify(touch(times[0], `${url}?utm_source=renewal-notice&utm_medium=email`, RENEWAL_UTM, t.CampaignCode)),
        LastTouchAttribution: JSON.stringify(touch(last, url, RENEWAL_UTM, t.CampaignCode)), Configuration: JSON.stringify(consentedConfiguration('US', { ReturningVisits: times.length })),
        FirstSeenAt: new Date(times[0]), LastSeenAt: new Date(last + 5 * MINUTE_MS),
    }));
    ctx.assignments.push(assignmentRow(ctx, 'renewal', r.arm, key, visitorID, {
        AssignmentSource: 'Hash', AssignedAt: new Date(times[0]), FirstExposedAt: new Date(times[0] + 5 * SECOND_MS), LastExposedAt: new Date(last + 5 * SECOND_MS), ExposureCount: times.length,
    }));
    const base = { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.renew, PageURL: url, SplitTestID: ctx.ids.tests.renewal, SplitTestVariantID: ctx.ids.arms.renewal[r.arm], CampaignCode: t.CampaignCode, UTMSource: RENEWAL_UTM.UTMSource, UTMMedium: RENEWAL_UTM.UTMMedium, UTMCampaign: t.CampaignCode, ReferrerHost: RENEWAL_UTM.ReferrerHost };
    times.forEach((at, k) => {
        const session = { ...base, SessionID: `ws-renew-${r.i}-${k}`, Properties: JSON.stringify({ VisitNumber: k + 1 }) };
        ctx.events.push(eventRow(ctx, `${key}:view:${k}`, { ...session, EventType: 'Page View', OccurredAt: new Date(at) }));
        ctx.events.push(eventRow(ctx, `${key}:expose:${k}`, { ...session, EventType: 'Split Test Expose', OccurredAt: new Date(at + 5 * SECOND_MS) }));
    });
    const lastSession = { ...base, SessionID: `ws-renew-${r.i}-${times.length - 1}` };
    const rate = t.Variants.find((v) => v.VariantKey === r.arm).ConversionRate;
    if (quota(r.j) < rate) {
        ctx.events.push(eventRow(ctx, `${key}:checkout-start`, { ...lastSession, EventType: 'Checkout Start', OccurredAt: new Date(last + 2 * MINUTE_MS) }));
        ctx.events.push(eventRow(ctx, `${key}:checkout-complete`, { ...lastSession, EventType: 'Checkout Complete', Properties: JSON.stringify({ Item: 'Membership renewal 2027' }), OccurredAt: new Date(last + 4 * MINUTE_MS) }));
    } else if (times.length === 1 && r.rand() < 0.38) {
        ctx.events.push(eventRow(ctx, `${key}:bounce`, { ...lastSession, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'bounce', DwellSeconds: Math.round(4 + r.rand() * 8) }), OccurredAt: new Date(last + 12 * SECOND_MS) }));
    }
}

// ── Webinar test (Paused · Form Abandonment guardrail in its warning band) ───────────────────

function addWebinarTraffic(ctx) {
    const w = WEB_STUDIO_WORLD;
    const t = w.webinarSplitTest;
    const rand = seededRandom(w.rngSeed + 202);
    const start = ctx.now - t.StartedDaysAgo * DAY_MS;
    const pausedAt = ctx.now - t.PausedDaysAgo * DAY_MS;
    const armCounts = { A: 0, B: 0 };
    for (let i = 0; i < w.webinarVisitorCount; i++) {
        const arm = rand() < 0.5 ? 'A' : 'B';
        const assignedAt = start + rand() * (pausedAt - start - HOUR_MS);
        addWebinarVisitor(ctx, { i, arm, j: armCounts[arm]++, assignedAt, rand });
    }
}

function addWebinarVisitor(ctx, r) {
    const t = WEB_STUDIO_WORLD.webinarSplitTest;
    const variant = t.Variants.find((v) => v.VariantKey === r.arm);
    const key = `webinar-${r.i}`;
    const visitorID = id(`visitor:${key}`);
    const url = WebStudioPageURL('webinars');
    const exposedAt = r.assignedAt + 4 * SECOND_MS;
    ctx.visitors.push(visitorRow({
        ID: visitorID, VisitorKeyHash: visitorKeyHash(key), FirstTouchAttribution: JSON.stringify(touch(r.assignedAt, url, WEBINAR_UTM, t.CampaignCode)),
        LastTouchAttribution: JSON.stringify(touch(r.assignedAt, url, WEBINAR_UTM, t.CampaignCode)), Configuration: JSON.stringify(consentedConfiguration(pickJurisdiction(r.rand()))),
        FirstSeenAt: new Date(r.assignedAt), LastSeenAt: new Date(r.assignedAt + 20 * MINUTE_MS),
    }));
    ctx.assignments.push(assignmentRow(ctx, 'webinar', r.arm, key, visitorID, { AssignmentSource: 'Hash', AssignedAt: new Date(r.assignedAt), FirstExposedAt: new Date(exposedAt), LastExposedAt: new Date(exposedAt), ExposureCount: 1 }));
    const base = { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.webinars, PageURL: url, SplitTestID: ctx.ids.tests.webinar, SplitTestVariantID: ctx.ids.arms.webinar[r.arm], CampaignCode: t.CampaignCode, UTMSource: WEBINAR_UTM.UTMSource, UTMMedium: WEBINAR_UTM.UTMMedium, UTMCampaign: t.CampaignCode, ReferrerHost: WEBINAR_UTM.ReferrerHost, SessionID: `ws-webinar-${r.i}` };
    ctx.events.push(eventRow(ctx, `${key}:view`, { ...base, EventType: 'Page View', OccurredAt: new Date(r.assignedAt) }));
    ctx.events.push(eventRow(ctx, `${key}:expose`, { ...base, EventType: 'Split Test Expose', OccurredAt: new Date(exposedAt) }));
    const outcome = quota(r.j);
    if (outcome >= variant.ConversionRate + variant.AbandonRate) return;
    ctx.events.push(eventRow(ctx, `${key}:form-start`, { ...base, EventType: 'Form Start', Properties: JSON.stringify({ FieldCount: variant.FieldCount }), OccurredAt: new Date(exposedAt + 30 * SECOND_MS) }));
    if (outcome < variant.ConversionRate) {
        ctx.events.push(eventRow(ctx, `${key}:form-submit`, { ...base, EventType: 'Form Submit', Properties: JSON.stringify({ FormKey: 'pk_northstar_spring_webinars', FieldCount: variant.FieldCount }), OccurredAt: new Date(exposedAt + 3 * MINUTE_MS) }));
    } else {
        const completed = 1 + Math.floor(r.rand() * (variant.FieldCount - 1));
        ctx.events.push(eventRow(ctx, `${key}:form-abandon`, { ...base, EventType: 'Custom', Properties: JSON.stringify({ EventName: 'form-abandon', FieldsCompleted: completed, FieldCount: variant.FieldCount }), OccurredAt: new Date(exposedAt + 2 * MINUTE_MS) }));
    }
}

// ── Team-pass test (Running · 6-arm Thompson Sampling · adaptive ramp toward D) ──────────────

/** Delay between a team-pass visitor's page view and the variant's `Split Test Expose`. */
const TEAM_PASSES_EXPOSE_DELAY_MS = 3 * SECOND_MS; // the variant block renders on the first paint
/** Share of team-pass visitors who return to the variant within the same visit (a second exposure). */
const TEAM_PASSES_REPEAT_EXPOSURE_SHARE = 0.3; // ~1 in 3 scroll back up to the bundler / calculator

/**
 * The bandit's allocation across the six team-pass arms `daysSinceStart` days into the test:
 * exactly uniform (1/6 each) during `UniformExplorationDays`, then a concave ramp (`RampExponent`)
 * toward each arm's current `TrafficWeight` — so traffic shifts quickly toward the leader D and the
 * runner-up C once the posteriors separate. Shares always sum to 1.
 */
export function TeamPassesBanditShares(daysSinceStart) {
    const t = WEB_STUDIO_WORLD.teamPassesSplitTest;
    const { UniformExplorationDays: explore, RampExponent: exponent } = t.Configuration.Custom;
    const ramp = Math.pow(clamp01((daysSinceStart - explore) / (t.StartedDaysAgo - explore)), exponent);
    return Object.fromEntries(t.Variants.map((v) => [v.VariantKey, (1 - ramp) / t.Variants.length + (ramp * v.TrafficWeight) / 100]));
}

function addTeamPassesTraffic(ctx) {
    const w = WEB_STUDIO_WORLD;
    const t = w.teamPassesSplitTest;
    const rand = seededRandom(w.rngSeed + 404);
    const start = ctx.now - t.StartedDaysAgo * DAY_MS;
    // Assignment stops 4h before "now" so every visit (and its attribution) has fully played out.
    const span = ctx.now - start - 4 * HOUR_MS;
    const exposedCounts = Object.fromEntries(t.Variants.map((v) => [v.VariantKey, 0]));
    for (let i = 0; i < w.teamPassesVisitorCount; i++) {
        // Stratified in time (steady daily volume), chronological by index.
        const assignedAt = start + ((i + rand()) / w.teamPassesVisitorCount) * span;
        const shares = TeamPassesBanditShares((assignedAt - start) / DAY_MS);
        const variant = pickWeighted(rand(), t.Variants, (v) => shares[v.VariantKey]);
        const exposed = rand() < t.Configuration.Custom.ExposeRate;
        addTeamPassesVisitor(ctx, { i, variant, assignedAt, exposed, j: exposed ? exposedCounts[variant.VariantKey]++ : -1, rand });
    }
}

function addTeamPassesVisitor(ctx, r) {
    const t = WEB_STUDIO_WORLD.teamPassesSplitTest;
    const v = r.variant;
    const key = `teams-${r.i}`;
    const visitorID = id(`visitor:${key}`);
    const utm = pickUtm(r.rand());
    const url = WebStudioPageURL('teams');
    const firstExposedAt = r.assignedAt + TEAM_PASSES_EXPOSE_DELAY_MS;
    const outcome = r.exposed ? quota(r.j) : 1;
    const willConvert = r.exposed && outcome < v.ConversionRate;
    const willError = r.exposed && !willConvert && outcome < v.ConversionRate + v.CheckoutErrorRate;
    const willBounce = r.exposed && !willConvert && !willError && r.rand() < v.BounceRate / (1 - v.ConversionRate - v.CheckoutErrorRate);
    // Bounced visitors leave after 9 seconds and never emit a repeat exposure 4 minutes later.
    const repeatExposure = r.exposed && !willBounce && r.rand() < TEAM_PASSES_REPEAT_EXPOSURE_SHARE;
    const exposureTimes = r.exposed ? (repeatExposure ? [firstExposedAt, firstExposedAt + REPEAT_EXPOSURE_GAP_MS] : [firstExposedAt]) : [];
    const lastSeenAt = willBounce ? firstExposedAt + 9 * SECOND_MS : r.assignedAt + 20 * MINUTE_MS;
    const first = touch(r.assignedAt, `${url}?utm_source=${utm.UTMSource}&utm_medium=${utm.UTMMedium}&utm_campaign=${t.CampaignCode}`, utm, t.CampaignCode);
    ctx.visitors.push(visitorRow({
        ID: visitorID, VisitorKeyHash: visitorKeyHash(key), FirstTouchAttribution: JSON.stringify(first), LastTouchAttribution: JSON.stringify({ ...first, PageURL: url }),
        Configuration: JSON.stringify(consentedConfiguration(pickJurisdiction(r.rand()))), FirstSeenAt: new Date(r.assignedAt), LastSeenAt: new Date(lastSeenAt),
    }));
    ctx.assignments.push(assignmentRow(ctx, 'teamPasses', v.VariantKey, key, visitorID, {
        AssignedAt: new Date(r.assignedAt), FirstExposedAt: r.exposed ? new Date(exposureTimes[0]) : null, LastExposedAt: r.exposed ? new Date(exposureTimes.at(-1)) : null, ExposureCount: exposureTimes.length,
    }));
    const base = {
        VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.teams, PageURL: url, SplitTestID: ctx.ids.tests.teamPasses, SplitTestVariantID: ctx.ids.arms.teamPasses[v.VariantKey],
        CampaignCode: t.CampaignCode, UTMSource: utm.UTMSource, UTMMedium: utm.UTMMedium, UTMCampaign: t.CampaignCode, ReferrerHost: utm.ReferrerHost, SessionID: `ws-teams-${r.i}`,
    };
    ctx.events.push(eventRow(ctx, `${key}:view`, { ...base, EventType: 'Page View', OccurredAt: new Date(r.assignedAt) }));
    exposureTimes.forEach((at, k) => ctx.events.push(eventRow(ctx, k === 0 ? `${key}:expose` : `${key}:expose:${k}`, { ...base, EventType: 'Split Test Expose', Properties: { ExposureNumber: k + 1, Path: v.Name }, OccurredAt: new Date(at) })));
    if (r.exposed) addTeamPassesOutcome(ctx, r, key, base, firstExposedAt, { willConvert, willError, willBounce });
}

/**
 * An exposed visitor's outcome from an exact per-arm quota (designed rates, no clumping): checkout
 * (`ConversionRate`), a failed checkout (`CheckoutErrorRate`), otherwise a bounce at the arm's
 * `BounceRate` (or a plain browse). Arm C is the fixed 5-pack offer so its checkouts always buy 5 seats.
 */
function addTeamPassesOutcome(ctx, r, key, base, exposedAt, flags) {
    const v = r.variant;
    const checkout = { ...base, Channel: 'Product' };
    if (flags.willConvert || flags.willError) {
        ctx.events.push(eventRow(ctx, `${key}:checkout-start`, { ...checkout, EventType: 'Checkout Start', Properties: { Path: v.Name }, OccurredAt: new Date(exposedAt + 4 * MINUTE_MS) }));
    }
    if (flags.willConvert) {
        const seats = v.VariantKey === 'C' ? 5 : 3 + Math.floor(r.rand() * 10);
        ctx.events.push(eventRow(ctx, `${key}:checkout-complete`, { ...checkout, EventType: 'Checkout Complete', Properties: { Item: 'Enterprise team pass', Seats: seats, Path: v.Name }, OccurredAt: new Date(exposedAt + 9 * MINUTE_MS) }));
    } else if (flags.willError) {
        ctx.events.push(eventRow(ctx, `${key}:checkout-error`, { ...checkout, EventType: 'Custom', Properties: { EventName: 'checkout-error', Code: v.VariantKey === 'F' ? 'invoice_validation_failed' : 'card_declined' }, OccurredAt: new Date(exposedAt + 6 * MINUTE_MS) }));
    } else if (flags.willBounce) {
        ctx.events.push(eventRow(ctx, `${key}:bounce`, { ...base, EventType: 'Custom', Properties: { EventName: 'bounce', DwellSeconds: Math.round(3 + r.rand() * 9) }, OccurredAt: new Date(exposedAt + 9 * SECOND_MS) }));
    }
}

// ── Harborline Events (second brand, second domain, no split test) ───────────────────────────

function addHarborlineTraffic(ctx) {
    const w = WEB_STUDIO_WORLD;
    const rand = seededRandom(w.rngSeed + 303);
    const counters = { workshops: 0, forum: 0 };
    for (let i = 0; i < w.harborlineVisitorCount; i++) {
        const pageKey = i % 8 < 5 ? 'workshops' : 'forum';
        addHarborlineVisitor(ctx, { i, pageKey, j: counters[pageKey]++, rand });
    }
    addCrossBrandVisit(ctx);
}

function harborlineEvent(ctx, pageKey, visitorID, extra) {
    return { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages[pageKey], PageURL: WebStudioPageURL(pageKey), CampaignCode: 'harborline-2027', ...extra };
}

function addHarborlineVisitor(ctx, r) {
    const key = `harborline-${r.i}`;
    const visitorID = id(`visitor:${key}`);
    const seenAt = ctx.now - (2 + r.rand() * 25) * DAY_MS;
    const utm = HARBORLINE_UTM[r.rand() < 0.65 ? 0 : 1];
    const url = WebStudioPageURL(r.pageKey);
    ctx.visitors.push(visitorRow({
        ID: visitorID, VisitorKeyHash: visitorKeyHash(key), FirstTouchAttribution: JSON.stringify(touch(seenAt, url, utm, 'harborline-2027')), LastTouchAttribution: JSON.stringify(touch(seenAt, url, utm, 'harborline-2027')),
        Configuration: JSON.stringify(consentedConfiguration(pickJurisdiction(r.rand()))), FirstSeenAt: new Date(seenAt), LastSeenAt: new Date(seenAt + 15 * MINUTE_MS),
    }));
    const base = harborlineEvent(ctx, r.pageKey, visitorID, { UTMSource: utm.UTMSource, UTMMedium: utm.UTMMedium, UTMCampaign: 'harborline-2027', ReferrerHost: utm.ReferrerHost, SessionID: `ws-harborline-${r.i}` });
    ctx.events.push(eventRow(ctx, `${key}:view`, { ...base, EventType: 'Page View', OccurredAt: new Date(seenAt) }));
    if (r.pageKey === 'workshops' && quota(r.j) < 0.15) {
        ctx.events.push(eventRow(ctx, `${key}:form-start`, { ...base, EventType: 'Form Start', OccurredAt: new Date(seenAt + 2 * MINUTE_MS) }));
        ctx.events.push(eventRow(ctx, `${key}:form-submit`, { ...base, EventType: 'Form Submit', Properties: JSON.stringify({ FormKey: 'pk_harborline_workshops_registration' }), OccurredAt: new Date(seenAt + 5 * MINUTE_MS) }));
    } else if (r.pageKey === 'forum' && quota(r.j) < 0.2) {
        ctx.events.push(eventRow(ctx, `${key}:cta`, { ...base, EventType: 'Page CTA', Properties: JSON.stringify({ Label: 'Request an invitation' }), OccurredAt: new Date(seenAt + 3 * MINUTE_MS) }));
    }
}

/** Marcus also browses the Harborline forum — one visitor, two brands, two domains. */
function addCrossBrandVisit(ctx) {
    const visitorID = id('visitor:marcus');
    const at = ctx.now - 2 * HOUR_MS;
    ctx.events.push(eventRow(ctx, 'marcus:harborline-forum', harborlineEvent(ctx, 'forum', visitorID, { EventType: 'Page View', ReferrerHost: 'social.example', UTMSource: 'linkedin', UTMMedium: 'social', UTMCampaign: 'harborline-2027', SessionID: 'ws-session-marcus-harborline', OccurredAt: new Date(at) })));
}

// ── Consent, machine traffic, GDPR tombstone ─────────────────────────────────────────────────

function addConsentPersonas(ctx) {
    WEB_STUDIO_WORLD.consentPersonas.forEach((p, i) => {
        const j = JURISDICTIONS[p.JurisdictionCode];
        const seenAt = ctx.now - (3 + i) * HOUR_MS;
        const granted = p.State === 'Granted';
        const visitorID = id(`visitor:${p.Key}`);
        const configuration = {
            ConsentCategories: { Analytics: granted, Marketing: granted }, GlobalPrivacyControl: p.PrivacySignal, Locale: j.Locale, Timezone: j.Timezone,
            Custom: { Jurisdiction: { Code: p.JurisdictionCode, CountryCode: p.CountryCode, ConsentMode: 'jurisdiction_auto', ConsentCookie: p.ConsentCookie } },
        };
        const url = WebStudioPageURL('agenda');
        const first = granted ? JSON.stringify(touch(seenAt, url, UTM_MIX[0], 'summit-2027')) : null;
        ctx.visitors.push(visitorRow({ ID: visitorID, VisitorKeyHash: visitorKeyHash(p.Key), TrackingConsentState: p.State, FirstTouchAttribution: first, LastTouchAttribution: first, Configuration: JSON.stringify(configuration), FirstSeenAt: new Date(seenAt), LastSeenAt: new Date(seenAt) }));
        if (granted) {
            ctx.events.push(eventRow(ctx, `${p.Key}:view`, { VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages.agenda, PageURL: url, SessionID: `ws-session-${p.Key}`, OccurredAt: new Date(seenAt) }));
        }
    });
}

function addMachineVisitors(ctx) {
    WEB_STUDIO_WORLD.machineVisitors.forEach((bot, i) => {
        const visitorID = id(`visitor:${bot.Key}`);
        const seenAt = ctx.now - (5 + i * 7) * HOUR_MS;
        ctx.visitors.push(visitorRow({ ID: visitorID, VisitorKeyHash: visitorKeyHash(bot.Key), TrackingConsentState: 'Unknown', Configuration: JSON.stringify({ Custom: { MachineTraffic: true, ClassifierCategory: bot.ExpectedCategory } }), FirstSeenAt: new Date(seenAt), LastSeenAt: new Date(seenAt + MINUTE_MS) }));
        const pageKey = splitTestEntry(bot.TestKey).PageKey;
        const base = {
            VisitorID: visitorID, SourceEntityID: ctx.ids.pagesEntity, SourceRecordID: ctx.ids.pages[pageKey], PageURL: WebStudioPageURL(pageKey), SplitTestID: ctx.ids.tests[bot.TestKey],
            SplitTestVariantID: ctx.ids.arms[bot.TestKey][bot.Arm], IsMachineEvent: true, SessionID: `ws-session-${bot.Key}`, Properties: machineProperties(bot), CampaignCode: splitTestEntry(bot.TestKey).Test.CampaignCode,
        };
        bot.Events.forEach((eventType, k) => {
            const channel = eventType.startsWith('Checkout') ? 'Product' : 'Web';
            ctx.events.push(eventRow(ctx, `${bot.Key}:${k}`, { ...base, EventType: eventType, Channel: channel, OccurredAt: new Date(seenAt + k * 3 * SECOND_MS) }));
        });
    });
}

/**
 * The `/forget` tombstone, exactly as `CoreVisitorService.ForgetVisitor` leaves an erased visitor: the
 * row survives only so foreign keys and aggregate counts stay consistent; no principal, no enrichment,
 * no attribution, `Configuration = NULL`, consent `Denied`, `IsErased = true`, and no event or
 * assignment references it. Its ORIGINAL `VisitorKeyHash` is preserved (never rotated): that is what
 * makes a replayed / buffered event for the same `mj_vid` key resolve to this erased row instead of
 * creating a fresh, active visitor. Fixture-only erasure metadata lives in {@link WebStudioGdprTombstoneFixture}.
 */
function addGdprTombstone(ctx) {
    const t = WEB_STUDIO_WORLD.gdprTombstone;
    const erasedAt = new Date(ctx.now - t.ErasedDaysAgo * DAY_MS);
    ctx.visitors.push(visitorRow({
        ID: id(`visitor:${t.Key}`), VisitorKeyHash: visitorKeyHash(t.Key), TrackingConsentState: 'Denied', IsErased: true, Configuration: null,
        FirstSeenAt: erasedAt, LastSeenAt: erasedAt,
    }));
}

/**
 * Non-database description of the GDPR tombstone (`ErasedAt`, basis, request key and the original
 * synthetic key hash a replayed event would carry). Never written to the visitor row.
 */
export function WebStudioGdprTombstoneFixture(now) {
    const t = WEB_STUDIO_WORLD.gdprTombstone;
    return {
        VisitorID: id(`visitor:${t.Key}`), VisitorKeyHash: visitorKeyHash(t.Key), ErasedAt: new Date(now - t.ErasedDaysAgo * DAY_MS).toISOString(),
        ErasureBasis: t.ErasureBasis, ErasureRequestKey: t.ErasureRequestKey,
    };
}

/** No-consent visitors: opt-in jurisdictions with no choice yet (Unknown) and explicit declines / GPC (Denied). */
function addUnconsentedVisitors(ctx) {
    const plan = { Unknown: [['DE', null, false], ['EU', null, false], ['GB', null, false]], Denied: [['US', null, true], ['GB', 'none', false], ['DE', 'none', false]] };
    for (const [state, count] of Object.entries(WEB_STUDIO_WORLD.unconsentedVisitors)) {
        for (let i = 0; i < count; i++) {
            const key = `unconsented-${state.toLowerCase()}-${i}`;
            const [code, cookie, gpc] = plan[state][i % plan[state].length];
            const j = JURISDICTIONS[code];
            const seen = new Date(ctx.now - (1 + i) * 0.9 * DAY_MS);
            const configuration = { ConsentCategories: { Analytics: false, Marketing: false }, GlobalPrivacyControl: gpc, Locale: j.Locale, Timezone: j.Timezone, Custom: { Jurisdiction: { Code: code, CountryCode: j.CountryCode, ConsentMode: 'jurisdiction_auto', ConsentCookie: cookie } } };
            ctx.visitors.push(visitorRow({ ID: id(`visitor:${key}`), VisitorKeyHash: visitorKeyHash(key), TrackingConsentState: state, Configuration: JSON.stringify(configuration), FirstSeenAt: seen, LastSeenAt: seen }));
        }
    }
}

// ── Outcome counting (mirrors the server engine's matching rules) ────────────────────────────

// Mirrors SplitTestEngine.matchesEngagementGoalConfig exactly (no Custom.EventName filter).
function goalMatches(goal, e) {
    const cfg = goal.Configuration;
    const explicitEventType = cfg?.EventType?.trim() || null;
    if (e.EventType === 'Split Test Expose' && explicitEventType !== 'Split Test Expose') return false;
    const requiredEventType = explicitEventType ?? 'Split Test Goal';
    if (e.EventType !== requiredEventType) return false;
    if (!cfg) return true;
    if (cfg.Channel && e.Channel !== cfg.Channel) return false;
    if (cfg.SourceEntityID && !UUIDsEqual(e.SourceEntityID ?? '', cfg.SourceEntityID)) return false;
    if (cfg.SourceRecordID && e.SourceRecordID !== cfg.SourceRecordID) return false;
    return true;
}

/** True when an assignment was exposed at least once (SplitTestEngine: `ExposureCount > 0`). */
const isExposed = (a) => (a.ExposureCount ?? 0) > 0;

/** Lower-cased canonical key, as the engine normalizes `SubjectKey` before matching. */
const subjectMapKey = (subject) => FormatCanonicalSubjectKey(subject).toLowerCase();

/** Indexes an arm's eligible assignments by canonical SubjectKey and by (promoted-from) VisitorID. */
function indexEligibleAssignments(eligible) {
    const bySubject = new Map(eligible.map((a) => [String(a.SubjectKey).toLowerCase(), a]));
    const byVisitor = [
        ...eligible.filter((a) => a.VisitorID).map((a) => ({ VisitorID: a.VisitorID, Assignment: a })),
        ...eligible.filter((a) => a.PromotedFromVisitorID).map((a) => ({ VisitorID: a.PromotedFromVisitorID, Assignment: a })),
    ];
    const visitorIndex = GroupByUUID(byVisitor, (x) => x.VisitorID);
    return { bySubject, visitorAssignment: (visitorID) => visitorIndex.Get(visitorID)?.at(-1)?.Assignment };
}

/** Same lookup order as SplitTestEngine: principal key, user keys, then the visitor key / VisitorID. */
function matchEventToAssignment(e, index) {
    if (e.PrincipalRecordID) {
        const keys = e.PrincipalEntityID
            ? [{ SubjectKind: 'Principal', EntityID: e.PrincipalEntityID, RecordID: e.PrincipalRecordID }, { SubjectKind: 'User', EntityID: e.PrincipalEntityID, RecordID: e.PrincipalRecordID }]
            : [];
        keys.push({ SubjectKind: 'User', RecordID: e.PrincipalRecordID });
        for (const key of keys) {
            const found = index.bySubject.get(subjectMapKey(key));
            if (found) return found;
        }
    }
    if (!e.VisitorID) return undefined;
    return index.bySubject.get(subjectMapKey({ SubjectKind: 'Visitor', VisitorID: e.VisitorID })) ?? index.visitorAssignment(e.VisitorID);
}

/**
 * True when a conversion at `occurredAt` falls inside the attribution window: anchored at
 * `FirstExposedAt` for a competing arm and at `AssignedAt` for a holdout (never exposed) arm; events
 * before the anchor or more than `AttributionWindowHours` after it never count.
 */
function insideAttributionWindow(assignment, isHoldout, occurredAt, windowMs) {
    const anchor = isHoldout ? assignment.AssignedAt : assignment.FirstExposedAt;
    if (!anchor || !occurredAt) return true;
    const delta = new Date(occurredAt).getTime() - new Date(anchor).getTime();
    return delta >= 0 && delta <= windowMs;
}

/** Distinct converting subjects of one arm × goal (machine events never count). */
function countArmConversions(arm, eligible, events, goal, windowMs) {
    const index = indexEligibleAssignments(eligible);
    const converted = new Set();
    for (const e of events) {
        if (e.IsMachineEvent) continue;
        if (e.SplitTestVariantID && !UUIDsEqual(e.SplitTestVariantID, arm.VariantID)) continue;
        if (!goalMatches(goal, e)) continue;
        const assignment = matchEventToAssignment(e, index);
        if (!assignment || !insideAttributionWindow(assignment, arm.IsHoldout, e.OccurredAt, windowMs)) continue;
        converted.add(String(assignment.SubjectKey).toLowerCase());
    }
    return converted.size;
}

/**
 * Live counts per goal × arm for one split test (`hero` | `renewal` | `webinar` | `teamPasses`), with the
 * SplitTestEngine's matching rules: UUIDs compare case-insensitively; machine events never count; a
 * competing arm counts conversions only from EXPOSED assignees (`ExposureCount > 0`) inside the
 * attribution window anchored at `FirstExposedAt`, a holdout arm from its assigned visitors anchored at
 * `AssignedAt`; subjects match by principal / canonical visitor SubjectKey or VisitorID (including a
 * promoted visitor). Returns `{ [goalName]: [{ Key, IsControl, IsHoldout, VariantID, Assigned, Exposed, Conversions }] }`.
 */
export function CountSplitTestOutcomes(traffic, testKey, ids) {
    const r = ResolveTrafficIDs(ids);
    const entry = splitTestEntry(testKey);
    const testID = r.tests[testKey];
    const windowMs = entry.Test.AttributionWindowHours * HOUR_MS;
    const assignments = traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestID, testID));
    const events = traffic.Events.filter((e) => UUIDsEqual(e.SplitTestID, testID));
    const arms = entry.Variants.map((v) => ({ Key: v.VariantKey, IsControl: v.IsControl, IsHoldout: v.IsHoldout === true, VariantID: r.arms[testKey][v.VariantKey] }));
    const assignmentsByArm = GroupByUUID(assignments, (a) => a.SplitTestVariantID);
    const counts = {};
    for (const goal of entry.Goals) {
        counts[goal.Name] = arms.map((arm) => {
            const assigned = assignmentsByArm.Get(arm.VariantID) ?? [];
            const exposed = arm.IsHoldout ? [] : assigned.filter(isExposed);
            const eligible = arm.IsHoldout ? assigned : exposed;
            const conversions = countArmConversions(arm, eligible, events, goal, windowMs);
            return { ...arm, Assigned: assigned.length, Exposed: exposed.length, Conversions: Math.min(eligible.length, conversions) };
        });
    }
    return counts;
}

/** Live counts per goal × arm for the Summit 2027 hero test (see {@link CountSplitTestOutcomes}). */
export function CountGoalOutcomes(traffic, ids) {
    return CountSplitTestOutcomes(traffic, 'hero', ids);
}

/** Truncates one test's rows to `[start, cutoff)` so cumulative counts match daily intervals. */
function trafficAsOf(assignments, events, cutoff) {
    const before = (date) => date != null && new Date(date).getTime() < cutoff;
    return {
        Assignments: assignments.filter((a) => before(a.AssignedAt)).map((a) => (before(a.FirstExposedAt) ? a : { ...a, FirstExposedAt: null, LastExposedAt: null, ExposureCount: 0 })),
        Events: events.filter((e) => before(e.OccurredAt)),
    };
}

/**
 * Daily cumulative trajectories of one split test's PRIMARY goal over its whole run so far — what a
 * trend chart plots. Day `d` covers `[start + (d-1)·24h, start + d·24h)` with `start = Now -
 * StartedDaysAgo·24h`; each day carries, per arm, the cumulative `Assigned` / `Exposed` /
 * `Conversions` / `Rate` as of the day's end (counted with {@link CountSplitTestOutcomes}, so the
 * same matching rules as the engine) plus that day's NEW assignments and their arm `Share` (the
 * bandit's allocation that day). `options.Now` (ms) is required; `options.IDs` as {@link ResolveTrafficIDs}.
 * Returns `{ TestKey, GoalName, StartedAt, Days: [{ Day, EndsAt, Arms: { [key]: {...} } }] }`.
 */
export function BuildDailyCumulativeTrajectories(traffic, testKey, options = {}) {
    if (!Number.isFinite(options.Now)) throw new Error('BuildDailyCumulativeTrajectories requires options.Now (epoch ms)');
    const entry = splitTestEntry(testKey);
    const testID = ResolveTrafficIDs(options.IDs).tests[testKey];
    const assignments = traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestID, testID));
    const events = traffic.Events.filter((e) => UUIDsEqual(e.SplitTestID, testID));
    const goal = entry.Goals.find((g) => g.GoalRole === 'Primary');
    const start = options.Now - entry.Test.StartedDaysAgo * DAY_MS;
    const days = [];
    for (let day = 1; day <= entry.Test.StartedDaysAgo; day++) {
        const cutoff = start + day * DAY_MS;
        const counts = CountSplitTestOutcomes(trafficAsOf(assignments, events, cutoff), testKey, options.IDs)[goal.Name];
        days.push({ Day: day, EndsAt: new Date(cutoff), Arms: trajectoryArms(counts, assignments, cutoff - DAY_MS, cutoff) });
    }
    return { TestKey: testKey, GoalName: goal.Name, StartedAt: new Date(start), Days: days };
}

/** Per-arm cumulative counts + that day's new assignments and their share of the day's traffic. */
function trajectoryArms(counts, assignments, dayStart, dayEnd) {
    const today = assignments.filter((a) => {
        const at = new Date(a.AssignedAt).getTime();
        return at >= dayStart && at < dayEnd;
    });
    const todayByArm = GroupByUUID(today, (a) => a.SplitTestVariantID);
    return Object.fromEntries(counts.map((arm) => {
        const assignedToday = todayByArm.Get(arm.VariantID)?.length ?? 0;
        const denominator = arm.IsHoldout ? arm.Assigned : arm.Exposed;
        return [arm.Key, {
            Assigned: arm.Assigned, Exposed: arm.Exposed, Conversions: arm.Conversions, Rate: denominator > 0 ? round6(arm.Conversions / denominator) : 0,
            AssignedToday: assignedToday, Share: today.length > 0 ? round6(assignedToday / today.length) : 0,
        }];
    }));
}

/** True while any competing arm has fewer exposed subjects than `minSample` (SplitTestEngine burn-in). */
export function IsInBurnIn(outcomeArms, minSample) {
    return outcomeArms.filter((a) => !a.IsHoldout).some((a) => a.Exposed < minSample);
}

/**
 * Guardrail status per (guardrail goal × competing arm), aligned with the engine's
 * `EvaluateGuardrailBreaches`: the kill switch is ARMED only once the arm has `minSampleSize`
 * exposed subjects (the engine uses the test's `MinSampleSizePerVariant`), and a `Minimize` guardrail
 * breaches when the rate is strictly above `GuardrailKillThreshold` (`Maximize`: strictly below).
 * `WarningThreshold` (`Configuration.Custom.GuardrailWarningThreshold`) is a Web Studio DISPLAY setting
 * the engine never acts on — `Warning` only flags the band between it and the kill threshold.
 */
export function EvaluateGuardrails(outcomes, goals, minSampleSize = 1) {
    return goals.filter((g) => g.GoalRole === 'Guardrail').flatMap((g) => outcomes[g.Name].filter((a) => !a.IsHoldout).map((a) => {
        const rate = a.Exposed > 0 ? a.Conversions / a.Exposed : 0;
        const warning = g.Configuration?.Custom?.GuardrailWarningThreshold ?? null;
        const kill = g.GuardrailKillThreshold;
        const beyond = (threshold) => threshold != null && (g.Direction === 'Maximize' ? rate < threshold : rate > threshold);
        const armed = a.Exposed >= minSampleSize;
        return {
            Goal: g.Name, Key: a.Key, Rate: round6(rate), Exposed: a.Exposed, MinSampleSize: minSampleSize, Armed: armed, WarningThreshold: warning, KillThreshold: kill,
            Warning: beyond(warning) && !beyond(kill), Breach: armed && beyond(kill),
        };
    }));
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

/** Seeds one brand + kit + kit versions; returns `{ brandID, kitID, versionIDs, publishedKitVersionID }`. */
async function seedBrandAndKit(db, entry, now) {
    const { Brand: b, Kit: k } = entry;
    const brandID = await adoptID(db, 'Brand', 'Slug = @slug', { slug: b.Slug }, b.ID);
    await upsert(db, 'Brand', [{ ID: brandID, Name: b.Name, Slug: b.Slug, Description: 'Synthetic demo brand for the Web Studio world.', WebsiteURL: b.WebsiteURL, Status: b.Status }]);
    const kitID = await adoptID(db, 'BrandKit', 'BrandID = @b AND Name = @n', { b: brandID, n: k.Name }, k.ID);
    const otherDefault = await scalar(db, `SELECT COUNT(*) FROM ${db.table('BrandKit')} WHERE IsDefault = 1 AND ID <> @id`, { id: kitID });
    await upsert(db, 'BrandKit', [{ ID: kitID, Name: k.Name, Description: k.Description, IsDefault: !otherDefault, Status: k.Status, Style: k.Style, GenerationPolicy: k.GenerationPolicy, NeverInvent: k.NeverInvent, BrandID: brandID, Configuration: k.Configuration }]);
    const versionIDs = await seedKitVersions(db, entry, kitID, now);
    const published = entry.Versions.find((v) => v.Status === 'Published');
    await db.exec(`UPDATE ${db.table('BrandKit')} SET CurrentPublishedVersionID = @v WHERE ID = @id`, { v: published ? versionIDs[published.VersionNumber] : null, id: kitID });
    return { brandID, kitID, versionIDs, publishedKitVersionID: published ? versionIDs[published.VersionNumber] : null };
}

async function seedKitVersions(db, entry, kitID, now) {
    const ids = {};
    for (const v of entry.Versions) {
        ids[v.VersionNumber] = await adoptID(db, 'BrandKitVersion', 'BrandKitID = @k AND VersionNumber = @n', { k: kitID, n: v.VersionNumber }, v.ID);
        await upsert(db, 'BrandKitVersion', [{
            ID: ids[v.VersionNumber], BrandKitID: kitID, VersionNumber: v.VersionNumber, Status: v.Status, Configuration: BuildBrandKitVersionConfiguration(entry.Key, v.VersionNumber),
            AssetSnapshot: BuildBrandKitVersionAssetSnapshot(entry.Key, v.VersionNumber), ChangeSummary: v.ChangeSummary, PublishedAt: v.Status === 'Draft' ? null : new Date(now - v.DaysAgo * DAY_MS),
        }]);
    }
    return ids;
}

async function seedBrands(db, now) {
    const brands = {};
    for (const entry of ListWebStudioBrands()) brands[entry.Key] = await seedBrandAndKit(db, entry, now);
    return brands;
}

async function seedFilesAndAssets(db, brands) {
    const w = WEB_STUDIO_WORLD;
    let providerID = await scalar(db, `SELECT TOP 1 ID FROM ${db.table('FileStorageProvider')} ORDER BY IsActive DESC, CASE WHEN Name LIKE '%Local%' THEN 0 ELSE 1 END, Priority, Name`);
    if (!providerID) {
        providerID = w.storageProvider.ID;
        await upsert(db, 'FileStorageProvider', [{ ID: providerID, Name: w.storageProvider.Name, Description: 'Synthetic provider created by the Web Studio seed.', ServerDriverKey: w.storageProvider.ServerDriverKey, ClientDriverKey: w.storageProvider.ClientDriverKey, Priority: 0, IsActive: false, SupportsSearch: false, RequiresOAuth: false }]);
    }
    for (const f of w.files) {
        await upsert(db, 'File', [{ ID: f.ID, Name: f.Name, Description: f.Description, ProviderID: providerID, ContentType: 'image/svg+xml', ProviderKey: f.ProviderKey, Status: 'Uploaded' }]);
    }
    for (const entry of ListWebStudioBrands()) {
        const rows = entry.Assets.map((a) => ({
            ID: a.ID, BrandKitID: brands[entry.Key].kitID, Name: a.Name, AssetType: a.AssetType, FileID: id(a.FileKey), Usage: a.Usage, IsPrimary: a.IsPrimary, Sequence: a.Sequence, IsGenerationReference: a.IsGenerationReference, Configuration: a.Configuration,
        }));
        await upsert(db, 'BrandKitAsset', rows);
    }
}

async function seedDomains(db, brands) {
    const domains = {};
    for (const d of ListWebStudioDomains()) {
        domains[d.Key] = await adoptID(db, 'PageDomain', 'Hostname = @h', { h: d.Hostname }, d.ID);
        await upsert(db, 'PageDomain', [{ ID: domains[d.Key], Hostname: d.Hostname, BrandID: brands[d.BrandKey].brandID, VerificationToken: d.VerificationToken, Status: d.Status, SSLMode: d.SSLMode, Configuration: d.Configuration }]);
    }
    return domains;
}

/** Seeds one split test with its variants and goals; returns `{ testID, arms: { [key]: id }, goalIDs }`. */
async function seedSplitTest(db, entry, now) {
    const t = entry.Test;
    const testID = await adoptID(db, 'SplitTest', 'Slug = @s', { s: t.Slug }, t.ID);
    await upsert(db, 'SplitTest', [{
        ID: testID, Name: t.Name, Slug: t.Slug, Description: t.Description, TargetKind: t.TargetKind, PartitionStrategy: t.PartitionStrategy, AllocationMode: 'Percentage', HoldoutPct: t.HoldoutPct ?? 0,
        AttributionWindowHours: t.AttributionWindowHours, MinSampleSizePerVariant: t.MinSampleSizePerVariant, ConfidenceThreshold: t.ConfidenceThreshold, Configuration: t.Configuration ?? null, Status: t.Status,
        WinnerVariantID: null, KillReason: null, StartedAt: new Date(now - t.StartedDaysAgo * DAY_MS), EndedAt: t.EndedDaysAgo != null ? new Date(now - t.EndedDaysAgo * DAY_MS) : null,
    }]);
    const arms = {};
    for (const v of entry.Variants) {
        arms[v.VariantKey] = await adoptID(db, 'SplitTestVariant', 'SplitTestID = @t AND VariantKey = @k', { t: testID, k: v.VariantKey }, v.ID);
        await upsert(db, 'SplitTestVariant', [{ ID: arms[v.VariantKey], SplitTestID: testID, VariantKey: v.VariantKey, Name: v.Name, IsControl: v.IsControl, IsHoldout: v.IsHoldout === true, TrafficWeight: v.TrafficWeight }]);
    }
    const goalIDs = [];
    for (const g of entry.Goals) {
        const gid = await adoptID(db, 'SplitTestGoal', 'SplitTestID = @t AND Name = @n', { t: testID, n: g.Name }, g.ID);
        await upsert(db, 'SplitTestGoal', [{ ID: gid, SplitTestID: testID, Name: g.Name, GoalRole: g.GoalRole, GoalKind: 'Engagement Event', Configuration: g.Configuration, Direction: g.Direction, GuardrailKillThreshold: g.GuardrailKillThreshold }]);
        goalIDs.push(gid);
    }
    if (t.WinnerVariantKey) await db.exec(`UPDATE ${db.table('SplitTest')} SET WinnerVariantID = @v WHERE ID = @t`, { v: arms[t.WinnerVariantKey], t: testID });
    return { testID, arms, goalIDs };
}

async function seedSplitTests(db, now) {
    const tests = {};
    for (const entry of ListWebStudioSplitTests()) tests[entry.Key] = await seedSplitTest(db, entry, now);
    return tests;
}

async function seedPages(db, refs, ownerID, now) {
    const w = WEB_STUDIO_WORLD;
    const pageIDs = {};
    for (const p of w.pages) {
        const domainID = p.Domain ? refs.domains[p.Domain] : null;
        const brand = refs.brands[p.Brand];
        const where = domainID ? 'Slug = @s AND PageDomainID = @d' : 'Slug = @s AND PageDomainID IS NULL';
        pageIDs[p.Key] = await adoptID(db, 'Page', where, domainID ? { s: p.Slug, d: domainID } : { s: p.Slug }, id(`page:${p.Key}`));
        await upsert(db, 'Page', [{
            ID: pageIDs[p.Key], Name: p.Name, Slug: p.Slug, PageDomainID: domainID, ParentPageID: p.Parent ? pageIDs[p.Parent] : null, PageKind: p.PageKind, BrandID: brand.brandID,
            BrandKitID: p.PinKit ? brand.kitID : null, Status: p.Status, SplitTestID: p.SplitTestKey ? refs.tests[p.SplitTestKey].testID : null, PageGoal: p.PageGoal,
            RobotsPolicy: p.Status === 'Published' ? 'Index, Follow' : 'Noindex, Nofollow', Configuration: { EnableBeacon: true, ConsentMode: 'jurisdiction_auto' },
        }]);
        await seedPageVersions(db, p, pageIDs[p.Key], refs, ownerID, now);
    }
    for (const d of ListWebStudioDomains()) await db.exec(`UPDATE ${db.table('PageDomain')} SET DefaultPageID = @p WHERE ID = @d`, { p: pageIDs[d.DefaultPageKey], d: refs.domains[d.Key] });
    for (const t of ListWebStudioSplitTests()) {
        await db.exec(`UPDATE ${db.table('SplitTest')} SET OwnerEntityID = @e, OwnerRecordID = @r WHERE ID = @t`, { e: refs.pagesEntity, r: pageIDs[t.PageKey], t: refs.tests[t.Key].testID });
    }
    return pageIDs;
}

async function seedPageVersions(db, page, pageID, refs, ownerID, now) {
    let publishedID = null;
    const brandName = ListWebStudioBrands().find((b) => b.Key === page.Brand).Brand.Name;
    for (const v of BuildPageVersionPlan().filter((x) => x.PageKey === page.Key)) {
        const vid = await adoptID(db, 'PageVersion', 'PageID = @p AND VersionNumber = @n', { p: pageID, n: v.VersionNumber }, v.ID);
        const live = v.Status === 'Published' || v.Status === 'Superseded' || v.Status === 'Archived';
        await upsert(db, 'PageVersion', [{
            ID: vid, PageID: pageID, VersionNumber: v.VersionNumber, Status: v.Status, PinnedBrandKitVersionID: v.PinnedKitVersion ? refs.brands[page.Brand].versionIDs[v.PinnedKitVersion.VersionNumber] : null,
            Title: `${page.Name} · ${brandName}`, MetaDescription: `${page.Name} — synthetic Web Studio demo page.`, SpecJSON: BuildPageSpec(page.Key, v.VersionNumber),
            Configuration: { CacheTTLSeconds: 60 }, PublishedAt: live ? new Date(now - v.DaysAgo * DAY_MS) : null, PublishedByUserID: live ? ownerID : null,
        }]);
        if (v.Status === 'Published') publishedID = vid;
    }
    await db.exec(`UPDATE ${db.table('Page')} SET CurrentPublishedVersionID = @v WHERE ID = @p`, { v: publishedID, p: pageID });
}

/** The database IDs `BuildTraffic` needs, from the seeded refs. */
function trafficIDs(refs) {
    const t = refs.tests;
    return {
        test: t.hero.testID, variantA: t.hero.arms.A, variantB: t.hero.arms.B, variantH: t.hero.arms.H,
        renewalTest: t.renewal.testID, renewalVariantA: t.renewal.arms.A, renewalVariantB: t.renewal.arms.B,
        webinarTest: t.webinar.testID, webinarVariantA: t.webinar.arms.A, webinarVariantB: t.webinar.arms.B,
        teamPassesTest: t.teamPasses.testID, ...Object.fromEntries(Object.entries(t.teamPasses.arms).map(([key, armID]) => [`teamPassesVariant${key}`, armID])),
        pages: refs.pageIDs, landingPage: refs.pageIDs.landing, agendaPage: refs.pageIDs.agenda, pagesEntity: refs.pagesEntity, usersEntity: refs.usersEntity, owner: refs.ownerID,
    };
}

async function seedTraffic(db, refs, now) {
    const ids = trafficIDs(refs);
    const traffic = BuildTraffic(now, ids);
    await upsert(db, 'Visitor', traffic.Visitors);
    const testIDs = Object.values(refs.tests).map((t) => t.testID);
    const existingAssignments = await loadExistingAssignments(db, testIDs, traffic.Assignments.map((a) => a.ID));
    const reconciledAssignments = ReconcileSeedAssignments(traffic.Assignments, existingAssignments);
    await upsert(db, 'SplitTestAssignment', reconciledAssignments);
    // Include surviving non-seed assignments (such as an existing principal that absorbed a merged seed visitor) so snapshots and event filtering see the full live assignment set.
    const reconciledIDs = new UUIDSet(reconciledAssignments.map((a) => a.ID));
    const testIDSet = new UUIDSet(testIDs);
    const liveAssignments = [...reconciledAssignments, ...existingAssignments.filter((a) => !reconciledIDs.Has(a.ID) && testIDSet.Has(a.SplitTestID))];
    const reconciledEvents = FilterEventsForReconciledAssignments(traffic.Events, traffic.Assignments, liveAssignments);
    await upsert(db, 'EngagementEvent', reconciledEvents);
    const seedTraffic = { ...traffic, Events: reconciledEvents };
    await pruneStaleEvents(db, seedTraffic);
    const existingEvents = await loadExistingTestEvents(db, testIDs);
    const seedEventIDs = new UUIDSet(reconciledEvents.map((e) => e.ID));
    const liveEvents = [...reconciledEvents, ...existingEvents.filter((e) => !seedEventIDs.Has(e.ID))];
    const liveTraffic = { ...traffic, Assignments: liveAssignments, Events: liveEvents };
    const outcomes = Object.fromEntries(ListWebStudioSplitTests().map((t) => [t.Key, CountSplitTestOutcomes(liveTraffic, t.Key, ids)]));
    await seedSnapshots(db, refs, outcomes, now);
    return { traffic: liveTraffic, outcomes };
}

/** Existing human engagement events attached to the seed's split tests (for non-seed or prior-run conversions). */
async function loadExistingTestEvents(db, testIDs) {
    const rows = await db.exec(
        `SELECT ID, SplitTestID, SplitTestVariantID, VisitorID, PrincipalEntityID, PrincipalRecordID, EventType, Channel, SourceEntityID, SourceRecordID, IsMachineEvent, OccurredAt FROM ${db.table('EngagementEvent')}
         WHERE IsMachineEvent = 0 AND SplitTestID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@tests))`,
        { tests: JSON.stringify(testIDs) },
    );
    return Array.isArray(rows) ? rows : [];
}

/**
 * Drops planned split-test events when reconciliation kept or merged onto a DIFFERENT sticky variant
 * (e.g., an earlier holdout H promotion vs. planned treatment B, including merged different-ID
 * principals), so a sticky holdout never receives contradicting treatment exposures or conversions.
 */
export function FilterEventsForReconciledAssignments(events, plannedAssignments, liveAssignments) {
    const byID = new Map(liveAssignments.map((a) => [String(a.ID).toLowerCase(), a]));
    const byMergedVisitor = new Map(
        liveAssignments
            .filter((a) => a.SubjectKind !== 'Visitor' && a.PromotedFromVisitorID != null)
            .map((a) => [`${String(a.SplitTestID).toLowerCase()}|${String(a.PromotedFromVisitorID).toLowerCase()}`, a]),
    );
    const overridden = new Set();
    for (const p of plannedAssignments) {
        if (!p.VisitorID) continue;
        const key = `${String(p.SplitTestID).toLowerCase()}|${String(p.VisitorID).toLowerCase()}`;
        const eff = byID.get(String(p.ID).toLowerCase()) ?? byMergedVisitor.get(key);
        if (eff && !UUIDsEqual(eff.SplitTestVariantID, p.SplitTestVariantID)) {
            overridden.add(key);
        }
    }
    if (overridden.size === 0) return events;
    return events.filter((e) => !(e.SplitTestID && e.VisitorID && overridden.has(`${String(e.SplitTestID).toLowerCase()}|${String(e.VisitorID).toLowerCase()}`)));
}

/** Every existing assignment of the seed's split tests OR carrying one of the seed's deterministic IDs. */
async function loadExistingAssignments(db, testIDs, plannedIDs) {
    const rows = await db.exec(
        `SELECT ID, SplitTestID, SubjectKind, SubjectKey, VisitorID, EntityID, RecordID, PromotedFromVisitorID, SplitTestVariantID, AssignmentSource, AssignedAt, ExposureCount, FirstExposedAt, LastExposedAt FROM ${db.table('SplitTestAssignment')}
         WHERE SplitTestID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@tests))
            OR ID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@ids))`,
        { tests: JSON.stringify(testIDs), ids: JSON.stringify(plannedIDs) },
    );
    return Array.isArray(rows) ? rows : [];
}

const sameSubjectKey = (a, b) => a != null && b != null && String(a).toLowerCase() === String(b).toLowerCase();

/** True when `existing` is the planned row after SplitTestEngine promoted its visitor to a principal / user. */
const isPromotionOf = (existing, planned) => existing.SubjectKind !== 'Visitor' && UUIDsEqual(existing.SplitTestID, planned.SplitTestID) && existing.PromotedFromVisitorID != null && UUIDsEqual(existing.PromotedFromVisitorID, planned.VisitorID);

const pickBoundaryDate = (a, b, latest) => {
    if (a == null) return b ?? null;
    if (b == null) return a;
    return (latest ? new Date(a) >= new Date(b) : new Date(a) <= new Date(b)) ? a : b;
};

/** True when `owned` is a secondary visitor row retained & aligned as a zero-exposure alias to an already-promoted principal. */
function isAlignedAliasOf(owned, planned, promotedPrincipalsForTest) {
    if (owned.SubjectKind !== 'Visitor' || !sameSubjectKey(owned.SubjectKey, planned.SubjectKey)) return false;
    if (owned.ExposureCount == null || Number(owned.ExposureCount) !== 0 || owned.FirstExposedAt != null || owned.LastExposedAt != null || owned.SplitTestVariantID == null) return false;
    const wasMutatedByEngine = (planned.ExposureCount ?? 0) > 0 || !UUIDsEqual(owned.SplitTestVariantID, planned.SplitTestVariantID);
    return wasMutatedByEngine && promotedPrincipalsForTest.some((p) => !UUIDsEqual(p.PromotedFromVisitorID, planned.VisitorID) && UUIDsEqual(p.SplitTestVariantID, owned.SplitTestVariantID));
}

/** Reconciles one planned assignment against the row (if any) that already carries its deterministic ID. */
function reconcileByID(planned, owned, promotedPrincipalsForTest) {
    if (!UUIDsEqual(owned.SplitTestID, planned.SplitTestID)) {
        throw new Error(`Refusing to overwrite non-seed SplitTestAssignment row '${owned.ID}': it belongs to split test '${owned.SplitTestID}', not '${planned.SplitTestID}'.`);
    }
    if (isPromotionOf(owned, planned)) {
        // Keep the engine's promoted subject and sticky variant. Never merge planned exposures from a different variant (e.g., B onto holdout H).
        const sameVariant = owned.SplitTestVariantID == null || UUIDsEqual(owned.SplitTestVariantID, planned.SplitTestVariantID);
        const ownedExp = owned.ExposureCount != null ? Number(owned.ExposureCount) : null;
        return {
            ...planned,
            SplitTestVariantID: owned.SplitTestVariantID ?? planned.SplitTestVariantID,
            SubjectKind: owned.SubjectKind, SubjectKey: owned.SubjectKey, EntityID: owned.EntityID, RecordID: owned.RecordID, PromotedFromVisitorID: owned.PromotedFromVisitorID,
            ExposureCount: sameVariant ? (ownedExp != null ? Math.max(ownedExp, planned.ExposureCount ?? 0) : planned.ExposureCount) : (ownedExp ?? 0),
            FirstExposedAt: sameVariant ? pickBoundaryDate(owned.FirstExposedAt, planned.FirstExposedAt, false) : (owned.FirstExposedAt ?? null),
            LastExposedAt: sameVariant ? pickBoundaryDate(owned.LastExposedAt, planned.LastExposedAt, true) : (owned.LastExposedAt ?? null),
        };
    }
    if (isAlignedAliasOf(owned, planned, promotedPrincipalsForTest)) {
        return { ...planned, SplitTestVariantID: owned.SplitTestVariantID, ExposureCount: 0, FirstExposedAt: null, LastExposedAt: null };
    }
    if (sameSubjectKey(owned.SubjectKey, planned.SubjectKey) || sameSubjectKey(owned.SubjectKey, LegacyVisitorSubjectKey(planned.VisitorID))) return planned;
    throw new Error(`Refusing to overwrite SplitTestAssignment row '${owned.ID}': its subject '${owned.SubjectKey}' is not the seed's visitor '${planned.SubjectKey}'.`);
}

/**
 * Reconciles the planned assignments with the rows already in the database, so they can be upserted
 * by their deterministic `ID`:
 *   - a legacy row (`visitor:<uuid>` SubjectKey from an earlier seed) with the same ID is rewritten to
 *     the canonical `v:<uuid>` key in place — never a second row, never a unique-key collision;
 *   - a row the SplitTestEngine has since PROMOTED to a principal keeps its promoted subject;
 *   - a secondary visitor row retained & aligned (`ExposureCount = 0`) keeps its aligned variant & zero exposures;
 *   - a row with a different ID that already owns the planned `(SplitTestID, SubjectKey)` natural key,
 *     or a same-ID row for another test / subject, is foreign: the seed refuses to touch it.
 */
export function ReconcileSeedAssignments(planned, existing) {
    const byID = new Map(existing.map((row) => [String(row.ID).toLowerCase(), row]));
    const byNaturalKey = new Map(existing.map((row) => [`${String(row.SplitTestID).toLowerCase()}|${String(row.SubjectKey).toLowerCase()}`, row]));
    const promotedByTest = GroupByUUID(existing.filter((row) => row.SubjectKind !== 'Visitor' && row.PromotedFromVisitorID != null), (row) => row.SplitTestID);
    const mergedPrincipalByTestAndVisitor = new Map(
        existing
            .filter((row) => row.SubjectKind !== 'Visitor' && row.PromotedFromVisitorID != null)
            .map((row) => [`${String(row.SplitTestID).toLowerCase()}|${String(row.PromotedFromVisitorID).toLowerCase()}`, row]),
    );
    return planned
        .map((row) => {
            const owner = byNaturalKey.get(`${String(row.SplitTestID).toLowerCase()}|${String(row.SubjectKey).toLowerCase()}`);
            if (owner && !UUIDsEqual(owner.ID, row.ID)) {
                throw new Error(`Refusing to overwrite non-seed SplitTestAssignment row '${owner.ID}' that owns (${row.SplitTestID}, ${row.SubjectKey}). Run the Web Studio seed against an isolated database.`);
            }
            const owned = byID.get(String(row.ID).toLowerCase());
            if (owned) return reconcileByID(row, owned, promotedByTest.Get(row.SplitTestID) ?? []);
            // If SplitTestEngine merged this visitor into an already-existing principal assignment and deleted
            // the original visitor row, do not resurrect the deleted visitor assignment on reseed.
            const merged = mergedPrincipalByTestAndVisitor.get(`${String(row.SplitTestID).toLowerCase()}|${String(row.VisitorID).toLowerCase()}`);
            return merged ? null : row;
        })
        .filter(Boolean);
}

const LEGACY_ORIGIN_NEXT_PROPERTY_KEYS = new Set(['FormKey', 'EventName', 'Code', 'Item', 'DwellSeconds', 'UserAgentClass']);
const LEGACY_ORIGIN_NEXT_EVENT_NAMES = new Set(['bounce', 'checkout-error']);
let cachedLegacyOriginNextEventIDs = null;

/** Exact 3,223 deterministic event IDs produced by `origin/next`'s pre-marker Web Studio seed (`rngSeed = 20270302`). */
function legacyOriginNextEventIDs() {
    if (cachedLegacyOriginNextEventIDs) return cachedLegacyOriginNextEventIDs;
    const rand = seededRandom(WEB_STUDIO_WORLD.rngSeed);
    const rates = [0.092, 0.131];
    const roster = [
        ...Array.from({ length: 1100 }, (_, i) => ({ Key: `traffic-${i}`, Kind: 'traffic' })),
        ...Array.from({ length: 6 }, (_, i) => ({ Key: `anon-${i + 1}`, Kind: i === 5 ? 'crawler' : 'showcase' })),
        ...['elena', 'marcus', 'priya', 'theo', 'ana'].map((Key) => ({ Key, Kind: 'named' })),
    ];
    const set = new Set();
    const emit = (k) => set.add(id(`event:${k}`).toLowerCase());
    for (const person of roster) {
        if (person.Kind === 'traffic') rand();
        const arm = rand() < 0.34 ? 0 : 1;
        if (person.Kind !== 'named') pickUtm(rand());
        if (person.Kind === 'crawler') {
            emit('crawler:view');
            emit('crawler:expose');
            continue;
        }
        const exposed = person.Kind !== 'traffic' ? true : rand() < 0.93;
        if (exposed) {
            rand();
            rand();
        }
        emit(`${person.Key}:view`);
        if (!exposed) continue;
        emit(`${person.Key}:expose`);
        const willConvert = person.Kind === 'named' ? person.Key !== 'theo' : rand() < rates[arm];
        if (willConvert) {
            rand();
            emit(`${person.Key}:form-start`);
            emit(`${person.Key}:form-submit`);
            if (rand() < 0.34 || person.Key === 'ana') {
                emit(`${person.Key}:checkout-start`);
                emit(rand() < 0.06 ? `${person.Key}:checkout-error` : `${person.Key}:checkout-complete`);
            }
        } else if (rand() < 0.44) {
            emit(`${person.Key}:bounce`);
            rand();
        }
        if (rand() < 0.35 || person.Kind !== 'traffic') {
            emit(`${person.Key}:agenda`);
            rand();
        }
    }
    cachedLegacyOriginNextEventIDs = set;
    return set;
}

/** True when `event` matches one of the deterministic `origin/next` Web Studio seed events (before the marker existed) without foreign properties. */
export function IsLegacyOriginNextSeedEvent(event) {
    if (event?.ID == null || !legacyOriginNextEventIDs().has(String(event.ID).toLowerCase())) return false;
    if (event.Properties == null || event.Properties === '') return true;
    let parsed;
    try {
        parsed = typeof event.Properties === 'string' ? JSON.parse(event.Properties) : event.Properties;
    } catch {
        return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    if (!Object.keys(parsed).every((k) => LEGACY_ORIGIN_NEXT_PROPERTY_KEYS.has(k))) return false;
    return parsed.EventName == null || LEGACY_ORIGIN_NEXT_EVENT_NAMES.has(parsed.EventName);
}

/**
 * Of the `candidates` (existing events of the seed's visitors), the ones a re-seed may delete: they
 * carry the seed's positive ownership marker ({@link WEB_STUDIO_SEED_EVENT_MARKER}) OR match a known
 * deterministic `origin/next` legacy seed event ID, AND the current world no longer generates their ID.
 * Anything else — even with the same VisitorID and PageURL — is somebody else's row and survives.
 */
export function SelectStaleSeedEvents(candidates, traffic) {
    const current = new Set(traffic.Events.map((e) => String(e.ID).toLowerCase()));
    return candidates.filter((e) => !current.has(String(e.ID).toLowerCase()) && (IsWebStudioSeedOwnedEvent(e) || IsLegacyOriginNextSeedEvent(e)));
}

/**
 * Deletes stale seed-owned events: rows for the seed's own visitors whose `Properties` carry the seed
 * ownership marker (or `origin/next` legacy seed rows on the summit domain) and whose ID the current
 * world no longer generates. The SQL narrows candidates; {@link SelectStaleSeedEvents} re-verifies
 * ownership on every row before anything is deleted, and the DELETE is by explicit ID. Never touches
 * real traffic, unmarked non-seed rows, or other visitors.
 */
async function pruneStaleEvents(db, traffic) {
    const candidates = await db.exec(
        `SELECT e.ID, e.VisitorID, e.PageURL, e.Properties FROM ${db.table('EngagementEvent')} e
         WHERE e.VisitorID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@visitors))
           AND (e.Properties LIKE @marker OR e.PageURL LIKE @legacyUrl)`,
        {
            visitors: JSON.stringify(traffic.Visitors.map((v) => v.ID)),
            marker: `%"${WEB_STUDIO_SEED_EVENT_MARKER_PROPERTY}":"${WEB_STUDIO_SEED_EVENT_MARKER}"%`,
            legacyUrl: `https://summit.${WEB_STUDIO_DEMO_DOMAIN}/%`,
        },
    );
    const stale = SelectStaleSeedEvents(Array.isArray(candidates) ? candidates : [], traffic);
    if (stale.length === 0) return;
    await db.exec(
        `DELETE FROM ${db.table('EngagementEvent')} WHERE ID IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@ids));`,
        { ids: JSON.stringify(stale.map((e) => e.ID)) },
    );
    console.log(`  Pruned ${stale.length} stale seed-owned engagement event(s) from a previous seed run.`);
}

/** When each test's snapshot was taken: now (Running), at the end (Completed), at the pause (Paused). */
function snapshotAt(test, now) {
    if (test.EndedDaysAgo != null) return new Date(now - test.EndedDaysAgo * DAY_MS);
    if (test.PausedDaysAgo != null) return new Date(now - test.PausedDaysAgo * DAY_MS);
    return new Date(now);
}

async function seedSnapshots(db, refs, outcomes, now) {
    const rows = [];
    ListWebStudioSplitTests().forEach((entry) => {
        const seeded = refs.tests[entry.Key];
        entry.Goals.forEach((goal, gi) => {
            const arms = outcomes[entry.Key][goal.Name];
            const stats = ComputeArmStatistics(arms, goal.Direction, HashStringToSeed(`${seeded.testID}:${seeded.goalIDs[gi]}`));
            for (const arm of arms) {
                const s = stats[arm.Key];
                rows.push({
                    ID: id(entry.Key === 'hero' ? `snapshot:${goal.Name}:${arm.Key}` : `snapshot:${entry.Key}:${goal.Name}:${arm.Key}`), SplitTestID: seeded.testID, SplitTestVariantID: seeded.arms[arm.Key], SplitTestGoalID: seeded.goalIDs[gi],
                    AssignedCount: arm.Assigned, ExposedCount: arm.Exposed, ConversionsCount: arm.Conversions, ValueSum: 0, ConversionRate: s.Rate,
                    BayesianProbBeatBest: s.PBest, FrequentistPValue: s.PValue, CredibleIntervalLow: s.Low, CredibleIntervalHigh: s.High, SnapshotAt: snapshotAt(entry.Test, now),
                });
            }
        });
    });
    await upsert(db, 'SplitTestSnapshot', rows);
}

/** Seeds (or re-converges) the whole Web Studio world. Returns a summary of what was written. */
export async function SeedWebStudioWorld(db, now = Date.now()) {
    const anchoredNow = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    const ownerID = await seedOwner(db);
    const brands = await seedBrands(db, anchoredNow);
    await seedFilesAndAssets(db, brands);
    const domains = await seedDomains(db, brands);
    const tests = await seedSplitTests(db, anchoredNow);
    const refs = { brands, domains, tests, ownerID, pagesEntity: await entityID(db, 'MJ: Pages'), usersEntity: await entityID(db, 'MJ: Users') };
    refs.pageIDs = await seedPages(db, refs, ownerID, anchoredNow);
    const { traffic, outcomes } = await seedTraffic(db, refs, anchoredNow);
    return {
        Visitors: traffic.Visitors.length, Assignments: traffic.Assignments.length, EngagementEvents: traffic.Events.length,
        MachineEvents: traffic.Events.filter((e) => e.IsMachineEvent).length, Outcomes: outcomes.hero, SplitTestID: tests.hero.testID, BrandKitID: brands.northstar.kitID, LandingPageID: refs.pageIDs.landing,
        SplitTests: Object.fromEntries(Object.entries(tests).map(([key, t]) => [key, { SplitTestID: t.testID, Outcomes: outcomes[key] }])),
        BrandKitIDs: Object.fromEntries(Object.entries(brands).map(([key, b]) => [key, b.kitID])),
        PageDomainIDs: domains,
        PageIDs: refs.pageIDs,
    };
}

async function main() {
    const started = Date.now();
    const db = await connect();
    console.log(`Seeding the Web Studio world into ${db.database} (schema ${db.schema})…`);
    try {
        const summary = await SeedWebStudioWorld(db);
        for (const [testKey, test] of Object.entries(summary.SplitTests)) {
            for (const [goal, arms] of Object.entries(test.Outcomes)) {
                console.log(`  [${testKey}] ${goal}: ${arms.map((a) => `${a.Key} ${a.Conversions}/${a.IsHoldout ? a.Assigned : a.Exposed} ${a.IsHoldout ? 'assigned (holdout)' : `exposed (${a.Assigned} assigned)`}`).join(' · ')}`);
            }
        }
        console.log(`  Visitors ${summary.Visitors} · assignments ${summary.Assignments} · engagement events ${summary.EngagementEvents} (${summary.MachineEvents} machine)`);
        console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s. Pages: /pages/domain/${WEB_STUDIO_WORLD.domain.Hostname}/summit-2027, /pages/domain/${WEB_STUDIO_WORLD.secondaryDomain.Hostname}/workshops and /pages/renew`);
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
