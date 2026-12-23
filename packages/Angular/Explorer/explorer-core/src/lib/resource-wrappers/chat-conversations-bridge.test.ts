// Angular components in this package are partial-compiled — load the JIT compiler first
// (same convention as the other component suites in this node test environment).
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import { ConversationBridge } from '@memberjunction/conversations-runtime';
import { ChatConversationsResource } from './chat-conversations-resource.component';

/** A Chat tab whose engines never finish loading, so ngOnInit stays at its first await. */
function createLoadingComponent(bridge: ConversationBridge): ChatConversationsResource {
  const component = Object.create(ChatConversationsResource.prototype) as ChatConversationsResource;
  const open = component as unknown as Record<string, unknown>;
  open['bridge'] = bridge;
  open['navigationService'] = { QueryParamChanged$: new Subject<never>() };
  open['destroy$'] = new Subject<void>();
  open['checkMobileView'] = vi.fn();
  open['loadSidebarState'] = () => new Promise<void>(() => undefined);
  open['initializeEngines'] = () => new Promise<void>(() => undefined);
  Object.defineProperty(component, 'ProviderToUse', { value: { CurrentUser: null } });
  return component;
}

describe('ChatConversationsResource — workspace state on the bridge', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { removeEventListener: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports itself mounted before its engines load, and gone when it is destroyed', () => {
    const bridge = new ConversationBridge();
    const component = createLoadingComponent(bridge);

    void component.ngOnInit();
    expect(bridge.WorkspaceActive$.value).toBe(true);

    component.ngOnDestroy();
    expect(bridge.WorkspaceActive$.value).toBe(false);
  });

  it('keeps the workspace active when another Chat tab is still mounted', () => {
    const bridge = new ConversationBridge();
    const oldTab = createLoadingComponent(bridge);
    const newTab = createLoadingComponent(bridge);

    void oldTab.ngOnInit();
    void newTab.ngOnInit();
    oldTab.ngOnDestroy();
    expect(bridge.WorkspaceActive$.value).toBe(true);
  });
});
