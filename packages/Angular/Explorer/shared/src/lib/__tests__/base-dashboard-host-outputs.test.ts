/**
 * MJ#7083 — BaseDashboard's host-handled outputs must not be silent no-ops when no host listens.
 *
 * A dashboard opened from a `ResourceType: "Custom"` nav item is created by the shell tab container,
 * which wires only BaseResourceComponent's callback properties and subscribes to none of
 * BaseDashboard's @Output()s. Before the fix, `OpenEntityRecord.emit(...)` reached zero observers and
 * did nothing. These tests pin the contract:
 *   - no observer at emit time → OpenEntityRecord opens the record through NavigationService;
 *   - an observer (DashboardResource, a template binding) → the host alone handles it;
 *   - UserStateChanged / Interaction with no observer → one console warning per instance, not silence.
 *
 * Uses the real @angular/core (the behaviour lives in an EventEmitter subclass, which a mocked
 * EventEmitter would shadow) and provides NavigationService through an injector.
 */
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import { NavigationService } from '../navigation.service';
import { BaseDashboard } from '../base-dashboard';

class TestDashboard extends BaseDashboard {
   protected initDashboard(): void {}
   protected loadData(): void {}
   public async GetResourceDisplayName(): Promise<string> {
      return 'Test Dashboard';
   }
}

describe('BaseDashboard outputs with no host listening (MJ#7083)', () => {
   let dashboard: TestDashboard;
   let openEntityRecord: ReturnType<typeof vi.fn>;
   let warnSpy: ReturnType<typeof vi.spyOn>;
   let errorSpy: ReturnType<typeof vi.spyOn>;

   beforeEach(() => {
      openEntityRecord = vi.fn();
      const injector = Injector.create({
         providers: [
            { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
            {
               provide: NavigationService,
               useValue: {
                  OpenEntityRecord: openEntityRecord,
                  QueryParamChanged$: new Subject<unknown>(),
                  ObserveTabQueryParams: () => new Subject<unknown>(),
               },
            },
         ],
      });
      runInInjectionContext(injector, () => {
         dashboard = new TestDashboard();
      });
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
   });

   afterEach(() => {
      vi.restoreAllMocks();
   });

   const userKey = CompositeKey.FromID('A1B2C3D4-0000-4000-8000-000000000001'); // 'MJ: Users' core entity

   it('opens the record through NavigationService when no host subscribed to OpenEntityRecord', () => {
      dashboard.OpenEntityRecord.emit({ EntityName: 'MJ: Users', RecordPKey: userKey });

      expect(openEntityRecord).toHaveBeenCalledTimes(1);
      expect(openEntityRecord).toHaveBeenCalledWith('MJ: Users', userKey);
   });

   it('leaves the record to the host when a host subscribed, so it never opens twice', () => {
      const received: unknown[] = [];
      dashboard.OpenEntityRecord.subscribe((e) => received.push(e));

      dashboard.OpenEntityRecord.emit({ EntityName: 'MJ: Users', RecordPKey: userKey });

      expect(received).toHaveLength(1);
      expect(openEntityRecord).not.toHaveBeenCalled();
   });

   it('falls back to NavigationService again after the host unsubscribes', () => {
      const sub = dashboard.OpenEntityRecord.subscribe(() => {});
      sub.unsubscribe();

      dashboard.OpenEntityRecord.emit({ EntityName: 'MJ: Users', RecordPKey: userKey });

      expect(openEntityRecord).toHaveBeenCalledTimes(1);
   });

   it('does not navigate from a dashboard that has been destroyed', () => {
      dashboard.ngOnDestroy();

      dashboard.OpenEntityRecord.emit({ EntityName: 'MJ: Users', RecordPKey: userKey });

      expect(openEntityRecord).not.toHaveBeenCalled();
   });

   it('reports an incomplete payload instead of navigating or staying silent', () => {
      dashboard.OpenEntityRecord.emit({ EntityName: '', RecordPKey: userKey });

      expect(openEntityRecord).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
      expect(String(errorSpy.mock.calls[0][0])).toContain('TestDashboard');
   });

   it.each([
      ['a whitespace-only EntityName', { EntityName: '   ', RecordPKey: userKey }],
      ['an empty CompositeKey', { EntityName: 'MJ: Users', RecordPKey: new CompositeKey([]) }],
   ])('reports %s instead of opening a new-record tab', (_label, event) => {
      dashboard.OpenEntityRecord.emit(event);

      expect(openEntityRecord).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
   });

   it('does not warn about UserStateChanged or Interaction emitted after destroy', () => {
      // A debounced UserStateChanged flushes when the subject completes in ngOnDestroy (WorkQueueDashboard).
      dashboard.ngOnDestroy();

      dashboard.UserStateChanged.emit({ tab: 'a' });
      dashboard.Interaction.emit({ action: 'x' });

      expect(warnSpy).not.toHaveBeenCalled();
   });

   it('warns once per instance when UserStateChanged has no host', () => {
      dashboard.UserStateChanged.emit({ tab: 'a' });
      dashboard.UserStateChanged.emit({ tab: 'b' });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain('UserStateChanged');
   });

   it('does not warn when a host subscribed to UserStateChanged', () => {
      dashboard.UserStateChanged.subscribe(() => {});

      dashboard.UserStateChanged.emit({ tab: 'a' });

      expect(warnSpy).not.toHaveBeenCalled();
   });

   it('warns once per instance when Interaction has no host', () => {
      dashboard.Interaction.emit({ action: 'x' });
      dashboard.Interaction.emit({ action: 'y' });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain('Interaction');
   });
});
