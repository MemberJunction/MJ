import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component } from '@angular/core';
import { ComponentFixture } from '@angular/core/testing';
import { renderComponentFixture, query, text, createFakeProvider, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { BaseEntity, EntityInfo, IMetadataProvider, LogError } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  CUSTOM_VIEW_BANNER_DISMISSED_KEY,
  MjEntityFormHostComponent,
} from './entity-form-host.component';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent } from '../base-form-component';
import { BaseFormSectionComponent } from '../base-form-section-component';
import { EntityFormMode, FormResolution, FormResolverService } from '../resolver/form-resolver.service';
import { FormNotificationEvent } from '../types/form-types';
import { BaseFormPanel } from '../panel-slot/base-form-panel';
import { CollectClassFormPanelRegistrations } from '../panel-slot/collect-form-contribution-registrations';
import { LAZY_FORM_PANEL_LOADER, LazyFormPanelLoader } from '../panel-slot/lazy-form-panel-loader';

// Only LogError is doubled (the missing-standard-form path must log); everything else stays real.
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogError: vi.fn() };
});

/**
 * DOM coverage for <mj-entity-form-host> — the host that resolves + loads an entity form and mounts it
 * (~7×). Full resolve/mount needs real metadata + a form component, so these exercise the two chrome
 * states the host owns directly: the loading state (default, before any entity resolves) and the error
 * state via the real fail() path (an unknown entity name against a fake provider), including the
 * LoadError output. A fake provider is supplied through the [Provider] input.
 */

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('MjEntityFormHostComponent (DOM)', () => {
  it('shows the loading state while no entity has resolved', async () => {
    const f = renderComponentFixture(MjEntityFormHostComponent, {
      imports: [StubLoadingComponent],
      declarations: [MjEntityFormHostComponent],
      inputs: { Provider: createFakeProvider({ entities: [] }) }, // no EntityName → loadAndMount early-returns, loading stays true
    });
    await tick();
    f.detectChanges(false);
    expect(query(f, '.mj-form-host-loading')).not.toBeNull();
    expect(query(f, 'mj-loading')).not.toBeNull();
    expect(query(f, '.mj-form-host-error')).toBeNull();
  });

  it('shows the error state and emits LoadError when the entity is not found', async () => {
    // fail() emits LoadError synchronously inside ngAfterViewInit's loadAndMount, so subscribe in
    // `setup` (before the first CD) rather than after render.
    const loadError: Array<{ title: string; detail: string }> = [];
    const f = renderComponentFixture(MjEntityFormHostComponent, {
      imports: [StubLoadingComponent],
      declarations: [MjEntityFormHostComponent],
      inputs: { EntityName: 'ZZZ_NoSuchEntity', Provider: createFakeProvider({ entities: [] }) },
      setup: (c) => c.LoadError.subscribe((e) => loadError.push(e)),
    });
    await tick();
    f.detectChanges(false);
    expect(query(f, '.mj-form-host-error')).not.toBeNull();
    expect(text(f, '.mj-form-host-error-title')).toContain('ZZZ_NoSuchEntity');
    expect(query(f, '.mj-form-host-loading')).toBeNull();
    expect(loadError.length).toBe(1);
    expect(loadError[0].title).toContain('ZZZ_NoSuchEntity');
  });

  it('renders the error detail text for a missing entity', async () => {
    const f = renderComponentFixture(MjEntityFormHostComponent, {
      imports: [StubLoadingComponent],
      declarations: [MjEntityFormHostComponent],
      inputs: { EntityName: 'ZZZ_Missing', Provider: createFakeProvider({ entities: [] }) },
    });
    await tick();
    f.detectChanges(false);
    expect(text(f, '.mj-form-host-error-detail').length).toBeGreaterThan(0);
  });
});

// ── Standard-form switch (#4755) ─────────────────────────────────────────────
//
// The resolver is stubbed so each test controls the FormResolution; the two forms are real
// BaseFormComponent subclasses with the favorites/form-state bootstrap in ngOnInit skipped (it
// needs a live provider and is irrelevant to which form the host mounts).

