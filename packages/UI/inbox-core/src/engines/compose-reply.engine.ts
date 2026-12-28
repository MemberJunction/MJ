/**
 * Pure L0 Compose, Reply / Reply All / Forward, External-Audience Guardrail,
 * People/Org recipient autocomplete, and AI Draft gating engine.
 */

import type {
  InboxAttachmentModel,
  InboxComposeMode,
  InboxComposeSubmission,
  InboxEffectiveGovernanceState,
  InboxParticipantModel,
  InboxRecipientCandidate,
  InboxReplySubmission,
  InboxSendDraftSubmission,
  InboxSendResultModel,
  InboxThreadModel,
} from '../types/inbox-models.js';

const EXTERNAL_SEND_CONFIRMATION_ERROR_REGEX =
  /external(?:acknowledged|\s+recipients?\s+detected|\s+sends?\s+require|\s+draft\s+send\s+requires)|expectedaudiencehash|audience\s*hash|audience\s+changed|toctou|confirm\s+the\s+verified\s+(?:external\s+)?audience/i;

/**
 * Returns `true` ONLY when a failed send result is genuinely an external-recipient /
 * AudienceHash confirmation refusal — never on channel permission errors (such as missing
 * `ChatMessage.Send`), governance denials, or provider dispatch failures (`OutboxState === 'Failed'`).
 */
export function IsExternalSendConfirmationError(
  result: Pick<InboxSendResultModel, 'Success' | 'OutboxState' | 'AudienceHash' | 'ErrorMessage'>,
): boolean {
  if (result.Success || !result.AudienceHash) {
    return false;
  }
  if (result.OutboxState === 'Failed') {
    return false;
  }
  const message = (result.ErrorMessage ?? '').trim();
  if (!message) {
    return true;
  }
  return EXTERNAL_SEND_CONFIRMATION_ERROR_REGEX.test(message);
}

/** Maximum autocomplete suggestions returned per recipient input query. */
export const MAX_RECIPIENT_SUGGESTIONS = 8; // keeps recipient popover compact and keyboard-scannable

/** State of an active Compose or Reply draft. */
export interface InboxComposerDraftState {
  Mode: InboxComposeMode;
  AccountID: string;
  ThreadID: string | null;
  To: InboxParticipantModel[];
  CC: InboxParticipantModel[];
  BCC: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  /** Optional sanitized rich HTML authored in the WYSIWYG composer. */
  BodyHTML?: string | null;
  Attachments: InboxAttachmentModel[];
  ExternalAcknowledged: boolean;
  /** Set when the server refuses a send demanding explicit external-audience confirmation (fail-closed even before local recipients refresh). */
  ServerRequiresExternalConfirmation?: boolean;
  IsDraftingAI: boolean;
  ServerAudienceHash: string | null;
  /** True when replying inside a chat/conversation channel (Teams, Slack, MJ Collaboration). */
  IsChatReply?: boolean;
  /** Connected account email/handle used to treat same-domain colleagues as internal. */
  AccountAddress?: string | null;
  /** Existing server draft or cancelled message ID when editing an unsent message in place. */
  SourceDraftMessageID?: string | null;
  /** Original account ID of {@link SourceDraftMessageID} (detects cross-account switches in Compose). */
  SourceDraftAccountID?: string | null;
}

/** Computed readiness and external-audience guardrail check for a composer draft. */
export interface InboxComposerValidation {
  CanSend: boolean;
  HasExternalRecipients: boolean;
  ExternalRecipients: InboxParticipantModel[];
  RequiresExternalAck: boolean;
  /** Strictly a server-issued HMAC AudienceHash (or `null` when none has been issued for this exact audience). Never a client-computed hash. */
  EffectiveAudienceHash: string | null;
  /** Local UI fingerprint used solely to detect audience edits between server previews. */
  PreviewFingerprint: string;
  CanRequestAIDraft: boolean;
  AIDraftDisabledReason: string | null;
  BlockingReason: string | null;
}

/** Check whether an email/recipient address is syntactically plausible (mirrors server validation). */
export function IsPlausibleRecipientAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return false;
  }
  const domain = trimmed.slice(atIndex + 1);
  return (
    domain.length >= 3 &&
    domain.includes('.') &&
    !domain.startsWith('.') &&
    !domain.endsWith('.')
  );
}

