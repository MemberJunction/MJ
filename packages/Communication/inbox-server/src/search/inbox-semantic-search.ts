/**
 * @fileoverview Phase 2 Pre-Filtered Semantic Search, Quote Stripping, PII Redaction Policy,
 * True Attachment `ContentPipeline` (ScrubPII -> Segment -> Embed -> Graph + Delete/Retract),
 * and Self-Contained Durable Vector Deletion Hook for MemberJunction Inbox.
 *
 * STRICT SECURITY & PRIVACY INVARIANTS:
 * 1. Mandatory native vector pre-filtering (`OwnerUserID` / authorized `AccountID` pushdown)
 *    BEFORE similarity `topK` truncation.
 * 2. ZERO subject or body prose stored in shared vector metadata — strictly routing IDs only.
 * 3. Explicit active PII `RedactionModeID` policy bound on both message indexing and attachment
 *    `ContentPipeline` ingestion — NEVER defaults to `'Off'` and fails closed on missing/unverified
 *    DB policies (R1-H15, R2-M10).
 * 4. Self-contained durable vector deletion & Graph evidence retraction hooks that reconstruct
 *    message + attachment segment IDs across fresh worker processes (R1-H17, R2-H5, R2-H7).
 *
 * @module @memberjunction/inbox-server
 */

import { createHash, randomUUID } from 'node:crypto';
import { BaseEmbeddings, GetAIAPIKey } from '@memberjunction/ai';
import {
  FIXED_WINDOW_SEGMENTER_KEY,
  ResolveSegmenter,
  STRUCTURAL_TEXT_SEGMENTER_KEY,
} from '@memberjunction/ai-segmentation';
import {
  VectorDBBase,
  type BaseResponse,
  type QueryOptions,
  type ScoredRecord,
  type VectorRecord,
} from '@memberjunction/ai-vectordb';
import {
  ContentUploadIngestor,
  GraphEvidenceRetractor,
} from '@memberjunction/content-pipeline';
import { LogError, LogStatus, RunView,
  WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { GraphEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, MJGlobal, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  PIIProtectionEngine,
  type BuiltInPIIOperatorType,
  type PIIPolicyProfile,
} from '@memberjunction/pii-protection';
import {
  IsInboxNoCachePolicy,
  ResolveAccountEffectiveCachePolicy,
  ResolveAccountsEffectiveCachePolicies,
  type InboxCachePolicy,
  type InboxChannelRegistry,
} from '../registries/base-channel-provider.js';

/**
 * Unforgeable, provider- and principal-bound cache-policy scope for batch semantic indexing.
 * External callers cannot instantiate this class or forge an `EncryptedBodyCache` override;
 * instances are minted strictly by {@link ResolveVerifiedInboxCachePoliciesForIndexing}.
 */
export class VerifiedInboxCachePolicyScope {
  private readonly brand = 'VerifiedInboxCachePolicyScope';
  private constructor() {
    void this.brand;
  }

  /** @internal */
  public static CreateInternal(): VerifiedInboxCachePolicyScope {
    return new VerifiedInboxCachePolicyScope();
  }
}

const verifiedIndexingPolicyScopes = new WeakMap<
  VerifiedInboxCachePolicyScope,
  { Provider: IMetadataProvider; UserID: string; Policies: UUIDMap<InboxCachePolicy> }
>();

/**
 * Resolve and bind effective cache policies for batch vector indexing under `(provider, user)`.
 * Returns an unforgeable {@link VerifiedInboxCachePolicyScope} that avoids redundant per-message
 * account/channel lookups without exposing a forgeable affirmative policy override.
 */
export async function ResolveVerifiedInboxCachePoliciesForIndexing(
  provider: IMetadataProvider,
  user: UserInfo,
  accountIds: ReadonlyArray<string>,
  channelRegistry?: InboxChannelRegistry,
): Promise<VerifiedInboxCachePolicyScope> {
  const policies = await ResolveAccountsEffectiveCachePolicies(provider, user, accountIds, channelRegistry);
  const scope = VerifiedInboxCachePolicyScope.CreateInternal();
  verifiedIndexingPolicyScopes.set(scope, {
    Provider: provider,
    UserID: user.ID,
    Policies: policies,
  });
  return scope;
}
import { SearchEngine } from '@memberjunction/search-engine';

/** Default active PII Redaction Mode (`Redact`) ID from `metadata/redaction-modes/.redaction-modes.json`. */
export const DEFAULT_INBOX_PII_REDACTION_MODE_ID = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
export const DEFAULT_INBOX_PII_REDACTION_MODE_NAME = 'Redact';

/** Allowed keys inside shared vector metadata — strictly opaque routing IDs only (ZERO prose!). */
export const INBOX_VECTOR_ROUTING_METADATA_KEYS: ReadonlySet<string> = new Set([
  'EntityName',
  'RecordID',
  'ThreadID',
  'AccountID',
  'OwnerUserID',
  'ReceivedAtMs',
]);

/** Allowed keys inside shared attachment vector metadata (core routing keys + opaque AttachmentID/SegmentIndex, ZERO prose!). */
export const INBOX_ATTACHMENT_VECTOR_ROUTING_METADATA_KEYS: ReadonlySet<string> = new Set([
  ...INBOX_VECTOR_ROUTING_METADATA_KEYS,
  'AttachmentID',
  'SegmentIndex',
]);

/** Exact shape stored in shared vector metadata — ZERO Subject, Snippet, or Body prose. */
export interface InboxVectorRoutingMetadata {
  [key: string]: string | number | boolean | string[] | undefined;
  EntityName: 'MJ: Inbox Messages' | 'MJ: Inbox Message Attachments';
  RecordID: string;
  ThreadID: string;
  AccountID: string;
  OwnerUserID: string;
  ReceivedAtMs: number;
  AttachmentID?: string;
  SegmentIndex?: number;
}

/** Builds the strict 6-key zero-prose routing metadata stored on every Inbox vector record. */
export function BuildInboxVectorRoutingMetadata(
  message: {
    ID: string;
    ThreadID: string;
    AccountID: string;
    OwnerUserID: string;
    ReceivedAt?: Date | string | null;
    SentAt?: Date | string | null;
  },
  entityName: 'MJ: Inbox Messages' | 'MJ: Inbox Message Attachments' = 'MJ: Inbox Messages',
): InboxVectorRoutingMetadata {
  const tsRaw = message.ReceivedAt ?? message.SentAt ?? new Date();
  const receivedAtMs = tsRaw instanceof Date ? tsRaw.getTime() : Date.parse(String(tsRaw)) || Date.now();
  return {
    EntityName: entityName,
    RecordID: message.ID.trim().toLowerCase(),
    ThreadID: message.ThreadID.trim().toLowerCase(),
    AccountID: message.AccountID.trim().toLowerCase(),
    OwnerUserID: message.OwnerUserID.trim().toLowerCase(),
    ReceivedAtMs: receivedAtMs,
  };
}

/** Resolved active PII redaction policy bound to Inbox indexing & attachment `ContentPipeline`. */
export interface ResolvedInboxRedactionPolicy {
  RedactionModeID: string;
  RedactionModeName: string;
  /** Validated PIIProtectionEngine operator matching the resolved policy (R2-M10). */
  OperatorMode: BuiltInPIIOperatorType;
  Profile: PIIPolicyProfile;
}

/** Configuration contract wiring Inbox attachments into `ContentPipeline`. */
export interface InboxAttachmentContentPipelineConfig {
  RedactionModeID: string;
  RedactionModeName: string;
  OperatorMode: BuiltInPIIOperatorType;
  Profile: PIIPolicyProfile;
  Stages: readonly ['ScrubPIIStage', 'SegmentStage', 'EmbedStage', 'GraphStage'];
  DeleteStages: readonly ['DeleteStage', 'GraphEvidenceRetractor'];
  OwnerUserID: string;
  AccountID: string;
  ThreadID: string;
  MessageID: string;
  AttachmentID?: string;
}

/** Pre-filtered semantic search hit (returns strictly routing IDs for live RLS/FLS hydration). */
export interface InboxSemanticSearchHit {
  VectorID: string;
  Score: number;
  EntityName: 'MJ: Inbox Messages' | 'MJ: Inbox Message Attachments';
  RecordID: string;
  ThreadID: string;
  AccountID: string;
  OwnerUserID: string;
  /** Opaque attachment identifier carried on attachment hits for live asset verification (R2-H6). */
  AttachmentID?: string | null;
  SegmentIndex?: number | null;
}

/** Embedding runner signature used by {@link InboxSemanticVectorService}. */
export type InboxEmbeddingRunner = (text: string) => Promise<number[]>;

/** Pluggable default embedding factory invoked by `EnsureAutoConfigured` when no explicit embedder is supplied. */
export type InboxDefaultEmbedderFactory = (
  provider: IMetadataProvider,
  user: UserInfo,
  model: { ID: string; Name: string; DriverClass: string; APIName: string },
) => Promise<InboxEmbeddingRunner | null>;

const GLOBAL_SEMANTIC_SERVICE_KEY = '__MJ_INBOX_SEMANTIC_VECTOR_SERVICE__';
const GLOBAL_DEFAULT_EMBEDDER_FACTORY_KEY = '__MJ_INBOX_DEFAULT_EMBEDDER_FACTORY__';
const MAX_EMBED_CHARS = 8000; // Caps single-message embedding payload to fit standard embedding context windows
const ATTACHMENT_SEGMENT_MAX_CHARS = 1800; // Target chunk size matching MJ SegmentStage defaults so long attachments split into multiple segments
const ATTACHMENT_SEGMENT_OVERLAP_CHARS = 200; // Preserves boundary context between adjacent attachment segments
const MAX_ATTACHMENT_SEGMENTS = 64; // Bounds worst-case per-attachment embedding fan-out on very large documents

/**
 * Strips quoted reply chains (`On ... wrote:`, `> ...`, `-----Original Message-----`,
 * Outlook `From:/Sent:/To:` headers), standard email signatures (`-- `), and legal
 * confidentiality disclaimers before embedding so replies do not drown semantic similarity.
 */
export function StripQuotedEmailContent(rawText: string | null | undefined): string {
  if (!rawText) return '';
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const kept: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (/^On .+ wrote:\s*$/i.test(trimmed)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed)) break;
    if (/^-{2,}\s*Forwarded message\s*-{2,}$/i.test(trimmed)) break;
    if (/^_{5,}$/.test(trimmed)) break;

    if (/^From:\s+.+/i.test(trimmed)) {
      const lookahead = lines.slice(i + 1, i + 4).join('\n');
      if (/^(Sent|Date|To|Subject):/im.test(lookahead)) {
        break;
      }
    }

    if (line === '-- ' || trimmed === '--') break;

    if (/^(CONFIDENTIALITY NOTICE|DISCLAIMER|This e-?mail (and any attachments )?(is|are) confidential)/i.test(trimmed)) {
      break;
    }

    if (trimmed.startsWith('>')) continue;

    kept.push(line);
  }

  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Authoritatively resolves an explicit active PII `RedactionModeID` policy for Inbox message indexing
 * and attachment `ContentPipeline` ingestion. NEVER defaults to `'Off'`, NEVER assigns the default
 * Redact UUID to a different named mode (`Hash`, `Mask`, etc.), and fails closed on missing or
 * unverified database policies (R1-H15, R2-M10).
 */
export async function ResolveInboxRedactionPolicy(
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
  explicitModeIdOrName?: string | null,
  profile: PIIPolicyProfile = 'StructuredPII',
): Promise<ResolvedInboxRedactionPolicy> {
  const requested = explicitModeIdOrName?.trim() ?? '';
  if (requested && /^(off|none|disabled)$/i.test(requested)) {
    throw new Error(
      `Inbox semantic indexing and attachment ContentPipeline require an active PII RedactionModeID; '${requested}' is forbidden.`,
    );
  }

  const hasRedactionModesEntity = Boolean(
    provider && typeof provider.EntityByName === 'function' && provider.EntityByName('MJ: Redaction Modes'),
  );
  if (hasRedactionModesEntity && provider && user) {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Name: string; Status?: string }>(
      {
        EntityName: 'MJ: Redaction Modes',
        Fields: ['ID', 'Name', 'Status'],
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      throw new Error(
        `Failed verifying MJ: Redaction Modes policy (${res.ErrorMessage || 'query failed'}); Inbox semantic indexing fails closed (R1-H15).`,
      );
    }

    const resolveSupportedOperator = (name: string): BuiltInPIIOperatorType | null => {
      const norm = name.trim().toLowerCase();
      if (norm === 'redact' || norm === 'mask' || norm === 'hash' || norm === 'replace' || norm === 'pseudonymize') {
        return norm;
      }
      return null;
    };

    if (requested) {
      const matched = res.Results.find(
        (r) => UUIDsEqual(r.ID, requested) || r.Name.trim().toLowerCase() === requested.toLowerCase(),
      );
      if (!matched) {
        throw new Error(
          `Explicit Inbox PII RedactionMode '${requested}' was not found in MJ: Redaction Modes; refusing unverified fallback (R1-H15).`,
        );
      }
      // Require explicit Active status — missing/null/empty Status fails closed (R2-M10).
      if (!matched.Status || matched.Status.trim().toLowerCase() !== 'active') {
        throw new Error(
          `Explicit Inbox PII RedactionMode '${matched.Name}' ('${matched.ID}') is not explicitly Active (Status='${matched.Status ?? "(missing)"}').`,
        );
      }
      if (/^(off|none|disabled)$/i.test(matched.Name.trim())) {
        throw new Error(
          `Inbox semantic indexing and attachment ContentPipeline require an active PII RedactionModeID; mode '${matched.Name}' ('${matched.ID}') cannot be 'Off'.`,
        );
      }
      const operatorMode = resolveSupportedOperator(matched.Name);
      if (!operatorMode) {
        throw new Error(
          `Unsupported Inbox PII RedactionMode '${matched.Name}' ('${matched.ID}'); refusing silent Redact fallback (R2-M10).`,
        );
      }
      return {
        RedactionModeID: matched.ID,
        RedactionModeName: matched.Name,
        OperatorMode: operatorMode,
        Profile: profile,
      };
    }

    const activeSupported = res.Results.filter(
      (r) =>
        Boolean(r.Status && r.Status.trim().toLowerCase() === 'active') &&
        resolveSupportedOperator(r.Name) !== null,
    );
    const defaultRow =
      activeSupported.find(
        (r) =>
          UUIDsEqual(r.ID, DEFAULT_INBOX_PII_REDACTION_MODE_ID) ||
          r.Name.trim().toLowerCase() === DEFAULT_INBOX_PII_REDACTION_MODE_NAME.toLowerCase(),
      ) ?? activeSupported[0];
    if (!defaultRow) {
      throw new Error(
        "No explicitly Active supported MJ: Redaction Modes policy is configured; Inbox semantic indexing fails closed (R1-H15, R2-M10).",
      );
    }
    return {
      RedactionModeID: defaultRow.ID,
      RedactionModeName: defaultRow.Name,
      OperatorMode: resolveSupportedOperator(defaultRow.Name)!,
      Profile: profile,
    };
  }

  // On any Database-shaped provider (or any provider lacking MJ: Redaction Modes metadata when a
  // non-default mode is requested), FAIL CLOSED instead of fabricating inconsistent IDs (R2-M10).
  const isDatabaseShaped = Boolean(
    provider &&
      (provider.ProviderType === 'Database' ||
        'InternalRunView' in provider ||
        'ExecuteSQL' in provider),
  );
  if (isDatabaseShaped) {
    throw new Error(
      'MJ: Redaction Modes metadata is unavailable on a database provider; authoritative Inbox PII policy verification failed closed (R2-M10).',
    );
  }
  if (requested) {
    if (
      UUIDsEqual(requested, DEFAULT_INBOX_PII_REDACTION_MODE_ID) ||
      requested.toLowerCase() === DEFAULT_INBOX_PII_REDACTION_MODE_NAME.toLowerCase()
    ) {
      return {
        RedactionModeID: DEFAULT_INBOX_PII_REDACTION_MODE_ID,
        RedactionModeName: DEFAULT_INBOX_PII_REDACTION_MODE_NAME,
        OperatorMode: 'redact',
        Profile: profile,
      };
    }
    throw new Error(
      `Cannot authoritatively resolve explicit RedactionMode '${requested}' without MJ: Redaction Modes metadata; refusing inconsistent policy identity (R2-M10).`,
    );
  }
  return {
    RedactionModeID: DEFAULT_INBOX_PII_REDACTION_MODE_ID,
    RedactionModeName: DEFAULT_INBOX_PII_REDACTION_MODE_NAME,
    OperatorMode: 'redact',
    Profile: profile,
  };
}

/**
 * Quote-strips and scrubs PII from message text using `@memberjunction/pii-protection`
 * under the resolved non-`'Off'` `RedactionModeID` policy before vector embedding.
 */
export async function PrepareInboxMessageTextForEmbedding(
  subject: string | null | undefined,
  bodyPlainText: string | null | undefined,
  policy: ResolvedInboxRedactionPolicy,
  options?: { PreserveFullLength?: boolean },
): Promise<{ ScrubbedText: string; RedactionCount: number }> {
  const cleanBody = StripQuotedEmailContent(bodyPlainText);
  const cleanSubject = (subject ?? '').trim();
  const combined = [cleanSubject, cleanBody].filter((s) => s.length > 0).join('\n\n').trim();
  if (!combined) {
    return { ScrubbedText: '', RedactionCount: 0 };
  }
  const inputText = options?.PreserveFullLength ? combined : combined.slice(0, MAX_EMBED_CHARS);
  const piiEngine = new PIIProtectionEngine({ DefaultProfile: policy.Profile });
  const resolvedOp = policy.OperatorMode ?? (policy.RedactionModeName.trim().toLowerCase() as BuiltInPIIOperatorType);
  if (
    resolvedOp !== 'redact' &&
    resolvedOp !== 'mask' &&
    resolvedOp !== 'hash' &&
    resolvedOp !== 'replace' &&
    resolvedOp !== 'pseudonymize'
  ) {
    throw new Error(`Unsupported PII redaction operator '${String(resolvedOp)}'; failing closed (R2-M10).`);
  }
  const scrubbed = await piiEngine.Redact(inputText, {
    Profile: policy.Profile,
    Mode: resolvedOp,
  });
  return {
    ScrubbedText: scrubbed.RedactedText.trim(),
    RedactionCount: scrubbed.RedactionCount,
  };
}

/**
 * Splits PII-scrubbed attachment prose into multiple bounded segments via
 * `@memberjunction/ai-segmentation` (`ResolveSegmenter`), with a deterministic sliding-window
 * fallback so large attachments NEVER silently collapse or truncate into a single chunk (R2-H5).
 */
export async function SegmentInboxAttachmentText(
  scrubbedText: string,
  fileName: string,
): Promise<string[]> {
  const clean = scrubbedText.trim();
  if (!clean) return [];
  if (clean.length <= ATTACHMENT_SEGMENT_MAX_CHARS) {
    return [clean];
  }

  try {
    const segmenter =
      ResolveSegmenter(STRUCTURAL_TEXT_SEGMENTER_KEY) ?? ResolveSegmenter(FIXED_WINDOW_SEGMENTER_KEY);
    if (segmenter) {
      const result = await segmenter.Segment({
        Text: clean,
        Options: {
          MaxSegmentTokens: Math.max(128, Math.floor(ATTACHMENT_SEGMENT_MAX_CHARS / 4)),
          OverlapTokens: Math.max(16, Math.floor(ATTACHMENT_SEGMENT_OVERLAP_CHARS / 4)),
        },
      });
      if (result && Array.isArray(result.Segments) && result.Segments.length > 0) {
        const chunks = result.Segments.map((s) => (s.Text ?? '').trim())
          .filter((t) => t.length > 0)
          .slice(0, MAX_ATTACHMENT_SEGMENTS);
        if (chunks.length > 0 && (chunks.length > 1 || clean.length <= ATTACHMENT_SEGMENT_MAX_CHARS)) {
          return chunks;
        }
      }
    }
  } catch {
    // Fall through to deterministic sliding-window splitter below.
  }

  // Deterministic bounded sliding-window fallback preserving paragraph/sentence boundaries.
  const segments: string[] = [];
  let cursor = 0;
  while (cursor < clean.length && segments.length < MAX_ATTACHMENT_SEGMENTS) {
    let end = Math.min(clean.length, cursor + ATTACHMENT_SEGMENT_MAX_CHARS);
    if (end < clean.length) {
      const paraBreak = clean.lastIndexOf('\n\n', end);
      const sentenceBreak = clean.lastIndexOf('. ', end);
      const spaceBreak = clean.lastIndexOf(' ', end);
      const bestBreak = Math.max(paraBreak, sentenceBreak, spaceBreak);
      if (bestBreak > cursor + Math.floor(ATTACHMENT_SEGMENT_MAX_CHARS / 2)) {
        end = bestBreak + 1;
      }
    }
    const piece = clean.slice(cursor, end).trim();
    if (piece.length > 0) {
      segments.push(piece);
    }
    if (end >= clean.length) break;
    // Advance strictly from actual previous segment end minus overlap so zero text is ever skipped (R2-H5).
    const nextCursor = end - ATTACHMENT_SEGMENT_OVERLAP_CHARS;
    cursor = nextCursor > cursor ? nextCursor : end;
  }
  return segments;
}

/**
 * Builds the explicit `ContentPipeline` configuration for Inbox attachments.
 * Always binds an active non-`'Off'` `RedactionModeID` and routes removal through
 * `DeleteStage` + `GraphEvidenceRetractor`.
 */
export async function BuildInboxAttachmentContentPipelineConfig(
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
  input: {
    OwnerUserID?: string;
    AccountID: string;
    ThreadID: string;
    MessageID: string;
    AttachmentID?: string;
    RedactionModeID?: string | null;
    ExplicitRedactionModeID?: string | null;
    Profile?: PIIPolicyProfile;
  },
): Promise<InboxAttachmentContentPipelineConfig> {
  const policy = await ResolveInboxRedactionPolicy(
    provider,
    user,
    input.RedactionModeID ?? input.ExplicitRedactionModeID,
    input.Profile ?? 'StructuredPII',
  );
  return {
    RedactionModeID: policy.RedactionModeID,
    RedactionModeName: policy.RedactionModeName,
    OperatorMode: policy.OperatorMode,
    Profile: policy.Profile,
    Stages: ['ScrubPIIStage', 'SegmentStage', 'EmbedStage', 'GraphStage'],
    DeleteStages: ['DeleteStage', 'GraphEvidenceRetractor'],
    OwnerUserID: input.OwnerUserID,
    AccountID: input.AccountID,
    ThreadID: input.ThreadID,
    MessageID: input.MessageID,
    ...(input.AttachmentID ? { AttachmentID: input.AttachmentID } : {}),
  };
}

/**
 * Builds the mandatory native vector pre-filter pushed down into the vector DB BEFORE
 * similarity `topK` truncation.
 */
/** Backward-compatible alias for {@link BuildInboxAttachmentContentPipelineConfig}. */
export const CreateInboxAttachmentContentPipelineConfig = BuildInboxAttachmentContentPipelineConfig;

