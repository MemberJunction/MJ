import { IMetadataProvider, RunView, RunViewParams, RunViewResult } from '@memberjunction/core';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

export const PickerFields = ['ID', 'Name', 'Description'] as const;
export type PickerRow = Readonly<Pick<MJAIPromptEntityExtended | MJActionEntity, typeof PickerFields[number]>>;

interface PageRequest<T extends PickerRow> {
    Provider: IMetadataProvider;
    View: RunViewParams;
    Available: T[];
    Linked: T[];
    Query: string;
    IsCurrent(): boolean;
    Publish(rows: T[]): void;
}

/** One selector's search lifecycle. Complete lists stay local, partial lists page through the provider. */
export class AgentChoicePage {
    // Keep the first batch useful for local search on typical installations.
    public static readonly INITIAL_ROWS = 1000;
    // The panel displays 20 choices at a time.
    private static readonly PAGE_SIZE = 20;
    // Coalesce short typing bursts without delaying local filtering or paging.
    private static readonly SEARCH_DELAY_MS = 250;

    public Loading = false;
    public Failed = false;
    public HasNext = false;
    public Start = 0;
    private partial = false;
    private generation = 0;
    private timer?: ReturnType<typeof setTimeout>;

    public get PreviousStart(): number {
        return Math.max(0, this.Start - AgentChoicePage.PAGE_SIZE);
    }

    public get NextStart(): number {
        return this.Start + AgentChoicePage.PAGE_SIZE;
    }

    public SetInitialResult<T extends PickerRow>(result: RunViewResult<T>): void {
        const count = result.Results?.length ?? 0;
        this.partial = result.Success && (result.TotalRowCountIsLowerBound === true ||
            (result.TotalRowCount == null ? count >= AgentChoicePage.INITIAL_ROWS : result.TotalRowCount > count));
    }

    public Cancel(): void {
        this.generation++;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.Loading = this.Failed = this.HasNext = false;
    }

    public Show<T extends PickerRow>(request: PageRequest<T>, start?: number): void {
        this.Cancel();
        this.Start = start ?? 0;
        const term = request.Query.trim().toLowerCase();
        if (!this.partial) {
            request.Publish(this.localPage(request, term));
        } else if (!term && this.NextStart <= request.Available.length) {
            // The initial page already includes this range. Offset by raw rows so a linked
            // choice never shifts the boundary between the cached and server pages.
            this.HasNext = true;
            request.Publish(this.excludeLinked(request.Available.slice(this.Start, this.NextStart), request.Linked));
        } else {
            const generation = this.generation;
            this.Loading = true;
            request.Publish([]);
            const load = () => this.loadPage(request, term, generation);
            if (term && start == null) this.timer = setTimeout(load, AgentChoicePage.SEARCH_DELAY_MS);
            else void load();
        }
    }

    private localPage<T extends PickerRow>(request: PageRequest<T>, term: string): T[] {
        const matches: T[] = [];
        const linked = new UUIDSet(request.Linked.map(item => item.ID));
        let skipped = 0;
        for (const row of request.Available) {
            if (linked.Size && linked.Has(row.ID)) continue;
            if (term && !row.Name?.toLowerCase().includes(term) && !row.Description?.toLowerCase().includes(term)) continue;
            if (skipped++ < this.Start) continue;
            if (matches.length === AgentChoicePage.PAGE_SIZE) {
                this.HasNext = true;
                break;
            }
            matches.push(row);
        }
        return matches;
    }

    private excludeLinked<T extends PickerRow>(rows: T[], linked: T[]): T[] {
        const ids = new UUIDSet(linked.map(row => row.ID));
        return rows.filter(row => !ids.Has(row.ID));
    }

    private async loadPage<T extends PickerRow>(request: PageRequest<T>, term: string, generation: number): Promise<void> {
        const current = () => generation === this.generation && request.IsCurrent();
        if (!current()) return;
        const view = this.pageQuery(request.View, term);
        try {
            const result = await RunView.FromMetadataProvider(request.Provider).RunView<T>(view);
            if (!current()) return;
            if (!result.Success) throw new Error('Unable to load choices');
            this.Loading = false;
            this.HasNext = result.Results.length > AgentChoicePage.PAGE_SIZE;
            const page = result.Results.slice(0, AgentChoicePage.PAGE_SIZE);
            request.Publish(this.excludeLinked(page, request.Linked));
        } catch {
            if (!current()) return;
            this.Loading = false;
            this.Failed = true;
            request.Publish([]);
        }
    }

    private pageQuery(base: RunViewParams, term: string): RunViewParams {
        const view: RunViewParams = {
            ...base,
            StartRow: this.Start,
            MaxRows: AgentChoicePage.PAGE_SIZE + 1, // One lookahead row avoids a full count per search.
            SkipTotalRowCount: true
        };
        if (term) {
            // Use an explicit escape character on both SQL Server and Postgres so typed
            // wildcards remain literal. Only the bound parameter contains user text.
            view.ExtraFilter = "Status = 'Active' AND (LOWER(Name) LIKE @needle ESCAPE '!' OR LOWER(Description) LIKE @needle ESCAPE '!')";
            view.Parameters = { needle: '%' + term.replace(/[!%_\[]/g, '!$&') + '%' };
        }
        return view;
    }
}
