import type { PendingAttachment } from '@memberjunction/ng-composer';

/** A local send attempt. An uploading row has a provisional DetailID until its attachments succeed. */
export interface ChatSendProgress {
  AttemptID: string;
  ConversationID: string;
  UserID: string;
  BranchID?: string | null;
  Text: string;
  Attachments: PendingAttachment[];
  Stage: 'sending' | 'uploading' | 'saved' | 'routing' | 'settled' | 'failed' | 'cancelled';
  DetailID?: string;
  ErrorMessage?: string;
}