@Component({ standalone: true, selector: 'test-gen-form', template: '<p class="gen">generated</p>' })
class GenForm extends BaseFormComponent {
  public record!: BaseEntity;
  override async ngOnInit(): Promise<void> { /* skip provider-backed bootstrap */ }
}

@Component({ standalone: true, selector: 'test-custom-form', template: '<p class="custom">custom</p>' })
class CustomForm extends BaseFormComponent {
  public record!: BaseEntity;
  override async ngOnInit(): Promise<void> { /* skip provider-backed bootstrap */ }
}

/** A custom form holding unsaved work its record doesn't show (e.g. a canvas/designer section). */
@Component({ standalone: true, selector: 'test-busy-custom-form', template: '<p class="custom">custom</p>' })
class BusyCustomForm extends BaseFormComponent {
  public record!: BaseEntity;
  override async ngOnInit(): Promise<void> { /* skip provider-backed bootstrap */ }
  override get HasAdditionalUnsavedChanges(): boolean { return true; }
}

const ENTITY_NAME = 'Test Switch Entities';

function makeEntityInfo(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000001-0000-0000-0000-00000000A755',
    Name: ENTITY_NAME,
    Status: 'Active',
    BaseTable: 'TestSwitchEntity',
    BaseView: 'vwTestSwitchEntities',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
    ],
  });
}

/** A real BaseEntity whose saved-state is controllable (IsSaved is otherwise only set by a real save/load). */
class SwitchRecord extends BaseEntity {
  public Saved = true;
  override get IsSaved(): boolean { return this.Saved; }
  /** Raise the record's own 'save' event, as a successful Save() does. */
  public EmitSave(): void { this.RaiseEvent('save', null, 'update'); }
}

function makeRecord(entityInfo: EntityInfo): SwitchRecord {
  const record = new SwitchRecord(entityInfo);
  record.SetMany({ ID: '11111111-2222-3333-4444-555555555555', Name: 'Original' }, true, true);
  return record;
}

const classResolution = (standard: typeof GenForm | null, subClass: typeof GenForm | typeof CustomForm | typeof BusyCustomForm = CustomForm): FormResolution =>
  ({ kind: 'class', subClass, variants: [], standard });

function stubResolver(resolution: FormResolution, onResolve?: () => void): Pick<FormResolverService, 'ResolveFormForEntity' | 'SetExplicitDefault' | 'SetSelectedVariant'> {
  return {
    ResolveFormForEntity: async () => { onResolve?.(); return resolution; },
    SetExplicitDefault: () => undefined,
    SetSelectedVariant: () => undefined,
  };
}

interface SwitchHarness {
  f: ComponentFixture<MjEntityFormHostComponent>;
  modeChanges: EntityFormMode[];
  notifications: FormNotificationEvent[];
}

async function settle(f: ComponentFixture<MjEntityFormHostComponent>): Promise<void> {
  for (let i = 0; i < 4; i++) await tick();
  f.detectChanges(false);
}

async function mountSwitchHost(opts: {
  resolution: FormResolution;
  record?: BaseEntity;
  provider?: IMetadataProvider;
  inputs?: Record<string, unknown>;
  /** Called on every resolve — i.e. once per (re)load. */
  onResolve?: () => void;
  /** Replaces the stub resolver's resolve, e.g. to hold a load at its first await. */
  resolve?: () => Promise<FormResolution>;
}): Promise<SwitchHarness> {
  const entityInfo = makeEntityInfo();
  const modeChanges: EntityFormMode[] = [];
  const notifications: FormNotificationEvent[] = [];
  const provider = opts.provider ?? createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) });
  const recordInput = opts.provider ? {} : { Record: opts.record ?? makeRecord(entityInfo) };
  const f = renderComponentFixture(MjEntityFormHostComponent, {
    imports: [StubLoadingComponent, MJButtonDirective],
    declarations: [MjEntityFormHostComponent],
    providers: [{
      provide: FormResolverService,
      useValue: opts.resolve
        ? { ...stubResolver(opts.resolution), ResolveFormForEntity: opts.resolve }
        : stubResolver(opts.resolution, opts.onResolve),
    }],
    inputs: { Provider: provider, ...recordInput, ...(opts.inputs ?? {}) },
    setup: (c) => {
      c.FormModeChange.subscribe((m) => modeChanges.push(m));
      c.Notification.subscribe((n) => notifications.push(n));
    },
  });
  await settle(f);
  return { f, modeChanges, notifications };
}

