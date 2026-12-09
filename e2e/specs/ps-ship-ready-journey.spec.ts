/**
 * Predictive Studio PR 6 — ship-ready UI journey specs across Predictive Studio, the Chat app, and Agent Requests.
 *
 * Covers the five user journeys on a live MJAPI + MJExplorer + Python sidecar stack against the `pstruth` W1
 * membership-year data (`PS Truth: W1_MembershipYear`):
 *   1. PS: question → plan → Approve in the panel → build → model card on the landing page → publish
 *   2. Chat: same question in the Chat app with Model Development Agent → Approve on the card → build → PS link
 *   3. Reject with a note → revised plan reflecting the note → approve → build
 *   4. Agent Requests inbox: approve the plan there → build runs (resume message is not refused)
 *   5. Missing storage root (PS_NO_STORAGE=1): readiness message naming STORAGE_LOCAL_ROOT, no plan card, no request
 *
 * Each test asserts both the rendered DOM and the persisted rows through the MJAPI GraphQL API (`RunDynamicView`):
 * `MJ: AI Agent Requests`, `MJ: ML Build Approval Claims`, `MJ: AI Agent Runs`, `MJ: ML Models`, and
 * `MJ: ML Model Publish Records`.
 *
 * Sign-in: pass `PS_SIGN_IN_URL` (Predictive Studio), `PS_CHAT_SIGN_IN_URL` (Chat), and `PS_AI_SIGN_IN_URL` (AI),
 * or leave them unset when `MJ_API_KEY` is in the environment so the spec mints app-scoped magic links for the demo
 * user (`PS_DEMO_EMAIL`, default `ps-demo@ps-demo.test`) via `POST /magic-link/create`.
 *
 * Two-pass execution (storage root vs missing storage root):
 *   Pass 1 (MJAPI with STORAGE_LOCAL_ROOT set — runs tests 1–4, skips test 5):
 *     PW_BASE_URL=http://localhost:4251 PW_API_URL=http://localhost:4061 \
 *       npx playwright test --config e2e/playwright.config.ts e2e/specs/ps-ship-ready-journey.spec.ts
 *   Pass 2 (MJAPI restarted with STORAGE_LOCAL_ROOT unset — runs test 5, skips tests 1–4):
 *     PW_BASE_URL=http://localhost:4251 PW_API_URL=http://localhost:4061 PS_NO_STORAGE=1 \
 *       npx playwright test --config e2e/playwright.config.ts e2e/specs/ps-ship-ready-journey.spec.ts
 */
import { test, expect } from '../fixtures';
import { EXPLORER_BASE_URL, RedeemSignInLink } from './ps-honest-serving.helpers';
import type { Locator, Page } from '@playwright/test';

type AppScope = 'ps' | 'chat' | 'ai';

const API_URL = (process.env.PW_API_URL ?? 'http://localhost:4061/').replace(/\/?$/, '/');
const DEMO_EMAIL = process.env.PS_DEMO_EMAIL ?? 'ps-demo@ps-demo.test';
const DEMO_ROLE_ID = process.env.PS_DEMO_ROLE_ID ?? 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const NO_STORAGE = process.env.PS_NO_STORAGE === '1';

const APP_IDS: Readonly<Record<AppScope, string>> = {
  ps: '299C9272-8D38-40CA-85D4-0980F2C9FAD1',
  chat: '7A873E1A-692E-43FA-97F8-57D8161A985C',
  ai: '7ACD423E-F36B-1410-8DAC-00021F8B792E',
};

const APP_SIGN_IN_ENV: Readonly<Record<AppScope, string>> = {
  ps: 'PS_SIGN_IN_URL',
  chat: 'PS_CHAT_SIGN_IN_URL',
  ai: 'PS_AI_SIGN_IN_URL',
};

const W1_QUESTION = 'Predict which records of PS Truth: W1_MembershipYear will have Renewed = 1.';
const MODEL_DEV_AGENT_NAME = 'Model Development Agent';

const AGENT_TURN_TIMEOUT_MS = 420_000;
const BUILD_TIMEOUT_MS = 360_000;
const API_POLL_INTERVAL_MS = 1_500;

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

interface DynamicViewData {
  RunDynamicView: {
    Success: boolean;
    ErrorMessage?: string;
    Results: Array<{ Data: string }>;
  };
}

