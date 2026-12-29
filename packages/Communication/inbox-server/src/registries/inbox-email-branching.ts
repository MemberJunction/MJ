import { createHash } from 'node:crypto';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';

/** Delimiter separating a provider's base conversation ID from a forked email branch hash. */
export const EMAIL_THREAD_BRANCH_SEPARATOR = '::branch:';

/** Length of the deterministic hex hash suffix appended to forked email branch thread IDs. */
const EMAIL_BRANCH_HASH_HEX_LENGTH = 12; // 48 bits of SHA-256 gives negligible collision risk within a single conversation while keeping ProviderThreadID compact

/** Maximum column length of `MJ: Inbox Threads.ProviderThreadID` (`NVARCHAR(450)`). */
const MAX_PROVIDER_THREAD_ID_LENGTH = 450; // matches SQL NVARCHAR(450) constraint on InboxThread.ProviderThreadID

/** Strip leading characters in `leadingChars` and trailing characters in `trailingChars` in O(n) time. */
function stripEdgeChars(value: string, leadingChars: string, trailingChars: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && leadingChars.includes(value[start])) {
    start++;
  }
  while (end > start && trailingChars.includes(value[end - 1])) {
    end--;
  }
  return value.slice(start, end);
}

/** Extract an `addr@domain` token from an RFC 5322 `Display Name <user@domain.com>` string in O(n) time. */
function extractAngleBracketEmail(value: string): string | null {
  let searchFrom = 0;
  while (searchFrom < value.length) {
    const openIdx = value.indexOf('<', searchFrom);
    if (openIdx < 0) {
      return null;
    }
    const closeIdx = value.indexOf('>', openIdx + 1);
    if (closeIdx < 0) {
      return null;
    }
    const inner = value.slice(openIdx + 1, closeIdx);
    const atIdx = inner.indexOf('@');
    if (
      atIdx > 0 &&
      atIdx < inner.length - 1 &&
      inner.indexOf('@', atIdx + 1) === -1 &&
      !inner.includes('<') &&
      !/\s/.test(inner)
    ) {
      return inner;
    }
    searchFrom = openIdx + 1;
  }
  return null;
}

/** Existing email branch state tracked under a single provider conversation ID. */
export interface EmailThreadBranchState {
  ProviderThreadID: string;
  BaseConversationID: string;
  /** Canonical sorted lowercased unique `from ∪ to ∪ cc` email addresses for this branch. */
  Cohort: string[];
  /** Lowercased RFC 5322 `Message-ID` headers belonging to messages in this branch. */
  MessageIDs: Set<string>;
  /** True when this branch originated as an explicit forward (`Fwd:` / `Fw:`). */
  IsForwardBranch: boolean;
}

/** Input message attributes required to resolve which email branch thread a message belongs to. */
export interface EmailBranchResolutionInput {
  BaseConversationID: string;
  Subject?: string | null;
  SenderAddress?: string | null;
  Recipients: ReadonlyArray<Pick<InboxRecipient, 'Address' | 'Role'>>;
  InternetMessageID?: string | null;
  InReplyTo?: string | null;
  References?: ReadonlyArray<string> | null;
}

/** Result returned by {@link ResolveEmailProviderThreadId}. */
export interface EmailBranchResolutionResult {
  ProviderThreadID: string;
  BaseConversationID: string;
  Cohort: string[];
  IsForkedBranch: boolean;
  MatchedExistingBranch: boolean;
}

/**
 * Strip any synthetic `::branch:<hash>` suffix from a `ProviderThreadID` so upstream
 * Exchange/Graph and Gmail API calls always receive the provider's native conversation/thread ID.
 */
export function StripEmailThreadBranchSuffix(providerThreadId: string | null | undefined): string {
  if (typeof providerThreadId !== 'string') {
    return '';
  }
  const trimmed = providerThreadId.trim();
  if (!trimmed) {
    return '';
  }
  const sepIdx = trimmed.indexOf(EMAIL_THREAD_BRANCH_SEPARATOR);
  return sepIdx >= 0 ? trimmed.slice(0, sepIdx).trim() : trimmed;
}

/** Return true when `providerThreadId` carries a forked email `::branch:<hash>` suffix. */
export function IsEmailThreadBranchId(providerThreadId: string | null | undefined): boolean {
  if (typeof providerThreadId !== 'string') {
    return false;
  }
  return providerThreadId.includes(EMAIL_THREAD_BRANCH_SEPARATOR);
}

