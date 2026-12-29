import { Component, Input, Output, EventEmitter, HostListener } from '@angular/core';
import { MJTaskEntity, MJTaskDependencyEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
  MjGanttChartComponent,
  type GanttColumnDef,
  type GanttItemClickedEvent,
  type GanttItemData,
  type GanttLinkData,
  type GanttStatusTone,
} from '@memberjunction/ng-gantt';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { TaskDetailPanelComponent } from './task-detail-panel.component';

const TASK_GANTT_COLUMNS: GanttColumnDef[] = [
  { Name: 'text', Label: 'Task', Kind: 'tree', Tree: true, Width: 230 },
  { Name: 'status', Label: 'Status', Kind: 'status', Align: 'center', Width: 100 },
  { Name: 'assignee', Label: 'Owner', Kind: 'assignee', Width: 120 },
  { Name: 'progress', Label: '%', Kind: 'progress', Align: 'center', Width: 84 },
];

const MS_PER_DAY = 86_400_000; // Time invariant: milliseconds per calendar day
const MIN_DETAIL_PANEL_WIDTH_PX = 300; // Minimum readable task detail drawer width
const MAX_DETAIL_PANEL_WIDTH_PX = 600; // Maximum task detail drawer width preserving Gantt visibility

/**
 * Gantt chart view for MJ Tasks powered by the pure MJ L1A `@memberjunction/ng-gantt` component.
 */
@Component({
  selector: 'mj-gantt-task-viewer',
  standalone: true,
  imports: [MjGanttChartComponent, TaskDetailPanelComponent, SharedGenericModule],
  template: `
    <div class="gantt-task-viewer">
      @if (!Tasks || Tasks.length === 0) {
        <div class="no-tasks">
          <i class="fa-solid fa-chart-gantt"></i>
          <p>No tasks to display in Gantt view</p>
        </div>
      } @else {
        <div class="gantt-layout">
          <div class="gantt-container">
            <mj-gantt-chart
              [Items]="GanttItems"
              [Links]="GanttLinks"
              [Columns]="GanttColumns"
              [ReadOnly]="true"
              [ShowToolbar]="true"
              [ShowProgress]="true"
              [ShowCriticalPath]="true"
              [ShowDependencies]="true"
              [ShowBaselines]="false"
              [Height]="'100%'"
              (ItemClicked)="OnGanttItemClicked($event)">
            </mj-gantt-chart>
          </div>
          @if (SelectedTask) {
            <div class="gantt-resizer" (mousedown)="StartResize($event)"></div>
            <div class="task-detail-panel" [style.width.px]="DetailPanelWidth">
              <mj-task-detail-panel
                [task]="SelectedTask"
                [agentRunId]="GetAgentRunId(SelectedTask)"
                (closePanel)="CloseDetailPanel()"
                (openEntityRecord)="OnOpenEntityRecord($event)">
              </mj-task-detail-panel>
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    .gantt-task-viewer {
      height: 100%;
      background: var(--mj-bg-surface);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .gantt-layout {
      display: flex;
      height: 600px;
      flex: 1;
      min-height: 0;
      position: relative;
    }

    .gantt-container {
      flex: 1;
      min-width: 400px;
      height: 100%;
      position: relative;
      display: flex;
      flex-direction: column;
    }

    .gantt-resizer {
      width: 4px;
      background: var(--mj-border-default);
      cursor: col-resize;
      flex-shrink: 0;
      transition: background 0.2s;
    }

    .gantt-resizer:hover {
      background: var(--mj-brand-primary);
    }

    .task-detail-panel {
      min-width: 300px;
      max-width: 600px;
      height: 100%;
      border-left: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }

    .no-tasks {
      text-align: center;
      padding: 80px 20px;
      color: var(--mj-text-disabled);
    }

    .no-tasks i {
      font-size: 64px;
      opacity: 0.3;
      margin-bottom: 16px;
    }

    .no-tasks p {
      margin: 0;
      font-size: 14px;
    }
  `],
})
export class GanttTaskViewerComponent {
  private _tasks: MJTaskEntity[] = [];
  private _taskDependencies: MJTaskDependencyEntity[] = [];

  @Input()
  set Tasks(value: MJTaskEntity[]) {
    this._tasks = value ?? [];
    this.rebuildGanttData();
  }
  get Tasks(): MJTaskEntity[] {
    return this._tasks;
  }

