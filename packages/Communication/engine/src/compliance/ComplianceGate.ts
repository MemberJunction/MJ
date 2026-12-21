import { MJGlobal, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  BaseComplianceRule,
  CommunicationEngineBase,
  ComplianceAuditSnapshot,
  ComplianceEvalContext,
  ComplianceGateResult,
  ComplianceObligations,
  ComplianceRuleOutcome,
  EnforcementMode,
  type ExternalConsentBridgeDecision,
  type ExternalOptInConsent,
  MessageClass,
  type PrincipalRecordRef,
  SuppressionReason,
} from '@memberjunction/communication-types';
import type { MJCommunicationSuppressionEntity } from '@memberjunction/core-entities';
import { ConsentBridgeDiscoveryCache, EvaluateConsentBridges } from '../ConsentService';
import { PrincipalRecordIdsEqual } from '../DefaultCommunicationPrincipal';
import { JurisdictionResolver } from './JurisdictionResolver';
import type { QuietHoursEvalContext } from './rules/QuietHoursRuleDriver';

/** `Reason` of the block returned for a `Marketing` message that names no preference. */
export const PREFERENCE_REQUIRED_REASON = 'PreferenceRequired';

/**
 * Per-recipient inputs to {@link ComplianceGate.Evaluate} that are not part of the rule context.
 */
export interface ComplianceGateEvalOptions {
  /**
   * Candidate suppressions. The gate keeps only those that are active, unexpired and match the
   * recipient, sender chain, channel, preference and message class.
   */
  Suppressions: MJCommunicationSuppressionEntity[];
  /**
   * The recipient's jurisdiction as an `MJ: Jurisdictions` ID or `Code`; `null` or omitted when
   * unknown.
   */
  RecipientJurisdiction?: string | null;
  /** The sender's jurisdiction. Defaults to the sender's `JurisdictionID`. */
  SenderJurisdiction?: string | null;
  /** Enforcement mode used when the sender has none. Defaults to `'Enforce'`. */
  InstanceEnforcementMode?: EnforcementMode;
  /** Unsubscribe link to place in the returned obligations, when already known. */
  UnsubscribeURL?: string;
  /**
   * Pre-evaluated external consent decisions from ClassFactory-registered
   * `BaseCommunicationConsentBridge` subclasses for `ctx.Principal` (or tagged per-principal via
   * `ExternalConsentBridgeDecision.Principal`).
   */
  ExternalBridgeDecisions?: ExternalConsentBridgeDecision[];
  /**
   * Pre-evaluated external consent decisions specifically for an Agent endpoint's owner principal
   * (`ctx.OwnerPrincipal` / `ctx.Endpoint.OwnerPrincipal*`). Recency is compared strictly against
   * `ctx.OwnerPrincipalPreference` and owner opt-outs/pending states are inherited unconditionally.
   */
  OwnerExternalBridgeDecisions?: ExternalConsentBridgeDecision[];
}

interface SuppressionEvaluation {
  HardBlock?: MJCommunicationSuppressionEntity;
  OverridableBlocks: MJCommunicationSuppressionEntity[];
}

interface RegimeEvaluation {
  BlockedReason?: string;
  QuietHoursDeferral?: ComplianceRuleOutcome;
  Obligations: ComplianceObligations;
  ApplicableRegimes: string[];
  ExpandedRecipientJurisdictions: string[];
  ExpandedSenderJurisdictions: string[];
  MergedRules: Record<string, Record<string, unknown>>;
}

interface ExternalBridgeEvalOutcome {
  Blocked?: { Reason: string; Detail: string };
  ExternalOptInSatisfied: boolean;
  ExternalOptInConsentAt?: Date;
}

interface PartitionedBridgeEvaluation {
  Owner: PrincipalRecordRef | null;
  HasDistinctOwner: boolean;
  OwnerOutcome: ExternalBridgeEvalOutcome;
  PrincipalOutcome: ExternalBridgeEvalOutcome;
  ForeignOutcome: ExternalBridgeEvalOutcome;
  /** Qualifying external opt-in governing `ctx.OwnerPrincipalPreference` (when Agent endpoint). */
  OwnerExternalOptIn?: ExternalOptInConsent;
  /** Qualifying external opt-in governing the effective recipient preference. */
  RecipientExternalOptIn?: ExternalOptInConsent;
}

const ALL_CLASSES: ReadonlySet<MessageClass> = new Set([
  'Transactional',
  'Operational',
  'Marketing',
]);
const NON_TRANSACTIONAL_CLASSES: ReadonlySet<MessageClass> = new Set([
  'Operational',
  'Marketing',
]);
const MESSAGE_CLASS_RANK: Record<MessageClass, number> = {
  Transactional: 0,
  Operational: 1,
  Marketing: 2,
};

/**
 * 5-step compliance gate:
 * 1. Endpoint.Status & Suppressions (Endpoint.Status + CommunicationSuppression)
 * 2. Regimes (expands jurisdictions, merges 9 rule types)
 * 3. Preferences (runs only when PreferenceID is set; handles Pending + Option B override)
 * 4. QuietHours (Deferred + DeferUntil)
 * 5. Result (EnforcementMode Off/Shadow/Enforce; Hard Bounce / Invalid Address always blocked)
 */
export class ComplianceGate {
  private readonly resolver: JurisdictionResolver;

  constructor(resolver?: JurisdictionResolver) {
    this.resolver = resolver ?? new JurisdictionResolver();
  }

