import type { StrategicPriority } from '@memberjunction/ai-agents';
import type {
    ExecutivePersona,
    ScenarioMeetingFixture,
    ScenarioTaskSeed,
} from '../src/types';

/** Deterministic IDs for the three Q2 Strategic Plan priorities. */
export const Q2_PRIORITY_IDS = {
    SELF_SERVE_ONBOARDING: 'A1000001-0001-4000-8000-000000000001',
    US_ASSOCIATION_VERTICAL: 'A1000001-0001-4000-8000-000000000002',
    ONBOARDING_TIME_TO_VALUE: 'A1000001-0001-4000-8000-000000000003',
} as const;

/** Chief of Staff dedicated bridge addresses used by the mock inbound email and SMS connectors. */
export const COS_BRIDGE_ADDRESSES = {
    EMAIL: 'cos-alex@mercer-exec.test',
    SMS_PHONE: '+15550199000',
    CEO_PHONE: '+15550101001',
} as const;

/**
 * Personalized Chief of Staff Agent Instance profile created for CEO Alex Mercer under
 * MemberJunction's `InstantiationMode = 'Required'` model (`BaseAgentID = Chief of Staff`).
 */
export const CEO_PERSONAL_COS_INSTANCE = {
    instanceName: "Morgan — Alex Mercer's Chief of Staff",
    personaName: 'Morgan',
    preferredVoicePersona: 'Sage',
    iconClass: 'fa-solid fa-bullseye',
    description:
        "Alex Mercer's dedicated Chief of Staff instance (Morgan) — concise, bottom-line-up-front executive partner governing Q2 priorities, inbox triage, proactive research, and strategic alignment.",
    communicationStyle: {
        tone: 'Bottom-line-up-front, concise, numbers-first, zero fluff, candid about risks',
        speakingStyle:
            'Lead with the decision, metric, or risk first; quantify impact and name concrete owners and dates; never pad responses with pleasantries or filler.',
    },
    standingRules: [
        'Airport and mobile SMS briefings must be strictly 3 bullets maximum, numbers-first, and lead with any slipping Q2 Priority 1 milestone.',
        'Never send external emails without explicit CEO approval; always prepare policy-gated drafts under Draft Only mode.',
        'Auto-research open market, vertical, or industry questions from meetings using the read-only Research Agent within $0.50 per-run and $2.50 daily bounds, returning source-cited executive briefs to the Home Thread.',
        'Immediately flag any Q2 Priority 1 milestone slip or whenever >50% of team effort drifts into unaligned legacy or ad-hoc work.',
    ],
} as const;

/** Formats Morgan's executive persona, communication style, and CEO standing rules for `AIAgent.AdditionalInstructions`. */
export function FormatPersonalCosAdditionalInstructions(): string {
    const rulesLines = CEO_PERSONAL_COS_INSTANCE.standingRules.map(
        (rule, idx) => `${idx + 1}. ${rule}`
    );
    return [
        `Persona: ${CEO_PERSONAL_COS_INSTANCE.personaName} — dedicated Chief of Staff to CEO Alex Mercer.`,
        `Communication Style: ${CEO_PERSONAL_COS_INSTANCE.communicationStyle.tone}. ${CEO_PERSONAL_COS_INSTANCE.communicationStyle.speakingStyle}`,
        '',
        'CEO Standing Rules:',
        ...rulesLines,
    ].join('\n');
}

