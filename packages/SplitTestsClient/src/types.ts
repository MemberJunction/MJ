/**
 * Isomorphic client-safe contracts for MemberJunction Split Tests.
 *
 * This package intentionally carries zero server or Node.js dependencies so it
 * can be imported safely by browser apps, edge routers, client SDKs, and server
 * packages alike.
 */

/**
 * Surface kind under test, aligned with `MJ: Split Tests.TargetKind`.
 */
export type SplitTestSurfaceKind =
  | 'Agent'
  | 'Checkout'
  | 'Custom'
  | 'Email'
  | 'Form'
  | 'Page'
  | 'Prompt'
  | 'Tour';

/**
 * Kind of subject participating in a split test, aligned with `MJ: Split Test Assignments.SubjectKind`.
 */
export type SplitTestSubjectKind = 'Principal' | 'User' | 'Visitor';

/**
 * Origin of an assignment decision, aligned with `MJ: Split Test Assignments.AssignmentSource`.
 */
export type SplitTestAssignmentSource =
  | 'Audience Partition'
  | 'Bandit'
  | 'Group Carryover'
  | 'Hash';

/**
 * Lifecycle status of a split test, aligned with `MJ: Split Tests.Status`.
 */
export type SplitTestStatus =
  | 'Completed'
  | 'Draft'
  | 'Killed'
  | 'Paused'
  | 'Promoted'
  | 'Running'
  | 'Scheduled';

/**
 * Reference identifying a subject (anonymous visitor, authenticated user, or entity principal).
 */
export interface SplitTestSubjectRef {
  /** Subject category: Visitor, User, or Principal. */
  SubjectKind: SplitTestSubjectKind;
  /** Entity ID when SubjectKind is Principal or User. */
  EntityID?: string | null;
  /** Record primary key string when SubjectKind is Principal or User. */
  RecordID?: string | null;
  /** Anonymous Visitor ID when SubjectKind is Visitor, or retained after promotion. */
  VisitorID?: string | null;
}

/**
 * Primitive value supported in split-test JSON payloads, overrides, and exposure metadata.
 */
export type SplitTestJsonPrimitive = string | number | boolean | null;

/**
 * Recursive JSON value supported in split-test payloads, overrides, and exposure metadata.
 */
export type SplitTestJsonValue =
  | SplitTestJsonPrimitive
  | SplitTestJsonObject
  | SplitTestJsonValue[];

/**
 * Plain JSON object map used for variant payloads, surface overrides, and exposure metadata.
 */
export interface SplitTestJsonObject {
  [key: string]: SplitTestJsonValue | undefined;
}

/**
 * Permissive covariant value union for heterogeneous surface-adapter applied outputs.
 */
export type SplitTestAppliedValue = object | SplitTestJsonValue | undefined;

/**
 * Surface-specific variant configuration payload carried on `SplitTestVariant.Configuration`.
 */
export interface SplitTestVariantConfigPayload {
  /** Surface-specific payload overrides (page block diffs, email/prompt/agent/checkout/tour overrides). */
  Payload?: SplitTestJsonObject;
  /** Optional `MJ: Templates` ID override for email/comms tests. */
  TemplateID?: string;
  /** Optional subject line override for email tests. */
  SubjectOverride?: string;
  /** Optional `MJ: AI Prompts` ID override for prompt tests. */
  PromptID?: string;
  /** Optional `MJ: Page Versions` ID override for page tests. */
  PageVersionID?: string;
  /** Extensible variant configuration bag. */
  Custom?: SplitTestJsonObject;
}

/**
 * Lightweight descriptor of a split test variant returned to surface adapters.
 */
export interface SplitTestVariantDescriptor {
  /** Primary key of `MJ: Split Test Variants`. */
  VariantID: string;
  /** Short unique key within the test and matched across a SplitTestGroup. */
  VariantKey: string;
  /** Display name of the variant. */
  Name: string;
  /** True when this variant is the baseline control arm. */
  IsControl: boolean;
  /** True when this variant is an unexposed holdout arm. */
  IsHoldout: boolean;
  /** Current traffic weight assigned to this variant. */
  TrafficWeight: number;
  /** Optional pre-traffic performance forecast supplied by Predictive Studio. */
  PredictedScore?: number | null;
  /** Parsed surface-specific configuration payload. */
  Configuration?: SplitTestVariantConfigPayload | null;
}

