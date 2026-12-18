import { Directive, EventEmitter, Input, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { StampClassName } from '@memberjunction/global';
import type { IPageBlock, PageJsonObject, PageWidgetTypeDefinition } from '@memberjunction/public-pages-core';

/**
 * Base class for custom Web Studio widget inspector components registered via
 * `@RegisterClass(BasePageWidgetConfigComponent, '<ConfigDriverClass>')`.
 *
 * Stamped with `StampClassName` so minification-safe `ClassFactory` lookups resolve identically
 * across downstream Open App bundles (for example `@mj-biz-apps/forms-ng` and `@mj-biz-apps/orders-ng`).
 */
@Directive()
export abstract class BasePageWidgetConfigComponent {
    /** The selected page block being configured. */
    @Input() Block!: IPageBlock;
    /** Convenience mirror of `Block.Props` for drivers that bind directly to props. */
    @Input() Props: PageJsonObject = {};
    /** Metadata definition for the widget type (`MJ: Page Widget Types`). */
    @Input() WidgetType!: PageWidgetTypeDefinition;
    /** Active metadata/data provider for pickers that load domain records. */
    @Input() Provider?: IMetadataProvider;
    /** True when the page editor is in read-only mode (for example a published version). */
    @Input() Readonly = false;
    /** Emit the updated props object whenever the user edits widget configuration. */
    @Output() PropsChange = new EventEmitter<PageJsonObject>();
}

StampClassName(BasePageWidgetConfigComponent, 'BasePageWidgetConfigComponent');
