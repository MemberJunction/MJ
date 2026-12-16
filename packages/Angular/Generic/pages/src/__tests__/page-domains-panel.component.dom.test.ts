import { describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { MJPageDomainEntity } from '@memberjunction/core-entities';
import { Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text, TypeInto } from '@memberjunction/ng-test-utils';
import { PageDomainsPanelComponent } from '../lib/page-domains-panel/page-domains-panel.component';
import { VERIFICATION_TOKEN_PREFIX } from '../lib/page-domain-config';
import { BeforeDomainSaveEventArgs, DomainSavedEventArgs, RecordOpenRequestedEventArgs } from '../lib/pages-events';

/** The slice of a save result the panel reads. */
interface FakeResult {
    Success: boolean;
    CompleteMessage: string;
}

/** The slice of an `MJ: Page Domains` record the panel drives (field types derived from the entity). */
class FakeDomainRecord {
    public ID: MJPageDomainEntity['ID'] = '';
    public Hostname: MJPageDomainEntity['Hostname'] = '';
    public VerificationToken: MJPageDomainEntity['VerificationToken'] = null;
    public Status: MJPageDomainEntity['Status'] = 'Pending';
    public SSLMode: MJPageDomainEntity['SSLMode'] = 'Reverse Proxy';
    public DefaultPageID: MJPageDomainEntity['DefaultPageID'] = null;
    public Configuration: MJPageDomainEntity['Configuration'] = null;
    public LatestResult: FakeResult | null = null;
    public SaveCount = 0;
    /** When set, `Save()` waits on it — lets a test act while a save is in flight. */
    public SaveGate: Promise<void> | null = null;

    constructor(private readonly rejectWith: string | null = null) {}

    public NewRecord(): boolean {
        return true;
    }

    public async Save(): Promise<boolean> {
        this.SaveCount++;
        if (this.SaveGate) {
            await this.SaveGate;
        }
        if (this.rejectWith) {
            this.LatestResult = { Success: false, CompleteMessage: this.rejectWith };
            return false;
        }
        if (!this.ID) {
            this.ID = 'D0000000-0000-4000-8000-0000000000FF';
        }
        return true;
    }
}

const PAGE = { ID: 'P0000000-0000-4000-8000-000000000001', Name: 'Spring Gala', Slug: 'spring-gala' };

function existingDomain(): FakeDomainRecord {
    const d = new FakeDomainRecord();
    d.ID = 'D0000000-0000-4000-8000-000000000001';
    d.Hostname = 'events.example.org';
    d.VerificationToken = 'mj-pages-verify=abc123';
    d.Status = 'Verified';
    d.SSLMode = 'Platform Managed';
    d.Configuration = JSON.stringify({ Redirects: [{ FromPath: '/old', ToURL: '/new', StatusCode: 302 }], ResponseHeaders: { 'X-Frame-Options': 'DENY' }, FaviconURL: 'https://cdn.example.org/f.ico' });
    return d;
}

function secondDomain(): FakeDomainRecord {
    const d = new FakeDomainRecord();
    d.ID = 'D0000000-0000-4000-8000-000000000002';
    d.Hostname = 'promo.example.org';
    d.VerificationToken = 'mj-pages-verify=def456';
    d.Status = 'Pending';
    return d;
}

/** A save gate the test opens explicitly. */
function deferredGate(): { Gate: Promise<void>; Open: () => void } {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { Gate: gate, Open: open };
}

function createProvider(domains: FakeDomainRecord[], created: FakeDomainRecord) {
    const provider = CreateFakeProvider<FakeDomainRecord | typeof PAGE>({
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Page Domains' ? domains : params.EntityName === 'MJ: Pages' ? [PAGE] : []),
    });
    return Object.assign(provider, { GetEntityObject: vi.fn(async () => created) });
}

async function render(domains: FakeDomainRecord[], created = new FakeDomainRecord()) {
    const provider = createProvider(domains, created);
    const fixture = RenderComponentFixture(PageDomainsPanelComponent, { inputs: { Provider: provider } });
    await fixture.componentInstance.Load();
    fixture.detectChanges();
    return { fixture, provider, created };
}

describe('PageDomainsPanelComponent (DOM)', () => {
    it('lists domains loaded through the Provider input', async () => {
        const { fixture } = await render([existingDomain()]);
        expect(QueryAll(fixture, '[data-testid="pdp-domain-item"]')).toHaveLength(1);
        expect(Text(fixture, '[data-testid="pdp-domain-item"]')).toContain('events.example.org');
    });

    it('creates a new domain: generates a CSPRNG token, validates, emits Before/After, and saves through the provider', async () => {
        const { fixture, provider, created } = await render([]);
        const before = Capture<BeforeDomainSaveEventArgs>(fixture.componentInstance.BeforeDomainSave);
        const saved = Capture<DomainSavedEventArgs>(fixture.componentInstance.DomainSaved);

        Click(fixture, '[data-testid="pdp-new-domain"]');
        fixture.detectChanges();
        const token = Text(fixture, '[data-testid="pdp-token"]');
        expect(token.startsWith(VERIFICATION_TOKEN_PREFIX)).toBe(true);
        expect(token.length).toBe(VERIFICATION_TOKEN_PREFIX.length + 32);

        // invalid hostname is rejected before any event fires
        TypeInto(fixture, '[data-testid="pdp-hostname"]', 'not a host!');
        await fixture.componentInstance.SaveDomain();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pdp-save-error"]')).not.toBeNull();
        expect(before).toHaveLength(0);

        TypeInto(fixture, '[data-testid="pdp-hostname"]', 'Promo.Example.ORG');
        Click(fixture, '[data-testid="pdp-add-redirect"]');
        fixture.detectChanges();
        const [from, to] = QueryAll(fixture, '[data-testid="pdp-redirect-row"] input') as HTMLInputElement[];
        from.value = '/spring';
        from.dispatchEvent(new Event('input'));
        to.value = 'https://promo.example.org/p/spring-gala';
        to.dispatchEvent(new Event('input'));
        const page = Query(fixture, '[data-testid="pdp-default-page"]') as HTMLSelectElement;
        page.value = PAGE.ID;
        page.dispatchEvent(new Event('change'));

        expect(await fixture.componentInstance.SaveDomain()).toBe(true);
        fixture.detectChanges();

        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: Page Domains', expect.objectContaining({ ID: 'test-user-id' }));
        expect(before).toHaveLength(1);
        expect(before[0]).toMatchObject({ Hostname: 'promo.example.org', IsNew: true, DomainID: null });
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ Hostname: 'promo.example.org', IsNew: true });
        expect(created.Hostname).toBe('promo.example.org');
        expect(created.VerificationToken).toBe(token);
        expect(created.DefaultPageID).toBe(PAGE.ID);
        expect(JSON.parse(created.Configuration ?? '{}')).toEqual({ Redirects: [{ FromPath: '/spring', ToURL: 'https://promo.example.org/p/spring-gala', StatusCode: 301 }] });
        expect(QueryAll(fixture, '[data-testid="pdp-domain-item"]')).toHaveLength(1);
    });

    it('does not save or emit DomainSaved when BeforeDomainSave is canceled', async () => {
        const domain = existingDomain();
        const { fixture } = await render([domain]);
        fixture.componentInstance.BeforeDomainSave.subscribe((e) => {
            e.Cancel = true;
            e.CancelReason = 'Domain changes are frozen.';
        });
        const saved = Capture(fixture.componentInstance.DomainSaved);

        Click(fixture, '[data-testid="pdp-domain-item"]');
        fixture.detectChanges();
        Click(fixture, '[data-testid="pdp-save"]');
        await fixture.whenStable();
        fixture.detectChanges();

        expect(domain.SaveCount).toBe(0);
        expect(saved).toHaveLength(0);
        expect(Text(fixture, '[data-testid="pdp-save-error"]')).toContain('Domain changes are frozen.');
    });

    it('surfaces LatestResult.CompleteMessage when Save() returns false', async () => {
        const { fixture } = await render([], new FakeDomainRecord('Hostname must be unique.'));
        const saved = Capture(fixture.componentInstance.DomainSaved);
        Click(fixture, '[data-testid="pdp-new-domain"]');
        fixture.detectChanges();
        TypeInto(fixture, '[data-testid="pdp-hostname"]', 'events.example.org');

        expect(await fixture.componentInstance.SaveDomain()).toBe(false);
        fixture.detectChanges();
        expect(Text(fixture, '[data-testid="pdp-save-error"]')).toContain('Hostname must be unique.');
        expect(saved).toHaveLength(0);
    });

    it('round-trips existing configuration, preserves unedited keys, and applies status transitions', async () => {
        const domain = existingDomain();
        const { fixture } = await render([domain]);
        Click(fixture, '[data-testid="pdp-domain-item"]');
        fixture.detectChanges();

        expect(QueryAll(fixture, '[data-testid="pdp-redirect-row"]')).toHaveLength(1);
        expect(QueryAll(fixture, '[data-testid="pdp-header-row"]')).toHaveLength(1);
        const actions = QueryAll(fixture, '[data-testid="pdp-status-action"]').map((b) => b.getAttribute('data-target-status'));
        expect(actions).toEqual(['Active', 'Pending']);

        (Query(fixture, '[data-testid="pdp-status-action"][data-target-status="Active"]') as HTMLButtonElement).click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(domain.Status).toBe('Active');
        expect(domain.SaveCount).toBe(1);
        expect(JSON.parse(domain.Configuration ?? '{}')).toEqual({
            FaviconURL: 'https://cdn.example.org/f.ico',
            Redirects: [{ FromPath: '/old', ToURL: '/new', StatusCode: 302 }],
            ResponseHeaders: { 'X-Frame-Options': 'DENY' },
        });
        expect(Text(fixture, '[data-testid="pdp-status"]')).toBe('Active');
    });

    it('#16: a slow save of domain A never overwrites the newly selected domain B or its edits', async () => {
        const a = existingDomain();
        const b = secondDomain();
        const { fixture } = await render([a, b]);
        const panel = fixture.componentInstance;
        const gate = deferredGate();
        a.SaveGate = gate.Gate;

        panel.SelectDomain(panel.Domains[0]);
        panel.OnHostnameInput('events-renamed.example.org');
        const pending = panel.SaveDomain();

        panel.SelectDomain(panel.Domains[1]); // the user moves on while A is still saving
        panel.OnHostnameInput('promo-edited.example.org');
        gate.Open();
        expect(await pending).toBe(true);
        fixture.detectChanges();

        expect(a.Hostname).toBe('events-renamed.example.org'); // A persisted
        expect(panel.Draft?.ID).toBe(b.ID); // still editing B
        expect(panel.Draft?.Hostname).toBe('promo-edited.example.org'); // B's unsaved edit kept
        expect((Query(fixture, '[data-testid="pdp-hostname"]') as HTMLInputElement).value).toBe('promo-edited.example.org');
        const listed = QueryAll(fixture, '[data-testid="pdp-domain-item"]').map((el) => el.textContent ?? '');
        expect(listed.some((t) => t.includes('events-renamed.example.org'))).toBe(true); // list updated independently
    });

    it('#16: edits made to the same domain while its save is pending are preserved', async () => {
        const a = existingDomain();
        const { fixture } = await render([a]);
        const panel = fixture.componentInstance;
        const gate = deferredGate();
        a.SaveGate = gate.Gate;

        panel.SelectDomain(panel.Domains[0]);
        panel.OnHostnameInput('first.example.org');
        const pending = panel.SaveDomain();
        panel.OnHostnameInput('second.example.org'); // typed after Save() started
        gate.Open();
        expect(await pending).toBe(true);

        expect(a.Hostname).toBe('first.example.org');
        expect(panel.Draft?.ID).toBe(a.ID);
        expect(panel.Draft?.Hostname).toBe('second.example.org');
    });

    it('#16: an unedited draft is refreshed from the saved record when its save completes', async () => {
        const a = existingDomain();
        const { fixture } = await render([a]);
        const panel = fixture.componentInstance;
        panel.SelectDomain(panel.Domains[0]);
        panel.OnHostnameInput('  Events.Example.ORG ');
        expect(await panel.SaveDomain()).toBe(true);
        expect(panel.Draft?.Hostname).toBe('events.example.org'); // normalized value from the saved entity
    });

    it('emits RecordOpenRequested for the selected domain instead of navigating', async () => {
        const { fixture } = await render([existingDomain()]);
        const opened = Capture<RecordOpenRequestedEventArgs>(fixture.componentInstance.RecordOpenRequested);
        Click(fixture, '[data-testid="pdp-domain-item"]');
        fixture.detectChanges();
        Click(fixture, '[data-testid="pdp-open-record"]');
        expect(opened).toEqual([expect.objectContaining({ EntityName: 'MJ: Page Domains', RecordID: 'D0000000-0000-4000-8000-000000000001' })]);
    });

    it('L2: loads domains and pages in ONE batched RunViews call (no parallel RunView calls)', async () => {
        const provider = createProvider([existingDomain()], new FakeDomainRecord());
        const base: IMetadataProvider = provider;
        const views = base as IMetadataProvider & IRunViewProvider;
        const runViews = vi.spyOn(views, 'RunViews');
        const runView = vi.spyOn(views, 'RunView');
        const fixture = RenderComponentFixture(PageDomainsPanelComponent, { inputs: { Provider: provider } });
        await fixture.componentInstance.Load();
        expect(runViews).toHaveBeenCalled();
        const batches = runViews.mock.calls.map(([params]) => params.map((p) => p.EntityName));
        expect(batches.every((names) => names.length === 2 && names.includes('MJ: Page Domains') && names.includes('MJ: Pages'))).toBe(true);
        expect(runView).not.toHaveBeenCalled();
        expect(fixture.componentInstance.Domains).toHaveLength(1);
        expect(fixture.componentInstance.PageOptions).toHaveLength(1);
    });

    it('L2: keeps the previous state and reports an error when either batched result fails', async () => {
        const { fixture, provider } = await render([existingDomain()]);
        Object.assign(provider, {
            RunViews: vi.fn(async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map((p) => (p.EntityName === 'MJ: Pages'
                    ? { Success: false, ErrorMessage: 'pages denied', Results: [], RowCount: 0, ExecutionTime: 0 }
                    : { Success: true, ErrorMessage: '', Results: [new FakeDomainRecord()], RowCount: 1, ExecutionTime: 0 }))),
        });
        await fixture.componentInstance.Load();
        expect(fixture.componentInstance.LoadError).toBe('pages denied');
        expect(fixture.componentInstance.Domains[0].Hostname).toBe('events.example.org'); // not replaced by the partial batch
    });
});