/**
 * Return true when a subject begins with an explicit forward prefix (`Fwd:` / `Fw:`).
 * Replies to an already-forwarded thread (`Re: Fwd: ...`) return `false` so replies stay
 * grouped inside the forwarded side-branch instead of spawning additional forks.
 */
export function IsExplicitForwardSubject(subject: string | null | undefined): boolean {
  if (typeof subject !== 'string') {
    return false;
  }
  const lower = subject.trimStart().toLowerCase();
  const rest = lower.startsWith('fwd')
    ? lower.slice(3)
    : lower.startsWith('fw')
      ? lower.slice(2)
      : null;
  return rest !== null && rest.trimStart().startsWith(':');
}

/**
 * Normalize a single email address token by stripping display names (`Name <a@b.com>`),
 * surrounding angle brackets/quotes, and whitespace, then lowercasing.
 */
function normalizeEmailAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const extracted = extractAngleBracketEmail(trimmed) ?? trimmed;
  const candidate = stripEdgeChars(extracted, `"'<`, `>"'`).trim().toLowerCase();
  if (!candidate || !candidate.includes('@')) {
    return null;
  }
  return candidate;
}

/** Normalize an RFC 5322 Message-ID header (`<abc@host>` -> `abc@host` lowercased). */
export function NormalizeEmailMessageIdToken(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = stripEdgeChars(raw.trim(), '<', '>').trim().toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

/** Parse a space-separated RFC 5322 `References` header into normalized message-ID tokens. */
export function ParseEmailReferencesHeader(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return [];
  }
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.trim().split(/\s+/)) {
    const normalized = NormalizeEmailMessageIdToken(part);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      tokens.push(normalized);
    }
  }
  return tokens;
}

/**
 * Compute the canonical normalized participant cohort (`from ∪ to ∪ cc`) as a sorted,
 * deduplicated array of lowercased email addresses (excluding BCC).
 */
export function ComputeCanonicalParticipantCohort(
  senderAddress: string | null | undefined,
  recipients: ReadonlyArray<Pick<InboxRecipient, 'Address' | 'Role'>>,
): string[] {
  const unique = new Set<string>();
  const sender = normalizeEmailAddress(senderAddress);
  if (sender) {
    unique.add(sender);
  }
  for (const rec of recipients) {
    if (rec.Role === 'BCC') {
      continue;
    }
    const addr = normalizeEmailAddress(rec.Address);
    if (addr) {
      unique.add(addr);
    }
  }
  return [...unique].sort();
}

/**
 * Compute a deterministic 12-hex-char SHA-256 branch key for a canonical participant cohort.
 */
export function ComputeEmailThreadBranchKey(cohort: ReadonlyArray<string>): string {
  const normalized = [...new Set(cohort.map((a) => normalizeEmailAddress(a)).filter((a): a is string => Boolean(a)))].sort();
  if (normalized.length === 0) {
    return '';
  }
  return createHash('sha256')
    .update(normalized.join('|'))
    .digest('hex')
    .slice(0, EMAIL_BRANCH_HASH_HEX_LENGTH);
}

/**
 * Format a forked email branch `ProviderThreadID` as `${baseConversationId}::branch:${branchKey}`,
 * safely bounded to `MAX_PROVIDER_THREAD_ID_LENGTH` so SQL `NVARCHAR(450)` never truncates the suffix.
 */
export function BuildBranchedEmailProviderThreadId(
  baseConversationId: string,
  branchKey: string,
): string {
  const cleanBase = StripEmailThreadBranchSuffix(baseConversationId);
  const cleanKey = branchKey.trim();
  if (!cleanBase || !cleanKey) {
    return cleanBase;
  }
  const suffix = `${EMAIL_THREAD_BRANCH_SEPARATOR}${cleanKey}`;
  if (cleanBase.length + suffix.length <= MAX_PROVIDER_THREAD_ID_LENGTH) {
    return `${cleanBase}${suffix}`;
  }
  const baseDigest = createHash('sha256').update(cleanBase).digest('hex').slice(0, 16);
  const maxPrefixLen = Math.max(1, MAX_PROVIDER_THREAD_ID_LENGTH - suffix.length - baseDigest.length - 1);
  return `${cleanBase.slice(0, maxPrefixLen)}~${baseDigest}${suffix}`;
}

function cohortsEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function diffCohorts(
  existing: ReadonlyArray<string>,
  incoming: ReadonlyArray<string>,
): { Dropped: string[]; Added: string[]; SharedCount: number } {
  const existingSet = new Set(existing);
  const incomingSet = new Set(incoming);
  const dropped: string[] = [];
  const added: string[] = [];
  let sharedCount = 0;
  for (const addr of existing) {
    if (incomingSet.has(addr)) {
      sharedCount++;
    } else {
      dropped.push(addr);
    }
  }
  for (const addr of incoming) {
    if (!existingSet.has(addr)) {
      added.push(addr);
    }
  }
  return { Dropped: dropped, Added: added, SharedCount: sharedCount };
}

function findParentBranchByThreadingHeaders(
  branches: ReadonlyArray<EmailThreadBranchState>,
  inReplyTo: string | null | undefined,
  references: ReadonlyArray<string> | null | undefined,
): EmailThreadBranchState | null {
  const candidateParentIds: string[] = [];
  const directReply = NormalizeEmailMessageIdToken(inReplyTo);
  if (directReply) {
    candidateParentIds.push(directReply);
  }
  if (references && references.length > 0) {
    // Walk References newest-to-oldest so the nearest ancestor branch wins.
    for (let i = references.length - 1; i >= 0; i--) {
      const norm = NormalizeEmailMessageIdToken(references[i]);
      if (norm && !candidateParentIds.includes(norm)) {
        candidateParentIds.push(norm);
      }
    }
  }
  for (const parentMsgId of candidateParentIds) {
    const match = branches.find((b) => b.MessageIDs.has(parentMsgId));
    if (match) {
      return match;
    }
  }
  return null;
}

function isCompatibleContinuation(
  branch: EmailThreadBranchState,
  incomingCohort: ReadonlyArray<string>,
  isExplicitForward: boolean,
  linkedByParentHeader: boolean,
): boolean {
  if (branch.Cohort.length === 0 || incomingCohort.length === 0) {
    return !isExplicitForward;
  }
  if (cohortsEqual(branch.Cohort, incomingCohort)) {
    return true;
  }
  // An explicit forward (`Fwd:` / `Fw:`) with ANY participant cohort change MUST fork into its own branch.
  if (isExplicitForward) {
    return false;
  }
  const { Dropped, Added, SharedCount } = diffCohorts(branch.Cohort, incomingCohort);
  // Material recipient drop (e.g. private subset {A, B, C} split off from 7-person thread) MUST fork.
  if (Dropped.length > 0) {
    return false;
  }
  // Without direct In-Reply-To/References linkage to the forward branch, never absorb a larger
  // main-group thread into a smaller private forward branch (protects out-of-order sync!).
  if (!linkedByParentHeader && branch.IsForwardBranch && Added.length > 0) {
    return false;
  }
  // Legitimate single-branch CC addition: zero dropped participants, all prior participants retained,
  // and at least one shared participant (existing ⊂ incoming).
  return SharedCount > 0 && Added.length > 0;
}

function recordMessageOnBranch(
  branch: EmailThreadBranchState,
  cohort: ReadonlyArray<string>,
  internetMessageId: string | null | undefined,
): void {
  if (cohort.length > branch.Cohort.length && diffCohorts(branch.Cohort, cohort).Dropped.length === 0) {
    branch.Cohort = [...cohort];
  }
  const normMsgId = NormalizeEmailMessageIdToken(internetMessageId);
  if (normMsgId) {
    branch.MessageIDs.add(normMsgId);
  }
}