/**
 * Sticky assignment summary passed to surface adapters to apply a variant experience.
 */
export interface SplitTestAssignmentSummary {
  /** Primary key of `MJ: Split Test Assignments`. */
  AssignmentID: string;
  /** Primary key of `MJ: Split Tests`. */
  SplitTestID: string;
  /** Optional slug of the split test. */
  SplitTestSlug?: string;
  /** Optional parent `MJ: Split Test Groups` ID for cross-channel carryover. */
  SplitTestGroupID?: string | null;
  /** Assigned `MJ: Split Test Variants` ID. */
  VariantID: string;
  /** Assigned variant key (e.g. `control`, `variant-b`, `holdout`). */
  VariantKey: string;
  /** Display name of the assigned variant. */
  VariantName: string;
  /** True when assigned to the baseline control arm. */
  IsControl: boolean;
  /** True when assigned to an unexposed holdout arm. */
  IsHoldout: boolean;
  /** Canonical deduplication key (e.g. `p:<entityId>:<recordId>` or `v:<visitorId>`). */
  SubjectKey: string;
  /** How the assignment was determined. */
  AssignmentSource: SplitTestAssignmentSource;
  /** Original Visitor ID when an anonymous assignment was promoted to a principal. */
  PromotedFromVisitorID?: string | null;
  /** Optional HMAC-signed `?mj_stg=<groupId>:<variantKey>:<sig>` token for cross-channel links. */
  CarryoverToken?: string | null;
  /** Lifecycle status of the split test when this assignment was evaluated. */
  SplitTestStatus?: SplitTestStatus;
  /**
   * True when the effective serving variant was overridden by a non-`Running`
   * split test lifecycle status (e.g. `Killed`/`Paused`/`Draft`/`Scheduled` -> control,
   * `Completed`/`Promoted` -> winner or control). Persisted holdout subjects remain in
   * holdout (`IsHoldout = true`, `LifecycleOverridden = false`) unless the test is
   * `Promoted` with a resolved `WinnerVariantID`.
   */
  LifecycleOverridden?: boolean;
  /**
   * Original persisted variant key preserved for analysis when {@link LifecycleOverridden}
   * overrides a pre-existing sticky assignment.
   */
  PersistedVariantKey?: string | null;
  /** Parsed surface-specific variant configuration payload. */
  Configuration?: SplitTestVariantConfigPayload | null;
}

/**
 * Structural components of an `?mj_stg=<groupId>:<variantKey>:<sig>` carryover token.
 * Client-side parsing never verifies cryptographic authenticity; servers must verify HMAC signatures.
 */
export interface ParsedCarryoverTokenParts {
  /** Group ID or cohesion key identifying the `MJ: Split Test Groups` parent. */
  GroupID: string;
  /** Assigned variant key carried across channels. */
  VariantKey: string;
  /** Server-generated signature segment (optionally prefixed with hex expiration). */
  Signature: string;
}

/**
 * Surface adapter contract implemented for each testable MJ surface
 * (Pages, Comms, Prompts, Agents, Checkout, Guided Tours, or Custom).
 *
 * Adapters translate surface-native context into canonical split-test subjects,
 * extract inbound cross-channel carryover tokens, apply variant overrides, and
 * produce structured exposure metadata without pulling server dependencies into
 * browser or edge bundles.
 */
export interface ISplitTestSurfaceAdapter<
  TContext = SplitTestJsonObject,
  TApplied = SplitTestJsonObject
> {
  /** Target surface kind matching `MJ: Split Tests.TargetKind`. */
  readonly SurfaceKind: SplitTestSurfaceKind;
  /** Unique human-readable adapter identifier. */
  readonly AdapterName: string;
  /** Resolves the canonical split-test subject reference from surface-specific context. */
  ResolveSubject(context: TContext): SplitTestSubjectRef | null;
  /** Extracts a raw `?mj_stg=` carryover token from the surface context, if present. */
  ExtractCarryoverToken(context: TContext): string | null;
  /** Applies the assigned variant overrides to produce a surface-native runtime payload. */
  ApplyVariant(context: TContext, assignment: SplitTestAssignmentSummary): TApplied;
  /** Builds structured exposure metadata for telemetry and engagement logging. */
  BuildExposureMetadata(context: TContext, assignment: SplitTestAssignmentSummary): SplitTestJsonObject;
}
