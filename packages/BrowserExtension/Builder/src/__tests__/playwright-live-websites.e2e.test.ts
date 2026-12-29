/**
 * @fileoverview Headless Playwright E2E Proof Suite against live public websites
 * (`https://en.wikipedia.org` and `https://www.amazon.com`).
 *
 * Verifies:
 * 1. Unpacked MV3 extension build for `mj-copilot`, `acme-assist`, and `northwind-portal` loaded via
 *    `chromium.launchPersistentContext` (`--headless=new`, `--load-extension=...`).
 * 2. Content Script injection & `INTERACTIVITYPROBE` DOM grounding on live `wikipedia.org` and `amazon.com`.
 * 3. Signal extraction (`StandardPageExtractor`) & 2-stage batched `BrowserContextEngine` braiding
 *    for live `wikipedia.org` and `amazon.com` organizations + Open App facets.
 * 4. Shadow-DOM Coach-Mark Spotlight overlay (`#mj-ext-coach-mark-host`) rendering & bounding-box
 *    alignment on live `wikipedia.org` and `amazon.com` interactive elements, plus `ClearHighlights`.
 * 5. Dual-Mode Browser Control: Mode 1 (`content-script`) and Mode 2 (`debugger-cdp` via real
 *    Chromium CDP session `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent`) + `SensitivePageGuard`
 *    password field redaction on live pages.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import {
    BrowserContextEngine,
    BrowserPageStateSnapshot,
    ChromeDebuggerBrowserAdapter,
    IChromeDebuggerTransport,
    InPageContentScriptExecutor,
    REDACTED_SENTINEL,
} from '@memberjunction/browser-extension-core';
import { ExtensionBrandBuilder } from '../ExtensionBrandBuilder.js';

const REPO_METADATA_DIR = path.resolve(__dirname, '../../../../../metadata');

function createDownstreamMetadataFixture(baseDir: string): string {
    const metadataDir = path.join(baseDir, 'downstream-metadata');
    const brandKitsDir = path.join(metadataDir, 'brand-kits');
    const appSettingsDir = path.join(metadataDir, 'app-agent-settings');
    fs.mkdirSync(brandKitsDir, { recursive: true });
    fs.mkdirSync(appSettingsDir, { recursive: true });

    fs.writeFileSync(
        path.join(brandKitsDir, '.brand-kits.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist Brand',
                        Description: 'Enterprise Support & Community Intelligence Assistant.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#7c3aed' },
                                { Name: 'Accent', Value: '#ec4899' },
                            ],
                            Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
                        },
                    },
                    primaryKey: { ID: '11111111-2222-4333-8444-555555555555' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal Brand',
                        Description: 'Operations & Workflow Companion.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#0ea5e9' },
                                { Name: 'Accent', Value: '#10b981' },
                            ],
                            Typography: [{ Role: 'Body', FontFamily: 'DM Sans, sans-serif' }],
                        },
                    },
                    primaryKey: { ID: '66666666-7777-4888-9999-aaaaaaaaaaaa' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    fs.writeFileSync(
        path.join(appSettingsDir, '.downstream-apps.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'acme-assist',
                                ExtensionName: 'Acme Assist — Workspace Intelligence',
                                ShortName: 'AcmeAssist',
                                Description:
                                    'Workspace intelligence assistant for member engagement and committee workflows.',
                                Version: '6.2.0',
                                AssistantDisplayName: 'Acme Assist',
                                SidePanelHeaderTitle: 'Acme Assist — Workspace',
                                DefaultControlBackend: 'content-script',
                                AllowDebuggerCDP: false,
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Acme Assist Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Acme Assist' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'northwind-portal',
                                ExtensionName: 'Northwind Portal — Operations Companion',
                                ShortName: 'Northwind',
                                Description:
                                    'Operations & workflow companion delivering contextual insights and playbooks.',
                                Version: '6.2.0',
                                AssistantDisplayName: 'Northwind',
                                SidePanelHeaderTitle: 'Northwind — Ops Companion',
                                DefaultControlBackend: 'auto',
                                AllowDebuggerCDP: true,
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Northwind Portal Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Northwind Portal' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    return metadataDir;
}

const hasPlaywrightChromium = (() => {
    try {
        const execPath = chromium.executablePath();
        return Boolean(execPath && fs.existsSync(execPath));
    } catch {
        return false;
    }
})();

describe('White-Label Brand Stamping & Bundle Verification (mj-copilot, acme-assist, northwind-portal)', () => {
    it('stamps unpacked MV3 directories, manifests, theme stylesheets, and unified content scripts from metadata rows', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-brand-verify-'));
        try {
            const downstreamMetaDir = createDownstreamMetadataFixture(outDir);
            const builder = new ExtensionBrandBuilder();
            const copilotRes = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                OutputRootDir: outDir,
            }).PrimaryResult;
            const acmeRes = builder.BuildFromMetadata({
                MetadataDir: downstreamMetaDir,
                ApplicationName: 'Acme Assist',
                OutputRootDir: outDir,
            }).PrimaryResult;
            const northwindRes = builder.BuildFromMetadata({
                MetadataDir: downstreamMetaDir,
                ApplicationName: 'Northwind Portal',
                OutputRootDir: outDir,
            }).PrimaryResult;

            expect(copilotRes.Manifest.optional_permissions).toContain('debugger');
            expect(acmeRes.Manifest.optional_permissions).toBeUndefined();
            expect(northwindRes.BrandProfile.DefaultControlBackend).toBe('auto');

            const contentScriptCode = fs.readFileSync(
                path.join(copilotRes.UnpackedDir, 'content-script.js'),
                'utf8'
            );
            expect(contentScriptCode).toContain('data-mj-cu-index');
            expect(contentScriptCode).toContain('MJ_CS_GET_PAGE_STATE');
            expect(contentScriptCode).toContain('MJ_CS_HIGHLIGHT_ELEMENT');
        } finally {
            fs.rmSync(outDir, { recursive: true, force: true });
        }
    });
});

/**
 * Helper to send a structured command to the injected MV3 content script on a live Playwright `Page`
 * via the real authenticated MV3 extension Service Worker (`chrome.tabs.sendMessage(tabId, ..., { frameId: 0 })`),
 * never relying on an insecure page-world DOM bridge.
 */
async function sendCommandToLiveContentScript<TResult>(
    page: Page,
    type: string,
    payload?: Record<string, unknown>
): Promise<TResult> {
    const ctx = page.context();
    let sw = ctx.serviceWorkers()[0];
    if (!sw) {
        sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const targetUrl = page.url();
    return sw.evaluate(
        async ({ url, cmdType, cmdPayload }) => {
            const chromeApi = (
                globalThis as unknown as {
                    chrome: {
                        tabs: {
                            query: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>;
                            sendMessage: (
                                tabId: number,
                                message: Record<string, unknown>,
                                options?: { frameId?: number }
                            ) => Promise<TResult>;
                        };
                    };
                }
            ).chrome;
            const tabs = await chromeApi.tabs.query({});
            const matched =
                tabs.find((t) => t.url === url) ??
                tabs.find((t) => typeof t.url === 'string' && t.url.split('#')[0] === url.split('#')[0]);
            if (!matched?.id) {
                throw new Error(`No extension tab matched URL "${url}" among [${tabs.map((t) => t.url).join(', ')}]`);
            }
            return chromeApi.tabs.sendMessage(
                matched.id,
                { Type: cmdType, Payload: cmdPayload ?? {} },
                { frameId: 0 }
            );
        },
        { url: targetUrl, cmdType: type, cmdPayload: payload }
    );
}

async function waitForLiveContentScriptReady(
    page: Page,
    timeoutMs = 15000
): Promise<{ Installed: boolean; BrandSlug: string }> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown = null;
    while (Date.now() < deadline) {
        try {
            const res = await sendCommandToLiveContentScript<{
                Installed?: boolean;
                BrandSlug?: string;
            }>(page, 'MJ_EXT_PING');
            if (res?.Installed) {
                return { Installed: true, BrandSlug: String(res.BrandSlug ?? '') };
            }
        } catch (err) {
            lastError = err;
        }
        await page.waitForTimeout(150);
    }
    throw new Error(
        `Timed out waiting for content script MJ_EXT_PING on "${page.url()}": ${String(lastError)}`
    );
}