interface MagicLinkCreateResponse {
  success: boolean;
  redemptionUrl?: string;
  error?: string;
}

interface AgentRow {
  ID: string;
  Name: string;
}

interface AgentRunRow {
  ID: string;
  ConversationID: string | null;
  AgentID: string;
  Status: string;
  __mj_CreatedAt: string;
}

interface AgentRequestRow {
  ID: string;
  Status: string;
  Request: string | null;
  OriginatingAgentRunID: string | null;
  ResumingAgentRunID: string | null;
  ResponseData: string | null;
  RequestForUserID: string | null;
  ResponseByUserID: string | null;
  __mj_CreatedAt: string;
}

interface BuildApprovalClaimRow {
  ID: string;
  AgentRequestID: string;
  ClaimingAgentRunID: string;
  Outcome: string;
  MLTrainingPipelineID: string | null;
  PlanHash: string;
}

interface MLModelRow {
  ID: string;
  Pipeline: string;
  PipelineID: string;
  Status: string;
  Version: number;
  TrainedAt: string | null;
}

interface PublishRecordRow {
  ID: string;
  ModelID: string;
  Kind: string;
  Purpose: string | null;
  ApproverKind: string | null;
}

const mintedUrls = new Map<AppScope, string>();

/** Resolves a magic-link redemption URL from env or mints one via POST /magic-link/create using MJ_API_KEY. */
async function resolveSignInUrl(scope: AppScope): Promise<string | null> {
  const fromEnv = process.env[APP_SIGN_IN_ENV[scope]];
  if (fromEnv) return fromEnv;
  const cached = mintedUrls.get(scope);
  if (cached) return cached;
  const apiKey = process.env.MJ_API_KEY;
  if (!apiKey) return null;

  const response = await fetch(`${API_URL}magic-link/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mj-api-key': apiKey },
    body: JSON.stringify({
      email: DEMO_EMAIL,
      ApplicationId: APP_IDS[scope],
      RoleId: DEMO_ROLE_ID,
      MaxUses: 10,
      SendEmail: false,
    }),
  });
  const payload = (await response.json()) as MagicLinkCreateResponse;
  if (!response.ok || !payload.success || !payload.redemptionUrl) {
    throw new Error(`magic-link/create for ${scope} failed (${response.status}): ${payload.error ?? 'unknown error'}`);
  }
  mintedUrls.set(scope, payload.redemptionUrl);
  return payload.redemptionUrl;
}

/** Captures the Bearer authorization header observed on Explorer's GraphQL traffic as fallback for primed profiles. */
function trackAuthHeader(page: Page): () => string | null {
  let captured: string | null = null;
  page.on('request', (req) => {
    const auth = req.headers()['authorization'];
    if (auth && auth.startsWith('Bearer ')) captured = auth;
  });
  return () => captured;
}

/** Reads the signed-in Bearer header from sessionStorage (magic link) or intercepted requests (primed profile). */
async function getAuthorization(page: Page, fallback: () => string | null): Promise<string> {
  const mlToken = await page.evaluate(() => window.sessionStorage.getItem('mj_magic_link_token'));
  if (mlToken) return `Bearer ${mlToken}`;
  const header = fallback();
  if (header) return header;
  throw new Error('Could not obtain Bearer authorization token from sessionStorage or GraphQL requests');
}

/** Signs into the target app scope (if magic-link URL is available) and navigates to `targetPath`. */
async function openAppSignedIn(page: Page, scope: AppScope, targetPath: string): Promise<() => string | null> {
  const getHeader = trackAuthHeader(page);
  const url = await resolveSignInUrl(scope);
  if (url) {
    await RedeemSignInLink(page, url);
    // Let Explorer finish its initial post-login workspace redirect before navigating to `targetPath`.
    await page.waitForURL((u) => u.pathname !== '/', { timeout: 60_000 }).catch(() => undefined);
  }
  await page.goto(`${EXPLORER_BASE_URL}${targetPath}`, { waitUntil: 'domcontentloaded' });
  return getHeader;
}

/** Queries an MJ entity through the MJAPI GraphQL `RunDynamicView` endpoint as the signed-in user. */
async function runDynamicView<T>(
  authorization: string,
  entityName: string,
  extraFilter: string,
  fields: string[],
  orderBy = '',
): Promise<T[]> {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization },
    body: JSON.stringify({
      query: `query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { Data } } }`,
      variables: { input: { EntityName: entityName, ExtraFilter: extraFilter, OrderBy: orderBy, Fields: fields } },
    }),
  });
  const body = (await response.json()) as GraphQLResponse<DynamicViewData>;
  if (body.errors?.length || !body.data) {
    throw new Error(`GraphQL RunDynamicView(${entityName}) failed: ${body.errors?.map((e) => e.message).join('; ') ?? response.status}`);
  }
  if (!body.data.RunDynamicView.Success) {
    throw new Error(`RunDynamicView(${entityName}) failed: ${body.data.RunDynamicView.ErrorMessage}`);
  }
  return body.data.RunDynamicView.Results.map((r) => JSON.parse(r.Data) as T);
}

/** Polls `fn` until it returns a non-null value or `timeoutMs` elapses. */
async function pollUntil<T>(fn: () => Promise<T | null>, label: string, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== null) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, API_POLL_INTERVAL_MS));
  }
  const suffix = lastError instanceof Error ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

/** Escapes a string literal for `ExtraFilter`. */
function sqlLiteral(value: string): string {
  return `'${value.replace(/\0/g, '').replace(/'/g, "''")}'`;
}