function allocateNewBranchId(
  baseConversationId: string,
  cohort: ReadonlyArray<string>,
  existingBranches: ReadonlyArray<EmailThreadBranchState>,
  preferRootWhenAvailable: boolean,
): string {
  const hasRootBranch = existingBranches.some((b) => b.ProviderThreadID === baseConversationId);
  if (preferRootWhenAvailable && !hasRootBranch) {
    return baseConversationId;
  }
  const baseKey = ComputeEmailThreadBranchKey(cohort);
  if (!baseKey) {
    return hasRootBranch
      ? BuildBranchedEmailProviderThreadId(baseConversationId, `fork${existingBranches.length + 1}`)
      : baseConversationId;
  }
  const candidate = BuildBranchedEmailProviderThreadId(baseConversationId, baseKey);
  if (!existingBranches.some((b) => b.ProviderThreadID === candidate)) {
    return candidate;
  }
  // Deterministic disambiguation only if an identical hash already exists under a distinct cohort.
  for (let suffix = 2; suffix < 100; suffix++) {
    const disambiguated = BuildBranchedEmailProviderThreadId(baseConversationId, `${baseKey}-${suffix}`);
    if (!existingBranches.some((b) => b.ProviderThreadID === disambiguated)) {
      return disambiguated;
    }
  }
  return candidate;
}

/**
 * Deterministically resolve which `ProviderThreadID` (root `baseConversationId` or forked
 * `${baseConversationId}::branch:${hash}`) an incoming/synced email belongs to, updating
 * `existingBranches` in place so subsequent messages in the same sync batch inherit branch state.
 *
 * Security & privacy invariants:
 * - Explicit forwards (`Fwd:` / `Fw:`) with a changed cohort ALWAYS split into a separate branch.
 * - Dropping participants from an existing branch's cohort ALWAYS splits into a separate branch
 *   (preventing private side-branches from merging with full group threads).
 * - Replies matching an existing branch's cohort (or continuing via `In-Reply-To`/`References`
 *   without dropping participants) stay cleanly in that exact branch.
 * - Legitimate single-branch CC additions (`existing ⊂ incoming`, 0 dropped) continue the same branch.
 */
export function ResolveEmailProviderThreadId(
  input: EmailBranchResolutionInput,
  existingBranches: EmailThreadBranchState[],
): EmailBranchResolutionResult {
  const baseConversationId = StripEmailThreadBranchSuffix(input.BaseConversationID);
  const cohort = ComputeCanonicalParticipantCohort(input.SenderAddress, input.Recipients);
  const isExplicitForward = IsExplicitForwardSubject(input.Subject);

  // 1. Exact participant cohort match always wins — keeps main group & private side-branches cleanly isolated.
  if (cohort.length > 0) {
    const exactMatches = existingBranches.filter((b) => cohortsEqual(b.Cohort, cohort));
    if (exactMatches.length === 1) {
      const target = exactMatches[0];
      recordMessageOnBranch(target, cohort, input.InternetMessageID);
      return {
        ProviderThreadID: target.ProviderThreadID,
        BaseConversationID: baseConversationId,
        Cohort: cohort,
        IsForkedBranch: IsEmailThreadBranchId(target.ProviderThreadID),
        MatchedExistingBranch: true,
      };
    }
    if (exactMatches.length > 1) {
      const parentMatch = findParentBranchByThreadingHeaders(exactMatches, input.InReplyTo, input.References);
      const target = parentMatch ?? exactMatches[0];
      recordMessageOnBranch(target, cohort, input.InternetMessageID);
      return {
        ProviderThreadID: target.ProviderThreadID,
        BaseConversationID: baseConversationId,
        Cohort: cohort,
        IsForkedBranch: IsEmailThreadBranchId(target.ProviderThreadID),
        MatchedExistingBranch: true,
      };
    }
  }

  // 2. If threading headers (`In-Reply-To` / `References`) point to a parent branch AND this message
  //    is a compatible continuation (not a forward with changed cohort, and drops 0 participants), inherit it.
  const parentBranch = findParentBranchByThreadingHeaders(existingBranches, input.InReplyTo, input.References);
  if (parentBranch && isCompatibleContinuation(parentBranch, cohort, isExplicitForward, true)) {
    recordMessageOnBranch(parentBranch, cohort, input.InternetMessageID);
    return {
      ProviderThreadID: parentBranch.ProviderThreadID,
      BaseConversationID: baseConversationId,
      Cohort: cohort,
      IsForkedBranch: IsEmailThreadBranchId(parentBranch.ProviderThreadID),
      MatchedExistingBranch: true,
    };
  }

  // 3. Single-branch CC addition (0 dropped participants, strictly expanding an existing non-forward branch).
  //    Pick the largest matching subset branch (closest cohort) when multiple exist.
  if (!isExplicitForward && cohort.length > 0) {
    const compatibleBranches = existingBranches
      .filter((b) => isCompatibleContinuation(b, cohort, false, false))
      .sort((a, b) => b.Cohort.length - a.Cohort.length);
    if (compatibleBranches.length > 0) {
      const target = compatibleBranches[0];
      recordMessageOnBranch(target, cohort, input.InternetMessageID);
      return {
        ProviderThreadID: target.ProviderThreadID,
        BaseConversationID: baseConversationId,
        Cohort: cohort,
        IsForkedBranch: IsEmailThreadBranchId(target.ProviderThreadID),
        MatchedExistingBranch: true,
      };
    }
  }

  // 4. Empty / single-address system email with no usable recipient cohort attaches to root when not a forward.
  if (cohort.length <= 1 && !isExplicitForward && existingBranches.length > 0) {
    const rootBranch =
      existingBranches.find((b) => b.ProviderThreadID === baseConversationId) ?? existingBranches[0];
    recordMessageOnBranch(rootBranch, cohort, input.InternetMessageID);
    return {
      ProviderThreadID: rootBranch.ProviderThreadID,
      BaseConversationID: baseConversationId,
      Cohort: cohort,
      IsForkedBranch: IsEmailThreadBranchId(rootBranch.ProviderThreadID),
      MatchedExistingBranch: true,
    };
  }

  // 5. Fork a new branch!
  //    - If this is the first non-forward message under `baseConversationId`, use `baseConversationId` directly.
  //    - If this is an explicit forward (`Fwd:` / `Fw:`) OR a split from an existing branch, allocate `${base}::branch:${hash}`
  //      so out-of-order sync (forward arriving before main thread) STILL preserves `baseConversationId` for the main thread!
  const preferRoot = !isExplicitForward;
  const allocatedThreadId = allocateNewBranchId(baseConversationId, cohort, existingBranches, preferRoot);
  const newBranch: EmailThreadBranchState = {
    ProviderThreadID: allocatedThreadId,
    BaseConversationID: baseConversationId,
    Cohort: [...cohort],
    MessageIDs: new Set<string>(),
    IsForwardBranch: isExplicitForward,
  };
  const normMsgId = NormalizeEmailMessageIdToken(input.InternetMessageID);
  if (normMsgId) {
    newBranch.MessageIDs.add(normMsgId);
  }
  existingBranches.push(newBranch);

  return {
    ProviderThreadID: allocatedThreadId,
    BaseConversationID: baseConversationId,
    Cohort: cohort,
    IsForkedBranch: IsEmailThreadBranchId(allocatedThreadId),
    MatchedExistingBranch: false,
  };
}

