import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { WaitingRoomAdmissionResult, WaitingRoomEntryInfo } from '@memberjunction/graphql-dataprovider';
import { MJWaitingRoomLobbyComponent } from './waiting-room-lobby.component';

describe('MJWaitingRoomLobbyComponent (Pre-JWT Guest Lobby & Host Queue)', () => {
  it('stays in Waiting state without emitting LiveKit token while server returns Status === Waiting', async () => {
    const pollHandler = vi.fn(async (): Promise<WaitingRoomAdmissionResult> => ({
      Success: true,
      EntryID: 'wr-1',
      Status: 'Waiting',
      LobbyMessages: [
        {
          MessageID: 'm-1',
          SenderRole: 'Host',
          SenderName: 'Alice Host',
          Body: 'Starting in 1 minute!',
          SentAt: '2026-12-13T10:00:00Z',
        },
      ],
    }));

    const fixture = renderComponentFixture(MJWaitingRoomLobbyComponent, {
      inputs: {
        Mode: 'guest',
        MeetingTitle: 'Partner Demo',
        EntryID: 'wr-1',
        SessionNonce: 'nonce-1',
        Status: 'Waiting',
        AutoPoll: false,
        PollStatusHandler: pollHandler,
      },
    });
    const inst = fixture.componentInstance;
    const admittedEvents: WaitingRoomAdmissionResult[] = [];
    inst.Admitted.subscribe((ev) => admittedEvents.push(ev));

    await inst.PollOnce();
    fixture.detectChanges();

    expect(pollHandler).toHaveBeenCalledWith('wr-1', 'nonce-1');
    expect(inst.Status).toBe('Waiting');
    expect(admittedEvents).toHaveLength(0);
    expect(fixture.nativeElement.querySelector('[data-testid="waiting-room-lobby-messages"]')?.textContent).toContain('Starting in 1 minute!');
  });

  it('emits Admitted ONLY once server returns Status === Admitted with LiveKitToken and RoomName', async () => {
    const pollHandler = vi.fn(async (): Promise<WaitingRoomAdmissionResult> => ({
      Success: true,
      EntryID: 'wr-1',
      Status: 'Admitted',
      RoomName: 'mj-mtg-room-99',
      LiveKitToken: 'lk-guest-jwt-123',
      LiveKitUrl: 'wss://livekit.example.com',
    }));

    const fixture = renderComponentFixture(MJWaitingRoomLobbyComponent, {
      inputs: {
        Mode: 'guest',
        MeetingTitle: 'Partner Demo',
        EntryID: 'wr-1',
        SessionNonce: 'nonce-1',
        Status: 'Waiting',
        AutoPoll: false,
        PollStatusHandler: pollHandler,
      },
    });
    const inst = fixture.componentInstance;
    const admittedEvents: WaitingRoomAdmissionResult[] = [];
    inst.Admitted.subscribe((ev) => admittedEvents.push(ev));

    await inst.PollOnce();
    expect(admittedEvents).toHaveLength(1);
    expect(admittedEvents[0].LiveKitToken).toBe('lk-guest-jwt-123');
    expect(admittedEvents[0].RoomName).toBe('mj-mtg-room-99');
  });

  it('renders Host Waiting Room queue and emits Admit, AdmitAll, and Deny/Ban events', () => {
    const entries: WaitingRoomEntryInfo[] = [
      {
        ID: 'wr-10',
        MeetingID: 'mtg-1',
        GuestDisplayName: 'Clara Guest',
        GuestEmail: 'clara@external.org',
        Status: 'Waiting',
        RequestedAt: '2026-12-13T10:00:00Z',
        LobbyMessages: [
          {
            MessageID: 'msg-1',
            SenderRole: 'Guest',
            SenderName: 'Clara Guest',
            Body: 'Here for review',
            SentAt: '2026-12-13T10:00:05Z',
          },
        ],
      },
    ];

    const fixture = renderComponentFixture(MJWaitingRoomLobbyComponent, {
      inputs: {
        Mode: 'host',
        WaitingEntries: entries,
      },
    });
    const inst = fixture.componentInstance;
    const admittedIds: string[] = [];
    let admitAllClicks = 0;
    const deniedEvents: Array<{ EntryID: string; Ban: boolean }> = [];

    inst.AdmitEntryRequested.subscribe((id) => admittedIds.push(id));
    inst.AdmitAllRequested.subscribe(() => {
      admitAllClicks++;
    });
    inst.DenyEntryRequested.subscribe((ev) => deniedEvents.push(ev));

    (fixture.nativeElement.querySelector('[data-testid="admit-entry-wr-10"]') as HTMLButtonElement).click();
    (fixture.nativeElement.querySelector('[data-testid="admit-all-waiting-btn"]') as HTMLButtonElement).click();
    (fixture.nativeElement.querySelector('[data-testid="ban-waiting-entry-wr-10"]') as HTMLButtonElement).click();

    expect(admittedIds).toEqual(['wr-10']);
    expect(admitAllClicks).toBe(1);
    expect(deniedEvents).toEqual([{ EntryID: 'wr-10', Ban: true }]);
  });

  it('uses only semantic --mj-* CSS custom properties with zero raw hex/rgb/hsl color literals', () => {
    const src = readFileSync(resolve(__dirname, 'waiting-room-lobby.component.ts'), 'utf8');
    expect(/#[0-9a-fA-F]{3,8}\b/.test(src)).toBe(false);
    expect(/\brgba?\s*\(/.test(src)).toBe(false);
    expect(/\bhsla?\s*\(/.test(src)).toBe(false);
  });

  it('B-P1-4: preserves DraftMessage when SendLobbyMessageHandler returns null and guards destroyed state', async () => {
    let resolvePending!: (val: WaitingRoomEntryInfo['LobbyMessages'] | null) => void;
    const failingHandler = vi.fn(async () => null);
    const fixture = renderComponentFixture(MJWaitingRoomLobbyComponent, {
      inputs: {
        Mode: 'guest',
        MeetingTitle: 'Partner Demo',
        EntryID: 'wr-1',
        SessionNonce: 'nonce-1',
        Status: 'Waiting',
        AutoPoll: false,
        SendLobbyMessageHandler: failingHandler,
      },
    });
    const inst = fixture.componentInstance;
    inst.DraftMessage = 'Keep this draft on failure';
    await inst.SendLobbyMessage();
    expect(inst.DraftMessage).toBe('Keep this draft on failure');
    expect(inst.SendingMessage).toBe(false);

    // Late resolution after destroy must not throw or mutate LobbyMessages
    inst.SendLobbyMessageHandler = () =>
      new Promise((resolveReply) => {
        resolvePending = resolveReply;
      });
    const inFlight = inst.SendLobbyMessage();
    inst.ngOnDestroy();
    resolvePending([
      {
        MessageID: 'late-1',
        SenderRole: 'Guest',
        SenderName: 'Guest',
        Body: 'Late msg',
        SentAt: '2026-12-13T10:00:00Z',
      },
    ]);
    await inFlight;
    expect(inst.LobbyMessages).toEqual([]);
  });
});
