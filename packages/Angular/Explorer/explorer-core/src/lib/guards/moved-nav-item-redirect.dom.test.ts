/**
 * DATA_EXPLORER_DASHBOARDS_ROUTE against the real Router. A link to Data Explorer's Dashboards page opens the
 * Library of the Dashboards app, with the link's query params and fragment, when the user has that app and
 * Data Explorer no longer has a Dashboards nav item. Otherwise the link goes on to the app navigation route.
 */
import { describe, it, expect, vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import {
  CHAT_COLLECTIONS_ROUTE,
  CHAT_TASKS_ROUTE,
  DATA_EXPLORER_DASHBOARDS_ROUTE,
  MOVED_NAV_ITEM_REDIRECT_ROUTE,
  RETIRED_APP_REDIRECT_ROUTE,
} from './moved-nav-item-redirect';

/** The page of the app navigation route. */
@Component({ standalone: true, selector: 'mj-app-page-stub', template: '' })
class AppPageStub {}

/** The members of ApplicationManager that the route reads. */
interface AppManagerDouble {
  WhenReady(): Promise<void>;
  GetAllApps(): BaseApplication[];
}

/** An application with nav items of these labels. */
const application = (ID: string, Name: string, labels: string[]): BaseApplication =>
  new BaseApplication({ ID, Name, DefaultNavItems: JSON.stringify(labels.map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))) });

const DATA_EXPLORER = application('A0000000-0000-4000-8000-0000000000DE', 'Data Explorer', ['Data', 'Queries']);
const DASHBOARDS = application('A0000000-0000-4000-8000-00000000000D', 'Dashboards', ['Library', 'Categories']);
const CHAT = application('A0000000-0000-4000-8000-00000000000C', 'Chat', ['Conversations', 'Collections', 'Agent Activity']);
const CHAT_LIBRARY_ONLY = application('A0000000-0000-4000-8000-00000000000C', 'Chat', ['Conversations', 'Library', 'Agent Activity']);
const AI_APP = new BaseApplication({
  ID: '7ACD423E-F36B-1410-8DAC-00021F8B792E',
  Name: 'AI',
  Path: 'ai',
  DefaultNavItems: JSON.stringify(['Operate', 'Govern', 'Infra', 'Build', 'Observe'].map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))),
});
const LIBRARY_APP = new BaseApplication({
  ID: 'DB6B9D62-CB8E-417D-8A04-4CBC5F65CD9A',
  Name: 'Library',
  Path: 'library',
  DefaultNavItems: JSON.stringify(['Library', 'File Browser'].map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))),
});
const NOTETAKER_APP = new BaseApplication({
  ID: '45869FB3-9BB8-475A-803B-E9F4510CF150',
  Name: 'Notetaker',
  Path: 'notetaker',
  DefaultNavItems: JSON.stringify(['Studio', 'Recordings'].map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))),
});
const APPEARANCE_APP = new BaseApplication({
  ID: 'BCB7A189-8456-43DC-B5A0-F207D1FCD2C5',
  Name: 'Appearance Studio',
  Path: 'appearance-studio',
  DefaultNavItems: JSON.stringify(['Theme Studio', 'Manage Themes', 'Sign-in Page'].map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))),
});
const ADMIN_APP = new BaseApplication({
  ID: 'A0000000-0000-4000-8000-0000000000AD',
  Name: 'Admin',
  Path: 'admin',
  DefaultNavItems: JSON.stringify(['Identity & Access'].map((Label): NavItem => ({ Label, ResourceType: 'Custom' }))),
});
const OLD_LINK = '/app/data-explorer/Dashboards?lib=favorites';
const OLD_CHAT_TASKS_LINK = '/app/chat/Tasks?taskId=task-123';
const OLD_CHAT_COLLECTIONS_LINK = '/app/chat/Collections?collectionId=col-9&artifactId=art-4';

/** An application manager whose app list is ready and holds `apps`. */
const readyApps = (apps: BaseApplication[]): AppManagerDouble => ({ WhenReady: async () => undefined, GetAllApps: () => apps });

/**
 * Navigates to `url` with the route ahead of the app navigation route, as the Explorer routes have them, and
 * returns the URL the router ends on.
 */
async function navigate(url: string, appManager: AppManagerDouble): Promise<string> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        DATA_EXPLORER_DASHBOARDS_ROUTE,
        CHAT_TASKS_ROUTE,
        CHAT_COLLECTIONS_ROUTE,
        MOVED_NAV_ITEM_REDIRECT_ROUTE,
        { path: 'app/:appName/:navItemName', component: AppPageStub },
        RETIRED_APP_REDIRECT_ROUTE,
        { path: 'app/:appName', component: AppPageStub },
      ]),
      { provide: ApplicationManager, useValue: appManager },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  return TestBed.inject(Router).url;
}

