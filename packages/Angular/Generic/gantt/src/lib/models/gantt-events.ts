import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { GanttDependencyType } from '@memberjunction/display-core';
import type { GanttItemData, GanttLinkData, GanttExportFormat } from './gantt.models';

/** Fired synchronously before a task is rescheduled via drag or keyboard. */
export class BeforeTaskRescheduleEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly PreviousStartDate: Date,
        public readonly PreviousEndDate: Date,
        public NewStartDate: Date,
        public NewEndDate: Date,
        public readonly DeltaDays: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a task reschedule completes (not canceled). */
export class AfterTaskRescheduleEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly PreviousStartDate: Date,
        public readonly PreviousEndDate: Date,
        public readonly NewStartDate: Date,
        public readonly NewEndDate: Date,
        public readonly DeltaDays: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a task duration edge is resized via drag or keyboard. */
export class BeforeTaskResizeEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly Edge: 'start' | 'end',
        public readonly PreviousStartDate: Date,
        public readonly PreviousEndDate: Date,
        public NewStartDate: Date,
        public NewEndDate: Date,
        public readonly NewDuration: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a task resize completes (not canceled). */
export class AfterTaskResizeEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly Edge: 'start' | 'end',
        public readonly PreviousStartDate: Date,
        public readonly PreviousEndDate: Date,
        public readonly NewStartDate: Date,
        public readonly NewEndDate: Date,
        public readonly NewDuration: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a task's completion percentage changes. */
export class BeforeProgressChangeEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly PreviousProgressPct: number,
        public NewProgressPct: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a task's completion percentage changes. */
export class AfterProgressChangeEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly PreviousProgressPct: number,
        public readonly NewProgressPct: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a dependency link is created. */
export class BeforeLinkCreateEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly SourceID: string,
        public readonly TargetID: string,
        public Type: GanttDependencyType,
        public LagDays: number,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a dependency link is created. */
export class AfterLinkCreateEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Link: GanttLinkData,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a dependency link is deleted. */
export class BeforeLinkDeleteEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Link: GanttLinkData,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a dependency link is deleted. */
export class AfterLinkDeleteEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Link: GanttLinkData,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a task selection changes. */
export class BeforeTaskSelectEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData | null,
        public readonly PreviousItem: GanttItemData | null,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a task selection changes. */
export class AfterTaskSelectEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData | null,
        public readonly PreviousItem: GanttItemData | null,
        public readonly InputMethod: 'pointer' | 'keyboard' | 'api',
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a summary task expands or collapses. */
export class BeforeTaskToggleEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly NextExpanded: boolean,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a summary task expands or collapses. */
export class AfterTaskToggleEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        public readonly Expanded: boolean,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a quick-added task/subtask is appended. */
export class BeforeTaskAddEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public Name: string,
        public readonly ParentID: string | null,
        public StartDate: Date,
        public EndDate: Date,
        public readonly ProposedItem: GanttItemData,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a quick-added task/subtask is appended. */
export class AfterTaskAddEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Item: GanttItemData,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired synchronously before a toolbar export triggers a file download. */
export class BeforeExportEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly Format: GanttExportFormat,
        public FileName: string,
        public Content: string,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a toolbar export completes (not canceled). */
export class AfterExportEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Format: GanttExportFormat,
        public readonly FileName: string,
        public readonly Content: string,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}
