import { BaseSingleton, UUIDSet } from '@memberjunction/global';

/**
 * Instant meetings minted for a Green Room that nobody has joined yet, handed from the widget that created one (e.g.
 * Quick Launch) to the Meet surface that opens its Green Room. The surface adopts the id so abandoning the Green Room
 * (Back, another meeting, tab closed) ends the meeting instead of leaving an orphaned `Live` meeting behind.
 */
export class MeetPendingInstantMeetings extends BaseSingleton<MeetPendingInstantMeetings> {
  private readonly pending = new UUIDSet();

  protected constructor() {
    super();
  }

  /** The process-wide registry. */
  public static get Instance(): MeetPendingInstantMeetings {
    return super.getInstance<MeetPendingInstantMeetings>();
  }

  /** Records a freshly minted, not-yet-joined instant meeting. */
  public Register(meetingId: string): void {
    if (meetingId?.trim()) {
      this.pending.Add(meetingId.trim());
    }
  }

  /** Whether `meetingId` is a registered pending instant meeting. */
  public Has(meetingId: string | null | undefined): boolean {
    return !!meetingId && this.pending.Has(meetingId);
  }

  /** Removes and returns whether `meetingId` was pending (the Meet surface adopts it). */
  public Take(meetingId: string | null | undefined): boolean {
    if (!this.Has(meetingId) || !meetingId) {
      return false;
    }
    this.pending.Delete(meetingId);
    return true;
  }
}
