/**
 * Synthetic, non-PII cross-pillar world fixture for the Marketing Core integration check.
 *
 * Models one fictional organization (`Northstar Labs`) running its `Summit 2027` event
 * campaign across every marketing pillar:
 *
 *   Brand -> Brand Kit (published, pinned version) -> Split Test (`Summit 2027 Hero CTA`)
 *   -> Visitors + Engagement Events (human + machine traffic) -> Comms audience (carryover links,
 *   holdout suppression, consent opt-outs) -> Workflow enrollment (`Northstar Onboarding`).
 *
 * Every person, email address and domain is invented. Email addresses use the reserved
 * `.example` top-level domain (RFC 2606) so no fixture value can ever resolve to a real
 * mailbox or organization.
 */

/** Reserved, non-routable domain used for every synthetic address in this world. */
export const MARKETING_CORE_DEMO_DOMAIN = 'northstar-demo.example';

export const MARKETING_CORE_WORLD = {
  carryoverSecret: 'synthetic-northstar-carryover-secret-for-tests-only',
  campaignNow: '2027-03-02T15:00:00.000Z',
  conversionAt: '2027-03-02T15:20:00.000Z',
  entities: {
    Brands: 'a8000000-0000-4000-8000-000000000001',
    BrandKits: 'a8000000-0000-4000-8000-000000000002',
    BrandKitAssets: 'a8000000-0000-4000-8000-000000000003',
    BrandKitVersions: 'a8000000-0000-4000-8000-000000000004',
    SplitTests: 'a8000000-0000-4000-8000-000000000005',
    SplitTestVariants: 'a8000000-0000-4000-8000-000000000006',
    SplitTestGoals: 'a8000000-0000-4000-8000-000000000007',
    SplitTestAssignments: 'a8000000-0000-4000-8000-000000000008',
    SplitTestSnapshots: 'a8000000-0000-4000-8000-000000000009',
    SplitTestGroups: 'a8000000-0000-4000-8000-00000000000a',
    EngagementEvents: 'a8000000-0000-4000-8000-00000000000b',
    Lists: 'a8000000-0000-4000-8000-00000000000c',
    ListDetails: 'a8000000-0000-4000-8000-00000000000d',
    Users: 'a8000000-0000-4000-8000-000000000010',
    People: 'a8000000-0000-4000-8000-000000000011',
    Visitors: 'a8000000-0000-4000-8000-000000000012',
    Files: 'a8000000-0000-4000-8000-000000000013',
  },
  roles: [{ ID: 'a8100000-0000-4000-8000-000000000001', Name: 'Marketing Operations' }],
  users: [
    {
      ID: 'a8200000-0000-4000-8000-000000000001',
      Name: 'Elena Vance',
      Email: `elena.vance@${MARKETING_CORE_DEMO_DOMAIN}`,
      Type: 'Owner',
    },
  ],
  brand: {
    ID: 'a8300000-0000-4000-8000-000000000001',
    Name: 'Northstar Labs',
    Slug: 'northstar-labs',
    Status: 'Active',
    ParentBrandID: null,
  },
  brandKit: {
    ID: 'a8300000-0000-4000-8000-000000000002',
    Name: 'Northstar Labs Core Kit',
    BrandID: 'a8300000-0000-4000-8000-000000000001',
    IsDefault: true,
    Status: 'Active',
    CurrentPublishedVersionID: null,
    Style: JSON.stringify({
      Palette: [
        { Name: 'Primary', Value: '#1E3A8A' },
        { Name: 'Accent', Value: '#0EA5E9' },
        { Name: 'Ink', Value: '#0F172A' },
        { Name: 'Paper', Value: '#F8FAFC' },
      ],
      Typography: [
        { Role: 'Headline', FontFamily: 'Inter, sans-serif' },
        { Role: 'Body', FontFamily: 'Inter, sans-serif' },
      ],
    }),
    Voice: JSON.stringify({ VoiceID: 'northstar-narrator-demo', Provider: 'Synthetic' }),
    GenerationPolicy: JSON.stringify({
      AllowGeneratedImages: true,
      AllowGeneratedVideo: false,
      AllowSyntheticPeople: false,
      AvoidSubjects: ['Competitor logos', 'Real attendee likenesses'],
    }),
    NeverInvent: JSON.stringify([
      'Never invent speaker names or session titles',
      'Never invent registration prices or discount codes',
    ]),
    Configuration: JSON.stringify({
      EditorialVoice: { ToneTraits: ['Curious', 'Precise'], BannedPhrases: ['once-in-a-lifetime'] },
      WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'rounded', Density: 'comfortable' },
    }),
  },
  /**
   * Synthetic `MJ: Files` rows backing the Brand Kit assets (`MJ: Brand Kit Assets.FileID` is required).
   * `ProviderID` is a placeholder storage-provider ID; a database-backed run seeds a matching provider row.
   */
  files: [
    { ID: 'a8900000-0000-4000-8000-000000000001', Name: 'northstar-primary-logo.svg', ContentType: 'image/svg+xml', Status: 'Uploaded', ProviderID: 'a8900000-0000-4000-8000-0000000000ff' },
    { ID: 'a8900000-0000-4000-8000-000000000002', Name: 'northstar-light-logo.svg', ContentType: 'image/svg+xml', Status: 'Uploaded', ProviderID: 'a8900000-0000-4000-8000-0000000000ff' },
    { ID: 'a8900000-0000-4000-8000-000000000003', Name: 'summit-2027-hero-texture.png', ContentType: 'image/png', Status: 'Uploaded', ProviderID: 'a8900000-0000-4000-8000-0000000000ff' },
  ],
  brandKitAssets: [
    {
      ID: 'a8300000-0000-4000-8000-000000000010',
      BrandKitID: 'a8300000-0000-4000-8000-000000000002',
      FileID: 'a8900000-0000-4000-8000-000000000001',
      Name: 'Northstar Primary Logo',
      AssetType: 'Logo',
      IsPrimary: true,
      Sequence: 1,
      IsGenerationReference: true,
    },
    {
      ID: 'a8300000-0000-4000-8000-000000000011',
      BrandKitID: 'a8300000-0000-4000-8000-000000000002',
      FileID: 'a8900000-0000-4000-8000-000000000002',
      Name: 'Northstar Light Logo',
      AssetType: 'Logo',
      IsPrimary: false,
      Sequence: 2,
      IsGenerationReference: false,
    },
    {
      ID: 'a8300000-0000-4000-8000-000000000012',
      BrandKitID: 'a8300000-0000-4000-8000-000000000002',
      FileID: 'a8900000-0000-4000-8000-000000000003',
      Name: 'Summit 2027 Hero Texture',
      AssetType: 'Image',
      IsPrimary: false,
      Sequence: 3,
      IsGenerationReference: true,
    },
  ],
  splitTestGroup: {
    ID: 'a8400000-0000-4000-8000-000000000001',
    Name: 'Summit 2027 Cross-Channel',
    CohesionKey: 'summit-2027',
    Status: 'Active',
    Configuration: JSON.stringify({ CarryoverTokenTTLHours: 72, MissingVariantFallback: 'control' }),
  },
  splitTest: {
    Name: 'Summit 2027 Hero CTA',
    Slug: 'summit-2027-hero-cta',
    PrimaryGoalName: 'Summit Registration',
    GuardrailGoalName: 'Form Abandonment Guardrail',
  },
  sourceList: {
    ID: 'a8500000-0000-4000-8000-000000000001',
    Name: 'Summit 2027 Prospects',
    EntityID: 'a8000000-0000-4000-8000-000000000011',
    UserID: 'a8200000-0000-4000-8000-000000000001',
  },
  workflow: {
    Name: 'Northstar Onboarding',
    EnrollmentListName: 'Northstar Onboarding Enrollment',
  },
  /**
   * Anonymous visitors seeded into `MJ: Visitors`. `VisitorKeyHash` is a synthetic placeholder digest
   * (never a hash of a real browser key); both visitors carry granted tracking consent so the
   * engagement stage can assign them without crossing a consent boundary.
   */
  visitors: [
    {
      ID: 'a8600000-0000-4000-8000-000000000001',
      VisitorKeyHash: `synthetic-visitor-key-hash-${'1'.repeat(8)}`,
      IdentityConfidence: 'Anonymous',
      ResolutionSource: null,
      TrackingConsentState: 'Granted',
      FirstSeenAt: '2027-03-01T09:00:00.000Z',
      LastSeenAt: '2027-03-02T14:55:00.000Z',
      IsErased: false,
    },
    {
      ID: 'a8600000-0000-4000-8000-000000000002',
      VisitorKeyHash: `synthetic-visitor-key-hash-${'2'.repeat(8)}`,
      IdentityConfidence: 'Anonymous',
      ResolutionSource: null,
      TrackingConsentState: 'Granted',
      FirstSeenAt: '2027-03-01T10:30:00.000Z',
      LastSeenAt: '2027-03-02T14:58:00.000Z',
      IsErased: false,
    },
  ],
  people: buildSyntheticPeople(),
};

