import {
  BaseCommunicationPrincipal,
  CommunicationEngineBase,
  type BlockedRecipient,
  type PrincipalEligibilityContext,
  type PrincipalEligibilityDecision,
  type PrincipalEligibilityErrorKind,
  type PrincipalRecordRef,
} from '@memberjunction/communication-types';
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IndexByUUID, MJGlobal } from '@memberjunction/global';
import './DefaultCommunicationPrincipal';
import { PrincipalRecordKey } from './DefaultCommunicationPrincipal';
import { CreatePrincipalDriver, PrincipalDriverClass } from './PrincipalDriver';

export type { PrincipalEligibilityErrorKind } from '@memberjunction/communication-types';

/** Sanitized caller-facing detail when a principal driver throws or returns a malformed value. */
export const PRINCIPAL_ELIGIBILITY_ERROR_DETAIL = 'Principal eligibility check could not be completed';

/** Sanitized caller-facing detail when a configured custom principal driver is not registered in this process. */
export const PRINCIPAL_DRIVER_UNREGISTERED_DETAIL = 'Principal driver is not registered on this server';

/** Per-entity failure captured by {@link EvaluatePrincipalEligibilityBatch}. */
export interface PrincipalEligibilityEntityError {
  /** Machine-readable failure classification. */
  Kind: PrincipalEligibilityErrorKind;
  /** Internal diagnostic detail (for server logs only — never expose raw driver errors to callers). */
  InternalMessage: string;
}

/** Result of batch-evaluating {@link BaseCommunicationPrincipal.CheckEligibility} across one or more entities. */
export interface EvaluatedPrincipalEligibility {
  /** Canonical {@link PrincipalRecordKey} -> decision (only for requested records). */
  Decisions: Map<string, PrincipalEligibilityDecision>;
  /** Lowercased `EntityID` -> failure detail for entity groups whose check could not complete. */
  EntityErrors: Map<string, PrincipalEligibilityEntityError>;
}

/** Thrown on send/audience/templated paths when a principal eligibility check fails due to a driver error or missing driver. */
export class PrincipalEligibilityCheckError extends Error {
  public readonly Kind: PrincipalEligibilityErrorKind;
  public readonly EntityIDs: string[];

  constructor(kind: PrincipalEligibilityErrorKind, message: string, entityIDs: string[] = []) {
    super(message);
    this.name = 'PrincipalEligibilityCheckError';
    this.Kind = kind;
    this.EntityIDs = entityIDs;
  }
}

/** Returns the sanitized caller-facing detail string for an entity eligibility error. */
export function FormatPrincipalEligibilityErrorDetail(err: PrincipalEligibilityEntityError): string {
  return err.Kind === 'UnregisteredDriver'
    ? PRINCIPAL_DRIVER_UNREGISTERED_DETAIL
    : PRINCIPAL_ELIGIBILITY_ERROR_DETAIL;
}

/**
 * Throws {@link PrincipalEligibilityCheckError} when `blocked` contains a fatal principal
 * eligibility failure (`DriverThrow`, `InvalidReturn`, or a direct-principal `UnregisteredDriver`).
 *
 * Shared by `CommunicationSendService.Send()` and `TemplatedCommunicationService.RenderAndSend()`
 * so both paths fail closed identically (and work-queue chunks retry instead of silently dropping
 * recipients). An `Agent` endpoint whose `OwnerPrincipal` custom driver is unregistered (identified
 * by `EligibilityErrorKind === 'UnregisteredDriver'` with a resolved `Endpoint`) stays `Blocked`
 * fail-closed without crashing unrelated recipients in the batch.
 */
export function AssertNoFatalPrincipalEligibilityError(blocked: readonly BlockedRecipient[]): void {
  const fatal = blocked.find(
    (b) =>
      b.Reason === 'PrincipalEligibilityError' &&
      (b.EligibilityErrorKind !== 'UnregisteredDriver' || !b.Endpoint),
  );
  if (!fatal) {
    return;
  }
  const kind: PrincipalEligibilityErrorKind = fatal.EligibilityErrorKind ?? 'DriverThrow';
  throw new PrincipalEligibilityCheckError(
    kind,
    fatal.Detail ??
      (kind === 'UnregisteredDriver'
        ? PRINCIPAL_DRIVER_UNREGISTERED_DETAIL
        : PRINCIPAL_ELIGIBILITY_ERROR_DETAIL),
    fatal.Principal ? [fatal.Principal.EntityID] : [],
  );
}

