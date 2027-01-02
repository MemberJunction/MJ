// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
  ResolveChannelCapabilities,
  type InboxResolvedChannelContext,
  type InboxThreadModel,
} from '@memberjunction/inbox-core';
import {
  DefaultInboxProviderRendererRegistry,
  type InboxProviderDetailRenderContext,
  type InboxProviderDetailRenderResult,
  type InboxProviderRowRenderContext,
} from '@memberjunction/inbox-core/dom';
import {
  BaseInboxProviderDetailRenderer,
  BaseInboxProviderRowRenderer,
  CreateMJInboxProviderRendererRegistry,
} from './inbox-provider-renderer-registry';

@RegisterClass(BaseInboxProviderRowRenderer, 'BizAppsChannelTestDriver')
class TestBizAppsRowRenderer extends BaseInboxProviderRowRenderer {
  public RenderRow(context: InboxProviderRowRenderContext): HTMLElement | null {
    const el = context.Document.createElement('div');
    el.dataset['testid'] = 'bizapps-registered-row';
    el.textContent = `BizApps Row: ${context.Thread.Subject}`;
    return el;
  }
}

@RegisterClass(BaseInboxProviderDetailRenderer, 'BizAppsChannelTestDriver')
class TestBizAppsDetailRenderer extends BaseInboxProviderDetailRenderer {
  public RenderDetail(context: InboxProviderDetailRenderContext): InboxProviderDetailRenderResult {
    const el = context.Document.createElement('div');
    el.dataset['testid'] = 'bizapps-registered-detail';
    el.textContent = `BizApps Detail: ${context.Thread.Subject}`;
    context.Container.appendChild(el);
    return { Handled: true, HideComposer: true };
  }
}

// Keep decorator classes referenced so tree-shaking never drops them in test bundles
void TestBizAppsRowRenderer;
void TestBizAppsDetailRenderer;

describe('CreateMJInboxProviderRendererRegistry (@RegisterClass override seam)', () => {
  afterEach(() => {
    DefaultInboxProviderRendererRegistry.Clear();
  });

  it('resolves @RegisterClass row and detail overrides by ChannelDriverClass and returns null for unregistered drivers', () => {
    const handle = CreateMJInboxProviderRendererRegistry(null, null);

    const rowRenderer = handle.Registry.GetRowRenderer('BizAppsChannelTestDriver');
    const detailRenderer = handle.Registry.GetDetailRenderer('BizAppsChannelTestDriver');
    expect(rowRenderer).toBeInstanceOf(TestBizAppsRowRenderer);
    expect(detailRenderer).toBeInstanceOf(TestBizAppsDetailRenderer);

    // Unregistered drivers fall back cleanly to null (default ConversationModel renderer)
    expect(handle.Registry.GetRowRenderer('UnregisteredProvider')).toBeNull();
    expect(handle.Registry.GetDetailRenderer('UnregisteredProvider')).toBeNull();

    // Direct L1 registry registration takes precedence over @RegisterClass fallback
    const directOverride = {
      RenderRow: () => document.createElement('span'),
    };
    handle.Registry.RegisterRowRenderer('BizAppsChannelTestDriver', directOverride);
    expect(handle.Registry.GetRowRenderer('BizAppsChannelTestDriver')).toBe(directOverride);

    const dummyThread = { Subject: 'Order #99' } as InboxThreadModel;
    const channelContext: InboxResolvedChannelContext = {
      IsChannelThread: false,
      ContainerName: null,
      SubContainerName: null,
      ChannelHashtagLabel: null,
      CleanSubject: 'Order #99',
      DeepLinkUrl: null,
      ProviderShortLabel: 'Test',
    };
    const container = document.createElement('div');
    const detailResult = detailRenderer!.RenderDetail({
      Document: document,
      Container: container,
      Thread: dummyThread,
      Capabilities: ResolveChannelCapabilities(null),
      ChannelContext: channelContext,
      IsLoadingThread: false,
      RenderDefaultDetail: () => {},
    });
    expect(detailResult).toEqual({ Handled: true, HideComposer: true });
    expect(container.querySelector('[data-testid="bizapps-registered-detail"]')?.textContent).toBe(
      'BizApps Detail: Order #99',
    );

    handle.Destroy();
  });
});
