/**
 * @fileoverview Server-enforced Remotable Operation `AgentInbox.GetUntrustedMessageSummary`.
 * Returns facts-only metadata, sanitizer status, and enum-validated trust rating for an
 * untrusted/quarantined inbox message — zero raw body or attacker prose leakage.
 * @module @memberjunction/inbox-server
 */

import {
    AGENT_INBOX_GET_UNTRUSTED_SUMMARY_OP_KEY,
    type AgentInboxGetUntrustedSummaryInput,
    type AgentInboxGetUntrustedSummaryOutput,
} from '@memberjunction/ai-core-plus';
import {
    AgentExecutionContext,
    BaseRemotableOperation,
    ProjectEntityValuesForUser,
    RemoteOperationError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ParseUntrustedTrustRatingFromRuleEvaluation } from '../ai/inbox-untrusted-trust-rater';

/** RFC 1035 maximum DNS domain name length (253 octets) capping SenderDomain output. */
const MAX_SENDER_DOMAIN_LENGTH = 253; // RFC 1035 max hostname length prevents unbounded attacker prose leakage

/** Strict multi-label RFC 1035/1123 hostname regex accepting only valid DNS domains. */
const STRICT_SENDER_HOSTNAME_RE =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function extractSafeSenderDomain(rawAddress: string | null | undefined): string | null {
    const trimmed = (rawAddress ?? '').trim().toLowerCase();
    if (!trimmed) {
        return null;
    }
    let candidate = trimmed;
    const openIdx = candidate.lastIndexOf('<');
    const closeIdx = candidate.lastIndexOf('>');
    if (openIdx >= 0 && closeIdx > openIdx && closeIdx === candidate.length - 1) {
        candidate = candidate.slice(openIdx + 1, closeIdx).trim();
    }
    const atIdx = candidate.lastIndexOf('@');
    if (atIdx <= 0 || atIdx >= candidate.length - 1) {
        return null;
    }
    const domain = candidate.slice(atIdx + 1);
    if (domain.length === 0 || domain.length > MAX_SENDER_DOMAIN_LENGTH) {
        return null;
    }
    return STRICT_SENDER_HOSTNAME_RE.test(domain) ? domain : null;
}

function readProjectedStringField(
    projected: Record<string, unknown>,
    fieldName: string,
): string | null {
    const val = projected[fieldName];
    return typeof val === 'string' ? val : null;
}

function deriveHasAttachmentsFromJson(attachmentsJson: string | null | undefined): boolean {
    if (!attachmentsJson || !attachmentsJson.trim()) {
        return false;
    }
    try {
        const parsed: unknown = JSON.parse(attachmentsJson);
        return Array.isArray(parsed) && parsed.length > 0;
    } catch {
        return false;
    }
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_GET_UNTRUSTED_SUMMARY_OP_KEY)
export class AgentInboxGetUntrustedMessageSummaryServerOperation extends BaseRemotableOperation<
    AgentInboxGetUntrustedSummaryInput,
    AgentInboxGetUntrustedSummaryOutput