  /**
   * Async wrapper over {@link Evaluate} that discovers ClassFactory-registered
   * `BaseCommunicationConsentBridge` subclasses for `ctx.Principal` (and, when `ctx.Endpoint.EndpointKind === 'Agent'`,
   * its owner principal), evaluates external consent, and passes the results into {@link Evaluate}.
   */
  public async EvaluateWithBridges(
    ctx: ComplianceEvalContext,
    options: ComplianceGateEvalOptions,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    bridgeTimeoutMs?: number,
  ): Promise<ComplianceGateResult> {
    const collectedPrincipal: ExternalConsentBridgeDecision[] = [...(options.ExternalBridgeDecisions ?? [])];
    const collectedOwner: ExternalConsentBridgeDecision[] = [...(options.OwnerExternalBridgeDecisions ?? [])];
    const discoveryCache = new ConsentBridgeDiscoveryCache();

    if (ctx.Principal) {
      const principalDecisions = await EvaluateConsentBridges(
        {
          Principal: ctx.Principal,
          ChannelID: ctx.ChannelID,
          PreferenceID: ctx.Preference?.ID,
          SenderID: ctx.Sender.ID,
          MessageClass: ctx.MessageClass,
          Now: ctx.Now,
          Provider: provider,
        },
        contextUser,
        discoveryCache,
        bridgeTimeoutMs,
      );
      collectedPrincipal.push(...principalDecisions);
    }

    const owner = resolveAgentOwnerPrincipal(ctx);
    if (owner && (!ctx.Principal || !principalsMatch(owner, ctx.Principal))) {
      const ownerDecisions = await EvaluateConsentBridges(
        {
          Principal: owner,
          ChannelID: ctx.ChannelID,
          PreferenceID: ctx.Preference?.ID,
          SenderID: ctx.Sender.ID,
          MessageClass: ctx.MessageClass,
          Now: ctx.Now,
          Provider: provider,
        },
        contextUser,
        discoveryCache,
        bridgeTimeoutMs,
      );
      collectedOwner.push(...ownerDecisions);
    }

    return this.Evaluate(ctx, {
      ...options,
      ExternalBridgeDecisions: collectedPrincipal,
      OwnerExternalBridgeDecisions: collectedOwner,
    });
  }

  /**
   * Evaluates one recipient. Synchronous and free of I/O: every row it needs is on `ctx`, in
   * `options`, or in the engine's metadata cache.
   */
  public Evaluate(
    ctx: ComplianceEvalContext,
    options: ComplianceGateEvalOptions,
  ): ComplianceGateResult {
    const enforcementMode: EnforcementMode =
      ctx.Sender.EnforcementMode ?? options.InstanceEnforcementMode ?? 'Enforce';

    // Step 1: Endpoint status, Suppressions & External consent bridge partition/recency
    const endpointBlock = this.evaluateEndpointStatus(ctx);
    const suppressionResult = this.evaluateSuppressions(ctx, options.Suppressions);
    const senderJurisdiction = options.SenderJurisdiction ?? ctx.Sender.JurisdictionID ?? null;
    const externalDecisions = options.ExternalBridgeDecisions ?? [];
    const ownerExternalDecisions = options.OwnerExternalBridgeDecisions ?? [];
    const allExternalDecisions =
      ownerExternalDecisions.length > 0
        ? [...externalDecisions, ...ownerExternalDecisions]
        : externalDecisions;
    const bridgeEvaluation = this.evaluatePartitionedBridges(
      ctx,
      externalDecisions,
      ownerExternalDecisions,
    );

    // Step 2: Regimes
    const regimeResult = this.evaluateRegimes(
      ctx,
      options.RecipientJurisdiction ?? null,
      senderJurisdiction,
      options.UnsubscribeURL,
      bridgeEvaluation,
    );

    const auditSnapshot: ComplianceAuditSnapshot = {
      EnforcementMode: enforcementMode,
      ApplicableRegimes: regimeResult.ApplicableRegimes,
      ExpandedRecipientJurisdictions: regimeResult.ExpandedRecipientJurisdictions,
      ExpandedSenderJurisdictions: regimeResult.ExpandedSenderJurisdictions,
      MergedRules: regimeResult.MergedRules,
      ...(allExternalDecisions.length > 0 ? { ExternalBridgeDecisions: allExternalDecisions } : {}),
    };

    // A Marketing message must be sent under a preference. The preference is what the recipient's
    // opt-out, the one-click unsubscribe header and the preference page all refer to; without one
    // an unsubscribe has nothing specific to apply to. This is a malformed send, not a compliance
    // finding about the recipient, so no enforcement mode waives it.
    if (ctx.MessageClass === 'Marketing' && !ctx.Preference) {
      return {
        Decision: 'Blocked',
        Reason: PREFERENCE_REQUIRED_REASON,
        Detail: 'A Marketing message must be sent under a preference (Envelope.PreferenceID)',
        Obligations: regimeResult.Obligations,
        AuditSnapshot: auditSnapshot,
      };
    }

    if (endpointBlock?.IsTerminal) {
      return this.applyEnforcementMode(
        {
          Decision: 'Blocked',
          Reason: endpointBlock.Reason,
          Detail: endpointBlock.Detail,
          Obligations: regimeResult.Obligations,
          AuditSnapshot: auditSnapshot,
        },
        endpointBlock.Reason,
      );
    }

    if (suppressionResult.HardBlock) {
      return this.applyEnforcementMode(
        {
          Decision: 'Blocked',
          Reason: suppressionResult.HardBlock.Reason,
          Detail: `Suppressed by ${suppressionResult.HardBlock.Reason}`,
          SuppressionID: suppressionResult.HardBlock.ID,
          Obligations: regimeResult.Obligations,
          AuditSnapshot: auditSnapshot,
        },
        suppressionResult.HardBlock.Reason,
      );
    }

    if (endpointBlock) {
      return this.applyEnforcementMode(
        {
          Decision: 'Blocked',
          Reason: endpointBlock.Reason,
          Detail: endpointBlock.Detail,
          Obligations: regimeResult.Obligations,
          AuditSnapshot: auditSnapshot,
        },
        endpointBlock.Reason,
      );
    }

    // Step 3: Preferences, Agent owner opt-out inheritance, external consent bridges & Option B override
    const prefBlock = this.evaluatePreferences(
      ctx,
      suppressionResult.OverridableBlocks,
      regimeResult.MergedRules,
      auditSnapshot,
      bridgeEvaluation,
    );
    if (prefBlock) {
      return this.applyEnforcementMode({
        Decision: 'Blocked',
        Reason: prefBlock.Reason,
        Detail: prefBlock.Detail,
        SuppressionID: prefBlock.SuppressionID,
        Obligations: regimeResult.Obligations,
        AuditSnapshot: auditSnapshot,
      });
    }

    if (regimeResult.BlockedReason) {
      return this.applyEnforcementMode({
        Decision: 'Blocked',
        Reason: 'ComplianceRegime',
        Detail: regimeResult.BlockedReason,
        Obligations: regimeResult.Obligations,
        AuditSnapshot: auditSnapshot,
      });
    }

    // Step 4: QuietHours
    if (regimeResult.QuietHoursDeferral && regimeResult.QuietHoursDeferral.DeferUntil) {
      return this.applyEnforcementMode({
        Decision: 'Deferred',
        Reason: 'QuietHours',
        Detail: regimeResult.QuietHoursDeferral.FailureReason,
        DeferUntil: regimeResult.QuietHoursDeferral.DeferUntil,
        Obligations: regimeResult.Obligations,
        AuditSnapshot: auditSnapshot,
      });
    }

    // Step 5: Allowed
    return {
      Decision: 'Allowed',
      Obligations: regimeResult.Obligations,
      AuditSnapshot: auditSnapshot,
    };
  }

