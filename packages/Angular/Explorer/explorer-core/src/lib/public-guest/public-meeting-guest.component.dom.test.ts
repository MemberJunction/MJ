import { APP_BASE_HREF } from '@angular/common';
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
import {
  GUEST_MEETING_ENDPOINT_CONFIG,
  PublicMeetingGuestComponent,
} from './public-meeting-guest.component';

@Component({
  selector: 'mj-livekit-agent-room',
  standalone: true,
  template: `<div class="stub-lk-room" [attr.data-room]="RoomName ?? ''" [attr.data-token]="PreMintedToken ?? ''"></div>`,
})
class StubLiveKitAgentRoomComponent {
  @Input() public Mode = 'join';
  @Input() public Provider: GraphQLDataProvider | null = null;
  @Input() public RoomName: string | null = null;
  @Input() public Title: string | null = null;
  @Input() public DisplayName: string | null = null;
  @Input() public LocalIdentityOverride: string | null = null;
  @Input() public JoinCode: string | null = null;
  @Input() public RecordingPolicy = 'Allowed';
  @Input() public IsRecording = false;
  @Input() public PreMintedServerUrl: string | null = null;
  @Input() public PreMintedToken: string | null = null;
  @Input() public EnableInvite = false;
  @Input() public EnableEndForAll = false;
  @Input() public IsHost = false;
  @Input() public InitialSharePolicy = 'Everyone';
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
        MeetingExecutor: { ExecuteGQL: executeGql },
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

  it('uses the admission policy when recording changed during waiting', async () => {
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.Phase = 'waiting-room';
    c.Preview = { Success: true, RecordingPolicy: 'Allowed' };
    await c.OnWaitingRoomAdmitted({
      Success: true,
      Status: 'Admitted',
      RecordingPolicy: 'Automatic',
      RoomName: 'r',
      LiveKitToken: 'fixture',
      ParticipantIdentity: 'guest-1',
    });
    expect(c.PendingDirectConsentVisible).toBe(true);
    expect(c.Phase).toBe('waiting-room');
  });

  it('ignores a stale meeting preview', async () => {
    const replies: Array<() => void> = [];
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.MeetingExecutor = {
      ExecuteGQL: (_query, vars) =>
        new Promise((resolveReply) =>
          replies.push(() =>
            resolveReply({
              ResolveGuestMeetingPreview: {
                Success: true,
                JoinCode: vars?.joinCode,
              },
            }),
          ),
        ),
    };
    c.JoinCode = 'FIRST1';
    const first = c.LoadPreview();
    c.JoinCode = 'SECOND2';
    const second = c.LoadPreview();
    replies[1]();
    await second;
    replies[0]();
    await first;
    expect(c.JoinCode).toBe('SECOND2');
  });

  it('ignores stale waiting-room poll responses after switching to a new WaitingRoomEntryID', async () => {
    let releasePoll!: () => void;
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.WaitingRoomEntryID = 'entry-old';
    c.WaitingRoomSessionNonce = 'nonce-old';
    c.MeetingExecutor = {
      ExecuteGQL: () =>
        new Promise((resolveReply) => {
          releasePoll = () =>
            resolveReply({
              PollGuestAdmissionStatus: { Success: true, EntryID: 'entry-old', Status: 'Denied', DecisionNote: 'old denial' },
            });
        }),
    };

    const stalePollPromise = c.PollAdmissionBound('entry-old', 'nonce-old');
    c.WaitingRoomEntryID = 'entry-new';
    c.WaitingRoomSessionNonce = 'nonce-new';
    releasePoll();
    const res = await stalePollPromise;
    expect(res.Success).toBe(false);
    expect(res.ErrorCode).toBe('STALE_WAITING_ROOM_POLL');
  });

  it('forwards ScreenSharePolicy (Disabled / HostOnly) and authoritative AdmittedRecordingPolicy into the guest room', () => {
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.Preview = { Success: true, RecordingPolicy: 'Allowed', ScreenSharePolicy: 'Disabled' };
    c.AdmittedRecordingPolicy = 'Automatic';
    expect(c.EffectiveSharePolicy).toBe('Disabled');
    expect(c.EffectiveRecordingPolicy).toBe('Automatic');

    c.Preview = { Success: true, RecordingPolicy: 'Allowed', ScreenSharePolicy: 'HostOnly' };
    expect(c.EffectiveSharePolicy).toBe('HostOnly');
  });