/** Resolves the Model Development Agent ID via the API. */
async function getModelDevAgentId(authorization: string): Promise<string> {
  const agents = await runDynamicView<AgentRow>(
    authorization,
    'MJ: AI Agents',
    `Name=${sqlLiteral(MODEL_DEV_AGENT_NAME)}`,
    ['ID', 'Name'],
  );
  if (agents.length === 0) throw new Error(`Agent '${MODEL_DEV_AGENT_NAME}' not found via API`);
  return agents[0].ID;
}

/** Snapshots existing Model Development Agent run IDs so a test can isolate newly created runs. */
async function snapshotAgentRunIds(authorization: string, agentId: string): Promise<Set<string>> {
  const runs = await runDynamicView<AgentRunRow>(
    authorization,
    'MJ: AI Agent Runs',
    `AgentID=${sqlLiteral(agentId)}`,
    ['ID', 'ConversationID', 'AgentID', 'Status', '__mj_CreatedAt'],
    '__mj_CreatedAt DESC',
  );
  return new Set(runs.map((r) => r.ID.toLowerCase()));
}

/** Finds the first new Model Development Agent run not in `baselineRunIds`. */
async function waitForNewAgentRun(
  authorization: string,
  agentId: string,
  baselineRunIds: ReadonlySet<string>,
  timeoutMs = AGENT_TURN_TIMEOUT_MS,
): Promise<AgentRunRow> {
  return pollUntil(async () => {
    const runs = await runDynamicView<AgentRunRow>(
      authorization,
      'MJ: AI Agent Runs',
      `AgentID=${sqlLiteral(agentId)}`,
      ['ID', 'ConversationID', 'AgentID', 'Status', '__mj_CreatedAt'],
      '__mj_CreatedAt DESC',
    );
    return runs.find((r) => !baselineRunIds.has(r.ID.toLowerCase())) ?? null;
  }, 'new Model Development Agent run', timeoutMs);
}

/** Reads all Model Development Agent runs in a conversation, newest first. */
async function readsRunsInConversation(
  authorization: string,
  agentId: string,
  conversationId: string,
): Promise<AgentRunRow[]> {
  return runDynamicView<AgentRunRow>(
    authorization,
    'MJ: AI Agent Runs',
    `AgentID=${sqlLiteral(agentId)} AND ConversationID=${sqlLiteral(conversationId)}`,
    ['ID', 'ConversationID', 'AgentID', 'Status', '__mj_CreatedAt'],
    '__mj_CreatedAt DESC',
  );
}

/** Reads every Plan-step request created by runs in `conversationId`, newest first. */
async function readRequestsInConversation(
  authorization: string,
  agentId: string,
  conversationId: string,
): Promise<AgentRequestRow[]> {
  const runs = await readsRunsInConversation(authorization, agentId, conversationId);
  if (runs.length === 0) return [];
  const inClause = runs.map((r) => sqlLiteral(r.ID)).join(', ');
  return runDynamicView<AgentRequestRow>(
    authorization,
    'MJ: AI Agent Requests',
    `OriginatingAgentRunID IN (${inClause})`,
    ['ID', 'Status', 'Request', 'OriginatingAgentRunID', 'ResumingAgentRunID', 'ResponseData', 'RequestForUserID', 'ResponseByUserID', '__mj_CreatedAt'],
    '__mj_CreatedAt DESC',
  );
}