  private evaluateEndpointStatus(
    ctx: ComplianceEvalContext,
  ): { Reason: SuppressionReason | 'Erased'; Detail: string; IsTerminal: boolean } | null {
    switch (ctx.Endpoint.Status) {
      case 'Hard Bounced':
        return {
          Reason: 'Hard Bounce',
          Detail: 'Endpoint status is Hard Bounced',
          IsTerminal: true,
        };
      case 'Invalid':
        return {
          Reason: 'Invalid Address',
          Detail: 'Endpoint status is Invalid',
          IsTerminal: true,
        };
      case 'Erased':
        return {
          Reason: 'Erased',
          Detail: 'Endpoint status is Erased',
          IsTerminal: true,
        };
      case 'Complained':
        if (NON_TRANSACTIONAL_CLASSES.has(ctx.MessageClass)) {
          return {
            Reason: 'Spam Complaint',
            Detail: 'Endpoint status is Complained',
            IsTerminal: false,
          };
        }
        return null;
      default:
        return null;
    }
  }

  private evaluateSuppressions(
    ctx: ComplianceEvalContext,
    suppressions: MJCommunicationSuppressionEntity[],
  ): SuppressionEvaluation {
    const senderChain = new UUIDSet([ctx.Sender.ID, ...ctx.SenderAncestors]);
    const nowMs = ctx.Now.getTime();
    const overridable: MJCommunicationSuppressionEntity[] = [];
    let hardBlock: MJCommunicationSuppressionEntity | undefined;

    for (const s of suppressions) {
      if (s.Status !== 'Active') continue;
      if (s.ExpiresAt && s.ExpiresAt.getTime() <= nowMs) continue;
      if (!this.matchesTarget(s, ctx)) continue;
      if (s.CommunicationSenderID !== null && !senderChain.Has(s.CommunicationSenderID)) continue;
      if (s.BaseMessageTypeID !== null && !UUIDsEqual(s.BaseMessageTypeID, ctx.ChannelID)) continue;
      if (
        s.CommunicationPreferenceID !== null &&
        (!ctx.Preference || !UUIDsEqual(s.CommunicationPreferenceID, ctx.Preference.ID))
      ) {
        continue;
      }
      if (!this.reasonCoversMessage(s, ctx.MessageClass)) continue;

      if (s.Reason === 'User Unsubscribe' && s.CommunicationPreferenceID === null) {
        overridable.push(s);
        continue;
      }

      if (s.Reason === 'Hard Bounce' || s.Reason === 'Invalid Address') {
        return { HardBlock: s, OverridableBlocks: overridable };
      }
      hardBlock = hardBlock ?? s;
    }

    if (hardBlock) {
      return { HardBlock: hardBlock, OverridableBlocks: overridable };
    }
    return { OverridableBlocks: overridable };
  }

  private matchesTarget(s: MJCommunicationSuppressionEntity, ctx: ComplianceEvalContext): boolean {
    if (s.CommunicationEndpointID !== null && UUIDsEqual(s.CommunicationEndpointID, ctx.Endpoint.ID)) {
      return true;
    }
    if (
      ctx.Principal &&
      s.EntityID !== null &&
      UUIDsEqual(s.EntityID, ctx.Principal.EntityID) &&
      PrincipalRecordIdsEqual(ctx.Principal.EntityID, s.RecordID, ctx.Principal.RecordID)
    ) {
      return true;
    }
    const owner = resolveAgentOwnerPrincipal(ctx);
    if (
      owner &&
      s.EntityID !== null &&
      UUIDsEqual(s.EntityID, owner.EntityID) &&
      PrincipalRecordIdsEqual(owner.EntityID, s.RecordID, owner.RecordID)
    ) {
      return true;
    }
    return false;
  }

  private reasonCoversMessage(
    s: MJCommunicationSuppressionEntity,
    messageClass: MessageClass,
  ): boolean {
    switch (s.Reason) {
      case 'Hard Bounce':
      case 'Invalid Address':
        return ALL_CLASSES.has(messageClass);
      case 'Spam Complaint':
      case 'Admin Block':
        return NON_TRANSACTIONAL_CLASSES.has(messageClass);
      case 'User Unsubscribe':
      case 'Policy':
        return s.CommunicationPreferenceID !== null || NON_TRANSACTIONAL_CLASSES.has(messageClass);
      default:
        return false;
    }
  }

  /** Whether `channelID` is the `Email` base message type. False when the channel is not known. */
  private isEmailChannel(channelID: string): boolean {
    const channels = CommunicationEngineBase.Instance.BaseMessageTypes ?? [];
    return channels.some((t) => UUIDsEqual(t.ID, channelID) && t.Type?.trim().toLowerCase() === 'email');
  }

