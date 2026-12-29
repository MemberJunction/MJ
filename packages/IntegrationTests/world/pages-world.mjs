// @world-module core-mj/pages
/**
 * Realistic MJ Pages world fixture for Slice 7 cross-stack checks: a verified custom domain with
 * redirects and headers, a BrandKit with a pinned published version, a published landing page
 * using all 12 core blocks, a split-tested page with control/treatment arms, a draft and a paused
 * page, a public endpoint that allows framing from a CMS origin, and an in-memory provider that
 * behaves like an MJ database provider (entity proxies, ExtraFilter evaluation, entity transactions).
 *
 * Shared by `checks/pages-slice7.check.mjs` and the headless Chromium SSR verification script.
 */
import { randomUUID } from 'node:crypto';

export const PAGES_WORLD = {
  entities: {
    Pages: 'B7000000-0000-0000-0000-000000000001',
    PageVersions: 'B7000000-0000-0000-0000-000000000002',
    PageDomains: 'B7000000-0000-0000-0000-000000000003',
    EngagementEvents: 'B7000000-0000-0000-0000-000000000004',
    PublicEndpoints: 'B7000000-0000-0000-0000-000000000005',
    Visitors: 'B7000000-0000-0000-0000-000000000006',
    SplitTestVariants: 'B7000000-0000-0000-0000-000000000007',
  },
  user: { ID: 'B7100000-0000-0000-0000-000000000001', Name: 'Harbor Pages Publisher', Email: 'publisher@harbor-society.test', Type: 'Owner', IsActive: true },
  domain: {
    ID: 'B7200000-0000-0000-0000-000000000001',
    Hostname: 'events.harbor-society.test',
    Status: 'Verified',
    SSLMode: 'Platform Managed',
    VerificationToken: 'mj-verify-8f2c1a',
    Configuration: JSON.stringify({
      Redirects: [{ FromPath: '/2026-summit', ToURL: '/summit', StatusCode: 301 }],
      ResponseHeaders: { 'X-Robots-Tag': 'noarchive' },
    }),
  },
  brandKitVersion: {
    ID: 'B7300000-0000-0000-0000-000000000001',
    Style: {
      Palette: [
        { Name: 'Primary', Value: '#0B5FFF' },
        { Name: 'Accent', Value: '#FFC94A' },
        { Name: 'Background', Value: '#FFFFFF' },
        { Name: 'Text', Value: '#14213D' },
      ],
      Typography: [
        { Role: 'Headline', FontFamily: 'Georgia' },
        { Role: 'Body', FontFamily: 'Helvetica' },
      ],
    },
    WebTokens: { BorderRadiusPx: 12, ButtonStyle: 'pill', Density: 'comfortable' },
  },
  splitTest: { ID: 'B7400000-0000-0000-0000-000000000001', ControlVariantID: 'B7400000-0000-0000-0000-0000000000A0', TreatmentVariantID: 'B7400000-0000-0000-0000-0000000000B0' },
};

/** A page spec exercising all 12 core blocks, with Markdown-authored rich text. */
export function BuildSummitSpec() {
  return {
    SchemaVersion: 1,
    Layout: 'landing',
    Blocks: [
      { ID: 'nav', Type: 'NavBar', Props: { BrandName: 'Harbor Society', Links: [{ Label: 'Program', Href: '#mjp-block-program' }, { Label: 'FAQ', Href: '#mjp-block-faq' }], CtaLabel: 'Register', CtaHref: '#mjp-block-form' } },
      { ID: 'hero', Type: 'HeroBanner', Props: { Eyebrow: 'Annual Summit 2027', Headline: 'Where harbor communities build what is next', Subheadline: 'Three days of workshops, field trips, and peer learning.', CtaLabel: 'Save my seat', CtaHref: '#mjp-block-form', SecondaryCtaLabel: 'See the program', SecondaryCtaHref: '#mjp-block-program' } },
      { ID: 'why', Type: 'SplitFeature', Props: { Headline: 'Why attend', Body: 'Practical sessions led by members who run harbor programs every day.', Bullets: ['Hands-on workshops', 'Field visits', 'Peer roundtables'] } },
      { ID: 'stats', Type: 'stats', Props: { Headline: 'By the numbers', Items: [{ Value: '1,200', Label: 'Attendees' }, { Value: '85', Label: 'Sessions' }, { Value: '40', Label: 'Member organizations' }] } },
      { ID: 'program', Type: 'RichText', Props: { Heading: 'Program', Markdown: '## Day one\n\n**Keynote** on coastal resilience, then *breakout* tracks.\n\n- Workshops\n- Field visits\n\n```\nDoors open 8:30\n```' } },
      { ID: 'faq', Type: 'FAQList', Props: { Headline: 'Questions', Items: [{ Question: 'Is parking available?', Answer: 'Yes, **free** parking at the north lot.' }] } },
      { ID: 'cta', Type: 'CallToAction', Props: { Headline: 'Seats are limited', ButtonLabel: 'Register now', ButtonHref: '#mjp-block-form', Tone: 'accent' } },
      { ID: 'form', Type: 'FormEmbed', Props: { Headline: 'Register', FormKey: 'pk_live_summit_form' } },
      { ID: 'checkout', Type: 'CheckoutEmbed', Props: { CheckoutKey: 'pk_live_summit_checkout' } },
      { ID: 'widget', Type: 'WidgetEmbed', Props: { WidgetKey: 'pk_live_summit_widget' } },
      { ID: 'countdown', Type: 'CustomIsland', Props: { Component: 'x-countdown', Config: { Target: '2027-05-01T09:00:00Z' } } },
      { ID: 'footer', Type: 'SiteFooter', Props: { Text: 'See you on the water.', LegalName: 'Harbor Society', Links: [{ Label: 'Privacy', Href: '/privacy' }] } },
    ],
    StructuredData: [{ '@context': 'https://schema.org', '@type': 'Event', name: 'Harbor Summit 2027', startDate: '2027-05-01' }],
  };
}

