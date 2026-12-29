import type { Type } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJGlobal, RequiresSubclass } from '@memberjunction/global';

/**
 * Minimal structural contract for an actionable command passed to a registered UI plugin renderer.
 * Mirrors `@memberjunction/ai-core-plus` `ActionableCommand` without introducing an AI dependency
 * into `@memberjunction/ng-base-types`.
 */
export interface ActionableCommandRenderable {
    type: string; // case-violation-ok-legacy-back-compat: JSON wire protocol field name matching ActionableCommand
    label?: string; // case-violation-ok-legacy-back-compat: JSON wire protocol field name matching ActionableCommand
}

/**
 * Context supplied to a registered {@link BaseActionableCommandRenderer} when deciding whether
 * and how to render an actionable command inline inside a host surface (e.g. `ng-conversations`).
 */
export interface ActionableCommandRendererContext {
    Command: ActionableCommandRenderable;
    Provider?: IMetadataProvider | null;
    ConversationId?: string | null;
    ConversationDetailId?: string | null;
    Disabled?: boolean;
    ReadOnly?: boolean;
}

/**
 * Component descriptor returned by {@link BaseActionableCommandRenderer.ResolveComponent}.
 * The host mounts `ComponentType` dynamically via `ViewContainerRef.createComponent(...)`
 * and binds `Command`, `Provider`, `ConversationId`, `ConversationDetailId`, `Disabled`,
 * plus any custom `Inputs`.
 */
export interface ActionableCommandRendererDescriptor {
    ComponentType: Type<unknown>;
    Inputs?: Record<string, unknown>;
}

/**
 * Abstract base class for pluggable inline UI renderers of agent `ActionableCommand` cards.
 *
 * Packages and OpenApps register a subclass via:
 * ```ts
 * @RegisterClass(BaseActionableCommandRenderer, 'fpna:approve-scenario')
 * export class ApproveScenarioCommandRenderer extends BaseActionableCommandRenderer {
 *   public override ResolveComponent(): ActionableCommandRendererDescriptor {
 *     return { ComponentType: ApproveScenarioCardComponent };
 *   }
 * }
 * ```
 *
 * Host surfaces such as `@memberjunction/ng-conversations` discover registered renderers
 * dynamically by `command.type` and fall back cleanly to standard buttons for any command type
 * that does not register a custom inline card renderer.
 */
@RequiresSubclass()
export abstract class BaseActionableCommandRenderer {
    /** Optional predicate allowing a renderer to opt out for specific contexts (e.g. read-only). */
    public CanRender?(context: ActionableCommandRendererContext): boolean;

    /** Returns the Angular component class (and optional extra inputs) to mount inline. */
    public abstract ResolveComponent(
        context: ActionableCommandRendererContext
    ): ActionableCommandRendererDescriptor | null;
}

/**
 * Resolves the highest-priority registered {@link BaseActionableCommandRenderer} for `commandType`,
 * or `null` if no plugin renderer is registered.
 */
export function ResolveActionableCommandRenderer(
    commandType: string
): BaseActionableCommandRenderer | null {
    const clean = commandType?.trim();
    if (!clean) {
        return null;
    }
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
        BaseActionableCommandRenderer,
        clean
    );
    if (!reg) {
        return null;
    }
    return (
        MJGlobal.Instance.ClassFactory.CreateInstance<BaseActionableCommandRenderer>(
            BaseActionableCommandRenderer,
            clean
        ) ?? null
    );
}

/**
 * Returns `true` when an inline UI card renderer is registered for `commandType`.
 */
export function HasActionableCommandRenderer(commandType: string): boolean {
    const clean = commandType?.trim();
    if (!clean) {
        return false;
    }
    return Boolean(
        MJGlobal.Instance.ClassFactory.GetRegistration(BaseActionableCommandRenderer, clean)
    );
}