/** Polls until a request for `conversationId` satisfies `predicate`. */
async function waitForRequest(
  authorization: string,
  agentId: string,
  conversationId: string,
  predicate: (req: AgentRequestRow) => boolean,
  label: string,
  timeoutMs = AGENT_TURN_TIMEOUT_MS,
): Promise<AgentRequestRow> {
  return pollUntil(async () => {
    const reqs = await readRequestsInConversation(authorization, agentId, conversationId);
    return reqs.find(predicate) ?? null;
  }, label, timeoutMs);
}

/** Reads the build approval claim for `requestId`, or null if none exists yet. */
async function readClaimForRequest(authorization: string, requestId: string): Promise<BuildApprovalClaimRow | null> {
  const claims = await runDynamicView<BuildApprovalClaimRow>(
    authorization,
    'MJ: ML Build Approval Claims',
    `AgentRequestID=${sqlLiteral(requestId)}`,
    ['ID', 'AgentRequestID', 'ClaimingAgentRunID', 'Outcome', 'MLTrainingPipelineID', 'PlanHash'],
  );
  return claims[0] ?? null;
}

/** Polls until the build claim for `requestId` settles as `built` with a pipeline ID. */
async function waitForSettledClaim(
  authorization: string,
  requestId: string,
  timeoutMs = BUILD_TIMEOUT_MS,
): Promise<BuildApprovalClaimRow> {
  return pollUntil(async () => {
    const claim = await readClaimForRequest(authorization, requestId);
    if (!claim || claim.Outcome === 'claimed') return null;
    if (claim.Outcome !== 'built') {
      throw new Error(`Build claim ${claim.ID} for request ${requestId} settled as '${claim.Outcome}' instead of 'built'`);
    }
    return claim;
  }, `settled build claim for request ${requestId}`, timeoutMs);
}

/** Polls until an `MJ: ML Models` row exists for `pipelineId` with `TrainedAt` populated. */
async function waitForTrainedModel(authorization: string, pipelineId: string): Promise<MLModelRow> {
  return pollUntil(async () => {
    const models = await runDynamicView<MLModelRow>(
      authorization,
      'MJ: ML Models',
      `PipelineID=${sqlLiteral(pipelineId)}`,
      ['ID', 'Pipeline', 'PipelineID', 'Status', 'Version', 'TrainedAt'],
      '__mj_CreatedAt DESC',
    );
    return models.find((m) => m.TrainedAt !== null) ?? null;
  }, `trained model for pipeline ${pipelineId}`, 60_000);
}

/** Opens the Predictive Studio Predictions page and clicks "+ New prediction" / "Build your first prediction". */
async function openPSCopilotPanel(page: Page): Promise<Locator> {
  const newBtn = page.locator('[data-testid="ps-new-prediction"], [data-testid="ps-intro-build"]').first();
  await expect(newBtn).toBeVisible({ timeout: 60_000 });
  await newBtn.click();
  const copilot = page.getByTestId('ps-predictions-copilot');
  await expect(copilot).toBeVisible({ timeout: 30_000 });
  return copilot;
}

/** Sends a plain prompt into a `mj-conversation-chat-area` host container. */
async function sendPromptInScope(scope: Locator, page: Page, promptText: string): Promise<void> {
  const composer = scope.locator('mj-mention-editor [contenteditable="true"]:visible').first();
  await expect(composer).toBeVisible({ timeout: 60_000 });
  await composer.click();
  await page.keyboard.type(promptText);
  await page.keyboard.press('Enter');
}

/** Waits until at least `expectedCount` AI messages have rendered with a completed time pill inside `scope`. */
async function waitForCompletedAIMessageCount(
  scope: Locator,
  expectedCount: number,
  timeoutMs = AGENT_TURN_TIMEOUT_MS,
): Promise<Locator> {
  const aiMessages = scope.locator('.message-item.ai-message');
  await expect(async () => {
    const count = await aiMessages.count();
    expect(count).toBeGreaterThanOrEqual(expectedCount);
    const last = aiMessages.nth(count - 1);
    await expect(last.locator('.time-pill.complete')).toBeVisible();
  }).toPass({ timeout: timeoutMs, intervals: [1_000] });
  return aiMessages.last();
}

