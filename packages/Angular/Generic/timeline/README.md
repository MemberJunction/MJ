# @memberjunction/ng-timeline

A powerful, flexible Angular timeline component with zero external dependencies. Works with both MemberJunction BaseEntity objects and plain JavaScript objects. Pure HTML/CSS implementation with virtual scrolling, time-segment grouping, and full keyboard accessibility.

## Installation

```bash
npm install @memberjunction/ng-timeline
```

## Overview

The timeline renders chronologically ordered events as cards along a vertical or horizontal axis. Events can be grouped by time segments (day, week, month, quarter, year) with collapsible sections. The component uses a BeforeX/AfterX event pattern that allows container components to intercept and cancel default behaviors.

```mermaid
flowchart TD
    subgraph Data["Data Sources"]
        A["Plain JS Objects"]
        B["MJ BaseEntity Objects"]
    end
    subgraph Config["TimelineGroup Config"]
        C["Field Mappings"]
        D["Display Options"]
        E["Card Config"]
    end
    subgraph Component["TimelineComponent"]
        F["Time Segments"]
        G["Event Cards"]
        H["Virtual Scroll"]
        I["Keyboard Nav"]
    end

    A --> Config
    B --> Config
    Config --> Component

    style Data fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Config fill:#7c5295,stroke:#563a6b,color:#fff
    style Component fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Usage

### Module Import

```typescript
import { TimelineModule } from '@memberjunction/ng-timeline';

@NgModule({
  imports: [TimelineModule]
})
export class YourModule {}
```

### With Plain Objects

```typescript
import { TimelineGroup } from '@memberjunction/ng-timeline';

interface MyEvent {
  id: string;
  title: string;
  eventDate: Date;
  description: string;
}

const group = TimelineGroup.FromArray(myEvents, {
  titleField: 'title',
  dateField: 'eventDate',
  descriptionField: 'description'
});
```

```html
<mj-timeline [groups]="[group]"></mj-timeline>
```

### With MemberJunction Entities

`@memberjunction/ng-timeline` is a pure **L1A** widget with zero MemberJunction runtime dependencies, so `<mj-timeline>` never calls `RunView` directly. For MemberJunction entity groups (`DataSourceType: 'entity'`), use one of two patterns:

1. **Use the L2A wrapper `<mj-entity-timeline>`** from `@memberjunction/ng-entity-viewer` (recommended — also emitted by CodeGen):

```html
<mj-entity-timeline
  [Orientation]="'vertical'"
  [Groups]="[{
    EntityName: 'Tasks',
    DataSourceType: 'entity',
    Filter: &quot;Status = 'Open'&quot;,
    TitleFieldName: 'Name',
    DateFieldName: 'DueDate'
  }]">
</mj-entity-timeline>
```

2. **Supply a `DataLoader` callback** (or `CreateTimelineEntityLoader(provider)` from `@memberjunction/ng-entity-viewer`) directly to `<mj-timeline>`:

```typescript
import { TimelineGroup } from '@memberjunction/ng-timeline';
import { CreateTimelineEntityLoader } from '@memberjunction/ng-entity-viewer';

const group = new TimelineGroup<TaskEntity>();
group.EntityName = 'Tasks';
group.DataSourceType = 'entity';
group.Filter = "Status = 'Open'";
group.TitleFieldName = 'Name';
group.DateFieldName = 'DueDate';
group.DataLoader = CreateTimelineEntityLoader(this.ProviderToUse);
```

If a group has `DataSourceType: 'entity'` and neither `group.DataLoader` nor `[DataLoader]` is supplied, `<mj-timeline>` logs a warning and returns `[]`.

## Key Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `groups` | `TimelineGroup<T>[]` | `[]` | Data groups to display |
| `orientation` | `'vertical' \| 'horizontal'` | `'vertical'` | Timeline axis |
| `layout` | `'single' \| 'alternating'` | `'single'` | Card layout |
| `sortOrder` | `'asc' \| 'desc'` | `'desc'` | Event sort order |
| `segmentGrouping` | `'none' \| 'day' \| 'week' \| 'month' \| 'quarter' \| 'year'` | `'month'` | Time grouping |
| `segmentsCollapsible` | `boolean` | `true` | Allow collapsing segments |
| `enableKeyboardNavigation` | `boolean` | `true` | Keyboard support |
| `virtualScroll` | `VirtualScrollConfig` | -- | Virtual scroll settings |

## Event System (BeforeX/AfterX Pattern)

Every user interaction emits a "before" event (cancelable) and an "after" event:

| Before Event | After Event | Description |
|-------------|-------------|-------------|
| `beforeEventClick` | `afterEventClick` | Card clicked |
| `beforeEventExpand` | `afterEventExpand` | Card expanded |
| `beforeEventCollapse` | `afterEventCollapse` | Card collapsed |
| `beforeActionClick` | `afterActionClick` | Action button clicked |
| `beforeSegmentExpand` | `afterSegmentExpand` | Segment expanded |
| `beforeSegmentCollapse` | `afterSegmentCollapse` | Segment collapsed |
| `beforeLoad` | `afterLoad` | Data loaded |

```typescript
onBeforeClick(args: BeforeEventClickArgs<MyType>) {
  if (args.event.entity.status === 'archived') {
    args.cancel = true;  // Prevent default behavior
  }
}
```

## Custom Templates

Override card rendering with Angular templates:

```html
<mj-timeline [groups]="groups">
  <ng-template #cardTemplate let-event="event">
    <div class="custom-card">{{ event.title }}</div>
  </ng-template>
  <ng-template #emptyTemplate>
    <p>No events found.</p>
  </ng-template>
</mj-timeline>
```

Available template refs: `cardTemplate`, `headerTemplate`, `bodyTemplate`, `actionsTemplate`, `segmentHeaderTemplate`, `emptyTemplate`, `loadingTemplate`

## Theming (CSS Variables)

```css
mj-timeline {
  --mj-timeline-line-color: #e0e0e0;
  --mj-timeline-marker-bg: #1976d2;
  --mj-timeline-card-bg: #ffffff;
  --mj-timeline-card-border: #e0e0e0;
  --mj-timeline-text-primary: #212121;
  --mj-timeline-accent: #1976d2;
  --mj-timeline-card-max-width: 400px;
}
```

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between chronological timeline entries (date announced first) |
| `PageUp / PageDown` | Jump across multiple timeline entries or period groups |
| `Home / End` | Jump to earliest or latest visible entry |
| `Enter / Space` | Activate or toggle expansion of the focused timeline entry |
| `Load more button` | Load additional entries when lazy-loaded/truncated |
<!-- MJ_KEYBOARD_MAP_END -->

## Dependencies

Pure L1A Angular + HTML/CSS implementation with zero MemberJunction runtime dependencies (`@memberjunction/display-core` only for L0 event base classes). For MemberJunction `RunView` entity loading, use `<mj-entity-timeline>` or `CreateTimelineEntityLoader(provider)` from `@memberjunction/ng-entity-viewer`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `list` · **Item Role:** `article`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between chronological timeline entries (date announced first) |
| `PageUp / PageDown` | Jump across multiple timeline entries or period groups |
| `Home / End` | Jump to earliest or latest visible entry |
| `Enter / Space` | Activate or toggle expansion of the focused timeline entry |
| `Load more button` | Load additional entries when lazy-loaded/truncated |

<!-- WIDGET_KEYBOARD_MAP:END -->
