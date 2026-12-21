/**
 * Thin `@Injectable()` Angular service wrapping `@memberjunction/dashboards-core/golden-layout-dom`'s
 * framework-agnostic {@link GoldenLayoutDomHost}.
 */

import { Injectable } from '@angular/core';
import type { BehaviorSubject, Subject } from 'rxjs';
import type { LayoutConfig, ResolvedLayoutConfig } from 'golden-layout';
import {
    DASHBOARD_STACK_HEADER_HEIGHT as CORE_DASHBOARD_STACK_HEADER_HEIGHT,
    DASHBOARD_TAB_CONTROL_OFFSET as CORE_DASHBOARD_TAB_CONTROL_OFFSET,
    GoldenLayoutDomHost,
    type LayoutLocation as CoreLayoutLocation,
    type PanelComponentFactory as CorePanelComponentFactory,
    type StackAction as CoreStackAction,
    type StackActionEvent as CoreStackActionEvent,
} from '@memberjunction/dashboards-core/golden-layout-dom';
import type { DashboardPanel, LayoutChangedEvent } from '../models/dashboard-types';

export type LayoutLocation = CoreLayoutLocation;
export type PanelComponentFactory = CorePanelComponentFactory;
export type StackAction = CoreStackAction;
export type StackActionEvent = CoreStackActionEvent;

export const DASHBOARD_STACK_HEADER_HEIGHT = CORE_DASHBOARD_STACK_HEADER_HEIGHT;
export const DASHBOARD_TAB_CONTROL_OFFSET = CORE_DASHBOARD_TAB_CONTROL_OFFSET;

@Injectable()
export class GoldenLayoutWrapperService {
    private readonly host = new GoldenLayoutDomHost();

    public get OnLayoutChanged(): Subject<LayoutChangedEvent> {
        return this.host.OnLayoutChanged as unknown as Subject<LayoutChangedEvent>;
    }
    public set OnLayoutChanged(value: Subject<LayoutChangedEvent>) {
        this.host.OnLayoutChanged = value as unknown as typeof this.host.OnLayoutChanged;
    }

    /** @deprecated Use {@link OnLayoutChanged}. */
    public get onLayoutChanged(): Subject<LayoutChangedEvent> {
        return this.OnLayoutChanged;
    }
    /** @deprecated Use {@link OnLayoutChanged}. */
    public set onLayoutChanged(value: Subject<LayoutChangedEvent>) {
        this.OnLayoutChanged = value;
    }

    public get OnPanelClosed(): Subject<string> {
        return this.host.OnPanelClosed;
    }
    public set OnPanelClosed(value: Subject<string>) {
        this.host.OnPanelClosed = value;
    }

    /** @deprecated Use {@link OnPanelClosed}. */
    public get onPanelClosed(): Subject<string> {
        return this.OnPanelClosed;
    }
    /** @deprecated Use {@link OnPanelClosed}. */
    public set onPanelClosed(value: Subject<string>) {
        this.OnPanelClosed = value;
    }

    public get OnPanelMaximized(): Subject<{ panelId: string; maximized: boolean }> {
        return this.host.OnPanelMaximized;
    }
    public set OnPanelMaximized(value: Subject<{ panelId: string; maximized: boolean }>) {
        this.host.OnPanelMaximized = value;
    }

    /** @deprecated Use {@link OnPanelMaximized}. */
    public get onPanelMaximized(): Subject<{ panelId: string; maximized: boolean }> {
        return this.OnPanelMaximized;
    }
    /** @deprecated Use {@link OnPanelMaximized}. */
    public set onPanelMaximized(value: Subject<{ panelId: string; maximized: boolean }>) {
        this.OnPanelMaximized = value;
    }

    public get OnPanelSelected(): Subject<string> {
        return this.host.OnPanelSelected;
    }
    public set OnPanelSelected(value: Subject<string>) {
        this.host.OnPanelSelected = value;
    }

    /** @deprecated Use {@link OnPanelSelected}. */
    public get onPanelSelected(): Subject<string> {
        return this.OnPanelSelected;
    }
    /** @deprecated Use {@link OnPanelSelected}. */
    public set onPanelSelected(value: Subject<string>) {
        this.OnPanelSelected = value;
    }

    public get OnStackAction(): Subject<StackActionEvent> {
        return this.host.OnStackAction;
    }
    public set OnStackAction(value: Subject<StackActionEvent>) {
        this.host.OnStackAction = value;
    }

    public get Panels$(): BehaviorSubject<string[]> {
        return this.host.Panels$;
    }
    public set Panels$(value: BehaviorSubject<string[]>) {
        this.host.Panels$ = value;
    }

    /** @deprecated Use {@link Panels$}. */
    public get panels$(): BehaviorSubject<string[]> {
        return this.Panels$;
    }
    /** @deprecated Use {@link Panels$}. */
    public set panels$(value: BehaviorSubject<string[]>) {
        this.Panels$ = value;
    }