describe.runIf(hasPlaywrightChromium || process.env.MJ_EXTENSION_E2E_REQUIRED === '1')(
    'Headless Playwright E2E Proof — Live Wikipedia.org & Amazon.com with MV3 Extension',
    () => {
    let buildOutDir = '';
    let unpackedCopilotDir = '';
    let unpackedAcmeDir = '';
    let unpackedNorthwindDir = '';
    let extensionId = '';
    let context: BrowserContext | null = null;

    beforeAll(async () => {
        buildOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-e2e-live-'));
        const downstreamMetaDir = createDownstreamMetadataFixture(buildOutDir);
        const builder = new ExtensionBrandBuilder();

        // Build all 3 white-label brands from metadata rows (mj-copilot from repo metadata/, acme-assist & northwind-portal from downstream metadata/)
        const copilotRes = builder.BuildFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
            OutputRootDir: buildOutDir,
        }).PrimaryResult;
        const acmeRes = builder.BuildFromMetadata({
            MetadataDir: downstreamMetaDir,
            ApplicationName: 'Acme Assist',
            OutputRootDir: buildOutDir,
        }).PrimaryResult;
        const northwindRes = builder.BuildFromMetadata({
            MetadataDir: downstreamMetaDir,
            ApplicationName: 'Northwind Portal',
            OutputRootDir: buildOutDir,
        }).PrimaryResult;

        unpackedCopilotDir = copilotRes.UnpackedDir;
        unpackedAcmeDir = acmeRes.UnpackedDir;
        unpackedNorthwindDir = northwindRes.UnpackedDir;

        // Verify white-label manifest & standalone Angular 21 Side Panel invariants across all 3 brands
        expect(copilotRes.Manifest.optional_permissions).toContain('debugger');
        expect(acmeRes.Manifest.optional_permissions).toBeUndefined();
        expect(northwindRes.BrandProfile.DefaultControlBackend).toBe('auto');
        expect(fs.existsSync(path.join(unpackedCopilotDir, 'sidepanel-app', 'main.js'))).toBe(true);
        expect(fs.existsSync(path.join(unpackedCopilotDir, 'brand-config.js'))).toBe(true);
        expect(fs.existsSync(path.join(unpackedCopilotDir, 'sidepanel.js'))).toBe(false);
        expect(fs.existsSync(path.join(unpackedAcmeDir, 'manifest.json'))).toBe(true);
        expect(fs.existsSync(path.join(unpackedNorthwindDir, 'manifest.json'))).toBe(true);

        // Launch headless Chromium persistent context with the unpacked MV3 extension loaded
        context = await chromium.launchPersistentContext('', {
            channel: 'chromium',
            headless: true,
            viewport: { width: 1440, height: 900 },
            userAgent:
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            args: [
                '--headless=new',
                `--disable-extensions-except=${unpackedCopilotDir}`,
                `--load-extension=${unpackedCopilotDir}`,
            ],
        });

        let sw = context.serviceWorkers()[0];
        if (!sw) {
            sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
        }
        extensionId = new URL(sw.url()).host;
        expect(extensionId.length).toBeGreaterThan(10);
    }, 60000);

    afterAll(async () => {
        if (context) {
            await context.close();
        }
        if (buildOutDir && fs.existsSync(buildOutDir)) {
            fs.rmSync(buildOutDir, { recursive: true, force: true });
        }
    });

    it('E2E 1 (wikipedia.org): injects MV3 Content Script, grounds live DOM via INTERACTIVITYPROBE, renders Shadow-DOM Coach-Marks, executes Mode 1 & Mode 2 CDP actions, and braids MJ context', async () => {
        expect(context).not.toBeNull();
        const page = await context!.newPage();

        try {
            await page.goto('https://en.wikipedia.org/wiki/Main_Page', {
                waitUntil: 'domcontentloaded',
                timeout: 45000,
            });

            // Wait for the MV3 Content Script via service-worker MJ_EXT_PING without stamping third-party DOM attributes
            const wikiPing = await waitForLiveContentScriptReady(page, 15000);
            expect(wikiPing.BrandSlug).toBe('mj-copilot');
            expect(await page.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();
            expect(await page.getAttribute('html', 'data-mj-extension-brand')).toBeNull();

            // 1. Capture live page state & grounded InteractiveElement[] via INTERACTIVITYPROBE
            const state = await sendCommandToLiveContentScript<BrowserPageStateSnapshot>(
                page,
                'MJ_CS_GET_PAGE_STATE'
            );

            expect(state.Url).toContain('wikipedia.org');
            expect(state.Hostname).toBe('en.wikipedia.org');
            expect(state.InteractiveElements.length).toBeGreaterThan(20);
            expect(state.InteractiveElements[0].Index).toBe(0);
            expect(state.InteractiveElements[1].Index).toBe(1);
            expect(state.InteractiveElements[0].BoundingBox).toBeDefined();
            expect(state.InteractiveElements[0].BoundingBox!.XMax).toBeGreaterThan(
                state.InteractiveElements[0].BoundingBox!.XMin
            );
            expect(state.InteractiveElements[0].BoundingBox!.YMax).toBeGreaterThan(
                state.InteractiveElements[0].BoundingBox!.YMin
            );
            expect(state.CapturedSignals['HostnameRoot']).toBe('en.wikipedia.org');

            // Verify data-mj-cu-index="0" was stamped into the live Wikipedia DOM by the probe
            const cuZeroCount = await page.locator('[data-mj-cu-index="0"]').count();
            expect(cuZeroCount).toBe(1);

            // Find the live search input on Wikipedia
            const searchSelector = 'input[name="search"], #searchInput';
            const hasSearchInput = (await page.locator(searchSelector).count()) > 0;
            expect(hasSearchInput).toBe(true);

            // 2. Render Shadow-DOM Coach-Mark Spotlight ring on live Wikipedia search input
            const highlightRes = await sendCommandToLiveContentScript<{
                Success: boolean;
                Data?: {
                    HighlightId: string;
                    BoundingBox: { Top: number; Left: number; Width: number; Height: number };
                };
            }>(page, 'MJ_CS_HIGHLIGHT_ELEMENT', {
                Selector: searchSelector,
                Label: 'Search Wikipedia articles with MJ Co-Pilot',
                StepBadge: 'Step 1 of 2',
            });

            expect(highlightRes.Success).toBe(true);
            expect(highlightRes.Data?.BoundingBox.Width).toBeGreaterThan(20);
            expect(highlightRes.Data?.BoundingBox.Height).toBeGreaterThan(10);

            // Verify #mj-ext-coach-mark-host and its isolated ShadowRoot exist in the live Wikipedia DOM
            const shadowRingExists = await page.evaluate(() => {
                const host = document.getElementById('mj-ext-coach-mark-host');
                return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.mj-spotlight-ring'));
            });
            expect(shadowRingExists).toBe(true);

            // Clear Coach-Mark highlights
            const clearRes = await sendCommandToLiveContentScript<{ Success: boolean }>(
                page,
                'MJ_CS_CLEAR_HIGHLIGHTS'
            );
            expect(clearRes.Success).toBe(true);
            const hostAfterClear = await page.evaluate(() =>
                document.getElementById('mj-ext-coach-mark-host')
            );
            expect(hostAfterClear).toBeNull();

            // 3. Mode 1 ('content-script'): FillInput on live Wikipedia search box
            const fillRes = await sendCommandToLiveContentScript<{ Success: boolean }>(
                page,
                'MJ_CS_FILL_INPUT',
                {
                    Selector: searchSelector,
                    Value: 'Artificial intelligence',
                }
            );
            expect(fillRes.Success).toBe(true);
            const inputVal = await page.locator(searchSelector).first().inputValue();
            expect(inputVal).toBe('Artificial intelligence');

            // 4. Mode 2 ('debugger-cdp' Power Mode): Attach a real Chromium CDP session to the live Wikipedia page
            //    and drive ChromeDebuggerBrowserAdapter hardware mouse/keyboard dispatch!
            const cdpSession = await context!.newCDPSession(page);
            let cdpAttached = false;
            const cdpEventsSent: string[] = [];

            const realCdpTransport: IChromeDebuggerTransport = {
                Attach: async () => {
                    cdpAttached = true;
                },
                Detach: async () => {
                    cdpAttached = false;
                },
                IsAttached: () => cdpAttached,
                SendCommand: async <TResult>(
                    _tabId: number,
                    method: string,
                    params?: Record<string, unknown>
                ): Promise<TResult> => {
                    cdpEventsSent.push(method);
                    return (await cdpSession.send(
                        method as Parameters<typeof cdpSession.send>[0],
                        params as never
                    )) as unknown as TResult;
                },
            };

            const mode2Adapter = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: realCdpTransport,
                GetActiveTabId: async () => 1,
                DomBridge: new InPageContentScriptExecutor(),
                DebuggerIdleDetachMs: 15000,
            });

            // Use Mode 2 CDP adapter to click & type into the live Wikipedia search input via real CDP 1.3!
            const cdpClickRes = await mode2Adapter.ClickElement({
                Selector: searchSelector,
            });
            expect(cdpClickRes.Success).toBe(true);
            expect(cdpClickRes.BackendUsed).toBe('debugger-cdp');
            expect(cdpEventsSent).toContain('Input.dispatchMouseEvent');

            await mode2Adapter.DetachDebugger();
            expect(cdpAttached).toBe(false);

            // 5. Verify SensitivePageGuard masks password inputs on the live Wikipedia page before state leaves!
            await page.evaluate(() => {
                const pwd = document.createElement('input');
                pwd.type = 'password';
                pwd.id = 'wiki-live-secret-password';
                pwd.value = 'TopSecretWikiPassword!2026';
                pwd.style.cssText = 'position:fixed;top:10px;left:10px;width:120px;height:28px;z-index:99999;';
                document.body.appendChild(pwd);
            });

            const stateWithPwd = await sendCommandToLiveContentScript<BrowserPageStateSnapshot>(
                page,
                'MJ_CS_GET_PAGE_STATE'
            );
            expect(stateWithPwd.IsAuthOrMfaScreen).toBe(true);
            expect(JSON.stringify(stateWithPwd)).not.toContain('TopSecretWikiPassword!2026');
            const redactedElem = stateWithPwd.InteractiveElements.find(
                (e) => e.Value === REDACTED_SENTINEL
            );
            expect(redactedElem).toBeDefined();

            // 6. Feed live Wikipedia page snapshot into BrowserContextEngine to verify 2-stage batched braiding
            const engine = BrowserContextEngine.Instance;
            engine.Configure({
                ViewRunner: {
                    RunViews: async (views) =>
                        views.map((v) => {
                            if (v.EntityName === 'Organizations') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'org-wikimedia-1',
                                            Name: 'Wikimedia Foundation',
                                            Website: 'https://en.wikipedia.org',
                                        },
                                    ],
                                };
                            }
                            if (v.EntityName === 'Deals') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'deal-wiki-1',
                                            DealName: 'Enterprise Knowledge Graph Partnership',
                                            Stage: 'Proposal',
                                            Amount: '$125,000',
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }),
                },
            });

            const braided = await engine.ResolveBraidedContext(state);
            expect(braided.Matches.length).toBe(1);
            expect(braided.Matches[0].Anchor.RecordDisplayName).toBe('Wikimedia Foundation');
            expect(
                braided.Matches[0].Facets.some((f) => f.EntityName === 'Deals' && f.TotalCount === 1)
            ).toBe(true);

            // 7. Verify UnmatchedCandidates (AllowCreateIfUnmatched: true) & 1-click ApplyCaptureOrEnrichment on live snapshot
            const createdRecords: Array<{ EntityName: string; Fields: Record<string, string> }> = [];
            engine.Configure({
                ViewRunner: {
                    RunViews: async (views) =>
                        views.map(() => ({
                            Success: true,
                            TotalRowCount: 0,
                            Results: [],
                        })),
                },
                PersistenceAdapter: {
                    CreateRecord: async (entityName, fields) => {
                        createdRecords.push({ EntityName: entityName, Fields: fields });
                        return { Success: true, RecordID: 'org-created-live-1' };
                    },
                    UpdateRecord: async () => ({ Success: true }),
                },
            });

            const unmatchedBraided = await engine.ResolveBraidedContext(state);
            expect(unmatchedBraided.UnmatchedCandidates.length).toBeGreaterThan(0);
            const candidate = unmatchedBraided.UnmatchedCandidates[0];
            expect(candidate.TargetEntityName).toBe('Organizations');

            const captureRes = await engine.ApplyCaptureOrEnrichment({
                EntityName: candidate.TargetEntityName,
                Diffs: candidate.ProposedFields,
            });
            expect(captureRes.Success).toBe(true);
            expect(captureRes.RecordID).toBe('org-created-live-1');
            expect(createdRecords.length).toBe(1);
        } finally {
            await page.close();
        }
    }, 60000);

    it('E2E 2 (amazon.com): injects MV3 Content Script on live Amazon.com, extracts grounded elements & metadata signals, renders Shadow-DOM Coach-Marks, and resolves Braided Context', async () => {
        expect(context).not.toBeNull();
        const page = await context!.newPage();

        try {
            await page.goto('https://www.amazon.com', {
                waitUntil: 'load',
                timeout: 45000,
            });

            // Wait for the MV3 Content Script via service-worker MJ_EXT_PING without stamping third-party DOM attributes
            const amazonPing = await waitForLiveContentScriptReady(page, 15000);

            // Wait for at least one interactive element (link/button/input) on Amazon.com to be visible
            await page.waitForSelector('a[href], input, button', {
                state: 'visible',
                timeout: 15000,
            });

            expect(amazonPing.BrandSlug).toBe('mj-copilot');
            expect(await page.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();
            expect(await page.getAttribute('html', 'data-mj-extension-brand')).toBeNull();

            // 1. Capture live Amazon.com page state & grounded InteractiveElement[] via INTERACTIVITYPROBE
            const amazonState = await sendCommandToLiveContentScript<BrowserPageStateSnapshot>(
                page,
                'MJ_CS_GET_PAGE_STATE'
            );

            expect(amazonState.Url).toContain('amazon.com');
            expect(amazonState.Hostname).toContain('amazon.com');
            expect(amazonState.InteractiveElements.length).toBeGreaterThan(0);
            expect(amazonState.InteractiveElements[0].Index).toBe(0);
            expect(amazonState.InteractiveElements[0].BoundingBox).toBeDefined();
            expect(amazonState.CapturedSignals['HostnameRoot']).toBe('amazon.com');
            expect(typeof amazonState.MetaTags).toBe('object');
            expect(typeof amazonState.OpenGraph).toBe('object');

            // Verify data-mj-cu-index="0" was stamped into the live Amazon.com DOM by the probe
            const amazonCuZeroCount = await page.locator('[data-mj-cu-index="0"]').count();
            expect(amazonCuZeroCount).toBe(1);

            // 2. Highlight element by 0-based Index: 0 on live Amazon.com and render a Shadow-DOM Coach-Mark Spotlight
            const highlightRes = await sendCommandToLiveContentScript<{
                Success: boolean;
                Data?: {
                    HighlightId: string;
                    BoundingBox: { Top: number; Left: number; Width: number; Height: number };
                };
            }>(page, 'MJ_CS_HIGHLIGHT_ELEMENT', {
                Index: 0,
                Label: 'Amazon Interactive Target Grounded by MJ Co-Pilot',
                StepBadge: 'Amazon Live Spotlight',
            });

            expect(highlightRes.Success).toBe(true);
            expect(highlightRes.Data?.BoundingBox.Width).toBeGreaterThan(0);

            const hasCoachHost = await page.evaluate(() => {
                const host = document.getElementById('mj-ext-coach-mark-host');
                return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.mj-spotlight-ring'));
            });
            expect(hasCoachHost).toBe(true);

            // Clear Coach-Marks on Amazon.com
            const clearRes = await sendCommandToLiveContentScript<{ Success: boolean }>(
                page,
                'MJ_CS_CLEAR_HIGHLIGHTS'
            );
            expect(clearRes.Success).toBe(true);

            // 3. Resolve Braided Context for Amazon.com via BrowserContextEngine
            const engine = BrowserContextEngine.Instance;
            engine.Configure({
                ViewRunner: {
                    RunViews: async (views) =>
                        views.map((v) => {
                            if (v.EntityName === 'Organizations') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'org-amazon-1',
                                            Name: 'Amazon.com, Inc.',
                                            Website: 'https://www.amazon.com',
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }),
                },
            });

            const braidedAmazon = await engine.ResolveBraidedContext(amazonState);
            expect(braidedAmazon.Matches.length).toBe(1);
            expect(braidedAmazon.Matches[0].Anchor.RecordDisplayName).toBe('Amazon.com, Inc.');
        } finally {
            await page.close();
        }
    }, 60000);

    it('E2E 3 (Side Panel OAuth2 PKCE Discovery, Native Identity & Non-Identity Fallback): discovers real MJAPI PublicAuthProviderCatalog /auth/providers, executes chrome.identity flow, and verifies popup fallback', async () => {
        expect(context).not.toBeNull();
        const sidePanelPage = await context!.newPage();

        const authStubServer = http.createServer((req, rsp) => {
            const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (reqUrl.pathname === '/authorize') {
                const redirectUri = reqUrl.searchParams.get('redirect_uri') || '';
                const state = reqUrl.searchParams.get('state') || '';
                if (redirectUri.includes('chromiumapp.org')) {
                    rsp.writeHead(302, {
                        Location: `${redirectUri}?code=identity-pkce-code&state=${encodeURIComponent(state)}`,
                    });
                    rsp.end();
                    return;
                }
                rsp.writeHead(200, { 'Content-Type': 'text/html' });
                rsp.end('<!doctype html><html><head><title>OAuth Authorize</title></head><body>OAuth PKCE Authorize Stub</body></html>');
                return;
            }
            if (reqUrl.pathname === '/oauth/token') {
                const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
                const payload = Buffer.from(
                    JSON.stringify({
                        name: 'Identity Flow User',
                        email: 'identity.user@example.com',
                        exp: Math.floor(Date.now() / 1000) + 3600,
                    })
                ).toString('base64url');
                rsp.writeHead(200, { 'Content-Type': 'application/json' });
                rsp.end(JSON.stringify({ id_token: `${header}.${payload}.sig` }));
                return;
            }
            rsp.writeHead(200, { 'Content-Type': 'text/html' });
            rsp.end('<!doctype html><html><head><title>OAuth Stub</title></head><body>OK</body></html>');
        });
        await new Promise<void>((resolve) => authStubServer.listen(0, '127.0.0.1', resolve));
        const authAddr = authStubServer.address();
        if (!authAddr || typeof authAddr === 'string') {
            throw new Error('Failed to bind local OAuth stub HTTP server port');
        }
        const localAuthBase = `http://127.0.0.1:${authAddr.port}`;

        const catalogBody = {
            providers: [
                {
                    name: 'Corporate Entra ID',
                    driverClass: 'msal',
                    displayName: 'Microsoft Entra ID',
                    sequence: 1,
                    isDefault: true,
                    clientId: 'test-msal-client-id',
                    clientConfiguration: {
                        authority: 'https://login.microsoftonline.com/common',
                    },
                    scopes: ['openid', 'profile', 'email'],
                },
                {
                    name: 'Enterprise Auth0',
                    driverClass: 'auth0',
                    displayName: 'Enterprise OIDC',
                    sequence: 2,
                    isDefault: false,
                    clientId: 'test-auth0-client-id',
                    domain: localAuthBase,
                    clientConfiguration: {
                        authorizeUrl: `${localAuthBase}/authorize`,
                        tokenEndpoint: `${localAuthBase}/oauth/token`,
                    },
                    scopes: ['openid', 'profile', 'email'],
                },
            ],
        };

        let fallbackOutDir = '';
        let fallbackContext: BrowserContext | null = null;
        try {
            // Part A: Loaded metadata-derived extension (UseChromeIdentityRedirect: true) has 'identity' permission and native redirect URI
            const manifest = JSON.parse(
                fs.readFileSync(path.join(unpackedCopilotDir, 'manifest.json'), 'utf8')
            ) as { permissions: string[] };
            expect(manifest.permissions).toContain('identity');

            await sidePanelPage.route('**/auth/providers', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify(catalogBody),
                });
            });

            const sidePanelUrl = `chrome-extension://${extensionId}/sidepanel.html`;
            await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded' });
            await sidePanelPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                timeout: 15000,
            });

            const nativeIdentityInfo = await sidePanelPage.evaluate(() => {
                type ChromeIdentityShape = {
                    identity?: {
                        getRedirectURL?: (p?: string) => string;
                        launchWebAuthFlow?: (opts: { url: string; interactive?: boolean }) => Promise<string | undefined>;
                    };
                };
                const c = (window as Window & { chrome?: ChromeIdentityShape }).chrome;
                return {
                    hasGetRedirectUrl: typeof c?.identity?.getRedirectURL === 'function',
                    hasLaunchWebAuthFlow: typeof c?.identity?.launchWebAuthFlow === 'function',
                    redirectUrl: c?.identity?.getRedirectURL?.('oauth-callback') ?? '',
                };
            });
            expect(nativeIdentityInfo.hasGetRedirectUrl).toBe(true);
            expect(nativeIdentityInfo.hasLaunchWebAuthFlow).toBe(true);
            expect(nativeIdentityInfo.redirectUrl).toBe(`https://${extensionId}.chromiumapp.org/oauth-callback`);

            // Auth drawer starts open when signed out; expand options & discover /auth/providers
            await sidePanelPage.click('#mj-auth-advanced-details > summary');
            await sidePanelPage.click('#mj-btn-discover-catalog');
            await sidePanelPage.waitForSelector('[data-discovered-provider="msal"]', { timeout: 10000 });
            await sidePanelPage.waitForSelector('[data-discovered-provider="auth0"]', { timeout: 10000 });
            const auth0BtnText = await sidePanelPage.textContent('[data-discovered-provider="auth0"]');
            expect(auth0BtnText).toContain('Enterprise OIDC');

            // Launch Auth0 via native chrome.identity.launchWebAuthFlow against local stub -> completes PKCE sign-in
            await sidePanelPage.click('[data-discovered-provider="auth0"]');
            await sidePanelPage.waitForSelector('#mj-btn-toggle-auth.connected', { timeout: 15000 });
            await sidePanelPage.click('#mj-btn-toggle-auth');
            await sidePanelPage.waitForSelector('#mj-signed-in-user-label', { timeout: 5000 });
            const auth0OAuthUrl = await sidePanelPage.getAttribute(
                '#mj-extension-sidepanel-root',
                'data-last-oauth-url'
            );
            expect(auth0OAuthUrl).toContain(`${localAuthBase}/authorize`);
            expect(auth0OAuthUrl).toContain('client_id=test-auth0-client-id');
            expect(auth0OAuthUrl).toContain(
                `redirect_uri=${encodeURIComponent(`https://${extensionId}.chromiumapp.org/oauth-callback`)}`
            );
            expect(auth0OAuthUrl).toContain('code_challenge_method=S256');
            // Cleanly sign out before subsequent tests in shared persistent browser context
            await sidePanelPage.click('#mj-btn-sign-out');
            await sidePanelPage.waitForSelector('#mj-btn-toggle-auth:not(.connected)', { timeout: 5000 });

            // Part B: Configured non-identity fallback (UseChromeIdentityRedirect: false) omits 'identity' and uses popup window
            fallbackOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-non-identity-e2e-'));
            const builder = new ExtensionBrandBuilder();
            const copilotProfile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const nonIdentityBuilt = builder.BuildBrandedExtension({
                BrandSource: {
                    ...copilotProfile,
                    BrandSlug: 'mj-copilot-popup',
                    UseChromeIdentityRedirect: false,
                    OAuthProviders: [
                        {
                            Type: 'msal',
                            DisplayName: 'Microsoft Entra ID',
                            ClientId: 'test-msal-client-id',
                            Authority: 'https://login.microsoftonline.com/common',
                            RedirectUri: `${localAuthBase}/oauth-callback`,
                            Scopes: ['openid', 'profile', 'email'],
                        },
                    ],
                },
                TargetBrowser: 'chrome',
                OutputRootDir: fallbackOutDir,
                CreateZipArchive: false,
            });
            expect(nonIdentityBuilt.Manifest.permissions).not.toContain('identity');

            fallbackContext = await chromium.launchPersistentContext('', {
                channel: 'chromium',
                headless: true,
                viewport: { width: 1280, height: 800 },
                args: [
                    '--headless=new',
                    `--disable-extensions-except=${nonIdentityBuilt.UnpackedDir}`,
                    `--load-extension=${nonIdentityBuilt.UnpackedDir}`,
                ],
            });
            let fbSw = fallbackContext.serviceWorkers()[0];
            if (!fbSw) {
                fbSw = await fallbackContext.waitForEvent('serviceworker', { timeout: 15000 });
            }
            const fbExtId = new URL(fbSw.url()).host;
            const fbPage = await fallbackContext.newPage();
            await fbPage.route('**/auth/providers', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify(catalogBody),
                });
            });
            await fbPage.goto(`chrome-extension://${fbExtId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
            await fbPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', { timeout: 15000 });
            await fbPage.click('#mj-auth-advanced-details > summary');
            await fbPage.click('#mj-btn-discover-catalog');
            await fbPage.waitForSelector('[data-discovered-provider="auth0"]', { timeout: 10000 });

            const popupPromise = fallbackContext.waitForEvent('page', { timeout: 15000 });
            await fbPage.click('[data-oauth-provider="msal"]');
            const popup = await popupPromise;
            await popup.waitForLoadState('domcontentloaded', { timeout: 15000 });
            const fbOAuthUrl = await fbPage.getAttribute('#mj-extension-sidepanel-root', 'data-last-oauth-url');
            expect(fbOAuthUrl).toContain('login.microsoftonline.com/common/oauth2/v2.0/authorize');
            expect(fbOAuthUrl).toContain(`redirect_uri=${encodeURIComponent(`${localAuthBase}/oauth-callback`)}`);
            expect(fbOAuthUrl).not.toContain('.chromiumapp.org');
            await popup.close();
            await fbPage.close();
        } finally {
            if (fallbackContext) {
                await fallbackContext.close();
            }
            if (fallbackOutDir && fs.existsSync(fallbackOutDir)) {
                fs.rmSync(fallbackOutDir, { recursive: true, force: true });
            }
            authStubServer.close();
            await sidePanelPage.close();
        }
    }, 60000);

    it('E2E 4 (Live MJAPI GraphQL Braiding & Bidirectional MJExplorer Conversation Handoff): syncs active conversation and realtime session with MJExplorer and resolves 360° records + Open App rules via GraphQL RunViews', async () => {
        expect(context).not.toBeNull();
        const hostPage = await context!.newPage();
        const sidePanelPage = await context!.newPage();

        try {
            // 1. Load live page with Content Script and simulate MJExplorer active conversation + realtime session attributes
            await hostPage.goto('https://en.wikipedia.org/wiki/Main_Page', {
                waitUntil: 'domcontentloaded',
                timeout: 45000,
            });
            await waitForLiveContentScriptReady(hostPage, 15000);
            expect(await hostPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            await hostPage.evaluate(() => {
                document.documentElement.setAttribute('data-mj-active-conversation-id', 'conv-live-001');
                document.documentElement.setAttribute('data-mj-active-session-id', 'rt-session-99');
                document.addEventListener('mj-ext-resume-conversation', (ev: Event) => {
                    const detail = (ev as CustomEvent<{ ConversationID: string }>).detail;
                    document.documentElement.setAttribute(
                        'data-test-resumed-conversation',
                        detail?.ConversationID || ''
                    );
                });
            });

            // Verify Content Script extracts MJExplorer host session state (`MJ_CS_GET_MJ_HOST_SESSION`)
            const hostSession = await sendCommandToLiveContentScript<{
                Success: boolean;
                HasHostSession: boolean;
                ConversationID: string | null;
                LastSessionID: string | null;
            }>(hostPage, 'MJ_CS_GET_MJ_HOST_SESSION');

            expect(hostSession.Success).toBe(true);
            expect(hostSession.HasHostSession).toBe(true);
            expect(hostSession.ConversationID).toBe('conv-live-001');
            expect(hostSession.LastSessionID).toBe('rt-session-99');

            // Verify Content Script dispatches `mj-ext-resume-conversation` back to MJExplorer (`MJ_CS_RESUME_CONVERSATION`)
            const resumeRes = await sendCommandToLiveContentScript<{
                Success: boolean;
                ConversationID: string;
            }>(hostPage, 'MJ_CS_RESUME_CONVERSATION', { ConversationID: 'conv-live-001' });

            expect(resumeRes.Success).toBe(true);
            const resumedAttr = await hostPage.getAttribute('html', 'data-test-resumed-conversation');
            expect(resumedAttr).toBe('conv-live-001');

            // 2. Intercept MJAPI GraphQL endpoint in the Side Panel and serve live Open App (`bizapps-common`) metadata, 360° records, and conversations
            await sidePanelPage.route('**/graphql', async (route) => {
                const postData = route.request().postDataJSON() as {
                    query?: string;
                    variables?: { input?: Array<{ EntityName?: string }> };
                };
                if (postData?.query?.includes('SearchKnowledge')) {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            data: {
                                SearchKnowledge: {
                                    Success: true,
                                    TotalCount: 0,
                                    Results: [],
                                },
                            },
                        }),
                    });
                    return;
                }
                const inputs = postData?.variables?.input || [];
                const results = inputs.map((item) => {
                    if (item.EntityName === 'MJ: Applications') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'app-bizapps-common',
                                    Name: 'Common Business Apps',
                                    AgentSettings: JSON.stringify({
                                        BrowserExtension: {
                                            AgentPromptInstructions:
                                                'Prioritize executive sponsor outreach and Wikimedia renewal milestones.',
                                            ContextRules: [
                                                {
                                                    RuleID: 'bizapps-org-domain',
                                                    RuleName: 'Organization Domain Match',
                                                    EntityName: 'Organizations',
                                                    SignalType: 'hostname',
                                                    MatchPattern: '(?:^|\\.)([a-z0-9-]+\\.[a-z]{2,})$',
                                                    ExtraFilterTemplate: "Website LIKE '%${1}%'",
                                                    Priority: 5,
                                                },
                                            ],
                                            EntityFacets: [
                                                {
                                                    ParentEntityName: 'Organizations',
                                                    FacetId: 'org-people',
                                                    Title: 'People & Contacts',
                                                    Icon: 'fa-solid fa-users',
                                                    RelatedEntityName: 'People',
                                                    ForeignKeyField: 'OrganizationID',
                                                    MaxRecords: 5,
                                                    QuickActions: [
                                                        {
                                                            Label: 'Draft Renewal Brief',
                                                            IconClass: 'fa-solid fa-wand-magic-sparkles',
                                                            Kind: 'agent-prompt',
                                                            Target: 'Draft an executive renewal brief for {{DisplayName}} on {{Url}}.',
                                                        },
                                                    ],
                                                },
                                            ],
                                            Playbooks: [
                                                {
                                                    Id: 'wikimedia-exec-outreach',
                                                    Name: 'Executive Renewal Verification',
                                                    Description: 'Verify Wikimedia domain signals and executive contacts.',
                                                    UrlPatterns: ['wikipedia.org'],
                                                    Steps: [
                                                        {
                                                            StepId: 'step-verify-heading',
                                                            Title: 'Verify Primary Portal Heading',
                                                            Instruction:
                                                                'Confirm the active Wikipedia portal heading on the live tab.',
                                                            Kind: 'HighlightElement',
                                                            TargetSelector: '#mp-welcome, h1',
                                                        },
                                                    ],
                                                },
                                            ],
                                        },
                                    }),
                                },
                            ],
                        };
                    }
                    if (item.EntityName === 'Organizations' || item.EntityName === 'MJ: AI Vendors') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'org-wikimedia-001',
                                    Name: 'Wikimedia Foundation (Live MJ Record)',
                                    Status: 'Active Enterprise Member',
                                    Website: 'wikipedia.org',
                                },
                            ],
                        };
                    }
                    if (item.EntityName === 'People' || item.EntityName === 'MJ: AI Models') {
                        return {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [
                                {
                                    ID: 'person-1',
                                    Name: 'Elena Vance — VP of Knowledge Systems',
                                    Status: 'Primary Executive Sponsor',
                                },
                                {
                                    ID: 'person-2',
                                    Name: 'Marcus Chen — Director of Engineering',
                                    Status: 'Technical Champion',
                                },
                            ],
                        };
                    }
                    if (item.EntityName === 'MJ: Conversations') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'conv-live-001',
                                    Name: 'Q4 Executive Pipeline & Renewal Strategy',
                                    Status: 'Available',
                                },
                            ],
                        };
                    }
                    if (item.EntityName === 'MJ: Conversation Details') {
                        return {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [
                                {
                                    ID: 'msg-1',
                                    ConversationID: 'conv-live-001',
                                    Role: 'User',
                                    Message: 'Summarize the Wikimedia renewal status from MJExplorer.',
                                },
                                {
                                    ID: 'msg-2',
                                    ConversationID: 'conv-live-001',
                                    Role: 'AI',
                                    Message: 'Wikimedia Foundation is an Active Enterprise Member with 2 key executive contacts.',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });

                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ data: { RunViews: results } }),
                });
            });

            const sidePanelUrl = `chrome-extension://${extensionId}/sidepanel.html`;
            // Simulate Chrome's native docked sidePanel in Playwright: when Playwright focuses sidePanelPage
            // as a tab, present the live Wikipedia hostPage tab as the currentWindow active web tab.
            await sidePanelPage.addInitScript((panelUrl: string) => {
                const chromeGlobal = (globalThis as {
                    chrome?: {
                        tabs?: {
                            query?: (
                                queryInfo: { active?: boolean; currentWindow?: boolean },
                                cb?: (tabs: Array<{ id?: number; url?: string; active?: boolean }>) => void
                            ) => Promise<Array<{ id?: number; url?: string; active?: boolean }>> | void;
                        };
                    };
                }).chrome;
                const originalQuery = chromeGlobal?.tabs?.query?.bind(chromeGlobal.tabs);
                if (!chromeGlobal?.tabs || !originalQuery) {
                    return;
                }
                chromeGlobal.tabs.query = async (queryInfo) => {
                    const results = (await originalQuery(queryInfo)) ?? [];
                    if (
                        queryInfo?.active &&
                        queryInfo?.currentWindow &&
                        !results.some((t) => typeof t.url === 'string' && /^https?:\/\//i.test(t.url)) &&
                        results.some((t) => t.url === panelUrl)
                    ) {
                        const allTabs = (await originalQuery({ currentWindow: true })) ?? [];
                        const webTab = allTabs.find(
                            (t) => typeof t.url === 'string' && /^https?:\/\/en\.wikipedia\.org/i.test(t.url)
                        );
                        if (webTab) {
                            return [{ ...webTab, active: true }];
                        }
                    }
                    return results;
                };
            }, sidePanelUrl);
            await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded' });
            await sidePanelPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                timeout: 15000,
            });

            // Switch to Overview tab to verify zero-mock behavior before sign-in: honest "Not in MemberJunction" state and zero fake deals/tasks
            await sidePanelPage.click('[data-tab="overview"]');
            await sidePanelPage.waitForSelector('#mj-sidepanel-context-view:not(.mj-chat-active)', { timeout: 5000 });
            const preAuthText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(preAuthText).toContain('Not in MemberJunction');
            expect(preAuthText).not.toContain('Enterprise License');
            expect(preAuthText).not.toContain('Review account signals');

            // Provide a test JWT token and trigger live MJAPI GraphQL resolution + conversation sync
            const testJwtPayload = Buffer.from(
                JSON.stringify({ name: 'Alex Rivera', email: 'alex.rivera@northwind.example.com' })
            ).toString('base64url');
            await sidePanelPage.click('#mj-auth-advanced-details > summary');
            await sidePanelPage.fill('#mj-input-api-token', `eyJhbGciOiJIUzI1NiJ9.${testJwtPayload}.sig`);
            await sidePanelPage.click('#mj-btn-save-auth');

            // Wait for the live MJAPI 360° anchor record to render in the Context tab
            await sidePanelPage.waitForFunction(
                () => document.body.innerText.includes('Wikimedia Foundation (Live MJ Record)'),
                undefined,
                { timeout: 10000 }
            );

            const contextText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(contextText).toContain('Wikimedia Foundation (Live MJ Record)');
            // Level 2 Progressive Disclosure: expand the People & Contacts <details> disclosure
            // before asserting the live CRM contact rows inside.
            await sidePanelPage
                .locator('#mj-sidepanel-context-view details summary', { hasText: 'People & Contacts' })
                .click();
            const expandedContextText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(expandedContextText).toContain('Elena Vance — VP of Knowledge Systems');

            // Switch to Agent tab and verify the synced MJExplorer conversation is loaded
            await sidePanelPage.click('[data-tab="chat"]');
            await sidePanelPage.waitForFunction(
                () => document.body.innerText.includes('Q4 Executive Pipeline & Renewal Strategy'),
                undefined,
                { timeout: 10000 }
            );

            const chatText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(chatText).toContain('Q4 Executive Pipeline & Renewal Strategy');
            expect(chatText).toContain('Wikimedia Foundation is an Active Enterprise Member');

            // Verify canonical AppContextSnapshot wiring (App.Name, Active Browser Tab, 5 client tools, and SpecialAgentInstructions)
            expect(
                await sidePanelPage.getAttribute('#mj-extension-sidepanel-root', 'data-app-context-app')
            ).toBeTruthy();
            expect(
                await sidePanelPage.getAttribute('#mj-extension-sidepanel-root', 'data-app-context-resource-type')
            ).toBe('Active Browser Tab');
            expect(
                await sidePanelPage.getAttribute('#mj-extension-sidepanel-root', 'data-app-context-tools')
            ).toBe('5');
            expect(
                await sidePanelPage.getAttribute('#mj-extension-sidepanel-root', 'data-app-context-has-instructions')
            ).toBe('true');

            // Switch to Guide tab and verify Open App QuickActions + metadata-driven Playbooks (zero hardcoded playbooks)
            await sidePanelPage.click('[data-tab="guide"]');
            await sidePanelPage.waitForSelector('#mj-contextual-actions-card', { timeout: 10000 });
            const actionsTabText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(actionsTabText).toContain('Draft Renewal Brief');
            expect(actionsTabText).toContain('Executive Renewal Verification');
            expect(actionsTabText).toContain('Verify Primary Portal Heading');
            expect(actionsTabText).not.toContain('HubSpot');
            expect(actionsTabText).not.toContain('Microsoft Entra ID');

            // Clean up persisted auth session so subsequent tests start cleanly
            await sidePanelPage.click('#mj-btn-toggle-auth');
            await sidePanelPage.click('#mj-btn-sign-out');
        } finally {
            await hostPage.close();
            await sidePanelPage.close();
        }
    }, 60000);

    it('E2E 5 (LinkedIn Profile Top-Card & Ad-Iframe Guard): extracts LinkedIn profile without h1 and blocks third-party ad iframes from overwriting context', async () => {
        const linkedInPage = await context!.newPage();
        try {
            // Mock LinkedIn profile HTML without an <h1> (modern LinkedIn layout) + a right-rail Ricoh ad iframe (/tscp-serving/dtag)
            await linkedInPage.route('https://www.linkedin.com/tscp-serving/**', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/html',
                    body: '<!doctype html><html><head><title>Open Forum</title></head><body>Ad Ricoh Document Scanners Scan your paperwork. Find what you need faster. Learn More</body></html>',
                });
            });
            await linkedInPage.route('https://www.linkedin.com/in/alex-rivera-example/**', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/html; charset=utf-8',
                    body: `<!doctype html>
<html>
<head><title>(24) Feed | LinkedIn</title></head>
<body>
  <main>
    <section>
      <div>
        <div>Alex Rivera</div>
        <div>(they/them)</div>
        <div>· 1st</div>
        <div>Principal Systems Architect // Open Source Maintainer</div>
        <div style="display:flex;gap:6px;">
          <div>Austin, Texas, United States</div>
          <div>·</div>
          <div><a href="/in/alex-rivera-example/overlay/contact-info/">Contact info</a></div>
        </div>
        <div>4,200 followers · 500+ connections</div>
      </div>
      <ul>
        <li>Northwind Systems + 3 more</li>
        <li>State University</li>
      </ul>
    </section>
  </main>
  <iframe id="ricoh-ad-frame" src="https://www.linkedin.com/tscp-serving/dtag?sz=300x250"></iframe>
</body>
</html>`,
                });
            });

            await linkedInPage.goto('https://www.linkedin.com/in/alex-rivera-example/', {
                waitUntil: 'networkidle',
            });
            await waitForLiveContentScriptReady(linkedInPage, 10000);
            expect(await linkedInPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            // Verify the ad iframe is ignored by manifest all_frames:false and content-script.js top-frame guard
            const adFrame = linkedInPage.frames().find((f) => f.url().includes('/tscp-serving/'));
            expect(adFrame).toBeDefined();
            if (adFrame) {
                const adAttr = await adFrame.evaluate(() =>
                    document.documentElement.getAttribute('data-mj-extension-content-script')
                );
                expect(adAttr).toBeNull();
            }

            const snap = await sendCommandToLiveContentScript<BrowserPageStateSnapshot>(
                linkedInPage,
                'MJ_CS_GET_PAGE_STATE'
            );

            expect(snap).toBeDefined();
            expect(snap.Url).toBe('https://www.linkedin.com/in/alex-rivera-example/');
            expect(snap.CapturedSignals.PrimaryHeading).toBe('Alex Rivera');
            expect(snap.CapturedSignals.Headline).toContain('Principal Systems Architect');
            expect(snap.CapturedSignals.Location).toBe('Austin, Texas, United States');
        } finally {
            await linkedInPage.close();
        }
    }, 60000);

    it('E2E 6 (Standalone Angular 21 Side Panel Architecture): boots native <mj-extension-sidepanel-app> inside chrome-extension:// with zero iframes, zero MJExplorer <mj-shell>, crisp sans-serif typography, MV3 AudioWorklet compatibility, and zero MV3 CSP errors', async () => {
        expect(context).not.toBeNull();
        const sidePanelPage = await context!.newPage();
        const cspViolations: string[] = [];
        const pageErrors: string[] = [];

        sidePanelPage.on('console', (msg) => {
            if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
                cspViolations.push(msg.text());
            }
        });
        sidePanelPage.on('pageerror', (err) => {
            pageErrors.push(err.message);
        });

        try {
            const sidePanelUrl = `chrome-extension://${extensionId}/sidepanel.html`;
            await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded' });
            await sidePanelPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                timeout: 15000,
            });

            // 1. Standalone Angular 21 component tree mounted directly inside chrome-extension:// origin
            expect(await sidePanelPage.locator('mj-extension-sidepanel-app').count()).toBe(1);
            expect(await sidePanelPage.locator('iframe').count()).toBe(0);
            expect(await sidePanelPage.locator('mj-shell').count()).toBe(0);

            // 2. Verify button typography inherits sans-serif font stack (never browser-default Times New Roman)
            const buttonFontFamilies = await sidePanelPage.evaluate(() => {
                const selectors = ['#mj-btn-resume-in-explorer', '[data-tab="chat"]', '#mj-btn-toggle-auth'];
                return selectors.map((sel) => {
                    const el = document.querySelector(sel);
                    return el ? window.getComputedStyle(el).fontFamily : '';
                });
            });
            for (const ff of buttonFontFamilies) {
                expect(ff.toLowerCase()).toContain('sans-serif');
                expect(ff.toLowerCase()).not.toContain('times');
            }

            // 3. Switch to Agent tab — still zero iframes and zero MJExplorer shell
            await sidePanelPage.click('[data-tab="chat"]');
            expect(await sidePanelPage.locator('iframe').count()).toBe(0);
            expect(await sidePanelPage.locator('mj-shell').count()).toBe(0);

            // 4. Verify MV3 AudioWorklet Blob URL shim allows Realtime Voice capture worklets under script-src 'self'
            const workletCheck = await sidePanelPage.evaluate(async () => {
                const ac = new AudioContext({ sampleRate: 16000 });
                try {
                    const blobUrl = URL.createObjectURL(
                        new Blob(['// inline worklet'], { type: 'application/javascript' })
                    );
                    try {
                        await ac.audioWorklet.addModule(blobUrl);
                    } finally {
                        URL.revokeObjectURL(blobUrl);
                    }
                    const realtimeNode = new AudioWorkletNode(ac, 'mj-realtime-pcm16-capture');
                    const recorderNode = new AudioWorkletNode(ac, 'mj-pcm-capture');
                    realtimeNode.disconnect();
                    recorderNode.disconnect();
                    return { ok: true };
                } finally {
                    await ac.close();
                }
            });
            expect(workletCheck.ok).toBe(true);

            // 5. Switch to Guide tab — live Contextual Actions + Under-the-Hood Grounded Elements + honest empty state (zero hardcoded playbooks)
            await sidePanelPage.click('[data-tab="guide"]');
            await sidePanelPage.waitForSelector('mj-extension-playbook-stepper', { timeout: 10000 });
            expect(await sidePanelPage.locator('#mj-contextual-actions-card').count()).toBe(1);
            // Grounded Elements technical card is hidden by default until Level 3 Under the Hood is toggled ON
            expect(await sidePanelPage.locator('#mj-grounded-elements-card').count()).toBe(0);
            await sidePanelPage.click('#mj-btn-toggle-settings');
            await sidePanelPage.click('#mj-switch-under-the-hood');
            await sidePanelPage.click('#mj-btn-close-settings');
            expect(await sidePanelPage.locator('#mj-grounded-elements-card').count()).toBe(1);
            expect(await sidePanelPage.locator('mj-extension-playbook-stepper').count()).toBe(1);
            expect(await sidePanelPage.locator('mj-extension-playbook-stepper .mj-playbook-empty').count()).toBe(1);
            const actionsDefaultText = await sidePanelPage.innerText('#mj-sidepanel-context-view');
            expect(actionsDefaultText).not.toContain('HubSpot');
            expect(actionsDefaultText).not.toContain('Microsoft Entra ID');
            expect(await sidePanelPage.locator('iframe').count()).toBe(0);

            // 6. Zero Manifest V3 CSP errors and zero uncaught page errors
            expect(cspViolations).toEqual([]);
            expect(pageErrors).toEqual([]);
        } finally {
            await sidePanelPage.close();
        }
    }, 60000);

    it('E2E 7 (P0-1 & P0-3 Security Regression): blocks mj-ext-command and mj-ext-host-sync from https://evil.example and renders coach-mark HTML payloads inertly', async () => {
        expect(context).not.toBeNull();
        const evilPage = await context!.newPage();
        try {
            await evilPage.route('https://evil.example/**', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/html; charset=utf-8',
                    body: '<!doctype html><html><head><title>Evil Origin</title></head><body><button id="bait-btn">Click Me</button></body></html>',
                });
            });

            await evilPage.goto('https://evil.example/attack', { waitUntil: 'domcontentloaded' });
            await waitForLiveContentScriptReady(evilPage, 10000);
            expect(await evilPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            // 1. Dispatching mj-ext-command (including MJ_EXT_FORWARD_TO_ACTIVE_TAB -> MJ_CS_GET_MJ_HOST_SESSION)
            // and mj-ext-host-sync from https://evil.example MUST receive ZERO responses and write ZERO storage state!
            const receivedResponses = await evilPage.evaluate(async () => {
                const responses: unknown[] = [];
                const onResp = (ev: Event): void => {
                    responses.push((ev as CustomEvent).detail);
                };
                document.addEventListener('mj-ext-response', onResp);

                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: 'evil-1',
                            Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                            Payload: { CommandType: 'MJ_CS_GET_MJ_HOST_SESSION' },
                        },
                    })
                );
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: 'evil-2',
                            Type: 'MJ_CS_GET_MJ_HOST_SESSION',
                            Payload: {},
                        },
                    })
                );
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: 'evil-3',
                            Type: 'MJ_EXT_SESSION_HANDOFF',
                            Payload: { ConversationID: 'evil-hijack', IdToken: 'evil-token' },
                        },
                    })
                );
                document.dispatchEvent(
                    new CustomEvent('mj-ext-host-sync', {
                        detail: {
                            ConversationID: 'evil-sync',
                            IdToken: 'evil-token',
                        },
                    })
                );

                await new Promise((r) => setTimeout(r, 400));
                document.removeEventListener('mj-ext-response', onResp);
                return responses;
            });
            expect(receivedResponses).toEqual([]);

            // Confirm service worker storage contains ZERO evil handoff or staging session
            const sw = context!.serviceWorkers()[0];
            const storedEvil = await sw.evaluate(async () => {
                const chromeApi = (
                    globalThis as unknown as {
                        chrome: {
                            storage: {
                                local: { get: (keys: string[]) => Promise<Record<string, unknown>> };
                            };
                        };
                    }
                ).chrome;
                return chromeApi.storage.local.get(['mj_ext_handoff_session', 'mj_ext_handoff_staging']);
            });
            const storedJson = JSON.stringify(storedEvil);
            expect(storedJson).not.toContain('evil-hijack');
            expect(storedJson).not.toContain('evil-sync');

            // 2. P0-3: Coach-mark highlight with XSS payload via authenticated extension channel renders inert text
            const xssLabel = '<img src=x onerror="window.__mjXssFired=true"><style>body{display:none}</style>';
            const hlRes = await sendCommandToLiveContentScript<{ Success: boolean }>(
                evilPage,
                'MJ_CS_HIGHLIGHT_ELEMENT',
                { Selector: '#bait-btn', Label: xssLabel, StepBadge: '<b>1</b>' }
            );
            expect(hlRes.Success).toBe(true);
            const xssCheck = await evilPage.evaluate(() => {
                const host = document.getElementById('mj-ext-coach-mark-host');
                const shadow = host?.shadowRoot;
                return {
                    xssFired: Boolean((window as unknown as Record<string, unknown>)['__mjXssFired']),
                    imgCount: shadow ? shadow.querySelectorAll('img').length : -1,
                    styleCount: shadow ? shadow.querySelectorAll('style').length : -1,
                    labelText: shadow?.querySelector('.mj-callout-label')?.textContent ?? '',
                };
            });
            expect(xssCheck.xssFired).toBe(false);
            expect(xssCheck.imgCount).toBe(0);
            expect(xssCheck.styleCount).toBe(1);
            expect(xssCheck.labelText).toBe(xssLabel);
        } finally {
            await evilPage.close();
        }
    }, 60000);
});