/** Publishes the currently opened model detail in `ps-sign-off-panel`, handling human sign-off if required. */
async function publishOpenedModel(page: Page): Promise<void> {
  const detail = page.locator('[data-testid="ps-registry-detail"] [data-testid="ps-model-detail"]');
  await expect(detail).toBeVisible({ timeout: 60_000 });
  const panel = detail.locator('[data-testid="ps-sign-off-panel"]');
  await expect(panel.locator('[data-testid="ps-evidence-primary"]')).toHaveText(/\d\.\d{3}/, { timeout: 60_000 });

  const approveBtn = panel.locator('[data-testid="ps-sign-off-approve"]');
  if (await approveBtn.isVisible().catch(() => false)) {
    const overrides = panel.locator('[data-testid^="ps-override-"]');
    const overrideCount = await overrides.count();
    for (let i = 0; i < overrideCount; i++) {
      await overrides.nth(i).check();
    }
    await panel.locator('[data-testid="ps-sign-off-reason"]').fill('Verified holdout evidence and features in E2E journey.');
    await approveBtn.click();
    await page.locator('mj-confirm-dialog mj-dialog-actions button').first().click();
    await expect(panel.locator('[data-testid="ps-sign-off-recorded"]')).toBeVisible({ timeout: 60_000 });
  }

  const publishBtn = panel.locator('[data-testid="ps-sign-off-publish"]');
  await expect(publishBtn).toBeEnabled({ timeout: 30_000 });
  await publishBtn.click();
  await page.locator('mj-confirm-dialog mj-dialog-actions button').first().click();
  await expect(detail.locator('[data-testid="ps-lifecycle-chip"]')).toHaveText('Published', { timeout: 60_000 });
}

