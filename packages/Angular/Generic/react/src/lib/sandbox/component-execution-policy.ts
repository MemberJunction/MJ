import type { SandboxMode } from '../components/mj-react-component.component';

export interface ComponentExecutionApproval {
    readonly Approved: boolean;
    readonly AllowInRealm: boolean;
}

export function ResolveComponentExecutionMode(
    requested: SandboxMode | undefined,
    approval: ComponentExecutionApproval | undefined
): SandboxMode {
    return requested === 'in-realm' && approval?.Approved === true && approval.AllowInRealm === true
        ? 'in-realm' : 'iframe-opaque';
}
