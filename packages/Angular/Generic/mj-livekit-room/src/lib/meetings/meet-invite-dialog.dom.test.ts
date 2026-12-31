import '@angular/compiler';
import { ChangeDetectorRef } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { GraphQLMeetingClient } from '@memberjunction/graphql-dataprovider';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import {
  DescribeMeetGuestAccess,
  IsValidMeetInviteEmail,
  MEET_INVITE_SEARCH_DEBOUNCE_MS,
  MJMeetInviteDialogComponent,
  type MeetInviteDeliveryRow,
  type MeetInviteDispatchRequest,
  type MeetInviteDispatchResult,
} from './meet-invite-dialog.component';

/** Typed test double: only `CurrentUser` is read by the dialog. */
const PROVIDER_DOUBLE: Pick<IMetadataProvider, 'CurrentUser'> = {
  CurrentUser: new UserInfo(undefined, { ID: 'user-host', Name: 'Elena Vance', Email: 'elena@example.org' }),
};
const PROVIDER = PROVIDER_DOUBLE as IMetadataProvider;
/** The meeting-client calls the dialog makes. */
type InviteClientDouble = Partial<Pick<GraphQLMeetingClient, 'UpdateMeeting' | 'CreateMeetingGuestInvite'>>;
const asMeetingClient = (double: InviteClientDouble): GraphQLMeetingClient => double as GraphQLMeetingClient;

const USERS = [
  { ID: 'user-host', Name: 'Elena Vance', Email: 'elena@example.org' },
  { ID: 'user-marcus', Name: 'Marcus Chen', Email: 'marcus@example.org' },
  { ID: 'user-priya', Name: 'Priya Nair', Email: 'priya@example.org' },
];

function rerender(f: { componentRef: { injector: { get: (t: typeof ChangeDetectorRef) => ChangeDetectorRef } }; detectChanges: () => void }): void {
  f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
  f.detectChanges();
}

