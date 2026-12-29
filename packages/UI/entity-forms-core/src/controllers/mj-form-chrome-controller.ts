import { RunView, type RunViewParams } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  AfterLayoutResolvedFormEventArgs,
  AfterSectionActivatedFormEventArgs,
  BeforeLayoutResolveFormEventArgs,
  BeforeSectionActivateFormEventArgs,
  ClassifySectionByCount,
  FilterSectionsBySearch,
  IsFormSectionVisible,
  ResolveChromeLayoutMode,
  ResolveFormShowRelatedEntities,
  type EmptySectionPlacement,
  type FormChromeLayoutMode,
  type FormRelatedSectionSchema,
  type FormSectionSchema,
} from '@memberjunction/forms-core';
import { BuildRelatedSectionViewParams } from '../schema/mj-form-schema-adapter.js';
import type { MJFormController } from './mj-form-controller.js';

export interface MJFormChromeSnapshot {
  LayoutMode: FormChromeLayoutMode;
  ActiveSectionKey: string;
  SearchQuery: string;
  ExpandedSections: Readonly<Record<string, boolean>>;
  SectionCounts: Readonly<Record<string, number>>;
  VisibleFieldSections: readonly FormSectionSchema[];
  VisibleRelatedSections: readonly FormRelatedSectionSchema[];
  MoreRelatedSections: readonly FormRelatedSectionSchema[];
  ShowSystemSection: boolean;
  ShowEmptyFields: boolean;
  CountsLoading: boolean;
  Revision: number;
}

export interface MJFormChromeOptions {
  PreferredLayoutMode?: FormChromeLayoutMode | 'auto';
  IsNarrowViewport?: boolean;
  PersistPreferences?: boolean;
}

const CHROME_SETTING_PREFIX = 'mj.formChrome.';

/**
 * Headless L2 chrome controller managing accordion vs left-nav mode, section collapse state,
 * search filtering, batched `RunViews` `count_only` prefetching, and `UserInfoEngine` preferences.
 * Lazily subscribes to `formController` on first `Subscribe()` (StrictMode/Concurrent safe).
 */
export class MJFormChromeController {
  private readonly formController: MJFormController;
  private readonly persistPreferences: boolean;
  private readonly listeners = new Set<() => void>();

  private preferredMode: FormChromeLayoutMode | 'auto';
  private isNarrowViewport: boolean;
  private activeSectionKey = '';
  private searchQuery = '';
  private expandedSections: Record<string, boolean> = {};
  private sectionCounts: Record<string, number> = {};
  private showEmptyFields = true;
  private countsLoading = false;
  private revision = 0;
  private countGeneration = 0;
  private snapshotCache: MJFormChromeSnapshot | null = null;
  private unsubscribeForm: (() => void) | null = null;
  private lastSchemaEntity = '';
  private lastRecordId = '';

  public OnBeforeLayoutResolve?: (args: BeforeLayoutResolveFormEventArgs) => void;
  public OnAfterLayoutResolved?: (args: AfterLayoutResolvedFormEventArgs) => void;
  public OnBeforeSectionActivate?: (args: BeforeSectionActivateFormEventArgs) => void;
  public OnAfterSectionActivated?: (args: AfterSectionActivatedFormEventArgs) => void;

  constructor(formController: MJFormController, options: MJFormChromeOptions = {}) {
    this.formController = formController;
    this.preferredMode = options.PreferredLayoutMode ?? 'auto';
    this.isNarrowViewport = options.IsNarrowViewport === true;
    this.persistPreferences = options.PersistPreferences !== false;
  }