> {
    public readonly OperationKey = AGENT_INBOX_GET_UNTRUSTED_SUMMARY_OP_KEY;
    public override readonly RequiredScope = 'entity:read';

    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(
        _input: AgentInboxGetUntrustedSummaryInput,
        user: UserInfo,
    ): Promise<boolean> {
        return Boolean(user?.ID && user.IsActive !== false);
    }

    protected override async InternalExecute(
        input: AgentInboxGetUntrustedSummaryInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<AgentInboxGetUntrustedSummaryOutput> {
        const msgId = (input.MessageID ?? '').trim();
        if (!IsValidUUID(msgId)) {
            throw new RemoteOperationError('VALIDATION_ERROR', 'Valid MessageID is required.');
        }

        const msgEntityInfo = provider.EntityByName?.('MJ: Inbox Messages');
        if (msgEntityInfo && !msgEntityInfo.GetUserPermisions(user).CanRead) {
            throw new RemoteOperationError('FORBIDDEN', 'Caller lacks read permission on Inbox Messages.');
        }

        const activeAgentId = AgentExecutionContext.Instance.ActiveAgentID;
        const rv = RunView.FromMetadataProvider(provider);

        // Security (F-39): Align execution context with GetUntrustedInboxSummaryAction — run the
        // server-filtered non-prose metadata query inside RunWithoutAgent so the agent guard does
        // not collide with legitimate agent fact summaries, while strictly pinning to the active
        // agent's dedicated AgentID mailbox when invoked inside an agent run.
        const queryResult = await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
            const readUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
            let agentAccountFilter = '';
            if (activeAgentId) {
                const acctRes = await rv.RunView<{ ID: string; AgentID?: string | null; OwnerUserID?: string | null }>(
                    {
                        EntityName: 'MJ: Inbox Accounts',
                        ExtraFilter:
                            `AgentID = '${EscapeSQLString(activeAgentId)}' AND ` +
                            `OwnerUserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
                        Fields: ['ID', 'AgentID', 'OwnerUserID'],
                        MaxRows: 10,
                        ResultType: 'simple',
                    },
                    readUser,
                );
                if (!acctRes.Success) {
                    throw new RemoteOperationError(
                        'EXECUTION_ERROR',
                        acctRes.ErrorMessage || 'Could not verify agent inbox account.',
                    );
                }
                const ownedAgentAccountIds = (acctRes.Results ?? [])
                    .filter(
                        (a) =>
                            Boolean(a.ID) &&
                            Boolean(a.AgentID && UUIDsEqual(a.AgentID, activeAgentId)) &&
                            Boolean(a.OwnerUserID && UUIDsEqual(a.OwnerUserID, user.ID)),
                    )
                    .map((a) => a.ID);
                if (ownedAgentAccountIds.length === 0) {
                    return null;
                }
                agentAccountFilter = ` AND AccountID IN (${ownedAgentAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
            }

            // Hard "Facts, Not Words" invariant (F-39): NEVER select Subject, SenderName, BodyPlainText,
            // or BodyHTML. Select AttachmentsJSON ONLY to derive a boolean HasAttachments (zero filenames).
            const res = await rv.RunView<{
                ID: string;
                ThreadID: string;
                AccountID: string;
                OwnerUserID: string | null;
                TrustState: string | null;
                SanitizerStatus: string | null;
                RuleEvaluationJSON: string | null;
                SenderAddress: string | null;
                AttachmentsJSON: string | null;
            }>(
                {
                    EntityName: 'MJ: Inbox Messages',
                    ExtraFilter:
                        `ID = '${EscapeSQLString(msgId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'` +
                        agentAccountFilter,
                    Fields: [
                        'ID',
                        'ThreadID',
                        'AccountID',
                        'OwnerUserID',
                        'TrustState',
                        'SanitizerStatus',
                        'RuleEvaluationJSON',
                        'SenderAddress',
                        'AttachmentsJSON',
                    ],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                readUser,
            );
            if (!res.Success) {
                throw new RemoteOperationError('EXECUTION_ERROR', res.ErrorMessage || 'Could not load inbox message.');
            }
            return res.Results?.[0] ?? null;
        });

        const row = queryResult;
        if (!row || !row.OwnerUserID || !UUIDsEqual(row.OwnerUserID, user.ID)) {
            throw new RemoteOperationError('NOT_FOUND', 'Inbox message not found or not accessible.');
        }

        // P2-9: Apply field-level security projection for the calling user because the row
        // was loaded under System context inside RunWithoutAgent.
        const projectedRow = (msgEntityInfo
            ? (ProjectEntityValuesForUser(provider, msgEntityInfo, row, user) ?? row)
            : row) as Record<string, unknown>;

        const rating = ParseUntrustedTrustRatingFromRuleEvaluation(
            readProjectedStringField(projectedRow, 'RuleEvaluationJSON'),
        );
        const senderDomain = extractSafeSenderDomain(
            readProjectedStringField(projectedRow, 'SenderAddress'),
        );
        const trustState = readProjectedStringField(projectedRow, 'TrustState') || 'Untrusted';
        const sanitizerStatus = readProjectedStringField(projectedRow, 'SanitizerStatus') || 'Pending';
        const hasAttachments = deriveHasAttachmentsFromJson(
            readProjectedStringField(projectedRow, 'AttachmentsJSON'),
        );

        const factsSummary = [
            `TrustState=${trustState}`,
            `SanitizerStatus=${sanitizerStatus}`,
            rating ? `TrustRating=${rating.TrustRating} (${rating.RatingReasonCode})` : 'TrustRating=Unrated',
            senderDomain ? `SenderDomain=${senderDomain}` : 'SenderDomain=Unknown',
            `HasAttachments=${hasAttachments}`,
        ].join(' | ');

        return {
            MessageID: row.ID,
            ThreadID: row.ThreadID,
            TrustState: trustState,
            SanitizerStatus: sanitizerStatus,
            TrustRating: rating?.TrustRating ?? null,
            RatingReasonCode: rating?.RatingReasonCode ?? null,
            SenderDomain: senderDomain,
            SubjectLine: null,
            HasAttachments: hasAttachments,
            FactsOnlySummary: factsSummary,
        };
    }
}