/**
 * Parses a driver-returned `<EntityID>:<RecordID>` key at the first `:` and normalizes both parts
 * via {@link PrincipalRecordKey} so UUID record IDs match case-insensitively while non-UUID record
 * IDs remain strictly case-sensitive. Returns `null` when the key has no `:` separator or an empty
 * side.
 */
function canonicalizeReturnedDecisionKey(
  rawKey: unknown,
  metadataProvider?: IMetadataProvider,
): string | null {
  if (typeof rawKey !== 'string') {
    return null;
  }
  const colonIdx = rawKey.indexOf(':');
  if (colonIdx <= 0 || colonIdx === rawKey.length - 1) {
    return null;
  }
  const rawEntityID = rawKey.slice(0, colonIdx);
  const rawRecordID = rawKey.slice(colonIdx + 1);
  return PrincipalRecordKey({ EntityID: rawEntityID, RecordID: rawRecordID }, metadataProvider);
}

function isValidEligibilityDecision(value: unknown): value is PrincipalEligibilityDecision {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { Eligible?: unknown }).Eligible === 'boolean'
  );
}

/**
 * Batch-evaluates {@link BaseCommunicationPrincipal.CheckEligibility} across all entities present
 * in `records`, with:
 * - Automatic `CommunicationEngineBase.Instance.Config(false, contextUser, metadataProvider)` when
 *   not yet loaded so callers never fail open against an empty `Principals` list.
 * - Per-entity-group isolation for unregistered custom drivers (`#7922` split deployments), driver
 *   throws, non-`Map` returns, and malformed decisions on requested records — never leaking raw
 *   driver error messages into caller-facing `Detail`.
 * - Key normalization via {@link PrincipalRecordKey} (case-insensitive for UUIDs, strictly
 *   case-sensitive for non-UUID keys), with `Eligible: false` winning if duplicate keys resolve to
 *   the same record and disagree, and distinct server log warnings (`LogError`, no PII) for
 *   malformed decisions vs unmatched keys.
 */
