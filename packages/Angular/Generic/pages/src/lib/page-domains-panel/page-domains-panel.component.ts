import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, OnInit, Output } from '@angular/core';
import { LogError, RunView, RunViewResult } from '@memberjunction/core';
import { MJPageDomainEntity, MJPageEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { IPageDomainConfiguration, NormalizePageHostname } from '@memberjunction/public-pages-core';
import { BeforeDomainSaveEventArgs, DomainSavedEventArgs, RecordOpenRequestedEventArgs } from '../pages-events';
import {
    BuildDomainConfiguration,
    BuildVerificationRecordName,
    GenerateVerificationToken,
    PAGE_DOMAIN_REDIRECT_STATUSES,
    PAGE_DOMAIN_SSL_MODE_LABELS,
    PAGE_DOMAIN_STATUS_ACTIONS,
    PageDomainHeaderRow,
    PageDomainRedirectRow,
    PageDomainRedirectStatus,
    PageDomainSSLMode,
    PageDomainStatus,
    PageDomainStatusAction,
    ParseDomainConfiguration,
    ValidateDomainRows,
} from '../page-domain-config';

/** Entity names this panel reads and writes. */
const PAGE_DOMAINS_ENTITY = 'MJ: Page Domains';
const PAGES_ENTITY = 'MJ: Pages';

/** A page offered in the Default Page selector. */
export interface PageDomainPageOption {
    ID: MJPageEntity['ID'];
    Name: MJPageEntity['Name'];
    Slug: MJPageEntity['Slug'];
}

/** The editable state of one domain (kept off the entity until Save). */
export interface PageDomainDraft {
    /**
     * Identity of the editor session (one per Select / Add domain). Stays the same through edits, so
     * a save that completes after newer edits can still find — and update — the session it came from.
     */
    SessionID: number;
    ID: string | null;
    Hostname: string;
    VerificationToken: string;
    SSLMode: PageDomainSSLMode;
    Status: PageDomainStatus;
    DefaultPageID: string | null;
    Redirects: PageDomainRedirectRow[];
    Headers: PageDomainHeaderRow[];
    /** Configuration keys this editor does not surface, preserved verbatim on save. */
    Rest: IPageDomainConfiguration;
}

/**
 * `<mj-page-domains-panel>` — CRUD over `MJ: Page Domains` (L2 composite).
 *
 * Reads and writes only through `ProviderToUse`. Shows the DNS TXT verification record (generating
 * a CSPRNG token when one is missing), the SSL mode, status transitions, the default page, and the
 * redirect / response-header editors for `PageDomain.Configuration`. Emits `BeforeDomainSave`
 * (cancelable), `DomainSaved`, and `RecordOpenRequested`; it never navigates.
 */
@Component({
    standalone: true,
    selector: 'mj-page-domains-panel',
    imports: [MJButtonDirective, MJEmptyStateComponent, SharedGenericModule],
    templateUrl: './page-domains-panel.component.html',
    styleUrls: ['./page-domains-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageDomainsPanelComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);
    /**
     * Monotonic counter bumped on every selection change and every user edit of {@link Draft}. A
     * save captures it so a slow completion never overwrites newer edits or a newly selected domain.
     */
    private editRevision = 0;
    /** Source of {@link PageDomainDraft.SessionID}: bumped each time a domain is selected or a new one started. */
    private draftSessionCounter = 0;

    /** Fired before a domain is saved. Set `Cancel` to veto; `DomainSaved` will not fire. */
    @Output() BeforeDomainSave = new EventEmitter<BeforeDomainSaveEventArgs>();
    /** Fired after a domain saved successfully. */
    @Output() DomainSaved = new EventEmitter<DomainSavedEventArgs>();
    /** The user asked to open a domain or page record. */
    @Output() RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();

    public Domains: MJPageDomainEntity[] = [];
    public PageOptions: PageDomainPageOption[] = [];
    public Draft: PageDomainDraft | null = null;
    public IsLoading = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public SaveError: string | null = null;
    public StatusMessage: string | null = null;

    public readonly SSLModeOptions = Object.keys(PAGE_DOMAIN_SSL_MODE_LABELS) as PageDomainSSLMode[];
    public readonly SSLModeLabels = PAGE_DOMAIN_SSL_MODE_LABELS;
    public readonly RedirectStatuses = PAGE_DOMAIN_REDIRECT_STATUSES;

    public async ngOnInit(): Promise<void> {
        await this.Load();
    }

    public get IsNewDraft(): boolean {
        return this.Draft !== null && this.Draft.ID === null;
    }

    public get StatusActions(): readonly PageDomainStatusAction[] {
        return this.Draft && !this.IsNewDraft ? (PAGE_DOMAIN_STATUS_ACTIONS[this.Draft.Status] ?? []) : [];
    }

    public get VerificationRecordName(): string {
        return this.Draft ? BuildVerificationRecordName(this.Draft.Hostname || 'your-domain.example') : '';
    }

    public IsSelected(domain: MJPageDomainEntity): boolean {
        return this.Draft !== null && UUIDsEqual(this.Draft.ID, domain.ID);
    }

    public IsDefaultPage(page: PageDomainPageOption): boolean {
        return this.Draft !== null && UUIDsEqual(this.Draft.DefaultPageID, page.ID);
    }

    // ── Loading ───────────────────────────────────────────────────────────────────────────────

    /** Loads every domain plus the page options for the Default Page selector. */
    public async Load(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const [domains, pages] = await this.runLoadViews();
            if (!domains.Success || !pages.Success) {
                this.LoadError = domains.ErrorMessage || pages.ErrorMessage || 'Failed to load domains.';
                return;
            }
            this.Domains = domains.Results ?? [];
            this.PageOptions = pages.Results ?? [];
            this.reselectAfterLoad();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
            LogError(`PageDomainsPanel: load failed: ${this.LoadError}`);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    /** Loads domains and the page picker options in ONE batched `RunViews` round trip. */
    private async runLoadViews(): Promise<[RunViewResult<MJPageDomainEntity>, RunViewResult<PageDomainPageOption>]> {
        const p = this.ProviderToUse;
        const [domains, pages] = await RunView.FromMetadataProvider(p).RunViews<MJPageDomainEntity | PageDomainPageOption>(
            [
                { EntityName: PAGE_DOMAINS_ENTITY, OrderBy: 'Hostname', ResultType: 'entity_object' },
                { EntityName: PAGES_ENTITY, Fields: ['ID', 'Name', 'Slug'], OrderBy: 'Name', ResultType: 'simple' },
            ],
            p.CurrentUser,
        );
        const missing: RunViewResult<never> = { Success: false, ErrorMessage: 'The batched domain load returned no result.', Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0 };
        return [(domains ?? missing) as RunViewResult<MJPageDomainEntity>, (pages ?? missing) as RunViewResult<PageDomainPageOption>];
    }

    private reselectAfterLoad(): void {
        const draft = this.Draft;
        if (!draft?.ID) {
            return;
        }
        const match = this.Domains.find((d) => UUIDsEqual(d.ID, draft.ID));
        this.Draft = match ? this.draftFromEntity(match, draft.SessionID) : null;
    }

    // ── Selection / drafts ────────────────────────────────────────────────────────────────────

    public SelectDomain(domain: MJPageDomainEntity): void {
        this.setDraft(this.draftFromEntity(domain));
        this.clearMessages();
        this.cdr.markForCheck();
    }

    /** Opens an empty draft for a new domain with a freshly generated verification token. */
    public StartNewDomain(): void {
        this.setDraft({
            SessionID: this.nextSessionID(),
            ID: null,
            Hostname: '',
            VerificationToken: GenerateVerificationToken(),
            SSLMode: 'Reverse Proxy',
            Status: 'Pending',
            DefaultPageID: null,
            Redirects: [],
            Headers: [],
            Rest: {},
        });
        this.clearMessages();
        this.cdr.markForCheck();
    }

    public CancelEdit(): void {
        this.setDraft(null);
        this.clearMessages();
        this.cdr.markForCheck();
    }

    private nextSessionID(): number {
        return ++this.draftSessionCounter;
    }

    /** Replaces the editor draft as a user-driven change (bumps {@link editRevision}). */
    private setDraft(draft: PageDomainDraft | null): void {
        this.Draft = draft;
        this.editRevision++;
    }

    /** A draft of a saved domain; a new editor session unless `sessionID` continues an existing one. */
    private draftFromEntity(domain: MJPageDomainEntity, sessionID: number = this.nextSessionID()): PageDomainDraft {
        const config = ParseDomainConfiguration(domain.Configuration);
        return {
            SessionID: sessionID,
            ID: domain.ID,
            Hostname: domain.Hostname ?? '',
            VerificationToken: domain.VerificationToken || GenerateVerificationToken(),
            SSLMode: domain.SSLMode,
            Status: domain.Status,
            DefaultPageID: domain.DefaultPageID,
            Redirects: config.Redirects,
            Headers: config.Headers,
            Rest: config.Rest,
        };
    }

    // ── Field edits ───────────────────────────────────────────────────────────────────────────

    public OnHostnameInput(value: string): void {
        if (this.Draft) {
            this.setDraft({ ...this.Draft, Hostname: value });
        }
    }

    public OnSSLModeChange(value: string): void {
        const mode = this.SSLModeOptions.find((m) => m === value);
        if (this.Draft && mode) {
            this.setDraft({ ...this.Draft, SSLMode: mode });
        }
    }

    public OnDefaultPageChange(value: string): void {
        if (this.Draft) {
            this.setDraft({ ...this.Draft, DefaultPageID: value || null });
        }
    }

    public RegenerateToken(): void {
        if (this.Draft) {
            this.setDraft({ ...this.Draft, VerificationToken: GenerateVerificationToken() });
            this.cdr.markForCheck();
        }
    }

    public AddRedirect(): void {
        this.patchRows((d) => ({ ...d, Redirects: [...d.Redirects, { FromPath: '', ToURL: '', StatusCode: 301 }] }));
    }

    public RemoveRedirect(index: number): void {
        this.patchRows((d) => ({ ...d, Redirects: d.Redirects.filter((_, i) => i !== index) }));
    }

    public OnRedirectInput(index: number, field: 'FromPath' | 'ToURL', value: string): void {
        this.patchRows((d) => ({ ...d, Redirects: d.Redirects.map((r, i) => (i === index ? { ...r, [field]: value } : r)) }));
    }

    public OnRedirectStatusChange(index: number, value: string): void {
        const status: PageDomainRedirectStatus = value === '302' ? 302 : 301;
        this.patchRows((d) => ({ ...d, Redirects: d.Redirects.map((r, i) => (i === index ? { ...r, StatusCode: status } : r)) }));
    }

    public AddHeader(): void {
        this.patchRows((d) => ({ ...d, Headers: [...d.Headers, { Name: '', Value: '' }] }));
    }

    public RemoveHeader(index: number): void {
        this.patchRows((d) => ({ ...d, Headers: d.Headers.filter((_, i) => i !== index) }));
    }

    public OnHeaderInput(index: number, field: 'Name' | 'Value', value: string): void {
        this.patchRows((d) => ({ ...d, Headers: d.Headers.map((h, i) => (i === index ? { ...h, [field]: value } : h)) }));
    }

    private patchRows(patch: (draft: PageDomainDraft) => PageDomainDraft): void {
        if (this.Draft) {
            this.setDraft(patch(this.Draft));
            this.cdr.markForCheck();
        }
    }

    // ── Save / status / open ──────────────────────────────────────────────────────────────────

    /** Applies a status transition and saves immediately; a failed save puts the editor's status back. */
    public async ApplyStatus(target: PageDomainStatus): Promise<void> {
        const draft = this.Draft;
        if (!draft || this.IsSaving) {
            return;
        }
        this.setDraft({ ...draft, Status: target });
        const revision = this.editRevision;
        if (!(await this.SaveDomain()) && this.Draft?.SessionID === draft.SessionID && this.editRevision === revision) {
            this.Draft = { ...this.Draft, Status: draft.Status }; // the transition did not persist
            this.cdr.markForCheck();
        }
    }

    /** Validates, emits `BeforeDomainSave`, and saves the draft through `ProviderToUse`. */
    public async SaveDomain(): Promise<boolean> {
        const draft = this.Draft;
        if (!draft || this.IsSaving) {
            return false;
        }
        this.clearMessages();
        const hostname = this.validateDraft(draft);
        if (!hostname) {
            this.cdr.markForCheck();
            return false;
        }
        const before = new BeforeDomainSaveEventArgs(draft.ID, hostname, draft.ID === null);
        this.BeforeDomainSave.emit(before);
        if (before.Cancel) {
            this.SaveError = before.CancelReason ?? 'Save canceled.';
            this.cdr.markForCheck();
            return false;
        }
        return this.persistDraft(draft, hostname);
    }

    private validateDraft(draft: PageDomainDraft): string | null {
        const hostname = NormalizePageHostname(draft.Hostname);
        if (!hostname) {
            this.SaveError = 'Enter a valid hostname, for example events.example.org.';
            return null;
        }
        const problems = ValidateDomainRows(draft.Redirects, draft.Headers);
        if (problems.length) {
            this.SaveError = problems.join(' ');
            return null;
        }
        return hostname;
    }

    private async persistDraft(draft: PageDomainDraft, hostname: string): Promise<boolean> {
        const savedRevision = this.editRevision;
        let entity: MJPageDomainEntity | null = null;
        let snapshot: PageDomainSavedFields | null = null;
        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            entity = await this.resolveEntity(draft);
            if (!entity) {
                this.SaveError = draft.ID ? 'That domain is no longer in the list. Reload and try again.' : 'Could not create a Page Domain record.';
                return false;
            }
            snapshot = snapshotSavedFields(entity);
            this.applyDraftToEntity(entity, draft, hostname);
            const saved = await entity.Save();
            if (!saved) {
                this.SaveError = entity.LatestResult?.CompleteMessage ?? 'Saving the domain failed.';
                restoreSavedFields(entity, snapshot); // the list keeps showing what is actually saved
                return false;
            }
            this.afterSaved(entity, draft, savedRevision);
            return true;
        } catch (err) {
            if (entity && snapshot) {
                restoreSavedFields(entity, snapshot);
            }
            this.SaveError = err instanceof Error ? err.message : String(err);
            LogError(`PageDomainsPanel: save failed: ${this.SaveError}`);
            return false;
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    private async resolveEntity(draft: PageDomainDraft): Promise<MJPageDomainEntity | null> {
        if (draft.ID) {
            return this.Domains.find((d) => UUIDsEqual(d.ID, draft.ID)) ?? null;
        }
        const p = this.ProviderToUse;
        const entity = await p.GetEntityObject<MJPageDomainEntity>(PAGE_DOMAINS_ENTITY, p.CurrentUser);
        entity.NewRecord();
        return entity;
    }

    private applyDraftToEntity(entity: MJPageDomainEntity, draft: PageDomainDraft, hostname: string): void {
        const config = BuildDomainConfiguration({ Redirects: draft.Redirects, Headers: draft.Headers, Rest: draft.Rest });
        entity.Hostname = hostname;
        entity.VerificationToken = draft.VerificationToken;
        entity.SSLMode = draft.SSLMode;
        entity.Status = draft.Status;
        entity.DefaultPageID = draft.DefaultPageID;
        entity.Configuration = Object.keys(config).length ? JSON.stringify(config) : null;
    }

    /**
     * Applies a completed save. The domain list always reflects the saved record. The editor session
     * the save came from (other sessions are never touched) is replaced by the saved record when it
     * has no newer edits; when it has, only the record's identity is assigned into it — so the next
     * save updates this same record instead of creating a duplicate — and the newer edits stay.
     */
    private afterSaved(entity: MJPageDomainEntity, savedDraft: PageDomainDraft, savedRevision: number): void {
        const isNew = savedDraft.ID === null;
        this.StatusMessage = `Saved ${entity.Hostname}.`;
        this.DomainSaved.emit(new DomainSavedEventArgs(entity.ID, entity.Hostname, isNew));
        this.Domains = isNew ? [...this.Domains, entity] : [...this.Domains];
        const current = this.Draft;
        if (!current || current.SessionID !== savedDraft.SessionID) {
            return; // the user moved to another domain while this one saved
        }
        this.Draft = this.editRevision === savedRevision ? this.draftFromEntity(entity, current.SessionID) : { ...current, ID: entity.ID };
    }

    /** Asks the host to open the selected domain record. */
    public OpenDomainRecord(): void {
        if (this.Draft?.ID) {
            this.RecordOpenRequested.emit(new RecordOpenRequestedEventArgs(PAGE_DOMAINS_ENTITY, this.Draft.ID));
        }
    }

    private clearMessages(): void {
        this.SaveError = null;
        this.StatusMessage = null;
    }
}

/** The `MJ: Page Domains` fields a save writes from the editor (restored on the entity when the save fails). */
type PageDomainSavedFields = Pick<MJPageDomainEntity, 'Hostname' | 'VerificationToken' | 'SSLMode' | 'Status' | 'DefaultPageID' | 'Configuration'>;

function snapshotSavedFields(entity: MJPageDomainEntity): PageDomainSavedFields {
    return {
        Hostname: entity.Hostname,
        VerificationToken: entity.VerificationToken,
        SSLMode: entity.SSLMode,
        Status: entity.Status,
        DefaultPageID: entity.DefaultPageID,
        Configuration: entity.Configuration,
    };
}

function restoreSavedFields(entity: MJPageDomainEntity, saved: PageDomainSavedFields): void {
    entity.Hostname = saved.Hostname;
    entity.VerificationToken = saved.VerificationToken;
    entity.SSLMode = saved.SSLMode;
    entity.Status = saved.Status;
    entity.DefaultPageID = saved.DefaultPageID;
    entity.Configuration = saved.Configuration;
}