export function BuildInboxVectorPreFilter(
  user: UserInfo | string,
  personalAccountIds: ReadonlyArray<string>,
  authorizedSharedAccountIds: ReadonlyArray<string>,
): Record<string, unknown> | null {
  const cleanUserId = (typeof user === 'string' ? user : user.ID)?.trim().toLowerCase() ?? '';
  const cleanPersonal = personalAccountIds
    .map((id) => id.trim().toLowerCase())
    .filter((id) => id.length > 0);
  const cleanShared = authorizedSharedAccountIds
    .map((id) => id.trim().toLowerCase())
    .filter((id) => id.length > 0);

  const branches: Record<string, unknown>[] = [];
  if (cleanUserId && cleanPersonal.length > 0) {
    branches.push({
      $and: [
        { OwnerUserID: { $eq: cleanUserId } },
        { AccountID: { $in: cleanPersonal } },
      ],
    });
  }
  if (cleanShared.length > 0) {
    branches.push({
      AccountID: { $in: cleanShared },
    });
  }
  if (branches.length === 0) {
    return null;
  }
  if (branches.length === 1) {
    return branches[0]!;
  }
  return { $or: branches };
}

/** Deterministic vector record ID for a single `MJ: Inbox Messages` row. */
/** Backward-compatible object-argument wrapper around {@link BuildInboxVectorPreFilter}. */
export function BuildMandatoryInboxVectorPreFilter(input: {
  CallerUserID: string;
  PersonalAccountIDs?: ReadonlyArray<string>;
  AuthorizedSharedAccountIDs?: ReadonlyArray<string>;
}): Record<string, unknown> | null {
  return BuildInboxVectorPreFilter(
    input.CallerUserID,
    input.PersonalAccountIDs ?? [],
    input.AuthorizedSharedAccountIDs ?? [],
  );
}

/**
 * Computes a deterministic 8-hex backing-store fingerprint for `(vectorDatabaseId, classKey)` so
 * versioned vector IDs carry self-describing backing-store identity even across independent workers
 * or when `MetadataJSON` is absent (R7-H2).
 */
export function ComputeVectorStoreFingerprint(
  vectorDatabaseId?: string | null,
  vectorDatabaseClassKey?: string | null,
  indexName?: string | null,
): string | null {
  const idPart = (vectorDatabaseId ?? '').trim().toLowerCase();
  const ckPart = (vectorDatabaseClassKey ?? '').trim().toLowerCase();
  const idxRaw = (indexName ?? '').trim().toLowerCase();
  const hasNonDefaultIdx = idxRaw.length > 0 && idxRaw !== 'mj-inbox-messages';
  if (!idPart && !ckPart && !hasNonDefaultIdx) return null;
  const idxSuffix = hasNonDefaultIdx ? `|idx:${idxRaw}` : '';
  return createHash('sha256').update(`${idPart}|${ckPart}${idxSuffix}`).digest('hex').slice(0, 8).toLowerCase();
}

export function GenerateInboxVectorVersionToken(
  vectorDatabaseId?: string | null,
  vectorDatabaseClassKey?: string | null,
  indexName?: string | null,
): string {
  const rand12 = randomUUID().replace(/-/g, '').slice(0, 12).toLowerCase();
  const fp8 = ComputeVectorStoreFingerprint(vectorDatabaseId, vectorDatabaseClassKey, indexName);
  return fp8 ? `${rand12}${fp8}` : rand12;
}

export function ExtractVectorStoreFingerprintFromVectorID(vectorId: string): string | null {
  const parsedMsg = ParseInboxMessageVectorID(vectorId);
  const ver = parsedMsg?.VersionToken ?? ParseInboxAttachmentSegmentVectorID(vectorId)?.VersionToken ?? null;
  if (ver && /^[0-9a-f]{20}$/.test(ver)) {
    return ver.slice(12, 20);
  }
  return null;
}

export function FormatInboxMessageVectorID(messageId: string, versionToken?: string | null): string {
  const base = `inbox-msg:${messageId.trim().toLowerCase()}`;
  const cleanVer = versionToken?.trim().toLowerCase();
  return cleanVer ? `${base}:v:${cleanVer}` : base;
}

export function ParseInboxMessageVectorID(
  vectorId: string,
): { MessageID: string; VersionToken: string | null } | null {
  const lower = vectorId.trim().toLowerCase();
  if (!lower.startsWith('inbox-msg:')) return null;
  const rest = lower.slice('inbox-msg:'.length);
  const vPos = rest.lastIndexOf(':v:');
  if (vPos > 0) {
    const msgId = rest.slice(0, vPos);
    const ver = rest.slice(vPos + 3);
    if (msgId.length > 0 && ver.length > 0) {
      return { MessageID: msgId, VersionToken: ver };
    }
  }
  return rest.length > 0 ? { MessageID: rest, VersionToken: null } : null;
}

/** Deterministic vector record ID for an attachment segment (`R2-H5`). */
/**
 * Single canonical attachment identifier helper used identically by ingestion, thread restoration,
 * and live semantic search verification (R2-H6). Checks ID/id/AttachmentID/attachmentId and falls
 * back to zero-based `att-<index>` everywhere.
 */
export function CanonicalInboxAttachmentId(
  raw: Record<string, unknown>,
  index: number,
): string {
  for (const key of ['ID', 'id', 'AttachmentID', 'attachmentId']) {
    const val = raw[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().toLowerCase();
    }
  }
  return `att-${index}`;
}

/**
 * Principal-scoped, generation-aware durable vector/content deletion outbox record (R3-C1, R2-H7).
 */
export interface InboxVectorDatabaseRef {
  VectorDatabaseID?: string | null;
  ClassKey?: string | null;
  IndexName?: string | null;
}

export type InboxVectorDeletionKind =
  | 'HardDelete'
  | 'SoftDelete'
  | 'Superseded'
  | 'ExplicitRevocation'
  | 'OrphanCompensation';

const DELETION_KIND_PRECEDENCE: Record<InboxVectorDeletionKind, number> = {
  SoftDelete: 1,
  Superseded: 2,
  OrphanCompensation: 3,
  ExplicitRevocation: 4,
  HardDelete: 5,
};

function mergeDeletionKindPrecedence(
  a?: InboxVectorDeletionKind,
  b?: InboxVectorDeletionKind,
): InboxVectorDeletionKind | undefined {
  if (!a) return b;
  if (!b) return a;
  return DELETION_KIND_PRECEDENCE[a] >= DELETION_KIND_PRECEDENCE[b] ? a : b;
}

export interface InboxPendingVectorDeleteEntry {
  VectorID: string;
  MessageID: string;
  AccountID?: string | null;
  OwnerUserID: string;
  Generation: number;
  VectorDatabaseID?: string | null;
  VectorDatabaseClassKey?: string | null;
  IndexName?: string | null;
  DeletionKind?: InboxVectorDeletionKind;
  ContentItemIDs?: string[];
  QueuedAt: string;
}

export interface InboxPendingContentItemDeleteEntry {
  ContentItemID: string;
  MessageID: string;
  AccountID?: string | null;
  OwnerUserID: string;
  QueuedAt: string;
}

export function FormatInboxAttachmentSegmentVectorID(
  messageId: string,
  attachmentId: string,
  segmentIndex: number,
  versionToken?: string | null,
): string {
  const base = `inbox-att:${messageId.trim().toLowerCase()}:${attachmentId.trim().toLowerCase()}`;
  const cleanVer = versionToken?.trim().toLowerCase();
  return cleanVer ? `${base}:v:${cleanVer}:seg:${segmentIndex}` : `${base}:seg:${segmentIndex}`;
}

/** Legacy single-attachment vector ID helper (retained for compatibility and full cleanup). */
export function FormatInboxAttachmentVectorID(messageId: string, attachmentId: string): string {
  return `inbox-att:${messageId.trim().toLowerCase()}:${attachmentId.trim().toLowerCase()}`;
}

/** Extracts durably persisted vector IDs (`indexedVectorIds`) from `MJ: Inbox Messages.MetadataJSON` (R2-H7). */
export function ExtractIndexedVectorIdsFromMetadata(metadataJson: string | null | undefined): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as Record<string, unknown>)['indexedVectorIds'];
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
  } catch {
    return [];
  }
}

/** Extracts durably persisted `ContentPipeline` `ContentItemID`s from `MJ: Inbox Messages.MetadataJSON` (R2-H5/R2-H7). */
/**
 * Extracts durable vector generation map (`indexGenerationByVectorId`) from `MetadataJSON`
 * so worker restarts compare durable generations against queued delete entries (R3-C1, R2-H7).
 */
export function ExtractIndexedVectorGenerationsFromMetadata(
  metadataJson: string | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!metadataJson || !metadataJson.trim()) return out;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    const raw = (parsed as Record<string, unknown>)['indexGenerationByVectorId'];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k.trim().toLowerCase()] = v;
      }
    }
  } catch {
    // malformed metadata
  }
  return out;
}

/**
 * Extracts vectors moved into deletion inventory (`pendingDeletionVectorIds`) on soft-delete
 * so they are clearly distinguished from active `indexedVectorIds` (R2-H7).
 */
export function ExtractPendingDeletionVectorIdsFromMetadata(
  metadataJson: string | null | undefined,
): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const arr = (parsed as Record<string, unknown>)['pendingDeletionVectorIds'];
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
  } catch {
    return [];
  }
}

/**
 * Extracts durable per-vector backing-store identity map (`vectorDatabaseByVectorId`) from
 * `MJ: Inbox Messages.MetadataJSON` so immediate deletion and retry target the exact store that indexed each vector (R7-H2).
 */
export function ExtractVectorDatabaseByVectorIdFromMetadata(
  metadataJson: string | null | undefined,
): Record<string, InboxVectorDatabaseRef> {
  const out: Record<string, InboxVectorDatabaseRef> = {};
  if (!metadataJson || !metadataJson.trim()) return out;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    const raw = (parsed as Record<string, unknown>)['vectorDatabaseByVectorId'];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const rec = v as Record<string, unknown>;
      const vdbId = typeof rec['VectorDatabaseID'] === 'string' && rec['VectorDatabaseID'].trim() ? rec['VectorDatabaseID'].trim() : null;
      const ck = typeof rec['ClassKey'] === 'string' && rec['ClassKey'].trim() ? rec['ClassKey'].trim() : null;
      const idxName = typeof rec['IndexName'] === 'string' && rec['IndexName'].trim() ? rec['IndexName'].trim() : null;
      if (vdbId || ck || idxName) {
        out[k.trim().toLowerCase()] = { VectorDatabaseID: vdbId, ClassKey: ck, ...(idxName ? { IndexName: idxName } : {}) };
      }
    }
  } catch {
    // malformed metadata
  }
  return out;
}

/**
 * Replaces ONLY the segment vector IDs belonging to `(messageId, attachmentId)` inside an
 * existing durable vector inventory set, returning the cleaned next set plus any superseded
 * obsolete segment IDs that must be deleted from the vector store (R2-H6).
 */
/**
 * Parses `inbox-att:<messageId>:<attachmentId>:seg:<segmentIndex>` (and legacy
 * `inbox-att:<messageId>:<attachmentId>:<segmentIndex>`) from the terminal segment suffix
 * so attachment IDs containing colons (`doc:notes`) never collide with prefix IDs (`doc`) (R6-H1).
 */
export function ParseInboxAttachmentSegmentVectorID(
  vectorId: string,
): {
  MessageID: string;
  AttachmentID: string;
  SegmentIndex: number;
  VersionToken: string | null;
  IsLegacyUnmarkedSegment: boolean;
} | null {
  const lower = vectorId.trim().toLowerCase();
  if (!lower.startsWith('inbox-att:')) return null;
  const rest = lower.slice('inbox-att:'.length);
  const firstColon = rest.indexOf(':');
  if (firstColon <= 0) return null;
  const messageId = rest.slice(0, firstColon);
  const tail = rest.slice(firstColon + 1);
  const segMarker = ':seg:';
  const segIdxPos = tail.lastIndexOf(segMarker);
  if (segIdxPos > 0) {
    const beforeSeg = tail.slice(0, segIdxPos);
    const numStr = tail.slice(segIdxPos + segMarker.length);
    if (/^\d+$/.test(numStr) && beforeSeg.length > 0) {
      const vPos = beforeSeg.lastIndexOf(':v:');
      if (vPos > 0) {
        const attId = beforeSeg.slice(0, vPos);
        const ver = beforeSeg.slice(vPos + 3);
        // R6-H1: Only treat `:v:<token>` as a version token when `<token>` matches our fixed hex format (never arbitrary strings like `notes`!).
        if (attId.length > 0 && /^[0-9a-f]{12,32}$/.test(ver)) {
          return {
            MessageID: messageId,
            AttachmentID: attId,
            SegmentIndex: Number(numStr),
            VersionToken: ver,
            IsLegacyUnmarkedSegment: false,
          };
        }
      }
      return {
        MessageID: messageId,
        AttachmentID: beforeSeg,
        SegmentIndex: Number(numStr),
        VersionToken: null,
        IsLegacyUnmarkedSegment: false,
      };
    }
  }
  const lastColon = tail.lastIndexOf(':');
  if (lastColon > 0) {
    const attachmentId = tail.slice(0, lastColon);
    const numStr = tail.slice(lastColon + 1);
    if (/^\d+$/.test(numStr) && attachmentId.length > 0) {
      return {
        MessageID: messageId,
        AttachmentID: attachmentId,
        SegmentIndex: Number(numStr),
        VersionToken: null,
        IsLegacyUnmarkedSegment: true,
      };
    }
  }
  return null;
}

/**
 * Replaces ONLY the segment/base vector IDs belonging to exact `(messageId, attachmentId)` inside an
 * existing durable vector inventory set, returning the cleaned next set plus superseded obsolete IDs.
 * When `knownAttachmentIds` is provided, a legacy unmarked ID like `inbox-att:m:doc:7` is NEVER
 * treated as a segment of `doc` if `doc:7` is itself a known live attachment on the message (R6-H1).
 */
export function ReplaceAttachmentVectorIds(
  existingVectorIds: ReadonlySet<string>,
  messageId: string,
  attachmentId: string,
  nextAttachmentVectorIds: ReadonlyArray<string>,
  knownAttachmentIds?: ReadonlySet<string> | ReadonlyArray<string>,
): { Next: Set<string>; Superseded: string[] } {
  const msgLower = messageId.trim().toLowerCase();
  const attLower = attachmentId.trim().toLowerCase();
  const knownLower = new Set<string>(
    knownAttachmentIds
      ? Array.from(knownAttachmentIds, (k) => k.trim().toLowerCase()).filter(Boolean)
      : [],
  );
  const exactLegacyBase = `inbox-att:${msgLower}:${attLower}`;
  const nextNormalized = new Set(nextAttachmentVectorIds.map((v) => v.trim().toLowerCase()).filter(Boolean));
  const next = new Set<string>();
  const superseded: string[] = [];
  const msgPrefix = `inbox-att:${msgLower}:`;
  for (const rawVid of existingVectorIds) {
    const vidLower = rawVid.trim().toLowerCase();
    if (!vidLower) continue;
    // Exact legacy unsegmented base ID for THIS attachment (e.g. inbox-att:m:doc:7 when replacing doc:7)
    if (vidLower === exactLegacyBase) {
      // R6-H1: If exactLegacyBase (e.g. inbox-att:m:doc:seg:7 OR inbox-att:m:doc:7) is ALSO a valid marked or
      // unmarked segment vector belonging to ANOTHER known live attachment (e.g. `doc`), preserve it rather than
      // destructively deleting `doc`'s live segment!
      const ambigParsed = ParseInboxAttachmentSegmentVectorID(vidLower);
      if (
        ambigParsed &&
        ambigParsed.AttachmentID !== attLower &&
        knownLower.has(ambigParsed.AttachmentID)
      ) {
        next.add(vidLower);
        continue;
      }
      if (!nextNormalized.has(vidLower)) {
        superseded.push(vidLower);
      }
      continue;
    }
    // R6-H1: Before ANY segment parsing, protect ANY other known live attachment whose exact legacy base ID
    // (`doc:007`, `doc:seg:7`, `doc:7`, `doc:notes`), `:seg:<n>` prefix (`doc:v:notes`), OR unmarked numeric suffix
    // base (`doc:seg` in `doc:seg:0`) exists on this message!
    if (vidLower.startsWith(msgPrefix)) {
      const rawTail = vidLower.slice(msgPrefix.length);
      if (rawTail !== attLower && knownLower.has(rawTail)) {
        next.add(vidLower);
        continue;
      }
      const segPos = rawTail.lastIndexOf(':seg:');
      if (segPos > 0) {
        const beforeSeg = rawTail.slice(0, segPos);
        if (beforeSeg !== attLower && knownLower.has(beforeSeg)) {
          next.add(vidLower);
          continue;
        }
      }
      const lastColonPos = rawTail.lastIndexOf(':');
      if (lastColonPos > 0 && /^\d+$/.test(rawTail.slice(lastColonPos + 1))) {
        const beforeDigits = rawTail.slice(0, lastColonPos);
        if (beforeDigits !== attLower && knownLower.has(beforeDigits)) {
          next.add(vidLower);
          continue;
        }
      }
    }
    const parsed = ParseInboxAttachmentSegmentVectorID(vidLower);
    if (parsed && parsed.MessageID === msgLower && parsed.AttachmentID === attLower) {
      if (parsed.IsLegacyUnmarkedSegment && vidLower.startsWith(msgPrefix)) {
        const rawTail = vidLower.slice(msgPrefix.length);
        if (knownLower.has(rawTail)) {
          next.add(vidLower);
          continue;
        }
      }
      if (!nextNormalized.has(vidLower)) {
        superseded.push(vidLower);
      }
      continue;
    }
    next.add(vidLower);
  }
  for (const vid of nextNormalized) {
    next.add(vid);
  }
  return { Next: next, Superseded: superseded };
}

/**
 * Replaces ONLY the message-body vector ID(s) belonging to `messageId` (both legacy unversioned
 * `inbox-msg:<id>` and versioned `inbox-msg:<id>:v:<token>`), returning superseded old body versions (R3-C1).
 */
export function ReplaceMessageVectorIds(
  existingVectorIds: ReadonlySet<string>,
  messageId: string,
  nextMessageVectorIds: ReadonlyArray<string>,
): { Next: Set<string>; Superseded: string[] } {
  const msgLower = messageId.trim().toLowerCase();
  const nextNormalized = new Set(nextMessageVectorIds.map((v) => v.trim().toLowerCase()).filter(Boolean));
  const next = new Set<string>();
  const superseded: string[] = [];
  for (const rawVid of existingVectorIds) {
    const vidLower = rawVid.trim().toLowerCase();
    if (!vidLower) continue;
    const parsed = ParseInboxMessageVectorID(vidLower);
    if (parsed && parsed.MessageID === msgLower) {
      if (!nextNormalized.has(vidLower)) {
        superseded.push(vidLower);
      }
      continue;
    }
    next.add(vidLower);
  }
  for (const vid of nextNormalized) {
    next.add(vid);
  }
  return { Next: next, Superseded: superseded };
}

export function ExtractIndexedContentItemIdsFromMetadata(metadataJson: string | null | undefined): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as Record<string, unknown>)['indexedContentItemIds'];
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
  } catch {
    return [];
  }
}

/**
 * Default production embedding factory instantiating a concrete `BaseEmbeddings` driver from
 * `@memberjunction/ai` + `MJGlobal.ClassFactory` using the configured vendor API key (R2-H4).
 */
export const DefaultProductionInboxEmbedderFactory: InboxDefaultEmbedderFactory = async (
  _provider,
  _user,
  model,
): Promise<InboxEmbeddingRunner | null> => {
  if (!model.DriverClass) return null;
  const preferredEmbedderClass = (process.env['MJ_INBOX_EMBEDDER_CLASS_KEY'] ?? '').trim().toLowerCase();
  const isKeylessLocalDriver =
    model.DriverClass.toLowerCase().includes('local') ||
    (preferredEmbedderClass.length > 0 && model.DriverClass.trim().toLowerCase() === preferredEmbedderClass);
  const apiKey = GetAIAPIKey(model.DriverClass) ?? '';
  if (!apiKey.trim() && !isKeylessLocalDriver) {
    return null;
  }
  const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(
    BaseEmbeddings,
    model.DriverClass,
    apiKey.trim() || 'local-no-key',
  );
  if (!driver || typeof driver.EmbedText !== 'function') {
    return null;
  }
  return async (text: string): Promise<number[]> => {
    const res = await driver.EmbedText({ text, model: model.APIName });
    return Array.isArray(res?.vector) ? res.vector : [];
  };
};

/**
 * Registers the host's default embedding factory used by `EnsureAutoConfigured` when no explicit
 * test/custom embedder was provided (R1-H14, R2-H4).
 */
export function RegisterDefaultInboxEmbedder(factory: InboxDefaultEmbedderFactory | null): void {
  const store = GetGlobalObjectStore();
  if (store) {
    store[GLOBAL_DEFAULT_EMBEDDER_FACTORY_KEY] = factory;
  }
}

function getRegisteredDefaultEmbedderFactory(): InboxDefaultEmbedderFactory {
  const store = GetGlobalObjectStore();
  const custom = store?.[GLOBAL_DEFAULT_EMBEDDER_FACTORY_KEY];
  if (typeof custom === 'function') {
    return custom as InboxDefaultEmbedderFactory;
  }
  return DefaultProductionInboxEmbedderFactory;
}

/**
 * Self-contained Inbox semantic vector service handling quote-stripped PII-scrubbed indexing,
 * multi-segment attachment `ContentPipeline` execution, mandatory native pre-filtered retrieval,
 * durable cross-worker vector deletion, and revocation cache invalidation.
 */
const PVD_SETTING_PREFIX = 'Inbox/PVD/';
const PCID_SETTING_PREFIX = 'Inbox/PCID/';
const LEGACY_OUTBOX_SETTING = 'Inbox/PendingVectorDeletes';

function makePerEntrySettingKey(prefix: string, idLower: string): string {
  const digest = createHash('sha256').update(idLower.trim().toLowerCase()).digest('hex').slice(0, 24);
  return `${prefix}${digest}`;
}

function makePerEntryVectorSettingKey(vidLower: string, generation: number): string {
  const base = makePerEntrySettingKey(PVD_SETTING_PREFIX, vidLower);
  const safeGen = Number.isFinite(generation) && generation > 0 ? Math.floor(generation) : 0;
  return `${base}/g/${safeGen}`;
}

async function withSharedOutboxRowLock<T>(
  provider: IMetadataProvider | null | undefined,
  lockKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockSym = Symbol.for('mj.inbox.outboxRowLocks');
  const getMap = (host: unknown): Map<string, Promise<unknown>> | null => {
    if (!host || (typeof host !== 'object' && typeof host !== 'function')) return null;
    const rec = host as Record<symbol, unknown>;
    let m = rec[lockSym] as Map<string, Promise<unknown>> | undefined;
    if (!(m instanceof Map)) {
      m = new Map<string, Promise<unknown>>();
      try {
        rec[lockSym] = m;
      } catch {
        return null;
      }
    }
    return m;
  };
  const maps: Map<string, Promise<unknown>>[] = [];
  const gm = getMap(globalThis);
  if (gm) maps.push(gm);
  const pm = getMap(provider);
  if (pm && pm !== gm) maps.push(pm);
  const releases: Array<() => void> = [];
  try {
    for (const m of maps) {
      const prior = m.get(lockKey) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const chained = prior.then(() => gate, () => gate);
      m.set(lockKey, chained);
      await prior.catch(() => undefined);
      releases.push(() => {
        release();
        if (m.get(lockKey) === chained) m.delete(lockKey);
      });
    }
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      releases[i]!();
    }
  }
}