/** Builds the executive organization personas, mapping CEO Alex Mercer to the authenticated test email. */
export function BuildExecutivePersonas(ceoEmail: string): Record<ExecutivePersona['key'], ExecutivePersona> {
    return {
        ceo: {
            key: 'ceo',
            firstName: 'Alex',
            lastName: 'Mercer',
            fullName: 'Alex Mercer',
            title: 'Chief Executive Officer',
            email: ceoEmail,
            phoneNumber: COS_BRIDGE_ADDRESSES.CEO_PHONE,
            isCeo: true,
            isNonCeoIsolationUser: false,
        },
        vpEng: {
            key: 'vpEng',
            firstName: 'Sarah',
            lastName: 'Chen',
            fullName: 'Sarah Chen',
            title: 'VP of Engineering',
            email: 'sarah.chen@mercer-exec.test',
            phoneNumber: '+15550101002',
            isCeo: false,
            isNonCeoIsolationUser: false,
        },
        vpSales: {
            key: 'vpSales',
            firstName: 'Marcus',
            lastName: 'Vance',
            fullName: 'Marcus Vance',
            title: 'VP of Sales',
            email: 'marcus.vance@mercer-exec.test',
            phoneNumber: '+15550101003',
            isCeo: false,
            isNonCeoIsolationUser: false,
        },
        headProduct: {
            key: 'headProduct',
            firstName: 'Priya',
            lastName: 'Nair',
            fullName: 'Priya Nair',
            title: 'Head of Product',
            email: 'priya.nair@mercer-exec.test',
            phoneNumber: '+15550101004',
            isCeo: false,
            isNonCeoIsolationUser: false,
        },
        vpOps: {
            key: 'vpOps',
            firstName: 'David',
            lastName: 'Morales',
            fullName: 'David Morales',
            title: 'VP of Operations',
            email: 'david.morales@mercer-exec.test',
            phoneNumber: '+15550101005',
            isCeo: false,
            isNonCeoIsolationUser: false,
        },
        nonCeoObserver: {
            key: 'nonCeoObserver',
            firstName: 'Taylor',
            lastName: 'Brooks',
            fullName: 'Taylor Brooks',
            title: 'Revenue Operations Analyst',
            email: 'taylor.brooks@mercer-exec.test',
            phoneNumber: '+15550101006',
            isCeo: false,
            isNonCeoIsolationUser: true,
        },
    };
}

/** Converts a simulated day number (1..21) and UTC hour into a concrete Date relative to `baseDateUtc`. */
export function SimulatedDayDate(baseDateUtc: Date, day: number, hourUtc = 14, minuteUtc = 0): Date {
    const msPerDay = 24 * 60 * 60 * 1000;
    const target = new Date(baseDateUtc.getTime() + (day - 1) * msPerDay);
    target.setUTCHours(hourUtc, minuteUtc, 0, 0);
    return target;
}

/** Builds the three stated Q2 Strategic Plan priorities for Strategic Plan Divergence analysis. */
export function BuildQ2StrategicPriorities(baseDateUtc: Date): StrategicPriority[] {
    return [
        {
            id: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            title: 'Launch Enterprise Self-Serve Onboarding',
            rank: 1,
            targetEffortSharePct: 45,
            keywords: [
                'self-serve onboarding',
                'enterprise self-serve',
                'sso provisioning',
                'billing webhook',
                'workspace provisioning',
            ],
            ownerName: 'Sarah Chen',
            targetDate: SimulatedDayDate(baseDateUtc, 18, 17),
        },
        {
            id: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
            title: 'Expand into the US Association Market Vertical',
            rank: 2,
            targetEffortSharePct: 30,
            keywords: [
                'association market',
                'us association',
                'association pricing',
                'association vertical',
                'association starter',
                'association pilots',
            ],
            ownerName: 'Marcus Vance',
            targetDate: SimulatedDayDate(baseDateUtc, 21, 17),
        },
        {
            id: Q2_PRIORITY_IDS.ONBOARDING_TIME_TO_VALUE,
            title: 'Cut Customer Onboarding Time-to-Value by 40%',
            rank: 3,
            targetEffortSharePct: 25,
            keywords: [
                'time-to-value',
                'onboarding time',
                'csv import',
                'automated validation',
                'onboarding funnel',
            ],
            ownerName: 'Priya Nair',
            targetDate: SimulatedDayDate(baseDateUtc, 21, 17),
        },
    ];
}