/** `MJ: List Details` rows placing every synthetic prospect on the `Summit 2027 Prospects` source list. */
MARKETING_CORE_WORLD.sourceListDetails = MARKETING_CORE_WORLD.people.map((person, idx) => ({
  ID: `a8800000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
  ListID: MARKETING_CORE_WORLD.sourceList.ID,
  RecordID: person.ID,
  Status: 'Active',
  Sequence: idx,
}));

/**
 * Builds 20 deterministic synthetic prospects balanced across two regions and two tiers.
 * Person 1 is the `Elena Vance` persona; the rest use numbered placeholder names.
 * Persons 19 and 20 carry a recorded marketing opt-out so the Comms stage can prove that
 * consent subtraction runs after split-test partitioning.
 */
function buildSyntheticPeople() {
  const regions = ['NA', 'EMEA'];
  const tiers = ['Member', 'Prospect'];
  const people = [];
  let seq = 1;
  for (const region of regions) {
    for (const tier of tiers) {
      for (let i = 0; i < 5; i++) {
        const isPersona = seq === 1;
        people.push({
          ID: `a8700000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
          Name: isPersona ? 'Elena Vance' : `Summit Prospect ${String(seq).padStart(2, '0')}`,
          Email: isPersona
            ? `elena.vance@${MARKETING_CORE_DEMO_DOMAIN}`
            : `prospect${String(seq).padStart(2, '0')}@${MARKETING_CORE_DEMO_DOMAIN}`,
          Region: region,
          Tier: tier,
          MarketingConsent: seq >= 19 ? 'Opted Out' : 'Opted In',
        });
        seq += 1;
      }
    }
  }
  return people;
}

/**
 * Pre-existing world rows, grouped by the entity table they seed. The check treats every one of these
 * as foreign data it must never mutate or delete; everything it writes is run-owned.
 */
export function marketingCoreWorldSeedTables() {
  const w = MARKETING_CORE_WORLD;
  return {
    Users: w.users,
    Files: w.files,
    People: w.people,
    Visitors: w.visitors,
    Brands: [w.brand],
    BrandKits: [w.brandKit],
    BrandKitAssets: w.brandKitAssets,
    SplitTestGroups: [w.splitTestGroup],
    Lists: [w.sourceList],
    ListDetails: w.sourceListDetails,
  };
}

/** Number of seeded records the check expects before it creates anything of its own. */
export function countSeededMarketingCoreWorldRecords() {
  return Object.values(marketingCoreWorldSeedTables()).reduce((sum, rows) => sum + rows.length, 0);
}

/**
 * The Web Studio world (Pages · Brand Kits · Split Tests · Visitors) for the same `Northstar Labs`
 * persona. Pure data — its database seed lives in `web-studio-seed.mjs` and loads the provider
 * stack only when run as a CLI.
 */
export { WEB_STUDIO_WORLD } from './web-studio-seed.mjs';