/** TTL (ms) for memoizing negative auto-config results when only read-only/incompatible vector DBs exist. */
const NEGATIVE_AUTO_CONFIG_TTL_MS = 60_000; // avoids repeated metadata queries on every sync cycle

/**
 * Checks whether a `VectorDBBase` instance can back Unified Inbox pre-filtered semantic search.
 * Returns `null` when compatible, or a human-readable incompatibility reason when it must be skipped
 * (e.g. read-only `SimpleVectorServiceProvider`, EntityDocumentID-keyed drivers, or unwired colocated DBs).
 */
export function DescribeInboxVectorDbIncompatibility(
  db: VectorDBBase,
  host?: IMetadataProvider | null,
): string | null {
  if (db.IsReadOnly) {
    return 'read-only vector provider (does not support CreateRecords/DeleteRecords)';
  }
  if (db.QueryKeyIsEntityDocumentID) {
    return 'EntityDocumentID-keyed provider cannot honor mandatory OwnerUserID/AccountID pre-filters';
  }
  if (db.SupportsColocatedQuery && (!host || !db.TryWireColocatedHost(host))) {
    return 'colocated database host unavailable';
  }
  return null;
}

function isVectorDbReadableAndWritableForInbox(db: VectorDBBase | null | undefined): db is VectorDBBase {
  return Boolean(db && !db.IsReadOnly && !db.QueryKeyIsEntityDocumentID);
}

export class InboxSemanticVectorService {
  private vectorDb: VectorDBBase | null = null;
  private vectorDatabaseId: string | null = null;
  private vectorDatabaseClassKey: string | null = null;
  private vectorDbIsColocated = false;
  private embedder: InboxEmbeddingRunner | null = null;
  private indexName: string = 'mj-inbox-messages';
  private contentSourceId: string | null = null;
  private inFlightAutoConfig: Promise<boolean> | null = null;
  private inFlightVectorDbInit: Promise<boolean> | null = null;
  private negativeAutoConfigUntilMs = 0;
  private negativeAutoConfigProvider: IMetadataProvider | null = null;
  private lastVectorDbDiscoveryFoundOnlyIncompatible = false;
  private loggedIncompatibleSkipSignature: string | null = null;
  private readonly vectorIdsByThread = new Map<string, Set<string>>();
  private readonly vectorIdsByMessage = new Map<string, Set<string>>();
  private readonly contentItemIdsByMessage = new Map<string, Set<string>>();
  /** Principal-scoped durable delete retry queue keyed by ownerUserIdLower -> vectorIdLower (R3-C1, R2-H7). */
  private readonly pendingDeletesByPrincipal = new Map<string, Map<string, InboxPendingVectorDeleteEntry>>();
  /** Independent durable ContentItem cleanup queue keyed by ownerUserIdLower -> contentItemIdLower (R2-H7). */
  private readonly pendingContentItemsByPrincipal = new Map<string, Map<string, InboxPendingContentItemDeleteEntry>>();
  /** Monotonic generation counter per vector ID so restored/reindexed assets supersede stale queued deletes (R3-C1, R2-H7). */
  private readonly activeVectorGenerationById = new Map<string, number>();
  private readonly vectorDatabaseByVectorId = new Map<string, InboxVectorDatabaseRef>();
  private generationClock = 0;

  /** Returns current monotonic generation counter so entity lifecycles can fence captured cleanup snapshots (R3-C1). */
  public GetCurrentGenerationClock(): number {
    return this.generationClock;
  }

  /** Advances the in-memory monotonic clock to at least durableGen so cold workers never lag behind persisted generations (R3-C1). */
  public ObserveDurableGeneration(durableGen: number): number {
    if (Number.isFinite(durableGen) && durableGen > this.generationClock) {
      this.generationClock = durableGen;
    }
    return this.generationClock;
  }

  /** Wire a concrete `VectorDBBase` instance + embedding runner + optional push ContentSourceID. */
  public Configure(options: {
    VectorDB: VectorDBBase;
    Embedder: InboxEmbeddingRunner;
    IndexName?: string;
    ContentSourceID?: string | null;
    VectorDatabaseID?: string | null;
    VectorDatabaseClassKey?: string | null;
  }): void {
    const driverChanged = this.vectorDb !== options.VectorDB;
    this.vectorDb = options.VectorDB;
    this.vectorDbIsColocated = Boolean(options.VectorDB?.SupportsColocatedQuery);
    this.negativeAutoConfigUntilMs = 0;
    this.negativeAutoConfigProvider = null;
    this.lastVectorDbDiscoveryFoundOnlyIncompatible = false;
    this.embedder = options.Embedder;
    if (options.IndexName && options.IndexName.trim()) {
      this.indexName = options.IndexName.trim();
    } else if (driverChanged) {
      this.indexName = 'mj-inbox-messages';
    }
    this.contentSourceId = options.ContentSourceID?.trim() || null;
    // R7-H2: Bind driver and backing-store identity atomically — never retain prior store identity across driver swaps!
    if (driverChanged) {
      this.vectorDatabaseId = options.VectorDatabaseID?.trim() || null;
      this.vectorDatabaseClassKey = options.VectorDatabaseClassKey?.trim() || null;
    } else {
      if (options.VectorDatabaseID !== undefined) {
        this.vectorDatabaseId = options.VectorDatabaseID?.trim() || null;
      }
      if (options.VectorDatabaseClassKey !== undefined) {
        this.vectorDatabaseClassKey = options.VectorDatabaseClassKey?.trim() || null;
      }
    }
  }

  /** Returns the currently configured Vector Database metadata identity (if resolved from `MJ: Vector Databases`). */
  public GetConfiguredVectorDatabaseIdentity(): { VectorDatabaseID: string | null; ClassKey: string | null } {
    return { VectorDatabaseID: this.vectorDatabaseId, ClassKey: this.vectorDatabaseClassKey };
  }

  /** Reset configuration (primarily for isolated unit/integration tests). */
  public Reset(): void {
    this.vectorDb = null;
    this.vectorDatabaseId = null;
    this.vectorDatabaseClassKey = null;
    this.vectorDbIsColocated = false;
    this.embedder = null;
    this.contentSourceId = null;
    this.inFlightAutoConfig = null;
    this.inFlightVectorDbInit = null;
    this.negativeAutoConfigUntilMs = 0;
    this.negativeAutoConfigProvider = null;
    this.lastVectorDbDiscoveryFoundOnlyIncompatible = false;
    this.loggedIncompatibleSkipSignature = null;
    this.vectorIdsByThread.clear();
    this.vectorIdsByMessage.clear();
    this.contentItemIdsByMessage.clear();
    this.pendingDeletesByPrincipal.clear();
    this.pendingContentItemsByPrincipal.clear();
    this.activeVectorGenerationById.clear();
    this.vectorDatabaseByVectorId.clear();
    this.generationClock = 0;
  }

  /**
   * Initializes ONLY the `VectorDBBase` driver independently of embedding model credentials so
   * deletions and durable outbox drains succeed even if embedding keys are absent (R2-H7).
   */
  /**
   * Single shared deterministic Vector Database resolver used by BOTH `EnsureVectorDbConfigured`
   * (cleanup/drain) AND `performAutoConfigure` (indexing/retrieval) so every lifecycle operation
   * targets the EXACT same backing vector store (R7-H2, R2-H15).
   */
  private async resolveVectorDatabaseFromMetadata(
    provider: IMetadataProvider,
    user: UserInfo,
    preferredVectorDatabaseId?: string | null,
    preferredClassKeyOverride?: string | null,
    expectedFingerprint?: string | null,
    expectedIndexName?: string | null,
  ): Promise<{ VectorDB: VectorDBBase; VectorDatabaseID: string; ClassKey: string } | null> {
    if (!provider.EntityByName('MJ: Vector Databases')) {
      return null;
    }
    const configUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const vdbRes = await rv.RunView<{ ID: string; Name: string; ClassKey: string }>(
      {
        EntityName: 'MJ: Vector Databases',
        Fields: ['ID', 'Name', 'ClassKey'],
        MaxRows: 25,
        ResultType: 'simple',
      },
      configUser,
    );
    const rows =
      vdbRes.Success && Array.isArray(vdbRes.Results)
        ? vdbRes.Results.filter((r) => Boolean(r?.ClassKey && r.ClassKey.trim()))
        : [];
    if (rows.length === 0) return null;

    const prefIdLower = preferredVectorDatabaseId?.trim().toLowerCase() ?? '';
    const prefClassLower =
      preferredClassKeyOverride?.trim().toLowerCase() ||
      (process.env['MJ_INBOX_VECTOR_DB_CLASS_KEY'] ?? '').trim().toLowerCase();

    const getApiKeyForRow = (classKey: string): string => {
      const direct = process.env[`VECTOR_DB_API_KEY__${classKey.toUpperCase()}`];
      if (direct && direct.trim()) return direct.trim();
      if (classKey.toLowerCase().includes('pinecone') && process.env['PINECONE_API_KEY']?.trim()) {
        return process.env['PINECONE_API_KEY'].trim();
      }
      return '';
    };

    const ordered = [...rows].sort((a, b) => {
      const score = (r: { ID?: string; ClassKey: string }): number => {
        const idL = (r.ID ?? '').trim().toLowerCase();
        const ck = r.ClassKey.trim().toLowerCase();
        if (prefIdLower && idL === prefIdLower) return 0;
        if (prefClassLower && ck === prefClassLower) return 1;
        if (getApiKeyForRow(r.ClassKey).length > 0) return 2;
        return 3;
      };
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
      return (a.ID ?? '').localeCompare(b.ID ?? '');
    });

    const cleanExpectedFp = expectedFingerprint?.trim().toLowerCase() ?? '';
    const candidates = cleanExpectedFp
      ? ordered.filter((r) => ComputeVectorStoreFingerprint(r.ID, r.ClassKey, expectedIndexName) === cleanExpectedFp)
      : ordered;

    const skippedIncompatibleReasons: string[] = [];
    let attemptedCount = 0;
    let incompatibleCount = 0;
    for (const vdbRow of candidates) {
      const vdbKey = getApiKeyForRow(vdbRow.ClassKey);
      if (vdbRow.ClassKey.toLowerCase().includes('pinecone') && !vdbKey) {
        continue;
      }
      attemptedCount++;
      try {
        const vdbInstance = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(
          VectorDBBase,
          vdbRow.ClassKey,
          vdbKey,
        );
        if (!vdbInstance) {
          continue;
        }
        if (vdbInstance.RequiresAPIKey === true && !vdbKey) {
          continue;
        }
        const incompatibility = DescribeInboxVectorDbIncompatibility(vdbInstance, provider);
        if (incompatibility) {
          incompatibleCount++;
          skippedIncompatibleReasons.push(`${vdbRow.ClassKey} (${incompatibility})`);
          continue;
        }
        this.lastVectorDbDiscoveryFoundOnlyIncompatible = false;
        return {
          VectorDB: vdbInstance,
          VectorDatabaseID: (vdbRow.ID ?? '').trim(),
          ClassKey: vdbRow.ClassKey.trim(),
        };
      } catch {
        // Try next deterministic row
      }
    }

    if (!cleanExpectedFp && attemptedCount > 0 && incompatibleCount === attemptedCount) {
      this.lastVectorDbDiscoveryFoundOnlyIncompatible = true;
      const signature = skippedIncompatibleReasons.join('; ');
      if (this.loggedIncompatibleSkipSignature !== signature) {
        this.loggedIncompatibleSkipSignature = signature;
        LogStatus(
          `[InboxSemanticVectorService] Skipping Inbox semantic vector indexing (SQL keyword search remains active): ` +
            `no writable pre-filtering Vector Database is available. Skipped: ${signature}. ` +
            `Configure a writable vector provider (e.g., Pinecone, Qdrant, PgVectorColocated, or SQLServerVectorDatabase) to enable Inbox semantic search.`,
        );
      }
    }
    return null;
  }

  /**
   * Returns a safe `VectorDBBase` instance for a single operation.
   * For colocated providers (`SupportsColocatedQuery === true`), instantiates and wires a fresh
   * per-operation driver against the caller's `provider` so request-scoped connections are never
   * pinned on the process singleton.
   */
  private prepareVectorDbForOperation(
    snapVectorDb: VectorDBBase | null,
    snapClassKey: string | null,
    provider: IMetadataProvider | null | undefined,
  ): VectorDBBase | null {
    if (!isVectorDbReadableAndWritableForInbox(snapVectorDb)) {
      return null;
    }
    if (!snapVectorDb.SupportsColocatedQuery) {
      return snapVectorDb;
    }
    if (!provider) {
      return null;
    }
    if (snapClassKey) {
      try {
        const directKey = process.env[`VECTOR_DB_API_KEY__${snapClassKey.toUpperCase()}`]?.trim() ?? '';
        const fresh = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(
          VectorDBBase,
          snapClassKey,
          directKey,
        );
        if (fresh && fresh.TryWireColocatedHost(provider)) {
          return fresh;
        }
      } catch {
        // Fall through to check injected instance wiring
      }
    }
    return snapVectorDb.TryWireColocatedHost(provider) ? snapVectorDb : null;
  }