  private evaluateRegimes(
    ctx: ComplianceEvalContext,
    recipientJurisdiction: string | null,
    senderJurisdiction: string | null,
    unsubscribeURL: string | undefined,
    bridgeEvaluation: PartitionedBridgeEvaluation,
  ): RegimeEvaluation {
    const active = this.resolver.CollectActiveRegimes({
      RecipientJurisdiction: recipientJurisdiction,
      SenderJurisdiction: senderJurisdiction,
    });
    const groupedRules = this.resolver.CollectRulesByType(
      active.Regimes,
      ctx.ChannelID,
      ctx.MessageClass,
    );

    // Marketing email always carries the one-click unsubscribe header, whether or not a regime is
    // enabled. It is a mailbox-provider requirement (RFC 8058), not a jurisdictional one, and the
    // unsubscribe route works for every message. A regime can add obligations; it cannot remove
    // this one.
    const baselineOneClickHeader = ctx.MessageClass === 'Marketing' && this.isEmailChannel(ctx.ChannelID);

    const obligations: ComplianceObligations = {
      RequireOneClickHeader: baselineOneClickHeader,
      RequireFooterUnsubscribe: false,
      RequireSenderPostalAddress: false,
      SenderPostalAddress: ctx.Sender.PostalAddress ?? undefined,
      SenderName: ctx.Sender.FromName ?? ctx.Sender.Name ?? undefined,
      AllowOpenPixel: true,
      AllowClickTracking: true,
      UnsubscribeURL: unsubscribeURL,
      PreferenceCenterURL: ctx.Sender.PreferenceCenterURL ?? undefined,
    };

    const mergedRules: Record<string, Record<string, unknown>> = {};
    const jurisdictionTimezones = this.resolver.GetJurisdictionTimezones(recipientJurisdiction);
    const isAgentWithOwnerPref =
      ctx.Endpoint.EndpointKind === 'Agent' && Boolean(ctx.OwnerPrincipalPreference);
    const effectiveLocalPref =
      ctx.PrincipalPreference ?? (isAgentWithOwnerPref ? ctx.OwnerPrincipalPreference : undefined);
    const governingExternalOptIn = this.resolveExternalOptInForLocalPref(
      ctx,
      bridgeEvaluation,
    );
    const externalSupersedesRegimePref =
      Boolean(governingExternalOptIn?.Satisfied) &&
      (!effectiveLocalPref ||
        effectiveLocalPref.State === 'Opted Out' ||
        effectiveLocalPref.State === 'Pending');
    // When external bridge opt-in governs (either no local row or strictly newer than a stale
    // local Opted Out/Pending row), clear evalCtx.PrincipalPreference and propagate ExternalOptIn
    // without fabricating OptInMethod:'Double' or ConsentText so RequireDoubleOptIn and
    // ConsentEvidence continue to fail closed unless explicitly proven.
    const effectiveRegimePrincipalPref = externalSupersedesRegimePref
      ? undefined
      : effectiveLocalPref;
    const effectiveRegimeExternalOptIn = externalSupersedesRegimePref
      ? governingExternalOptIn
      : undefined;
    const ownerSupersededByExternal = Boolean(
      isAgentWithOwnerPref &&
        ctx.OwnerPrincipalPreference &&
        (ctx.OwnerPrincipalPreference.State === 'Opted Out' ||
          ctx.OwnerPrincipalPreference.State === 'Pending') &&
        bridgeEvaluation.OwnerExternalOptIn?.Satisfied,
    );
    let blockedReason: string | undefined;
    let quietHoursDeferral: ComplianceRuleOutcome | undefined;

    for (const group of groupedRules) {
      const driver = this.instantiateRuleDriver(group.RuleType.DriverClass);
      if (!driver) {
        if (!blockedReason) {
          blockedReason = `Compliance rule driver '${group.RuleType.DriverClass}' for '${group.RuleType.Name}' could not be loaded`;
        }
        continue;
      }

      const paramSets: Record<string, unknown>[] = [];
      let paramError: string | undefined;
      for (const r of group.Rules) {
        const parsed = this.parseRuleParams(r.Parameters);
        if (parsed.Error) {
          paramError = parsed.Error;
          break;
        }
        paramSets.push(parsed.Params);
      }
      if (paramError) {
        if (!blockedReason) {
          blockedReason = `${paramError} in rule '${group.RuleType.Name}'`;
        }
        continue;
      }

      let merged: ReturnType<typeof driver.MergeStrictest>;
      try {
        merged = driver.MergeStrictest(paramSets);
      } catch (err) {
        // A driver that rejects its parameters cannot decide; a compliance gate that cannot decide blocks.
        if (!blockedReason) {
          blockedReason = `Invalid parameters in rule '${group.RuleType.Name}': ${err instanceof Error ? err.message : String(err)}`;
        }
        continue;
      }
      mergedRules[group.RuleType.Name] = merged;

      const evalCtx: QuietHoursEvalContext = {
        ...ctx,
        PrincipalPreference: effectiveRegimePrincipalPref,
        ExternalOptIn: effectiveRegimeExternalOptIn,
        JurisdictionTimezones: jurisdictionTimezones,
      };
      const outcome = driver.Evaluate(merged, evalCtx);
      if (outcome.ObligationsPatch) {
        Object.assign(obligations, outcome.ObligationsPatch);
        obligations.RequireOneClickHeader = obligations.RequireOneClickHeader || baselineOneClickHeader;
      }
      if (!outcome.Passed) {
        if (outcome.Decision === 'Deferred') {
          quietHoursDeferral = outcome;
        } else if (!blockedReason) {
          blockedReason = outcome.FailureReason ?? `Blocked by ${group.RuleType.Name}`;
        }
      }

      // Agent endpoints unconditionally inherit owner principal consent expiry even when the
      // agent principal also carries its own unexpired PrincipalPreference row or when the
      // owner's opt-in comes strictly from an external consent bridge without a local row.
      if (
        !blockedReason &&
        ctx.Endpoint.EndpointKind === 'Agent' &&
        isConsentExpiryRule(group.RuleType.Name, group.RuleType.DriverClass)
      ) {
        if (ctx.OwnerPrincipalPreference) {
          if (ownerSupersededByExternal) {
            if (effectiveRegimeExternalOptIn !== bridgeEvaluation.OwnerExternalOptIn) {
              const ownerExtExpiryOutcome = driver.Evaluate(merged, {
                ...evalCtx,
                PrincipalPreference: undefined,
                ExternalOptIn: bridgeEvaluation.OwnerExternalOptIn,
              });
              if (!ownerExtExpiryOutcome.Passed && ownerExtExpiryOutcome.Decision !== 'Deferred') {
                blockedReason =
                  ownerExtExpiryOutcome.FailureReason ?? `Owner principal consent blocked by ${group.RuleType.Name}`;
              }
            }
          } else if (effectiveRegimePrincipalPref !== ctx.OwnerPrincipalPreference) {
            const ownerExpiryOutcome = driver.Evaluate(merged, {
              ...evalCtx,
              PrincipalPreference: ctx.OwnerPrincipalPreference,
              ExternalOptIn: undefined,
            });
            if (!ownerExpiryOutcome.Passed && ownerExpiryOutcome.Decision !== 'Deferred') {
              blockedReason =
                ownerExpiryOutcome.FailureReason ?? `Owner principal consent blocked by ${group.RuleType.Name}`;
            }
          }
        } else if (
          bridgeEvaluation.OwnerExternalOptIn?.Satisfied &&
          effectiveRegimeExternalOptIn !== bridgeEvaluation.OwnerExternalOptIn
        ) {
          const ownerExtExpiryOutcome = driver.Evaluate(merged, {
            ...evalCtx,
            PrincipalPreference: undefined,
            ExternalOptIn: bridgeEvaluation.OwnerExternalOptIn,
          });
          if (!ownerExtExpiryOutcome.Passed && ownerExtExpiryOutcome.Decision !== 'Deferred') {
            blockedReason =
              ownerExtExpiryOutcome.FailureReason ?? `Owner principal consent blocked by ${group.RuleType.Name}`;
          }
        }
      }
    }

    // Direct ExpiresAt check for Agent owner principal preference even when no ConsentExpiry
    // regime rule is active.
    if (
      !blockedReason &&
      ctx.MessageClass !== 'Transactional' &&
      isAgentWithOwnerPref &&
      !ownerSupersededByExternal &&
      ctx.OwnerPrincipalPreference?.ExpiresAt &&
      ctx.OwnerPrincipalPreference.ExpiresAt.getTime() <= ctx.Now.getTime()
    ) {
      blockedReason = 'Owner principal consent has expired (ExpiresAt)';
    }

    return {
      BlockedReason: blockedReason,
      QuietHoursDeferral: quietHoursDeferral,
      Obligations: obligations,
      ApplicableRegimes: active.Regimes.map((r) => r.Name),
      ExpandedRecipientJurisdictions: this.resolver.GetJurisdictionCodes(
        active.ExpandedRecipientJurisdictions,
      ),
      ExpandedSenderJurisdictions: this.resolver.GetJurisdictionCodes(
        active.ExpandedSenderJurisdictions,
      ),
      MergedRules: mergedRules,
    };
  }

