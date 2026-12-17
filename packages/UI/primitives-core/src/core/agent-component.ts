/** A widget describes its own public interactions. Never put entities, credentials or DOM nodes here. */
export type AgentScalar = string | number | boolean;
export type AgentValue = AgentScalar | null | AgentState | readonly AgentValue[];
export interface AgentState { readonly [name: string]: AgentValue }

export interface AgentActionResult {
    Success: boolean;
    Message?: string;
    Data?: AgentState;
}

export interface AgentParameter {
    Type: 'string' | 'number' | 'boolean';
    Required?: boolean;
    Description?: string;
    Values?: readonly AgentScalar[];
}

export type AgentArguments = Readonly<Record<string, AgentScalar>>;

/** Only transient UI operations are implicit. Persisted changes require an explicit host authorization. */
export interface AgentComponentAction {
    Name: string;
    Description: string;
    Parameters?: Readonly<Record<string, AgentParameter>>;
    Effect?: 'read' | 'navigate' | 'edit' | 'destructive';
    Available?(): boolean;
    Execute(params: AgentArguments): AgentActionResult | Promise<AgentActionResult>;
}

export interface AgentComponentDefinition {
    Type: string;
    Label(): string;
    /** Changes whenever a mounted control is rebound to a different data source or record. */
    Identity?(): string;
    Enabled?(): boolean;
    /** Lazy, already projected to the caller. Only evaluated on targeted inspection. */
    State(): AgentState;
    Actions(): readonly AgentComponentAction[];
    /** An ancestor may narrow its descendants' operations. */
    AllowChildAction?(type: string, action: AgentComponentAction): boolean;
}

export interface AgentComponentHandle {
    readonly ID: string;
    Dispose(): void;
}

export interface AgentComponentScope {
    /** Active tab / visibility and parent are evaluated at invocation time. */
    Active(): boolean;
    Parent?(): AgentComponentHandle | undefined;
}

export interface AgentComponentPolicy {
    CanInspect?(type: string): boolean;
    CanInvoke?(type: string, action: AgentComponentAction): boolean;
    /** A host may explicitly authorize writes. Grants are per invocation, never cached by the registry. */
    AuthorizeChange?(id: string, action: AgentComponentAction, args: AgentArguments): Promise<boolean>;
}

export type AgentComponentRequest =
    | { operation: 'describe'; offset?: number }
    | { operation: 'inspect' | 'capabilities'; component: string }
    | { operation: 'execute'; component: string; action: string; parameters?: AgentArguments };

export function ComponentFailure(Message: string): AgentActionResult {
    return { Success: false, Message };
}

/** Strict, literal schema validation at the boundary shared by every framework binding. */
export function ValidateAgentArguments(action: AgentComponentAction, args: AgentArguments): boolean {
    const specs = action.Parameters ?? {};
    if (Object.keys(args).some(key => !Object.hasOwn(specs, key))) return false;
    return Object.entries(specs).every(([name, spec]) => {
        if (!Object.hasOwn(args, name)) return !spec.Required;
        const value = args[name];
        if (value === undefined || typeof value !== spec.Type) return false;
        if (typeof value === 'number' && !Number.isFinite(value)) return false;
        return !spec.Values || spec.Values.includes(value);
    });
}