const switchButton = (f: ComponentFixture<MjEntityFormHostComponent>): HTMLButtonElement | null =>
  query(f, '.mj-form-host-mode-switch') as HTMLButtonElement | null;

const dismissButton = (f: ComponentFixture<MjEntityFormHostComponent>): HTMLButtonElement | null =>
  query(f, '.mj-form-host-mode-dismiss') as HTMLButtonElement | null;

describe('MjEntityFormHostComponent — standard-form switch (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows a dismissible custom-view notice above a custom class form (switch lives in More menu)', async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(query(f, '.mj-form-host-mode-strip')).not.toBeNull();
    expect(text(f, '.mj-form-host-mode-text')).toContain('More menu');
    expect(switchButton(f)).toBeNull();
    expect(dismissButton(f)).not.toBeNull();
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.gen')).toBeNull();
  });

  it('dismissing the custom-view notice hides it and persists per-entity in UserInfoEngine', async () => {
    const setSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    dismissButton(f)?.click();
    f.detectChanges(false);

    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    expect(setSpy).toHaveBeenCalledWith(
      CUSTOM_VIEW_BANNER_DISMISSED_KEY,
      JSON.stringify({ [ENTITY_NAME]: true }),
    );
  });

  it('starts with the custom-view notice hidden when already dismissed for that entity, but shows for another entity', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(
      JSON.stringify({ [ENTITY_NAME]: true }),
    );
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();

    // Switching to standard mode still renders the standard-form banner with Back to custom view
    f.componentInstance.SwitchFormMode('standard');
    await settle(f);
    expect(query(f, '.mj-form-host-mode-strip')).not.toBeNull();
    expect(switchButton(f)?.textContent?.trim()).toBe('Back to custom view');
  });

  it('switching via FormModeSwitch mounts the standard form and emits FormModeChange', async () => {
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    f.componentInstance.Form?.FormModeSwitch?.Switch('standard');
    await settle(f);
    expect(query(f, '.gen')).not.toBeNull();
    expect(query(f, '.custom')).toBeNull();
    expect(modeChanges).toEqual(['standard']);
    expect(f.componentInstance.FormMode).toBe('standard');
    expect(switchButton(f)?.textContent?.trim()).toBe('Back to custom view');
  });

  it('switching back returns to the custom form', async () => {
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(true);
    await settle(f);
    expect(f.componentInstance.SwitchFormMode('default')).toBe(true);
    await settle(f);
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.gen')).toBeNull();
    expect(modeChanges).toEqual(['standard', 'default']);
  });

  it("FormMode='standard' at mount renders the standard form immediately", async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), inputs: { FormMode: 'standard' } });
    expect(query(f, '.gen')).not.toBeNull();
    expect(query(f, '.custom')).toBeNull();
    expect(switchButton(f)?.textContent?.trim()).toBe('Back to custom view');
  });

  it('shows no strip when the only form is the generated one', async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm, GenForm) });
    expect(query(f, '.gen')).not.toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    expect(f.componentInstance.HasStandardFormAlternative).toBe(false);
  });

  it('ShowFormModeSwitch=false hides the strip even over a custom form', async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), inputs: { ShowFormModeSwitch: false } });
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
  });

  it('refuses to switch away from unsaved edits and warns instead', async () => {
    const record = makeRecord(makeEntityInfo());
    const { f, modeChanges, notifications } = await mountSwitchHost({ resolution: classResolution(GenForm), record });
    record.SetMany({ Name: 'Edited' });
    expect(record.Dirty).toBe(true);
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(false);
    await settle(f);
    expect(notifications.length).toBe(1);
    expect(notifications[0].Type).toBe('warning');
    expect(modeChanges).toEqual([]);
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.gen')).toBeNull();
  });

  it('a brand-new record switches (not blocked as dirty) and keeps the same record instance', async () => {
    const entityInfo = makeEntityInfo();
    const record = makeRecord(entityInfo);
    record.Saved = false; // new record: BaseEntity.Dirty is always true until the first save
    let loads = 0;
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: async () => { loads++; return record; } },
    );
    // No Record input → the host loads a new record itself (empty PrimaryKey → NewRecord()).
    const { f, notifications } = await mountSwitchHost({ resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME } });
    expect(query(f, '.custom')).not.toBeNull();
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(true);
    await settle(f);
    expect(notifications).toEqual([]);
    expect(query(f, '.gen')).not.toBeNull();
    expect(loads).toBe(1); // the live new record was carried across, not re-created
    expect(f.componentInstance.Form?.record).toBe(record);
  });

  it("FormMode='standard' with no standard form registered falls back to the default and logs", async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(null), inputs: { FormMode: 'standard' } });
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    expect(query(f, '.mj-form-host-error')).toBeNull();
    expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining(ENTITY_NAME));
  });

  it('refuses to switch while the form holds unsaved work its record does not show', async () => {
    const { f, modeChanges, notifications } = await mountSwitchHost({ resolution: classResolution(GenForm, BusyCustomForm) });
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(false);
    await settle(f);
    expect(notifications.map((n) => n.Type)).toEqual(['warning']);
    expect(modeChanges).toEqual([]);
    expect(query(f, '.custom')).not.toBeNull();
  });

  it('refuses a new record whose form holds unsaved work (only its own fields are carried across)', async () => {
    const record = makeRecord(makeEntityInfo());
    record.Saved = false;
    const { f, notifications } = await mountSwitchHost({ resolution: classResolution(GenForm, BusyCustomForm), record });
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(false);
    expect(notifications.map((n) => n.Type)).toEqual(['warning']);
  });

  it('unmounts the strip during reload when clicking Back to custom view from standard mode', async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), inputs: { FormMode: 'standard' } });
    const before = switchButton(f);
    expect(before?.textContent?.trim()).toBe('Back to custom view');
    before?.focus();
    before?.click();
    f.detectChanges(false); // the post-click CD pass: the strip unmounts while loading
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    await settle(f);
    expect(query(f, '.custom')).not.toBeNull();
    expect(dismissButton(f)).not.toBeNull();
  });

  it('announces the mode text politely and is not a landmark', async () => {
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(query(f, '.mj-form-host-mode-text')?.getAttribute('aria-live')).toBe('polite');
    expect(query(f, '.mj-form-host-mode-strip')?.getAttribute('role')).toBeNull();
  });

  it('hides the strip when the record then fails to load', async () => {
    const entityInfo = makeEntityInfo();
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: async () => null },
    );
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME } });
    expect(query(f, '.mj-form-host-error')).not.toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    expect(f.componentInstance.HasStandardFormAlternative).toBe(false);
  });

  it('a FormMode input change after init mounts the standard form without echoing FormModeChange', async () => {
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    f.componentRef.setInput('FormMode', 'standard');
    await settle(f);
    expect(query(f, '.gen')).not.toBeNull();
    expect(query(f, '.custom')).toBeNull();
    expect(modeChanges).toEqual([]);
  });

  it('picking a variant while on the standard form flips back to default and emits', async () => {
    // A variant pick drops the bound record and reloads it, so the host loads through the provider.
    const entityInfo = makeEntityInfo();
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: async () => makeRecord(entityInfo) },
    );
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME } });
    expect(f.componentInstance.SwitchFormMode('standard')).toBe(true);
    await settle(f);
    f.componentInstance.Form?.OnVariantChanged(null);
    await settle(f);
    expect(modeChanges).toEqual(['standard', 'default']);
    expect(f.componentInstance.FormMode).toBe('default');
    expect(query(f, '.custom')).not.toBeNull();
  });
  it('with no standard alternative, a switch is recorded without a reload — and without warning on a dirty record', async () => {
    // The common generated-only entity: 'standard' IS what is mounted, so there
    // is nothing to tear down (and nothing the unsaved-work guard protects).
    let loads = 0;
    const record = makeRecord(makeEntityInfo());
    const { f, modeChanges, notifications } = await mountSwitchHost({
      resolution: classResolution(GenForm, GenForm), record, onResolve: () => { loads++; },
    });
    const mounted = f.componentInstance.Form;
    record.SetMany({ Name: 'Edited' });
    expect(record.Dirty).toBe(true);

    expect(f.componentInstance.SwitchFormMode('standard')).toBe(true);
    await settle(f);

    expect(loads).toBe(1);
    expect(f.componentInstance.Form).toBe(mounted);
    expect(notifications).toEqual([]);
    expect(modeChanges).toEqual(['standard']);
    expect(f.componentInstance.FormMode).toBe('standard');
  });

  it('in the error state a switch still retries the load (the no-alternative short-circuit does not apply)', async () => {
    // fail() leaves HasStandardFormAlternative=false and Loading=false too — the
    // no-op path must not swallow what used to be a reload that retries the load.
    const entityInfo = makeEntityInfo();
    let attempts = 0;
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: async () => { attempts++; return null; } },
    );
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME } });
    expect(query(f, '.mj-form-host-error')).not.toBeNull();
    expect(attempts).toBe(1);

    f.componentInstance.SwitchFormMode('standard');
    await settle(f);

    expect(attempts).toBe(2);
  });

  it('logs the missing-standard-form fallback once per entity, not on every reload', async () => {
    vi.mocked(LogError).mockClear();
    let loads = 0;
    const { f } = await mountSwitchHost({
      resolution: classResolution(null), inputs: { FormMode: 'standard' }, onResolve: () => { loads++; },
    });
    f.componentRef.setInput('FormMode', 'default');
    await settle(f);
    f.componentRef.setInput('FormMode', 'standard');
    await settle(f);

    expect(loads).toBe(3); // the standard-mode fallback path ran twice
    const fallbackLogs = vi.mocked(LogError).mock.calls.filter(([msg]) => String(msg).includes('standard form requested'));
    expect(fallbackLogs.length).toBe(1);
  });
});

