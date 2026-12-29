import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass, RegisterClassEx } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPolicy, FormChromeContext, FormChromeSpec } from '@memberjunction/ng-base-forms';
import { MJSplitTestFormComponent } from '../../generated/Entities/MJSplitTest/mjsplittest.form.component';

/** Lead-panel section key (also targeted by {@link MJSplitTestFormPolicy}). */
const TEST_ANALYTICS_SECTION = 'testAnalytics';

/**
 * Custom form for `MJ: Split Tests` (priority 100). Leads with "Analytics & Results" — the reusable
 * `<mj-split-test-analytics>` widget from `@memberjunction/ng-pages` in `AutoLoad` mode, which loads
 * the test's variants, goals, snapshots, assignments and engagement events through `ProviderToUse`
 * and renders KPIs, the variants table, both charts and guardrails for any number of arms. Unsaved
 * tests show an empty state. The Details fields, every related grid and the panel slots are kept
 * exactly as generated. After a save or a refresh from the database the analytics reload (via the
 * widget's `RefreshToken`) — except the first save of a new test, where the widget mounts and loads
 * on its own.
 */
@RegisterClass(BaseFormComponent, 'MJ: Split Tests', 100)
@Component({
    standalone: false,
    selector: 'mj-split-test-form-extended',
    templateUrl: './split-test-form.component.html',
    styleUrls: ['./split-test-form.component.css'],
})
export class MJSplitTestFormComponentExtended extends MJSplitTestFormComponent implements OnInit, OnDestroy {
    public override record!: MJSplitTestEntity;

    /** Bound to `<mj-split-test-analytics [RefreshToken]>`; bumped to force a fresh analytics load. */
    public AnalyticsRefreshToken = 0;

    private readonly recordEventSubs = new Subscription();
    /** Whether the analytics widget was already mounted (record saved) at the last save/refresh. */
    private analyticsMounted = false;
    private destroyed = false;

    override async ngOnInit(): Promise<void> {
        this.recordEventSubs.add(this.RecordSaved.subscribe(() => this.onRecordPersisted()));
        this.recordEventSubs.add(this.RecordRefreshed.subscribe(() => this.onRecordPersisted()));
        await super.ngOnInit();
        if (this.destroyed) return;
        this.analyticsMounted = !!this.record?.IsSaved;
        this.initSections([
            { sectionKey: TEST_ANALYTICS_SECTION, sectionName: 'Analytics & Results', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false },
            { sectionKey: 'mJSplitTestVariants', sectionName: 'Split Test Variants', isExpanded: false },
            { sectionKey: 'mJSplitTestGoals', sectionName: 'Split Test Goals', isExpanded: false },
            { sectionKey: 'mJSplitTestSnapshots', sectionName: 'Split Test Snapshots', isExpanded: false },
            { sectionKey: 'mJSplitTestAssignments', sectionName: 'Split Test Assignments', isExpanded: false },
            { sectionKey: 'mJEngagementEvents', sectionName: 'Engagement Events', isExpanded: false },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Run Observations', isExpanded: false },
        ]);
    }

    override ngOnDestroy(): void {
        this.destroyed = true;
        this.recordEventSubs.unsubscribe();
        super.ngOnDestroy();
    }

    /**
     * Reloads the analytics after a save / refresh. The first save of a new test only mounts the
     * widget (`@if (record.IsSaved)`), which loads by itself — bumping the token too would be redundant.
     */
    private onRecordPersisted(): void {
        if (this.destroyed) return;
        if (!this.analyticsMounted) {
            this.analyticsMounted = !!this.record?.IsSaved;
            return;
        }
        this.AnalyticsRefreshToken++;
        this.cdr.markForCheck();
    }
}

/** Places the Analytics & Results panel as the lead group, ahead of Details, on the left-nav rail. */
@RegisterClassEx(BaseFormPolicy, { key: 'MJ: Split Tests', metadata: { entity: 'MJ: Split Tests' } })
export class MJSplitTestFormPolicy extends BaseFormPolicy {
    public override DecorateChrome(spec: FormChromeSpec, _ctx: FormChromeContext): FormChromeSpec {
        const analytics = spec.Groups.find((g) => g.Key === TEST_ANALYTICS_SECTION);
        if (!analytics) return spec;
        analytics.IsLead = true;
        return { ...spec, Groups: [analytics, ...spec.Groups.filter((g) => g.Key !== TEST_ANALYTICS_SECTION)] };
    }
}

/** Tree-shaking guard so the override and policy register with the ClassFactory. */
export function LoadMJSplitTestFormComponentExtended(): void {
    void MJSplitTestFormComponentExtended;
    void MJSplitTestFormPolicy;
}