/** A split-tested page: control vs. treatment headline/title. */
export function BuildSplitSpec() {
  return {
    SchemaVersion: 1,
    Blocks: [
      { ID: 'hero', Type: 'hero', Props: { Headline: 'Control headline: join the harbor network', CtaLabel: 'Join', CtaHref: '#join' } },
      { ID: 'body', Type: 'rich-text', Props: { Markdown: 'Membership includes **all** regional events.' } },
    ],
    VariantOverrides: {
      B: { Title: 'Treatment title', BlockPropOverrides: { hero: { Headline: 'Treatment headline: 20% off your first year' } } },
    },
  };
}

function parseLiteral(raw) {
  const t = raw.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

function comparable(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value ?? '').toLowerCase();
}

function evalClause(row, clause, strict) {
  const c = clause.trim();
  let m = /^(\w+)\s+IS\s+NOT\s+NULL$/i.exec(c);
  if (m) return row[m[1]] !== null && row[m[1]] !== undefined;
  m = /^(\w+)\s+IS\s+NULL$/i.exec(c);
  if (m) return row[m[1]] === null || row[m[1]] === undefined;
  m = /^(\w+)\s+IN\s*\((.*)\)$/i.exec(c);
  if (m) return m[2].split(',').map(parseLiteral).some((v) => comparable(row[m[1]]) === comparable(v));
  m = /^(\w+)\s*(>=|<=)\s*(.+)$/.exec(c);
  if (m) {
    const a = row[m[1]] instanceof Date ? row[m[1]].toISOString() : String(row[m[1]] ?? '');
    const e = String(parseLiteral(m[3]));
    return m[2] === '>=' ? a >= e : a <= e;
  }
  m = /^(\w+)\s*<>\s*(.+)$/.exec(c);
  if (m) return comparable(row[m[1]]) !== comparable(parseLiteral(m[2]));
  m = /^(\w+)\s*=\s*(.+)$/.exec(c);
  if (m) return comparable(row[m[1]]) === comparable(parseLiteral(m[2]));
  // A SQL engine rejects what it cannot parse; the strict (SQL-dialect) mode does the same instead
  // of silently matching every row.
  if (strict) throw new Error(`Unsupported ExtraFilter clause: ${c}`);
  return true;
}

/** Strips SQL Server `[Field]` and PostgreSQL `"Field"` identifier quoting so both dialects evaluate alike. */
function unquoteIdentifiers(filter) {
  return filter.replace(/\[(\w+)\]|"(\w+)"/g, (_all, bracketed, quoted) => bracketed ?? quoted);
}

/** Evaluates an `AND`-joined ExtraFilter. `strict` throws on a clause it cannot evaluate (as a database would). */
export function EvalPagesFilter(row, filter, strict = false) {
  if (!filter || !filter.trim()) return true;
  return unquoteIdentifiers(filter).split(/\s+AND\s+/i).every((clause) => evalClause(row, clause, strict));
}

