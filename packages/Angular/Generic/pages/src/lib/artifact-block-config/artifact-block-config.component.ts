import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnDestroy, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { IPageBlock, IsPageJsonObject, PageJsonObject, PageJsonValue, PageMediaPlayback, ParsePageJson } from '@memberjunction/public-pages-core';
import { FormatJsonValue, IsSameBlockID, PropValueAsText } from '../page-spec-editing';
import {
    ChangeArtifactAudience, ChangeArtifactSource, ChangeArtifactVersion, CUSTOM_MINUTES_MAX, CUSTOM_MINUTES_MIN,
    ReadArtifactPolicy, ReadPlayback, ScheduledPolicy,
} from './artifact-block-editing';
import { LibraryArtifact, LibraryRendition, LibraryVersion, LoadArtifactSource, LoadPublishedRenditions, SearchLibrary } from './artifact-library';

const SEARCH_WAIT_MS = 250; // Coalesce keystrokes before searching the remote Library.

/** Provider-scoped inspector for a single pinned artifact occurrence. */
@Component({
    standalone: true,
    selector: 'mj-artifact-block-config',
    imports: [MJButtonDirective],
    templateUrl: './artifact-block-config.component.html',
    styleUrls: ['./artifact-block-config.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArtifactBlockConfigComponent implements OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private provider?: IMetadataProvider;
    private block?: IPageBlock;
    private searchSequence = 0;
    private sourceSequence = 0;
    private renditionSequence = 0;
    private timer?: ReturnType<typeof setTimeout>;

    @Input()
    public set Provider(value: IMetadataProvider | undefined) {
        if (value === this.provider) return;
        this.provider = value;
        this.reset();
    }
    public get Provider(): IMetadataProvider | undefined { return this.provider; }
    public get ProviderToUse(): IMetadataProvider | undefined { return this.Provider; }

    @Input({ required: true })
    public set Block(value: IPageBlock) {
        const previous = this.block;
        this.block = value;
        if (!IsSameBlockID(previous?.ID, value.ID)) {
            this.reset();
        } else if (!UUIDsEqual(PropValueAsText(previous?.Props.ArtifactID), this.ArtifactID)) {
            void this.loadSource(this.ArtifactID);
        } else if (!UUIDsEqual(PropValueAsText(previous?.Props.VersionID), this.VersionID) || previous?.Props.Audience !== this.Props.Audience) {
            void this.loadRenditions();
        }
    }
    public get Block(): IPageBlock | undefined { return this.block; }
    @Input() public Readonly = false;
    @Output() public readonly PropsChange = new EventEmitter<PageJsonObject>();

    public Search = '';
    public Searching = false;
    public More = false;
    public Results: LibraryArtifact[] = [];
    public Source: LibraryArtifact | null = null;
    public Versions: LibraryVersion[] = [];
    public Renditions: LibraryRendition[] = [];
    public SearchError = '';
    public SourceError = '';
    public RenditionError = '';
    public readonly MinMinutes = CUSTOM_MINUTES_MIN;
    public readonly MaxMinutes = CUSTOM_MINUTES_MAX;
    public readonly SameID = UUIDsEqual;
    public readonly AsText = PropValueAsText;
    public readonly AsJson = FormatJsonValue;

    public get Props(): PageJsonObject { return this.block?.Props ?? {}; }
    public get ArtifactID(): string { return PropValueAsText(this.Props.ArtifactID); }
    public get VersionID(): string { return PropValueAsText(this.Props.VersionID); }
    public get SelectedVersion(): LibraryVersion | undefined { return this.Versions.find(row => UUIDsEqual(row.ID, this.VersionID)); }
    public get IsPublic(): boolean { return this.Props.Audience === 'Public' || this.Props.Audience === 'Both'; }
    public get IsPlayer(): boolean { return this.Source?.Type === 'Audio' || this.Source?.Type === 'Video'; }
    public get IsMedia(): boolean { return this.IsPlayer || this.Source?.Type === 'Image'; }
    public get Playback(): PageMediaPlayback { return ReadPlayback(this.Props); }
    public get Schedule() {
        const policy = ReadArtifactPolicy(this.Props);
        return policy.Mode === 'Scheduled' ? policy.Schedule : null;
    }

    public ngOnDestroy(): void {
        clearTimeout(this.timer);
        this.searchSequence++;
        this.sourceSequence++;
        this.renditionSequence++;
    }

    private reset(): void {
        this.Search = '';
        this.OnSearch('', true);
        void this.loadSource(this.ArtifactID);
    }

    public OnSearch(value: string, immediate = false): void {
        clearTimeout(this.timer);
        this.searchSequence++;
        this.Search = value;
        this.Results = [];
        this.More = false;
        this.SearchError = '';
        this.Searching = true;
        if (immediate) void this.LoadMore();
        else this.timer = setTimeout(() => void this.LoadMore(), SEARCH_WAIT_MS);
    }

    public async LoadMore(): Promise<void> {
        const provider = this.ProviderToUse;
        const sequence = ++this.searchSequence;
        if (!provider?.CurrentUser?.ID || !this.block) {
            this.SearchError = 'Connect to a Library to select an artifact.';
            this.Searching = false;
            return;
        }
        this.SearchError = '';
        this.Searching = true;
        try {
            const batch = await SearchLibrary(provider, this.Search, this.Results.at(-1)?.ID);
            if (sequence !== this.searchSequence) return;
            this.Results = [...this.Results, ...batch.Results];
            this.More = batch.More;
        } catch {
            if (sequence === this.searchSequence) this.SearchError = 'Could not search the Library. Try again.';
        } finally {
            if (sequence === this.searchSequence) {
                this.Searching = false;
                this.cdr.markForCheck();
            }
        }
    }

    public SelectArtifact(id: string): void {
        if (!this.Readonly && !UUIDsEqual(id, this.ArtifactID)) {
            this.PropsChange.emit(ChangeArtifactSource(this.Props, id));
        }
    }

    public OnDrop(event: DragEvent): void {
        event.preventDefault();
        if (this.Readonly) return;
        const data = ParsePageJson(event.dataTransfer?.getData('application/x-mj-artifact') || '');
        if (!data.Ok || !IsPageJsonObject(data.Value)) return;
        const id = data.Value.ArtifactID;
        if (typeof id === 'string' && IsValidUUID(id)) this.SelectArtifact(id);
    }

    private async loadSource(id: string): Promise<void> {
        const provider = this.ProviderToUse;
        const sequence = ++this.sourceSequence;
        this.renditionSequence++;
        this.Source = null;
        this.Versions = [];
        this.Renditions = [];
        this.SourceError = '';
        this.RenditionError = '';
        if (!provider?.CurrentUser?.ID || !id) return;
        try {
            const source = await LoadArtifactSource(provider, id);
            if (sequence !== this.sourceSequence) return;
            this.Source = source.Artifact;
            this.Versions = source.Versions;
            if (!this.Versions.length) this.SourceError = 'No accessible versions. Select another artifact.';
            void this.loadRenditions();
        } catch {
            if (sequence === this.sourceSequence) this.SourceError = 'This artifact is unavailable. Select another artifact.';
        } finally {
            if (sequence === this.sourceSequence) this.cdr.markForCheck();
        }
    }

    public SelectVersion(id: string): void {
        if (!this.Readonly && this.Versions.some(row => UUIDsEqual(row.ID, id))) {
            this.PropsChange.emit(ChangeArtifactVersion(this.Props, id));
        }
    }

    private async loadRenditions(): Promise<void> {
        const provider = this.ProviderToUse;
        const sequence = ++this.renditionSequence;
        this.RenditionError = '';
        this.Renditions = [];
        if (!provider?.CurrentUser?.ID || !this.Source || !this.IsPublic || !this.IsMedia || !this.SelectedVersion) return;
        try {
            const rows = await LoadPublishedRenditions(provider, this.VersionID, this.Source.Type);
            if (sequence !== this.renditionSequence) return;
            this.Renditions = rows;
            if (!rows.length) this.RenditionError = 'No visible published rendition. Public media requires a published cut.';
        } catch {
            if (sequence === this.renditionSequence) this.RenditionError = 'Cannot list published renditions. The server will verify the selected version.';
        } finally {
            if (sequence === this.renditionSequence) this.cdr.markForCheck();
        }
    }

    public SetAudience(value: string): void {
        if (!this.Readonly) this.PropsChange.emit(ChangeArtifactAudience(this.Props, value));
    }

    public SetFrequency(frequency: string): void {
        const cadence = frequency === 'Scheduled' ? 'Hourly' : frequency;
        this.SetProp('SnapshotPolicy', cadence === 'Frozen' ? { Mode: 'Frozen' } : ScheduledPolicy(cadence));
    }

    public SetInterval(minutes: number): void {
        // Clearing a number field gives NaN. Keep the draft visibly invalid until the author fixes it.
        this.SetProp('SnapshotPolicy', ScheduledPolicy('Custom', Number.isFinite(minutes) ? minutes : 0));
    }

    public SetPlayback(key: keyof PageMediaPlayback, value: boolean): void {
        this.SetProp('MediaPlayback', { ...this.Playback, [key]: value });
    }

    public SetColumns(text: string): void {
        const parsed = ParsePageJson(text);
        this.SetProp('ApprovedColumns', !text.trim() ? undefined : parsed.Ok ? parsed.Value : text);
    }

    public SetProp(key: string, value: PageJsonValue | undefined): void {
        if (this.Readonly) return;
        const next = { ...this.Props };
        if (value === undefined || value === '') delete next[key];
        else next[key] = value;
        this.PropsChange.emit(next);
    }
}