  public Subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.unsubscribeForm) {
      this.syncFromFormSnapshot();
      this.unsubscribeForm = this.formController.Subscribe(() => {
        this.syncFromFormSnapshot();
        this.emitChange();
      });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detachFormSubscription();
      }
    };
  }

  public GetSnapshot(): MJFormChromeSnapshot {
    this.syncFromFormSnapshot();
    if (this.snapshotCache) {
      return this.snapshotCache;
    }

    const formSnap = this.formController.GetSnapshot();
    const schema = formSnap.Schema;
    const config = formSnap.Config;

    const allFieldSections = schema
      ? schema.Sections.filter(
          (sec) =>
            sec.Fields.some((f) => !f.ClaimedByContribution) &&
            IsFormSectionVisible(sec.Key, false, {
              ShowRelatedEntities: config.ShowRelatedEntities,
              VisibleSectionKeys: config.VisibleSectionKeys,
              HiddenSectionKeys: config.HiddenSectionKeys,
            }),
        )
      : [];

    const visibleFieldSections = FilterSectionsBySearch(allFieldSections, this.searchQuery);

    const allRelated = schema
      ? schema.RelatedSections.filter((rel) =>
          IsFormSectionVisible(rel.SectionKey, true, {
            ShowRelatedEntities: config.ShowRelatedEntities,
            VisibleSectionKeys: config.VisibleSectionKeys,
            HiddenSectionKeys: config.HiddenSectionKeys,
          }),
        )
      : [];

    const trimmedQuery = this.searchQuery.trim().toLowerCase();
    const matchingRelated =
      trimmedQuery.length === 0
        ? allRelated
        : allRelated.filter(
            (rel) =>
              rel.RelatedEntityDisplayName.toLowerCase().includes(trimmedQuery) ||
              rel.RelatedEntityName.toLowerCase().includes(trimmedQuery),
          );

    const visibleRelatedSections: FormRelatedSectionSchema[] = [];
    const moreRelatedSections: FormRelatedSectionSchema[] = [];

    for (const rel of matchingRelated) {
      const count = this.sectionCounts[rel.SectionKey];
      const placement: EmptySectionPlacement = ClassifySectionByCount(count, rel.WhenEmpty);
      if (placement === 'visible') {
        visibleRelatedSections.push(rel);
      } else if (placement === 'more') {
        moreRelatedSections.push(rel);
      }
    }

    const showSystemSection = Boolean(
      schema?.SystemSection &&
        IsFormSectionVisible(schema.SystemSection.Key, false, {
          ShowRelatedEntities: config.ShowRelatedEntities,
          VisibleSectionKeys: config.VisibleSectionKeys,
          HiddenSectionKeys: config.HiddenSectionKeys,
        }),
    );

    const totalSections =
      visibleFieldSections.length +
      visibleRelatedSections.length +
      (showSystemSection ? 1 : 0);

    const layoutMode = ResolveChromeLayoutMode({
      PreferredMode: this.preferredMode,
      SectionCount: totalSections,
      IsNarrowViewport: this.isNarrowViewport,
    });

    // Ensure ActiveSectionKey always points to a currently visible section
    const visibleKeys = new Set<string>([
      ...visibleFieldSections.map((s) => s.Key),
      ...visibleRelatedSections.map((r) => r.SectionKey),
      ...(showSystemSection && schema?.SystemSection ? [schema.SystemSection.Key] : []),
    ]);
    const effectiveActiveKey = visibleKeys.has(this.activeSectionKey)
      ? this.activeSectionKey
      : visibleFieldSections[0]?.Key ??
        visibleRelatedSections[0]?.SectionKey ??
        (showSystemSection && schema?.SystemSection ? schema.SystemSection.Key : '');

    this.snapshotCache = {
      LayoutMode: layoutMode,
      ActiveSectionKey: effectiveActiveKey,
      SearchQuery: this.searchQuery,
      ExpandedSections: { ...this.expandedSections },
      SectionCounts: { ...this.sectionCounts },
      VisibleFieldSections: visibleFieldSections,
      VisibleRelatedSections: visibleRelatedSections,
      MoreRelatedSections: moreRelatedSections,
      ShowSystemSection: showSystemSection,
      ShowEmptyFields: this.showEmptyFields,
      CountsLoading: this.countsLoading,
      Revision: this.revision,
    };

    return this.snapshotCache;
  }

  /** Sets layout mode (`accordion`, `left-nav`, or `auto`), firing cancellable layout events. */
  public SetLayoutMode(mode: FormChromeLayoutMode | 'auto'): boolean {
    const snap = this.GetSnapshot();
    const totalSections =
      snap.VisibleFieldSections.length +
      snap.VisibleRelatedSections.length +
      (snap.ShowSystemSection ? 1 : 0);

    const targetMode: FormChromeLayoutMode =
      mode === 'auto'
        ? ResolveChromeLayoutMode({
            PreferredMode: 'auto',
            SectionCount: totalSections,
            IsNarrowViewport: this.isNarrowViewport,
          })
        : mode;

    const beforeArgs = new BeforeLayoutResolveFormEventArgs(targetMode);
    this.OnBeforeLayoutResolve?.(beforeArgs);
    if (beforeArgs.Cancel) return false;

    this.preferredMode = mode;
    this.persistChromePreference();
    this.emitChange();
    this.OnAfterLayoutResolved?.(new AfterLayoutResolvedFormEventArgs(targetMode));
    return true;
  }

  /** Activates a section in left-nav mode (cancellable dirty-guard hook). */
  public ActivateSection(sectionKey: string): boolean {
    const beforeArgs = new BeforeSectionActivateFormEventArgs(sectionKey);
    this.OnBeforeSectionActivate?.(beforeArgs);
    if (beforeArgs.Cancel) return false;

    this.activeSectionKey = sectionKey;
    this.expandedSections[sectionKey] = true;
    this.emitChange();
    this.OnAfterSectionActivated?.(new AfterSectionActivatedFormEventArgs(sectionKey));
    return true;
  }

  /** Toggles section expanded/collapsed state in accordion mode. */
  public ToggleSection(sectionKey: string): void {
    const current = this.expandedSections[sectionKey] ?? true;
    this.expandedSections[sectionKey] = !current;
    this.emitChange();
  }

  /** Expands or collapses all sections at once. */
  public SetAllSectionsExpanded(expanded: boolean): void {
    const snap = this.GetSnapshot();
    for (const sec of snap.VisibleFieldSections) {
      this.expandedSections[sec.Key] = expanded;
    }
    for (const rel of snap.VisibleRelatedSections) {
      this.expandedSections[rel.SectionKey] = expanded;
    }
    if (snap.ShowSystemSection) {
      this.expandedSections['systemMetadata'] = expanded;
    }
    this.emitChange();
  }

  public SetSearchQuery(query: string): void {
    this.searchQuery = query;
    this.emitChange();
  }

  public SetShowEmptyFields(show: boolean): void {
    this.showEmptyFields = show;
    this.emitChange();
  }

  public SetNarrowViewport(isNarrow: boolean): void {
    if (this.isNarrowViewport === isNarrow) return;
    this.isNarrowViewport = isNarrow;
    this.emitChange();
  }

  /**
   * Prefetches row counts for visible related sections in a single `RunViews` `count_only` batch,
   * respecting `ShowRelatedEntities`, `EntityKeyField`, M:N `JoinView`, and generation guards.
   */
  public async PrefetchRelatedCounts(): Promise<Readonly<Record<string, number>>> {
    const formSnap = this.formController.GetSnapshot();
    if (
      !formSnap.Record ||
      !formSnap.Record.IsSaved ||
      !formSnap.Schema ||
      !ResolveFormShowRelatedEntities(formSnap.Config)
    ) {
      return {};
    }

    const queryPairs: Array<{ SectionKey: string; Params: RunViewParams }> = [];
    for (const rel of formSnap.Schema.RelatedSections) {
      if (!rel.ShowCount && rel.WhenEmpty === 'show') continue;
      if (
        !IsFormSectionVisible(rel.SectionKey, true, {
          ShowRelatedEntities: formSnap.Config.ShowRelatedEntities,
          VisibleSectionKeys: formSnap.Config.VisibleSectionKeys,
          HiddenSectionKeys: formSnap.Config.HiddenSectionKeys,
        })
      ) {
        continue;
      }
      const baseParams = BuildRelatedSectionViewParams(rel, formSnap.Record, this.formController.Provider);
      if (!baseParams) continue;
      queryPairs.push({
        SectionKey: rel.SectionKey,
        Params: {
          ...baseParams,
          ResultType: 'count_only',
        },
      });
    }

    if (queryPairs.length === 0) {
      return {};
    }

    const gen = ++this.countGeneration;
    this.countsLoading = true;
    this.emitChange();

    try {
      const rv = RunView.FromMetadataProvider(this.formController.Provider);
      const results = await rv.RunViews(
        queryPairs.map((q) => q.Params),
        this.formController.ContextUser ?? undefined,
      );
      if (gen !== this.countGeneration) return {};

      const nextCounts: Record<string, number> = {};
      for (let i = 0; i < queryPairs.length; i++) {
        const pair = queryPairs[i];
        const res = results[i];
        if (pair && res && res.Success) {
          nextCounts[pair.SectionKey] = res.TotalRowCount ?? 0;
        }
      }

      this.sectionCounts = nextCounts;
      this.countsLoading = false;
      this.emitChange();
      return nextCounts;
    } catch {
      if (gen !== this.countGeneration) return {};
      this.countsLoading = false;
      this.emitChange();
      return this.sectionCounts;
    }
  }

  public Destroy(): void {
    this.countGeneration++;
    this.detachFormSubscription();
    this.listeners.clear();
  }

  private detachFormSubscription(): void {
    if (this.unsubscribeForm) {
      this.unsubscribeForm();
      this.unsubscribeForm = null;
    }
  }

  private syncFromFormSnapshot(): void {
    const snap = this.formController.GetSnapshot();
    if (!snap.Schema) return;

    if (snap.EntityName !== this.lastSchemaEntity || snap.RecordId !== this.lastRecordId) {
      const entityChanged = snap.EntityName !== this.lastSchemaEntity;
      this.lastSchemaEntity = snap.EntityName;
      this.lastRecordId = snap.RecordId;
      // Clear stale counts from previous record & cancel in-flight count fetches
      this.countGeneration++;
      this.sectionCounts = {};
      this.countsLoading = false;
      this.snapshotCache = null;

      if (entityChanged) {
        this.expandedSections = {};
        for (const sec of snap.Schema.Sections) {
          this.expandedSections[sec.Key] = sec.DefaultExpanded;
        }
        if (snap.Schema.SystemSection) {
          this.expandedSections[snap.Schema.SystemSection.Key] = snap.Schema.SystemSection.DefaultExpanded;
        }
        this.activeSectionKey = snap.Schema.Sections[0]?.Key ?? '';
        this.loadChromePreference(snap.EntityName);
      }
    }
  }

  private loadChromePreference(entityName: string): void {
    if (!this.persistPreferences || !entityName) return;
    try {
      const engine = UserInfoEngine.Instance;
      const raw = engine.GetSetting(`${CHROME_SETTING_PREFIX}${entityName}`);
      if (raw === 'accordion' || raw === 'left-nav' || raw === 'auto') {
        this.preferredMode = raw;
      }
    } catch {
      // UserInfoEngine may not be configured in isolated unit tests
    }
  }

  private persistChromePreference(): void {
    if (!this.persistPreferences || !this.lastSchemaEntity) return;
    try {
      const engine = UserInfoEngine.Instance;
      void engine.SetSetting(`${CHROME_SETTING_PREFIX}${this.lastSchemaEntity}`, this.preferredMode);
    } catch {
      // Ignore when UserInfoEngine is not initialized
    }
  }

  private emitChange(): void {
    this.revision++;
    this.snapshotCache = null;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