  private evaluatePartitionedBridges(
    ctx: ComplianceEvalContext,
    externalDecisions: ExternalConsentBridgeDecision[],
    ownerExternalDecisions: ExternalConsentBridgeDecision[],
  ): PartitionedBridgeEvaluation {
    const owner = resolveAgentOwnerPrincipal(ctx);
    const hasDistinctOwner = Boolean(owner && (!ctx.Principal || !principalsMatch(owner, ctx.Principal)));
    const partitioned = partitionExternalBridgeDecisions(
      ctx,
      owner,
      hasDistinctOwner,
      externalDecisions,
      ownerExternalDecisions,
    );

    // Owner external opt-out and pending states are compared ONLY against the owner's own local
    // preference and are inherited unconditionally — the agent principal's local opt-in never overrides them.
    const ownerOutcome =
      partitioned.OwnerDecisions.length > 0
        ? this.evaluateExternalBridgeDecisions(
            ctx,
            ctx.OwnerPrincipalPreference,
            partitioned.OwnerDecisions,
          )
        : { ExternalOptInSatisfied: false };

    // Recipient external decisions are compared ONLY against the recipient's own local preference
    // when an Agent endpoint has a distinct owner — the owner's local opt-in never overrides them.
    const recipientLocalPref = hasDistinctOwner
      ? ctx.PrincipalPreference
      : (ctx.PrincipalPreference ?? (ctx.Endpoint.EndpointKind === 'Agent' ? ctx.OwnerPrincipalPreference : undefined));
    const principalOutcome =
      partitioned.PrincipalDecisions.length > 0
        ? this.evaluateExternalBridgeDecisions(
            ctx,
            recipientLocalPref,
            partitioned.PrincipalDecisions,
          )
        : { ExternalOptInSatisfied: false };

    const foreignOutcome =
      partitioned.ForeignDecisions.length > 0
        ? this.evaluateExternalBridgeDecisions(ctx, undefined, partitioned.ForeignDecisions)
        : { ExternalOptInSatisfied: false };

    const ownerOptInSource =
      ctx.Endpoint.EndpointKind === 'Agent'
        ? ownerOutcome.ExternalOptInSatisfied
          ? ownerOutcome
          : !hasDistinctOwner && principalOutcome.ExternalOptInSatisfied
            ? principalOutcome
            : undefined
        : undefined;
    const recipientOptInSource = principalOutcome.ExternalOptInSatisfied
      ? principalOutcome
      : owner !== null && (!ctx.Principal || !hasDistinctOwner) && ownerOutcome.ExternalOptInSatisfied
        ? ownerOutcome
        : undefined;

    return {
      Owner: owner,
      HasDistinctOwner: hasDistinctOwner,
      OwnerOutcome: ownerOutcome,
      PrincipalOutcome: principalOutcome,
      ForeignOutcome: foreignOutcome,
      OwnerExternalOptIn: ownerOptInSource
        ? {
            Satisfied: true,
            ...(ownerOptInSource.ExternalOptInConsentAt
              ? { ConsentAt: ownerOptInSource.ExternalOptInConsentAt }
              : {}),
          }
        : undefined,
      RecipientExternalOptIn: recipientOptInSource
        ? {
            Satisfied: true,
            ...(recipientOptInSource.ExternalOptInConsentAt
              ? { ConsentAt: recipientOptInSource.ExternalOptInConsentAt }
              : {}),
          }
        : undefined,
    };
  }

