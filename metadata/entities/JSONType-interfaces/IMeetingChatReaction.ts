/**
 * Reaction entry stored in `MeetingChatMessage.ReactionsJSON` representing
 * an emoji reaction toggled by a meeting participant.
 */
export interface IMeetingChatReaction {
    /** Emoji glyph (e.g. `👍`, `❤️`, `🎉`). */
    Emoji: string;

    /** Authenticated `MJ: Users` ID of the reacting participant, when available. */
    UserID?: string;

    /** LiveKit participant identity of the reacting participant. */
    Identity: string;

    /** Display name of the reacting participant. */
    DisplayName: string;

    /** ISO-8601 UTC timestamp when the reaction was added. */
    CreatedAt: string;
}
