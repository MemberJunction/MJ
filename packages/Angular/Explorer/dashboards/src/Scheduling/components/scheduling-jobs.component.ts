import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Subscription, BehaviorSubject, Subject, combineLatest } from 'rxjs';
import { debounceTime, distinctUntilChanged, takeUntil } from 'rxjs/operators';
import { CompositeKey } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SharedService, UserSettingObject } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import {
  SchedulingInstrumentationService,
  JobStatistics,
  JobTypeStatistics
} from '../services/scheduling-instrumentation.service';

@Component({
  standalone: false,
  selector: 'app-scheduling-jobs',
  templateUrl: './scheduling-jobs.component.html',
  styleUrls: ['./scheduling-jobs.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SchedulingJobsComponent implements OnInit, OnDestroy {
  @Input() InitialState: Record<string, unknown> = {};

  /** @deprecated Use {@link InitialState}. */
  @Input() set initialState(value: Record<string, unknown>) {
    this.InitialState = value;
  }
  /** @deprecated Use {@link InitialState}. */
  get initialState(): Record<string, unknown> {
    return this.InitialState;
  }
  /** When true, the inner toolbar is hidden — the parent shell is rendering it in `<mj-page-header>` instead. */
  @Input() HideToolbar = false;
  @Output() StateChange = new EventEmitter<UserSettingObject>();

  /**
   * @deprecated Use {@link StateChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (stateChange) keeps working. Must stay AFTER StateChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() stateChange = this.StateChange;

  public Jobs: JobStatistics[] = [];
  public FilteredJobs: JobStatistics[] = [];
  public JobTypes: JobTypeStatistics[] = [];
  public IsLoading = true;

  // Slideout state
  public SlideoutOpen = false;
  public SelectedJob: JobStatistics | null = null;

  // Delete confirmation state
  public DeleteConfirmJobId: string | null = null;
  public IsDeleting = false;

  // Filters
  public SearchTerm = '';
  public StatusFilter = '';
  public TypeFilter = '';

  public StatusOptions = ['', 'Active', 'Paused', 'Disabled', 'Pending', 'Expired'];
  public TypeOptions: string[] = [''];

  // Settings keys
  private static readonly SEARCH_STATE_KEY = 'Scheduling.JobsSearchState';

  private searchSubject = new BehaviorSubject<string>('');
  private statusSubject = new BehaviorSubject<string>('');
  private typeSubject = new BehaviorSubject<string>('');
  private settingsPersistSubject = new Subject<void>();
  private destroy$ = new Subject<void>();
  private subscriptions: Subscription[] = [];
  private settingsLoaded = false;

  constructor(
    private schedulingService: SchedulingInstrumentationService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.loadUserSettings();
    this.restoreState();
    this.setupFilters();
    this.setupSettingsPersistence();

    this.subscriptions.push(
      this.schedulingService.jobStatistics$.subscribe(jobs => {
        this.Jobs = jobs;
        this.IsLoading = false;
        this.updateTypeOptions();
        this.applyFilters();
        this.cdr.markForCheck();
      }),
      this.schedulingService.jobTypes$.subscribe(types => {
        this.JobTypes = types;
        this.cdr.markForCheck();
      })
    );
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.subscriptions.forEach(s => s.unsubscribe());
  }

  private loadUserSettings(): void {
    try {
      const stateStr = UserInfoEngine.Instance.GetSetting(SchedulingJobsComponent.SEARCH_STATE_KEY);
      if (stateStr) {
        const state = JSON.parse(stateStr) as Record<string, string>;
        if (state.searchTerm) this.SearchTerm = state.searchTerm;
        if (state.statusFilter) this.StatusFilter = state.statusFilter;
        if (state.typeFilter) this.TypeFilter = state.typeFilter;
      }
    } catch (error) {
      console.warn('[SchedulingJobs] Failed to load user settings:', error);
    } finally {
      this.settingsLoaded = true;
    }
  }

  private setupSettingsPersistence(): void {
    this.settingsPersistSubject.pipe(
      debounceTime(500),
      takeUntil(this.destroy$)
    ).subscribe(() => {
      this.persistSearchState();
    });
  }

  private persistSearchState(): void {
    if (!this.settingsLoaded) return;
    try {
      const state = {
        searchTerm: this.SearchTerm,
        statusFilter: this.StatusFilter,
        typeFilter: this.TypeFilter
      };
      UserInfoEngine.Instance.SetSettingDebounced(
        SchedulingJobsComponent.SEARCH_STATE_KEY,
        JSON.stringify(state)
      );
    } catch (error) {
      console.warn('[SchedulingJobs] Failed to persist search state:', error);
    }
  }

  private restoreState(): void {
    if (this.InitialState) {
      if (this.InitialState['searchTerm']) this.SearchTerm = this.InitialState['searchTerm'] as string;
      if (this.InitialState['statusFilter']) this.StatusFilter = this.InitialState['statusFilter'] as string;
      if (this.InitialState['typeFilter']) this.TypeFilter = this.InitialState['typeFilter'] as string;
    }
  }

  private setupFilters(): void {
    this.subscriptions.push(
      combineLatest([
        this.searchSubject.pipe(debounceTime(300), distinctUntilChanged()),
        this.statusSubject.pipe(distinctUntilChanged()),
        this.typeSubject.pipe(distinctUntilChanged())
      ]).subscribe(() => {
        this.applyFilters();
        this.emitState();
        this.cdr.markForCheck();
      })
    );

    this.searchSubject.next(this.SearchTerm);
    this.statusSubject.next(this.StatusFilter);
    this.typeSubject.next(this.TypeFilter);
  }

  public OnSearchChange(term: string): void {
    this.SearchTerm = term;
    this.searchSubject.next(term);
  }

  public OnStatusFilterChange(status: string): void {
    this.StatusFilter = status;
    this.statusSubject.next(status);
  }

  public OnTypeFilterChange(type: string): void {
    this.TypeFilter = type;
    this.typeSubject.next(type);
  }

  public get JobsFilterFields(): FilterFieldConfig[] {
    const statusOptions = this.StatusOptions.map(s => ({
      text: s === '' ? 'All Statuses' : s,
      value: s
    }));
    const typeOptions = this.TypeOptions.map(t => ({
      text: t === '' ? 'All Types' : t,
      value: t
    }));
    return [
      {
        key: 'statusFilter',
        type: 'dropdown',
        label: 'Status',
        icon: 'fa-solid fa-circle-info',
        placeholder: 'All Statuses',
        options: statusOptions
      },
      {
        key: 'typeFilter',
        type: 'dropdown',
        label: 'Type',
        icon: 'fa-solid fa-shapes',
        placeholder: 'All Types',
        options: typeOptions
      }
    ];
  }

  public get JobsFilterValues(): Record<string, unknown> {
    return {
      statusFilter: this.StatusFilter,
      typeFilter: this.TypeFilter
    };
  }

  public get ActiveFilterCount(): number {
    let count = 0;
    if (this.StatusFilter) count++;
    if (this.TypeFilter) count++;
    return count;
  }

  public OnFilterValuesChange(values: Record<string, unknown>): void {
    const next = (values ?? {}) as { statusFilter?: string; typeFilter?: string };
    if ((next.statusFilter ?? '') !== this.StatusFilter) {
      this.OnStatusFilterChange(next.statusFilter ?? '');
    }
    if ((next.typeFilter ?? '') !== this.TypeFilter) {
      this.OnTypeFilterChange(next.typeFilter ?? '');
    }
  }

  public ResetFilters(): void {
    if (this.StatusFilter) this.OnStatusFilterChange('');
    if (this.TypeFilter) this.OnTypeFilterChange('');
  }

  /** True when search and/or filters narrow the job list. */
  public get IsListNarrowed(): boolean {
    return this.SearchTerm !== '' || this.ActiveFilterCount > 0;
  }

  /** Reset search + all filters (used by the no-results empty-state CTA). */
  public ResetAllFiltersAndSearch(): void {
    if (this.SearchTerm) this.OnSearchChange('');
    this.ResetFilters();
  }

  /** Empty-state primary CTA: reset when narrowed, otherwise create a job. */
  public OnEmptyStateAction(): void {
    if (this.IsListNarrowed) {
      this.ResetAllFiltersAndSearch();
    } else {
      this.OpenCreateSlideout();
    }
  }

  public Refresh(): void {
    this.schedulingService.refresh();
  }

  public OpenCreateSlideout(): void {
    this.SelectedJob = null;
    this.SlideoutOpen = true;
    this.cdr.markForCheck();
  }

  public OpenEditSlideout(job: JobStatistics): void {
    this.SelectedJob = job;
    this.SlideoutOpen = true;
    this.cdr.markForCheck();
  }

  public CloseSlideout(): void {
    this.SlideoutOpen = false;
    this.SelectedJob = null;
    this.cdr.markForCheck();
  }

  public OnSlideoutSaved(): void {
    this.CloseSlideout();
    this.schedulingService.refresh();
  }

  public async ToggleJobStatus(job: JobStatistics, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    const newStatus = job.status === 'Active' ? 'Paused' : 'Active';
    await this.schedulingService.updateJobStatus(job.jobId, newStatus as 'Active' | 'Paused');
  }

  public ShowDeleteConfirm(job: JobStatistics, event: MouseEvent): void {
    event.stopPropagation();
    this.DeleteConfirmJobId = job.jobId;
    this.cdr.markForCheck();
  }

  public CancelDelete(event: MouseEvent): void {
    event.stopPropagation();
    this.DeleteConfirmJobId = null;
    this.cdr.markForCheck();
  }

  public async ConfirmDelete(jobId: string, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    this.IsDeleting = true;
    this.cdr.markForCheck();
    try {
      const result = await this.schedulingService.deleteJob(jobId);
      if (result) {
        this.DeleteConfirmJobId = null;
      }
    } catch (err) {
      console.error('[SchedulingJobs] Delete error:', err);
    } finally {
      this.IsDeleting = false;
      this.cdr.markForCheck();
    }
  }

  public IsDeleteConfirming(jobId: string): boolean {
    return this.DeleteConfirmJobId === jobId;
  }

  public OpenEntityRecord(job: JobStatistics): void {
    SharedService.Instance.OpenEntityRecord('MJ: Scheduled Jobs', CompositeKey.FromID(job.jobId));
  }

  public GetStatusClass(status: string): string {
    switch (status) {
      case 'Active': return 'status-active';
      case 'Paused': return 'status-paused';
      case 'Disabled': return 'status-disabled';
      case 'Pending': return 'status-pending';
      case 'Expired': return 'status-expired';
      default: return '';
    }
  }

  public GetSuccessRateColor(rate: number): string {
    if (rate >= 0.9) return '#10b981';
    if (rate >= 0.7) return '#f59e0b';
    return '#ef4444';
  }

  public GetTypeIcon(typeName: string): string {
    const lower = typeName.toLowerCase();
    if (lower.includes('agent')) return 'fa-solid fa-robot';
    if (lower.includes('action')) return 'fa-solid fa-bolt';
    return 'fa-solid fa-gear';
  }

  public FormatDate(date: Date | undefined): string {
    if (!date) return '-';
    return date.toLocaleString(undefined, {
      month: 'numeric', day: 'numeric', year: '2-digit',
      hour: 'numeric', minute: '2-digit', hour12: true
    });
  }

  public FormatPercentage(value: number): string {
    return `${(value * 100).toFixed(1)}%`;
  }

  private applyFilters(): void {
    let filtered = [...this.Jobs];

    if (this.SearchTerm) {
      const term = this.SearchTerm.toLowerCase();
      filtered = filtered.filter(j =>
        j.jobName.toLowerCase().includes(term) ||
        j.jobType.toLowerCase().includes(term) ||
        (j.description && j.description.toLowerCase().includes(term))
      );
    }

    if (this.StatusFilter) {
      filtered = filtered.filter(j => j.status === this.StatusFilter);
    }

    if (this.TypeFilter) {
      filtered = filtered.filter(j => j.jobType === this.TypeFilter);
    }

    this.FilteredJobs = filtered;
  }

  private updateTypeOptions(): void {
    const types = new Set(this.Jobs.map(j => j.jobType));
    this.TypeOptions = ['', ...Array.from(types).sort()];
  }

  private emitState(): void {
    this.StateChange.emit({
      searchTerm: this.SearchTerm,
      statusFilter: this.StatusFilter,
      typeFilter: this.TypeFilter
    });
    this.settingsPersistSubject.next();
  }
}