/** A promise whose resolution the test controls. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('MjEntityFormHostComponent — overlapping loads (DOM)', () => {
  /** Each resolve is held until the test releases it, so a second load can start while the first waits. */
  function heldResolves(): { calls: ReturnType<typeof deferred<FormResolution>>[]; resolve: () => Promise<FormResolution> } {
    const calls: ReturnType<typeof deferred<FormResolution>>[] = [];
    return { calls, resolve: () => { const d = deferred<FormResolution>(); calls.push(d); return d.promise; } };
  }

  it.each([
    { order: 'the stale load finishes last', release: [1, 0] },
    { order: 'the stale load finishes first', release: [0, 1] },
  ])('a switch during a load leaves only the newest load in charge ($order)', async ({ release }) => {
    const resolution = classResolution(GenForm);
    const held = heldResolves();
    const record = makeRecord(makeEntityInfo());
    const { f } = await mountSwitchHost({ resolution, record, resolve: held.resolve });
    const host = f.componentInstance;
    let created = 0, completed = 0, saved = 0;
    host.FormCreated.subscribe(() => created++);
    host.LoadComplete.subscribe(() => completed++);
    host.Saved.subscribe(() => saved++);
    expect(held.calls.length).toBe(1); // the first load is waiting on the resolver

    expect(host.SwitchFormMode('standard')).toBe(true);
    expect(held.calls.length).toBe(2);
    held.calls[release[0]].resolve(resolution);
    await settle(f);
    if (release[0] === 0) expect(host.Loading).toBe(true); // the stale load must not end the newer one's loading state
    held.calls[release[1]].resolve(resolution);
    await settle(f);

    expect(created).toBe(1);
    expect(completed).toBe(1);
    expect(f.nativeElement.querySelectorAll('.gen').length).toBe(1);
    expect(host.Loading).toBe(false);
    record.EmitSave();
    expect(saved).toBe(1); // no orphaned save handler from the superseded load
  });

  it('a superseded load that resolves to no form does not put the newer load into the error state', async () => {
    const resolution = classResolution(GenForm);
    const held = heldResolves();
    const { f } = await mountSwitchHost({ resolution, resolve: held.resolve });

    f.componentInstance.SwitchFormMode('standard');
    held.calls[1].resolve(resolution);
    await settle(f);
    held.calls[0].resolve({ kind: 'none', variants: [], standard: null });
    await settle(f);

    expect(query(f, '.mj-form-host-error')).toBeNull();
    expect(query(f, '.gen')).not.toBeNull();
  });

  it.each([
    { outcome: 'fails', staleRecord: (): BaseEntity | null => null },
    { outcome: 'returns another record', staleRecord: (): BaseEntity | null => makeRecord(makeEntityInfo()) },
  ])('a superseded record load that $outcome leaves the newer load mounted', async ({ staleRecord }) => {
    const entityInfo = makeEntityInfo();
    const record = makeRecord(entityInfo);
    record.Saved = false;
    const gets: ReturnType<typeof deferred<BaseEntity | null>>[] = [];
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: () => { const d = deferred<BaseEntity | null>(); gets.push(d); return d.promise; } },
    );
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME } });
    let created = 0;
    f.componentInstance.FormCreated.subscribe(() => created++);
    expect(gets.length).toBe(1);

    f.componentInstance.SwitchFormMode('standard');
    await settle(f);
    expect(gets.length).toBe(2);
    gets[1].resolve(record);
    await settle(f);
    gets[0].resolve(staleRecord());
    await settle(f);

    expect(query(f, '.mj-form-host-error')).toBeNull();
    expect(query(f, '.gen')).not.toBeNull();
    expect(created).toBe(1);
    expect(f.componentInstance.Form?.record).toBe(record);
  });

  it('a superseded load whose saved record fails to load leaves the newer load mounted', async () => {
    const entityInfo = makeEntityInfo();
    /** A saved record whose load the test settles. */
    class HeldLoadRecord extends SwitchRecord {
      public readonly Load = deferred<boolean>();
      override InnerLoad(): Promise<boolean> { return this.Load.promise; }
    }
    const loaded: HeldLoadRecord[] = [];
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: async () => { const r = new HeldLoadRecord(entityInfo); loaded.push(r); return r; } },
    );
    const { f } = await mountSwitchHost({
      resolution: classResolution(GenForm), provider,
      inputs: { EntityName: ENTITY_NAME, PrimaryKey: makeRecord(entityInfo).PrimaryKey },
    });
    expect(loaded.length).toBe(1);

    f.componentInstance.SwitchFormMode('standard');
    await settle(f);
    expect(loaded.length).toBe(2);
    loaded[1].Load.resolve(true);
    await settle(f);
    loaded[0].Load.resolve(false);
    await settle(f);

    expect(query(f, '.mj-form-host-error')).toBeNull();
    expect(f.componentInstance.Form?.record).toBe(loaded[1]);
  });

  it('a superseded load that throws is logged, not shown over the newer load', async () => {
    vi.mocked(LogError).mockClear();
    const resolution = classResolution(GenForm);
    const calls: { promise: Promise<FormResolution>; reject: (e: Error) => void; resolve: (r: FormResolution) => void }[] = [];
    const resolve = (): Promise<FormResolution> => {
      let res!: (r: FormResolution) => void, rej!: (e: Error) => void;
      const promise = new Promise<FormResolution>((r, j) => { res = r; rej = j; });
      calls.push({ promise, resolve: res, reject: rej });
      return promise;
    };
    const { f } = await mountSwitchHost({ resolution, resolve });

    f.componentInstance.SwitchFormMode('standard');
    calls[1].resolve(resolution);
    await settle(f);
    calls[0].reject(new Error('resolver went away'));
    await settle(f);

    expect(query(f, '.mj-form-host-error')).toBeNull();
    expect(query(f, '.gen')).not.toBeNull();
    const logged = vi.mocked(LogError).mock.calls.filter(([msg]) => String(msg).includes('superseded load'));
    expect(logged.length).toBe(1);
  });

  it('in section mode, a superseded load mounts nothing', async () => {
    @Component({ standalone: true, selector: 'test-quick-section', template: '<p class="quick">quick</p>' })
    class QuickSection extends BaseFormSectionComponent {}
    MJGlobal.Instance.ClassFactory.Register(BaseFormSectionComponent, QuickSection, `${ENTITY_NAME}.Quick`);
    const entityInfo = makeEntityInfo();
    const gets: ReturnType<typeof deferred<BaseEntity | null>>[] = [];
    const provider = Object.assign(
      createFakeProvider({ entityByName: (n) => (n === ENTITY_NAME ? entityInfo : undefined) }),
      { GetEntityObject: () => { const d = deferred<BaseEntity | null>(); gets.push(d); return d.promise; } },
    );
    const { f } = await mountSwitchHost({
      resolution: classResolution(GenForm), provider, inputs: { EntityName: ENTITY_NAME, SectionName: 'Quick' },
    });
    let completed = 0;
    f.componentInstance.LoadComplete.subscribe(() => completed++);

    f.componentInstance.SwitchFormMode('standard'); // still loading, so this reloads
    gets[1].resolve(makeRecord(entityInfo));
    await settle(f);
    gets[0].resolve(makeRecord(entityInfo));
    await settle(f);

    expect(completed).toBe(1);
    expect(f.nativeElement.querySelectorAll('.quick').length).toBe(1);
  });

  it('a load still in flight when the host is destroyed mounts nothing', async () => {
    const resolution = classResolution(GenForm);
    const held = heldResolves();
    const { f } = await mountSwitchHost({ resolution, resolve: held.resolve });
    let created = 0;
    f.componentInstance.FormCreated.subscribe(() => created++);

    f.destroy();
    held.calls[0].resolve(resolution);
    for (let i = 0; i < 4; i++) await tick();

    expect(created).toBe(0);
  });
});