describe('PageDomainsPanelComponent — R3: editor sessions and failed saves (DOM)', () => {
    it('#15: a new domain edited while its first save runs gets the saved ID — the next save updates the same record', async () => {
        const created = new FakeDomainRecord();
        const { fixture, provider } = await render([], created);
        const panel = fixture.componentInstance;
        const saved = Capture<DomainSavedEventArgs>(panel.DomainSaved);
        const gate = deferredGate();
        created.SaveGate = gate.Gate;

        panel.StartNewDomain();
        panel.OnHostnameInput('promo.example.org');
        const first = panel.SaveDomain();
        panel.OnHostnameInput('promo-renamed.example.org'); // typed while the insert is in flight
        gate.Open();
        expect(await first).toBe(true);
        fixture.detectChanges();

        expect(created.ID).toBe('D0000000-0000-4000-8000-0000000000FF');
        expect(panel.Draft?.ID).toBe(created.ID); // the editor session now knows its record
        expect(panel.Draft?.Hostname).toBe('promo-renamed.example.org'); // the newer edit is kept
        expect(panel.IsNewDraft).toBe(false);

        created.SaveGate = null;
        expect(await panel.SaveDomain()).toBe(true);
        expect(provider.GetEntityObject).toHaveBeenCalledTimes(1); // no second record was created
        expect(created.SaveCount).toBe(2);
        expect(created.Hostname).toBe('promo-renamed.example.org');
        expect(panel.Domains).toHaveLength(1);
        expect(saved.map((e) => e.IsNew)).toEqual([true, false]);
        expect(QueryAll(fixture, '[data-testid="pdp-domain-item"]')).toHaveLength(1);
    });

    it('#15: a new-domain save that completes after the user started ANOTHER new domain never touches that second editor', async () => {
        const created = new FakeDomainRecord();
        const { fixture } = await render([], created);
        const panel = fixture.componentInstance;
        const gate = deferredGate();
        created.SaveGate = gate.Gate;

        panel.StartNewDomain();
        panel.OnHostnameInput('first.example.org');
        const first = panel.SaveDomain();
        panel.StartNewDomain(); // a second, separate new-domain session
        panel.OnHostnameInput('second.example.org');
        gate.Open();
        expect(await first).toBe(true);

        expect(panel.Draft?.ID).toBeNull();
        expect(panel.Draft?.Hostname).toBe('second.example.org');
        expect(panel.Domains.map((d) => d.Hostname)).toEqual(['first.example.org']);
    });

    for (const failure of ['reject', 'throw'] as const) {
        it(`#15: a ${failure === 'reject' ? 'rejected' : 'thrown'} save of an existing domain shows the error and leaves the listed record as saved`, async () => {
            const domain = failingExistingDomain(failure);
            const { fixture } = await render([domain]);
            const panel = fixture.componentInstance;
            const saved = Capture(panel.DomainSaved);
            panel.SelectDomain(panel.Domains[0]);
            panel.OnHostnameInput('renamed.example.org');
            panel.OnSSLModeChange('Reverse Proxy');

            expect(await panel.SaveDomain()).toBe(false);
            fixture.detectChanges();

            expect(Text(fixture, '[data-testid="pdp-save-error"]')).toContain(failure === 'reject' ? 'Hostname must be unique.' : 'connection reset');
            expect(saved).toHaveLength(0);
            expect(domain.Hostname).toBe('events.example.org'); // the list snapshot is not corrupted
            expect(domain.SSLMode).toBe('Platform Managed');
            expect(Text(fixture, '[data-testid="pdp-domain-item"]')).toContain('events.example.org');
            expect(panel.Draft?.Hostname).toBe('renamed.example.org'); // the unsaved edit stays in the editor

            panel.SelectDomain(panel.Domains[0]); // reopening shows what is actually saved
            expect(panel.Draft?.Hostname).toBe('events.example.org');
        });
    }

    it('#15: a failed status transition does not show the new status as applied', async () => {
        const domain = failingExistingDomain('reject');
        const { fixture } = await render([domain]);
        const panel = fixture.componentInstance;
        panel.SelectDomain(panel.Domains[0]);

        await panel.ApplyStatus('Active');
        fixture.detectChanges();

        expect(domain.Status).toBe('Verified');
        expect(panel.Draft?.Status).toBe('Verified');
        expect(Text(fixture, '[data-testid="pdp-save-error"]')).toContain('Hostname must be unique.');
    });
});

/** `existingDomain()` whose saves fail: `reject` returns false with a message, `throw` throws. */
function failingExistingDomain(failure: 'reject' | 'throw'): FakeDomainRecord {
    const source = existingDomain();
    const domain = failure === 'reject' ? new FakeDomainRecord('Hostname must be unique.') : new ThrowingDomainRecord();
    Object.assign(domain, { ID: source.ID, Hostname: source.Hostname, VerificationToken: source.VerificationToken, Status: source.Status, SSLMode: source.SSLMode, Configuration: source.Configuration });
    return domain;
}

/** A domain record whose `Save()` throws (a transport failure, not a validation refusal). */
class ThrowingDomainRecord extends FakeDomainRecord {
    public override async Save(): Promise<boolean> {
        this.SaveCount++;
        throw new Error('connection reset');
    }
}