describe('<mj-meet-invite-dialog> (MJ Meet 2.0 Invite People)', () => {
  let runViewSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    runViewSpy = vi.fn(async (_params: RunViewParams) => ({ Success: true, Results: USERS }) as RunViewResult);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as Pick<RunView, 'RunView'> as RunView);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  function render(inputs: Record<string, unknown> = {}) {
    return renderComponentFixture(MJMeetInviteDialogComponent, {
      inputs: {
        Provider: PROVIDER,
        Visible: true,
        MeetingID: 'mtg-invite-1',
        MeetingTitle: 'Acme Corp — Q4 Enterprise Renewal',
        JoinUrl: 'https://meet.example.org/meet/Q4RENEW2026',
        GuestLinkUrl: 'https://meet.example.org/guest/redeem?token=abc',
        AccessPolicy: 'MagicLink',
        WaitingRoomEnabled: true,
        ...inputs,
      },
    });
  }

  it('renders as a self-contained modal with an access/waiting-room summary and distinct guest vs join links', () => {
    const f = render();
    expect(query(f, 'mj-dialog')).not.toBeNull();
    expect(f.nativeElement.textContent).toContain('Invite people to Acme Corp — Q4 Enterprise Renewal');
    expect((query(f, '[data-testid="invite-guest-link"]') as HTMLInputElement).value).toBe('https://meet.example.org/guest/redeem?token=abc');
    expect((query(f, '[data-testid="invite-join-link"]') as HTMLInputElement).value).toBe('https://meet.example.org/meet/Q4RENEW2026');
    const summary = query(f, '[data-testid="invite-access-summary"]')?.textContent ?? '';
    expect(summary).toContain('magic link');
    expect(summary).toContain('waiting room until a host admits them');
  });

  it('debounces the teammate search, escapes LIKE wildcards, narrows fields, and hides the current user', async () => {
    vi.useFakeTimers();
    const f = render();
    const dialog = f.componentInstance;
    dialog.OnQueryChange('M');
    dialog.OnQueryChange('Ma');
    dialog.OnQueryChange('Mar_%');
    expect(runViewSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MEET_INVITE_SEARCH_DEBOUNCE_MS);
    expect(runViewSpy).toHaveBeenCalledTimes(1);
    const params = runViewSpy.mock.calls[0][0] as RunViewParams;
    expect(params.EntityName).toBe('MJ: Users');
    expect(params.ResultType).toBe('simple');
    expect(params.Fields).toEqual(['ID', 'Name', 'Email']);
    expect(params.ExtraFilter).toContain("Name LIKE '%Mar\\_\\%%' ESCAPE '\\'");
    expect(params.ExtraFilter).toContain('IsActive = 1');
    expect(dialog.UserMatches.map((u) => u.ID)).toEqual(['user-marcus', 'user-priya']);
  });

  it('skips the search below the minimum length and ignores a stale response', async () => {
    vi.useFakeTimers();
    const f = render({ ExcludeUserIDs: ['USER-PRIYA'] });
    const dialog = f.componentInstance;
    dialog.OnQueryChange('m');
    await vi.advanceTimersByTimeAsync(MEET_INVITE_SEARCH_DEBOUNCE_MS);
    expect(runViewSpy).not.toHaveBeenCalled();

    let releaseFirst!: (r: RunViewResult) => void;
    runViewSpy.mockImplementationOnce(() => new Promise<RunViewResult>((resolve) => (releaseFirst = resolve)));
    const first = dialog.SearchUsers('marc');
    const second = await dialog.SearchUsers('priy');
    releaseFirst({ Success: true, Results: [{ ID: 'user-stale', Name: 'Stale', Email: null }] } as RunViewResult);
    await first;
    // Excluded (case-insensitive UUID match) and current user both filtered; the stale result never lands.
    expect(second.map((u) => u.ID)).toEqual(['user-marcus']);
    expect(dialog.UserMatches.map((u) => u.ID)).toEqual(['user-marcus']);
  });

  it('validates external emails, offers the guest option for valid ones, and stages on Enter', () => {
    expect(IsValidMeetInviteEmail('priya@acme.example')).toBe(true);
    expect(IsValidMeetInviteEmail('priya@acme')).toBe(false);
    expect(IsValidMeetInviteEmail('pri ya@acme.example')).toBe(false);
    expect(IsValidMeetInviteEmail('a@b@acme.example')).toBe(false);
    expect(IsValidMeetInviteEmail('@acme.example')).toBe(false);

    const f = render();
    const dialog = f.componentInstance;
    dialog.OnQueryChange('marcus@acme');
    dialog.OnQueryEnter(new Event('keydown'));
    rerender(f);
    expect(query(f, '[data-testid="invite-email-error"]')?.textContent).toContain('not a valid email address');
    expect(dialog.Staged).toHaveLength(0);

    dialog.OnQueryChange('marcus@acme.example');
    rerender(f);
    expect(query(f, '[data-testid="invite-external-option"]')).not.toBeNull();
    dialog.OnQueryEnter(new Event('keydown'));
    rerender(f);
    expect(dialog.Staged).toEqual([{ Kind: 'external', UserID: null, Email: 'marcus@acme.example', Name: null }]);
    expect(dialog.Query).toBe('');
    expect(query(f, '[data-testid="invite-staged"]')).not.toBeNull();
  });

  it('sends staged invites through a host dispatcher with immediate sending → sent / failed feedback', async () => {
    const releases = new Map<string, (r: MeetInviteDispatchResult) => void>();
    const dispatcher = vi.fn(
      (req: MeetInviteDispatchRequest) => new Promise<MeetInviteDispatchResult>((resolve) => releases.set(req.Recipient.Email ?? '', resolve)),
    );
    const f = render({ InviteDispatcher: dispatcher });
    const dialog = f.componentInstance;
    dialog.StageUser(USERS[1]);
    dialog.OnQueryChange('external@acme.example');
    dialog.StageExternalEmail();
    const delivered: MeetInviteDeliveryRow[] = [];
    dialog.InviteDelivered.subscribe((d) => delivered.push(d));

    const sending = dialog.SendInvites();
    rerender(f);
    expect(dialog.Deliveries.map((d) => d.Status)).toEqual(['sending', 'sending']);
    expect(query(f, '[data-testid="invite-deliveries"]')?.textContent).toContain('Sending');
    expect(dispatcher.mock.calls[0][0]).toEqual(
      expect.objectContaining({ MeetingID: 'mtg-invite-1', GuestLinkUrl: 'https://meet.example.org/guest/redeem?token=abc' }),
    );

    releases.get('marcus@example.org')?.({ Success: true });
    releases.get('external@acme.example')?.({ Success: false, ErrorMessage: 'Mailbox rejected' });
    await sending;
    rerender(f);
    expect(dialog.Deliveries.map((d) => [d.Key, d.Status])).toEqual([
      ['user:user-marcus', 'sent'],
      ['email:external@acme.example', 'failed'],
    ]);
    expect(query(f, '[data-testid="invite-delivery-email:external@acme.example"]')?.textContent).toContain('Mailbox rejected');
    expect(delivered).toHaveLength(2);
    expect(dialog.Staged).toHaveLength(0);
  });

  it('defaults to the meeting API and reports honestly: Added to meeting / Guest invite emailed (H8)', async () => {
    const client = {
      UpdateMeeting: vi.fn().mockResolvedValue({ Success: true }),
      CreateMeetingGuestInvite: vi.fn().mockResolvedValue({ Success: true, RedemptionUrl: 'https://meet.example.org/guest/x', EmailSent: true }),
    };
    const f = render({ MeetingClientOverride: asMeetingClient(client) });
    const dialog = f.componentInstance;
    dialog.StageUser(USERS[2]);
    dialog.OnQueryChange('marcus@acme.example');
    dialog.StageExternalEmail();
    await dialog.SendInvites();
    expect(client.UpdateMeeting).toHaveBeenCalledWith({ MeetingID: 'mtg-invite-1', Participants: [{ UserID: 'user-priya', Role: 'Attendee' }] });
    expect(client.CreateMeetingGuestInvite).toHaveBeenCalledWith({ MeetingID: 'mtg-invite-1', Email: 'marcus@acme.example' });
    expect(dialog.Deliveries.map((d) => [d.Status, d.Detail])).toEqual([
      ['sent', 'Added to meeting'],
      ['sent', 'Guest invite emailed'],
    ]);
  });

  it('never claims an email was sent when it was not: link-only with a copy-link recovery (H8)', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const client = {
      CreateMeetingGuestInvite: vi.fn().mockResolvedValue({ Success: true, RedemptionUrl: 'https://meet.example.org/guest/y', EmailSent: false }),
    };
    const f = render({ MeetingClientOverride: asMeetingClient(client) });
    const dialog = f.componentInstance;
    dialog.OnQueryChange('guest@acme.example');
    dialog.StageExternalEmail();
    await dialog.SendInvites();
    const row = dialog.Deliveries[0];
    expect(row).toMatchObject({ Status: 'link-only', Detail: 'Guest invite link created; email not sent', LinkUrl: 'https://meet.example.org/guest/y' });
    rerender(f);
    expect(query(f, '[data-testid="invite-delivery-email:guest@acme.example"]')?.textContent).not.toContain('emailed');
    await dialog.CopyDeliveryLink(row);
    expect(writeText).toHaveBeenCalledWith('https://meet.example.org/guest/y');
  });

  it('Enter never stages a stale match from a previous query (H8)', async () => {
    vi.useFakeTimers();
    runViewSpy.mockResolvedValueOnce({ Success: true, Results: [USERS[1]] } as RunViewResult);
    const f = render();
    const dialog = f.componentInstance;
    dialog.OnQueryChange('marc');
    await vi.advanceTimersByTimeAsync(MEET_INVITE_SEARCH_DEBOUNCE_MS);
    expect(dialog.UserMatches.map((u) => u.ID)).toEqual(['user-marcus']);
    // The user keeps typing: the old single match must not be what Enter stages.
    dialog.OnQueryChange('priya');
    expect(dialog.UserMatches).toEqual([]);
    dialog.OnQueryEnter(new Event('keydown'));
    expect(dialog.Staged).toEqual([]);
  });

  it('copies the guest magic link and the join link separately', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const f = render();
    const dialog = f.componentInstance;
    const guestCopies: string[] = [];
    dialog.CopiedGuestLink.subscribe((u) => guestCopies.push(u));
    expect(await dialog.CopyGuestLink()).toBe(true);
    expect(await dialog.CopyJoinLink()).toBe(true);
    expect(writeText.mock.calls.map((c) => c[0])).toEqual([
      'https://meet.example.org/guest/redeem?token=abc',
      'https://meet.example.org/meet/Q4RENEW2026',
    ]);
    expect(guestCopies).toEqual(['https://meet.example.org/guest/redeem?token=abc']);
    rerender(f);
    expect(query(f, '[data-testid="invite-copy-guest-link"]')?.textContent).toContain('Copied');
  });

  it('mints a guest link on demand when none was supplied, and reports failures', async () => {
    const client = {
      CreateMeetingGuestInvite: vi
        .fn()
        .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Guests are disabled' })
        .mockResolvedValueOnce({ Success: true, RedemptionUrl: 'https://meet.example.org/guest/new' }),
    };
    const f = render({ GuestLinkUrl: null, MeetingClientOverride: asMeetingClient(client) });
    const dialog = f.componentInstance;
    expect(query(f, '[data-testid="invite-generate-guest-link"]')).not.toBeNull();
    expect(await dialog.GenerateGuestLink()).toBeNull();
    rerender(f);
    expect(query(f, '[data-testid="invite-guest-link-error"]')?.textContent).toContain('Guests are disabled');
    expect(await dialog.GenerateGuestLink()).toBe('https://meet.example.org/guest/new');
    expect(client.CreateMeetingGuestInvite).toHaveBeenLastCalledWith({ MeetingID: 'mtg-invite-1' });
    rerender(f);
    expect((query(f, '[data-testid="invite-guest-link"]') as HTMLInputElement).value).toBe('https://meet.example.org/guest/new');
  });

  it('emits Closed from Done and supports inline (non-modal) rendering', () => {
    const f = render();
    const closed = vi.fn();
    f.componentInstance.Closed.subscribe(closed);
    (query(f, '[data-testid="invite-done-btn"]') as HTMLButtonElement).click();
    expect(closed).toHaveBeenCalledOnce();
    expect(f.componentInstance.Visible).toBe(false);

    const inline = render({ RenderAsModal: false, Visible: false });
    expect(query(inline, 'mj-dialog')).toBeNull();
    expect(query(inline, '[data-testid="meet-invite-inline"]')).not.toBeNull();
    expect(query(inline, '[data-testid="invite-send-btn"]')).not.toBeNull();
  });

  it('describes every access policy honestly', () => {
    expect(DescribeMeetGuestAccess('Open', false)).toContain('Anyone with the join code');
    expect(DescribeMeetGuestAccess('Passcode', false)).toContain('passcode');
    expect(DescribeMeetGuestAccess('AuthenticatedOnly', false)).toContain('Guests join directly');
    expect(DescribeMeetGuestAccess(null, true)).toContain('waiting room');
  });
});