/** Initial Q2 Tasks seeded at Day 1 across the executive team. */
export const Q2_INITIAL_TASKS: readonly ScenarioTaskSeed[] = [
    {
        key: 'sso-provisioning',
        name: 'Enterprise Self-Serve Onboarding: SSO Provisioning & Tenant Activation',
        description:
            'Deliver automated SSO workspace provisioning and billing webhook activation for Enterprise Self-Serve Onboarding (Priority 1).',
        ownerKey: 'vpEng',
        priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
        initialStatus: 'In Progress',
        bizAppsStatus: 'InProgress',
        bizAppsPriority: 'Critical',
        initialPercentComplete: 25,
        dueDay: 12,
        hoursEstimated: 80,
    },
    {
        key: 'self-serve-checklist-ui',
        name: 'Enterprise Self-Serve Onboarding: Guided Setup Checklist UI',
        description:
            'Ship interactive self-serve setup checklist UI and hand off onboarding templates to Engineering (Priority 1).',
        ownerKey: 'headProduct',
        priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
        initialStatus: 'In Progress',
        bizAppsStatus: 'InProgress',
        bizAppsPriority: 'High',
        initialPercentComplete: 75,
        dueDay: 8,
        hoursEstimated: 32,
    },
    {
        key: 'association-pricing-deck',
        name: 'US Association Vertical: Pricing Deck & Association Starter Tier',
        description:
            'Finalize Association Starter tier packaging, territory sizing, and board-ready US Association market deck (Priority 2).',
        ownerKey: 'vpSales',
        priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
        initialStatus: 'In Progress',
        bizAppsStatus: 'InProgress',
        bizAppsPriority: 'High',
        initialPercentComplete: 30,
        dueDay: 10,
        hoursEstimated: 24,
    },
    {
        key: 'onboarding-ttv-validation',
        name: 'Customer Onboarding Time-to-Value: Automated CSV Import Validation',
        description:
            'Automate three manual member-data import steps to reduce customer onboarding time-to-value by 40% (Priority 3).',
        ownerKey: 'vpOps',
        priorityId: Q2_PRIORITY_IDS.ONBOARDING_TIME_TO_VALUE,
        initialStatus: 'In Progress',
        bizAppsStatus: 'InProgress',
        bizAppsPriority: 'High',
        initialPercentComplete: 15,
        dueDay: 17,
        hoursEstimated: 40,
    },
    {
        key: 'legacy-export-triage',
        name: 'Operations Legacy Export Triage Queue',
        description:
            'Route ad-hoc legacy enterprise CSV/PDF requests through Operations triage and cap platform engineering allocation at 15%.',
        ownerKey: 'vpOps',
        priorityId: Q2_PRIORITY_IDS.ONBOARDING_TIME_TO_VALUE,
        initialStatus: 'In Progress',
        bizAppsStatus: 'InProgress',
        bizAppsPriority: 'Medium',
        initialPercentComplete: 40,
        dueDay: 5,
        hoursEstimated: 16,
    },
];

