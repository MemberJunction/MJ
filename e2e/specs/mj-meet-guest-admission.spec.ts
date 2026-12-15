/**
 * MJ Meet External Guest `/meet/:code`, Pre-JWT Waiting Room, Blocking Recording Consent Modal + Chime,
 * Instant Meet Now, and Host/Co-Host Moderation — Deterministic Playwright E2E regression spec.
 *
 * Uses separate Host and unauthenticated Guest Chromium browser contexts backed by live MJAPI + MJExplorer.
 *
 * Run:
 *   PW_BASE_URL=http://localhost:4297 PW_API_URL=http://localhost:4097 \
 *     npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-guest-admission.spec.ts
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Response } from '@playwright/test';

declare global {
  interface Window {
    __mjConsentChimeCalls?: number;
  }
}

const EXPLORER_URL = (process.env.PW_BASE_URL ?? 'http://localhost:4201').replace(/\/+$/, '');
const API_URL = (process.env.PW_API_URL ?? process.env.GRAPHQL_BASE_URL ?? 'http://localhost:4010').replace(/\/+$/, '');
const DEFAULT_HOST_EMAIL = process.env.PW_HOST_EMAIL ?? 'elena.rostova@cos-world.test';
const DEFAULT_ENV_API_ORIGIN = 'http://localhost:4010';

interface DevUsersResponse {
  success: boolean;
  users?: Array<{
    id: string;
    email: string;
    name?: string | null;
    type?: string;
    roles?: string[];
  }>;
}

interface DevLoginResponse {
  success: boolean;
  token?: string;
  error?: string;
}

interface GraphQLPayload<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

interface CapturedGraphQLCall {
  operation: string;
  data: Record<string, unknown>;
}

async function resolveHostDevCredentials(): Promise<{ id: string; email: string; token: string }> {
  const usersResp = await fetch(`${API_URL}/auth/dev-users`);
  if (!usersResp.ok) {
    throw new Error(`Expected GET ${API_URL}/auth/dev-users to succeed with MJ_DEV_AUTH_ENABLED=true, got ${usersResp.status}`);
  }
  const usersJson = (await usersResp.json()) as DevUsersResponse;
  const users = usersJson.users ?? [];
  const preferred =
    users.find((u) => u.email.toLowerCase() === DEFAULT_HOST_EMAIL.toLowerCase()) ??
    users.find((u) => (u.roles ?? []).includes('UI') || (u.roles ?? []).includes('Developer'));
  if (!preferred) {
    throw new Error(`No suitable UI/Developer user found in ${API_URL}/auth/dev-users`);
  }

  const loginResp = await fetch(`${API_URL}/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: preferred.email }),
  });
  const loginJson = (await loginResp.json()) as DevLoginResponse;
  if (!loginResp.ok || !loginJson.success || !loginJson.token) {
    throw new Error(`Failed /auth/dev-login for ${preferred.email}: ${loginJson.error ?? loginResp.status}`);
  }
  return { id: preferred.id, email: preferred.email, token: loginJson.token };
}

const MEET_APPLICATION_ID = '4FBD1C76-BE86-448D-815F-42100DCEC010';

async function ensureHostMeetAppInstalled(token: string, userId: string): Promise<string | null> {
  const viewData = await callHostGraphQL<{
    RunDynamicView: { Success: boolean; RowCount: number };
  }>(
    token,
    `query CheckUserMeetApp($input: RunDynamicViewInput!) {
      RunDynamicView(input: $input) {
        Success
        RowCount
      }
    }`,
    {
      input: {
        EntityName: 'MJ: User Applications',
        ExtraFilter: `UserID='${userId}' AND ApplicationID='${MEET_APPLICATION_ID}'`,
        MaxRows: 1,
      },
    },
  ).catch(() => null);

  if (viewData?.RunDynamicView?.Success && viewData.RunDynamicView.RowCount > 0) {
    return null;
  }

  try {
    const created = await callHostGraphQL<{ CreateMJUserApplication: { ID: string } }>(
      token,
      `mutation InstallMeetForHost($input: CreateMJUserApplicationInput!) {
        CreateMJUserApplication(input: $input) { ID }
      }`,
      {
        input: {
          UserID: userId,
          ApplicationID: MEET_APPLICATION_ID,
          Sequence: 210,
          IsActive: true,
        },
      },
    );
    return created.CreateMJUserApplication.ID;
  } catch (err) {
    // Idempotent if another run already linked this dev user to Meet
    if (err instanceof Error && err.message.includes('UQ_UserApplication_UserID_ApplicationID')) {
      return null;
    }
    throw err;
  }
}

async function callHostGraphQL<T>(
  token: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const resp = await fetch(`${API_URL}/graphql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query, variables: variables ?? {} }),
  });
  const json = (await resp.json()) as GraphQLPayload<T>;
  if (!resp.ok || (json.errors && json.errors.length > 0) || !json.data) {
    throw new Error(`GraphQL call failed (${resp.status}): ${JSON.stringify(json.errors ?? json)}`);
  }
  return json.data;
}

async function wireApiProxyRoutes(
  context: BrowserContext,
  options: { devHostEmail?: string } = {},
): Promise<void> {
  const needsOriginRewrite = API_URL !== DEFAULT_ENV_API_ORIGIN;

  if (options.devHostEmail) {
    await context.route('**/auth/providers', async (route) => {
      const url = route.request().url();
      const targetUrl =
        needsOriginRewrite && url.startsWith(DEFAULT_ENV_API_ORIGIN)
          ? `${API_URL}${url.slice(DEFAULT_ENV_API_ORIGIN.length)}`
          : url;
      try {
        const fetched = await route.fetch({ url: targetUrl });
        const json = (await fetched.json()) as { providers?: Array<{ name: string; driverClass?: string }> };
        const hasLocal = (json.providers ?? []).some((p) => p.driverClass === 'local' || p.name === 'local');
        if (!hasLocal) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              providers: [{ name: 'local', displayName: 'Local Dev', type: 'local', driverClass: 'local', isDefault: true }],
            }),
          });
          return;
        }
        await route.fulfill({ response: fetched });
      } catch {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            providers: [{ name: 'local', displayName: 'Local Dev', type: 'local', driverClass: 'local', isDefault: true }],
          }),
        });
      }
    });

    await context.route('**/auth/dev-login', async (route) => {
      const url = route.request().url();
      const targetUrl =
        needsOriginRewrite && url.startsWith(DEFAULT_ENV_API_ORIGIN)
          ? `${API_URL}${url.slice(DEFAULT_ENV_API_ORIGIN.length)}`
          : url;
      const fetched = await route.fetch({
        url: targetUrl,
        method: 'POST',
        headers: { ...route.request().headers(), 'content-type': 'application/json' },
        postData: JSON.stringify({ email: options.devHostEmail }),
      });
      await route.fulfill({ response: fetched });
    });
  }

  if (needsOriginRewrite) {
    await context.route(`${DEFAULT_ENV_API_ORIGIN}/**`, async (route) => {
      const url = route.request().url();
      if (options.devHostEmail && (url.endsWith('/auth/providers') || url.endsWith('/auth/dev-login'))) {
        await route.fallback();
        return;
      }
      const targetUrl = `${API_URL}${url.slice(DEFAULT_ENV_API_ORIGIN.length)}`;
      const fetched = await route.fetch({ url: targetUrl });
      await route.fulfill({ response: fetched });
    });
  }
}

