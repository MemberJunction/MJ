/**
 * Comment-thread deep-link payload passed from a record tab's query params into
 * `<mj-single-record>` and `<mj-entity-form-host>`.
 */
export interface RecordCommentDeepLink {
  ConversationID?: string;
  ConversationDetailID?: string;
  AnchorType?: string;
  AnchorKey?: string;
  SuggestionID?: string;
}

function readTrimmedParam(params: Record<string, string>, key: string): string | undefined {
  const raw = params[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Extracts a {@link RecordCommentDeepLink} from a tab's URL query params, or returns `null`
 * when none of the canonical comment-anchor params are present.
 */
export function BuildRecordCommentDeepLink(
  params: Record<string, string> | null | undefined
): RecordCommentDeepLink | null {
  if (!params) {
    return null;
  }
  const conversationId = readTrimmedParam(params, 'conversationId');
  const conversationDetailId = readTrimmedParam(params, 'conversationDetailId');
  const anchorType = readTrimmedParam(params, 'anchorType');
  const anchorKey = readTrimmedParam(params, 'anchorKey');
  const suggestionId = readTrimmedParam(params, 'suggestionId');

  if (!conversationId && !conversationDetailId && !anchorType && !anchorKey && !suggestionId) {
    return null;
  }

  const link: RecordCommentDeepLink = {};
  if (conversationId) link.ConversationID = conversationId;
  if (conversationDetailId) link.ConversationDetailID = conversationDetailId;
  if (anchorType) link.AnchorType = anchorType;
  if (anchorKey) link.AnchorKey = anchorKey;
  if (suggestionId) link.SuggestionID = suggestionId;
  return link;
}

/** Returns true when two comment deep-link payloads describe the exact same target. */
export function RecordCommentDeepLinksEqual(
  a: RecordCommentDeepLink | null,
  b: RecordCommentDeepLink | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.ConversationID === b.ConversationID &&
    a.ConversationDetailID === b.ConversationDetailID &&
    a.AnchorType === b.AnchorType &&
    a.AnchorKey === b.AnchorKey &&
    a.SuggestionID === b.SuggestionID
  );
}