/**
 * Resolve `ProviderThreadID` for an ordered batch of email messages against preloaded existing
 * branches (keyed by `BaseConversationID`), returning one resolved thread ID per input item.
 */
export function PartitionEmailSyncBatchBranches(
  items: ReadonlyArray<EmailBranchResolutionInput>,
  existingBranchesByBaseId: Map<string, EmailThreadBranchState[]>,
): EmailBranchResolutionResult[] {
  const results: EmailBranchResolutionResult[] = [];
  for (const item of items) {
    const baseId = StripEmailThreadBranchSuffix(item.BaseConversationID);
    let branches = existingBranchesByBaseId.get(baseId);
    if (!branches) {
      branches = [];
      existingBranchesByBaseId.set(baseId, branches);
    }
    results.push(ResolveEmailProviderThreadId(item, branches));
  }
  return results;
}

/**
 * Preserve a thread's `::branch:<hash>` suffix on a dispatch receipt when the upstream provider
 * echoes back the matching base conversation/thread ID.
 */
export function PreserveEmailBranchThreadIdOnReceipt(
  requestedThreadProviderId: string | null | undefined,
  providerReturnedThreadId: string | null | undefined,
  fallbackId: string,
): string {
  const reqTrimmed = requestedThreadProviderId?.trim() ?? '';
  const retTrimmed = providerReturnedThreadId?.trim() ?? '';
  if (reqTrimmed && IsEmailThreadBranchId(reqTrimmed)) {
    const reqBase = StripEmailThreadBranchSuffix(reqTrimmed);
    const retBase = StripEmailThreadBranchSuffix(retTrimmed);
    if (!retBase || reqBase === retBase) {
      return reqTrimmed;
    }
  }
  return retTrimmed || reqTrimmed || fallbackId;
}
