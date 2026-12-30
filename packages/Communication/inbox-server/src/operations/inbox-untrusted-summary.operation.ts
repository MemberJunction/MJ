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
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass } from '@memberjunction/global';
import { ParseUntrustedTrustRatingFromRuleEvaluation } from '../ai/inbox-untrusted-trust-rater';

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

        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{
            ID: string;
            ThreadID: string;
            TrustState: string | null;
            SanitizerStatus: string | null;
            RuleEvaluationJSON: string | null;
            SenderAddress: string | null;
            Subject: string | null;
            HasAttachments: boolean | null;
        }>(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `ID = '${EscapeSQLString(msgId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
                Fields: [
                    'ID',
                    'ThreadID',
                    'TrustState',
                    'SanitizerStatus',
                    'RuleEvaluationJSON',
                    'SenderAddress',
                    'Subject',
                    'HasAttachments',
                ],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );

        if (!res.Success) {
            throw new RemoteOperationError('EXECUTION_ERROR', res.ErrorMessage || 'Could not load inbox message.');
        }
        const row = res.Results?.[0];
        if (!row) {
            throw new RemoteOperationError('NOT_FOUND', 'Inbox message not found or not accessible.');
        }

        const rating = ParseUntrustedTrustRatingFromRuleEvaluation(row.RuleEvaluationJSON);
        const senderAddr = (row.SenderAddress ?? '').trim().toLowerCase();
        const atIdx = senderAddr.indexOf('@');
        const senderDomain = atIdx > 0 && atIdx < senderAddr.length - 1 ? senderAddr.slice(atIdx + 1) : null;
        const trustState = row.TrustState || 'Untrusted';
        const sanitizerStatus = row.SanitizerStatus || 'Pending';

        const factsSummary = [
            `TrustState=${trustState}`,
            `SanitizerStatus=${sanitizerStatus}`,
            rating ? `TrustRating=${rating.TrustRating} (${rating.RatingReasonCode})` : 'TrustRating=Unrated',
            senderDomain ? `SenderDomain=${senderDomain}` : 'SenderDomain=Unknown',
            `HasAttachments=${Boolean(row.HasAttachments)}`,
        ].join(' | ');

        return {
            MessageID: row.ID,
            ThreadID: row.ThreadID,
            TrustState: trustState,
            SanitizerStatus: sanitizerStatus,
            TrustRating: rating?.TrustRating ?? null,
            RatingReasonCode: rating?.RatingReasonCode ?? null,
            SenderDomain: senderDomain,
            SubjectLine: row.Subject ?? null,
            HasAttachments: Boolean(row.HasAttachments),
            FactsOnlySummary: factsSummary,
        };
    }
}