/**
 * Foreign keys the SQL-dialect provider enforces on delete (child entity, FK column, parent entity),
 * mirroring the real schema (see the generated `MJ: Pages` / `MJ: Page Versions` / … entity classes),
 * so a cleanup that deletes in the wrong order — or a row that is still referenced — fails like it
 * would on SQL Server or PostgreSQL instead of silently succeeding.
 */
export const PAGES_WORLD_FOREIGN_KEYS = [
  ['MJ: Pages', 'PageDomainID', 'MJ: Page Domains'],
  ['MJ: Pages', 'CurrentPublishedVersionID', 'MJ: Page Versions'],
  ['MJ: Pages', 'ParentPageID', 'MJ: Pages'],
  ['MJ: Pages', 'SplitTestID', 'MJ: Split Tests'],
  ['MJ: Pages', 'BrandKitID', 'MJ: Brand Kits'],
  ['MJ: Pages', 'BrandID', 'MJ: Brands'],
  ['MJ: Page Versions', 'PageID', 'MJ: Pages'],
  ['MJ: Page Versions', 'PinnedBrandKitVersionID', 'MJ: Brand Kit Versions'],
  ['MJ: Page Domains', 'BrandID', 'MJ: Brands'],
  ['MJ: Page Domains', 'DefaultPageID', 'MJ: Pages'],
  ['MJ: Split Test Variants', 'SplitTestID', 'MJ: Split Tests'],
  ['MJ: Engagement Events', 'SplitTestVariantID', 'MJ: Split Test Variants'],
  ['MJ: Engagement Events', 'SplitTestID', 'MJ: Split Tests'],
  ['MJ: Brand Kits', 'BrandID', 'MJ: Brands'],
  ['MJ: Brand Kits', 'CurrentPublishedVersionID', 'MJ: Brand Kit Versions'],
  ['MJ: Brand Kit Versions', 'BrandKitID', 'MJ: Brand Kits'],
];

/**
 * In-memory provider that behaves like an MJ database provider for the Pages entities.
 *
 * `Dialect` (optional) switches on SQL-dialect realism — see {@link CreateSqlDialectPagesProvider}.
 */