  private resolveExternalOptInForLocalPref(
    ctx: ComplianceEvalContext,
    bridgeEvaluation: PartitionedBridgeEvaluation,
  ): ExternalOptInConsent | undefined {
    if (ctx.PrincipalPreference) {
      return bridgeEvaluation.RecipientExternalOptIn;
    }
    if (ctx.Endpoint.EndpointKind === 'Agent' && ctx.OwnerPrincipalPreference) {
      return bridgeEvaluation.HasDistinctOwner
        ? bridgeEvaluation.OwnerExternalOptIn
        : (bridgeEvaluation.RecipientExternalOptIn ?? bridgeEvaluation.OwnerExternalOptIn);
    }
    if (ctx.Endpoint.EndpointKind === 'Agent' && bridgeEvaluation.Owner !== null) {
      return bridgeEvaluation.RecipientExternalOptIn ?? bridgeEvaluation.OwnerExternalOptIn;
    }
    return bridgeEvaluation.RecipientExternalOptIn;
  }

  private evaluatePreferences(
    ctx: ComplianceEvalContext,
    overridableSuppressions: ReadonlyArray<MJCommunicationSuppressionEntity>,
    mergedRules: Record<string, Record<string, unknown>>,
    auditSnapshot: ComplianceAuditSnapshot,
    bridgeEvaluation: PartitionedBridgeEvaluation,
  ): { Reason: string; Detail: string; SuppressionID?: string } | null {
    // Agent endpoints inherit owner principal opt-out and pending double opt-in state unconditionally
    // unless superseded by a strictly newer external consent bridge opt-in for that same owner.
    if (ctx.Endpoint.EndpointKind === 'Agent' && ctx.OwnerPrincipalPreference) {
      const ownerLocalSuperseded =
        (ctx.OwnerPrincipalPreference.State === 'Opted Out' ||
          ctx.OwnerPrincipalPreference.State === 'Pending') &&
        Boolean(bridgeEvaluation.OwnerExternalOptIn?.Satisfied);
      if (!ownerLocalSuperseded) {
        if (ctx.OwnerPrincipalPreference.State === 'Opted Out') {
          return {
            Reason: 'OptedOut',
            Detail: `Agent endpoint inherited Opted Out preference from owner principal`,
          };
        }
        if (
          ctx.OwnerPrincipalPreference.State === 'Pending' &&
          (ctx.MessageClass === 'Marketing' || ctx.MessageClass === 'Operational')
        ) {
          return {
            Reason: 'DoubleOptInPending',
            Detail: `Agent endpoint inherited pending double opt-in from owner principal`,
          };
        }
      }
    }

    if (bridgeEvaluation.OwnerOutcome.Blocked) {
      return bridgeEvaluation.OwnerOutcome.Blocked;
    }
    if (bridgeEvaluation.PrincipalOutcome.Blocked) {
      return bridgeEvaluation.PrincipalOutcome.Blocked;
    }
    if (bridgeEvaluation.ForeignOutcome.Blocked) {
      return bridgeEvaluation.ForeignOutcome.Blocked;
    }

    const externalOptInSatisfied = Boolean(
      this.resolveExternalOptInForLocalPref(ctx, bridgeEvaluation)?.Satisfied,
    );
    const effectiveLocalPref =
      ctx.PrincipalPreference ?? (ctx.Endpoint.EndpointKind === 'Agent' ? ctx.OwnerPrincipalPreference : undefined);

    if (!ctx.Preference) {
      if (overridableSuppressions.length > 0) {
        const blocking = overridableSuppressions[0];
        return {
          Reason: blocking.Reason,
          Detail: 'Blocked by User Unsubscribe suppression',
          SuppressionID: blocking.ID,
        };
      }
      return null;
    }

    if (ctx.Preference.Status === 'Disabled') {
      return {
        Reason: 'PreferenceDisabled',
        Detail: `Preference '${ctx.Preference.Name}' is disabled`,
      };
    }

    if (
      ctx.Preference.MessageClass &&
      MESSAGE_CLASS_RANK[ctx.MessageClass] < MESSAGE_CLASS_RANK[ctx.Preference.MessageClass]
    ) {
      return {
        Reason: 'MessageClassMismatch',
        Detail: `Envelope MessageClass '${ctx.MessageClass}' is less strict than preference '${ctx.Preference.Name}' MessageClass '${ctx.Preference.MessageClass}'`,
      };
    }

    const pp = effectiveLocalPref;
    if (pp) {
      if (pp.State === 'Pending') {
        if (ctx.MessageClass === 'Marketing' || ctx.MessageClass === 'Operational') {
          if (externalOptInSatisfied) {
            if (overridableSuppressions.length > 0) {
              const blocking = overridableSuppressions[0];
              return {
                Reason: blocking.Reason,
                Detail: 'Blocked by User Unsubscribe suppression',
                SuppressionID: blocking.ID,
              };
            }
            return null;
          }
          return {
            Reason: 'DoubleOptInPending',
            Detail: 'Double opt-in confirmation is pending',
          };
        }
        return null;
      }

      if (pp.State === 'Opted Out') {
        if (externalOptInSatisfied) {
          if (overridableSuppressions.length > 0) {
            const blocking = overridableSuppressions[0];
            return {
              Reason: blocking.Reason,
              Detail: 'Blocked by User Unsubscribe suppression',
              SuppressionID: blocking.ID,
            };
          }
          return null;
        }
        return {
          Reason: 'OptedOut',
          Detail: `Principal opted out of preference '${ctx.Preference.Name}'`,
        };
      }

      // State === 'Opted In': every matching overridable User Unsubscribe suppression must be
      // overridden strictly by the matching principal's own qualifying resubscribe preference.
      return this.evaluateOverridableSuppressions(ctx, bridgeEvaluation.Owner, overridableSuppressions, auditSnapshot);
    }

    // No PrincipalPreference row
    if (overridableSuppressions.length > 0) {
      const blocking = overridableSuppressions[0];
      return {
        Reason: blocking.Reason,
        Detail: 'Blocked by User Unsubscribe suppression',
        SuppressionID: blocking.ID,
      };
    }

    if (externalOptInSatisfied) {
      return null;
    }

    const consentRule = mergedRules['ConsentModel'];
    const isSoftOptInAllowed =
      consentRule?.Model === 'opt-in' &&
      consentRule?.SoftOptIn === true &&
      ctx.PrincipalAttributes?.IsExistingCustomer === true;

    if (!isSoftOptInAllowed && ctx.Preference.DefaultState === 'Opted Out') {
      return {
        Reason: 'OptedOut',
        Detail: `Preference '${ctx.Preference.Name}' defaults to Opted Out`,
      };
    }

    return null;
  }