test.describe('Predictive Studio PR 6 — ship-ready UI journeys', () => {
  test('PS: question → plan → Approve in the panel → build → model card on the landing page → publish', async ({ page }) => {
    test.skip(NO_STORAGE, 'Requires STORAGE_LOCAL_ROOT configured on MJAPI');
    test.setTimeout(960_000);

    const getHeader = await openAppSignedIn(page, 'ps', '/app/predictive-studio/Predictions');
    const copilot = await openPSCopilotPanel(page);
    const auth = await getAuthorization(page, getHeader);
    const agentId = await getModelDevAgentId(auth);
    const baselineRuns = await snapshotAgentRunIds(auth, agentId);

    await sendPromptInScope(copilot, page, W1_QUESTION);

    const run = await waitForNewAgentRun(auth, agentId, baselineRuns);
    expect(run.ConversationID).toBeTruthy();
    const conversationId = run.ConversationID!;

    const planCard = copilot.locator('mj-dynamic-form').last();
    await expect(planCard).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS });
    const approveBtn = planCard.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeEnabled({ timeout: 30_000 });

    const openReq = await waitForRequest(auth, agentId, conversationId, (r) => r.Status === 'Requested', 'open plan request');
    const aiCountBeforeApprove = await copilot.locator('.message-item.ai-message').count();

    await approveBtn.click();
    const buildReply = await waitForCompletedAIMessageCount(copilot, aiCountBeforeApprove + 1, BUILD_TIMEOUT_MS);
    await expect(buildReply).toContainText(/Models.*Model Registry|built/i);

    const answeredReq = await waitForRequest(
      auth, agentId, conversationId,
      (r) => r.ID.toLowerCase() === openReq.ID.toLowerCase() && r.Status === 'Responded',
      'responded request after panel approval',
    );
    expect(answeredReq.ResumingAgentRunID).toBeTruthy();

    const claim = await waitForSettledClaim(auth, openReq.ID);
    expect(claim.MLTrainingPipelineID).toBeTruthy();
    const model = await waitForTrainedModel(auth, claim.MLTrainingPipelineID!);

    // Reload the Predictions landing page and verify the newly built unpublished model card appears and links to Registry.
    await page.goto(`${EXPLORER_BASE_URL}/app/predictive-studio/Predictions`, { waitUntil: 'domcontentloaded' });
    const trainedSection = page.getByTestId('ps-trained-not-published');
    await expect(trainedSection).toBeVisible({ timeout: 60_000 });
    const registryLink = trainedSection.locator(`[data-testid="ps-open-in-registry"][href*="${model.ID}" i]`).first();
    await expect(registryLink).toBeVisible({ timeout: 30_000 });
    await registryLink.click();

    await publishOpenedModel(page);

    const updatedModels = await runDynamicView<MLModelRow>(
      auth, 'MJ: ML Models', `ID=${sqlLiteral(model.ID)}`,
      ['ID', 'Pipeline', 'PipelineID', 'Status', 'Version', 'TrainedAt'],
    );
    expect(updatedModels[0]?.Status).toBe('Published');

    const publishRecords = await runDynamicView<PublishRecordRow>(
      auth, 'MJ: ML Model Publish Records', `ModelID=${sqlLiteral(model.ID)}`,
      ['ID', 'ModelID', 'Kind', 'Purpose', 'ApproverKind'],
      'RecordedAt DESC',
    );
    expect(publishRecords.some((p) => p.Kind === 'publish' && p.Purpose === 'publish')).toBe(true);
  });

  test('Chat: the same question in the Chat app with the Model Development Agent → Approve on the card → build reported → link opens the model in PS', async ({ page }) => {
    test.skip(NO_STORAGE, 'Requires STORAGE_LOCAL_ROOT configured on MJAPI');
    test.setTimeout(960_000);

    const getHeader = await openAppSignedIn(page, 'chat', '/app/Chat');
    const conversationsNav = page.getByRole('link', { name: 'Conversations', exact: true });
    await expect(conversationsNav).toBeVisible({ timeout: 120_000 });
    const chatContainer = page.locator('.chat-conversations-container');
    if (!(await chatContainer.isVisible().catch(() => false))) {
      await conversationsNav.click();
    }
    await expect(chatContainer).toBeVisible({ timeout: 120_000 });
    const emptyState = page.locator('.conversation-empty-state');
    if (!(await emptyState.isVisible().catch(() => false))) {
      const newChatBtn = page.locator('button.btn-new-conversation').first();
      if (await newChatBtn.isVisible().catch(() => false)) {
        await newChatBtn.click();
      }
    }

    const auth = await getAuthorization(page, getHeader);
    const agentId = await getModelDevAgentId(auth);
    const baselineRuns = await snapshotAgentRunIds(auth, agentId);

    const chatRoot = page.locator('.chat-conversations-container');
    const composer = chatRoot.locator('mj-mention-editor [contenteditable="true"]:visible').first();
    await expect(composer).toBeVisible({ timeout: 60_000 });
    await composer.click();
    await page.keyboard.type('@Model');

    const suggestion = page.locator('mj-mention-dropdown .mention-suggestion', { hasText: MODEL_DEV_AGENT_NAME }).first();
    await expect(suggestion).toBeVisible({ timeout: 30_000 });
    await suggestion.click();
    await expect(composer.locator(`.mention-chip[data-mention-name="${MODEL_DEV_AGENT_NAME}"]`)).toBeVisible({ timeout: 15_000 });

    await page.keyboard.type(` ${W1_QUESTION}`);
    await page.keyboard.press('Enter');

    const run = await waitForNewAgentRun(auth, agentId, baselineRuns);
    expect(run.ConversationID).toBeTruthy();
    const conversationId = run.ConversationID!;

    const planCard = chatRoot.locator('mj-dynamic-form').last();
    await expect(planCard).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS });
    const approveBtn = planCard.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeEnabled({ timeout: 30_000 });

    const openReq = await waitForRequest(auth, agentId, conversationId, (r) => r.Status === 'Requested', 'open plan request in Chat');
    const aiCountBeforeApprove = await chatRoot.locator('.message-item.ai-message').count();

    await approveBtn.click();
    const buildReply = await waitForCompletedAIMessageCount(chatRoot, aiCountBeforeApprove + 1, BUILD_TIMEOUT_MS);

    const registryHrefAnchor = buildReply.locator('a[href*="/app/predictive-studio/Models?section=registry&modelId="]').first();
    await expect(registryHrefAnchor).toBeVisible({ timeout: 30_000 });
    const registryHref = await registryHrefAnchor.getAttribute('href');
    expect(registryHref).toBeTruthy();

    const answeredReq = await waitForRequest(
      auth, agentId, conversationId,
      (r) => r.ID.toLowerCase() === openReq.ID.toLowerCase() && r.Status === 'Responded',
      'responded request after Chat approval',
    );
    expect(answeredReq.ResumingAgentRunID).toBeTruthy();

    const claim = await waitForSettledClaim(auth, openReq.ID);
    expect(claim.MLTrainingPipelineID).toBeTruthy();
    const model = await waitForTrainedModel(auth, claim.MLTrainingPipelineID!);
    expect(registryHref!.toLowerCase()).toContain(model.ID.toLowerCase());

    // Open the reported link in a Predictive Studio session (magic-link sessions are app-locked to one app).
    const psTarget = new URL(registryHref!, EXPLORER_BASE_URL);
    await openAppSignedIn(page, 'ps', `${psTarget.pathname}${psTarget.search}`);
    const detail = page.locator('[data-testid="ps-registry-detail"] [data-testid="ps-model-detail"]');
    await expect(detail).toBeVisible({ timeout: 60_000 });
    await expect(detail.getByTestId('ps-registry-detail-name')).toContainText(model.Pipeline);
  });

  test('Reject with a note → a revised plan that reflects the note → approve → build', async ({ page }) => {
    test.skip(NO_STORAGE, 'Requires STORAGE_LOCAL_ROOT configured on MJAPI');
    test.setTimeout(960_000);

    const getHeader = await openAppSignedIn(page, 'ps', '/app/predictive-studio/Predictions');
    const copilot = await openPSCopilotPanel(page);
    const auth = await getAuthorization(page, getHeader);
    const agentId = await getModelDevAgentId(auth);
    const baselineRuns = await snapshotAgentRunIds(auth, agentId);

    await sendPromptInScope(copilot, page, W1_QUESTION);

    const run = await waitForNewAgentRun(auth, agentId, baselineRuns);
    expect(run.ConversationID).toBeTruthy();
    const conversationId = run.ConversationID!;

    const firstCard = copilot.locator('mj-dynamic-form').last();
    await expect(firstCard).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS });
    const req1 = await waitForRequest(auth, agentId, conversationId, (r) => r.Status === 'Requested', 'initial plan request');
    const aiCountBeforeReject = await copilot.locator('.message-item.ai-message').count();

    const feedbackBox = firstCard.locator('textarea[placeholder*="if rejecting"]').first();
    await expect(feedbackBox).toBeVisible();
    await feedbackBox.fill('Exclude EventsAttended from the candidate features and use only 1 experiment with logistic regression (glm).');
    await firstCard.getByRole('button', { name: 'Reject', exact: true }).click();

    const req2 = await waitForRequest(
      auth, agentId, conversationId,
      (r) => r.ID.toLowerCase() !== req1.ID.toLowerCase() && r.Status === 'Requested',
      'revised plan request after rejection',
    );
    await waitForCompletedAIMessageCount(copilot, aiCountBeforeReject + 1, AGENT_TURN_TIMEOUT_MS);

    const revisedCard = copilot.locator('mj-dynamic-form').last();
    await expect(revisedCard).toBeVisible({ timeout: 60_000 });
    await expect(revisedCard.locator('.markdown-field-preview')).toContainText(/glm|logistic/i, { timeout: 30_000 });

    const aiCountBeforeApprove = await copilot.locator('.message-item.ai-message').count();
    await revisedCard.getByRole('button', { name: 'Approve', exact: true }).click();
    await waitForCompletedAIMessageCount(copilot, aiCountBeforeApprove + 1, BUILD_TIMEOUT_MS);

    // First request was rejected (no claim); second request was approved and built.
    expect(await readClaimForRequest(auth, req1.ID)).toBeNull();
    const answeredReq2 = await waitForRequest(
      auth, agentId, conversationId,
      (r) => r.ID.toLowerCase() === req2.ID.toLowerCase() && r.Status === 'Responded',
      'responded revised request',
    );
    expect(answeredReq2.ResumingAgentRunID).toBeTruthy();

    const claim = await waitForSettledClaim(auth, req2.ID);
    expect(claim.MLTrainingPipelineID).toBeTruthy();
    const model = await waitForTrainedModel(auth, claim.MLTrainingPipelineID!);
    expect(model.ID).toBeTruthy();
  });

  test('Agent Requests inbox: approve the plan there → the build runs (the resume message is not refused)', async ({ page }) => {
    test.skip(NO_STORAGE, 'Requires STORAGE_LOCAL_ROOT configured on MJAPI');
    test.setTimeout(960_000);

    const getPsHeader = await openAppSignedIn(page, 'ps', '/app/predictive-studio/Predictions');
    const copilot = await openPSCopilotPanel(page);
    const psAuth = await getAuthorization(page, getPsHeader);
    const agentId = await getModelDevAgentId(psAuth);
    const baselineRuns = await snapshotAgentRunIds(psAuth, agentId);

    await sendPromptInScope(copilot, page, W1_QUESTION);

    const run = await waitForNewAgentRun(psAuth, agentId, baselineRuns);
    expect(run.ConversationID).toBeTruthy();
    const conversationId = run.ConversationID!;

    await expect(copilot.locator('mj-dynamic-form').last()).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS });
    const req = await waitForRequest(psAuth, agentId, conversationId, (r) => r.Status === 'Requested', 'open plan request for inbox');

    // Open the Agent Requests inbox in the AI app scoped to this exact request ID.
    const getAiHeader = await openAppSignedIn(page, 'ai', `/app/ai/Agent%20Requests?requestId=${encodeURIComponent(req.ID)}`);
    const panel = page.locator('.request-panel');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel.locator('.status-badge')).toHaveText('Requested');

    await panel.locator('mj-dynamic-form').getByRole('button', { name: 'Approve', exact: true }).click();
    await panel.locator('.panel-footer .btn-respond').click();
    await expect(panel.locator('.status-badge')).toHaveText('Responded', { timeout: 60_000 });

    const aiAuth = await getAuthorization(page, getAiHeader);
    const answeredReq = await waitForRequest(
      aiAuth, agentId, conversationId,
      (r) => r.ID.toLowerCase() === req.ID.toLowerCase() && r.Status === 'Responded' && r.ResumingAgentRunID !== null,
      'inbox-responded request with ResumingAgentRunID',
    );
    expect(answeredReq.ResponseByUserID).toBeTruthy();

    // Verify the resumed run was NOT refused by PlanAnswerAuthorshipGuard and completed the build.
    const resumedRun = await pollUntil(async () => {
      const rows = await runDynamicView<AgentRunRow>(
        aiAuth, 'MJ: AI Agent Runs', `ID=${sqlLiteral(answeredReq.ResumingAgentRunID!)}`,
        ['ID', 'ConversationID', 'AgentID', 'Status', '__mj_CreatedAt'],
      );
      const row = rows[0];
      return row && row.Status !== 'Running' ? row : null;
    }, 'resumed agent run completion', BUILD_TIMEOUT_MS);
    expect(resumedRun.Status).toBe('Completed');

    const claim = await waitForSettledClaim(aiAuth, req.ID);
    expect(claim.MLTrainingPipelineID).toBeTruthy();
    const model = await waitForTrainedModel(aiAuth, claim.MLTrainingPipelineID!);
    expect(model.ID).toBeTruthy();
  });

  test('Missing storage root → the readiness message, no plan card, no open request', async ({ page }) => {
    test.skip(!NO_STORAGE, 'Requires MJAPI started without STORAGE_LOCAL_ROOT (PS_NO_STORAGE=1)');
    test.setTimeout(240_000);

    const getHeader = await openAppSignedIn(page, 'ps', '/app/predictive-studio/Predictions');
    const copilot = await openPSCopilotPanel(page);
    const auth = await getAuthorization(page, getHeader);
    const agentId = await getModelDevAgentId(auth);
    const baselineRuns = await snapshotAgentRunIds(auth, agentId);

    await sendPromptInScope(copilot, page, W1_QUESTION);

    const run = await waitForNewAgentRun(auth, agentId, baselineRuns, 120_000);
    expect(run.ConversationID).toBeTruthy();

    const reply = await waitForCompletedAIMessageCount(copilot, 1, 120_000);
    await expect(reply).toContainText('STORAGE_LOCAL_ROOT');
    await expect(reply).toContainText('Setting up Predictive Studio');
    await expect(copilot.locator('mj-dynamic-form')).toHaveCount(0);

    const requests = await readRequestsInConversation(auth, agentId, run.ConversationID!);
    expect(requests).toHaveLength(0);
  });
});