export function CreatePagesWorldProvider({ UserInfo, Dialect = null }) {
  const strict = Dialect !== null;
  // SQL Server returns UUIDs upper-case, PostgreSQL lower-case; callers must compare case-insensitively.
  const newID = () => (Dialect?.PlatformKey === 'postgresql' ? randomUUID().toLowerCase() : randomUUID().toUpperCase());
  const tables = new Map();
  const rows = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const entityIDs = {
    'MJ: Pages': PAGES_WORLD.entities.Pages,
    'MJ: Page Versions': PAGES_WORLD.entities.PageVersions,
    'MJ: Page Domains': PAGES_WORLD.entities.PageDomains,
    'MJ: Engagement Events': PAGES_WORLD.entities.EngagementEvents,
    'MJ: Public Endpoints': PAGES_WORLD.entities.PublicEndpoints,
    'MJ: Visitors': PAGES_WORLD.entities.Visitors,
    'MJ: Split Test Variants': PAGES_WORLD.entities.SplitTestVariants,
  };
  const makeEntity = (entityName, initial) => {
    const state = { ...initial };
    const target = {
      LatestResult: { CompleteMessage: '' },
      TransactionGroup: null,
      NewRecord() {
        for (const key of Object.keys(state)) delete state[key];
        state.ID = newID();
        return true;
      },
      async Load(id) {
        const found = rows(entityName).find((r) => comparable(r.ID) === comparable(id));
        if (!found) return false;
        Object.assign(state, found);
        return true;
      },
      async Save() {
        if (target.TransactionGroup) {
          // Like BaseEntity: a Save inside a TransactionGroup is deferred until Submit().
          const group = target.TransactionGroup;
          group.Enlist(async () => {
            target.TransactionGroup = null;
            try {
              return await proxy.Save();
            } finally {
              target.TransactionGroup = group;
            }
          });
          return true;
        }
        if (!state.ID) state.ID = newID();
        const list = rows(entityName);
        const idx = list.findIndex((r) => comparable(r.ID) === comparable(state.ID));
        if (idx >= 0) list[idx] = { ...state };
        else list.push({ ...state });
        return true;
      },
      async Delete() {
        const blocker = strict ? findReferencingRow(entityName, state.ID) : null;
        if (blocker) {
          target.LatestResult = { CompleteMessage: `The DELETE statement conflicted with the REFERENCE constraint on ${blocker.Entity}.${blocker.Field} (row ${blocker.ID})` };
          return false;
        }
        const list = rows(entityName);
        const idx = list.findIndex((r) => comparable(r.ID) === comparable(state.ID));
        if (idx >= 0) list.splice(idx, 1);
        return idx >= 0;
      },
      GetAll() {
        return { ...state };
      },
    };
    const proxy = new Proxy(target, {
      get(t, prop) {
        if (typeof prop !== 'string' || prop in t) return Reflect.get(t, prop);
        if (prop.endsWith('Object')) {
          const raw = state[prop.slice(0, -6)];
          return typeof raw === 'string' && raw.length > 0 ? JSON.parse(raw) : null;
        }
        return state[prop] ?? null;
      },
      set(t, prop, value) {
        if (typeof prop === 'string' && !(prop in t)) {
          state[prop] = value;
          return true;
        }
        return Reflect.set(t, prop, value);
      },
    });
    return proxy;
  };
  /** First row whose FK column still points at `parentID` in `parentEntity`, or null. */
  const findReferencingRow = (parentEntity, parentID) => {
    for (const [childEntity, field, parent] of PAGES_WORLD_FOREIGN_KEYS) {
      if (parent !== parentEntity) continue;
      const row = rows(childEntity).find((r) => r[field] && comparable(r[field]) === comparable(parentID));
      if (row) return { Entity: childEntity, Field: field, ID: row.ID };
    }
    return null;
  };
  const runView = async (params) => {
    let list;
    try {
      list = rows(params.EntityName).filter((r) => EvalPagesFilter(r, params.ExtraFilter, strict));
    } catch (error) {
      return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
    if (params.OrderBy) {
      const [field, dir] = params.OrderBy.split(/\s+/);
      list = [...list].sort((a, b) => (Number(a[field]) - Number(b[field])) * (String(dir).toUpperCase() === 'DESC' ? -1 : 1));
    }
    if (params.MaxRows > 0) list = list.slice(0, params.MaxRows);
    const results = params.ResultType === 'entity_object' ? list.map((r) => makeEntity(params.EntityName, r)) : list.map((r) => ({ ...r }));
    return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 0, ErrorMessage: '' };
  };
  const user = new UserInfo(undefined, PAGES_WORLD.user);
  const provider = {
    Tables: tables,
    Rows: rows,
    CurrentUser: user,
    SupportsEntityTransactions: true,
    Insert(name, row) {
      const withID = { ID: newID(), ...row };
      rows(name).push(withID);
      return withID;
    },
    EntityByName(name) {
      return entityIDs[name] ? { ID: entityIDs[name], Name: name } : undefined;
    },
    async GetEntityObject(entityName) {
      return makeEntity(entityName, {});
    },
    async BeginEntityTransaction() {
      const before = new Map(Array.from(tables, ([k, list]) => [k, list.map((r) => ({ ...r }))]));
      let settled = false;
      return {
        async Commit() {
          settled = true;
        },
        async Rollback() {
          if (settled) return;
          settled = true;
          tables.clear();
          for (const [k, list] of before) tables.set(k, list);
        },
      };
    },
    RunView: runView,
    async RunViews(list) {
      return Promise.all(list.map((p) => runView(p)));
    },
  };
  if (Dialect) Object.assign(provider, sqlDialectMembers(Dialect, tables));
  return { Provider: provider, User: user };
}

/** Provider members a real `SQLServerDataProvider` / `PostgreSQLDataProvider` exposes that the ORM paths branch on. */
function sqlDialectMembers(dialect, tables) {
  return {
    PlatformKey: dialect.PlatformKey,
    ProviderType: 'Database',
    // Unique per provider so BaseEngine's per-connection engine registry never mixes two worlds.
    InstanceConnectionString: `pages-slice7-${dialect.PlatformKey}-memory-${randomUUID()}`,
    /** Real TransactionGroup semantics: enlisted saves run at Submit(); any failure restores every table. */
    async CreateTransactionGroup() {
      const ops = [];
      return {
        Enlist(op) {
          ops.push(op);
        },
        AddVariable() {},
        async Submit() {
          const snapshot = new Map(Array.from(tables, ([k, list]) => [k, list.map((r) => ({ ...r }))]));
          const restore = () => {
            tables.clear();
            for (const [k, list] of snapshot) tables.set(k, list);
          };
          try {
            for (const op of ops) {
              if ((await op()) === false) {
                restore();
                return false;
              }
            }
            return true;
          } catch {
            restore();
            return false;
          }
        },
      };
    },
  };
}