  it('resolves standalone GraphQL endpoint from GUEST_MEETING_ENDPOINT_CONFIG separate origin', async () => {
    const fetchSpy = vi.fn(async () => ({
      json: async () => ({ data: { ResolveGuestMeetingPreview: { Success: true, JoinCode: 'CODE1' } } }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const fOrigin = RenderComponentFixture(PublicMeetingGuestComponent, {
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: new BehaviorSubject(convertToParamMap({})),
              queryParamMap: new BehaviorSubject(convertToParamMap({})),
            },
          },
          { provide: GUEST_MEETING_ENDPOINT_CONFIG, useValue: { GRAPHQL_URI: 'https://api.partner.example/graphql' } },
        ],
      });
      fOrigin.componentInstance.JoinCode = 'CODE1';
      await fOrigin.componentInstance.LoadPreview();
      expect((fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe('https://api.partner.example/graphql');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves standalone GraphQL endpoint from GUEST_MEETING_ENDPOINT_CONFIG custom path', async () => {
    const fetchSpy = vi.fn(async () => ({
      json: async () => ({ data: { ResolveGuestMeetingPreview: { Success: true, JoinCode: 'CODE1' } } }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const fCustomPath = RenderComponentFixture(PublicMeetingGuestComponent, {
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: new BehaviorSubject(convertToParamMap({})),
              queryParamMap: new BehaviorSubject(convertToParamMap({})),
            },
          },
          { provide: GUEST_MEETING_ENDPOINT_CONFIG, useValue: { GRAPHQL_PATH: '/api/v2/graphql' } },
        ],
      });
      fCustomPath.componentInstance.JoinCode = 'CODE1';
      await fCustomPath.componentInstance.LoadPreview();
      expect(String((fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])).toMatch(/\/api\/v2\/graphql$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves standalone GraphQL endpoint relative to non-root APP_BASE_HREF fallback', async () => {
    const fetchSpy = vi.fn(async () => ({
      json: async () => ({ data: { ResolveGuestMeetingPreview: { Success: true, JoinCode: 'CODE1' } } }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const fSubpath = RenderComponentFixture(PublicMeetingGuestComponent, {
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: new BehaviorSubject(convertToParamMap({})),
              queryParamMap: new BehaviorSubject(convertToParamMap({})),
            },
          },
          { provide: APP_BASE_HREF, useValue: '/explorer-subpath/' },
        ],
      });
      fSubpath.componentInstance.JoinCode = 'CODE1';
      await fSubpath.componentInstance.LoadPreview();
      expect(String((fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])).toMatch(/\/explorer-subpath\/graphql$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('forwards GuestParticipantIdentity to mounted live room after accepting direct consent so modal does not re-open', async () => {
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.Phase = 'waiting-room';
    c.Preview = { Success: true, RecordingPolicy: 'Automatic' };
    await c.OnWaitingRoomAdmitted({
      Success: true,
      Status: 'Admitted',
      RecordingPolicy: 'Automatic',
      RoomName: 'consent-once-room',
      LiveKitUrl: 'wss://example.test',
      LiveKitToken: 'fixture',
      ParticipantIdentity: 'guest-wr-77',
    });
    expect(c.PendingDirectConsentVisible).toBe(true);

    c.OnDirectConsentAccepted();
    expect(c.PendingDirectConsentVisible).toBe(false);
    expect(c.Phase).toBe('live');
    expect(c.GuestParticipantIdentity).toBe('guest-wr-77');
  });

  it('B-P0-2: triggers blocking consent when IsRecording is true even under Allowed policy and propagates AdmittedIsRecording', async () => {
    const f = RenderComponentFixture(PublicMeetingGuestComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({})),
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
          },
        },
      ],
    });
    const c = f.componentInstance;
    c.Phase = 'waiting-room';
    c.Preview = { Success: true, RecordingPolicy: 'Allowed' };
    await c.OnWaitingRoomAdmitted({
      Success: true,
      Status: 'Admitted',
      RecordingPolicy: 'Allowed',
      IsRecording: true,
      RoomName: 'active-rec-room',
      LiveKitUrl: 'wss://example.test',
      LiveKitToken: 'fixture',
      ParticipantIdentity: 'guest-wr-88',
    });
    expect(c.PendingDirectConsentVisible).toBe(true);
    expect(c.AdmittedIsRecording).toBe(true);
  });

  it('B-P1-3: loads /guest/meet#token=<jwt> preview automatically, strips #token via replaceState, uses subpath SignInUrl, and never overwrites MAGIC_LINK_TOKEN_STORAGE_KEY on ad-hoc join', async () => {
    const { MAGIC_LINK_TOKEN_STORAGE_KEY } = await import('@memberjunction/ng-auth-services');
    window.sessionStorage.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, 'existing-magic-link-jwt');
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    const origHash = window.location.hash;
    window.location.hash = '#token=ml-invite-jwt-999';

    const executeGql = vi.fn(async (query: string) => {
      if (query.includes('ResolveGuestMeetingPreview')) {
        return {
          ResolveGuestMeetingPreview: {
            Success: true,
            MeetingID: 'mtg-ml-1',
            Title: 'Magic Link Room',
            Status: 'Live',
            AccessPolicy: 'MagicLink',
            WaitingRoomEnabled: true,
          },
        };
      }
      if (query.includes('StartGuestMeetingSession')) {
        return {
          StartGuestMeetingSession: {
            Success: true,
            MeetingID: 'mtg-adhoc-1',
            SessionToken: 'adhoc-guest-jwt',
            RequiresWaitingRoom: true,
          },
        };
      }
      if (query.includes('RequestWaitingRoomAdmission')) {
        return {
          RequestWaitingRoomAdmission: {
            Success: true,
            EntryID: 'wr-1',
            Status: 'Waiting',
            SessionNonce: 'nonce-1',
          },
        };
      }
      return {};
    });

    try {
      const f = RenderComponentFixture(PublicMeetingGuestComponent, {
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: new BehaviorSubject(convertToParamMap({})),
              queryParamMap: new BehaviorSubject(convertToParamMap({})),
            },
          },
          { provide: APP_BASE_HREF, useValue: '/explorer-sub/' },
        ],
        inputs: {
          MeetingExecutor: { ExecuteGQL: executeGql },
        },
      });
      await flushMicrotasks();
      f.detectChanges();

      expect(f.componentInstance.Phase).toBe('join-form');
      expect(replaceStateSpy).toHaveBeenCalled();
      expect(f.componentInstance.SignInUrl).toBe('/explorer-sub/');

      // Ad-hoc join with JoinCode must NOT overwrite MAGIC_LINK_TOKEN_STORAGE_KEY
      window.sessionStorage.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, 'preserve-me-jwt');
      f.componentInstance.JoinCode = 'ADHOC12345';
      f.componentInstance.DisplayName = 'AdHoc Guest';
      await f.componentInstance.SubmitGuestJoin();
      expect(window.sessionStorage.getItem(MAGIC_LINK_TOKEN_STORAGE_KEY)).toBe('preserve-me-jwt');
      expect(window.sessionStorage.getItem('mj_guest_meeting_token:mtg-adhoc-1')).toBe('adhoc-guest-jwt');
    } finally {
      window.location.hash = origHash;
      replaceStateSpy.mockRestore();
      window.sessionStorage.clear();
    }
  });

  it('B-P1-5: guards late PlayConsentChime resolution after ResetToJoinForm so stale modal never opens', async () => {
    const { RecordingPolicyService } = await import('@memberjunction/ng-mj-livekit-room');
    let releaseChime!: (val: boolean) => void;
    const playSpy = vi
      .spyOn(RecordingPolicyService.prototype, 'PlayConsentChime')
      .mockImplementation(() => new Promise<boolean>((r) => { releaseChime = r; }));

    try {
      const f = RenderComponentFixture(PublicMeetingGuestComponent, {
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: new BehaviorSubject(convertToParamMap({})),
              queryParamMap: new BehaviorSubject(convertToParamMap({})),
            },
          },
        ],
      });
      const c = f.componentInstance;
      c.Preview = { Success: true, RecordingPolicy: 'Automatic' };
      const pending = c.OnWaitingRoomAdmitted({
        Success: true,
        Status: 'Admitted',
        RecordingPolicy: 'Automatic',
        RoomName: 'race-room',
        LiveKitToken: 'jwt-1',
        ParticipantIdentity: 'guest-race',
      });
      c.ResetToJoinForm();
      releaseChime(true);
      await pending;
      expect(c.PendingDirectConsentVisible).toBe(false);
    } finally {
      playSpy.mockRestore();
    }
  });
});
