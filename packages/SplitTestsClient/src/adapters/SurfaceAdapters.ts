import {
  AppendCarryoverTokenToURL,
  ExtractCarryoverTokenFromURL,
  SPLIT_TEST_CARRYOVER_QUERY_PARAM,
} from '../carryoverUrl';
import type {
  ISplitTestSurfaceAdapter,
  SplitTestAppliedValue,
  SplitTestAssignmentSummary,
  SplitTestJsonObject,
  SplitTestJsonValue,
  SplitTestSubjectRef,
  SplitTestSurfaceKind,
} from '../types';

/** Helper that resolves a subject reference from common visitor/principal/user fields. */
function resolveCommonSubject(fields: {
  PrincipalEntityID?: string | null;
  PrincipalRecordID?: string | null;
  UserID?: string | null;
  UserEntityID?: string | null;
  VisitorID?: string | null;
}): SplitTestSubjectRef | null {
  if (fields.PrincipalEntityID && fields.PrincipalRecordID) {
    return {
      SubjectKind: 'Principal',
      EntityID: fields.PrincipalEntityID,
      RecordID: fields.PrincipalRecordID,
      VisitorID: fields.VisitorID ?? null,
    };
  }
  if (fields.UserID) {
    return {
      SubjectKind: 'User',
      EntityID: fields.UserEntityID ?? null,
      RecordID: fields.UserID,
      VisitorID: fields.VisitorID ?? null,
    };
  }
  if (fields.VisitorID) {
    return {
      SubjectKind: 'Visitor',
      VisitorID: fields.VisitorID,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Pages Surface Adapter
// ---------------------------------------------------------------------------

/** Runtime context for a Page split-test evaluation (SSR or client-side). */
export interface PageSurfaceContext {
  /** Page ID being rendered. */
  PageID: string;
  /** Default Page Version ID when control or holdout applies. */
  DefaultPageVersionID?: string | null;
  /** Request URL or query string potentially carrying `?mj_stg=`. */
  RequestURL?: string | null;
  /** Explicit query map if already parsed by the router. */
  QueryParams?: Record<string, string | undefined>;
  /** Anonymous visitor ID from `mj_vid` cookie. */
  VisitorID?: string | null;
  /** Resolved principal entity ID, if authenticated. */
  PrincipalEntityID?: string | null;
  /** Resolved principal record ID, if authenticated. */
  PrincipalRecordID?: string | null;
  /** Authenticated user ID, if present. */
  UserID?: string | null;
  /** Base block overrides before variant patching. */
  BaseBlockOverrides?: SplitTestJsonObject;
}

/** Resolved Page render instructions produced by {@link PagesSurfaceAdapter}. */
export interface PageSurfaceAppliedVariant {
  /** Page ID under test. */
  PageID: string;
  /** Effective Page Version ID to render. */
  PageVersionID: string | null;
  /** Merged block/spec override map for the assigned variant. */
  BlockOverrides: SplitTestJsonObject;
  /** Variant key applied. */
  VariantKey: string;
  /** True when the visitor is in an unexposed holdout arm. */
  IsHoldout: boolean;
  /** Carryover token to propagate on outbound page links, if present. */
  CarryoverToken: string | null;
}

/**
 * Surface adapter for MJ Pages (`TargetKind = 'Page'`).
 */
export class PagesSurfaceAdapter implements ISplitTestSurfaceAdapter<PageSurfaceContext, PageSurfaceAppliedVariant> {
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Page';
  public readonly AdapterName: string = 'PagesSurfaceAdapter';

  public ResolveSubject(context: PageSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: PageSurfaceContext): string | null {
    const fromQuery = context.QueryParams?.[SPLIT_TEST_CARRYOVER_QUERY_PARAM];
    if (fromQuery && fromQuery.trim().length > 0) {
      return fromQuery.trim();
    }
    return ExtractCarryoverTokenFromURL(context.RequestURL);
  }

  public ApplyVariant(context: PageSurfaceContext, assignment: SplitTestAssignmentSummary): PageSurfaceAppliedVariant {
    const config = assignment.Configuration;
    const baseOverrides = context.BaseBlockOverrides ?? {};
    const variantPayload = assignment.IsHoldout ? {} : (config?.Payload ?? {});
    return {
      PageID: context.PageID,
      PageVersionID: assignment.IsHoldout
        ? (context.DefaultPageVersionID ?? null)
        : (config?.PageVersionID ?? context.DefaultPageVersionID ?? null),
      BlockOverrides: { ...baseOverrides, ...variantPayload },
      VariantKey: assignment.VariantKey,
      IsHoldout: assignment.IsHoldout,
      CarryoverToken: assignment.CarryoverToken ?? null,
    };
  }

  public BuildExposureMetadata(
    context: PageSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      PageID: context.PageID,
      RequestURL: context.RequestURL ?? null,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Comms Surface Adapter
// ---------------------------------------------------------------------------

/** Runtime context for a Comms (Email/SMS) split-test send. */
export interface CommsSurfaceContext {
  /** Recipient principal entity ID. */
  PrincipalEntityID?: string | null;
  /** Recipient principal record ID. */
  PrincipalRecordID?: string | null;
  /** Optional user ID when targeting MJ Users. */
  UserID?: string | null;
  /** Default template ID before variant override. */
  DefaultTemplateID?: string | null;
  /** Default email subject before variant override. */
  DefaultSubject?: string | null;
  /** Outbound CTA or landing URLs to decorate with `?mj_stg=` when carryover is active. */
  OutboundLinks?: string[];
  /** Optional carryover token already present in context. */
  CarryoverToken?: string | null;
}

/** Resolved Comms send payload produced by {@link CommsSurfaceAdapter}. */
export interface CommsSurfaceAppliedVariant {
  /** True when the recipient belongs to the holdout arm and should be excluded from send. */
  SuppressSend: boolean;
  /** Effective template ID to render. */
  TemplateID: string | null;
  /** Effective message subject line. */
  Subject: string | null;
  /** Variant-specific template data overrides. */
  TemplateOverrides: SplitTestJsonObject;
  /** Outbound links decorated with `?mj_stg=<token>` when a carryover token is available. */
  DecoratedLinks: string[];
  /** Variant key applied. */
  VariantKey: string;
}

/**
 * Surface adapter for MJ Communications (`TargetKind = 'Email'`).
 */
export class CommsSurfaceAdapter implements ISplitTestSurfaceAdapter<CommsSurfaceContext, CommsSurfaceAppliedVariant> {
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Email';
  public readonly AdapterName: string = 'CommsSurfaceAdapter';

  public ResolveSubject(context: CommsSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: CommsSurfaceContext): string | null {
    return context.CarryoverToken?.trim() || null;
  }

  public ApplyVariant(context: CommsSurfaceContext, assignment: SplitTestAssignmentSummary): CommsSurfaceAppliedVariant {
    const config = assignment.Configuration;
    const links = context.OutboundLinks ?? [];
    const token = assignment.CarryoverToken ?? null;
    const decoratedLinks = token && !assignment.IsHoldout
      ? links.map((link) => AppendCarryoverTokenToURL(link, token))
      : [...links];

    return {
      SuppressSend: assignment.IsHoldout,
      TemplateID: assignment.IsHoldout
        ? (context.DefaultTemplateID ?? null)
        : (config?.TemplateID ?? context.DefaultTemplateID ?? null),
      Subject: assignment.IsHoldout
        ? (context.DefaultSubject ?? null)
        : (config?.SubjectOverride ?? context.DefaultSubject ?? null),
      TemplateOverrides: assignment.IsHoldout ? {} : { ...(config?.Payload ?? {}) },
      DecoratedLinks: decoratedLinks,
      VariantKey: assignment.VariantKey,
    };
  }

  public BuildExposureMetadata(
    context: CommsSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      TemplateID: assignment.Configuration?.TemplateID ?? context.DefaultTemplateID ?? null,
      SuppressSend: assignment.IsHoldout,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Prompts Surface Adapter
// ---------------------------------------------------------------------------

/** Runtime context for an AI Prompt split-test execution. */
export interface PromptSurfaceContext {
  /** Default `MJ: AI Prompts` ID before variant override. */
  DefaultPromptID: string;
  /** Optional user ID executing the prompt. */
  UserID?: string | null;
  /** Optional principal entity ID. */
  PrincipalEntityID?: string | null;
  /** Optional principal record ID. */
  PrincipalRecordID?: string | null;
  /** Optional anonymous visitor ID. */
  VisitorID?: string | null;
  /** Base prompt runtime parameters. */
  BaseParameters?: SplitTestJsonObject;
  /** Optional carryover token from upstream channel. */
  CarryoverToken?: string | null;
}

/** Resolved Prompt execution instructions produced by {@link PromptsSurfaceAdapter}. */
export interface PromptSurfaceAppliedVariant {
  /** Effective `MJ: AI Prompts` ID to execute. */
  PromptID: string;
  /** Merged prompt parameters including variant overrides. */
  Parameters: SplitTestJsonObject;
  /** Variant key applied. */
  VariantKey: string;
  /** True when assigned to holdout. */
  IsHoldout: boolean;
}

/**
 * Surface adapter for MJ AI Prompts (`TargetKind = 'Prompt'`).
 */
export class PromptsSurfaceAdapter implements ISplitTestSurfaceAdapter<PromptSurfaceContext, PromptSurfaceAppliedVariant> {
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Prompt';
  public readonly AdapterName: string = 'PromptsSurfaceAdapter';

  public ResolveSubject(context: PromptSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: PromptSurfaceContext): string | null {
    return context.CarryoverToken?.trim() || null;
  }

  public ApplyVariant(
    context: PromptSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): PromptSurfaceAppliedVariant {
    const config = assignment.Configuration;
    const baseParams = context.BaseParameters ?? {};
    const overrides = assignment.IsHoldout ? {} : (config?.Payload ?? {});
    return {
      PromptID: assignment.IsHoldout
        ? context.DefaultPromptID
        : (config?.PromptID ?? context.DefaultPromptID),
      Parameters: { ...baseParams, ...overrides },
      VariantKey: assignment.VariantKey,
      IsHoldout: assignment.IsHoldout,
    };
  }

  public BuildExposureMetadata(
    context: PromptSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      DefaultPromptID: context.DefaultPromptID,
      EffectivePromptID: assignment.Configuration?.PromptID ?? context.DefaultPromptID,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Agents Surface Adapter
// ---------------------------------------------------------------------------

/** Runtime context for an AI Agent split-test execution. */
export interface AgentSurfaceContext {
  /** Default `MJ: AI Agents` ID. */
  DefaultAgentID: string;
  /** Optional default `MJ: AI Configurations` ID. */
  DefaultConfigurationID?: string | null;
  /** Optional user ID invoking the agent. */
  UserID?: string | null;
  /** Optional principal entity ID. */
  PrincipalEntityID?: string | null;
  /** Optional principal record ID. */
  PrincipalRecordID?: string | null;
  /** Optional anonymous visitor ID. */
  VisitorID?: string | null;
  /** Base runtime options for the agent run. */
  BaseOptions?: SplitTestJsonObject;
  /** Optional carryover token from upstream channel. */
  CarryoverToken?: string | null;
}

/** Resolved Agent execution instructions produced by {@link AgentsSurfaceAdapter}. */
export interface AgentSurfaceAppliedVariant {
  /** Effective `MJ: AI Agents` ID to run. */
  AgentID: string;
  /** Effective `MJ: AI Configurations` ID, if overridden. */
  ConfigurationID: string | null;
  /** Merged agent runtime options. */
  Options: SplitTestJsonObject;
  /** Variant key applied. */
  VariantKey: string;
  /** True when assigned to holdout. */
  IsHoldout: boolean;
}

/**
 * Surface adapter for MJ AI Agents (`TargetKind = 'Agent'`).
 */
export class AgentsSurfaceAdapter implements ISplitTestSurfaceAdapter<AgentSurfaceContext, AgentSurfaceAppliedVariant> {
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Agent';
  public readonly AdapterName: string = 'AgentsSurfaceAdapter';

  public ResolveSubject(context: AgentSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: AgentSurfaceContext): string | null {
    return context.CarryoverToken?.trim() || null;
  }

  public ApplyVariant(
    context: AgentSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): AgentSurfaceAppliedVariant {
    const payload = assignment.IsHoldout ? {} : (assignment.Configuration?.Payload ?? {});
    const overrideAgentId = typeof payload['AgentID'] === 'string' ? payload['AgentID'] : undefined;
    const overrideConfigId = typeof payload['ConfigurationID'] === 'string' ? payload['ConfigurationID'] : undefined;
    return {
      AgentID: overrideAgentId ?? context.DefaultAgentID,
      ConfigurationID: overrideConfigId ?? context.DefaultConfigurationID ?? null,
      Options: { ...(context.BaseOptions ?? {}), ...payload },
      VariantKey: assignment.VariantKey,
      IsHoldout: assignment.IsHoldout,
    };
  }

  public BuildExposureMetadata(
    context: AgentSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      DefaultAgentID: context.DefaultAgentID,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Checkout Surface Adapter
// ---------------------------------------------------------------------------

/** Runtime context for a Checkout flow split-test evaluation. */
export interface CheckoutSurfaceContext {
  /** Checkout session or cart identifier. */
  CheckoutSessionID: string;
  /** Request or checkout URL potentially carrying `?mj_stg=`. */
  CheckoutURL?: string | null;
  /** Optional anonymous visitor ID. */
  VisitorID?: string | null;
  /** Optional principal entity ID. */
  PrincipalEntityID?: string | null;
  /** Optional principal record ID. */
  PrincipalRecordID?: string | null;
  /** Optional user ID. */
  UserID?: string | null;
  /** Default pricing, offer, or layout config. */
  BaseCheckoutConfig?: SplitTestJsonObject;
}

/** Resolved Checkout configuration produced by {@link CheckoutSurfaceAdapter}. */
export interface CheckoutSurfaceAppliedVariant {
  /** Checkout session identifier. */
  CheckoutSessionID: string;
  /** Effective checkout flow/pricing configuration. */
  CheckoutConfig: SplitTestJsonObject;
  /** Optional coupon or offer code from variant payload. */
  OfferCode: string | null;
  /** Variant key applied. */
  VariantKey: string;
  /** True when assigned to holdout. */
  IsHoldout: boolean;
}

/**
 * Surface adapter for Checkout flows (`TargetKind = 'Checkout'`).
 */
export class CheckoutSurfaceAdapter
  implements ISplitTestSurfaceAdapter<CheckoutSurfaceContext, CheckoutSurfaceAppliedVariant>
{
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Checkout';
  public readonly AdapterName: string = 'CheckoutSurfaceAdapter';

  public ResolveSubject(context: CheckoutSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: CheckoutSurfaceContext): string | null {
    return ExtractCarryoverTokenFromURL(context.CheckoutURL);
  }

  public ApplyVariant(
    context: CheckoutSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): CheckoutSurfaceAppliedVariant {
    const payload = assignment.IsHoldout ? {} : (assignment.Configuration?.Payload ?? {});
    const offerCode = typeof payload['OfferCode'] === 'string' ? payload['OfferCode'] : null;
    return {
      CheckoutSessionID: context.CheckoutSessionID,
      CheckoutConfig: { ...(context.BaseCheckoutConfig ?? {}), ...payload },
      OfferCode: offerCode,
      VariantKey: assignment.VariantKey,
      IsHoldout: assignment.IsHoldout,
    };
  }

  public BuildExposureMetadata(
    context: CheckoutSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      CheckoutSessionID: context.CheckoutSessionID,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }
}

// ---------------------------------------------------------------------------
// 6. Guided Tours Surface Adapter
// ---------------------------------------------------------------------------

/** Descriptor for a single step inside a Guided Tour variant payload. */
export interface GuidedTourStepOverride {
  /** Unique step key within the tour. */
  StepKey: string;
  /** Optional title override. */
  Title?: string;
  /** Optional body copy override. */
  Body?: string;
  /** Optional target element CSS selector. */
  TargetSelector?: string;
  /** Optional step display order. */
  Sequence?: number;
}

/** Runtime context for a Guided Tour split-test evaluation. */
export interface GuidedTourSurfaceContext {
  /** Default Guided Tour ID or slug. */
  DefaultTourID: string;
  /** Optional current app route or URL (checked for `?mj_stg=` carryover token). */
  CurrentURL?: string | null;
  /** Optional authenticated user ID. */
  UserID?: string | null;
  /** Optional principal entity ID. */
  PrincipalEntityID?: string | null;
  /** Optional principal record ID. */
  PrincipalRecordID?: string | null;
  /** Optional anonymous visitor ID. */
  VisitorID?: string | null;
  /** Default tour step sequence before variant overrides. */
  DefaultSteps?: GuidedTourStepOverride[];
}

/** Resolved Guided Tour plan produced by {@link GuidedToursSurfaceAdapter}. */
export interface GuidedTourSurfaceAppliedVariant {
  /** Effective Guided Tour ID to launch. */
  TourID: string;
  /** True when the subject is in a holdout group and should not see the tour. */
  SuppressTour: boolean;
  /** Effective ordered step overrides for the assigned tour variant. */
  Steps: GuidedTourStepOverride[];
  /** Variant-level tour configuration overrides (trigger mode, placement, dismissal policy). */
  TourOptions: SplitTestJsonObject;
  /** Variant key applied. */
  VariantKey: string;
  /** True when assigned to holdout. */
  IsHoldout: boolean;
}

/** Engagement payload emitted by Guided Tours hook for `Tour Step` / `Tour Complete`. */
export interface GuidedTourEngagementEventPayload {
  /** Canonical `EngagementEvent.EventType` (`Tour Step` or `Tour Complete`). */
  EventType: 'Tour Step' | 'Tour Complete';
  /** Channel (`Product`). */
  Channel: 'Product';
  /** Split test ID associated with the tour experiment. */
  SplitTestID: string;
  /** Assigned split test variant ID. */
  SplitTestVariantID: string;
  /** Structured tour telemetry properties. */
  Properties: SplitTestJsonObject;
}

/** Parses and validates a GuidedTourStepOverride entry from JSON payloads. */
function parseGuidedTourStepOverride(value: SplitTestJsonValue): GuidedTourStepOverride | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const stepKey = value['StepKey'];
  if (typeof stepKey !== 'string' || stepKey.length === 0) {
    return null;
  }
  const step: GuidedTourStepOverride = { StepKey: stepKey };
  if (typeof value['Title'] === 'string') {
    step.Title = value['Title'];
  }
  if (typeof value['Body'] === 'string') {
    step.Body = value['Body'];
  }
  if (typeof value['TargetSelector'] === 'string') {
    step.TargetSelector = value['TargetSelector'];
  }
  if (typeof value['Sequence'] === 'number' && Number.isFinite(value['Sequence'])) {
    step.Sequence = value['Sequence'];
  }
  return step;
}

/**
 * Surface adapter for Guided Tours (`TargetKind = 'Tour'`), providing variant
 * step overrides, holdout suppression, and structured `Tour Step` / `Tour Complete`
 * engagement hook payloads.
 */
export class GuidedToursSurfaceAdapter
  implements ISplitTestSurfaceAdapter<GuidedTourSurfaceContext, GuidedTourSurfaceAppliedVariant>
{
  public readonly SurfaceKind: SplitTestSurfaceKind = 'Tour';
  public readonly AdapterName: string = 'GuidedToursSurfaceAdapter';

  public ResolveSubject(context: GuidedTourSurfaceContext): SplitTestSubjectRef | null {
    return resolveCommonSubject(context);
  }

  public ExtractCarryoverToken(context: GuidedTourSurfaceContext): string | null {
    return ExtractCarryoverTokenFromURL(context.CurrentURL);
  }

  public ApplyVariant(
    context: GuidedTourSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): GuidedTourSurfaceAppliedVariant {
    const payload = assignment.IsHoldout ? {} : (assignment.Configuration?.Payload ?? {});
    const tourId = typeof payload['TourID'] === 'string' ? payload['TourID'] : context.DefaultTourID;
    const rawSteps: GuidedTourStepOverride[] = Array.isArray(payload['Steps'])
      ? payload['Steps']
          .map(parseGuidedTourStepOverride)
          .filter((step): step is GuidedTourStepOverride => step !== null)
      : (context.DefaultSteps ?? []);
    return {
      TourID: tourId,
      SuppressTour: assignment.IsHoldout,
      Steps: assignment.IsHoldout ? [] : rawSteps,
      TourOptions: { ...payload },
      VariantKey: assignment.VariantKey,
      IsHoldout: assignment.IsHoldout,
    };
  }

  public BuildExposureMetadata(
    context: GuidedTourSurfaceContext,
    assignment: SplitTestAssignmentSummary,
  ): SplitTestJsonObject {
    return {
      SurfaceKind: this.SurfaceKind,
      DefaultTourID: context.DefaultTourID,
      SuppressTour: assignment.IsHoldout,
      VariantKey: assignment.VariantKey,
      AssignmentSource: assignment.AssignmentSource,
      SplitTestStatus: assignment.SplitTestStatus ?? null,
      LifecycleOverridden: assignment.LifecycleOverridden === true,
    };
  }

  /**
   * Builds a canonical `Tour Step` or `Tour Complete` engagement event payload
   * bound to the active split test assignment.
   */
  public BuildTourEngagementEvent(
    assignment: SplitTestAssignmentSummary,
    eventType: 'Tour Step' | 'Tour Complete',
    tourId: string,
    stepKey?: string,
    extraProperties?: SplitTestJsonObject,
  ): GuidedTourEngagementEventPayload {
    return {
      EventType: eventType,
      Channel: 'Product',
      SplitTestID: assignment.SplitTestID,
      SplitTestVariantID: assignment.VariantID,
      Properties: {
        TourID: tourId,
        VariantKey: assignment.VariantKey,
        ...(stepKey ? { StepKey: stepKey } : {}),
        ...(extraProperties ?? {}),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Surface Adapter Registry
// ---------------------------------------------------------------------------

/**
 * Contravariant base adapter signature accepted by {@link SplitTestSurfaceAdapterRegistry}
 * without any unsafe type assertions.
 */
export type RegisteredSplitTestSurfaceAdapter = ISplitTestSurfaceAdapter<never, SplitTestAppliedValue>;

/**
 * Lightweight client-safe registry mapping {@link SplitTestSurfaceKind} values
 * to their {@link ISplitTestSurfaceAdapter} implementations.
 */
export class SplitTestSurfaceAdapterRegistry {
  private readonly adapters = new Map<SplitTestSurfaceKind, RegisteredSplitTestSurfaceAdapter>();

  /** Registers or replaces the surface adapter for its declared `SurfaceKind`. */
  public RegisterAdapter<TContext, TApplied extends SplitTestAppliedValue>(
    adapter: ISplitTestSurfaceAdapter<TContext, TApplied>,
  ): void {
    this.adapters.set(adapter.SurfaceKind, adapter);
  }

  /** Looks up the registered surface adapter for the given surface kind. */
  public GetAdapter(surfaceKind: SplitTestSurfaceKind): RegisteredSplitTestSurfaceAdapter | undefined {
    return this.adapters.get(surfaceKind);
  }

  /** Lists all registered surface adapters in insertion order. */
  public ListAdapters(): RegisteredSplitTestSurfaceAdapter[] {
    return Array.from(this.adapters.values());
  }
}

/**
 * Creates a {@link SplitTestSurfaceAdapterRegistry} pre-populated with the six
 * standard MemberJunction surface adapters: Pages, Comms, Prompts, Agents,
 * Checkout, and Guided Tours.
 */
export function CreateDefaultSurfaceAdapterRegistry(): SplitTestSurfaceAdapterRegistry {
  const registry = new SplitTestSurfaceAdapterRegistry();
  registry.RegisterAdapter(new PagesSurfaceAdapter());
  registry.RegisterAdapter(new CommsSurfaceAdapter());
  registry.RegisterAdapter(new PromptsSurfaceAdapter());
  registry.RegisterAdapter(new AgentsSurfaceAdapter());
  registry.RegisterAdapter(new CheckoutSurfaceAdapter());
  registry.RegisterAdapter(new GuidedToursSurfaceAdapter());
  return registry;
}
