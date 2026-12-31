import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { MJReactComponent } from './mj-react-component.component';
import { ReactBridgeService } from '../services/react-bridge.service';
import { AngularAdapterService } from '../services/angular-adapter.service';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ComponentRegistry } from '@memberjunction/react-runtime';
import { ComponentSpec } from '@memberjunction/interactive-component-types';
import { ComponentFrameHost } from '../sandbox/component-frame-host';
import { CreateReadyMessage, SANDBOX_PROTOCOL_VERSION, SandboxMessage, SandboxMessageHandler, SandboxTransportAdapter } from '../sandbox/sandbox-protocol';

/**
 * DOM tests for MJReactComponent.
 *
 * MJReactComponent hosts a React component compiled at runtime via @babel/standalone.
 * The real React bootstrap (ReactBridgeService.getReactContext / babel compilation /
 * reactRootManager) is NOT exercisable in jsdom and is out of scope for a DOM unit
 * test — that is the live/integration surface. What IS unit-testable is the component's
 * own Angular *template contract*: the loading-overlay gating
 *   @if (!isInitialized && !hasError) { ...overlay... }
 * and the container's conditional class
 *   [class.loading]="!isInitialized"
 *
 * To isolate that template contract we stub ReactBridgeService at the DI seam with a
 * never-resolving getReactContext(), so ngAfterViewInit's async initializeComponent()
 * starts but never flips isInitialized — leaving the component in its deterministic
 * initial render state. The internal isInitialized / hasError state for the other two
 * states is set BEFORE the first detectChanges() per the zoneless CD rule
 * (guides/ANGULAR_TESTING_GUIDE.md §5).
 */