/** Compute a deterministic, stable L0 preview fingerprint for an audience set. */
export function ComputePreviewAudienceHash(
  recipients: ReadonlyArray<InboxParticipantModel>,
): string {
  const normalized = recipients
    .map((r) => `${(r.Role ?? 'To').toUpperCase()}:${r.Address.trim().toLowerCase()}`)
    .sort()
    .join('|');
  // Pure FNV-1a 32-bit digest for deterministic UI TOCTOU preview (server verifies HMAC AudienceHash).
  let hash = 2166136261; // FNV-1a 32-bit offset basis
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619); // FNV-1a 32-bit prime
  }
  return `aud_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

const UUID_IDENTIFIER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONSUMER_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com',
]);

/** Return true when `value` is a raw UUID / Entra object GUID (never an email domain or display subtitle). */
export function IsUuidIdentifier(value: string | null | undefined): boolean {
  return typeof value === 'string' && UUID_IDENTIFIER_RE.test(value.trim());
}

const EXPLICIT_CHAT_DRIVER_RE = /(?:teams|slack|sms|whatsapp|telegram|imessage|collab)/i;
const GENERIC_CHAT_LABEL_RE = /(?:teams|slack|sms|\bchat\b|whatsapp|telegram|imessage)/i;

/** Determine whether a thread belongs to a chat/conversation channel (Teams, Slack, SMS, Chat, MJ Collaboration). */
export function IsChatChannelThread(
  thread:
    | Pick<InboxThreadModel, 'ChannelShape' | 'ChannelDriverClass' | 'SourceChannelKind'> & {
        ChannelDisplayName?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!thread) return false;
  if (thread.ChannelShape === 'Conversation') return true;
  if (
    thread.SourceChannelKind === 'Teams' ||
    thread.SourceChannelKind === 'Slack' ||
    thread.SourceChannelKind === 'SMS' ||
    thread.SourceChannelKind === 'Chat' ||
    thread.SourceChannelKind === 'Collaboration'
  ) {
    return true;
  }
  if (
    thread.ChannelDriverClass === 'TeamsDelegatedChat' ||
    thread.ChannelDriverClass === 'MJCollaboration' ||
    EXPLICIT_CHAT_DRIVER_RE.test(thread.ChannelDriverClass ?? '')
  ) {
    return true;
  }
  if (thread.ChannelShape !== 'Mail' && thread.ChannelShape !== 'Ticket') {
    if (GENERIC_CHAT_LABEL_RE.test(thread.ChannelDisplayName ?? '')) {
      return true;
    }
  }
  return false;
}

/** Combine org `internalDomains` with a connected work account's own non-consumer email domain. */
export function BuildEffectiveInternalDomains(
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of internalDomains) {
    const cleaned = d.trim().toLowerCase().replace(/^@/, '');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  const acct = (accountAddress ?? '').trim().toLowerCase();
  const at = acct.lastIndexOf('@');
  if (at > 0) {
    const domain = acct.slice(at + 1).trim();
    if (domain && !CONSUMER_EMAIL_DOMAINS.has(domain) && !seen.has(domain)) {
      seen.add(domain);
      out.push(domain);
    }
  }
  return out;
}

/** Determine whether an email address is external relative to configured internal domains and account domain. */
export function IsAddressExternal(
  address: string,
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
): boolean {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed || IsUuidIdentifier(trimmed)) {
    return false;
  }
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1) {
    return false;
  }
  const domain = trimmed.slice(atIndex + 1);
  const effective = BuildEffectiveInternalDomains(internalDomains, accountAddress);
  if (effective.length === 0) {
    return true;
  }
  return !effective.some((d) => d === domain);
}

/** Parse a comma/semicolon-separated address string into normalized recipients. */
export function ParseRecipientInput(
  raw: string,
  role: 'To' | 'CC' | 'BCC',
  internalDomains: ReadonlyArray<string>,
): InboxParticipantModel[] {
  const parts = raw
    .split(/[;,]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  const seen = new Set<string>();
  const result: InboxParticipantModel[] = [];
  for (const part of parts) {
    const angleMatch = /^(.*?)\s*<([^>]+)>$/.exec(part);
    const name = angleMatch?.[1]?.trim() || part;
    const address = (angleMatch?.[2] ?? part).trim().toLowerCase();
    if (!address || seen.has(address)) {
      continue;
    }
    seen.add(address);
    result.push({
      Name: name,
      Address: address,
      Role: role,
      IsExternal: IsAddressExternal(address, internalDomains),
    });
  }
  return result;
}

/** Filter People / Organization autocomplete candidates by query text. */
export function FilterRecipientCandidates(
  candidates: ReadonlyArray<InboxRecipientCandidate>,
  query: string,
  excludeAddresses: ReadonlyArray<string> = [],
): InboxRecipientCandidate[] {
  const needle = query.trim().toLowerCase();
  const excluded = new Set(excludeAddresses.map((a) => a.trim().toLowerCase()));
  const filtered = candidates.filter((c) => {
    if (excluded.has(c.Address.trim().toLowerCase())) {
      return false;
    }
    if (!needle) {
      return true;
    }
    return (
      c.Name.toLowerCase().includes(needle) ||
      c.Address.toLowerCase().includes(needle) ||
      (c.Organization ?? '').toLowerCase().includes(needle)
    );
  });
  return filtered.slice(0, MAX_RECIPIENT_SUGGESTIONS);
}

/** Build initial Reply / Reply All / Forward draft state from a thread. */
export function CreateThreadReplyDraft(
  thread: InboxThreadModel,
  mode: 'reply' | 'replyAll' | 'forward',
  currentUserAddress?: string | null,
  accountAddress?: string | null,
): InboxComposerDraftState {
  if (IsChatChannelThread(thread)) {
    const selfKeys = new Set(
      [currentUserAddress, accountAddress]
        .map((a) => (a ?? '').trim().toLowerCase())
        .filter(Boolean),
    );
    const chatParticipants = (thread.Participants ?? [])
      .filter((p) => {
        if (p.IsSelf) return false;
        const addr = (p.Address ?? '').trim().toLowerCase();
        if (addr && selfKeys.has(addr)) return false;
        if (IsUuidIdentifier(p.Address) && !p.Name) return false;
        return Boolean((p.Address && !IsUuidIdentifier(p.Address)) || p.Name);
      })
      .map((p): InboxParticipantModel => ({
        ...p,
        Address: IsUuidIdentifier(p.Address) ? '' : p.Address,
        IsExternal: Boolean(p.IsExternal && !IsUuidIdentifier(p.Address)),
      }));
    return {
      Mode: 'reply',
      AccountID: thread.AccountID,
      ThreadID: thread.ID,
      To: chatParticipants,
      CC: [],
      BCC: [],
      Subject: thread.Subject,
      BodyPlainText: '',
      Attachments: [],
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: thread.AudienceHash ?? null,
      IsChatReply: true,
      AccountAddress: accountAddress ?? currentUserAddress ?? null,
    };
  }
  const selfAddresses = new Set<string>();
  for (const addr of [currentUserAddress, accountAddress]) {
    const norm = (addr ?? '').trim().toLowerCase();
    if (norm) {
      selfAddresses.add(norm);
    }
  }
  let toList: InboxParticipantModel[] = [];
  let ccList: InboxParticipantModel[] = [];

  const nonDraftMessages = thread.Messages.filter(
    (m) => m.MessageKind !== 'Draft' && !m.IsDraft && m.OutboxState !== 'Cancelled',
  );
  const latestInbound = [...nonDraftMessages].reverse().find((m) => m.Direction === 'Inbound');
  const latestAny = nonDraftMessages[nonDraftMessages.length - 1] ?? thread.Messages[thread.Messages.length - 1];
  const anchorMsg = latestInbound ?? latestAny;
  const isOutboundOnly = Boolean(anchorMsg && anchorMsg.Direction === 'Outbound');
  if (isOutboundOnly && anchorMsg?.SenderAddress.trim()) {
    selfAddresses.add(anchorMsg.SenderAddress.trim().toLowerCase());
  }

  if (mode === 'reply' || mode === 'replyAll') {
    const unique = new Map<string, InboxParticipantModel>();
    const add = (p: InboxParticipantModel, role: 'To' | 'CC') => {
      const addr = p.Address.trim();
      const key = addr.toLowerCase();
      if (!addr || selfAddresses.has(key) || unique.has(key)) return;
      unique.set(key, {
        Name: p.Name.trim() || addr,
        Address: addr,
        Role: role,
        IsExternal: p.IsExternal,
      });
    };

    if (anchorMsg && anchorMsg.Direction === 'Inbound' && anchorMsg.SenderAddress.trim()) {
      add(
        {
          Name: anchorMsg.SenderName,
          Address: anchorMsg.SenderAddress,
          Role: 'To',
          IsExternal: anchorMsg.IsExternalAudience || thread.IsExternalAudience,
        },
        'To',
      );
    } else if (!anchorMsg && thread.SenderAddress.trim()) {
      add(
        {
          Name: thread.SenderName,
          Address: thread.SenderAddress,
          Role: 'To',
          IsExternal: thread.IsExternalAudience,
        },
        'To',
      );
    }

    if (mode === 'replyAll' || unique.size === 0) {
      const sourceRecipients = anchorMsg?.Recipients ?? [];
      for (const rec of sourceRecipients) {
        const nextRole: 'To' | 'CC' = isOutboundOnly
          ? rec.Role === 'CC'
            ? 'CC'
            : 'To'
          : rec.Role === 'CC'
            ? 'CC'
            : unique.size === 0
              ? 'To'
              : 'CC';
        add(rec, nextRole);
      }
      if (mode === 'replyAll' || unique.size === 0) {
        for (const participant of thread.Participants) {
          const nextRole: 'To' | 'CC' = isOutboundOnly
            ? participant.Role === 'CC'
              ? 'CC'
              : unique.size === 0
                ? 'To'
                : 'CC'
            : participant.Role === 'CC'
              ? 'CC'
              : unique.size === 0
                ? 'To'
                : 'CC';
          add(participant, nextRole);
        }
      }
    }

    for (const participant of unique.values()) {
      if (participant.Role === 'CC' && (mode === 'replyAll' || isOutboundOnly)) {
        ccList.push(participant);
      } else {
        toList.push({ ...participant, Role: 'To' });
      }
    }
    if (toList.length === 0 && ccList.length > 0) {
      const [firstCc, ...restCc] = ccList;
      toList = [{ ...firstCc!, Role: 'To' }];
      ccList = restCc;
    }

    // Self-sent email fallback (Apple Mail / Gmail / Outlook behavior):
    // When stripping self addresses leaves 0 recipients on Reply / Reply All, fall back to
    // keeping the original sender / self address so the user can reply cleanly.
    if (toList.length === 0 && ccList.length === 0) {
      const fallbackAddress =
        anchorMsg?.SenderAddress.trim() ||
        thread.SenderAddress.trim() ||
        accountAddress?.trim() ||
        currentUserAddress?.trim() ||
        '';
      if (fallbackAddress) {
        const fallbackName =
          (anchorMsg?.SenderAddress.trim() ? anchorMsg.SenderName.trim() : '') ||
          (thread.SenderAddress.trim() ? thread.SenderName.trim() : '') ||
          fallbackAddress;
        const matchedStored = (anchorMsg?.Recipients ?? thread.Participants).find(
          (p) => p.Address.trim().toLowerCase() === fallbackAddress.toLowerCase(),
        );
        toList = [
          {
            Name: fallbackName,
            Address: fallbackAddress,
            Role: 'To',
            IsExternal: matchedStored ? matchedStored.IsExternal : false,
          },
        ];
      }
    }
  }

  const baseSubject = thread.Subject.replace(/^(re|fwd|fw):\s*/i, '').trim();
  const subjectPrefix = mode === 'forward' ? 'Fwd: ' : 'Re: ';
  const latestMessage = anchorMsg;
  const initialBody =
    mode === 'forward' && latestMessage
      ? `\n\n---------- Forwarded message ----------\nFrom: ${latestMessage.SenderName} <${latestMessage.SenderAddress}>\nSubject: ${thread.Subject}\n\n${latestMessage.BodyPlainText}`
      : '';

  return {
    Mode: mode,
    AccountID: thread.AccountID,
    ThreadID: thread.ID,
    To: toList,
    CC: ccList,
    BCC: [],
    Subject: `${subjectPrefix}${baseSubject}`,
    BodyPlainText: initialBody,
    Attachments: [],
    ExternalAcknowledged: false,
    IsDraftingAI: false,
    // `Inbox.GetThread` computes `AudienceHash` strictly for the canonical `'Reply'` audience.
    // Never reuse it for `replyAll` or `forward` — those obtain their own server HMAC hash.
    ServerAudienceHash: mode === 'reply' ? (thread.AudienceHash ?? null) : null,
    IsChatReply: false,
    AccountAddress: accountAddress ?? currentUserAddress ?? null,
  };
}

/** Build a blank brand-new Compose draft. */
export function CreateNewComposeDraft(defaultAccountID: string): InboxComposerDraftState {
  return {
    Mode: 'compose',
    AccountID: defaultAccountID,
    ThreadID: null,
    To: [],
    CC: [],
    BCC: [],
    Subject: '',
    BodyPlainText: '',
    Attachments: [],
    ExternalAcknowledged: false,
    IsDraftingAI: false,
    ServerAudienceHash: null,
  };
}

function idsMatchCaseInsensitive(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Check whether an attachment has sendable content (inline base64 or retained on the same draft row & account). */
export function HasBackedAttachmentContent(
  attachment: InboxAttachmentModel,
  draft: InboxComposerDraftState,
): boolean {
  if (attachment.ContentBase64 && attachment.ContentBase64.trim().length > 0) {
    return true;
  }
  if (
    attachment.StoredOnDraftMessageID &&
    draft.SourceDraftMessageID &&
    idsMatchCaseInsensitive(attachment.StoredOnDraftMessageID, draft.SourceDraftMessageID)
  ) {
    if (
      draft.Mode === 'compose' &&
      draft.SourceDraftAccountID &&
      draft.AccountID &&
      !idsMatchCaseInsensitive(draft.AccountID, draft.SourceDraftAccountID)
    ) {
      return false;
    }
    return true;
  }
  return false;
}

/** Return any attachments in a draft that lack sendable content under the current draft context. */
export function FindUnbackedAttachments(draft: InboxComposerDraftState): InboxAttachmentModel[] {
  return draft.Attachments.filter((att) => !HasBackedAttachmentContent(att, draft));
}

/** Optional user-preference flags evaluated alongside governance in {@link ValidateComposerDraft}. */
export interface InboxComposerValidationOptions {
  /** Whether the user enabled external-recipient confirmation in Inbox Settings (default false). */
  RequireExternalConfirmation?: boolean;
}

/** Evaluate send readiness, external-audience guardrail, and AI drafting eligibility. */
export function ValidateComposerDraft(
  draft: InboxComposerDraftState,
  governance: InboxEffectiveGovernanceState,
  options?: InboxComposerValidationOptions,
): InboxComposerValidation {
  const isChatReply = Boolean(draft.IsChatReply);
  const internalDomains = governance.EffectivePolicy.InternalDomains ?? [];
  const allRecipients = [...draft.To, ...draft.CC, ...draft.BCC];
  const invalidRecipient = isChatReply
    ? undefined
    : allRecipients.find((r) => !IsPlausibleRecipientAddress(r.Address));
  const externalRecipients = allRecipients.filter((r) => {
    const addr = r.Address.trim();
    if (IsUuidIdentifier(addr)) return false;
    if (isChatReply) {
      if (addr.includes('@')) {
        return r.IsExternal && IsAddressExternal(addr, internalDomains, draft.AccountAddress);
      }
      return Boolean(r.IsExternal);
    }
    if (addr.includes('@') && draft.AccountAddress && !IsAddressExternal(addr, internalDomains, draft.AccountAddress)) {
      return false;
    }
    return Boolean(r.IsExternal);
  });
  const serverDemandsExternalConfirm = Boolean(draft.ServerRequiresExternalConfirmation);
  const hasExternal = externalRecipients.length > 0 || serverDemandsExternalConfirm;
  const requireExternalConfirm =
    Boolean(governance.EffectivePolicy.RequireExternalSendConfirm) ||
    Boolean(options?.RequireExternalConfirmation);
  const requiresExternalAck = serverDemandsExternalConfirm || (hasExternal && requireExternalConfirm);
  const effectiveAudienceHash =
    draft.ServerAudienceHash && draft.ServerAudienceHash.trim().length > 0
      ? draft.ServerAudienceHash.trim()
      : null;
  const previewFingerprint = ComputePreviewAudienceHash(allRecipients);

  const canRequestAIDraft = governance.EffectivePolicy.AllowAgentDrafting;
  const aiDraftDisabledReason = canRequestAIDraft
    ? null
    : `AI drafting disabled by ${governance.LockedByTier.AllowAgentDrafting ?? 'Governance'} policy.`;

  const unbackedAttachment = FindUnbackedAttachments(draft)[0] ?? null;

  let blockingReason: string | null = null;
  if (!draft.AccountID.trim()) {
    blockingReason = 'Select a connected account before sending.';
  } else if (!isChatReply && allRecipients.length === 0) {
    blockingReason = 'Add at least one recipient before sending.';
  } else if (invalidRecipient) {
    blockingReason = invalidRecipient.Address.trim()
      ? `Invalid recipient address "${invalidRecipient.Address.trim()}".`
      : 'Recipient is missing a valid address.';
  } else if (draft.Mode === 'compose' && !draft.Subject.trim()) {
    blockingReason = 'Enter a subject before sending.';
  } else if (!draft.BodyPlainText.trim()) {
    blockingReason = 'Write a message before sending.';
  } else if (unbackedAttachment) {
    const isCrossAccountStored =
      draft.Mode === 'compose' &&
      Boolean(
        unbackedAttachment.StoredOnDraftMessageID &&
          draft.SourceDraftMessageID &&
          idsMatchCaseInsensitive(unbackedAttachment.StoredOnDraftMessageID, draft.SourceDraftMessageID) &&
          draft.SourceDraftAccountID &&
          !idsMatchCaseInsensitive(draft.AccountID, draft.SourceDraftAccountID),
      );
    blockingReason = isCrossAccountStored
      ? `Attachment "${unbackedAttachment.FileName}" is stored on the original account's draft. Remove and re-attach it to send from a different account, or switch back to the original account.`
      : `Attachment "${unbackedAttachment.FileName}" has no file content loaded — remove and re-attach it before sending.`;
  } else if (requiresExternalAck && !draft.ExternalAcknowledged) {
    blockingReason = 'Acknowledge external recipients before sending.';
  }

  return {
    CanSend: blockingReason === null,
    HasExternalRecipients: hasExternal,
    ExternalRecipients: externalRecipients,
    RequiresExternalAck: requiresExternalAck,
    EffectiveAudienceHash: effectiveAudienceHash,
    PreviewFingerprint: previewFingerprint,
    CanRequestAIDraft: canRequestAIDraft,
    AIDraftDisabledReason: aiDraftDisabledReason,
    BlockingReason: blockingReason,
  };
}