  /** @deprecated Use {@link Tasks}. */
  @Input()
  set tasks(value: MJTaskEntity[]) {
    this.Tasks = value;
  }
  /** @deprecated Use {@link Tasks}. */
  get tasks(): MJTaskEntity[] {
    return this.Tasks;
  }

  @Input()
  set TaskDependencies(value: MJTaskDependencyEntity[]) {
    this._taskDependencies = value ?? [];
    this.rebuildGanttData();
  }
  get TaskDependencies(): MJTaskDependencyEntity[] {
    return this._taskDependencies;
  }

  /** @deprecated Use {@link TaskDependencies}. */
  @Input()
  set taskDependencies(value: MJTaskDependencyEntity[]) {
    this.TaskDependencies = value;
  }
  /** @deprecated Use {@link TaskDependencies}. */
  get taskDependencies(): MJTaskDependencyEntity[] {
    return this.TaskDependencies;
  }

  @Input() AgentRunMap?: Map<string, string>;

  /** @deprecated Use {@link AgentRunMap}. */
  @Input()
  set agentRunMap(value: Map<string, string> | undefined) {
    this.AgentRunMap = value;
  }
  /** @deprecated Use {@link AgentRunMap}. */
  get agentRunMap(): Map<string, string> | undefined {
    return this.AgentRunMap;
  }

  @Output() TaskClicked = new EventEmitter<MJTaskEntity>();