async function createAnonymousGuestContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await wireApiProxyRoutes(ctx);
  await ctx.addInitScript(() => {
    window.__mjConsentChimeCalls = 0;
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx?.prototype?.createOscillator) {
      const origCreateOsc = AudioCtx.prototype.createOscillator;
      AudioCtx.prototype.createOscillator = function patchedCreateOscillator(this: AudioContext) {
        window.__mjConsentChimeCalls = (window.__mjConsentChimeCalls ?? 0) + 1;
        return origCreateOsc.call(this);
      };
    }
  });
  return ctx;
}

async function createAuthenticatedHostContext(
  browser: Browser,
  hostEmail: string,
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await wireApiProxyRoutes(ctx, { devHostEmail: hostEmail });
  await ctx.addInitScript(() => {
    try {
      window.localStorage.setItem('mj_auth_selected_provider', 'local');
    } catch {
      // Ignore storage errors on about:blank
    }
  });
  return ctx;
}

function attachGraphQLRecorder(page: Page): CapturedGraphQLCall[] {
  const recorded: CapturedGraphQLCall[] = [];
  page.on('response', async (resp: Response) => {
    if (!resp.url().includes('/graphql') && !resp.url().endsWith(':4097/') && !resp.url().endsWith(':4010/')) {
      return;
    }
    const req = resp.request();
    if (req.method() !== 'POST') {
      return;
    }
    const postData = req.postData() ?? '';
    let opMatch = '';
    for (const candidate of [
      'ResolveGuestMeetingPreview',
      'StartGuestMeetingSession',
      'RequestWaitingRoomAdmission',
      'PollGuestAdmissionStatus',
      'PostWaitingRoomLobbyMessage',
      'CreateInstantMeeting',
      'AdmitAllWaitingRoom',
      'AdmitWaitingRoomEntry',
      'DenyWaitingRoomEntry',
      'LockMeeting',
      'HostMuteAll',
    ]) {
      if (postData.includes(candidate)) {
        opMatch = candidate;
        break;
      }
    }
    if (!opMatch) {
      return;
    }
    try {
      const body = (await resp.json()) as { data?: Record<string, unknown> };
      if (body?.data) {
        recorded.push({ operation: opMatch, data: body.data });
      }
    } catch {
      // Ignore non-JSON bodies
    }
  });
  return recorded;
}