describe('MjEntityFormHostComponent — phone width mounts the user\'s mode and hides the strip (DOM)', () => {
  const useViewport = (mobile: boolean) => {
    window.matchMedia = ((q: string) => ({
      matches: mobile && q.includes('768'),
      media: q, onchange: null,
      addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }) as MediaQueryList) as typeof window.matchMedia;
  };
  afterEach(() => { delete (window as { matchMedia?: unknown }).matchMedia; });

  it('phone width mounts the user\'s mode and hides the strip', async () => {
    useViewport(true);
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.gen')).toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
    expect(modeChanges).toEqual([]);
    expect(f.componentInstance.FormMode).toBe('default');
  });

  it('phone width with FormMode "standard" mounts the standard form and hides the strip', async () => {
    useViewport(true);
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), inputs: { FormMode: 'standard' } });
    expect(query(f, '.gen')).not.toBeNull();
    expect(query(f, '.custom')).toBeNull();
    expect(query(f, '.mj-form-host-mode-strip')).toBeNull();
  });

  it('host hands the form a FormModeSwitch when a standard alternative exists', async () => {
    useViewport(true);
    const { f, modeChanges } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    const sw = f.componentInstance.Form?.FormModeSwitch;
    expect(sw).toBeDefined();
    expect(sw).not.toBeNull();
    expect(sw?.Mode).toBe('default');
    expect(sw?.Switch('standard')).toBe(true);
    await settle(f);
    expect(modeChanges).toEqual(['standard']);
    expect(f.componentInstance.Form?.FormModeSwitch?.Mode).toBe('standard');
  });

  it('host sets FormModeSwitch to null when no standard alternative exists', async () => {
    useViewport(true);
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm, GenForm) });
    expect(f.componentInstance.Form?.FormModeSwitch).toBeNull();
  });

  it('ShowFormModeSwitch=false leaves the form without a FormModeSwitch at phone width, even over a custom form', async () => {
    useViewport(true);
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm), inputs: { ShowFormModeSwitch: false } });
    expect(f.componentInstance.HasStandardFormAlternative).toBe(true);
    expect(f.componentInstance.Form?.FormModeSwitch).toBeNull();
  });

  it('keeps the dismissible notice and the custom view at desktop width', async () => {
    useViewport(false);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    const { f } = await mountSwitchHost({ resolution: classResolution(GenForm) });
    expect(query(f, '.custom')).not.toBeNull();
    expect(query(f, '.mj-form-host-mode-text')).not.toBeNull();
    expect(dismissButton(f)).not.toBeNull();
    expect(switchButton(f)).toBeNull();
  });
});