    public get IsEditing(): boolean {
        return this.host.IsEditing;
    }

    /** @deprecated Use {@link IsEditing}. */
    public get isEditing(): boolean {
        return this.IsEditing;
    }

    public Initialize(
        container: HTMLElement,
        savedLayout: ResolvedLayoutConfig | LayoutConfig | null,
        componentFactory: PanelComponentFactory,
        isEditing = false,
    ): void {
        this.host.Initialize(container, savedLayout, componentFactory, isEditing);
    }

    /** @deprecated Use {@link Initialize}. */
    public initialize(
        container: HTMLElement,
        savedLayout: ResolvedLayoutConfig | LayoutConfig | null,
        componentFactory: PanelComponentFactory,
        isEditing = false,
    ): void {
        this.Initialize(container, savedLayout, componentFactory, isEditing);
    }

    public UpdateSize(): void {
        this.host.UpdateSize();
    }

    /** @deprecated Use {@link UpdateSize}. */
    public updateSize(): void {
        this.UpdateSize();
    }

    public IsInitialized(): boolean {
        return this.host.IsInitialized();
    }

    /** @deprecated Use {@link IsInitialized}. */
    public isInitialized(): boolean {
        return this.IsInitialized();
    }

    public Destroy(): void {
        this.host.Destroy();
    }

    /** @deprecated Use {@link Destroy}. */
    public destroy(): void {
        this.Destroy();
    }

    public AddPanel(panel: DashboardPanel, location?: LayoutLocation): void {
        this.host.AddPanel(panel, location);
    }

    /** @deprecated Use {@link AddPanel}. */
    public addPanel(panel: DashboardPanel, location?: LayoutLocation): void {
        this.AddPanel(panel, location);
    }

    public RemovePanel(panelId: string): void {
        this.host.RemovePanel(panelId);
    }

    /** @deprecated Use {@link RemovePanel}. */
    public removePanel(panelId: string): void {
        this.RemovePanel(panelId);
    }

    public SplitHorizontal(panelId: string, newPanel: DashboardPanel): void {
        this.host.SplitHorizontal(panelId, newPanel);
    }

    /** @deprecated Use {@link SplitHorizontal}. */
    public splitHorizontal(panelId: string, newPanel: DashboardPanel): void {
        this.SplitHorizontal(panelId, newPanel);
    }

    public SplitVertical(panelId: string, newPanel: DashboardPanel): void {
        this.host.SplitVertical(panelId, newPanel);
    }

    /** @deprecated Use {@link SplitVertical}. */
    public splitVertical(panelId: string, newPanel: DashboardPanel): void {
        this.SplitVertical(panelId, newPanel);
    }

    public AddToStack(panelId: string, newPanel: DashboardPanel): void {
        this.host.AddToStack(panelId, newPanel);
    }

    /** @deprecated Use {@link AddToStack}. */
    public addToStack(panelId: string, newPanel: DashboardPanel): void {
        this.AddToStack(panelId, newPanel);
    }

    public MaximizePanel(panelId: string): void {
        this.host.MaximizePanel(panelId);
    }

    /** @deprecated Use {@link MaximizePanel}. */
    public maximizePanel(panelId: string): void {
        this.MaximizePanel(panelId);
    }

    public RestorePanel(panelId: string): void {
        this.host.RestorePanel(panelId);
    }

    /** @deprecated Use {@link RestorePanel}. */
    public restorePanel(panelId: string): void {
        this.RestorePanel(panelId);
    }

    public FocusPanel(panelId: string): void {
        this.host.FocusPanel(panelId);
    }

    /** @deprecated Use {@link FocusPanel}. */
    public focusPanel(panelId: string): void {
        this.FocusPanel(panelId);
    }

    public GetLayoutConfig(): ResolvedLayoutConfig | null {
        return this.host.GetLayoutConfig();
    }

    /** @deprecated Use {@link GetLayoutConfig}. */
    public getLayoutConfig(): ResolvedLayoutConfig | null {
        return this.GetLayoutConfig();
    }

    public GetPanelContainer(panelId: string): HTMLElement | null {
        return this.host.GetPanelContainer(panelId);
    }

    /** @deprecated Use {@link GetPanelContainer}. */
    public getPanelContainer(panelId: string): HTMLElement | null {
        return this.GetPanelContainer(panelId);
    }

    public GetPanelIds(): string[] {
        return this.host.GetPanelIds();
    }

    /** @deprecated Use {@link GetPanelIds}. */
    public getPanelIds(): string[] {
        return this.GetPanelIds();
    }

    public SetEditingMode(isEditing: boolean): void {
        this.host.SetEditingMode(isEditing);
    }

    /** @deprecated Use {@link SetEditingMode}. */
    public setEditingMode(isEditing: boolean): void {
        this.SetEditingMode(isEditing);
    }
}