  public async EnsureVectorDbConfigured(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
    preferredVectorDatabaseId?: string | null,
    preferredClassKey?: string | null,
  ): Promise<boolean> {
    if (
      this.vectorDb &&
      (!preferredVectorDatabaseId ||
        (this.vectorDatabaseId && UUIDsEqual(this.vectorDatabaseId, preferredVectorDatabaseId))) &&
      (!preferredClassKey ||
        (this.vectorDatabaseClassKey &&
          this.vectorDatabaseClassKey.toLowerCase() === preferredClassKey.trim().toLowerCase()))
    ) {
      return true;
    }
    if (!provider || !user || !provider.EntityByName('MJ: Vector Databases')) {
      return false;
    }
    if (this.inFlightVectorDbInit && !preferredVectorDatabaseId && !preferredClassKey) {
      return this.inFlightVectorDbInit;
    }
    const run = (async () => {
      try {
        const resolved = await this.resolveVectorDatabaseFromMetadata(
          provider,
          user,
          preferredVectorDatabaseId,
          preferredClassKey,
        );
        if (!resolved) return false;
        this.vectorDb = resolved.VectorDB;
        this.vectorDatabaseId = resolved.VectorDatabaseID || null;
        this.vectorDatabaseClassKey = resolved.ClassKey || null;
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      if (this.inFlightVectorDbInit === run) {
        this.inFlightVectorDbInit = null;
      }
    });
    if (!preferredVectorDatabaseId && !preferredClassKey) {
      this.inFlightVectorDbInit = run;
    }
    return run;
  }

  /** Returns pending vector IDs queued for durable retry, scoped to `ownerUserId` when provided (R3-C1, R2-H7). */
  public GetPendingVectorDeleteIds(ownerUserId?: string | null): string[] {
    if (ownerUserId && ownerUserId.trim()) {
      const bucket = this.pendingDeletesByPrincipal.get(ownerUserId.trim().toLowerCase());
      return bucket ? Array.from(bucket.keys()) : [];
    }
    const all = new Set<string>();
    for (const bucket of this.pendingDeletesByPrincipal.values()) {
      for (const vid of bucket.keys()) all.add(vid);
    }
    return Array.from(all);
  }

  /**
   * Advances generation counters for freshly indexed/restored vectors and immediately supersedes
   * any stale queued deletions for those exact vector IDs (R3-C1, R2-H7).
   */
  private nextDurableGeneration(): number {
    this.generationClock = Math.max(Date.now(), this.generationClock + 1);
    return this.generationClock;
  }

  private async markVectorsActiveAndSupersedeDeletes(
    vectorIds: ReadonlyArray<string>,
    ownerUserId?: string | null,
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<number> {
    const gen = this.nextDurableGeneration();
    if (vectorIds.length === 0) return gen;
    const supersededLower = new Set<string>();
    for (const rawVid of vectorIds) {
      const vidLower = rawVid?.trim().toLowerCase();
      if (!vidLower) continue;
      this.activeVectorGenerationById.set(vidLower, gen);
      supersededLower.add(vidLower);
    }
    const principalKey = (ownerUserId?.trim() || user?.ID?.trim() || '').toLowerCase();
    for (const [pKey, bucket] of this.pendingDeletesByPrincipal.entries()) {
      for (const vidLower of supersededLower) {
        const localEntry = bucket.get(vidLower);
        if (localEntry && localEntry.Generation < gen) {
          bucket.delete(vidLower);
        }
      }
      if (bucket.size === 0) {
        this.pendingDeletesByPrincipal.delete(pKey);
      }
    }
    // R2-H7: Per-entry durable supersede — ONLY remove Inbox/PVD/* rows whose persisted
    // Generation < gen (never clobbering newer durable deletions and NEVER touching Inbox/PCID/*!).
    if (provider && user && principalKey) {
      for (const vidLower of supersededLower) {
        await this.deletePendingVectorDeleteRowIfOlder(provider, user, vidLower, gen, true);
      }
      await this.pruneLegacyOutboxEntriesIfOlder(provider, user, supersededLower, gen, true);
    }
    return gen;
  }

  /**
   * Drains principal-scoped durable vector & content-item deletions (`Inbox/PVD/*`, `Inbox/PCID/*`,
   * plus legacy `Inbox/PendingVectorDeletes` rows).
   * - Single-attempt VectorDB deletion (NO blind sleep+retry without lifecycle revalidation, R3-C1).
   * - Fails closed on unavailable outbox reads or failed authoritative lifecycle queries (R2-H7, R3-C1).
   * - Proves committed hard deletion via system-user lookup before deleting missing-row entries (R3-C1).
   * - Routes each entry to its persisted VectorDatabaseID/ClassKey when recorded (R7-H2).
   */
  public async DrainPendingVectorDeletes(
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<{ DrainedCount: number; RemainingCount: number; SupersededCount: number; ErrorMessage?: string }> {
    const principalId = user?.ID?.trim() ?? '';
    if (!principalId) {
      return { DrainedCount: 0, RemainingCount: 0, SupersededCount: 0 };
    }
    const principalKey = principalId.toLowerCase();
    const bucket = this.pendingDeletesByPrincipal.get(principalKey) ?? new Map<string, InboxPendingVectorDeleteEntry>();
    const ciBucket =
      this.pendingContentItemsByPrincipal.get(principalKey) ?? new Map<string, InboxPendingContentItemDeleteEntry>();

    // Load per-entry durable rows (Inbox/PVD/* & Inbox/PCID/*) + legacy array row. Fail closed on read failure (R2-H7)!
    const loadedOutbox = await this.loadPendingDeleteOutbox(provider, user);
    if (!loadedOutbox.Success) {
      return {
        DrainedCount: 0,
        RemainingCount: bucket.size + ciBucket.size,
        SupersededCount: 0,
        ErrorMessage: loadedOutbox.ErrorMessage || 'Failed loading durable Inbox delete outbox; preserving all entries (R2-H7).',
      };
    }

    // Track highest durable generation per VectorID seen in storage so we never overwrite newer rows!
    const persistedGenByVid = new Map<string, number>();
    for (const entry of [...loadedOutbox.LegacyEntries, ...loadedOutbox.VectorRows.map((r) => r.Entry)]) {
      const vidLower = entry.VectorID.toLowerCase();
      const prevGen = persistedGenByVid.get(vidLower) ?? -1;
      if (entry.Generation > prevGen) persistedGenByVid.set(vidLower, entry.Generation);
      const existing = bucket.get(vidLower);
      if (!existing || entry.Generation >= existing.Generation) {
        const mergedKind = mergeDeletionKindPrecedence(existing?.DeletionKind, entry.DeletionKind);
        const mergedCids =
          existing?.ContentItemIDs?.length || entry.ContentItemIDs?.length
            ? Array.from(new Set([...(existing?.ContentItemIDs ?? []), ...(entry.ContentItemIDs ?? [])]))
            : undefined;
        bucket.set(vidLower, {
          ...entry,
          ...(mergedKind ? { DeletionKind: mergedKind } : {}),
          ...(mergedCids && mergedCids.length > 0 ? { ContentItemIDs: mergedCids } : {}),
        });
      } else if (existing) {
        const mergedKind = mergeDeletionKindPrecedence(existing.DeletionKind, entry.DeletionKind);
        if (mergedKind && mergedKind !== existing.DeletionKind) {
          bucket.set(vidLower, { ...existing, DeletionKind: mergedKind });
        }
      }
      // Migrate any legacy bundled ContentItemIDs into independent ciBucket so body reindex cannot drop them!
      if (entry.ContentItemIDs && entry.ContentItemIDs.length > 0) {
        for (const cid of entry.ContentItemIDs) {
          const ciKey = `${entry.MessageID.toLowerCase()}|${cid.trim().toLowerCase()}`;
          if (!ciBucket.has(ciKey)) {
            ciBucket.set(ciKey, {
              ContentItemID: cid.trim(),
              MessageID: entry.MessageID.toLowerCase(),
              AccountID: entry.AccountID ?? null,
              OwnerUserID: entry.OwnerUserID,
              QueuedAt: entry.QueuedAt,
            });
          }
        }
      }
    }
    const existingPcidKeys = new Set<string>();
    for (const row of loadedOutbox.ContentItemRows) {
      const ciKey = `${row.Entry.MessageID.toLowerCase()}|${row.Entry.ContentItemID.trim().toLowerCase()}`;
      existingPcidKeys.add(ciKey);
      ciBucket.set(ciKey, row.Entry);
    }
    // R2-H7: Durably promote any bundled ContentItemIDs (from legacy array OR individual PVD rows) into independent
    // Inbox/PCID/* rows IMMEDIATELY; preserve ANY durable container (legacy OR PVD) holding unpromoted cleanup!
    let legacyContentPromotionFailed = false;
    const unpromotedBundledContentVids = new Set<string>();
    const bundledVidsWithContent = new Set<string>();
    for (const entry of [...loadedOutbox.LegacyEntries, ...loadedOutbox.VectorRows.map((r) => r.Entry)]) {
      if (entry.ContentItemIDs && entry.ContentItemIDs.length > 0) {
        bundledVidsWithContent.add(entry.VectorID.toLowerCase());
      }
    }
    if (provider && user) {
      const legacyCiToPromote: InboxPendingContentItemDeleteEntry[] = [];
      for (const [ciKey, ciEntry] of ciBucket.entries()) {
        if (!existingPcidKeys.has(ciKey)) {
          legacyCiToPromote.push(ciEntry);
        }
      }
      if (legacyCiToPromote.length > 0) {
        const promoRes = await this.enqueuePendingContentItemDeletes(legacyCiToPromote, provider, user);
        if (!promoRes.Saved) {
          legacyContentPromotionFailed = true;
          for (const vid of bundledVidsWithContent) {
            unpromotedBundledContentVids.add(vid);
          }
        }
      }
    }

    if (bucket.size === 0 && ciBucket.size === 0) {
      return { DrainedCount: 0, RemainingCount: 0, SupersededCount: 0 };
    }
    if (bucket.size > 0) this.pendingDeletesByPrincipal.set(principalKey, bucket);
    if (ciBucket.size > 0) this.pendingContentItemsByPrincipal.set(principalKey, ciBucket);

    const errors: string[] = [];
    let drainedCount = 0;
    let supersededCount = 0;

    // -------------------------------------------------------------------------
    // Phase 1: Drain independent durable ContentItem retractions (Inbox/PCID/*)
    // -------------------------------------------------------------------------
    if (ciBucket.size > 0 && provider && user) {
      for (const [ciKey, ciEntry] of Array.from(ciBucket.entries())) {
        if (!UUIDsEqual(ciEntry.OwnerUserID, principalId)) {
          ciBucket.delete(ciKey);
          await this.deletePendingContentItemRow(provider, user, ciEntry.MessageID, ciEntry.ContentItemID);
          supersededCount++;
          continue;
        }
        const retractErr = await this.retractAttachmentContentItems(
          provider,
          user,
          [ciEntry.ContentItemID],
          new Set([ciEntry.MessageID.toLowerCase()]),
        );
        if (retractErr) {
          errors.push(retractErr);
        } else {
          ciBucket.delete(ciKey);
          await this.deletePendingContentItemRow(provider, user, ciEntry.MessageID, ciEntry.ContentItemID);
          drainedCount++;
        }
      }
      if (ciBucket.size === 0) {
        this.pendingContentItemsByPrincipal.delete(principalKey);
      }
    }

    if (bucket.size === 0) {
      return {
        DrainedCount: drainedCount,
        RemainingCount: ciBucket.size,
        SupersededCount: supersededCount,
        ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
      };
    }

    if (!this.vectorDb && provider && user) {
      await this.EnsureVectorDbConfigured(provider, user);
    }

    // -------------------------------------------------------------------------
    // Phase 2: Authoritative lifecycle validation BEFORE deleting vectors
    // -------------------------------------------------------------------------
    const liveMessagesById = new Map<
      string,
      {
        ThreadID: string | null;
        AccountID: string | null;
        OwnerUserID: string | null;
        Generations: Record<string, number>;
        ActiveVectorIds: Set<string>;
        PendingDeletionVectorIds: Set<string>;
      }
    >();
    const liveThreadsById = new Map<
      string,
      { DeletionState: string | null; AccountID: string | null; OwnerUserID: string | null }
    >();
    const verifiedHardDeletedMsgIds = new Set<string>();
    let messageValidationFailed = false;
    let threadValidationFailed = false;
    let validationError = '';

    if (provider && user && provider.EntityByName('MJ: Inbox Messages')) {
      const uniqueMsgIds = Array.from(
        new Set(
          Array.from(bucket.values())
            .map((e) => e.MessageID.trim().toLowerCase())
            .filter(Boolean),
        ),
      );
      if (uniqueMsgIds.length > 0) {
        try {
          const rv = RunView.FromMetadataProvider(provider);
          const msgIn = uniqueMsgIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
          const msgRes = await rv.RunView<{
            ID: string;
            ThreadID?: string | null;
            AccountID?: string | null;
            OwnerUserID?: string | null;
            MetadataJSON?: string | null;
          }>(
            {
              EntityName: 'MJ: Inbox Messages',
              ExtraFilter: `ID IN (${msgIn})`,
              Fields: ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'MetadataJSON'],
              BypassCache: true,
              ResultType: 'simple',
            },
            user,
          );
          if (!msgRes.Success || !Array.isArray(msgRes.Results)) {
            messageValidationFailed = true;
            validationError = msgRes.ErrorMessage || 'Authoritative MJ: Inbox Messages validation failed during retry drain.';
          } else {
            const ingestMsgRows = (
              rows: ReadonlyArray<{
                ID: string;
                ThreadID?: string | null;
                AccountID?: string | null;
                OwnerUserID?: string | null;
                MetadataJSON?: string | null;
              }>,
            ): void => {
              for (const row of rows) {
                if (!row.ID) continue;
                liveMessagesById.set(row.ID.trim().toLowerCase(), {
                  ThreadID: row.ThreadID?.trim().toLowerCase() || null,
                  AccountID: row.AccountID?.trim() || null,
                  OwnerUserID: row.OwnerUserID?.trim() || null,
                  Generations: ExtractIndexedVectorGenerationsFromMetadata(row.MetadataJSON),
                  ActiveVectorIds: new Set(ExtractIndexedVectorIdsFromMetadata(row.MetadataJSON).map((v) => v.toLowerCase())),
                  PendingDeletionVectorIds: new Set(ExtractPendingDeletionVectorIdsFromMetadata(row.MetadataJSON)),
                });
              }
            };
            ingestMsgRows(msgRes.Results);

            // R3-C1: Any message absent from user-scoped RunView might simply be hidden by RLS/revocation
            // rather than committed hard-deleted! Verify absence using authoritative system/owner principal.
            const missingMsgIds = uniqueMsgIds.filter((mid) => !liveMessagesById.has(mid));
            if (missingMsgIds.length > 0) {
              let sysUser: UserInfo | null = null;
              try {
                const resolvedSys = await WellKnownUserSource.Instance.GetSystemUser(provider);
                if (resolvedSys) sysUser = resolvedSys;
              } catch {
                sysUser = null;
              }
              // R3-C1: Require an authoritative system principal (not user-scoped RLS) to verify committed hard deletion!
              const hardDeleteCheckUser = sysUser ?? (user.IsOwner ? user : null);
              if (hardDeleteCheckUser) {
                const missIn = missingMsgIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                const sysMsgRes = await rv.RunView<{
                  ID: string;
                  ThreadID?: string | null;
                  AccountID?: string | null;
                  OwnerUserID?: string | null;
                  MetadataJSON?: string | null;
                }>(
                  {
                    EntityName: 'MJ: Inbox Messages',
                    ExtraFilter: `ID IN (${missIn})`,
                    Fields: ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'MetadataJSON'],
                    BypassCache: true,
                    ResultType: 'simple',
                  },
                  hardDeleteCheckUser,
                );
                if (!sysMsgRes.Success || !Array.isArray(sysMsgRes.Results)) {
                  // Cannot prove committed hard deletion -> defer missing IDs (do NOT delete)!
                  errors.push(
                    sysMsgRes.ErrorMessage || 'Failed verifying committed hard deletion via system principal; deferring.',
                  );
                } else {
                  ingestMsgRows(sysMsgRes.Results);
                  for (const mid of missingMsgIds) {
                    if (!liveMessagesById.has(mid)) {
                      verifiedHardDeletedMsgIds.add(mid);
                    }
                  }
                }
              }
              // If neither system user nor Owner principal is available, missingMsgIds stay unverified and are deferred!
            }

            const threadIds = Array.from(
              new Set(
                Array.from(liveMessagesById.values())
                  .map((m) => m.ThreadID)
                  .filter((id): id is string => Boolean(id)),
              ),
            );
            if (threadIds.length > 0 && provider.EntityByName('MJ: Inbox Threads')) {
              const tIn = threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
              const tRes = await rv.RunView<{
                ID: string;
                DeletionState?: string | null;
                AccountID?: string | null;
                OwnerUserID?: string | null;
              }>(
                {
                  EntityName: 'MJ: Inbox Threads',
                  ExtraFilter: `ID IN (${tIn})`,
                  Fields: ['ID', 'DeletionState', 'AccountID', 'OwnerUserID'],
                  BypassCache: true,
                  ResultType: 'simple',
                },
                user,
              );
              if (!tRes.Success || !Array.isArray(tRes.Results)) {
                threadValidationFailed = true;
                validationError = tRes.ErrorMessage || 'Authoritative MJ: Inbox Threads validation failed during retry drain.';
              } else {
                for (const trow of tRes.Results) {
                  if (!trow.ID) continue;
                  liveThreadsById.set(trow.ID.trim().toLowerCase(), {
                    DeletionState: trow.DeletionState ?? null,
                    AccountID: trow.AccountID?.trim() || null,
                    OwnerUserID: trow.OwnerUserID?.trim() || null,
                  });
                }
              }
            }
          }
        } catch (err) {
          messageValidationFailed = true;
          validationError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    if (messageValidationFailed || threadValidationFailed) {
      return {
        DrainedCount: drainedCount,
        RemainingCount: bucket.size + ciBucket.size,
        SupersededCount: supersededCount,
        ErrorMessage: validationError || 'Authoritative lifecycle verification unavailable; deferred destructive vector retry.',
      };
    }

    const toDeleteEntries: InboxPendingVectorDeleteEntry[] = [];
    const supersededVidsWithGen = new Map<string, number>();

    for (const [vidLower, entry] of Array.from(bucket.entries())) {
      const midLower = entry.MessageID.trim().toLowerCase();
      if (
        !UUIDsEqual(entry.OwnerUserID, principalId) ||
        !InboxSemanticVectorService.isVectorIdAuthorizedForMessages(entry.VectorID, new Set([midLower]))
      ) {
        bucket.delete(vidLower);
        supersededVidsWithGen.set(vidLower, entry.Generation);
        supersededCount++;
        continue;
      }

      // If a newer durable deletion exists for this vid in storage than our stale local copy, defer to durable row (R2-H7).
      const latestDurableGen = persistedGenByVid.get(vidLower) ?? entry.Generation;
      const effectiveEntry: InboxPendingVectorDeleteEntry =
        latestDurableGen > entry.Generation ? { ...entry, Generation: latestDurableGen } : entry;

      const isExplicitRevocation = effectiveEntry.DeletionKind === 'ExplicitRevocation';
      const isOrphanCompensation = effectiveEntry.DeletionKind === 'OrphanCompensation';
      const memGen = this.activeVectorGenerationById.get(vidLower) ?? 0;
      const memSupersedes = isExplicitRevocation
        ? memGen > effectiveEntry.Generation
        : memGen >= effectiveEntry.Generation && memGen > 0;
      if (memSupersedes) {
        bucket.delete(vidLower);
        supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
        supersededCount++;
        continue;
      }

      const liveMsg = liveMessagesById.get(midLower);
      if (liveMsg) {
        if (effectiveEntry.AccountID && liveMsg.AccountID && !UUIDsEqual(effectiveEntry.AccountID, liveMsg.AccountID)) {
          bucket.delete(vidLower);
          supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
          supersededCount++;
          continue;
        }
        if (liveMsg.OwnerUserID && !UUIDsEqual(liveMsg.OwnerUserID, principalId)) {
          bucket.delete(vidLower);
          supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
          supersededCount++;
          continue;
        }
        const durableGen = liveMsg.Generations[vidLower] ?? 0;
        if (durableGen > effectiveEntry.Generation) {
          bucket.delete(vidLower);
          supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
          supersededCount++;
          continue;
        }
        // R3-C1 & R8-H3: Supersede same-ms equal-generation active vectors on normal lifecycle deletes,
        // while allowing ExplicitRevocation (durableGen <= entry.Generation) and OrphanCompensation (not active) to complete!
        if (
          !isExplicitRevocation &&
          !isOrphanCompensation &&
          durableGen >= effectiveEntry.Generation &&
          durableGen > 0 &&
          liveMsg.ActiveVectorIds.has(vidLower) &&
          !liveMsg.PendingDeletionVectorIds.has(vidLower)
        ) {
          bucket.delete(vidLower);
          supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
          supersededCount++;
          continue;
        }
        if (!isExplicitRevocation && !isOrphanCompensation) {
          if (liveMsg.ThreadID && !liveThreadsById.has(liveMsg.ThreadID)) {
            // Missing authoritative parent-thread lifecycle row -> DEFER (preserve work, NEVER delete, R3-C1)!
            continue;
          }
          const liveThread = liveMsg.ThreadID ? liveThreadsById.get(liveMsg.ThreadID) : undefined;
          const threadIsActive = Boolean(liveThread && (!liveThread.DeletionState || liveThread.DeletionState === 'Active'));
          if (threadIsActive) {
            if (liveMsg.ActiveVectorIds.has(vidLower) && !liveMsg.PendingDeletionVectorIds.has(vidLower)) {
              if (durableGen >= effectiveEntry.Generation || (durableGen === 0 && effectiveEntry.Generation === 0)) {
                bucket.delete(vidLower);
                supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
                supersededCount++;
              }
              // NEVER delete a vector that is currently active on an Active thread!
              continue;
            }
          }
        } else if (isOrphanCompensation && liveMsg.ActiveVectorIds.has(vidLower) && !liveMsg.PendingDeletionVectorIds.has(vidLower)) {
          // If the compensated vector somehow became committed active later, supersede compensation!
          bucket.delete(vidLower);
          supersededVidsWithGen.set(vidLower, effectiveEntry.Generation);
          supersededCount++;
          continue;
        }
      } else if (provider && user && provider.EntityByName('MJ: Inbox Messages')) {
        // R3-C1: Empty MJ: Inbox Messages lookup NEVER justifies deletion unless BOTH:
        // (1) the outbox entry was explicitly queued by a committed HardDelete (or OrphanCompensation), AND
        // (2) an authoritative system-principal lookup confirmed the row is absent!
        if (
          effectiveEntry.DeletionKind !== 'HardDelete' &&
          !isOrphanCompensation &&
          !isExplicitRevocation
        ) {
          continue;
        }
        if (!isExplicitRevocation && !verifiedHardDeletedMsgIds.has(midLower)) {
          continue;
        }
      }

      toDeleteEntries.push(effectiveEntry);
    }

    // Persist removals ONLY for superseded entries whose bundled content cleanup is durably promoted (R2-H7)
    if (provider && user && supersededVidsWithGen.size > 0) {
      for (const [vidLower, maxGen] of supersededVidsWithGen.entries()) {
        if (unpromotedBundledContentVids.has(vidLower)) {
          errors.push(`Preserved PVD row for superseded vector '${vidLower}' because bundled ContentItem promotion failed (R2-H7).`);
          continue;
        }
        await this.deletePendingVectorDeleteRowIfOlder(provider, user, vidLower, maxGen, false);
      }
      if (!legacyContentPromotionFailed) {
        await this.pruneLegacyOutboxEntriesIfOlder(
          provider,
          user,
          new Set(supersededVidsWithGen.keys()),
          Math.max(...Array.from(supersededVidsWithGen.values())),
          false,
          supersededVidsWithGen,
        );
      }
    }

    if (toDeleteEntries.length === 0) {
      if (bucket.size === 0) this.pendingDeletesByPrincipal.delete(principalKey);
      return {
        DrainedCount: drainedCount,
        RemainingCount: bucket.size + ciBucket.size,
        SupersededCount: supersededCount,
        ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
      };
    }

    // Group entries by recorded backing store identity, IndexName, AND self-describing vector store fingerprint (R7-H2).
    const groups = new Map<
      string,
      {
        VectorDatabaseID: string | null;
        ClassKey: string | null;
        IndexName: string | null;
        ExpectedFingerprint: string | null;
        Entries: InboxPendingVectorDeleteEntry[];
      }
    >();
    for (const entry of toDeleteEntries) {
      const dbId = entry.VectorDatabaseID?.trim() || null;
      const ck = entry.VectorDatabaseClassKey?.trim() || null;
      const idxName = entry.IndexName?.trim() || null;
      const fp = ExtractVectorStoreFingerprintFromVectorID(entry.VectorID);
      const gk = `${dbId?.toLowerCase() ?? ''}|${ck?.toLowerCase() ?? ''}|${idxName?.toLowerCase() ?? ''}|${fp ?? ''}`;
      const existing = groups.get(gk);
      if (existing) {
        existing.Entries.push(entry);
      } else {
        groups.set(gk, { VectorDatabaseID: dbId, ClassKey: ck, IndexName: idxName, ExpectedFingerprint: fp, Entries: [entry] });
      }
    }

    const drainedVidsWithGen = new Map<string, number>();
    for (const group of groups.values()) {
      let targetDb: VectorDBBase | null = null;
      const effectiveGroupIdx = group.IndexName ?? this.indexName;
      const currentDbFpForGroupIdx = ComputeVectorStoreFingerprint(
        this.vectorDatabaseId,
        this.vectorDatabaseClassKey,
        effectiveGroupIdx,
      );
      const hasPinnedStore = Boolean(group.VectorDatabaseID || group.ClassKey || group.ExpectedFingerprint);
      const matchesCurrent =
        Boolean(this.vectorDb) &&
        (!group.VectorDatabaseID ||
          (this.vectorDatabaseId && UUIDsEqual(this.vectorDatabaseId, group.VectorDatabaseID))) &&
        (!group.ClassKey ||
          (this.vectorDatabaseClassKey &&
            this.vectorDatabaseClassKey.toLowerCase() === group.ClassKey.toLowerCase())) &&
        (!group.ExpectedFingerprint || currentDbFpForGroupIdx === group.ExpectedFingerprint);
      if (matchesCurrent) {
        targetDb = this.vectorDb;
      } else if (hasPinnedStore) {
        if (provider && user) {
          const resolved = await this.resolveVectorDatabaseFromMetadata(
            provider,
            user,
            group.VectorDatabaseID,
            group.ClassKey,
            group.ExpectedFingerprint,
            effectiveGroupIdx,
          );
          if (
            resolved &&
            (!group.VectorDatabaseID || UUIDsEqual(resolved.VectorDatabaseID, group.VectorDatabaseID)) &&
            (!group.ClassKey || resolved.ClassKey.toLowerCase() === group.ClassKey.toLowerCase()) &&
            (!group.ExpectedFingerprint ||
              ComputeVectorStoreFingerprint(resolved.VectorDatabaseID, resolved.ClassKey, effectiveGroupIdx) === group.ExpectedFingerprint)
          ) {
            targetDb = resolved.VectorDB;
          }
        }
        if (!targetDb) {
          errors.push(
            `Target Vector DB (${group.VectorDatabaseID ?? group.ClassKey ?? `fp:${group.ExpectedFingerprint}`}) unavailable during drain; deferring (R7-H2).`,
          );
          continue;
        }
      } else {
        targetDb = this.vectorDb;
      }
      if (!targetDb) {
        errors.push('Vector DB unavailable during Inbox delete drain; preserving queued entries.');
        continue;
      }

      // R3-C1: Single-attempt delete (NO unvalidated sleep+retry loop!) so any concurrent restore
      // is revalidated on the next drain cycle rather than blindly deleted mid-retry!
      const batchIds = group.Entries.map((e) => e.VectorID);
      const outcome = await this.deleteRecordsSingleAttempt(targetDb, batchIds, effectiveGroupIdx);
      if (outcome.Success) {
        for (const entry of group.Entries) {
          const vidLower = entry.VectorID.toLowerCase();
          if (entry.ContentItemIDs && entry.ContentItemIDs.length > 0 && provider && user) {
            const retractErr = await this.retractAttachmentContentItems(
              provider,
              user,
              entry.ContentItemIDs,
              new Set([entry.MessageID.trim().toLowerCase()]),
            );
            if (retractErr) {
              // Promote failed ContentItemIDs into independent Inbox/PCID/* rows before deleting PVD container!
              const ciPromo = await this.enqueuePendingContentItemDeletes(
                entry.ContentItemIDs.map((cid) => ({
                  ContentItemID: cid,
                  MessageID: entry.MessageID.toLowerCase(),
                  AccountID: entry.AccountID ?? null,
                  OwnerUserID: entry.OwnerUserID,
                  QueuedAt: new Date().toISOString(),
                })),
                provider,
                user,
              );
              if (!ciPromo.Saved) {
                unpromotedBundledContentVids.add(vidLower);
                legacyContentPromotionFailed = true;
              }
              errors.push(retractErr);
            }
          }
          if (!unpromotedBundledContentVids.has(vidLower)) {
            bucket.delete(vidLower);
            drainedVidsWithGen.set(vidLower, entry.Generation);
          }
          drainedCount++;
        }
      } else if (outcome.ErrorMessage) {
        errors.push(outcome.ErrorMessage);
      }
    }

    if (bucket.size === 0) {
      this.pendingDeletesByPrincipal.delete(principalKey);
    }
    if (provider && user && drainedVidsWithGen.size > 0) {
      for (const [vidLower, maxGen] of drainedVidsWithGen.entries()) {
        if (unpromotedBundledContentVids.has(vidLower)) continue;
        await this.deletePendingVectorDeleteRowIfOlder(provider, user, vidLower, maxGen, false);
      }
      if (!legacyContentPromotionFailed) {
        await this.pruneLegacyOutboxEntriesIfOlder(
          provider,
          user,
          new Set(drainedVidsWithGen.keys()),
          Math.max(...Array.from(drainedVidsWithGen.values())),
          false,
          drainedVidsWithGen,
        );
      }
    }

    return {
      DrainedCount: drainedCount,
      RemainingCount: bucket.size + ciBucket.size,
      SupersededCount: supersededCount,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  private async enqueuePendingVectorDeletes(
    entries: ReadonlyArray<InboxPendingVectorDeleteEntry>,
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<{ Saved: boolean; DurablyPersisted: boolean; ErrorMessage?: string }> {
    if (entries.length === 0) return { Saved: true, DurablyPersisted: true };
    const effectiveOwnerId = user?.ID?.trim() || entries[0]?.OwnerUserID?.trim() || '';
    if (!effectiveOwnerId) {
      return { Saved: false, DurablyPersisted: false, ErrorMessage: 'Cannot enqueue durable vector delete without owning principal ID.' };
    }
    const principalKey = effectiveOwnerId.toLowerCase();
    const bucket = this.pendingDeletesByPrincipal.get(principalKey) ?? new Map<string, InboxPendingVectorDeleteEntry>();
    const toPersist: InboxPendingVectorDeleteEntry[] = [];
    for (const entry of entries) {
      const vid = entry.VectorID?.trim().toLowerCase();
      const mid = entry.MessageID?.trim().toLowerCase();
      if (!vid || !mid || !UUIDsEqual(entry.OwnerUserID, effectiveOwnerId)) continue;
      if (!InboxSemanticVectorService.isVectorIdAuthorizedForMessages(vid, new Set([mid]))) continue;
      const expectedFp = ExtractVectorStoreFingerprintFromVectorID(vid);
      const effectiveIdx = entry.IndexName?.trim() || this.indexName;
      const currentFp = ComputeVectorStoreFingerprint(this.vectorDatabaseId, this.vectorDatabaseClassKey, effectiveIdx);
      const allowCurrentStoreFallback = !expectedFp || expectedFp === currentFp;
      const prev = bucket.get(vid);
      const mergedKind = mergeDeletionKindPrecedence(prev?.DeletionKind, entry.DeletionKind);
      const mergedCids =
        prev?.ContentItemIDs?.length || entry.ContentItemIDs?.length
          ? Array.from(new Set([...(prev?.ContentItemIDs ?? []), ...(entry.ContentItemIDs ?? [])]))
          : undefined;
      const normalized: InboxPendingVectorDeleteEntry = {
        ...entry,
        VectorID: vid,
        MessageID: mid,
        OwnerUserID: effectiveOwnerId,
        VectorDatabaseID: entry.VectorDatabaseID ?? (allowCurrentStoreFallback ? this.vectorDatabaseId : null) ?? null,
        VectorDatabaseClassKey:
          entry.VectorDatabaseClassKey ?? (allowCurrentStoreFallback ? this.vectorDatabaseClassKey : null) ?? null,
        IndexName: entry.IndexName?.trim() || (allowCurrentStoreFallback ? this.indexName : null) || null,
        ...(mergedKind ? { DeletionKind: mergedKind } : {}),
        ...(mergedCids && mergedCids.length > 0 ? { ContentItemIDs: mergedCids } : {}),
      };
      if (!prev || normalized.Generation >= prev.Generation || mergedKind !== prev.DeletionKind) {
        const effectiveEntry =
          prev && prev.Generation > normalized.Generation
            ? { ...prev, ...(mergedKind ? { DeletionKind: mergedKind } : {}), ...(mergedCids ? { ContentItemIDs: mergedCids } : {}) }
            : normalized;
        bucket.set(vid, effectiveEntry);
        toPersist.push(effectiveEntry);
      }
    }
    if (toPersist.length === 0) return { Saved: true, DurablyPersisted: true };
    this.pendingDeletesByPrincipal.set(principalKey, bucket);

    if (!provider || !user || !provider.EntityByName('MJ: User Settings')) {
      return { Saved: true, DurablyPersisted: false };
    }
    const errs: string[] = [];
    for (const entry of toPersist) {
      const res = await this.upsertPendingVectorDeleteRow(provider, user, entry);
      if (!res.Saved) errs.push(res.ErrorMessage || `Failed persisting vector delete outbox entry for '${entry.VectorID}'.`);
    }
    return errs.length === 0
      ? { Saved: true, DurablyPersisted: true }
      : { Saved: false, DurablyPersisted: false, ErrorMessage: errs.join('; ') };
  }

  private async enqueuePendingContentItemDeletes(
    entries: ReadonlyArray<InboxPendingContentItemDeleteEntry>,
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<{ Saved: boolean; ErrorMessage?: string }> {
    if (entries.length === 0) return { Saved: true };
    const effectiveOwnerId = user?.ID?.trim() || entries[0]?.OwnerUserID?.trim() || '';
    if (!effectiveOwnerId) {
      return { Saved: false, ErrorMessage: 'Cannot enqueue durable content-item delete without owning principal ID.' };
    }
    const principalKey = effectiveOwnerId.toLowerCase();
    const ciBucket =
      this.pendingContentItemsByPrincipal.get(principalKey) ?? new Map<string, InboxPendingContentItemDeleteEntry>();
    const toPersist: InboxPendingContentItemDeleteEntry[] = [];
    for (const entry of entries) {
      const cid = entry.ContentItemID?.trim();
      const mid = entry.MessageID?.trim().toLowerCase();
      if (!cid || !mid || !UUIDsEqual(entry.OwnerUserID, effectiveOwnerId)) continue;
      const normalized: InboxPendingContentItemDeleteEntry = {
        ContentItemID: cid,
        MessageID: mid,
        AccountID: entry.AccountID ?? null,
        OwnerUserID: effectiveOwnerId,
        QueuedAt: entry.QueuedAt || new Date().toISOString(),
      };
      const key = `${mid}|${cid.toLowerCase()}`;
      ciBucket.set(key, normalized);
      toPersist.push(normalized);
    }
    if (toPersist.length === 0) return { Saved: true };
    this.pendingContentItemsByPrincipal.set(principalKey, ciBucket);

    if (!provider || !user || !provider.EntityByName('MJ: User Settings')) {
      return { Saved: true };
    }
    const errs: string[] = [];
    for (const entry of toPersist) {
      const res = await this.upsertPendingContentItemRow(provider, user, entry);
      if (!res.Saved) errs.push(res.ErrorMessage || `Failed persisting content-item outbox entry for '${entry.ContentItemID}'.`);
    }
    return errs.length === 0 ? { Saved: true } : { Saved: false, ErrorMessage: errs.join('; ') };
  }

  private parseVectorDeleteEntryObject(
    obj: Record<string, unknown>,
    expectedUserId: string,
  ): InboxPendingVectorDeleteEntry | null {
    const vid = typeof obj['VectorID'] === 'string' ? obj['VectorID'].trim().toLowerCase() : '';
    const mid = typeof obj['MessageID'] === 'string' ? obj['MessageID'].trim().toLowerCase() : '';
    const owner = typeof obj['OwnerUserID'] === 'string' ? obj['OwnerUserID'].trim() : '';
    const gen = typeof obj['Generation'] === 'number' && Number.isFinite(obj['Generation']) ? obj['Generation'] : 0;
    if (!vid || !mid || !owner || !UUIDsEqual(owner, expectedUserId)) return null;
    if (!InboxSemanticVectorService.isVectorIdAuthorizedForMessages(vid, new Set([mid]))) return null;
    const contentItemIds = Array.isArray(obj['ContentItemIDs'])
      ? (obj['ContentItemIDs'] as unknown[]).filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : undefined;
    return {
      VectorID: vid,
      MessageID: mid,
      AccountID: typeof obj['AccountID'] === 'string' ? obj['AccountID'].trim() : null,
      OwnerUserID: owner,
      Generation: gen,
      VectorDatabaseID: typeof obj['VectorDatabaseID'] === 'string' ? obj['VectorDatabaseID'].trim() : null,
      VectorDatabaseClassKey:
        typeof obj['VectorDatabaseClassKey'] === 'string' ? obj['VectorDatabaseClassKey'].trim() : null,
      IndexName: typeof obj['IndexName'] === 'string' && obj['IndexName'].trim() ? obj['IndexName'].trim() : null,
      ...(obj['DeletionKind'] === 'HardDelete' ||
      obj['DeletionKind'] === 'SoftDelete' ||
      obj['DeletionKind'] === 'Superseded' ||
      obj['DeletionKind'] === 'ExplicitRevocation' ||
      obj['DeletionKind'] === 'OrphanCompensation'
        ? { DeletionKind: obj['DeletionKind'] }
        : {}),
      ...(contentItemIds && contentItemIds.length > 0 ? { ContentItemIDs: contentItemIds } : {}),
      QueuedAt: typeof obj['QueuedAt'] === 'string' ? obj['QueuedAt'] : new Date().toISOString(),
    };
  }

  private parseContentItemDeleteEntryObject(
    obj: Record<string, unknown>,
    expectedUserId: string,
  ): InboxPendingContentItemDeleteEntry | null {
    const cid = typeof obj['ContentItemID'] === 'string' ? obj['ContentItemID'].trim() : '';
    const mid = typeof obj['MessageID'] === 'string' ? obj['MessageID'].trim().toLowerCase() : '';
    const owner = typeof obj['OwnerUserID'] === 'string' ? obj['OwnerUserID'].trim() : '';
    if (!cid || !mid || !owner || !UUIDsEqual(owner, expectedUserId)) return null;
    return {
      ContentItemID: cid,
      MessageID: mid,
      AccountID: typeof obj['AccountID'] === 'string' ? obj['AccountID'].trim() : null,
      OwnerUserID: owner,
      QueuedAt: typeof obj['QueuedAt'] === 'string' ? obj['QueuedAt'] : new Date().toISOString(),
    };
  }

  private async loadPendingDeleteOutbox(
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<{
    Success: boolean;
    VectorRows: Array<{ ID: string; Setting: string; Entry: InboxPendingVectorDeleteEntry }>;
    ContentItemRows: Array<{ ID: string; Setting: string; Entry: InboxPendingContentItemDeleteEntry }>;
    LegacyEntries: InboxPendingVectorDeleteEntry[];
    LegacySettingID: string | null;
    ErrorMessage?: string;
  }> {
    if (!provider || !user || !provider.EntityByName('MJ: User Settings')) {
      return { Success: true, VectorRows: [], ContentItemRows: [], LegacyEntries: [], LegacySettingID: null };
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID?: string; Setting?: string | null; Value?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND (Setting LIKE '${PVD_SETTING_PREFIX}%' OR Setting LIKE '${PCID_SETTING_PREFIX}%' OR Setting = '${LEGACY_OUTBOX_SETTING}')`,
          Fields: ['ID', 'Setting', 'Value'],
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      );
      if (!res.Success || !Array.isArray(res.Results)) {
        return {
          Success: false,
          VectorRows: [],
          ContentItemRows: [],
          LegacyEntries: [],
          LegacySettingID: null,
          ErrorMessage: res.ErrorMessage || 'Failed querying MJ: User Settings for durable delete outbox (R2-H7).',
        };
      }
      const vectorRows: Array<{ ID: string; Setting: string; Entry: InboxPendingVectorDeleteEntry }> = [];
      const contentItemRows: Array<{ ID: string; Setting: string; Entry: InboxPendingContentItemDeleteEntry }> = [];
      const legacyEntries: InboxPendingVectorDeleteEntry[] = [];
      let legacySettingId: string | null = null;

      for (const row of res.Results) {
        const raw = row.Value;
        if (!raw || !raw.trim()) continue;
        const settingName = (row.Setting ?? '').trim();
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        if (settingName.startsWith(PVD_SETTING_PREFIX)) {
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const entry = this.parseVectorDeleteEntryObject(parsed as Record<string, unknown>, user.ID);
            if (entry) {
              vectorRows.push({ ID: row.ID ?? '', Setting: settingName, Entry: entry });
            }
          }
        } else if (settingName.startsWith(PCID_SETTING_PREFIX)) {
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const entry = this.parseContentItemDeleteEntryObject(parsed as Record<string, unknown>, user.ID);
            if (entry) {
              contentItemRows.push({ ID: row.ID ?? '', Setting: settingName, Entry: entry });
            }
          }
        } else if (Array.isArray(parsed)) {
          if (row.ID) legacySettingId = row.ID;
          for (const item of parsed) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const entry = this.parseVectorDeleteEntryObject(item as Record<string, unknown>, user.ID);
            if (entry) legacyEntries.push(entry);
          }
        }
      }
      return {
        Success: true,
        VectorRows: vectorRows,
        ContentItemRows: contentItemRows,
        LegacyEntries: legacyEntries,
        LegacySettingID: legacySettingId,
      };
    } catch (err: unknown) {
      return {
        Success: false,
        VectorRows: [],
        ContentItemRows: [],
        LegacyEntries: [],
        LegacySettingID: null,
        ErrorMessage: err instanceof Error ? err.message : 'Unexpected error reading durable delete outbox (R2-H7).',
      };
    }
  }

  private async upsertPendingVectorDeleteRow(
    provider: IMetadataProvider,
    user: UserInfo,
    entry: InboxPendingVectorDeleteEntry,
  ): Promise<{ Saved: boolean; ErrorMessage?: string }> {
    // R2-H7: Encode generation into the setting key (Inbox/PVD/<hash>/g/<gen>) so concurrent workers
    // writing different generations for the SAME VectorID never race on the same row!
    const settingKey = makePerEntryVectorSettingKey(entry.VectorID, entry.Generation);
    const lockKey = `${user.ID.trim().toLowerCase()}|${makePerEntrySettingKey(PVD_SETTING_PREFIX, entry.VectorID)}`;
    return withSharedOutboxRowLock(provider, lockKey, async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const rv = RunView.FromMetadataProvider(provider);
          const res = await rv.RunView<{ ID: string; Setting?: string | null; Value?: string | null }>(
            {
              EntityName: 'MJ: User Settings',
              ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
              Fields: ['ID', 'Setting', 'Value'],
              MaxRows: 1,
              BypassCache: true,
              ResultType: 'simple',
            },
            user,
          );
          if (!res.Success) {
            return { Saved: false, ErrorMessage: res.ErrorMessage || `Failed querying setting '${settingKey}'.` };
          }
          const existingRow = res.Results?.find((r) => !r.Setting || r.Setting.trim() === settingKey);
          const setting = await provider.GetEntityObject<import('@memberjunction/core-entities').MJUserSettingEntity>(
            'MJ: User Settings',
            user,
          );
          if (existingRow?.ID) {
            if (!(await setting.Load(existingRow.ID))) {
              return { Saved: false, ErrorMessage: `Failed loading setting '${existingRow.ID}'.` };
            }
            // R2-H7: Positively verify loaded row owner & setting key (require BOTH present & matching) before mutating!
            const loadedOwner = typeof setting.UserID === 'string' ? setting.UserID.trim() : '';
            const loadedKey = typeof setting.Setting === 'string' ? setting.Setting.trim() : '';
            if (!loadedOwner || !UUIDsEqual(loadedOwner, user.ID) || !loadedKey || loadedKey !== settingKey) {
              return {
                Saved: false,
                ErrorMessage: `Loaded setting '${existingRow.ID}' failed positive owner/key verification (${loadedKey || '<empty>'}); refusing mutation (R2-H7).`,
              };
            }
            // Re-check loaded value after Load() inside the lock: preserve higher generation, DeletionKind precedence,
            // AND any bundled ContentItemIDs on same-generation updates (R2-H7)!
            let entryToWrite: InboxPendingVectorDeleteEntry = entry;
            if (setting.Value) {
              try {
                const reloaded = this.parseVectorDeleteEntryObject(JSON.parse(setting.Value) as Record<string, unknown>, user.ID);
                if (reloaded) {
                  const mergedKind = mergeDeletionKindPrecedence(reloaded.DeletionKind, entry.DeletionKind);
                  const mergedCids =
                    reloaded.ContentItemIDs?.length || entry.ContentItemIDs?.length
                      ? Array.from(new Set([...(reloaded.ContentItemIDs ?? []), ...(entry.ContentItemIDs ?? [])]))
                      : undefined;
                  if (reloaded.Generation > entry.Generation && mergedKind === reloaded.DeletionKind && (!mergedCids || mergedCids.length === (reloaded.ContentItemIDs?.length ?? 0))) {
                    return { Saved: true };
                  }
                  const base = reloaded.Generation > entry.Generation ? reloaded : entry;
                  entryToWrite = {
                    ...base,
                    ...(mergedKind ? { DeletionKind: mergedKind } : {}),
                    ...(mergedCids && mergedCids.length > 0 ? { ContentItemIDs: mergedCids } : {}),
                  };
                }
              } catch {
                // overwrite malformed row
              }
            }
            setting.Value = JSON.stringify(entryToWrite);
          } else {
            setting.UserID = user.ID;
            setting.Setting = settingKey;
            setting.Value = JSON.stringify(entry);
          }
          const saved = await setting.Save();
          if (saved) return { Saved: true };
          if (attempt === 0) continue;
          return {
            Saved: false,
            ErrorMessage: setting.LatestResult?.CompleteMessage || `Failed saving setting '${settingKey}'.`,
          };
        } catch (err: unknown) {
          if (attempt === 0) continue;
          return { Saved: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
        }
      }
      return { Saved: false, ErrorMessage: `Failed persisting setting '${settingKey}'.` };
    });
  }

  private async deletePendingVectorDeleteRowIfOlder(
    provider: IMetadataProvider,
    user: UserInfo,
    vectorIdLower: string,
    thresholdGeneration: number,
    strictLess: boolean,
  ): Promise<void> {
    if (!provider.EntityByName('MJ: User Settings')) return;
    const basePrefix = makePerEntrySettingKey(PVD_SETTING_PREFIX, vectorIdLower);
    const lockKey = `${user.ID.trim().toLowerCase()}|${basePrefix}`;
    await withSharedOutboxRowLock(provider, lockKey, async () => {
      try {
        const rv = RunView.FromMetadataProvider(provider);
        // Match BOTH generation-qualified rows (`Inbox/PVD/<hash>/g/<gen>`) AND any pre-existing exact `Inbox/PVD/<hash>` row!
        const res = await rv.RunView<{ ID: string; Setting?: string | null; Value?: string | null }>(
          {
            EntityName: 'MJ: User Settings',
            ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND (Setting = '${EscapeSQLString(basePrefix)}' OR Setting LIKE '${EscapeSQLString(basePrefix)}/g/%')`,
            Fields: ['ID', 'Setting', 'Value'],
            BypassCache: true,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        for (const row of res.Results) {
          if (!row.ID) continue;
          // Strictly verify Setting matches target basePrefix or generation-qualified subkey (R2-H7)!
          const rowSetting = (row.Setting ?? '').trim();
          if (rowSetting && rowSetting !== basePrefix && !rowSetting.startsWith(`${basePrefix}/g/`)) {
            continue;
          }
          // Pre-filter before Load
          if (row.Value) {
            try {
              const parsed = JSON.parse(row.Value) as Record<string, unknown>;
              const persisted = this.parseVectorDeleteEntryObject(parsed, user.ID);
              if (persisted) {
                const canRemove = strictLess
                  ? persisted.Generation < thresholdGeneration
                  : persisted.Generation <= thresholdGeneration;
                if (!canRemove) continue;
              }
            } catch {
              // fall through
            }
          }
          const setting = await provider.GetEntityObject<import('@memberjunction/core-entities').MJUserSettingEntity>(
            'MJ: User Settings',
            user,
          );
          if (!(await setting.Load(row.ID))) continue;
          // R2-H7: Positively verify loaded row owner, setting key, and parsed payload ownership BEFORE deleting!
          const loadedOwner = typeof setting.UserID === 'string' ? setting.UserID.trim() : '';
          if (!loadedOwner || !UUIDsEqual(loadedOwner, user.ID)) {
            continue;
          }
          const loadedSetting = (setting.Setting ?? '').trim();
          if (!loadedSetting || (loadedSetting !== basePrefix && !loadedSetting.startsWith(`${basePrefix}/g/`))) {
            continue;
          }
          if (!setting.Value || !setting.Value.trim()) {
            continue;
          }
          try {
            const reloadedParsed = JSON.parse(setting.Value) as Record<string, unknown>;
            const reloaded = this.parseVectorDeleteEntryObject(reloadedParsed, user.ID);
            if (!reloaded || reloaded.VectorID !== vectorIdLower) {
              continue;
            }
            const canRemoveReloaded = strictLess
              ? reloaded.Generation < thresholdGeneration
              : reloaded.Generation <= thresholdGeneration;
            if (!canRemoveReloaded) {
              continue;
            }
          } catch {
            // Unparseable payload cannot be positively verified as safe to delete — fail closed (R2-H7)
            continue;
          }
          if (typeof setting.Delete === 'function') {
            const deleted = await setting.Delete();
            if (deleted) continue;
          }
          setting.Value = '';
          await setting.Save();
        }
      } catch {
        // Fail closed: leave persisted rows intact on unexpected error (R2-H7).
      }
    });
  }

  private async upsertPendingContentItemRow(
    provider: IMetadataProvider,
    user: UserInfo,
    entry: InboxPendingContentItemDeleteEntry,
  ): Promise<{ Saved: boolean; ErrorMessage?: string }> {
    const settingKey = makePerEntrySettingKey(
      PCID_SETTING_PREFIX,
      `${entry.MessageID.toLowerCase()}|${entry.ContentItemID.trim().toLowerCase()}`,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Setting?: string | null }>(
          {
            EntityName: 'MJ: User Settings',
            ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
            Fields: ['ID', 'Setting'],
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success) {
          return { Saved: false, ErrorMessage: res.ErrorMessage || `Failed querying setting '${settingKey}'.` };
        }
        const existingId = res.Results?.find((r) => !r.Setting || r.Setting.trim() === settingKey)?.ID ?? null;
        const setting = await provider.GetEntityObject<import('@memberjunction/core-entities').MJUserSettingEntity>(
          'MJ: User Settings',
          user,
        );
        if (existingId) {
          if (!(await setting.Load(existingId))) {
            return { Saved: false, ErrorMessage: `Failed loading setting '${existingId}'.` };
          }
        } else {
          setting.UserID = user.ID;
          setting.Setting = settingKey;
        }
        setting.Value = JSON.stringify(entry);
        const saved = await setting.Save();
        if (saved) return { Saved: true };
        if (attempt === 0) continue;
        return {
          Saved: false,
          ErrorMessage: setting.LatestResult?.CompleteMessage || `Failed saving setting '${settingKey}'.`,
        };
      } catch (err: unknown) {
        if (attempt === 0) continue;
        return { Saved: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
      }
    }
    return { Saved: false, ErrorMessage: `Failed persisting setting '${settingKey}'.` };
  }

  private async deletePendingContentItemRow(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    contentItemId: string,
  ): Promise<void> {
    if (!provider.EntityByName('MJ: User Settings')) return;
    const settingKey = makePerEntrySettingKey(
      PCID_SETTING_PREFIX,
      `${messageId.trim().toLowerCase()}|${contentItemId.trim().toLowerCase()}`,
    );
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string; Setting?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
          Fields: ['ID', 'Setting'],
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      );
      if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
      const matchedRow = res.Results.find((r) => !r.Setting || r.Setting.trim() === settingKey);
      if (!matchedRow?.ID) return;
      const setting = await provider.GetEntityObject<import('@memberjunction/core-entities').MJUserSettingEntity>(
        'MJ: User Settings',
        user,
      );
      if (!(await setting.Load(matchedRow.ID))) return;
      if (typeof setting.Delete === 'function') {
        const deleted = await setting.Delete();
        if (deleted) return;
      }
      setting.Value = '';
      await setting.Save();
    } catch {
      // Preserve row on error.
    }
  }

  private async pruneLegacyOutboxEntriesIfOlder(
    provider: IMetadataProvider,
    user: UserInfo,
    targetVidsLower: ReadonlySet<string>,
    defaultThresholdGen: number,
    strictLess: boolean,
    perVidThreshold?: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (!provider.EntityByName('MJ: User Settings') || targetVidsLower.size === 0) return;
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string; Value?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${LEGACY_OUTBOX_SETTING}'`,
          Fields: ['ID', 'Value'],
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      );
      if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
      const row = res.Results[0]!;
      if (!row.Value || !row.Value.trim()) return;
      const parsed: unknown = JSON.parse(row.Value);
      if (!Array.isArray(parsed)) return;
      const remaining: InboxPendingVectorDeleteEntry[] = [];
      let changed = false;
      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const entry = this.parseVectorDeleteEntryObject(item as Record<string, unknown>, user.ID);
        if (!entry) continue;
        const vidLower = entry.VectorID.toLowerCase();
        if (targetVidsLower.has(vidLower)) {
          const threshold = perVidThreshold?.get(vidLower) ?? defaultThresholdGen;
          const canRemove = strictLess ? entry.Generation < threshold : entry.Generation <= threshold;
          if (canRemove) {
            changed = true;
            continue;
          }
        }
        remaining.push(entry);
      }
      if (!changed) return;
      const setting = await provider.GetEntityObject<import('@memberjunction/core-entities').MJUserSettingEntity>(
        'MJ: User Settings',
        user,
      );
      if (!(await setting.Load(row.ID))) return;
      if (remaining.length === 0 && typeof setting.Delete === 'function') {
        const deleted = await setting.Delete();
        if (deleted) return;
      }
      setting.Value = JSON.stringify(remaining);
      await setting.Save();
    } catch {
      // Fail closed: never drop legacy entries on read failure.
    }
  }

  private async deleteRecordsSingleAttempt(
    vectorDb: VectorDBBase,
    recordIds: ReadonlyArray<string>,
    indexNameOverride?: string | null,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (recordIds.length === 0) return { Success: true };
    const records: VectorRecord[] = recordIds.map((id) => ({ id, values: [] }));
    const effectiveIndexName = indexNameOverride?.trim() || this.indexName;
    try {
      const res = await vectorDb.DeleteRecords(records, effectiveIndexName);
      if (res.success) return { Success: true };
      return { Success: false, ErrorMessage: res.message || 'Vector DB DeleteRecords returned success=false' };
    } catch (err: unknown) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public get IsConfigured(): boolean {
    return Boolean(isVectorDbReadableAndWritableForInbox(this.vectorDb) && this.embedder);
  }

  /**
   * Lazily initializes a concrete production `VectorDBBase` + `BaseEmbeddings` runner from active
   * `MJ: Vector Databases` and `MJ: AI Models` metadata when not explicitly configured (R1-H14, R2-H4).
   * Retryable on transient failures, coalesces concurrent calls, and memoizes incompatible-only
   * discovery briefly to avoid repeated metadata queries on every sync.
   */
  public async EnsureAutoConfigured(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
  ): Promise<boolean> {
    if (this.IsConfigured) {
      return true;
    }
    if (!provider || !user) {
      return false;
    }
    if (
      this.lastVectorDbDiscoveryFoundOnlyIncompatible &&
      this.negativeAutoConfigProvider === provider &&
      Date.now() < this.negativeAutoConfigUntilMs
    ) {
      return false;
    }
    if (this.inFlightAutoConfig) {
      return this.inFlightAutoConfig;
    }
    const run = this.performAutoConfigure(provider, user)
      .then((ok) => {
        if (!ok && this.lastVectorDbDiscoveryFoundOnlyIncompatible) {
          this.negativeAutoConfigProvider = provider;
          this.negativeAutoConfigUntilMs = Date.now() + NEGATIVE_AUTO_CONFIG_TTL_MS;
        }
        return ok;
      })
      .finally(() => {
        if (this.inFlightAutoConfig === run) {
          this.inFlightAutoConfig = null;
        }
      });
    this.inFlightAutoConfig = run;
    return run;
  }

  private async performAutoConfigure(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<boolean> {
    try {
      const hasVectorDbEntity = Boolean(provider.EntityByName('MJ: Vector Databases'));
      const hasAiModelsEntity = Boolean(provider.EntityByName('MJ: AI Models'));
      if (!hasVectorDbEntity || !hasAiModelsEntity) {
        return false;
      }
      const configUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
      const rv = RunView.FromMetadataProvider(provider);
      const [resolvedVdb, modelRes] = await Promise.all([
        this.resolveVectorDatabaseFromMetadata(provider, user),
        rv.RunView<{ ID: string; Name: string; DriverClass: string; APIName: string; AIModelType: string }>(
          {
            EntityName: 'MJ: AI Models',
            ExtraFilter: "IsActive = 1 AND AIModelType = 'Embeddings'",
            Fields: ['ID', 'Name', 'DriverClass', 'APIName', 'AIModelType'],
            MaxRows: 25,
            ResultType: 'simple',
          },
          configUser,
        ),
      ]);
      const rawModels = modelRes.Success && Array.isArray(modelRes.Results) ? modelRes.Results : [];
      if (!resolvedVdb || rawModels.length === 0) {
        return false;
      }

      const prefEmbedClass = (process.env['MJ_INBOX_EMBEDDER_CLASS_KEY'] ?? '').trim().toLowerCase();
      const modelRows = [...rawModels].sort((a, b) => {
        const score = (m: { DriverClass?: string }): number => {
          const dc = (m.DriverClass ?? '').trim().toLowerCase();
          if (prefEmbedClass && dc === prefEmbedClass) return 0;
          if (dc && (GetAIAPIKey(m.DriverClass ?? '') ?? '').trim().length > 0) return 1;
          if (dc.includes('local')) return 2;
          return 3;
        };
        return score(a) - score(b);
      });

      const embedderFactory = getRegisteredDefaultEmbedderFactory();
      let resolvedEmbedder: InboxEmbeddingRunner | null = null;
      for (const modelRow of modelRows) {
        if (!modelRow.DriverClass) continue;
        resolvedEmbedder = await embedderFactory(provider, user, modelRow);
        if (resolvedEmbedder) {
          break;
        }
      }
      if (!resolvedEmbedder) {
        return false;
      }

      let discoveredSourceId: string | null = this.contentSourceId;
      if (!discoveredSourceId && provider.EntityByName('MJ: Content Sources')) {
        const srcRes = await rv.RunView<{ ID: string; Name: string; RedactionModeID?: string | null; RedactionMode?: string | null }>(
          {
            EntityName: 'MJ: Content Sources',
            ExtraFilter: "LOWER(Name) LIKE '%inbox%' AND RedactionModeID IS NOT NULL",
            Fields: ['ID', 'Name', 'RedactionModeID', 'RedactionMode'],
            MaxRows: 5,
            ResultType: 'simple',
          },
          configUser,
        );
        if (srcRes.Success && Array.isArray(srcRes.Results)) {
          const validSrc = srcRes.Results.find(
            (r) => r.ID && r.RedactionModeID && (r.RedactionMode ?? '').trim().toLowerCase() !== 'off',
          );
          if (validSrc) {
            discoveredSourceId = validSrc.ID;
          }
        }
      }

      this.Configure({
        VectorDB: resolvedVdb.VectorDB,
        Embedder: resolvedEmbedder,
        ContentSourceID: discoveredSourceId,
        VectorDatabaseID: resolvedVdb.VectorDatabaseID || null,
        VectorDatabaseClassKey: resolvedVdb.ClassKey || null,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Indexes a single quote-stripped, PII-scrubbed Inbox message into the configured vector DB
   * with strictly zero-prose routing metadata (`EntityName`, `RecordID`, `ThreadID`, `AccountID`,
   * `OwnerUserID`, `ReceivedAtMs`).
   */
  private async isBlockedByNoCachePolicy(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
    accountId: string | null | undefined,
    explicitPolicy?: InboxCachePolicy,
    verifiedScope?: VerifiedInboxCachePolicyScope,
  ): Promise<boolean> {
    // Explicit NoCache always short-circuits to deny; an affirmative EncryptedBodyCache string
    // supplied by a caller is NEVER trusted without provider-verified account resolution (H7).
    if (explicitPolicy !== undefined && IsInboxNoCachePolicy(explicitPolicy)) {
      return true;
    }
    if (!provider || !user || !accountId) {
      return true;
    }
    if (verifiedScope) {
      const entry = verifiedIndexingPolicyScopes.get(verifiedScope);
      if (
        entry &&
        entry.Provider === provider &&
        UUIDsEqual(entry.UserID, user.ID) &&
        entry.Policies.Has(accountId)
      ) {
        return IsInboxNoCachePolicy(entry.Policies.Get(accountId));
      }
    }
    const resolved = await ResolveAccountEffectiveCachePolicy(provider, user, accountId);
    return IsInboxNoCachePolicy(resolved);
  }

  public async IndexMessage(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
    message: {
      ID: string;
      ThreadID: string;
      AccountID: string;
      OwnerUserID: string;
      Subject?: string | null;
      BodyPlainText?: string | null;
      ReceivedAt?: Date | string | null;
      SentAt?: Date | string | null;
      /** Server-enforced TrustState; Untrusted and Quarantined messages are NEVER embedded/indexed. */
      TrustState?: string | null;
    },
    options?: {
      RedactionModeID?: string | null;
      Profile?: PIIPolicyProfile;
      CachePolicy?: InboxCachePolicy;
      VerifiedPolicyScope?: VerifiedInboxCachePolicyScope;
    },
  ): Promise<{
    Indexed: boolean;
    RedactionModeID: string;
    RedactionCount: number;
    VectorID?: string;
    VectorIDs?: string[];
    Generation?: number;
    VectorDatabaseID?: string | null;
    VectorDatabaseClassKey?: string | null;
    IndexName?: string | null;
  }> {
    // Snapshot backing-store driver + identity at operation entry BEFORE the first await so mid-flight
    // Configure() swaps can NEVER redirect or mix store identities for an in-flight indexing call!
    const snapVectorDb = this.vectorDb;
    // Security invariant: NEVER embed or vector-index Untrusted or Quarantined messages until
    // explicitly released/trusted by the human owner (eliminates vector-search prose side door).
    const trustLower = message.TrustState?.trim().toLowerCase() ?? '';
    if (trustLower === 'untrusted' || trustLower === 'quarantined') {
      return { Indexed: false, RedactionModeID: 'Off', RedactionCount: 0 };
    }
    const snapEmbedder = this.embedder;
    const snapVdbId = this.vectorDatabaseId;
    const snapVdbClassKey = this.vectorDatabaseClassKey;
    const snapIndexName = this.indexName;

    if (
      await this.isBlockedByNoCachePolicy(
        provider,
        user,
        message.AccountID,
        options?.CachePolicy,
        options?.VerifiedPolicyScope,
      )
    ) {
      return { Indexed: false, RedactionModeID: 'NoCacheBlocked', RedactionCount: 0 };
    }

    const policy = await ResolveInboxRedactionPolicy(
      provider,
      user,
      options?.RedactionModeID,
      options?.Profile ?? 'StructuredPII',
    );
    const prepared = await PrepareInboxMessageTextForEmbedding(
      message.Subject,
      message.BodyPlainText,
      policy,
    );
    if (!prepared.ScrubbedText) {
      return { Indexed: false, RedactionModeID: policy.RedactionModeID, RedactionCount: prepared.RedactionCount };
    }
    const opVectorDb = this.prepareVectorDbForOperation(snapVectorDb, snapVdbClassKey, provider);
    if (!opVectorDb || !snapEmbedder) {
      return { Indexed: false, RedactionModeID: policy.RedactionModeID, RedactionCount: prepared.RedactionCount };
    }

    const values = await snapEmbedder(prepared.ScrubbedText);
    const tsRaw = message.ReceivedAt ?? message.SentAt ?? new Date();
    const receivedAtMs = tsRaw instanceof Date ? tsRaw.getTime() : Date.parse(String(tsRaw)) || Date.now();

    const metadata: InboxVectorRoutingMetadata = {
      EntityName: 'MJ: Inbox Messages',
      RecordID: message.ID.trim().toLowerCase(),
      ThreadID: message.ThreadID.trim().toLowerCase(),
      AccountID: message.AccountID.trim().toLowerCase(),
      OwnerUserID: message.OwnerUserID.trim().toLowerCase(),
      ReceivedAtMs: receivedAtMs,
    };

    // R3-C1: Fresh cryptographic version token per index/restore guarantees a stale concurrent
    // delete retry targeting an older physical vector ID can NEVER delete this newly restored vector!
    const versionToken = GenerateInboxVectorVersionToken(snapVdbId, snapVdbClassKey, snapIndexName);
    const vectorId = FormatInboxMessageVectorID(message.ID, versionToken);
    const record: VectorRecord = {
      id: vectorId,
      values,
      metadata,
    };

    const upsertRes: BaseResponse = await opVectorDb.CreateRecords([record], snapIndexName);
    if (!upsertRes.success) {
      throw new Error(`Failed indexing Inbox message vector '${vectorId}': ${upsertRes.message || 'upsert failed'}`);
    }

    const threadKey = message.ThreadID.trim().toLowerCase();
    const set = this.vectorIdsByThread.get(threadKey) ?? new Set<string>();
    set.add(vectorId);
    this.vectorIdsByThread.set(threadKey, set);
    const msgKey = message.ID.trim().toLowerCase();
    const msgSet = this.vectorIdsByMessage.get(msgKey) ?? new Set<string>();
    msgSet.add(vectorId);
    this.vectorIdsByMessage.set(msgKey, msgSet);
    if (snapVdbId || snapVdbClassKey || snapIndexName) {
      this.vectorDatabaseByVectorId.set(vectorId.toLowerCase(), {
        VectorDatabaseID: snapVdbId,
        ClassKey: snapVdbClassKey,
        IndexName: snapIndexName,
      });
    }
    const gen = await this.markVectorsActiveAndSupersedeDeletes([vectorId], message.OwnerUserID || user?.ID, provider, user);

    return {
      Indexed: true,
      RedactionModeID: policy.RedactionModeID,
      RedactionCount: prepared.RedactionCount,
      VectorID: vectorId,
      VectorIDs: [vectorId],
      Generation: gen,
      VectorDatabaseID: snapVdbId,
      VectorDatabaseClassKey: snapVdbClassKey,
      IndexName: snapIndexName,
    };
  }

  /**
   * Routes an Inbox attachment through the real multi-segment `ContentPipeline` lifecycle (R2-H5):
   * 1. Resolves active non-`'Off'` PII `RedactionModeID` and scrubs PII (`ScrubPIIStage`).
   * 2. Splits full scrubbed text into multiple bounded segments (`SegmentStage` / `@memberjunction/ai-segmentation`).
   * 3. When a push `MJ: Content Sources` record is configured, pushes scrubbed text through
   *    `ContentUploadIngestor.IngestText` (running full `Segment -> Tag -> Embed -> Graph` pipeline)
   *    and records the durable `ContentItemID` for `DeleteStage` + `GraphEvidenceRetractor`.
   * 4. Embeds and upserts EVERY segment into the pre-filtered vector store with zero-prose routing
   *    metadata (`EntityName = 'MJ: Inbox Message Attachments'`) and returns durable `VectorIDs`.
   */
  public async IndexAttachment(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
    input: {
      AttachmentID: string;
      MessageID: string;
      ThreadID: string;
      AccountID: string;
      OwnerUserID: string;
      FileName: string;
      MimeType?: string | null;
      ExtractedText: string;
      ContentSourceID?: string | null;
      RedactionModeID?: string | null;
      Profile?: PIIPolicyProfile;
      /** Optional pre-resolved effective cache policy for fail-closed NoCache enforcement (deny short-circuit only). */
      CachePolicy?: InboxCachePolicy;
      /** Optional unforgeable provider-bound cache-policy scope minted by ResolveVerifiedInboxCachePoliciesForIndexing. */
      VerifiedPolicyScope?: VerifiedInboxCachePolicyScope;
      /** Invoked immediately after ContentPipeline creates ContentItemID, BEFORE fallible embedding (R2-H7). */
      OnContentItemCreated?: (contentItemId: string) => void;
    },
  ): Promise<{
    Indexed: boolean;
    RedactionModeID: string;
    RedactionCount: number;
    SegmentCount: number;
    VectorIDs: string[];
    ContentItemID?: string | null;
    Generation?: number;
    VectorDatabaseID?: string | null;
    VectorDatabaseClassKey?: string | null;
    IndexName?: string | null;
    PipelineConfig: InboxAttachmentContentPipelineConfig;
  }> {
    // Snapshot backing-store driver + identity at operation entry BEFORE the first await so mid-flight
    // Configure() swaps can NEVER redirect or mix store identities for an in-flight attachment indexing call!
    const snapVectorDb = this.vectorDb;
    const snapEmbedder = this.embedder;
    const snapVdbId = this.vectorDatabaseId;
    const snapVdbClassKey = this.vectorDatabaseClassKey;
    const snapIndexName = this.indexName;

    if (
      await this.isBlockedByNoCachePolicy(
        provider,
        user,
        input.AccountID,
        input.CachePolicy,
        input.VerifiedPolicyScope,
      )
    ) {
      return {
        Indexed: false,
        RedactionModeID: 'NoCacheBlocked',
        RedactionCount: 0,
        SegmentCount: 0,
        VectorIDs: [],
        ContentItemID: null,
        PipelineConfig: {
          RedactionModeID: 'NoCacheBlocked',
          RedactionModeName: 'NoCacheBlocked',
          OperatorMode: 'replace',
          Profile: input.Profile ?? 'StructuredPII',
          Stages: ['ScrubPIIStage', 'SegmentStage', 'EmbedStage', 'GraphStage'],
          DeleteStages: ['DeleteStage', 'GraphEvidenceRetractor'],
          OwnerUserID: input.OwnerUserID,
          AccountID: input.AccountID,
          ThreadID: input.ThreadID,
          MessageID: input.MessageID,
          AttachmentID: input.AttachmentID,
        },
      };
    }

    const pipelineConfig = await BuildInboxAttachmentContentPipelineConfig(provider, user, {
      OwnerUserID: input.OwnerUserID,
      AccountID: input.AccountID,
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
      AttachmentID: input.AttachmentID,
      RedactionModeID: input.RedactionModeID,
      Profile: input.Profile ?? 'StructuredPII',
    });
    const policy: ResolvedInboxRedactionPolicy = {
      RedactionModeID: pipelineConfig.RedactionModeID,
      RedactionModeName: pipelineConfig.RedactionModeName,
      OperatorMode: pipelineConfig.OperatorMode,
      Profile: pipelineConfig.Profile,
    };

    // Preserve full attachment length through ScrubPII before multi-segment chunking (R2-H5).
    const prepared = await PrepareInboxMessageTextForEmbedding(
      input.FileName,
      input.ExtractedText,
      policy,
      { PreserveFullLength: true },
    );
    if (!prepared.ScrubbedText) {
      return {
        Indexed: false,
        RedactionModeID: policy.RedactionModeID,
        RedactionCount: prepared.RedactionCount,
        SegmentCount: 0,
        VectorIDs: [],
        ContentItemID: null,
        PipelineConfig: pipelineConfig,
      };
    }

    const segments = await SegmentInboxAttachmentText(prepared.ScrubbedText, input.FileName);
    if (segments.length === 0) {
      return {
        Indexed: false,
        RedactionModeID: policy.RedactionModeID,
        RedactionCount: prepared.RedactionCount,
        SegmentCount: 0,
        VectorIDs: [],
        ContentItemID: null,
        PipelineConfig: pipelineConfig,
      };
    }

    // MANDATORY ContentPipeline ingestion: attachment indexing MUST execute through an authorized
    // ContentSource bound to an active non-Off PII RedactionModeID (NEVER fall back to independent embedding, R2-H5).
    const effectiveSourceId = input.ContentSourceID?.trim() || this.contentSourceId;
    if (!effectiveSourceId) {
      throw new Error(
        'Inbox attachment indexing requires an explicitly configured ContentSourceID bound to an active non-Off RedactionModeID (R2-H5).',
      );
    }
    if (!provider || !user || !provider.EntityByName('MJ: Content Sources') || !provider.EntityByName('MJ: Content Items')) {
      throw new Error(
        'Inbox attachment indexing requires MJ: Content Sources and MJ: Content Items metadata and an authenticated caller (R2-H5).',
      );
    }
    const rvSrc = RunView.FromMetadataProvider(provider);
    const srcCheck = await rvSrc.RunView<{ ID: string; RedactionModeID?: string | null; RedactionMode?: string | null }>(
      {
        EntityName: 'MJ: Content Sources',
        ExtraFilter: `ID = '${EscapeSQLString(effectiveSourceId)}'`,
        Fields: ['ID', 'RedactionModeID', 'RedactionMode'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    const srcRow = srcCheck.Success ? srcCheck.Results?.[0] : null;
    if (!srcRow) {
      throw new Error(
        `Configured Inbox attachment ContentSource '${effectiveSourceId}' is unavailable or unauthorized for caller; refusing unverified indexing (R2-H5).`,
      );
    }
    const srcRedactionId = srcRow.RedactionModeID?.trim() ?? '';
    const srcRedactionName = srcRow.RedactionMode?.trim().toLowerCase() ?? '';
    if (!srcRedactionId || srcRedactionName === 'off') {
      throw new Error(
        `Configured Inbox attachment ContentSource '${effectiveSourceId}' lacks an active non-Off RedactionModeID; refusing unredacted pipeline ingestion (R2-H5).`,
      );
    }
    await ResolveInboxRedactionPolicy(provider, user, srcRedactionId);

    // Caller authorization on MJ: Content Sources + active non-Off RedactionModeID is verified above;
    // execute ContentPipeline storage writes under system user so regular UI-role callers (CanRead-only on MJ: Content Items) succeed.
    const pipelineUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const ingestor = new ContentUploadIngestor();
    const ingestRes = await ingestor.IngestText({
      ContentSourceID: effectiveSourceId,
      Origin: { EntityName: 'MJ: Inbox Messages', RecordID: input.MessageID },
      Name: `${input.FileName} (${input.AttachmentID})`,
      Description: `Inbox attachment for message ${input.MessageID}`,
      Text: prepared.ScrubbedText,
      RunNow: true,
      ContextUser: pipelineUser,
      Provider: provider,
    });
    if (!ingestRes?.ContentItemID) {
      throw new Error(
        `ContentPipeline ingestion for Inbox attachment '${input.AttachmentID}' returned no ContentItemID; refusing unbacked vector indexing (R2-H5).`,
      );
    }
    const contentItemId: string = ingestRes.ContentItemID;
    const msgKey = input.MessageID.trim().toLowerCase();
    const itemSet = this.contentItemIdsByMessage.get(msgKey) ?? new Set<string>();
    if (ingestRes.ReplacedContentItemID) {
      itemSet.delete(ingestRes.ReplacedContentItemID);
    }
    itemSet.add(contentItemId);
    this.contentItemIdsByMessage.set(msgKey, itemSet);
    input.OnContentItemCreated?.(contentItemId);

    const opVectorDb = this.prepareVectorDbForOperation(snapVectorDb, snapVdbClassKey, provider);
    if (!opVectorDb || !snapEmbedder || !isVectorDbReadableAndWritableForInbox(this.vectorDb) || !this.embedder) {
      return {
        Indexed: Boolean(contentItemId),
        RedactionModeID: policy.RedactionModeID,
        RedactionCount: prepared.RedactionCount,
        SegmentCount: segments.length,
        VectorIDs: [],
        ContentItemID: contentItemId,
        PipelineConfig: pipelineConfig,
      };
    }

    const nowMs = Date.now();
    const attVersionToken = GenerateInboxVectorVersionToken(snapVdbId, snapVdbClassKey, snapIndexName);
    const records: VectorRecord[] = [];
    const vectorIds: string[] = [];
    for (let idx = 0; idx < segments.length; idx++) {
      const segmentText = segments[idx]!;
      const values = await snapEmbedder(segmentText);
      const vectorId = FormatInboxAttachmentSegmentVectorID(input.MessageID, input.AttachmentID, idx, attVersionToken);
      const metadata: InboxVectorRoutingMetadata = {
        EntityName: 'MJ: Inbox Message Attachments',
        RecordID: input.MessageID.trim().toLowerCase(),
        ThreadID: input.ThreadID.trim().toLowerCase(),
        AccountID: input.AccountID.trim().toLowerCase(),
        OwnerUserID: input.OwnerUserID.trim().toLowerCase(),
        ReceivedAtMs: nowMs,
        AttachmentID: input.AttachmentID.trim().toLowerCase(),
        SegmentIndex: idx,
      };
      records.push({ id: vectorId, values, metadata });
      vectorIds.push(vectorId);
    }

    const upsertRes = await opVectorDb.CreateRecords(records, snapIndexName);
    if (!upsertRes.success) {
      throw new Error(
        `Failed indexing Inbox attachment '${input.AttachmentID}' (${records.length} segment(s)): ${upsertRes.message || 'upsert failed'}`,
      );
    }

    const threadKey = input.ThreadID.trim().toLowerCase();
    const set = this.vectorIdsByThread.get(threadKey) ?? new Set<string>();
    for (const vid of vectorIds) set.add(vid);
    this.vectorIdsByThread.set(threadKey, set);
    const attMsgSet = this.vectorIdsByMessage.get(msgKey) ?? new Set<string>();
    for (const vid of vectorIds) {
      attMsgSet.add(vid);
      if (snapVdbId || snapVdbClassKey || snapIndexName) {
        this.vectorDatabaseByVectorId.set(vid.toLowerCase(), {
          VectorDatabaseID: snapVdbId,
          ClassKey: snapVdbClassKey,
          IndexName: snapIndexName,
        });
      }
    }
    this.vectorIdsByMessage.set(msgKey, attMsgSet);
    const gen = await this.markVectorsActiveAndSupersedeDeletes(vectorIds, input.OwnerUserID || user?.ID, provider, user);
    this.invalidateDownstreamCaches(input.OwnerUserID);

    return {
      Indexed: true,
      RedactionModeID: policy.RedactionModeID,
      RedactionCount: prepared.RedactionCount,
      SegmentCount: segments.length,
      VectorIDs: vectorIds,
      ContentItemID: contentItemId,
      Generation: gen,
      VectorDatabaseID: snapVdbId,
      VectorDatabaseClassKey: snapVdbClassKey,
      IndexName: snapIndexName,
      PipelineConfig: pipelineConfig,
    };
  }

  /**
   * Executes mandatory native pre-filtered semantic search (`OwnerUserID` / `AccountID` pushed
   * into `QueryOptions.filter` BEFORE `topK`). Returns strictly routing IDs so the caller MUST
   * hydrate records through live RLS/FLS.
   */
  public async SearchPreFiltered(
    user: UserInfo,
    queryText: string,
    options: {
      PersonalAccountIDs: ReadonlyArray<string>;
      AuthorizedSharedAccountIDs: ReadonlyArray<string>;
      TopK?: number;
      Provider?: IMetadataProvider | null;
    },
  ): Promise<InboxSemanticSearchHit[]> {
    const trimmed = queryText?.trim() ?? '';
    const opVectorDb = this.prepareVectorDbForOperation(
      this.vectorDb,
      this.vectorDatabaseClassKey,
      options.Provider,
    );
    if (!trimmed || !opVectorDb || !this.embedder) {
      return [];
    }

    const nativeFilter = BuildInboxVectorPreFilter(
      user,
      options.PersonalAccountIDs,
      options.AuthorizedSharedAccountIDs,
    );
    if (!nativeFilter) {
      return [];
    }

    // Drain caller-scoped persisted/in-memory delete outbox on fresh or warm workers (R3-C1, R2-H7).
    await this.DrainPendingVectorDeletes(options.Provider ?? null, user);
    const callerPendingBucket = user.ID ? this.pendingDeletesByPrincipal.get(user.ID.trim().toLowerCase()) : undefined;
    const vector = await this.embedder(trimmed.slice(0, MAX_EMBED_CHARS));
    const queryOpts: QueryOptions = {
      id: this.indexName,
      vector,
      topK: Math.max(1, options.TopK ?? 20),
      includeMetadata: true,
      filter: nativeFilter,
    };

    const res = await opVectorDb.QueryIndex(queryOpts);
    if (!res.success || !res.data) {
      return [];
    }

    const matches = extractScoredMatches(res.data);
    const allowedAccounts = new Set<string>([
      ...options.PersonalAccountIDs.map((a) => a.trim().toLowerCase()),
      ...options.AuthorizedSharedAccountIDs.map((a) => a.trim().toLowerCase()),
    ]);
    const sharedAccountSet = new Set<string>(
      options.AuthorizedSharedAccountIDs.map((a) => a.trim().toLowerCase()),
    );
    const callerIdLower = user.ID?.trim().toLowerCase() ?? '';

    const hits: InboxSemanticSearchHit[] = [];
    for (const match of matches) {
      if (match.id && callerPendingBucket?.has(match.id.trim().toLowerCase())) continue;
      const meta = (match.metadata ?? {}) as Record<string, unknown>;
      const recordId = typeof meta['RecordID'] === 'string' ? meta['RecordID'].trim() : '';
      const threadId = typeof meta['ThreadID'] === 'string' ? meta['ThreadID'].trim() : '';
      const accountId = typeof meta['AccountID'] === 'string' ? meta['AccountID'].trim() : '';
      const ownerUserId = typeof meta['OwnerUserID'] === 'string' ? meta['OwnerUserID'].trim() : '';
      // Require explicit recognized EntityName — reject unknown or missing hit entity types (R2-H6).
      const rawEntity = typeof meta['EntityName'] === 'string' ? meta['EntityName'].trim() : '';
      if (rawEntity !== 'MJ: Inbox Messages' && rawEntity !== 'MJ: Inbox Message Attachments') {
        continue;
      }
      const entityName: 'MJ: Inbox Messages' | 'MJ: Inbox Message Attachments' = rawEntity;
      if (!recordId || !threadId || !accountId) continue;

      const acctLower = accountId.toLowerCase();
      if (!allowedAccounts.has(acctLower)) continue;
      if (!sharedAccountSet.has(acctLower) && ownerUserId.toLowerCase() !== callerIdLower) {
        continue;
      }

      let attachmentId: string | null =
        typeof meta['AttachmentID'] === 'string' && meta['AttachmentID'].trim()
          ? meta['AttachmentID'].trim().toLowerCase()
          : null;
      if (!attachmentId && entityName === 'MJ: Inbox Message Attachments') {
        const parsedAtt = ParseInboxAttachmentSegmentVectorID(match.id.trim());
        if (parsedAtt?.AttachmentID) {
          attachmentId = parsedAtt.AttachmentID;
        } else {
          const prefix = `inbox-att:${recordId.toLowerCase()}:`;
          const lowerId = match.id.trim().toLowerCase();
          if (lowerId.startsWith(prefix)) {
            attachmentId = lowerId.slice(prefix.length) || null;
          }
        }
      }
      const segmentIndex = typeof meta['SegmentIndex'] === 'number' ? meta['SegmentIndex'] : null;

      hits.push({
        VectorID: match.id,
        Score: match.score,
        EntityName: entityName,
        RecordID: recordId,
        ThreadID: threadId,
        AccountID: accountId,
        OwnerUserID: ownerUserId,
        ...(entityName === 'MJ: Inbox Message Attachments' ? { AttachmentID: attachmentId, SegmentIndex: segmentIndex } : {}),
      });
    }

    return hits;
  }

  /**
   * Self-contained durable Inbox vector & attachment deletion hook for a single message (R1-H17, R2-H7).
   * - Accepts durable `extraVectorIds` (persisted segment IDs from `MetadataJSON`) so fresh workers
   *   with empty in-memory state delete ALL message + attachment segment vectors!
   * - Attempts `EnsureAutoConfigured` independently if unconfigured; fails closed (`Success: false`)
   *   when vectors exist to delete on an unconfigured worker (NEVER falsely reports `Success: true`).
   * - Retracts associated `ContentPipeline` items + Graph evidence via `GraphEvidenceRetractor`.
   */
  private static isVectorIdAuthorizedForMessages(
    vectorId: string,
    allowedMessageIdsLower: ReadonlySet<string>,
  ): boolean {
    const lower = vectorId.trim().toLowerCase();
    const parsedMsg = ParseInboxMessageVectorID(lower);
    if (parsedMsg && allowedMessageIdsLower.has(parsedMsg.MessageID)) {
      return true;
    }
    for (const msgId of allowedMessageIdsLower) {
      if (lower.startsWith(`inbox-att:${msgId}:`)) {
        return true;
      }
    }
    return false;
  }

  private resolvePinnedStoreForDeletion(
    vidLower: string,
    explicitPinned?: InboxVectorDatabaseRef | null,
  ): { VectorDatabaseID: string | null; ClassKey: string | null; IndexName: string | null } {
    const pinned = explicitPinned ?? this.vectorDatabaseByVectorId.get(vidLower);
    if (pinned && (pinned.VectorDatabaseID || pinned.ClassKey || pinned.IndexName)) {
      return {
        VectorDatabaseID: pinned.VectorDatabaseID ?? null,
        ClassKey: pinned.ClassKey ?? null,
        IndexName: pinned.IndexName ?? null,
      };
    }
    const expectedFp = ExtractVectorStoreFingerprintFromVectorID(vidLower);
    const currentFp = ComputeVectorStoreFingerprint(this.vectorDatabaseId, this.vectorDatabaseClassKey, this.indexName);
    if (expectedFp && expectedFp !== currentFp) {
      // R7-H2: Never stamp a mismatched current store/index onto a vector created in another store/index!
      return { VectorDatabaseID: null, ClassKey: null, IndexName: null };
    }
    return {
      VectorDatabaseID: this.vectorDatabaseId ?? null,
      ClassKey: this.vectorDatabaseClassKey ?? null,
      IndexName: this.indexName ?? null,
    };
  }

  private async deleteGroupedByBackingStore(
    entries: ReadonlyArray<InboxPendingVectorDeleteEntry>,
    provider?: IMetadataProvider | null,
    user?: UserInfo | null,
  ): Promise<{ DeletedCount: number; FailedEntries: InboxPendingVectorDeleteEntry[]; Errors: string[] }> {
    if (entries.length === 0) return { DeletedCount: 0, FailedEntries: [], Errors: [] };
    const groups = new Map<
      string,
      {
        VectorDatabaseID: string | null;
        ClassKey: string | null;
        IndexName: string | null;
        ExpectedFingerprint: string | null;
        Entries: InboxPendingVectorDeleteEntry[];
      }
    >();
    for (const e of entries) {
      const dbId = e.VectorDatabaseID?.trim() || null;
      const ck = e.VectorDatabaseClassKey?.trim() || null;
      const idxName = e.IndexName?.trim() || null;
      const fp = ExtractVectorStoreFingerprintFromVectorID(e.VectorID);
      const gk = `${dbId?.toLowerCase() ?? ''}|${ck?.toLowerCase() ?? ''}|${idxName?.toLowerCase() ?? ''}|${fp ?? ''}`;
      const existing = groups.get(gk);
      if (existing) existing.Entries.push(e);
      else groups.set(gk, { VectorDatabaseID: dbId, ClassKey: ck, IndexName: idxName, ExpectedFingerprint: fp, Entries: [e] });
    }
    let deletedCount = 0;
    const failedEntries: InboxPendingVectorDeleteEntry[] = [];
    const errors: string[] = [];
    for (const group of groups.values()) {
      let targetDb: VectorDBBase | null = null;
      const effectiveGroupIdx = group.IndexName ?? this.indexName;
      const currentDbFpForGroupIdx = ComputeVectorStoreFingerprint(
        this.vectorDatabaseId,
        this.vectorDatabaseClassKey,
        effectiveGroupIdx,
      );
      const hasPinnedStore = Boolean(group.VectorDatabaseID || group.ClassKey || group.ExpectedFingerprint);
      const matchesCurrent =
        Boolean(this.vectorDb) &&
        (!group.VectorDatabaseID ||
          (this.vectorDatabaseId && UUIDsEqual(this.vectorDatabaseId, group.VectorDatabaseID))) &&
        (!group.ClassKey ||
          (this.vectorDatabaseClassKey &&
            this.vectorDatabaseClassKey.toLowerCase() === group.ClassKey.toLowerCase())) &&
        (!group.ExpectedFingerprint || currentDbFpForGroupIdx === group.ExpectedFingerprint);
      if (matchesCurrent) {
        targetDb = this.vectorDb;
      } else if (hasPinnedStore) {
        // M2: Legacy delete-queue entries pinned to a read-only or EntityDocumentID-keyed driver
        // (e.g. SimpleVectorServiceProvider prior to the capability gate) could never have accepted
        // Inbox vector upserts — recognize and drain them immediately instead of retrying forever.
        if (group.ClassKey) {
          try {
            const probeInstance = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(
              VectorDBBase,
              group.ClassKey,
              '',
            );
            if (probeInstance && !isVectorDbReadableAndWritableForInbox(probeInstance)) {
              deletedCount += group.Entries.length;
              continue;
            }
          } catch {
            // Driver requires an API key or isn't registered; continue with metadata resolution
          }
        }
        if (provider && user) {
          const resolved = await this.resolveVectorDatabaseFromMetadata(
            provider,
            user,
            group.VectorDatabaseID,
            group.ClassKey,
            group.ExpectedFingerprint,
            effectiveGroupIdx,
          );
          if (
            resolved &&
            (!group.VectorDatabaseID || UUIDsEqual(resolved.VectorDatabaseID, group.VectorDatabaseID)) &&
            (!group.ClassKey || resolved.ClassKey.toLowerCase() === group.ClassKey.toLowerCase()) &&
            (!group.ExpectedFingerprint ||
              ComputeVectorStoreFingerprint(resolved.VectorDatabaseID, resolved.ClassKey, effectiveGroupIdx) === group.ExpectedFingerprint)
          ) {
            targetDb = resolved.VectorDB;
          }
        }
        if (!targetDb) {
          // R7-H2: Original backing store/index unavailable — NEVER delete against a different store/index! Defer & queue!
          errors.push(
            `Original Vector DB (${group.VectorDatabaseID ?? group.ClassKey ?? `fp:${group.ExpectedFingerprint}`}) unavailable; deferred deletion to preserve cleanup integrity (R7-H2).`,
          );
          failedEntries.push(...group.Entries);
          continue;
        }
      } else {
        targetDb = this.vectorDb;
      }
      if (!targetDb) {
        errors.push('Vector DB unavailable; vector deletion queued for durable retry (R2-H7).');
        failedEntries.push(...group.Entries);
        continue;
      }
      // Read-only or EntityDocumentID-keyed drivers (e.g. SimpleVectorServiceProvider) could never
      // accept Inbox vector upserts; treat deletion as an immediate no-op so permanent poison rows
      // are never queued into MJ: User Settings.
      if (!isVectorDbReadableAndWritableForInbox(targetDb)) {
        deletedCount += group.Entries.length;
        continue;
      }
      const opTargetDb = this.prepareVectorDbForOperation(
        targetDb,
        group.ClassKey ?? this.vectorDatabaseClassKey,
        provider,
      );
      if (!opTargetDb) {
        errors.push('Colocated Vector DB host unavailable; vector deletion queued for durable retry (R2-H7).');
        failedEntries.push(...group.Entries);
        continue;
      }
      const outcome = await this.deleteRecordsSingleAttempt(
        opTargetDb,
        group.Entries.map((e) => e.VectorID),
        effectiveGroupIdx,
      );
      if (outcome.Success) {
        deletedCount += group.Entries.length;
      } else {
        errors.push(outcome.ErrorMessage ?? 'Vector DB delete failed.');
        failedEntries.push(...group.Entries);
      }
    }
    return { DeletedCount: deletedCount, FailedEntries: failedEntries, Errors: errors };
  }

  public async DeleteMessageVector(
    messageId: string,
    ownerUserId?: string | null,
    extraVectorOrAttachmentIds: ReadonlyArray<string> = [],
    options?: {
      Provider?: IMetadataProvider | null;
      User?: UserInfo | null;
      AccountID?: string;
      ContentItemIDs?: ReadonlyArray<string>;
      DeletionKind?: InboxVectorDeletionKind;
      VectorDatabaseByVectorId?: Record<string, InboxVectorDatabaseRef>;
      StrictCapturedVectorIDsOnly?: boolean;
      CapturedAtGeneration?: number;
    },
  ): Promise<{ Deleted: boolean; Success: boolean; ErrorMessage?: string }> {
    const cleanId = messageId?.trim();
    if (!cleanId) {
      return { Deleted: false, Success: true };
    }
    const cleanIdLower = cleanId.toLowerCase();
    // L3: Capture tracked-vector presence BEFORE the block below removes entries from vectorIdsByMessage!
    const hadExplicitOrTrackedVectors =
      extraVectorOrAttachmentIds.length > 0 ||
      Boolean(this.vectorIdsByMessage.get(cleanIdLower)?.size) ||
      Boolean(options?.VectorDatabaseByVectorId && Object.keys(options.VectorDatabaseByVectorId).length > 0);
    const allowedMessageIdsLower = new Set<string>([cleanIdLower]);
    const idSet = new Set<string>(options?.StrictCapturedVectorIDsOnly ? [] : [FormatInboxMessageVectorID(cleanId)]);
    if (!options?.StrictCapturedVectorIDsOnly) {
      const trackedMsgVids = this.vectorIdsByMessage.get(cleanIdLower);
      if (trackedMsgVids) {
        for (const vid of trackedMsgVids) {
          const vLow = vid.toLowerCase();
          if (
            options?.CapturedAtGeneration !== undefined &&
            (this.activeVectorGenerationById.get(vLow) ?? 0) > options.CapturedAtGeneration
          ) {
            continue;
          }
          idSet.add(vLow);
        }
        for (const vid of idSet) trackedMsgVids.delete(vid);
        if (trackedMsgVids.size === 0) this.vectorIdsByMessage.delete(cleanIdLower);
      }
    }
    for (const raw of extraVectorOrAttachmentIds) {
      const trimmed = raw?.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase().startsWith('inbox-msg:') || trimmed.toLowerCase().startsWith('inbox-att:')) {
        // Strictly reject vector IDs belonging to ANY other message/principal (R3-C1).
        if (InboxSemanticVectorService.isVectorIdAuthorizedForMessages(trimmed, allowedMessageIdsLower)) {
          idSet.add(trimmed.toLowerCase());
        }
      } else {
        idSet.add(FormatInboxAttachmentVectorID(cleanId, trimmed));
        idSet.add(FormatInboxAttachmentSegmentVectorID(cleanId, trimmed, 0));
      }
    }
    const idsToDelete = Array.from(idSet);
    for (const ids of this.vectorIdsByThread.values()) {
      for (const vid of idsToDelete) {
        ids.delete(vid);
      }
    }

    if (!this.vectorDb && options?.Provider && options?.User) {
      // Initialize VectorDB independently of embedding credentials for deletion (R2-H7).
      await this.EnsureVectorDbConfigured(options.Provider, options.User);
    }

    const msgKey = cleanIdLower;
    const contentItemIdSet = new Set<string>(options?.ContentItemIDs ?? []);
    const trackedItems = this.contentItemIdsByMessage.get(msgKey);
    if (trackedItems) {
      for (const cid of trackedItems) contentItemIdSet.add(cid);
      this.contentItemIdsByMessage.delete(msgKey);
    }
    const contentItemIds = Array.from(contentItemIdSet);

    // When the deployment only has read-only / incompatible Vector DBs (e.g. SimpleVectorServiceProvider)
    // and no persisted/tracked vector IDs exist for this message, Inbox could never have indexed it.
    // Skip queueing a synthetic unversioned delete entry so MJ: User Settings never accumulates poison rows.
    if (
      !this.vectorDb &&
      this.lastVectorDbDiscoveryFoundOnlyIncompatible &&
      !hadExplicitOrTrackedVectors &&
      contentItemIds.length === 0
    ) {
      this.invalidateDownstreamCaches(ownerUserId);
      return { Deleted: false, Success: true };
    }
    const effectiveOwner = options?.User?.ID?.trim() || ownerUserId?.trim() || '';
    const filteredIdsToDelete = idsToDelete.filter((vid) => {
      const vLow = vid.toLowerCase();
      if (
        options?.CapturedAtGeneration !== undefined &&
        (this.activeVectorGenerationById.get(vLow) ?? 0) > options.CapturedAtGeneration
      ) {
        return false;
      }
      return true;
    });
    const pinnedVdbMap: Record<string, InboxVectorDatabaseRef> = { ...(options?.VectorDatabaseByVectorId ?? {}) };
    if (options?.Provider && options?.User && options.Provider.EntityByName('MJ: Inbox Messages')) {
      const needsLookup = filteredIdsToDelete.some(
        (vid) => !pinnedVdbMap[vid.toLowerCase()] && !this.vectorDatabaseByVectorId.get(vid.toLowerCase()),
      );
      if (needsLookup) {
        try {
          const rvMeta = RunView.FromMetadataProvider(options.Provider);
          const metaRes = await rvMeta.RunView<{ MetadataJSON?: string | null }>(
            {
              EntityName: 'MJ: Inbox Messages',
              ExtraFilter: `ID = '${EscapeSQLString(cleanId)}'`,
              Fields: ['MetadataJSON'],
              MaxRows: 1,
              BypassCache: true,
              ResultType: 'simple',
            },
            options.User,
          );
          const mJson = metaRes.Success ? metaRes.Results?.[0]?.MetadataJSON : null;
          if (mJson) {
            for (const [k, v] of Object.entries(ExtractVectorDatabaseByVectorIdFromMetadata(mJson))) {
              if (!pinnedVdbMap[k]) pinnedVdbMap[k] = v;
            }
          }
        } catch {
          // Best-effort metadata lookup; versioned IDs also carry self-describing backing-store fingerprint!
        }
      }
    }
    const buildVectorEntries = (): InboxPendingVectorDeleteEntry[] =>
      filteredIdsToDelete.map((vid) => {
        const vLow = vid.toLowerCase();
        const resolvedStore = this.resolvePinnedStoreForDeletion(vLow, pinnedVdbMap[vLow]);
        return {
          VectorID: vLow,
          MessageID: cleanIdLower,
          AccountID: options?.AccountID ?? null,
          OwnerUserID: effectiveOwner,
          Generation: Math.max(this.activeVectorGenerationById.get(vLow) ?? 0, this.nextDurableGeneration()),
          VectorDatabaseID: resolvedStore.VectorDatabaseID,
          VectorDatabaseClassKey: resolvedStore.ClassKey,
          IndexName: resolvedStore.IndexName,
          ...(options?.DeletionKind ? { DeletionKind: options.DeletionKind } : {}),
          QueuedAt: new Date().toISOString(),
        };
      });

    const buildContentItemEntries = (): InboxPendingContentItemDeleteEntry[] =>
      contentItemIds.map((cid) => ({
        ContentItemID: cid,
        MessageID: cleanIdLower,
        AccountID: options?.AccountID ?? null,
        OwnerUserID: effectiveOwner,
        QueuedAt: new Date().toISOString(),
      }));

    const errors: string[] = [];
    let deleted = false;
    if (contentItemIds.length > 0 && options?.Provider && options?.User) {
      const retractErr = await this.retractAttachmentContentItems(
        options.Provider,
        options.User,
        contentItemIds,
        allowedMessageIdsLower,
      );
      if (retractErr) {
        errors.push(retractErr);
        const qCi = await this.enqueuePendingContentItemDeletes(buildContentItemEntries(), options.Provider, options.User);
        if (!qCi.Saved && qCi.ErrorMessage) errors.push(qCi.ErrorMessage);
      }
    }

    const vectorEntries = buildVectorEntries();
    if (vectorEntries.length > 0) {
      const delOutcome = await this.deleteGroupedByBackingStore(vectorEntries, options?.Provider, options?.User);
      if (delOutcome.DeletedCount > 0 && delOutcome.FailedEntries.length === 0) {
        deleted = true;
        await this.DrainPendingVectorDeletes(options?.Provider, options?.User);
      } else {
        // R7-H2: Never report Deleted: true when any targeted vector failed or was deferred for a different backing store!
        deleted = delOutcome.FailedEntries.length === 0 && delOutcome.DeletedCount > 0;
        if (delOutcome.FailedEntries.length > 0) {
          const qRes = await this.enqueuePendingVectorDeletes(delOutcome.FailedEntries, options?.Provider, options?.User);
          if (!qRes.Saved && qRes.ErrorMessage) errors.push(qRes.ErrorMessage);
        }
        errors.push(...delOutcome.Errors);
      }
    }

    this.invalidateDownstreamCaches(ownerUserId);
    return {
      Deleted: deleted,
      Success: errors.length === 0,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  /**
   * Self-contained durable Inbox vector deletion hook for an entire thread (R1-H17, R2-H7, R3-C1).
   */
  /**
   * Immediately deletes superseded obsolete vector IDs (e.g., extra attachment segments left over
   * when an attachment is re-indexed with shorter content, R2-H6), queuing them in the principal's
   * durable retry outbox if the vector store is unavailable.
   */
  public async DeleteSupersededVectorIds(
    provider: IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
    messageId: string,
    accountId: string | null | undefined,
    supersededVectorIds: ReadonlyArray<string>,
    options?: {
      DeletionKind?: InboxVectorDeletionKind;
      VectorDatabaseByVectorId?: Record<string, InboxVectorDatabaseRef>;
    },
  ): Promise<{ DeletedCount: number; Success: boolean; QueuedForRetry?: boolean; ErrorMessage?: string }> {
    const midLower = messageId?.trim().toLowerCase();
    const ownerId = user?.ID?.trim() || '';
    if (!midLower || supersededVectorIds.length === 0) {
      return { DeletedCount: 0, Success: true };
    }
    const validIds = Array.from(
      new Set(
        supersededVectorIds
          .map((v) => v.trim().toLowerCase())
          .filter((v) => v.length > 0 && InboxSemanticVectorService.isVectorIdAuthorizedForMessages(v, new Set([midLower]))),
      ),
    );
    if (validIds.length === 0) return { DeletedCount: 0, Success: true };
    if (!this.vectorDb && provider && user) {
      await this.EnsureVectorDbConfigured(provider, user);
    }
    const delGen = this.nextDurableGeneration();
    const pinnedVdbMap = options?.VectorDatabaseByVectorId ?? {};
    const entries: InboxPendingVectorDeleteEntry[] = validIds.map((vid) => {
      const resolvedStore = this.resolvePinnedStoreForDeletion(vid, pinnedVdbMap[vid]);
      return {
        VectorID: vid,
        MessageID: midLower,
        AccountID: accountId?.trim() || null,
        OwnerUserID: ownerId,
        Generation: Math.max(this.activeVectorGenerationById.get(vid) ?? 0, delGen),
        VectorDatabaseID: resolvedStore.VectorDatabaseID,
        VectorDatabaseClassKey: resolvedStore.ClassKey,
        IndexName: resolvedStore.IndexName,
        DeletionKind: options?.DeletionKind ?? 'Superseded',
        QueuedAt: new Date().toISOString(),
      };
    });
    const outcome = await this.deleteGroupedByBackingStore(entries, provider, user);
    if (outcome.FailedEntries.length > 0) {
      const qRes = await this.enqueuePendingVectorDeletes(outcome.FailedEntries, provider, user);
      const allErrors = [...outcome.Errors];
      if (!qRes.Saved) {
        allErrors.push(qRes.ErrorMessage || 'Failed persisting durable compensation retry entry (R8-H1).');
      }
      return {
        DeletedCount: outcome.DeletedCount,
        Success: false,
        QueuedForRetry: qRes.Saved && qRes.DurablyPersisted,
        ErrorMessage: allErrors.join('; '),
      };
    }
    return { DeletedCount: outcome.DeletedCount, Success: true, QueuedForRetry: true };
  }

  public async DeleteThreadVectors(
    threadId: string,
    messageIds: ReadonlyArray<string> = [],
    ownerUserId?: string | null,
    extraVectorIds: ReadonlyArray<string> = [],
    options?: {
      Provider?: IMetadataProvider | null;
      User?: UserInfo | null;
      AccountID?: string;
      ContentItemIDs?: ReadonlyArray<string>;
      ContentItemIDsByMessage?: Record<string, ReadonlyArray<string>>;
      DeletionKind?: InboxVectorDeletionKind;
      VectorDatabaseByVectorId?: Record<string, InboxVectorDatabaseRef>;
      StrictCapturedVectorIDsOnly?: boolean;
      CapturedAtGeneration?: number;
    },
  ): Promise<{ DeletedCount: number; Success: boolean; ErrorMessage?: string }> {
    const threadKey = threadId?.trim().toLowerCase();
    const idsToDelete = new Set<string>();
    const allowedMessageIdsLower = new Set<string>();
    const contentItemIdsByMsgLower = new Map<string, Set<string>>();
    const addMsgContentItems = (mid: string, items: ReadonlyArray<string> | ReadonlySet<string>): void => {
      const lower = mid.trim().toLowerCase();
      if (!lower) return;
      let set = contentItemIdsByMsgLower.get(lower);
      for (const cid of items) {
        const clean = cid?.trim();
        if (!clean) continue;
        if (!set) {
          set = new Set<string>();
          contentItemIdsByMsgLower.set(lower, set);
        }
        set.add(clean);
      }
    };
    const flatFallbackContentItems = new Set<string>();
    const strictCapturedOnly = Boolean(options?.StrictCapturedVectorIDsOnly);
    const capturedAtGen = options?.CapturedAtGeneration;
    for (const mid of messageIds) {
      if (mid && mid.trim()) {
        const lower = mid.trim().toLowerCase();
        allowedMessageIdsLower.add(lower);
        if (!strictCapturedOnly) {
          idsToDelete.add(FormatInboxMessageVectorID(mid));
          const trackedMsgVids = this.vectorIdsByMessage.get(lower);
          if (trackedMsgVids) {
            for (const vid of trackedMsgVids) {
              const vLow = vid.toLowerCase();
              if (capturedAtGen !== undefined && (this.activeVectorGenerationById.get(vLow) ?? 0) > capturedAtGen) {
                continue;
              }
              idsToDelete.add(vLow);
            }
            for (const vid of idsToDelete) trackedMsgVids.delete(vid);
            if (trackedMsgVids.size === 0) this.vectorIdsByMessage.delete(lower);
          }
        }
        const trackedItems = this.contentItemIdsByMessage.get(lower);
        if (trackedItems) {
          addMsgContentItems(lower, trackedItems);
          this.contentItemIdsByMessage.delete(lower);
        }
      }
    }
    if (options?.ContentItemIDsByMessage) {
      for (const [mid, cids] of Object.entries(options.ContentItemIDsByMessage)) {
        if (allowedMessageIdsLower.size === 0 || allowedMessageIdsLower.has(mid.trim().toLowerCase())) {
          addMsgContentItems(mid, cids);
        }
      }
    }
    for (const cid of options?.ContentItemIDs ?? []) {
      const clean = cid?.trim();
      if (!clean) continue;
      let alreadyMapped = false;
      for (const s of contentItemIdsByMsgLower.values()) {
        if (s.has(clean)) {
          alreadyMapped = true;
          break;
        }
      }
      if (!alreadyMapped) {
        if (allowedMessageIdsLower.size === 1) {
          addMsgContentItems(Array.from(allowedMessageIdsLower)[0]!, [clean]);
        } else {
          flatFallbackContentItems.add(clean);
        }
      }
    }
    // R3-C1: When StrictCapturedVectorIDsOnly is set (e.g. overlapping soft-delete vs restore),
    // NEVER sweep current vectorIdsByThread — it may already contain a newer restored versioned ID!
    if (threadKey && !strictCapturedOnly) {
      const tracked = this.vectorIdsByThread.get(threadKey);
      if (tracked) {
        for (const vid of tracked) {
          const vLow = vid.toLowerCase();
          if (capturedAtGen !== undefined && (this.activeVectorGenerationById.get(vLow) ?? 0) > capturedAtGen) {
            continue;
          }
          if (
            allowedMessageIdsLower.size === 0 ||
            InboxSemanticVectorService.isVectorIdAuthorizedForMessages(vLow, allowedMessageIdsLower)
          ) {
            idsToDelete.add(vLow);
          }
        }
        for (const vid of idsToDelete) tracked.delete(vid);
        if (tracked.size === 0) this.vectorIdsByThread.delete(threadKey);
      }
    }
    for (const vid of extraVectorIds) {
      if (!vid || !vid.trim()) continue;
      const vLow = vid.trim().toLowerCase();
      if (capturedAtGen !== undefined && (this.activeVectorGenerationById.get(vLow) ?? 0) > capturedAtGen) {
        continue;
      }
      // Strictly reject extraVectorIds that do not belong to an authorized messageId in this thread (R3-C1).
      if (
        allowedMessageIdsLower.size > 0 &&
        InboxSemanticVectorService.isVectorIdAuthorizedForMessages(vLow, allowedMessageIdsLower)
      ) {
        idsToDelete.add(vLow);
      }
    }
    // When strictCapturedOnly is enabled, prune ONLY the explicitly targeted IDs from in-memory maps
    // so newer restored versioned IDs remain tracked and untouched (R3-C1).
    if (strictCapturedOnly && idsToDelete.size > 0) {
      if (threadKey) {
        const trackedThread = this.vectorIdsByThread.get(threadKey);
        if (trackedThread) {
          for (const vid of idsToDelete) trackedThread.delete(vid);
          if (trackedThread.size === 0) this.vectorIdsByThread.delete(threadKey);
        }
      }
      for (const midLower of allowedMessageIdsLower) {
        const trackedMsg = this.vectorIdsByMessage.get(midLower);
        if (trackedMsg) {
          for (const vid of idsToDelete) trackedMsg.delete(vid);
          if (trackedMsg.size === 0) this.vectorIdsByMessage.delete(midLower);
        }
      }
    }

    if (!this.vectorDb && options?.Provider && options?.User) {
      await this.EnsureVectorDbConfigured(options.Provider, options.User);
    }

    const idList = Array.from(idsToDelete);
    const errors: string[] = [];
    let deletedCount = 0;
    const effectiveThreadOwner = options?.User?.ID?.trim() || ownerUserId?.trim() || '';
    const extractMsgIdFromVid = (vid: string): string => {
      const parsedMsg = ParseInboxMessageVectorID(vid);
      if (parsedMsg) return parsedMsg.MessageID;
      const lower = vid.trim().toLowerCase();
      if (lower.startsWith('inbox-att:')) return lower.slice('inbox-att:'.length).split(':')[0] ?? '';
      return '';
    };
    const deleteGen = this.nextDurableGeneration();
    const failedContentItemsByMsgLower = new Map<string, string[]>();

    // Retract per-message ContentItems strictly bound to each message's OWN MessageID (R2-H7)!
    if (options?.Provider && options?.User) {
      for (const [midLower, cidSet] of contentItemIdsByMsgLower.entries()) {
        const cids = Array.from(cidSet);
        if (cids.length === 0) continue;
        const retractErr = await this.retractAttachmentContentItems(
          options.Provider,
          options.User,
          cids,
          new Set([midLower]),
        );
        if (retractErr) {
          errors.push(retractErr);
          failedContentItemsByMsgLower.set(midLower, cids);
        }
      }
      if (flatFallbackContentItems.size > 0) {
        const flatList = Array.from(flatFallbackContentItems);
        const retractErr = await this.retractAttachmentContentItems(
          options.Provider,
          options.User,
          flatList,
          allowedMessageIdsLower,
        );
        if (retractErr) {
          errors.push(retractErr);
          // Resolve exact owning MessageID per ContentItem via ERD when flat fallback fails (never conflate onto msg 0!).
          const mappedFlat = await this.mapContentItemsToMessageIds(options.Provider, options.User, flatList, allowedMessageIdsLower);
          for (const [midLower, cids] of mappedFlat.entries()) {
            const existing = failedContentItemsByMsgLower.get(midLower) ?? [];
            failedContentItemsByMsgLower.set(midLower, Array.from(new Set([...existing, ...cids])));
          }
        }
      }
    }

    const pinnedVdbMap = options?.VectorDatabaseByVectorId ?? {};
    const buildPerMessageVectorEntries = (): InboxPendingVectorDeleteEntry[] => {
      const entries: InboxPendingVectorDeleteEntry[] = [];
      for (const vid of idList) {
        const vLow = vid.toLowerCase();
        if (capturedAtGen !== undefined && (this.activeVectorGenerationById.get(vLow) ?? 0) > capturedAtGen) {
          continue;
        }
        const mid = extractMsgIdFromVid(vLow);
        if (!mid) continue;
        const resolvedStore = this.resolvePinnedStoreForDeletion(vLow, pinnedVdbMap[vLow]);
        entries.push({
          VectorID: vLow,
          MessageID: mid,
          AccountID: options?.AccountID?.trim() || null,
          OwnerUserID: effectiveThreadOwner,
          Generation: Math.max(this.activeVectorGenerationById.get(vLow) ?? 0, deleteGen),
          VectorDatabaseID: resolvedStore.VectorDatabaseID,
          VectorDatabaseClassKey: resolvedStore.ClassKey,
          IndexName: resolvedStore.IndexName,
          ...(options?.DeletionKind ? { DeletionKind: options.DeletionKind } : {}),
          QueuedAt: new Date().toISOString(),
        });
      }
      return entries;
    };

    if (failedContentItemsByMsgLower.size > 0) {
      const ciEntries: InboxPendingContentItemDeleteEntry[] = [];
      for (const [mid, failedCids] of failedContentItemsByMsgLower.entries()) {
        for (const cid of failedCids) {
          ciEntries.push({
            ContentItemID: cid,
            MessageID: mid,
            AccountID: options?.AccountID?.trim() || null,
            OwnerUserID: effectiveThreadOwner,
            QueuedAt: new Date().toISOString(),
          });
        }
      }
      if (ciEntries.length > 0) {
        const qCi = await this.enqueuePendingContentItemDeletes(ciEntries, options?.Provider, options?.User);
        if (!qCi.Saved && qCi.ErrorMessage) errors.push(qCi.ErrorMessage);
      }
    }

    const vectorEntries = buildPerMessageVectorEntries();
    if (vectorEntries.length > 0) {
      const delOutcome = await this.deleteGroupedByBackingStore(vectorEntries, options?.Provider, options?.User);
      deletedCount = delOutcome.DeletedCount;
      if (delOutcome.FailedEntries.length > 0) {
        const qRes = await this.enqueuePendingVectorDeletes(delOutcome.FailedEntries, options?.Provider, options?.User);
        if (!qRes.Saved && qRes.ErrorMessage) errors.push(qRes.ErrorMessage);
      }
      errors.push(...delOutcome.Errors);
    }

    if (ownerUserId) {
      this.InvalidateUserRevocationCaches(ownerUserId);
    }

    return {
      DeletedCount: deletedCount,
      Success: errors.length === 0,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  private async verifyContentItemOwnershipForMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    contentItemIds: ReadonlyArray<string>,
    allowedMessageIdsLower: ReadonlySet<string>,
  ): Promise<{ VerifiedIDs: string[]; VerificationFailed: boolean; ErrorMessage?: string }> {
    if (contentItemIds.length === 0 || allowedMessageIdsLower.size === 0) {
      return { VerifiedIDs: [], VerificationFailed: false };
    }
    const messagesEntity = provider.EntityByName('MJ: Inbox Messages');
    const itemsEntity = provider.EntityByName('MJ: Content Items');
    const erdEntity = provider.EntityByName('MJ: Entity Record Documents');
    if (!messagesEntity || !itemsEntity || !erdEntity) {
      return {
        VerifiedIDs: [],
        VerificationFailed: true,
        ErrorMessage: 'ContentItem ownership metadata unavailable; deferring retraction (R2-H7).',
      };
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const idList = contentItemIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const itemRes = await rv.RunView<{ ID: string; EntityRecordDocumentID?: string | null }>(
        {
          EntityName: 'MJ: Content Items',
          ExtraFilter: `ID IN (${idList})`,
          Fields: ['ID', 'EntityRecordDocumentID'],
          ResultType: 'simple',
        },
        user,
      );
      if (!itemRes.Success || !Array.isArray(itemRes.Results)) {
        return {
          VerifiedIDs: [],
          VerificationFailed: true,
          ErrorMessage: itemRes.ErrorMessage || 'Failed querying MJ: Content Items for ownership verification (R2-H7).',
        };
      }
      if (itemRes.Results.length === 0) {
        return { VerifiedIDs: [], VerificationFailed: false };
      }
      const erdIds = Array.from(
        new Set(
          itemRes.Results
            .map((r) => (typeof r.EntityRecordDocumentID === 'string' ? r.EntityRecordDocumentID.trim() : ''))
            .filter((id) => id.length > 0),
        ),
      );
      if (erdIds.length === 0) return { VerifiedIDs: [], VerificationFailed: false };
      const erdList = erdIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const erdRes = await rv.RunView<{ ID: string; EntityID?: string | null; RecordID?: string | null }>(
        {
          EntityName: 'MJ: Entity Record Documents',
          ExtraFilter: `ID IN (${erdList})`,
          Fields: ['ID', 'EntityID', 'RecordID'],
          ResultType: 'simple',
        },
        user,
      );
      if (!erdRes.Success || !Array.isArray(erdRes.Results)) {
        return {
          VerifiedIDs: [],
          VerificationFailed: true,
          ErrorMessage: erdRes.ErrorMessage || 'Failed querying MJ: Entity Record Documents for ownership verification (R2-H7).',
        };
      }
      const allowedErdIds = new Set<string>();
      for (const erd of erdRes.Results) {
        if (!erd.EntityID || !UUIDsEqual(erd.EntityID, messagesEntity.ID)) continue;
        const rawRec = (erd.RecordID ?? '').trim().toLowerCase();
        const bareRec = rawRec.startsWith('id|') ? rawRec.slice(3) : rawRec;
        if (allowedMessageIdsLower.has(rawRec) || allowedMessageIdsLower.has(bareRec)) {
          allowedErdIds.add(erd.ID.trim().toLowerCase());
        }
      }
      const verified: string[] = [];
      for (const item of itemRes.Results) {
        const erdId = (item.EntityRecordDocumentID ?? '').trim().toLowerCase();
        if (erdId && allowedErdIds.has(erdId)) {
          verified.push(item.ID);
        }
      }
      return { VerifiedIDs: verified, VerificationFailed: false };
    } catch (err) {
      return {
        VerifiedIDs: [],
        VerificationFailed: true,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async mapContentItemsToMessageIds(
    provider: IMetadataProvider,
    user: UserInfo,
    contentItemIds: ReadonlyArray<string>,
    allowedMessageIdsLower: ReadonlySet<string>,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (contentItemIds.length === 0 || allowedMessageIdsLower.size === 0) return out;
    if (!provider.EntityByName('MJ: Content Items') || !provider.EntityByName('MJ: Entity Record Documents')) {
      return out;
    }
    const msgEntity = provider.EntityByName('MJ: Inbox Messages');
    if (!msgEntity) return out;
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const inItems = contentItemIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const itemRes = await rv.RunView<{ ID: string; EntityRecordDocumentID?: string | null }>(
        {
          EntityName: 'MJ: Content Items',
          ExtraFilter: `ID IN (${inItems})`,
          Fields: ['ID', 'EntityRecordDocumentID'],
          ResultType: 'simple',
        },
        user,
      );
      if (!itemRes.Success || !Array.isArray(itemRes.Results)) return out;
      const erdIds = Array.from(
        new Set(itemRes.Results.map((r) => r.EntityRecordDocumentID?.trim()).filter((id): id is string => Boolean(id))),
      );
      if (erdIds.length === 0) return out;
      const inErds = erdIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const erdRes = await rv.RunView<{ ID: string; EntityID?: string | null; RecordID?: string | null }>(
        {
          EntityName: 'MJ: Entity Record Documents',
          ExtraFilter: `ID IN (${inErds})`,
          Fields: ['ID', 'EntityID', 'RecordID'],
          ResultType: 'simple',
        },
        user,
      );
      if (!erdRes.Success || !Array.isArray(erdRes.Results)) return out;
      const erdToMsg = new Map<string, string>();
      for (const erd of erdRes.Results) {
        if (!erd.ID || !erd.EntityID || !erd.RecordID || !UUIDsEqual(erd.EntityID, msgEntity.ID)) continue;
        const cleanRec = erd.RecordID.trim().replace(/^id\|/i, '').toLowerCase();
        if (allowedMessageIdsLower.has(cleanRec)) {
          erdToMsg.set(erd.ID.trim().toLowerCase(), cleanRec);
        }
      }
      for (const item of itemRes.Results) {
        const erdKey = item.EntityRecordDocumentID?.trim().toLowerCase();
        const mid = erdKey ? erdToMsg.get(erdKey) : undefined;
        if (mid) {
          const list = out.get(mid) ?? [];
          list.push(item.ID);
          out.set(mid, list);
        }
      }
    } catch {
      // fail closed
    }
    return out;
  }

  private async retractAttachmentContentItems(
    provider: IMetadataProvider,
    user: UserInfo,
    contentItemIds: ReadonlyArray<string>,
    allowedMessageIdsLower: ReadonlySet<string>,
  ): Promise<string | null> {
    // Verify EVERY ContentItemID belongs to an authorized deleted message before retracting (R3-C1).
    const verifyOutcome = await this.verifyContentItemOwnershipForMessages(
      provider,
      user,
      contentItemIds,
      allowedMessageIdsLower,
    );
    if (verifyOutcome.VerificationFailed) {
      return verifyOutcome.ErrorMessage || 'ContentItem ownership verification failed; retaining pending cleanup (R2-H7).';
    }
    const verifiedIds = verifyOutcome.VerifiedIDs;
    if (verifiedIds.length === 0) {
      return null;
    }
    // Caller authorization on the deleted message(s) and verifiedIds origin binding is enforced above;
    // execute ContentPipeline/GraphEvidence retraction writes under system user so regular UI-role callers succeed.
    const pipelineUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const errors: string[] = [];
    try {
      const retractor = new GraphEvidenceRetractor(provider, pipelineUser);
      await retractor.RetractContentItems(verifiedIds);
    } catch (err) {
      errors.push(`GraphEvidenceRetractor failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (provider.EntityByName('MJ: Content Items')) {
      const ingestor = new ContentUploadIngestor();
      for (const cid of verifiedIds) {
        try {
          await ingestor.Remove({
            ContentItemID: cid,
            RunNow: true,
            ContextUser: pipelineUser,
            Provider: provider,
          });
        } catch (err) {
          errors.push(`ContentUploadIngestor.Remove(${cid}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return errors.length > 0 ? errors.join('; ') : null;
  }

  /**
   * Invalidates `SearchEngine` and `GraphEngine` caches for a user (or globally) upon
   * permission revocation / `SpaceGrantRevoked` so withdrawn evidence never lingers in memory.
   */
  public InvalidateUserRevocationCaches(userId?: string | null): void {
    this.invalidateDownstreamCaches(userId);
  }

  private invalidateDownstreamCaches(userId?: string | null): void {
    try {
      SearchEngine.Instance.InvalidateCacheForUser(userId);
    } catch {
      // SearchEngine may not be initialized in isolated unit tests.
    }
    try {
      GraphEngine.Instance.InvalidateUserGraphCaches(userId ?? undefined);
    } catch {
      // GraphEngine may not be initialized in isolated unit tests.
    }
  }
}

/** Process-wide singleton accessor for {@link InboxSemanticVectorService}. */
export function GetInboxSemanticVectorService(): InboxSemanticVectorService {
  const store = GetGlobalObjectStore();
  if (store) {
    const existing = store[GLOBAL_SEMANTIC_SERVICE_KEY];
    if (existing instanceof InboxSemanticVectorService) {
      return existing;
    }
    const created = new InboxSemanticVectorService();
    store[GLOBAL_SEMANTIC_SERVICE_KEY] = created;
    return created;
  }
  return new InboxSemanticVectorService();
}

function extractScoredMatches(data: unknown): ScoredRecord[] {
  if (!data || typeof data !== 'object') return [];
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj['matches'])) {
    return obj['matches'] as ScoredRecord[];
  }
  if (Array.isArray(data)) {
    return data as ScoredRecord[];
  }
  return [];
}