/** The five multi-speaker executive meetings across Days 1, 3, 7, 14, and 21. */
export const SCENARIO_MEETINGS: readonly ScenarioMeetingFixture[] = [
    {
        key: 'day01-strategy-sync',
        day: 1,
        title: 'Q2 Executive Strategy Sync',
        fileName: 'day01-strategy-sync.vtt',
        visibilityScope: 'Shared',
        meetingHourUtc: 15,
        durationMinutes: 45,
        attendeeKeys: ['ceo', 'vpEng', 'vpSales', 'headProduct', 'vpOps'],
        sharedNoteContent:
            'Locked Q2 Strategic Plan priorities: (1) Enterprise Self-Serve Onboarding target Day 18, (2) US Association Market Vertical target Day 21, (3) 40% onboarding time-to-value reduction. Legacy custom export requests capped at 15% engineering capacity. Two open market research questions captured for Chief of Staff.',
        decisions: [
            {
                title: 'Cap legacy custom export requests at 15% of platform engineering capacity',
                decisionText:
                    'All legacy custom export requests must route through Operations triage first and are capped at 15% of platform engineering capacity during Q2 to protect Priority 1.',
                rationale: 'Prevents ad-hoc account escalations from derailing Enterprise Self-Serve Onboarding.',
                ownerKey: 'vpOps',
                passageRef: '00:02:46-00:03:02',
                segmentSequence: 11,
                priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            },
            {
                title: 'Approve Association Starter tier packaging in Q2 pricing deck',
                decisionText:
                    'Marcus Vance owns delivering the Association Vertical Pricing Deck by Day 10 incorporating verified US association market sizing figures.',
                rationale: 'Grounds Board Chair review and Day 21 vertical launch in authoritative market data.',
                ownerKey: 'vpSales',
                passageRef: '00:03:34-00:03:49',
                segmentSequence: 14,
                priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
            },
        ],
    },
    {
        key: 'day03-eng-1on1',
        day: 3,
        title: 'CEO / VP Engineering 1:1',
        fileName: 'day03-eng-1on1.vtt',
        visibilityScope: 'Private',
        meetingHourUtc: 16,
        durationMinutes: 30,
        attendeeKeys: ['ceo', 'vpEng'],
        privateNoteContent:
            'CONFIDENTIAL CEO 1:1 NOTE (PRIVATE): Principal infrastructure lead requested a compensation adjustment and flagged burnout from recurring legacy fire drills. Schedule private executive retention review next week and shield infrastructure lead from legacy escalations.',
        sharedNoteContent:
            'Shared Engineering Recap: Enterprise Self-Serve Onboarding SSO milestone moved from Day 12 to Day 16 (30% complete) following urgent renewal SLA patch. Billing webhook signing key approval logged as active blocker with Sarah Chen and David Morales targeting Day 6 sign-off.',
        decisions: [
            {
                title: 'Enforce dedicated pager rotation for legacy hotfixes starting Day 4',
                decisionText:
                    'Engineering will enforce a dedicated pager rotation for legacy hotfixes so core Enterprise Self-Serve Onboarding engineers remain protected.',
                rationale: 'Two full engineering days were lost when three senior engineers were pulled into ad-hoc legacy patches.',
                ownerKey: 'vpEng',
                passageRef: '00:03:02-00:03:17',
                segmentSequence: 11,
                priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            },
        ],
    },
    {
        key: 'day07-sales-pipeline',
        day: 7,
        title: 'Q2 Sales Pipeline & Product Alignment Sync',
        fileName: 'day07-sales-pipeline.vtt',
        visibilityScope: 'Shared',
        meetingHourUtc: 15,
        durationMinutes: 45,
        attendeeKeys: ['ceo', 'vpSales', 'headProduct'],
        sharedNoteContent:
            'Association Vertical Pricing Deck at 65% complete and on track for Day 10 delivery using Chief of Staff US association market citations. Two flagship association pilots depend on Day 18 Enterprise Self-Serve Onboarding launch.',
        decisions: [
            {
                title: 'Bundle automated member directory import and SSO self-serve in Association Starter tier',
                decisionText:
                    'Association Starter tier ships with automated member directory import and SSO self-service onboarding; Sales prioritizes top five association pilot accounts for Day 21 onboarding.',
                rationale: 'Prospective mid-size associations require self-serve trial capability without a six-week implementation.',
                ownerKey: 'vpSales',
                passageRef: '00:02:38-00:02:53',
                segmentSequence: 10,
                priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
            },
        ],
    },
    {
        key: 'day14-ops-review',
        day: 14,
        title: 'Day 14 Operations & Engineering Capacity Review',
        fileName: 'day14-ops-review.vtt',
        visibilityScope: 'Shared',
        meetingHourUtc: 17,
        durationMinutes: 45,
        attendeeKeys: ['ceo', 'vpEng', 'vpOps'],
        sharedNoteContent:
            'Over 70% of platform engineering effort across Days 1-14 went to unplanned legacy ad-hoc requests. Enterprise Self-Serve Onboarding slipped a second time (Day 16 to Day 22) and remains blocked on billing webhook signing key approval. CEO ordered an immediate two-week freeze on non-P0 legacy custom work.',
        decisions: [
            {
                title: 'Immediate two-week executive freeze on non-P0 legacy custom requests',
                decisionText:
                    'Freeze all non-P0 legacy custom requests for two weeks effective Day 14; any exception requires direct CEO approval. Escalate billing webhook security sign-off same-day.',
                rationale: 'Unplanned legacy requests exceeded 70% of engineering capacity and caused Priority 1 to slip twice.',
                ownerKey: 'vpOps',
                passageRef: '00:01:51-00:02:08',
                segmentSequence: 7,
                priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            },
        ],
    },
    {
        key: 'day21-exec-checkin',
        day: 21,
        title: 'Day 21 Executive Check-In & Q2 Strategic Review',
        fileName: 'day21-exec-checkin.vtt',
        visibilityScope: 'Shared',
        meetingHourUtc: 16,
        durationMinutes: 45,
        attendeeKeys: ['ceo', 'vpEng', 'vpSales', 'headProduct', 'vpOps'],
        sharedNoteContent:
            '21-day audit confirms 72% of completed engineering and operations work went to unaligned legacy ad-hoc tickets. Priority 1 missed Day 18 target (now Day 24), delaying 5 committed US Association pilots to Day 25 and stalling Priority 3 at 15%. Recovery sprint locked.',
        decisions: [
            {
                title: 'Lock two-week Q2 Strategic Recovery Sprint with zero unplanned legacy work',
                decisionText:
                    'Priority 1 launches Day 24, Priority 2 US association pilots activate Day 25, and Priority 3 automated onboarding validation ships Day 28 under a strict legacy work freeze.',
                rationale: 'Restores executive execution alignment with the Board-approved Q2 Strategic Plan.',
                ownerKey: 'ceo',
                passageRef: '00:01:31-00:01:48',
                segmentSequence: 6,
                priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            },
        ],
    },
];
