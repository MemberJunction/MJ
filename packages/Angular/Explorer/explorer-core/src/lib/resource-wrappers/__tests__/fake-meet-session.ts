import type {
  MeetActiveSessionCallbacks,
  MeetActiveSessionRegistration,
  MeetActiveSessionService,
  MeetActiveSessionSnapshot,
} from '@memberjunction/ng-base-application';

/** The `MeetActiveSessionService` surface the Meet resources use. */
type MeetSessionSurface = Pick<
  MeetActiveSessionService,
  | 'Current'
  | 'ImmersiveModeActive'
  | 'HasActiveSession'
  | 'IsSessionOwner'
  | 'RegisterSession'
  | 'UpdateSession'
  | 'SetImmersive'
  | 'UnregisterSession'
  | 'ForceClearSession'
  | 'ReturnToCall'
  | 'ToggleMicrophone'
>;

/**
 * In-memory double of `MeetActiveSessionService` with the same single-owner contract, for logic specs that mock
 * `@angular/core` (so the real `@Injectable` service cannot load). The real service's own spec covers the contract.
 */
export class FakeMeetSession implements MeetSessionSurface {
  public Current: MeetActiveSessionSnapshot | null = null;
  public ImmersiveModeActive = false;
  public Callbacks: MeetActiveSessionCallbacks = {};
  public OwnerToken: string | null = null;
  /** Every `SetImmersive` the owner applied, in order. */
  public ImmersiveHistory: boolean[] = [];

  public HasActiveSession(): boolean {
    return this.Current !== null;
  }

  public IsSessionOwner(ownerToken: string | null | undefined): boolean {
    return !!ownerToken && this.Current !== null && this.OwnerToken === ownerToken;
  }

  public RegisterSession(snapshot: MeetActiveSessionRegistration, ownerToken: string, callbacks: MeetActiveSessionCallbacks = {}): boolean {
    if (!ownerToken || (this.Current !== null && this.OwnerToken !== ownerToken)) {
      return false;
    }
    this.OwnerToken = ownerToken;
    this.Callbacks = callbacks;
    this.Current = { ...snapshot, StartedAt: snapshot.StartedAt ?? 0, DocumentPipOpen: snapshot.DocumentPipOpen ?? false };
    return true;
  }

  public UpdateSession(patch: Partial<MeetActiveSessionSnapshot>, ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken) || !this.Current) {
      return false;
    }
    this.Current = { ...this.Current, ...patch };
    return true;
  }

  public SetImmersive(immersive: boolean, ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken)) {
      return false;
    }
    this.ImmersiveModeActive = immersive;
    this.ImmersiveHistory.push(immersive);
    return true;
  }

  public UnregisterSession(ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken)) {
      return false;
    }
    this.ForceClearSession();
    return true;
  }

  public ForceClearSession(): void {
    this.Current = null;
    this.OwnerToken = null;
    this.Callbacks = {};
    this.ImmersiveModeActive = false;
  }

  public async ReturnToCall(): Promise<void> {
    await this.Callbacks.RestoreCall?.();
  }

  public async ToggleMicrophone(): Promise<void> {
    await this.Callbacks.ToggleMicrophone?.();
  }
}

let fakeOwnerSeq = 0;

/** Stand-in for `CreateMeetSessionOwnerToken` in specs that mock `@memberjunction/ng-base-application`. */
export function FakeCreateMeetSessionOwnerToken(prefix = 'meet-owner'): string {
  fakeOwnerSeq += 1;
  return `${prefix}-${fakeOwnerSeq}`;
}
