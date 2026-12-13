/**
 * A pre-admission lobby message exchanged between a waiting guest and meeting host/co-host
 * stored in `MeetingWaitingRoomEntry.LobbyMessagesJSON`.
 */
export interface IMeetingWaitingRoomLobbyMessage {
  /** Unique message identifier. */
  MessageID: string;

  /** Role of the author within the waiting room exchange. */
  SenderRole: 'Guest' | 'Host' | 'CoHost';

  /** Display name of the message sender. */
  SenderName: string;

  /** Plain-text message body. */
  Body: string;

  /** ISO-8601 UTC timestamp when the message was posted. */
  SentAt: string;
}