function attachErrorCollectors(page: Page): { pageErrors: string[]; unexpectedConsoleErrors: string[] } {
  const pageErrors: string[] = [];
  const unexpectedConsoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') {
      return;
    }
    const txt = msg.text();
    // Ignore expected external LiveKit WS/ICE transport noise when mock URL has no live RTC daemon
    if (
      txt.includes('livekit.integration.test') ||
      txt.includes('WebSocket connection') ||
      txt.includes('ERR_NAME_NOT_RESOLVED') ||
      txt.includes('ConnectionError: could not establish signal connection')
    ) {
      return;
    }
    unexpectedConsoleErrors.push(txt);
  });
  return { pageErrors, unexpectedConsoleErrors };
}

test.describe('MJ Meet E2E: Guest /meet/:code, Waiting Room Admission/Rejection, Recording Consent & Moderation', () => {
  test('enforces unauthenticated /meet/:code flow: wrong-passcode rejection, Waiting Room zero-JWT Hold, Host Deny + Host Admit, Recording Consent Modal + Chime, and Live Room mount', async ({
    browser,
  }) => {
    const hostCreds = await resolveHostDevCredentials();
    const passcode = '948271';
    const created = await callHostGraphQL<{
      CreateMeeting: {
        Success: boolean;
        ErrorMessage?: string | null;
        Meeting?: { ID: string; JoinCode?: string | null; RoomName: string } | null;
      };
    }>(
      hostCreds.token,
      `mutation CreateE2EGuestMeeting($input: CreateMeetingInput!) {
        CreateMeeting(input: $input) {
          Success
          ErrorMessage
          Meeting { ID JoinCode RoomName }
        }
      }`,
      {
        input: {
          Title: `E2E Guest Admission ${Date.now()}`,
          AccessPolicy: 'Passcode',
          WaitingRoomEnabled: true,
          Passcode: passcode,
          RecordingPolicy: 'Allowed',
          ScreenSharePolicy: 'HostOnly',
        },
      },
    );
    expect(created.CreateMeeting.Success).toBe(true);
    const meetingID = created.CreateMeeting.Meeting!.ID;
    const joinCode = created.CreateMeeting.Meeting!.JoinCode!;
    expect(joinCode.length).toBeGreaterThanOrEqual(8);

    const started = await callHostGraphQL<{ StartMeeting: { Success: boolean } }>(
      hostCreds.token,
      `mutation StartE2EMeeting($id: String!) {
        StartMeeting(meetingID: $id) { Success }
      }`,
      { id: meetingID },
    );
    expect(started.StartMeeting.Success).toBe(true);

    // Activate Automatic recording policy after StartMeeting so guest admission requires blocking consent + chime
    // without StartMeeting failing on an unreachable local LiveKit Egress endpoint.
    const updatedPolicy = await callHostGraphQL<{ UpdateMeeting: { Success: boolean } }>(
      hostCreds.token,
      `mutation EnableAutomaticRecordingPolicy($input: UpdateMeetingInput!) {
        UpdateMeeting(input: $input) { Success }
      }`,
      { input: { MeetingID: meetingID, RecordingPolicy: 'Automatic' } },
    );
    expect(updatedPolicy.UpdateMeeting.Success).toBe(true);

    const deniedContext = await createAnonymousGuestContext(browser);
    const admittedContext = await createAnonymousGuestContext(browser);

    try {
      // ── 1. Rejected Guest Context ────────────────────────────────────────────────
      const deniedPage = await deniedContext.newPage();
      const deniedErrors = attachErrorCollectors(deniedPage);
      const deniedGql = attachGraphQLRecorder(deniedPage);

      await deniedPage.goto(`${EXPLORER_URL}/meet/${encodeURIComponent(joinCode)}`, { waitUntil: 'domcontentloaded' });
      await expect(deniedPage.locator('[data-testid="public-meeting-guest-page"]')).toBeVisible({ timeout: 30_000 });
      await expect(deniedPage.locator('.mj-explorer-shell, app-login')).toHaveCount(0);
      await expect(deniedPage.locator('[data-testid="guest-join-form"]')).toBeVisible({ timeout: 30_000 });
      await expect(deniedPage.locator('[data-testid="guest-waiting-room-badge"]')).toBeVisible();
      await expect(deniedPage.locator('[data-testid="guest-passcode-badge"]')).toBeVisible();

      const previewCall = deniedGql.find((c) => c.operation === 'ResolveGuestMeetingPreview');
      expect(previewCall).toBeDefined();
      const previewPayload = previewCall!.data['ResolveGuestMeetingPreview'] as {
        Success: boolean;
        RequiresPasscode: boolean;
        WaitingRoomEnabled: boolean;
      };
      expect(previewPayload.Success).toBe(true);
      expect(previewPayload.RequiresPasscode).toBe(true);
      expect(previewPayload.WaitingRoomEnabled).toBe(true);

      // Submit invalid passcode -> fail-closed inline error
      await deniedPage.fill('[data-testid="guest-name-input"]', 'Denied Guest');
      await deniedPage.fill('[data-testid="guest-passcode-input"]', '000000');
      await deniedPage.click('[data-testid="guest-join-submit"]');
      await expect(deniedPage.locator('[data-testid="guest-form-error"]')).toBeVisible({ timeout: 15_000 });
      await expect(deniedPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);

      // Submit valid passcode -> enters Pre-JWT Waiting Room with zero LiveKit JWT
      await deniedPage.fill('[data-testid="guest-passcode-input"]', passcode);
      await deniedPage.click('[data-testid="guest-join-submit"]');
      await expect(deniedPage.locator('[data-testid="waiting-room-guest-lobby"]')).toBeVisible({ timeout: 15_000 });
      await expect(deniedPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);

      const wrReqCall = deniedGql.find((c) => c.operation === 'RequestWaitingRoomAdmission');
      expect(wrReqCall).toBeDefined();
      const wrReqPayload = wrReqCall!.data['RequestWaitingRoomAdmission'] as {
        Success: boolean;
        EntryID: string;
        Status: string;
        LiveKitToken?: string | null;
      };
      expect(wrReqPayload.Success).toBe(true);
      expect(wrReqPayload.Status).toBe('Waiting');
      expect(wrReqPayload.LiveKitToken ?? null).toBeNull();

      // Host denies entry -> guest sees Denied state + reason, STILL zero live room
      const denyRes = await callHostGraphQL<{ DenyWaitingRoomEntry: { Success: boolean } }>(
        hostCreds.token,
        `mutation DenyGuestE2E($input: DecideWaitingRoomEntryInput!) {
          DenyWaitingRoomEntry(input: $input) { Success }
        }`,
        { input: { EntryID: wrReqPayload.EntryID, Note: 'Agenda restricted in E2E audit' } },
      );
      expect(denyRes.DenyWaitingRoomEntry.Success).toBe(true);

      await expect(deniedPage.locator('[data-testid="waiting-room-status-badge"]')).toContainText('Denied', {
        timeout: 15_000,
      });
      await expect(deniedPage.locator('[data-testid="waiting-room-denied-note"]')).toContainText(
        'Agenda restricted in E2E audit',
      );
      await expect(deniedPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);
      expect(deniedErrors.pageErrors).toEqual([]);

      // ── 2. Admitted Guest Context + Two-Way Lobby Chat + Consent Modal + Chime ──
      const admittedPage = await admittedContext.newPage();
      const admittedErrors = attachErrorCollectors(admittedPage);
      const admittedGql = attachGraphQLRecorder(admittedPage);

      await admittedPage.goto(`${EXPLORER_URL}/meet/${encodeURIComponent(joinCode)}`, { waitUntil: 'domcontentloaded' });
      await expect(admittedPage.locator('[data-testid="guest-join-form"]')).toBeVisible({ timeout: 30_000 });
      await admittedPage.fill('[data-testid="guest-name-input"]', 'Dr. Elena Admitted');
      await admittedPage.fill('[data-testid="guest-passcode-input"]', passcode);
      await admittedPage.click('[data-testid="guest-join-submit"]');
      await expect(admittedPage.locator('[data-testid="waiting-room-guest-lobby"]')).toBeVisible({ timeout: 15_000 });
      await expect(admittedPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);

      // Post lobby message before admission
      await admittedPage.fill('[data-testid="waiting-room-lobby-input"]', 'Ready in waiting room');
      await admittedPage.click('[data-testid="waiting-room-lobby-send"]');
      await expect(admittedPage.locator('[data-testid="waiting-room-lobby-messages"]')).toContainText(
        'Ready in waiting room',
        { timeout: 10_000 },
      );

      const wrAdmitReq = admittedGql.find((c) => c.operation === 'RequestWaitingRoomAdmission');
      expect(wrAdmitReq).toBeDefined();
      const admittedEntryID = (wrAdmitReq!.data['RequestWaitingRoomAdmission'] as { EntryID: string }).EntryID;

      // Host admits guest -> guest polls Admitted + JWT + Automatic policy -> Blocking Consent Modal + Chime
      const admitRes = await callHostGraphQL<{ AdmitWaitingRoomEntry: { Success: boolean } }>(
        hostCreds.token,
        `mutation AdmitGuestE2E($input: DecideWaitingRoomEntryInput!) {
          AdmitWaitingRoomEntry(input: $input) { Success }
        }`,
        { input: { EntryID: admittedEntryID } },
      );
      expect(admitRes.AdmitWaitingRoomEntry.Success).toBe(true);

      await expect(admittedPage.locator('[data-testid="recording-consent-modal"]')).toBeVisible({ timeout: 15_000 });
      await expect(admittedPage.locator('[data-testid="recording-consent-modal"]')).toHaveAttribute('role', 'dialog');
      await expect(admittedPage.locator('[data-testid="recording-consent-modal"]')).toHaveAttribute('aria-modal', 'true');
      // Room MUST stay blocked until guest clicks Accept
      await expect(admittedPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);

      const pollAdmitted = admittedGql.find(
        (c) =>
          c.operation === 'PollGuestAdmissionStatus' &&
          (c.data['PollGuestAdmissionStatus'] as { Status?: string })?.Status === 'Admitted',
      );
      expect(pollAdmitted).toBeDefined();
      const pollPayload = pollAdmitted!.data['PollGuestAdmissionStatus'] as {
        LiveKitToken?: string;
        RecordingPolicy?: string;
      };
      expect(Boolean(pollPayload.LiveKitToken)).toBe(true);
      expect(pollPayload.RecordingPolicy).toBe('Automatic');

      const chimeCount = await admittedPage.evaluate(() => window.__mjConsentChimeCalls ?? 0);
      expect(chimeCount).toBeGreaterThanOrEqual(1);

      // Accept recording consent -> mounts <mj-livekit-agent-room>
      await admittedPage.click('[data-testid="recording-consent-accept"]');
      await expect(admittedPage.locator('[data-testid="recording-consent-modal"]')).toHaveCount(0);
      await expect(admittedPage.locator('[data-testid="guest-live-room"]')).toBeVisible({ timeout: 15_000 });
      expect(admittedErrors.pageErrors).toEqual([]);
      expect(admittedErrors.unexpectedConsoleErrors).toEqual([]);
    } finally {
      await deniedContext.close();
      await admittedContext.close();
      await callHostGraphQL(
        hostCreds.token,
        `mutation EndE2EMeeting($id: String!) { EndMeeting(meetingID: $id) { Success } }`,
        { id: meetingID },
      ).catch(() => undefined);
    }
  });

  test('authenticated Host browser context triggers Meet Now, verifies /meet/:code Copy Link, Waiting Room admit, and Lock/MuteAll moderation against anonymous Guest context', async ({
    browser,
  }) => {
    const hostCreds = await resolveHostDevCredentials();
    const installedUserAppID = await ensureHostMeetAppInstalled(hostCreds.token, hostCreds.id);
    const hostContext = await createAuthenticatedHostContext(browser, hostCreds.email);
    const guestContext = await createAnonymousGuestContext(browser);
    let createdMeetingID: string | null = null;

    try {
      const hostPage = await hostContext.newPage();
      const hostErrors = attachErrorCollectors(hostPage);
      const hostGql = attachGraphQLRecorder(hostPage);

      await hostPage.goto(`${EXPLORER_URL}/app/meet`, { waitUntil: 'domcontentloaded' });
      await expect(hostPage.locator('.shell-container')).toBeVisible({ timeout: 60_000 });
      if (!hostPage.url().includes('/app/meet')) {
        await hostPage.goto(`${EXPLORER_URL}/app/meet`, { waitUntil: 'domcontentloaded' });
      }
      const meetNowBtn = hostPage.locator('[data-testid="meet-now-btn"]').first();
      await expect(meetNowBtn).toBeVisible({ timeout: 30_000 });
      await expect(meetNowBtn).toBeEnabled();
      await meetNowBtn.click();

      // Verify Copy Link button is rendered unconditionally in join mode
      const copyLinkBtn = hostPage.locator('[data-testid="copy-link-btn"]').first();
      await expect(copyLinkBtn).toBeVisible({ timeout: 20_000 });
      await copyLinkBtn.click();

      const instantCall = hostGql.find((c) => c.operation === 'CreateInstantMeeting');
      expect(instantCall).toBeDefined();
      const instantPayload = instantCall!.data['CreateInstantMeeting'] as {
        Success: boolean;
        Meeting?: { ID: string; JoinCode?: string | null };
      };
      expect(instantPayload.Success).toBe(true);
      createdMeetingID = instantPayload.Meeting!.ID;
      const instantCode = instantPayload.Meeting!.JoinCode!;
      expect(instantCode).toHaveLength(10);

      const copiedUrl = await hostPage.evaluate(async () => {
        try {
          return await navigator.clipboard.readText();
        } catch {
          return '';
        }
      });
      if (copiedUrl) {
        expect(copiedUrl).toContain(`/meet/${instantCode}`);
      }

      // Anonymous guest opens /meet/:code in separate context and waits in Waiting Room
      const guestPage = await guestContext.newPage();
      const guestErrors = attachErrorCollectors(guestPage);
      await guestPage.goto(`${EXPLORER_URL}/meet/${encodeURIComponent(instantCode)}`, { waitUntil: 'domcontentloaded' });
      await expect(guestPage.locator('[data-testid="guest-join-form"]')).toBeVisible({ timeout: 30_000 });
      await guestPage.fill('[data-testid="guest-name-input"]', 'Instant Guest E2E');
      await guestPage.click('[data-testid="guest-join-submit"]');
      await expect(guestPage.locator('[data-testid="waiting-room-guest-lobby"]')).toBeVisible({ timeout: 15_000 });
      await expect(guestPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);

      // Host opens Waiting Room drawer and clicks Admit All
      const wrToggle = hostPage.locator('[data-testid="mj-host-waiting-room-toggle"]').first();
      await expect(wrToggle).toBeVisible({ timeout: 15_000 });
      await wrToggle.click();
      await expect(hostPage.locator('[data-testid="mj-host-waiting-room-panel"]')).toBeVisible();
      const admitAllBtn = hostPage.locator('[data-testid="admit-all-waiting-btn"]').first();
      await expect(admitAllBtn).toBeVisible({ timeout: 15_000 });
      await admitAllBtn.click();

      // Verify guest transitions out of waiting room to live room upon Host UI Admit All
      await expect(guestPage.locator('[data-testid="guest-live-room"]')).toBeVisible({ timeout: 20_000 });

      // Host opens Moderation panel and runs LockMeeting + HostMuteAll against MJAPI
      const modToggle = hostPage.locator('[data-testid="mj-host-moderation-toggle"]').first();
      await expect(modToggle).toBeVisible();
      await modToggle.click();
      await expect(hostPage.locator('[data-testid="mj-host-moderation-panel"]')).toBeVisible();

      const lockBtn = hostPage.locator('[data-testid="host-lock-meeting-btn"]').first();
      await expect(lockBtn).toBeVisible();
      await lockBtn.click();

      const muteAllBtn = hostPage.locator('[data-testid="host-mute-all-btn"]').first();
      await expect(muteAllBtn).toBeVisible();
      await muteAllBtn.click();

      await expect
        .poll(() => hostGql.some((c) => c.operation === 'LockMeeting'), { timeout: 10_000 })
        .toBe(true);
      await expect
        .poll(() => hostGql.some((c) => c.operation === 'HostMuteAll'), { timeout: 10_000 })
        .toBe(true);

      const lockRes = hostGql.find((c) => c.operation === 'LockMeeting')!.data['LockMeeting'] as {
        Success: boolean;
        Meeting?: { LockState?: string };
      };
      expect(lockRes.Success).toBe(true);
      expect(lockRes.Meeting?.LockState).toBe('Locked');

      const muteRes = hostGql.find((c) => c.operation === 'HostMuteAll')!.data['HostMuteAll'] as {
        Success: boolean;
        ErrorMessage?: string | null;
        MutedIdentities?: string[] | null;
        FailedIdentities?: Array<{ Identity: string; ErrorMessage: string }> | null;
      };
      const targetedIdentities = [
        ...(muteRes.MutedIdentities ?? []),
        ...(muteRes.FailedIdentities ?? []).map((f) => f.Identity),
      ];
      expect(targetedIdentities.some((id) => id.startsWith('guest-'))).toBe(true);
      if (!muteRes.Success) {
        expect((muteRes.FailedIdentities ?? []).length).toBeGreaterThanOrEqual(1);
        expect(Boolean(muteRes.ErrorMessage)).toBe(true);
      }

      expect(hostErrors.pageErrors).toEqual([]);
      expect(guestErrors.pageErrors).toEqual([]);
    } finally {
      await hostContext.close();
      await guestContext.close();
      if (createdMeetingID) {
        await callHostGraphQL(
          hostCreds.token,
          `mutation EndInstantE2E($id: String!) { EndMeeting(meetingID: $id) { Success } }`,
          { id: createdMeetingID },
        ).catch(() => undefined);
      }
      if (installedUserAppID) {
        await callHostGraphQL(
          hostCreds.token,
          `mutation CleanupHostMeetApp($id: String!) { DeleteMJUserApplication(ID: $id, options___: { IgnoreEntityAIActions: true, SkipEntityAIActions: true, ReplayOnly: false }) { ID } }`,
          { id: installedUserAppID },
        ).catch(() => undefined);
      }
    }
  });
});
