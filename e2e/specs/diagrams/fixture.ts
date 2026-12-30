import { chromium, expect, test as base, type Locator, type Page, type Response } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

const profiles = {
    owner: 'PW_USER_DATA_DIR',
    peer: 'PW_PEER_DATA_DIR',
    restricted: 'PW_RESTRICTED_DATA_DIR',
    companion: 'PW_COMPANION_DATA_DIR',
} as const;
type Role = keyof typeof profiles;
const root = realpathSync(resolve(__dirname, '../../..'));
const viewport = { width: 1440, height: 900 };
const scale = 2;

function required(name: string): string {
    const value = process.env[name];
    if (!value) throw new Error(`Set ${name} in the live preview environment`);
    return value;
}

function externalDirectory(name: string): string {
    const path = required(name);
    if (!isAbsolute(path) || !lstatSync(path).isDirectory()) throw new Error(`Expected an absolute directory for ${name}`);
    const actual = realpathSync(path);
    if (actual === root || actual.startsWith(root + sep)) throw new Error(`${name} must be outside the checkout`);
    return actual;
}

function profileFor(role: Role): string {
    const profile = externalDirectory(profiles[role]);
    for (const key of [...Object.values(profiles), 'EVIDENCE_DIR']) {
        if (key !== profiles[role] && process.env[key] && externalDirectory(key) === profile) {
            throw new Error(`Use separate directories for ${profiles[role]} and ${key}`);
        }
    }
    return profile;
}

function revision(): string {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

async function authorizedData(response: Response, api: URL): Promise<boolean> {
    const url = new URL(response.url());
    if (url.origin !== api.origin || !response.ok() || response.request().method() !== 'POST' ||
        !url.pathname.startsWith(api.pathname) || !response.headers()['content-type']?.includes('json')) return false;
    const result: { data?: Record<string, object | null>, errors?: object[] } = await response.json();
    return !result.errors?.length && Object.values(result.data ?? {}).some(value => value != null);
}

export interface DiagramSession {
    page: Page;
    openLibrary(): Promise<Locator>;
    capture(scene: string, target: Locator, documentRevision?: string): Promise<string>;
}

async function withSession(role: Role, use: (session: DiagramSession) => Promise<void>): Promise<void> {
    const baseURL = required('PW_BASE_URL').replace(/\/?$/, '/');
    const api = new URL(required('PW_API_URL'));
    const directory = externalDirectory('EVIDENCE_DIR');
    const headSha = revision();
    const context = await chromium.launchPersistentContext(profileFor(role), {
        baseURL, viewport, deviceScaleFactor: scale, serviceWorkers: 'block',
    });
    const errors = { consoleErrors: 0, pageErrors: 0, http5xxErrors: 0, failedRequests: 0 };
    const captures: string[] = [];
    let serverBootVerified = false;
    context.on('console', message => { if (message.type() === 'error') errors.consoleErrors++; });
    context.on('weberror', () => errors.pageErrors++);
    context.on('response', response => { if (response.status() >= 500) errors.http5xxErrors++; });
    context.on('requestfailed', () => errors.failedRequests++);
    try {
        const page = context.pages()[0] ?? await context.newPage();
        const protocol = await context.newCDPSession(page);
        await protocol.send('Network.clearBrowserCache');
        await protocol.detach();
        await use({
            page,
            async openLibrary() {
                await Promise.all([
                    page.waitForResponse(response => authorizedData(response, api)),
                    page.goto('app/Library', { waitUntil: 'domcontentloaded' }),
                ]);
                const library = page.getByTestId('library-unified-surface');
                await expect(library).toBeVisible();
                await expect(library.locator('mj-page-header')).toContainText('Library');
                await expect(library.locator('.library-loading-box')).toBeHidden();
                serverBootVerified = true;
                return library;
            },
            async capture(scene, target, documentRevision) {
                if (!/^[a-z0-9-]+$/.test(scene)) throw new Error('Use a lowercase scene slug');
                await expect(target).toBeVisible();
                await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(scale);
                await page.evaluate(() => document.fonts.ready.then(() => true));
                const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? 'light');
                expect(['light', 'dark']).toContain(theme);
                const size = page.viewportSize() ?? viewport;
                const name = join(directory, `${scene}-${theme}-${size.width}-${role}@2x`);
                const bounds = await target.boundingBox();
                expect(bounds).not.toBeNull();
                const png = await page.screenshot({ scale: 'device', fullPage: false });
                const width = png.readUInt32BE(16);
                const height = png.readUInt32BE(20);
                expect([width, height]).toEqual([size.width * scale, size.height * scale]);
                writeFileSync(name + '.png', png, { flag: 'wx' });
                const url = new URL(page.url());
                writeFileSync(name + '.json', JSON.stringify({
                    headSha, role, bounds, width, height, documentRevision, url: url.origin + url.pathname,
                    capturedAtIso: new Date().toISOString(), ...errors,
                }, null, 2), { flag: 'wx' });
                captures.push(name + '.png');
                return name + '.png';
            },
        });
        expect(errors.consoleErrors).toBe(0);
        expect(errors.pageErrors).toBe(0);
        expect(errors.http5xxErrors).toBe(0);
        expect(revision()).toBe(headSha);
        // The preview runner adds inspection notes and issues the receipt only after visual review.
        await base.info().attach(`${role}-receipt-inputs`, {
            contentType: 'application/json', body: JSON.stringify({ headSha, captures, serverBootVerified, ...errors }),
        });
    } finally {
        await context.close();
    }
}

/** Called by the preview runner after Playwright exits successfully and the reviewer inspects the PNGs. */
export function writeInspectedReceipt(
    run: { headSha: string; serverBootVerified: boolean; playwrightChecksPassed: boolean; consoleErrors: number;
           pageErrors: number; http5xxErrors: number; failedRequests: number; captures: string[] },
    inspections: Readonly<Record<string, string>>,
): void {
    const directory = externalDirectory('EVIDENCE_DIR');
    if (run.headSha !== revision() || !run.serverBootVerified || !run.playwrightChecksPassed ||
        run.consoleErrors !== 0 || run.pageErrors !== 0 || run.http5xxErrors !== 0 || !run.captures.length) {
        throw new Error('Require a clean preview run at the current HEAD');
    }
    for (const path of run.captures) {
        if (dirname(path) !== directory || !path.endsWith('@2x.png') || !lstatSync(path).isFile() ||
            !inspections[path]?.trim()) throw new Error('Missing inspected preview capture');
        const metadata: { headSha: string; width: number; height: number } =
            JSON.parse(readFileSync(path.replace(/\.png$/, '.json'), 'utf8'));
        const png = readFileSync(path);
        if (metadata.headSha !== run.headSha || png.length <= 24 || png.readUInt32BE(0) !== 0x89504e47 ||
            png.readUInt32BE(16) !== metadata.width || png.readUInt32BE(20) !== metadata.height) {
            throw new Error('Capture does not match this preview');
        }
    }
    writeFileSync(join(directory, 'empirical-receipt.json'), JSON.stringify({
        ...run, screenshotsInspected: run.captures, verifiedAtIso: new Date().toISOString(), notes: inspections,
    }, null, 2), { flag: 'wx' });
}

export const test = base.extend<Record<Role, DiagramSession>>({
    owner: async ({}, use) => withSession('owner', use),
    peer: async ({}, use) => withSession('peer', use),
    restricted: async ({}, use) => withSession('restricted', use),
    companion: async ({}, use) => withSession('companion', use),
});
export { expect };