  private evaluateExternalBridgeDecisions(
    ctx: ComplianceEvalContext,
    localPref: ComplianceEvalContext['PrincipalPreference'],
    externalDecisions: ExternalConsentBridgeDecision[],
  ): ExternalBridgeEvalOutcome {
    if (externalDecisions.length === 0) {
      return { ExternalOptInSatisfied: false };
    }
    const localConsentMs = effectiveLocalConsentMs(localPref);
    const isNonTransactional = NON_TRANSACTIONAL_CLASSES.has(ctx.MessageClass);
    const enforceExternalOptOut = isNonTransactional || Boolean(ctx.Preference);
    const localIsBlockingState = localPref?.State === 'Opted Out' || localPref?.State === 'Pending';
    let externalOptInSatisfied = false;
    let latestExternalOptInMs: number | null = null;
    let latestExternalOptInDate: Date | undefined;

    for (const entry of externalDecisions) {
      const { BridgeKey, Decision } = entry;
      if (Decision.State === 'Unknown') {
        continue;
      }
      const externalMs =
        Decision.ConsentAt instanceof Date && Number.isFinite(Decision.ConsentAt.getTime())
          ? Decision.ConsentAt.getTime()
          : null;
      const localIsStrictlyNewer =
        localConsentMs !== null && externalMs !== null && localConsentMs > externalMs;
      const externalIsStrictlyNewer =
        localConsentMs !== null && externalMs !== null && externalMs > localConsentMs;

      if (Decision.State === 'Opted Out' && enforceExternalOptOut) {
        if (localPref?.State === 'Opted In' && localIsStrictlyNewer) {
          continue;
        }
        return {
          Blocked: {
            Reason: 'ExternalOptOut',
            Detail: Decision.Reason ?? `Opted out via consent bridge '${BridgeKey}'`,
          },
          ExternalOptInSatisfied: false,
        };
      }

      if (Decision.State === 'Pending' && isNonTransactional) {
        const localConfirmedBeatsPending =
          localPref?.State === 'Opted In' &&
          (localIsStrictlyNewer ||
            (Boolean(localPref.ConfirmedAt) &&
              localConsentMs !== null &&
              externalMs !== null &&
              localConsentMs >= externalMs));
        if (localConfirmedBeatsPending) {
          continue;
        }
        return {
          Blocked: {
            Reason: 'DoubleOptInPending',
            Detail: Decision.Reason ?? `Double opt-in pending via consent bridge '${BridgeKey}'`,
          },
          ExternalOptInSatisfied: false,
        };
      }

      if (Decision.State === 'Opted In') {
        const qualifies = !localIsBlockingState || externalIsStrictlyNewer;
        if (qualifies) {
          externalOptInSatisfied = true;
          if (
            externalMs !== null &&
            (latestExternalOptInMs === null || externalMs > latestExternalOptInMs)
          ) {
            latestExternalOptInMs = externalMs;
            latestExternalOptInDate = Decision.ConsentAt;
          }
        }
      }
    }

    return {
      ExternalOptInSatisfied: externalOptInSatisfied,
      ...(latestExternalOptInDate ? { ExternalOptInConsentAt: latestExternalOptInDate } : {}),
    };
  }

  private evaluateOverridableSuppressions(
    ctx: ComplianceEvalContext,
    owner: PrincipalRecordRef | null,
    overridableSuppressions: ReadonlyArray<MJCommunicationSuppressionEntity>,
    auditSnapshot: ComplianceAuditSnapshot,
  ): { Reason: string; Detail: string; SuppressionID: string } | null {
    if (overridableSuppressions.length === 0) {
      return null;
    }

    for (const suppression of overridableSuppressions) {
      const targetPref = this.resolvePreferenceForOverridableSuppression(suppression, ctx, owner);
      if (!targetPref || targetPref.State !== 'Opted In' || !this.canApplyOptionBOverride(targetPref, suppression)) {
        return {
          Reason: suppression.Reason,
          Detail:
            targetPref?.State === 'Opted In'
              ? 'User Unsubscribe suppression not overridden by preference consent'
              : 'Blocked by User Unsubscribe suppression',
          SuppressionID: suppression.ID,
        };
      }
    }

    auditSnapshot.OverrideApplied = 'OptionB:PreferenceResubscribe';
    return null;
  }

  private resolvePreferenceForOverridableSuppression(
    s: MJCommunicationSuppressionEntity,
    ctx: ComplianceEvalContext,
    owner: PrincipalRecordRef | null,
  ): ComplianceEvalContext['PrincipalPreference'] {
    const targetsPrincipal = Boolean(
      ctx.Principal &&
        s.EntityID !== null &&
        UUIDsEqual(s.EntityID, ctx.Principal.EntityID) &&
        PrincipalRecordIdsEqual(ctx.Principal.EntityID, s.RecordID, ctx.Principal.RecordID),
    );
    const targetsOwner = Boolean(
      owner &&
        s.EntityID !== null &&
        UUIDsEqual(s.EntityID, owner.EntityID) &&
        PrincipalRecordIdsEqual(owner.EntityID, s.RecordID, owner.RecordID),
    );

    if (targetsOwner && !targetsPrincipal) {
      return ctx.OwnerPrincipalPreference;
    }
    if (targetsPrincipal && !targetsOwner) {
      return ctx.PrincipalPreference;
    }
    if (targetsPrincipal && targetsOwner) {
      return ctx.PrincipalPreference ?? ctx.OwnerPrincipalPreference;
    }
    if (ctx.Principal) {
      return ctx.PrincipalPreference;
    }
    return ctx.Endpoint.EndpointKind === 'Agent'
      ? (ctx.PrincipalPreference ?? ctx.OwnerPrincipalPreference)
      : ctx.PrincipalPreference;
  }

