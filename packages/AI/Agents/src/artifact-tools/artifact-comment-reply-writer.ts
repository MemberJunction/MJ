import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJConversationDetailEntityExtended } from '@memberjunction/core-entities';

/** Parameters for persisting a human or server-authored AI reply on an anchored artifact thread. */
export interface SaveCommentReplyDetailArgs {
    Provider: IMetadataProvider;
    User: UserInfo;
    ConversationID: string;
    Message: string;
    IsAgentReply: boolean;
}

/**
 * Persists a reply or resolution note to `MJ: Conversation Details`.
 * Marks server-authored AI replies per A19 before calling `Save()`.
 */
export async function SaveCommentReplyDetail(
    args: SaveCommentReplyDetailArgs
): Promise<{ Detail: MJConversationDetailEntityExtended; Saved: boolean }> {
    const detail = await args.Provider.GetEntityObject<MJConversationDetailEntityExtended>(
        'MJ: Conversation Details',
        args.User
    );
    detail.NewRecord();
    detail.ConversationID = args.ConversationID;
    detail.UserID = args.User.ID;
    detail.Role = args.IsAgentReply ? 'AI' : 'User';
    if (args.IsAgentReply) {
        // A19: server-authored AI replies must be marked before Save() so the conversation detail gate accepts them.
        detail.MarkServerAuthoredReply();
    }
    detail.Message = args.Message;
    const saved = await detail.Save();
    return { Detail: detail, Saved: saved };
}