/** Convert a validated new-message draft into a submission payload. */
export function BuildComposeSubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxComposeSubmission {
  return {
    AccountID: draft.AccountID,
    To: [...draft.To],
    CC: [...draft.CC],
    BCC: [...draft.BCC],
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(draft.BodyHTML && draft.BodyHTML.trim() ? { BodyHTML: draft.BodyHTML } : {}),
    Attachments: [...draft.Attachments],
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: validation.RequiresExternalAck ? draft.ExternalAcknowledged : true,
  };
}

/** Convert a validated thread reply/forward draft into a submission payload. */
export function BuildReplySubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxReplySubmission {
  const messageKind =
    draft.Mode === 'replyAll' ? 'Reply All' : draft.Mode === 'forward' ? 'Forward' : 'Reply';
  return {
    ThreadID: draft.ThreadID ?? '',
    MessageKind: messageKind,
    Recipients: [...draft.To, ...draft.CC, ...draft.BCC],
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(draft.BodyHTML && draft.BodyHTML.trim() ? { BodyHTML: draft.BodyHTML } : {}),
    ...(draft.Attachments.length > 0 ? { Attachments: [...draft.Attachments] } : {}),
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: validation.RequiresExternalAck ? draft.ExternalAcknowledged : true,
  };
}

/** Convert a validated edited draft / cancelled message into an `Inbox.SendDraft` submission payload. */
export function BuildSendDraftSubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxSendDraftSubmission {
  const messageKind: InboxSendDraftSubmission['MessageKind'] =
    draft.Mode === 'compose'
      ? 'Original'
      : draft.Mode === 'replyAll'
        ? 'Reply All'
        : draft.Mode === 'forward'
          ? 'Forward'
          : 'Reply';
  return {
    MessageID: draft.SourceDraftMessageID ?? '',
    AccountID: draft.AccountID,
    ...(draft.ThreadID ? { ThreadID: draft.ThreadID } : {}),
    MessageKind: messageKind,
    Recipients: [...draft.To, ...draft.CC, ...draft.BCC],
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(draft.BodyHTML && draft.BodyHTML.trim() ? { BodyHTML: draft.BodyHTML } : {}),
    Attachments: [...draft.Attachments],
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: validation.RequiresExternalAck ? draft.ExternalAcknowledged : true,
  };
}