  /** @deprecated Use {@link TaskClicked}. */
  @Output() taskClicked = this.TaskClicked;

  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; recordId: string }>();

  /** @deprecated Use {@link OpenEntityRecord}. */
  @Output() openEntityRecord = this.OpenEntityRecord;

  public SelectedTask: MJTaskEntity | null = null;

  /** @deprecated Use {@link SelectedTask}. */
  public get selectedTask(): MJTaskEntity | null {
    return this.SelectedTask;
  }
  /** @deprecated Use {@link SelectedTask}. */
  public set selectedTask(value: MJTaskEntity | null) {
    this.SelectedTask = value;
  }

  public DetailPanelWidth: number = 400;

  /** @deprecated Use {@link DetailPanelWidth}. */
  public get detailPanelWidth(): number {
    return this.DetailPanelWidth;
  }
  /** @deprecated Use {@link DetailPanelWidth}. */
  public set detailPanelWidth(value: number) {
    this.DetailPanelWidth = value;
  }

  public IsGanttLoading = false;
  public GanttItems: GanttItemData[] = [];
  public GanttLinks: GanttLinkData[] = [];
  public readonly GanttColumns: GanttColumnDef[] = TASK_GANTT_COLUMNS;

  private isResizing = false;
  private resizeStartX = 0;
  private resizeStartWidth = 0;

  public OnGanttItemClicked(event: GanttItemClickedEvent): void {
    const task = this._tasks.find((t) => UUIDsEqual(t.ID, event.Item.ID));
    if (!task) {
      return;
    }
    this.SelectedTask = task;
    this.TaskClicked.emit(task);
  }

  public GetAgentRunId(task: MJTaskEntity): string | null {
    return this.AgentRunMap?.get(task.ID) || null;
  }

  /** @deprecated Use {@link GetAgentRunId}. */
  public getAgentRunId(task: MJTaskEntity): string | null {
    return this.GetAgentRunId(task);
  }

  public CloseDetailPanel(): void {
    this.SelectedTask = null;
  }

  /** @deprecated Use {@link CloseDetailPanel}. */
  public closeDetailPanel(): void {
    this.CloseDetailPanel();
  }

  public OnOpenEntityRecord(event: { entityName: string; recordId: string }): void {
    this.OpenEntityRecord.emit(event);
  }

  /** @deprecated Use {@link OnOpenEntityRecord}. */
  public onOpenEntityRecord(event: { entityName: string; recordId: string }): void {
    this.OnOpenEntityRecord(event);
  }

  public StartResize(event: MouseEvent): void {
    this.isResizing = true;
    this.resizeStartX = event.clientX;
    this.resizeStartWidth = this.DetailPanelWidth;
    event.preventDefault();
  }

  /** @deprecated Use {@link StartResize}. */
  public startResize(event: MouseEvent): void {
    this.StartResize(event);
  }

  @HostListener('document:mousemove', ['$event'])
  public HandleResize(event: MouseEvent): void {
    if (!this.isResizing) {
      return;
    }
    const delta = this.resizeStartX - event.clientX;
    this.DetailPanelWidth = Math.max(
      MIN_DETAIL_PANEL_WIDTH_PX,
      Math.min(MAX_DETAIL_PANEL_WIDTH_PX, this.resizeStartWidth + delta),
    );
  }

  @HostListener('document:mouseup')
  public StopResize(): void {
    this.isResizing = false;
  }

  private rebuildGanttData(): void {
    if (this._tasks.length === 0) {
      this.GanttItems = [];
      this.GanttLinks = [];
      this.SelectedTask = null;
      return;
    }

    const taskById = new Map<string, MJTaskEntity>();
    for (const task of this._tasks) {
      taskById.set(task.ID, task);
    }

    const depMap = new Map<string, string[]>();
    for (const dep of this._taskDependencies) {
      const list = depMap.get(dep.TaskID) ?? [];
      list.push(dep.DependsOnTaskID);
      depMap.set(dep.TaskID, list);
    }

    const startDates = this.computeTaskStartDates(taskById, depMap);
    this.GanttItems = this._tasks.map((task): GanttItemData => {
      const startDate = startDates.get(task.ID) ?? new Date();
      const duration = this.calculateDurationDays(task);
      const endDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + duration);
      const progress = task.Status === 'Complete' ? 100 : Math.max(0, Math.min(100, task.PercentComplete ?? 0));
      return {
        ID: task.ID,
        Name: task.Name || 'Untitled Task',
        StartDate: startDate,
        EndDate: endDate,
        Duration: duration,
        Progress: progress,
        ProgressScale: 'percent',
        ...(task.ParentID ? { ParentID: task.ParentID } : {}),
        Status: task.Status ?? null,
        StatusTone: this.resolveStatusTone(task.Status),
        Assignee: task.User ?? null,
        Type: 'task',
        ReadOnly: true,
        Open: true,
      };
    });

    this.GanttLinks = this._taskDependencies.map((dep, index): GanttLinkData => ({
      ID: dep.ID || `link_${index}`,
      SourceID: dep.DependsOnTaskID,
      TargetID: dep.TaskID,
      Type: 'FS',
    }));

    if (!this.SelectedTask) {
      const rootTask = this._tasks.find((t) => !t.ParentID) ?? this._tasks[0];
      if (rootTask) {
        this.SelectedTask = rootTask;
      }
    }
  }

  private computeTaskStartDates(
    taskById: ReadonlyMap<string, MJTaskEntity>,
    depMap: ReadonlyMap<string, string[]>,
  ): Map<string, Date> {
    const startDates = new Map<string, Date>();
    const baseDate = new Date();
    baseDate.setHours(0, 0, 0, 0);

    const resolveStart = (taskId: string, visited: Set<string>): Date => {
      if (visited.has(taskId)) {
        return new Date(baseDate);
      }
      const cached = startDates.get(taskId);
      if (cached) {
        return cached;
      }
      visited.add(taskId);

      const task = taskById.get(taskId);
      if (!task) {
        return new Date(baseDate);
      }
      const deps = depMap.get(taskId) ?? [];
      if (deps.length === 0) {
        const start = task.StartedAt ? new Date(task.StartedAt) : new Date(baseDate);
        start.setHours(0, 0, 0, 0);
        startDates.set(taskId, start);
        return start;
      }

      let latestEnd = new Date(baseDate);
      for (const depId of deps) {
        const depTask = taskById.get(depId);
        if (!depTask) continue;
        const depStart = resolveStart(depId, new Set(visited));
        const depEnd = new Date(
          depStart.getFullYear(),
          depStart.getMonth(),
          depStart.getDate() + this.calculateDurationDays(depTask),
        );
        if (depEnd > latestEnd) {
          latestEnd = depEnd;
        }
      }
      startDates.set(taskId, latestEnd);
      return latestEnd;
    };

    for (const task of this._tasks) {
      resolveStart(task.ID, new Set<string>());
    }
    return startDates;
  }

  private calculateDurationDays(task: MJTaskEntity): number {
    if (task.StartedAt && task.DueAt) {
      const startDate = new Date(task.StartedAt);
      const endDate = new Date(task.DueAt);
      return Math.max(1, Math.ceil((endDate.getTime() - startDate.getTime()) / MS_PER_DAY));
    }
    return 1;
  }

  private resolveStatusTone(status: string | null | undefined): GanttStatusTone {
    switch (status) {
      case 'Complete':
        return 'success';
      case 'Failed':
        return 'error';
      case 'Blocked':
        return 'warning';
      case 'In Progress':
        return 'info';
      default:
        return 'neutral';
    }
  }
}