export async function EvaluatePrincipalEligibilityBatch(
  records: PrincipalRecordRef[],
  context: PrincipalEligibilityContext,
  contextUser: UserInfo,
  metadataProvider?: IMetadataProvider,
  options?: { EnsureEngineLoaded?: boolean },
): Promise<EvaluatedPrincipalEligibility> {
  const decisionsOut = new Map<string, PrincipalEligibilityDecision>();
  const entityErrors = new Map<string, PrincipalEligibilityEntityError>();
  if (records.length === 0) {
    return { Decisions: decisionsOut, EntityErrors: entityErrors };
  }

  if (options?.EnsureEngineLoaded !== false && !CommunicationEngineBase.Instance.Loaded) {
    await CommunicationEngineBase.Instance.Config(false, contextUser, metadataProvider);
  }

  const byEntity = new Map<string, { entityID: string; refs: PrincipalRecordRef[]; requestedKeys: Set<string> }>();
  const seenCanonicalKeys = new Set<string>();

  for (const ref of records) {
    const canonicalKey = PrincipalRecordKey(ref, metadataProvider);
    if (seenCanonicalKeys.has(canonicalKey)) {
      continue;
    }
    seenCanonicalKeys.add(canonicalKey);

    const entityKey = ref.EntityID.toLowerCase();
    let group = byEntity.get(entityKey);
    if (!group) {
      group = { entityID: ref.EntityID, refs: [], requestedKeys: new Set<string>() };
      byEntity.set(entityKey, group);
    }
    group.refs.push(ref);
    group.requestedKeys.add(canonicalKey);
  }

  const factory = MJGlobal.Instance.ClassFactory;
  const activePrincipalsByEntityId = IndexByUUID(
    CommunicationEngineBase.Instance.Principals.filter((p) => p.Status === 'Active'),
    (p) => p.EntityID,
  );

  for (const [entityKey, group] of byEntity.entries()) {
    const principal = activePrincipalsByEntityId.Get(group.entityID);
    const driverClass = PrincipalDriverClass(principal);

    if (!factory.GetRegistration(BaseCommunicationPrincipal, driverClass)) {
      const diag = factory.DescribeMissingRegistration(BaseCommunicationPrincipal, driverClass);
      LogError(
        `EvaluatePrincipalEligibilityBatch: principal driver '${driverClass}' for entity '${group.entityID}' is not registered in this process. ${diag}`,
      );
      entityErrors.set(entityKey, { Kind: 'UnregisteredDriver', InternalMessage: diag });
      continue;
    }

    let driver: BaseCommunicationPrincipal | undefined;
    try {
      driver = CreatePrincipalDriver(group.entityID);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      LogError(
        `EvaluatePrincipalEligibilityBatch: failed to instantiate driver '${driverClass}' for entity '${group.entityID}': ${errMsg}`,
      );
      entityErrors.set(entityKey, { Kind: 'UnregisteredDriver', InternalMessage: errMsg });
      continue;
    }

    if (!driver) {
      const msg = `ClassFactory returned no instance for principal driver '${driverClass}'`;
      LogError(`EvaluatePrincipalEligibilityBatch: ${msg} (entity '${group.entityID}')`);
      entityErrors.set(entityKey, { Kind: 'UnregisteredDriver', InternalMessage: msg });
      continue;
    }

    let rawDecisions: unknown;
    try {
      rawDecisions = await driver.CheckEligibility(group.refs, context, contextUser);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      LogError(
        `EvaluatePrincipalEligibilityBatch: driver '${driverClass}' threw for entity '${group.entityID}': ${errMsg}`,
      );
      entityErrors.set(entityKey, { Kind: 'DriverThrow', InternalMessage: errMsg });
      continue;
    }

    if (!(rawDecisions instanceof Map)) {
      const actualType = rawDecisions === null ? 'null' : typeof rawDecisions;
      const msg = `driver '${driverClass}' returned ${actualType} instead of a Map`;
      LogError(`EvaluatePrincipalEligibilityBatch: ${msg} for entity '${group.entityID}'`);
      entityErrors.set(entityKey, { Kind: 'InvalidReturn', InternalMessage: msg });
      continue;
    }

    let unmatchedCount = 0;
    let invalidDecision = false;
    for (const [rawKey, decision] of rawDecisions.entries()) {
      const canonicalKey = canonicalizeReturnedDecisionKey(rawKey, metadataProvider);
      if (!canonicalKey || !group.requestedKeys.has(canonicalKey)) {
        unmatchedCount++;
        continue;
      }
      if (!isValidEligibilityDecision(decision)) {
        const actualKind = decision === null ? 'null' : typeof decision;
        const msg = `driver '${driverClass}' returned a malformed decision (${actualKind}; expected object with boolean Eligible) for a requested record`;
        LogError(`EvaluatePrincipalEligibilityBatch: ${msg} on entity '${group.entityID}'`);
        // Fail closed for the entire entity group: clear any earlier partial decisions.
        for (const reqKey of group.requestedKeys) {
          decisionsOut.delete(reqKey);
        }
        entityErrors.set(entityKey, { Kind: 'InvalidReturn', InternalMessage: msg });
        invalidDecision = true;
        break;
      }

      const existing = decisionsOut.get(canonicalKey);
      if (existing) {
        // When two returned keys resolve to the same requested record and disagree, false wins.
        if (existing.Eligible && !decision.Eligible) {
          decisionsOut.set(canonicalKey, decision);
        }
      } else {
        decisionsOut.set(canonicalKey, decision);
      }
    }

    if (!invalidDecision && unmatchedCount > 0) {
      LogError(
        `EvaluatePrincipalEligibilityBatch: driver '${driverClass}' for entity '${group.entityID}' returned ${unmatchedCount} unmatched decision key(s) for unrequested records; verify 'PrincipalRecordKey(ref)' formatting.`,
      );
    }
  }

  return { Decisions: decisionsOut, EntityErrors: entityErrors };
}