// ── Lazily registered form panels ────────────────────────────────────────────
//
// A BaseFormPanel can live in a lazily loaded chunk. The slots collect panels by their `entity` metadata from what is
// already registered, so such a panel would appear only after something else had loaded its chunk: a deep link or a
// reload showed none. The host asks the application's LAZY_FORM_PANEL_LOADER for the entity's panels before it
// mounts the form.

const LAZY_PANEL_ENTITY = 'Test Lazy Panel Entities';

@Component({ standalone: true, selector: 'test-lazy-panel', template: '' })
class LazyPanel extends BaseFormPanel<BaseEntity> {}

/** Registers the test panel the way a lazily loaded chunk's decorator would, the first time its entity is asked for. */
class FakeLazyFormPanelLoader implements LazyFormPanelLoader {
  public readonly Requests: string[] = [];
  private registered = false;

  public async LoadFormPanelsForEntity(entityName: string): Promise<void> {
    this.Requests.push(entityName);
    if (entityName !== LAZY_PANEL_ENTITY || this.registered) return;
    MJGlobal.Instance.ClassFactory.Register(BaseFormPanel, LazyPanel, 'any-key-spelling', 0, false, false,
      { entity: LAZY_PANEL_ENTITY, slot: 'after-fields', sortKey: 100, contributionKey: 'test-lazy-panel', inclusion: 'Primary' });
    this.registered = true;
  }
}

