import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJLiveKitRoomComponent } from '@memberjunction/ng-mj-livekit-room';
import { PublicMeetingGuestComponent } from './public-meeting-guest.component';

@Component({
  selector: 'mj-livekit-agent-room',
  standalone: true,
  template: `<div class="stub-lk-room" [attr.data-room]="RoomName ?? ''" [attr.data-token]="PreMintedToken ?? ''"></div>`,
})
class StubLiveKitAgentRoomComponent {
  @Input() public Mode = 'join';
  @Input() public Provider?: GraphQLDataProvider;
  @Input() public RoomName: string | null = null;
  @Input() public Title: string | null = null;
  @Input() public DisplayName: string | null = null;
  @Input() public JoinCode: string | null = null;
  @Input() public RecordingPolicy = 'Allowed';
  @Input() public PreMintedServerUrl: string | null = null;
  @Input() public PreMintedToken: string | null = null;
  @Input() public EnableInvite = false;
  @Input() public EnableEndForAll = false;
  @Input() public IsHost = false;
  @Output() public Disconnected = new EventEmitter<void>();
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

describe('PublicMeetingGuestComponent (/meet/:code & /guest/meet)', () => {
  it('loads public meeting preview by JoinCode, stays Pre-JWT in Waiting Room, then mounts room upon Admission + Recording Consent', async () => {
    const paramSubject = new BehaviorSubject(convertToParamMap({ code: 'ABCD234567' }));
    const querySubject = new BehaviorSubject(convertToParamMap({}));
    let pollCounter = 0;

    const executeGql = vi.fn(async (query: string) => {
      if (query.includes('ResolveGuestMeetingPreview')) {
        return {
          ResolveGuestMeetingPreview: {
            Success: true,
            MeetingID: 'mtg-guest-1',
            Title: 'Customer Briefing',
            Status: 'Live',
            JoinCode: 'ABCD234567',
            AccessPolicy: 'Passcode',
            WaitingRoomEnabled: true,
            RequiresPasscode: true,
            LockState: 'Unlocked',
            RecordingPolicy: 'Automatic',
          },
        };
      }
      if (query.includes('StartGuestMeetingSession')) {
        return {
          StartGuestMeetingSession: {
            Success: true,
            MeetingID: 'mtg-guest-1',
            SessionToken: 'scoped-ml-jwt',
            RequiresWaitingRoom: true,
          },
        };
      }
      if (query.includes('RequestWaitingRoomAdmission')) {
        return {
          RequestWaitingRoomAdmission: {
            Success: true,
            EntryID: 'wr-guest-1',
            Status: 'Waiting',
            SessionNonce: 'nonce-abc',
            LobbyMessages: [],
          },
        };
      }
      if (query.includes('PollGuestAdmissionStatus')) {
        pollCounter++;
        if (pollCounter === 1) {
          return {
            PollGuestAdmissionStatus: {
              Success: true,
              EntryID: 'wr-guest-1',
              Status: 'Waiting',
              LobbyMessages: [],
            },
          };
        }
        return {
          PollGuestAdmissionStatus: {
            Success: true,
            EntryID: 'wr-guest-1',
            Status: 'Admitted',
            RoomName: 'mj-mtg-room-briefing',
            LiveKitUrl: 'wss://livekit.example.com',
            LiveKitToken: 'lk-guest-jwt-admitted',
            ParticipantIdentity: 'guest-wr-guest-1',
            RecordingPolicy: 'Automatic',
          },
        };
      }
      return {};
    });

    TestBed.overrideComponent(PublicMeetingGuestComponent, {
      remove: { imports: [MJLiveKitRoomComponent] },
      add: { imports: [StubLiveKitAgentRoomComponent] },
    });

    const fixture = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: paramSubject.asObservable(),
            queryParamMap: querySubject.asObservable(),
          },
        },
      ],
      inputs: {
        Provider: { ExecuteGQL: executeGql } as unknown as GraphQLDataProvider,
      },
    });
    const inst = fixture.componentInstance;
    await flushMicrotasks();
    fixture.detectChanges();

    expect(inst.Phase).toBe('join-form');
    expect(fixture.nativeElement.querySelector('[data-testid="guest-passcode-input"]')).not.toBeNull();

    inst.DisplayName = 'Clara Visitor';
    inst.Passcode = '948271';
    await inst.SubmitGuestJoin();
    fixture.detectChanges();

    // Waiting Room phase MUST NOT mount <mj-livekit-agent-room> or hold a LiveKit JWT
    expect(inst.Phase).toBe('waiting-room');
    expect(inst.LiveKitToken).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="waiting-room-guest-lobby"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="guest-live-room"]')).toBeNull();

    // First poll: still waiting
    const waitReply = await inst.PollAdmissionBound('wr-guest-1', 'nonce-abc');
    expect(waitReply.Status).toBe('Waiting');
    expect(waitReply.LiveKitToken).toBeUndefined();

    // Second poll returns Admitted -> triggers blocking Recording Consent Modal (Automatic policy)
    const admittedReply = await inst.PollAdmissionBound('wr-guest-1', 'nonce-abc');
    await inst.OnWaitingRoomAdmitted(admittedReply);
    fixture.detectChanges();

    expect(inst.PendingDirectConsentVisible).toBe(true);
    expect(inst.Phase).toBe('waiting-room'); // Room STILL blocked until explicit Recording Consent acceptance
    expect(fixture.nativeElement.querySelector('[data-testid="recording-consent-modal"]')).not.toBeNull();

    // Accepting recording consent mounts the live room with the admitted LiveKit JWT
    inst.OnDirectConsentAccepted();
    fixture.detectChanges();
    expect(inst.PendingDirectConsentVisible).toBe(false);
    expect(inst.Phase).toBe('live');
    expect(inst.LiveKitToken).toBe('lk-guest-jwt-admitted');
    expect(fixture.nativeElement.querySelector('[data-testid="guest-live-room"]')).not.toBeNull();
  });

  it('uses only semantic --mj-* CSS custom properties with zero raw hex/rgb/hsl color literals', () => {
    const src = readFileSync(resolve(__dirname, 'public-meeting-guest.component.ts'), 'utf8');
    expect(/#[0-9a-fA-F]{3,8}\b/.test(src)).toBe(false);
    expect(/\brgba?\s*\(/.test(src)).toBe(false);
    expect(/\bhsla?\s*\(/.test(src)).toBe(false);
  });
});