  private canApplyOptionBOverride(
    pp: NonNullable<ComplianceEvalContext['PrincipalPreference']>,
    suppression: MJCommunicationSuppressionEntity,
  ): boolean {
    if (pp.ConsentAt.getTime() <= suppression.EffectiveAt.getTime()) {
      return false;
    }
    if (pp.ConsentSource !== 'Signup Form' && pp.ConsentSource !== 'Preference Center') {
      return false;
    }
    return pp.OptInMethod === 'Double' || pp.CommunicationLogID !== null;
  }

  private applyEnforcementMode(
    result: ComplianceGateResult,
    suppressionReason?: SuppressionReason | 'Erased',
  ): ComplianceGateResult {
    const isHardBounceOrInvalid =
      suppressionReason === 'Hard Bounce' ||
      suppressionReason === 'Invalid Address' ||
      suppressionReason === 'Erased';

    if (isHardBounceOrInvalid || result.AuditSnapshot.EnforcementMode === 'Enforce') {
      return result;
    }

    if (result.AuditSnapshot.EnforcementMode === 'Shadow') {
      return {
        Decision: 'Allowed',
        Reason: result.Reason,
        Detail: `Shadow mode: would have ${result.Decision} (${result.Detail ?? result.Reason ?? 'policy'})`,
        SuppressionID: result.SuppressionID,
        Obligations: result.Obligations,
        AuditSnapshot: result.AuditSnapshot,
      };
    }

    // EnforcementMode === 'Off'
    return {
      Decision: 'Allowed',
      Obligations: result.Obligations,
      AuditSnapshot: result.AuditSnapshot,
    };
  }

  private instantiateRuleDriver(driverClass: string): BaseComplianceRule | null {
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseComplianceRule>(
      BaseComplianceRule,
      driverClass,
    );
    if (!instance || instance.constructor === BaseComplianceRule) {
      return null;
    }
    return instance;
  }

  private parseRuleParams(raw: string | null): { Params: Record<string, unknown>; Error?: string } {
    if (!raw || !raw.trim()) return { Params: {} };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { Params: parsed as Record<string, unknown> };
      }
      return { Params: {}, Error: 'Rule parameters must be a JSON object' };
    } catch {
      return { Params: {}, Error: 'Malformed JSON in rule parameters' };
    }
  }
}

function isConsentExpiryRule(ruleTypeName: string, driverClass: string): boolean {
  return driverClass === 'ConsentExpiryRuleDriver' || ruleTypeName === 'ConsentExpiry';
}

function effectiveLocalConsentMs(
  localPref: ComplianceEvalContext['PrincipalPreference'],
): number | null {
  const consentMs =
    localPref?.ConsentAt instanceof Date && Number.isFinite(localPref.ConsentAt.getTime())
      ? localPref.ConsentAt.getTime()
      : null;
  const confirmedMs =
    localPref?.ConfirmedAt instanceof Date && Number.isFinite(localPref.ConfirmedAt.getTime())
      ? localPref.ConfirmedAt.getTime()
      : null;
  if (consentMs !== null && confirmedMs !== null) {
    return Math.max(consentMs, confirmedMs);
  }
  return confirmedMs ?? consentMs;
}

function resolveAgentOwnerPrincipal(ctx: ComplianceEvalContext): PrincipalRecordRef | null {
  if (ctx.Endpoint.EndpointKind !== 'Agent') {
    return null;
  }
  if (ctx.OwnerPrincipal) {
    return ctx.OwnerPrincipal;
  }
  if (ctx.Endpoint.OwnerPrincipalEntityID && ctx.Endpoint.OwnerPrincipalRecordID) {
    return {
      EntityID: ctx.Endpoint.OwnerPrincipalEntityID,
      RecordID: ctx.Endpoint.OwnerPrincipalRecordID,
    };
  }
  return null;
}

function principalsMatch(a: PrincipalRecordRef, b: PrincipalRecordRef): boolean {
  return UUIDsEqual(a.EntityID, b.EntityID) && PrincipalRecordIdsEqual(a.EntityID, a.RecordID, b.RecordID);
}

function partitionExternalBridgeDecisions(
  ctx: ComplianceEvalContext,
  owner: PrincipalRecordRef | null,
  hasDistinctOwner: boolean,
  externalDecisions: ReadonlyArray<ExternalConsentBridgeDecision>,
  ownerExternalDecisions: ReadonlyArray<ExternalConsentBridgeDecision>,
): {
  OwnerDecisions: ExternalConsentBridgeDecision[];
  PrincipalDecisions: ExternalConsentBridgeDecision[];
  ForeignDecisions: ExternalConsentBridgeDecision[];
} {
  const ownerDecisions: ExternalConsentBridgeDecision[] = [...ownerExternalDecisions];
  const principalDecisions: ExternalConsentBridgeDecision[] = [];
  const foreignDecisions: ExternalConsentBridgeDecision[] = [];

  for (const entry of externalDecisions) {
    const decisionPrincipal = entry.Principal;
    if (!decisionPrincipal) {
      if (hasDistinctOwner) {
        // Unattributed decision on an Agent endpoint with a distinct owner: fail closed so neither
        // principal's local opt-in alone can override an external opt-out/pending state.
        ownerDecisions.push(entry);
        if (ctx.Principal) {
          principalDecisions.push(entry);
        }
      } else {
        principalDecisions.push(entry);
      }
      continue;
    }

    const isOwner = Boolean(owner && principalsMatch(decisionPrincipal, owner));
    const isRecipient = Boolean(ctx.Principal && principalsMatch(decisionPrincipal, ctx.Principal));
    if (isOwner && !isRecipient) {
      ownerDecisions.push(entry);
    } else if (isRecipient) {
      principalDecisions.push(entry);
    } else {
      foreignDecisions.push(entry);
    }
  }

  return {
    OwnerDecisions: ownerDecisions,
    PrincipalDecisions: principalDecisions,
    ForeignDecisions: foreignDecisions,
  };
}