describe('MjEntityFormHostComponent — lazily registered form panels (DOM)', () => {
  const loader = new FakeLazyFormPanelLoader();

  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks the lazy form panel loader for the entity's panels, and they are registered when the form is created", async () => {
    const entityInfo = new EntityInfo({
      ID: 'E0000001-0000-0000-0000-00000000F0A1',
      Name: LAZY_PANEL_ENTITY,
      Status: 'Active',
      BaseTable: 'TestLazyPanelEntity',
      BaseView: 'vwTestLazyPanelEntities',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
      ],
    });
    const panelsAtCreate: string[] = [];
    const f = renderComponentFixture(MjEntityFormHostComponent, {
      imports: [StubLoadingComponent, MJButtonDirective],
      declarations: [MjEntityFormHostComponent],
      providers: [
        { provide: FormResolverService, useValue: stubResolver(classResolution(null, GenForm)) },
        { provide: LAZY_FORM_PANEL_LOADER, useValue: loader },
      ],
      inputs: { Provider: createFakeProvider({ entityByName: (n) => (n === LAZY_PANEL_ENTITY ? entityInfo : undefined) }), Record: makeRecord(entityInfo) },
      setup: (c) => c.FormCreated.subscribe(() => {
        panelsAtCreate.push(...CollectClassFormPanelRegistrations().filter((r) => r.Metadata.entity === LAZY_PANEL_ENTITY).map((r) => r.Metadata.contributionKey ?? ''));
      }),
    });
    await settle(f);
    expect(loader.Requests).toEqual([LAZY_PANEL_ENTITY]);
    expect(panelsAtCreate).toEqual(['test-lazy-panel']);
    expect(query(f, '.gen')).not.toBeNull();
  });
});