describe('MJReactComponent (DOM)', () => {
  beforeEach(() => {
    // Never-resolving promise so initializeComponent() begins but never completes,
    // keeping the component in its initial (isInitialized=false) render state.
    const bridgeStub: Pick<ReactBridgeService, 'getReactContext' | 'waitForReactReady'> = {
      // Promise<never> never resolves AND is assignable to the methods' Promise<RuntimeContext>/Promise<void> returns.
      getReactContext: vi.fn(() => new Promise<never>(() => {})),
      waitForReactReady: vi.fn(() => new Promise<never>(() => {})),
    };
    // getRegistry() is called during ngOnDestroy -> cleanup(); return a real
    // (empty) registry so teardown's registry.cleanup() runs harmlessly.
    const registry = new ComponentRegistry();
    const adapterStub: Pick<AngularAdapterService, 'isInitialized' | 'getRegistry'> = {
      isInitialized: vi.fn(() => false),
      getRegistry: vi.fn(() => registry),
    };
    const notificationStub: Partial<MJNotificationService> = {};

    TestBed.configureTestingModule({
      imports: [CommonModule],
      declarations: [MJReactComponent, ComponentFrameHost],
      providers: [
        { provide: ReactBridgeService, useValue: bridgeStub },
        { provide: AngularAdapterService, useValue: adapterStub },
        { provide: MJNotificationService, useValue: notificationStub },
      ],
    });
  });

  function createFixture(): ComponentFixture<MJReactComponent> {
    const fixture = TestBed.createComponent(MJReactComponent);
    fixture.componentInstance.ExecutionApproval = { Approved: true, AllowInRealm: true };
    fixture.componentInstance.SandboxMode = 'in-realm';
    return fixture;
  }

  it('renders the loading overlay and marks the container loading in the initial state', () => {
    const fixture = createFixture();
    fixture.detectChanges();

    const overlay = fixture.nativeElement.querySelector('.loading-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay!.querySelector('.loading-spinner')).not.toBeNull();
    expect(overlay!.querySelector('.loading-text')?.textContent).toContain('Loading component');

    const container = fixture.nativeElement.querySelector('.react-component-container');
    expect(container).not.toBeNull();
    expect(container!.classList.contains('loading')).toBe(true);
  });

  it('always renders the react-component-wrapper host structure', () => {
    const fixture = createFixture();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.react-component-wrapper')).not.toBeNull();
    // The #container ViewChild target is always present (static: true).
    expect(fixture.componentInstance.container?.nativeElement).toBeTruthy();
  });

  it('hides the loading overlay and clears the loading class once initialized', () => {
    const fixture = createFixture();
    // Set internal state BEFORE first CD (zoneless-safe).
    fixture.componentInstance.isInitialized = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.loading-overlay')).toBeNull();

    const container = fixture.nativeElement.querySelector('.react-component-container');
    expect(container!.classList.contains('loading')).toBe(false);
  });

  it('hides the loading overlay when an error occurs (even before initialization)', () => {
    const fixture = createFixture();
    // isInitialized stays false; hasError gates the overlay off.
    fixture.componentInstance.hasError = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.loading-overlay')).toBeNull();
    // Container is still in the loading (opacity:0) class because not yet initialized.
    const container = fixture.nativeElement.querySelector('.react-component-container');
    expect(container!.classList.contains('loading')).toBe(true);
  });

  describe('Refresh()', () => {
    /** The private members Refresh() reads; named here so the test does not reach for `any`. */
    interface RefreshInternals {
      compiledComponent: { refresh?: () => void } | null;
      renderComponent: () => void;
    }

    it("calls the component's own refresh() when it registered one", () => {
      const fixture = createFixture();
      const internals = fixture.componentInstance as unknown as RefreshInternals;
      const refresh = vi.fn();
      const render = vi.fn();
      internals.compiledComponent = { refresh };
      internals.renderComponent = render;

      fixture.componentInstance.Refresh();

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(render).not.toHaveBeenCalled();
    });

    it('re-renders when the component has no refresh() of its own', () => {
      const fixture = createFixture();
      const internals = fixture.componentInstance as unknown as RefreshInternals;
      const render = vi.fn();
      internals.compiledComponent = {};
      internals.renderComponent = render;

      fixture.componentInstance.Refresh();

      expect(render).toHaveBeenCalledTimes(1);
    });

    it('keeps the deprecated lowercase refresh() working by delegating to Refresh()', () => {
      const fixture = createFixture();
      const spy = vi.spyOn(fixture.componentInstance, 'Refresh').mockImplementation(() => undefined);

      fixture.componentInstance.refresh();

      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe('SandboxMode opt-in (S1S-AC-4)', () => {
    it('defaults to in-realm, isolates when approval-gated, and expires approval after a code change', () => {
      const fixture = TestBed.createComponent(MJReactComponent);
      const host = fixture.componentInstance;
      expect(host.SandboxMode).toBe('in-realm');
      host.Component = { name: 'Reviewed', code: '() => null' } as ComponentSpec;
      host.ExecutionApproval = undefined;
      host.SandboxMode = 'in-realm';
      expect(host.SandboxMode).toBe('iframe-opaque');
      host.ExecutionApproval = { Approved: true, AllowInRealm: true };
      expect(host.SandboxMode).toBe('in-realm');
      host.Component = { ...host.Component, code: '() => 1' };
      expect(host.SandboxMode).toBe('iframe-opaque');
    });

    it('mounts <mj-component-frame-host> and skips in-realm ReactBridge bootstrap when SandboxMode="iframe-opaque"', () => {
      const fixture = createFixture();
      const bridge = TestBed.inject(ReactBridgeService);
      const frameHandlers = new Set<SandboxMessageHandler>();
      let activeChannelId = '';

      const spec: ComponentSpec = {
        name: 'SandboxedWidget',
        title: 'Sandboxed Widget',
        description: 'Widget running in opaque iframe',
        type: 'widget',
        location: 'embedded',
        code: 'export default () => null;',
        language: 'tsx',
        functionalRequirements: 'Shows status',
        technicalDesign: 'Reads tasks',
        exampleUsage: '<SandboxedWidget />',
      };

      fixture.componentInstance.SandboxMode = 'iframe-opaque';
      fixture.componentInstance.Component = spec;
      fixture.componentInstance.SandboxTransportFactory = (channelId: string): SandboxTransportAdapter => {
        activeChannelId = channelId;
        return {
          TransportKind: 'custom',
          ChannelId: channelId,
          IsClosed: false,
          Send: () => undefined,
          Subscribe: (handler) => {
            frameHandlers.add(handler);
            return () => frameHandlers.delete(handler);
          },
          Close: () => frameHandlers.clear(),
        };
      };

      const initializedSpy = vi.fn();
      fixture.componentInstance.Initialized.subscribe(initializedSpy);
      fixture.detectChanges();

      expect(bridge.getReactContext).not.toHaveBeenCalled();
      expect(fixture.nativeElement.querySelector('mj-component-frame-host')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('.react-component-wrapper')?.hasAttribute('hidden')).toBe(true);

      const readyMsg: SandboxMessage = CreateReadyMessage(activeChannelId, {
        ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
        ComponentName: 'SandboxedWidget',
      });
      for (const handler of frameHandlers) {
        handler(readyMsg);
      }
      fixture.detectChanges();

      expect(fixture.componentInstance.IsInitialized).toBe(true);
      expect(fixture.componentInstance.ResolvedComponentSpec?.name).toBe('SandboxedWidget');
      expect(initializedSpy).toHaveBeenCalledTimes(1);
    });
  });
});
