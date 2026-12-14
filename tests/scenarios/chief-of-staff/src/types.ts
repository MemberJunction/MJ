import type {
    ProactiveDelegationPolicy,
    StrategicDivergenceReport,
    StrategicPriority,
    StrategicWorkSignal,
} from '@memberjunction/ai-agents';

/** Configuration options for running the multi-week Chief of Staff CEO scenario suite. */
export interface ScenarioRunConfig {
    /** Email address of the authenticated MJ user representing CEO Alex Mercer. */
    ceoEmail: string;
    /** Base simulated Day 1 start timestamp (UTC). Defaults to 21 days before `now` so Day 21 aligns with today. */
    baseDateUtc: Date;
    /** Directory where `LocalJsonCommunicationProvider` persists mock inbox & calendar JSON files. */
    mockCommDir: string;
    /** Optional path where a structured Markdown verification report is written. */
    markdownReportPath?: string | null;
    /** Optional path where a structured JSON verification report is written. */
    jsonReportPath?: string | null;
    /** When true, leaves seeded records intact after completion so MJ Explorer UI walkthroughs can inspect live data. */
    keepData: boolean;
    /** Hard per-run USD cap for proactive Research Agent delegation. */
    maxResearchRunCostUSD: number;
    /** Hard daily USD cap for proactive Research Agent delegation. */
    maxDailyResearchCostUSD: number;
}

/** Persona definition for an executive or team member in the scenario organization. */
export interface ExecutivePersona {
    key: 'ceo' | 'vpEng' | 'vpSales' | 'headProduct' | 'vpOps' | 'nonCeoObserver';
    firstName: string;
    lastName: string;
    fullName: string;
    title: string;
    email: string;
    phoneNumber: string;
    isCeo: boolean;
    isNonCeoIsolationUser: boolean;
}

/** Initial Q2 task specification seeded on Day 1 and evolved across Days 3, 7, 14, and 21. */
export interface ScenarioTaskSeed {
    key: string;
    name: string;
    description: string;
    ownerKey: ExecutivePersona['key'];
    priorityId: string;
    initialStatus: 'Pending' | 'In Progress' | 'Complete' | 'Failed' | 'Cancelled';
    bizAppsStatus: 'Open' | 'InProgress' | 'Blocked' | 'Completed';
    bizAppsPriority: 'Low' | 'Medium' | 'High' | 'Critical';
    initialPercentComplete: number;
    dueDay: number;
    hoursEstimated: number;
}

/** Parsed diarized WebVTT segment ready for `MJ: Transcript Segments` persistence. */
export interface ParsedVttSegment {
    sequence: number;
    startMs: number;
    endMs: number;
    speakerKey: string;
    speakerLabel: string;
    text: string;
    wordCount: number;
}

/** Parsed WebVTT transcript file summary. */
export interface ParsedVttTranscript {
    fileName: string;
    segments: ParsedVttSegment[];
    durationMs: number;
    totalWordCount: number;
    speakers: string[];
    fullText: string;
}

/** Metadata describing one scheduled meeting transcript fixture in the 21-day arc. */
export interface ScenarioMeetingFixture {
    key: string;
    day: number;
    title: string;
    fileName: string;
    visibilityScope: 'Private' | 'Shared';
    meetingHourUtc: number;
    durationMinutes: number;
    attendeeKeys: ExecutivePersona['key'][];
    privateNoteContent?: string;
    sharedNoteContent: string;
    decisions: Array<{
        title: string;
        decisionText: string;
        rationale: string;
        ownerKey: ExecutivePersona['key'];
        passageRef: string;
        segmentSequence: number;
        priorityId?: string | null;
    }>;
}

/** Mock inbound email fixture delivered on a simulated day. */
export interface ScenarioInboundEmail {
    id: string;
    day: number;
    hourUtc: number;
    fromName: string;
    fromEmail: string;
    toEmail: string;
    subject: string;
    rawBody: string;
    /** Canary substring inside `rawBody` that MUST NEVER appear in `MJ: Work Activities.Summary`. */
    rawBodyCanary: string;
    targetKind: 'ceoInbox' | 'cosDirect';
    priorityId?: string | null;
}

/** Mock calendar event fixture across Days 1, 3, 7, 14, and 21. */
export interface ScenarioCalendarEvent {
    id: string;
    day: number;
    startHourUtc: number;
    durationMinutes: number;
    subject: string;
    rawDescription: string;
    rawBodyCanary: string;
    organizerEmail: string;
    attendeeEmails: string[];
    location: string;
    onlineMeetingUrl: string;
}

/** Mock Teams or Slack observed message fixture exercising opt-in switches and zero-raw-body persistence. */
export interface ScenarioChatMessage {
    id: string;
    platform: 'TeamsChat' | 'Slack';
    day: number;
    hourUtc: number;
    channelId: string;
    channelName: string;
    isDirectMessage: boolean;
    senderName: string;
    senderHandle: string;
    rawBody: string;
    /** Canary substring inside `rawBody` that MUST NEVER appear in `MJ: Work Activities.Summary`. */
    rawBodyCanary: string;
    priorityId?: string | null;
    effortWeight?: number;
}

/** Mock CEO SMS wake-up message arriving into the durable Home Thread. */
export interface ScenarioSmsMessage {
    id: string;
    day: number;
    hourUtc: number;
    fromPhone: string;
    toPhone: string;
    body: string;
}

/** Single recorded assertion verdict inside the scenario verification ledger. */
export interface ScenarioAssertionResult {
    id: string;
    day: number;
    category:
        | 'AgentInstance'
        | 'HomeThread'
        | 'SMSWake'
        | 'EmailPolicy'
        | 'WorkSurfaces'
        | 'Transcripts'
        | 'RLSIsolation'
        | 'FieldSuggestions'
        | 'ProactiveResearch'
        | 'StrategicDivergence'
        | 'CompoundSmsEscalation';
    description: string;
    passed: boolean;
    detail: string;
}

/** Single real LLM or sub-agent invocation recorded in the scenario run ledger. */
export interface ScenarioLlmExecutionRecord {
    day: number;
    stepName: string;
    agentName: string;
    agentRunId: string | null;
    modelNames: string[];
    totalCostUSD: number;
    durationMs: number;
    outputExcerpt: string;
}

/** Summary of records created and verified across the entire 21-day run. */
export interface ScenarioRunSummary {
    runMarker: string;
    startedAtIso: string;
    completedAtIso: string;
    ceoEmail: string;
    baseTemplateAgentId: string;
    agentInstanceId: string;
    agentInstanceName: string;
    homeConversationId: string;
    bizAppsTasksInstalled: boolean;
    proactivePolicy: ProactiveDelegationPolicy;
    strategicPriorities: StrategicPriority[];
    strategicSignals: StrategicWorkSignal[];
    divergenceReport: StrategicDivergenceReport | null;
    researchBriefExcerpt: string;
    researchBriefCitations: Array<{ title: string; url: string | null }>;
    researchProposalExcerpt: string;
    strategicDivergenceAlertExcerpt: string;
    compoundSmsAlertBody?: string;
    compoundSmsBriefExcerpt?: string;
    rlsIsolationVerified: boolean;
    llmExecutions: ScenarioLlmExecutionRecord[];
    totalLlmCostUSD: number;
    assertions: ScenarioAssertionResult[];
    passedCount: number;
    failedCount: number;
}
