import { RegisterClass } from '@memberjunction/global';
import {
    BaseActionableCommandRenderer,
    type ActionableCommandRendererContext,
    type ActionableCommandRendererDescriptor,
} from '@memberjunction/ng-base-types';
import { BindingRequestCardComponent } from './binding-request-card.component';

/**
 * Registers `<mj-binding-request-card>` as the pluggable inline chat card renderer for
 * `request:binding` actionable commands.
 */
@RegisterClass(BaseActionableCommandRenderer, 'request:binding')
export class BindingRequestCommandRenderer extends BaseActionableCommandRenderer {
    public override CanRender(context: ActionableCommandRendererContext): boolean {
        return !context.ReadOnly && context.Command?.type === 'request:binding';
    }

    public override ResolveComponent(
        context: ActionableCommandRendererContext
    ): ActionableCommandRendererDescriptor | null {
        if (!this.CanRender(context)) {
            return null;
        }
        return {
            ComponentType: BindingRequestCardComponent,
            Inputs: {
                Command: context.Command,
                Presentation: 'inline',
                ShowManageLink: true,
                ShowCancelButton: false,
            },
        };
    }
}

/** Tree-shaking guard ensuring {@link BindingRequestCommandRenderer} stays registered. */
export function LoadBindingRequestCommandRenderer(): void {
    // Intentionally empty: referencing this function retains @RegisterClass registration.
}