/**
 * The Pages world as a SQL-dialect ORM provider (`PlatformKey` `sqlserver` | `postgresql`):
 * `ProviderType: 'Database'` (server-side publish rules apply), a unique `InstanceConnectionString`,
 * dialect UUID casing, `[Field]` / `"Field"` identifier quoting, strict filter parsing (an
 * unparseable clause fails the view instead of matching everything), FK enforcement on delete
 * ({@link PAGES_WORLD_FOREIGN_KEYS}), and a real deferred-save `CreateTransactionGroup` — so
 * `BrandKitEngine.PublishBrandKitVersion` takes the same TransactionGroup path it takes on a database.
 */
export function CreateSqlDialectPagesProvider({ UserInfo, PlatformKey = 'sqlserver' }) {
  return CreatePagesWorldProvider({ UserInfo, Dialect: { PlatformKey } });
}

/** Seeds the world's domain, endpoint, split-test variants, and an already-published split page. */
export function SeedPagesWorld(provider) {
  provider.Insert('MJ: Page Domains', { ...PAGES_WORLD.domain, DefaultPageID: null, BrandID: null });
  provider.Insert('MJ: Split Test Variants', { ID: PAGES_WORLD.splitTest.ControlVariantID, SplitTestID: PAGES_WORLD.splitTest.ID, VariantKey: 'A', Name: 'Control' });
  provider.Insert('MJ: Split Test Variants', { ID: PAGES_WORLD.splitTest.TreatmentVariantID, SplitTestID: PAGES_WORLD.splitTest.ID, VariantKey: 'B', Name: 'Treatment' });
  const split = provider.Insert('MJ: Pages', {
    Name: 'Membership Offer', Slug: 'join', Status: 'Published', PageKind: 'Conversion', PageGoal: 'CTA Click', RobotsPolicy: 'Noindex, Follow',
    PageDomainID: null, ParentPageID: null, BrandID: null, BrandKitID: null, SplitTestID: PAGES_WORLD.splitTest.ID, Configuration: JSON.stringify({ EnableBeacon: true }),
  });
  const version = provider.Insert('MJ: Page Versions', {
    PageID: split.ID, VersionNumber: 1, Status: 'Published', Title: 'Control title', MetaDescription: 'Join the harbor network',
    SpecJSON: JSON.stringify(BuildSplitSpec()), Configuration: null, PinnedBrandKitVersionID: PAGES_WORLD.brandKitVersion.ID, PublishedAt: new Date(),
  });
  split.CurrentPublishedVersionID = version.ID;
  provider.Insert('MJ: Pages', { Name: 'Secret Draft', Slug: 'secret-draft', Status: 'Draft', PageKind: 'Landing', PageGoal: 'CTA Click', RobotsPolicy: 'Index, Follow', PageDomainID: null, ParentPageID: null, SplitTestID: null, CurrentPublishedVersionID: null, Configuration: null });
  return { SplitPage: split, SplitVersion: version };
}

/** Brand resolver that returns the world's pinned BrandKit version tokens (stands in for BrandKitEngine offline). */
export const PagesWorldBrandResolver = {
  async Resolve({ Version }) {
    if (Version.PinnedBrandKitVersionID !== PAGES_WORLD.brandKitVersion.ID) return null;
    return { Style: PAGES_WORLD.brandKitVersion.Style, WebTokens: PAGES_WORLD.brandKitVersion.WebTokens, BrandKitVersionID: PAGES_WORLD.brandKitVersion.ID };
  },
};

/** Deterministic split assigner for offline runs: every human visitor gets treatment `B`. */
export function CreateTreatmentAssigner(calls = []) {
  return {
    calls,
    async Assign(input) {
      calls.push(input);
      return {
        AssignmentID: randomUUID(), SplitTestID: input.SplitTestID, SplitTestSlug: 'membership-offer', SplitTestStatus: 'Running', SplitTestGroupID: null,
        VariantID: PAGES_WORLD.splitTest.TreatmentVariantID, VariantKey: 'B', VariantName: 'Treatment', IsControl: false, IsHoldout: false,
        SubjectKey: `visitor:${input.Subject.VisitorID}`, AssignmentSource: 'Hash', PromotedFromVisitorID: null, WasExisting: false, WasPromoted: false,
        LifecycleOverridden: false, PersistedVariantID: null, PersistedVariantKey: null, CarryoverToken: null, CarryoverTokenStatus: 'NotProvided', Configuration: null,
      };
    },
  };
}

export function CountSeededPagesWorldRecords(provider) {
  return Array.from(provider.Tables.values()).reduce((n, list) => n + list.length, 0);
}