describe('DATA_EXPLORER_DASHBOARDS_ROUTE', () => {
  it("opens the Dashboards app's Library with the link's query params when the user has the Dashboards app", async () => {
    expect(await navigate(OLD_LINK, readyApps([DATA_EXPLORER, DASHBOARDS]))).toBe('/app/dashboards/Library?lib=favorites');
  });

  it("keeps the link's fragment", async () => {
    expect(await navigate(`${OLD_LINK}#top`, readyApps([DATA_EXPLORER, DASHBOARDS]))).toBe('/app/dashboards/Library?lib=favorites#top');
  });

  it('goes on to the app navigation route when the user has no Dashboards app', async () => {
    expect(await navigate(OLD_LINK, readyApps([DATA_EXPLORER]))).toBe(OLD_LINK);
  });

  it('goes on to the app navigation route when Data Explorer still has a Dashboards nav item', async () => {
    const dataExplorer = application(DATA_EXPLORER.ID, 'Data Explorer', ['Data', 'Queries', 'Dashboards']);
    expect(await navigate(OLD_LINK, readyApps([dataExplorer, DASHBOARDS]))).toBe(OLD_LINK);
  });

  it("waits for the user's app list before it decides", async () => {
    let loaded: BaseApplication[] = [];
    let finishLoading: () => void = () => undefined;
    const loading = new Promise<void>((resolve) => (finishLoading = resolve));
    const appManager = { WhenReady: vi.fn(() => loading), GetAllApps: () => loaded };

    const finalUrl = navigate(OLD_LINK, appManager);
    await vi.waitFor(() => expect(appManager.WhenReady).toHaveBeenCalled());
    loaded = [DATA_EXPLORER, DASHBOARDS];
    finishLoading();

    expect(await finalUrl).toBe('/app/dashboards/Library?lib=favorites');
  });

  it('leaves the other Data Explorer links alone', async () => {
    expect(await navigate('/app/data-explorer/Queries?x=1', readyApps([DATA_EXPLORER, DASHBOARDS]))).toBe('/app/data-explorer/Queries?x=1');
  });

  it("redirects legacy /app/chat/Tasks?taskId=... deep links to /app/chat/Agent%20Activity keeping query params", async () => {
    expect(await navigate(OLD_CHAT_TASKS_LINK, readyApps([CHAT]))).toBe('/app/chat/Agent%20Activity?taskId=task-123');
  });

  it("redirects legacy /app/chat/Collections?collectionId=... deep links to /app/chat/Library when Chat no longer lists Collections", async () => {
    expect(await navigate(OLD_CHAT_COLLECTIONS_LINK, readyApps([CHAT_LIBRARY_ONLY]))).toBe(
      '/app/chat/Library?collectionId=col-9&artifactId=art-4',
    );
  });

  it("keeps /app/chat/Collections when Chat still has a Collections nav item", async () => {
    expect(await navigate(OLD_CHAT_COLLECTIONS_LINK, readyApps([CHAT]))).toBe(OLD_CHAT_COLLECTIONS_LINK);
  });

  it.each([
    ['/app/agent-feedback?band=low', '/app/ai/Observe?section=feedback&band=low'],
    ['/app/ai/Models?q=gpt', '/app/ai/Infra?section=models&q=gpt'],
    ['/app/ai/Agents', '/app/ai/Build?section=agents'],
    ['/app/ai/Prompts', '/app/ai/Build?section=prompts'],
    ['/app/ai/MCP', '/app/ai/Build?section=mcp'],
    ['/app/ai/Analytics', '/app/ai/Observe?section=executive-summary'],
    ['/app/file-browser/Browse%20Files?path=%2FDocs', '/app/library/File%20Browser?path=%2FDocs'],
    ['/app/realtime-recordings#player', '/app/notetaker/Recordings#player'],
    ['/app/theme-studio?mode=dark', '/app/appearance-studio/Theme%20Studio?mode=dark'],
    ['/app/login-studio', '/app/appearance-studio/Sign-in%20Page'],
    ['/app/permissions/Audit%20Log?range=30d', '/app/admin/Identity%20&%20Access?section=permission-audit&range=30d'],
    ['/app/credentials/Types?q=oauth', '/app/admin/Identity%20&%20Access?section=credentials-types&q=oauth'],
  ])('redirects retired link %s to %s while preserving query params and fragment', async (source, expected) => {
    const consolidated = readyApps([AI_APP, LIBRARY_APP, NOTETAKER_APP, APPEARANCE_APP, ADMIN_APP]);
    expect(await navigate(source, consolidated)).toBe(expected);
  });
});
