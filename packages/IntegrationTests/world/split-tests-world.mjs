// @world-module core-mj/split-tests
/**
 * Realistic multi-entity domain world fixture for Split Tests cross-stack integration checks.
 *
 * Spans organizations, people/contacts across regions and tiers for deterministic stratification,
 * users & roles, a cross-channel SplitTestGroup, source MJ: Lists, anonymous visitors, and
 * human vs machine/bot engagement signals.
 */

export const SPLIT_TESTS_WORLD = {
  carryoverSecret: 'integration-world-hmac-secret-meridian-2026',
  entities: {
    SplitTests: '10000000-0000-0000-0000-000000000001',
    SplitTestVariants: '10000000-0000-0000-0000-000000000002',
    SplitTestGoals: '10000000-0000-0000-0000-000000000003',
    SplitTestAssignments: '10000000-0000-0000-0000-000000000004',
    SplitTestSnapshots: '10000000-0000-0000-0000-000000000005',
    SplitTestGroups: '10000000-0000-0000-0000-000000000006',
    EngagementEvents: '10000000-0000-0000-0000-000000000007',
    Lists: '10000000-0000-0000-0000-000000000008',
    ListDetails: '10000000-0000-0000-0000-000000000009',
    UserViews: '10000000-0000-0000-0000-000000000010',
    CommunicationActivities: '10000000-0000-0000-0000-000000000011',
    Users: '10000000-0000-0000-0000-000000000014',
    People: '10000000-0000-0000-0000-000000000020',
    Organizations: '10000000-0000-0000-0000-000000000021',
  },
  users: [
    {
      ID: '91000000-0000-0000-0000-000000000001',
      Name: 'Elena Vance',
      Email: 'elena.vance@meridian.test',
      Type: 'Owner',
      Roles: [{ RoleID: '92000000-0000-0000-0000-000000000001', Role: 'Administrator' }],
    },
    {
      ID: '91000000-0000-0000-0000-000000000002',
      Name: 'Marcus Reid',
      Email: 'marcus.reid@meridian.test',
      Type: 'User',
      Roles: [{ RoleID: '92000000-0000-0000-0000-000000000002', Role: 'Analyst' }],
    },
  ],
  organizations: [
    { ID: '81000000-0000-0000-0000-000000000001', Name: 'Meridian Financial Systems', Industry: 'FinTech' },
    { ID: '81000000-0000-0000-0000-000000000002', Name: 'Harbor Health Partners', Industry: 'Healthcare' },
  ],
  splitTestGroup: {
    ID: '71000000-0000-0000-0000-000000000001',
    Name: 'Annual Upgrade Cross-Channel Experiment',
    CohesionKey: 'annual-upgrade',
    Status: 'Active',
    Configuration: JSON.stringify({
      CarryoverTokenTTLHours: 72,
      MissingVariantFallback: 'control',
    }),
  },
  sourceList: {
    ID: '61000000-0000-0000-0000-000000000001',
    Name: 'Enterprise & Growth Q4 Outreach',
    EntityID: '10000000-0000-0000-0000-000000000020',
    UserID: '91000000-0000-0000-0000-000000000001',
  },
  visitors: [
    { ID: '51000000-0000-0000-0000-000000000001', Label: 'Anonymous Landing Visitor A' },
    { ID: '51000000-0000-0000-0000-000000000002', Label: 'Anonymous Tampered Token Visitor B' },
    { ID: '51000000-0000-0000-0000-000000000003', Label: 'Anonymous Promoted Visitor C' },
  ],
  people: buildSeededPeople(),
};

function buildSeededPeople() {
  const regions = ['NA', 'EMEA', 'APAC'];
  const tiers = ['Enterprise', 'Growth'];
  const orgIds = ['81000000-0000-0000-0000-000000000001', '81000000-0000-0000-0000-000000000002'];
  const people = [];
  let seq = 1;
  for (const region of regions) {
    for (const tier of tiers) {
      for (let i = 0; i < 5; i++) {
        people.push({
          ID: `41000000-0000-0000-0000-${String(seq).padStart(12, '0')}`,
          Name: `Person ${seq} (${region}/${tier})`,
          Email: `person${seq}@meridian.test`,
          Region: region,
          Tier: tier,
          OrganizationID: orgIds[seq % orgIds.length],
        });
        seq += 1;
      }
    }
  }
  return people;
}

export function countSeededSplitTestsWorldRecords() {
  return (
    SPLIT_TESTS_WORLD.users.length +
    SPLIT_TESTS_WORLD.organizations.length +
    SPLIT_TESTS_WORLD.people.length +
    SPLIT_TESTS_WORLD.visitors.length +
    2 // splitTestGroup + sourceList
  );
}
