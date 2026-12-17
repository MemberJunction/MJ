import { ComponentFailure, ValidateAgentArguments } from './agent-component.js';
import type {
    AgentActionResult, AgentArguments, AgentComponentAction, AgentComponentDefinition, AgentComponentHandle,
    AgentComponentPolicy, AgentComponentRequest, AgentComponentScope, AgentState,
} from './agent-component.js';

interface Entry {
    Definition: AgentComponentDefinition;
    Scope: AgentComponentScope;
    Token: string;
    Identity?: string;
    ParentToken?: string;
}

interface Target {
    Entry: Entry;
    Token: string;
    Parent?: Target;
}

// A short name/identity directory fits in a voice tool result. Page, never silently drop components.
const directoryPageSize = 12;
// Surface data belongs in the targeted inspector. Refuse oversized results instead of truncating valid JSON.
export const COMPONENT_RESULT_CHARACTER_BUDGET = 8192;
const stale = () => ComponentFailure('Component unavailable or changed. Describe the workspace again.');

/**
 * Each renderer owns a directory, scoped to its application lifetime. Callbacks stay local.
 * Only projected descriptors and action results cross the agent boundary.
 */
export class AgentComponentRegistry {
    private readonly entries = new Map<AgentComponentHandle, Entry>();
    private serial = 0;

    constructor(private readonly scopeID: string, private readonly policy: AgentComponentPolicy = {}) {}

    public Register(definition: AgentComponentDefinition, scope: AgentComponentScope): AgentComponentHandle {
        const entry: Entry = { Definition: definition, Scope: scope, Token: '' };
        const handle: AgentComponentHandle = {
            get ID() { return entry.Token; },
            Dispose: () => { this.entries.delete(handle); },
        };
        this.entries.set(handle, entry);
        return handle;
    }

    /** Also useful on detach/reattach when the host reuses the same widget instances. */
    public Invalidate(): void {
        for (const entry of this.entries.values()) entry.Token = '';
    }

    public async Dispatch(request: AgentComponentRequest, readOnly = false): Promise<AgentActionResult> {
        try {
            const result = await this.dispatch(request, readOnly);
            if (JSON.stringify(result).length > COMPONENT_RESULT_CHARACTER_BUDGET) {
                return ComponentFailure('Component result exceeds the agent budget. Narrow the request.');
            }
            return result;
        } catch {
            // An adapter's exception may contain field values, an internal query or a private URL.
            return ComponentFailure('The component could not complete the request.');
        }
    }

    private async dispatch(request: AgentComponentRequest, readOnly: boolean): Promise<AgentActionResult> {
        if (request.operation === 'describe') return this.describe(request.offset ?? 0);
        const target = this.lookup(request.component);
        if (!target) return stale();
        const component = target.Entry.Definition;
        switch (request.operation) {
            case 'inspect':
                return { Success: true, Data: { ...this.summary(target), State: component.State() } };
            case 'capabilities':
                return { Success: true, Data: { Actions: this.available(target, readOnly).map(action => this.descriptor(action)) } };
            case 'execute':
                return this.execute(target, request.action, request.parameters ?? {}, readOnly);
            default:
                return ComponentFailure('Unsupported operation.');
        }
    }

    private describe(offset: number): AgentActionResult {
        if (!Number.isSafeInteger(offset) || offset < 0) return ComponentFailure('Invalid offset.');
        const Components: AgentState[] = [];
        let count = 0;
        for (const entry of this.entries.values()) {
            const summary = this.tryDescribe(entry);
            if (!summary || count++ < offset) continue;
            if (Components.length === directoryPageSize) {
                return { Success: true, Data: { Components, NextOffset: count - 1 } };
            }
            Components.push(summary);
        }
        return { Success: true, Data: { Components } };
    }

    /** A widget can disappear while its host is loading. Other widgets remain addressable. */
    private tryDescribe(entry: Entry): AgentState | undefined {
        try {
            const target = this.resolve(entry);
            return target && this.summary(target);
        } catch {
            entry.Token = '';
            return;
        }
    }

    private summary(target: Target): AgentState {
        const def = target.Entry.Definition;
        return {
            ID: target.Token, Type: def.Type, Label: def.Label(),
            ...(target.Parent ? { ParentID: target.Parent.Token } : {}),
        };
    }

    private descriptor(action: AgentComponentAction): AgentState {
        const parameters: Record<string, AgentState> = Object.create(null);
        for (const [key, spec] of Object.entries(action.Parameters ?? {})) {
            parameters[key] = {
                Type: spec.Type, Required: !!spec.Required,
                ...(spec.Values ? { Values: spec.Values } : {}),
                ...(spec.Description ? { Description: spec.Description } : {}),
            };
        }
        return { Name: action.Name, Description: action.Description, Parameters: parameters, Effect: action.Effect ?? 'navigate' };
    }

    private lookup(token: string): Target | undefined {
        if (!token) return;
        for (const entry of this.entries.values()) {
            if (entry.Token !== token) continue;
            const current = this.resolve(entry);
            return current?.Token === token ? current : undefined;
        }
        return;
    }

    private resolve(entry: Entry, visited = new Set<Entry>()): Target | undefined {
        const def = entry.Definition;
        if (visited.has(entry) || !entry.Scope.Active() || def.Enabled?.() === false || this.policy.CanInspect?.(def.Type) === false) {
            entry.Token = '';
            return;
        }
        visited.add(entry);
        const owner = entry.Scope.Parent?.();
        const parentEntry = owner && this.entries.get(owner);
        const Parent = parentEntry && this.resolve(parentEntry, visited);
        if (owner && !Parent) {
            entry.Token = '';
            return;
        }
        const identity = def.Identity?.();
        if (!entry.Token || entry.Identity !== identity || entry.ParentToken !== Parent?.Token) {
            entry.Token = this.scopeID + '-' + (++this.serial).toString(36);
            entry.Identity = identity;
            entry.ParentToken = Parent?.Token;
        }
        return { Entry: entry, Token: entry.Token, Parent };
    }

    private available(target: Target, readOnly: boolean): AgentComponentAction[] {
        const component = target.Entry.Definition;
        return component.Actions().filter(action => {
            if (readOnly && action.Effect !== 'read') return false;
            if (action.Available?.() === false || this.policy.CanInvoke?.(component.Type, action) === false) return false;
            if (this.requiresGrant(action) && !this.policy.AuthorizeChange) return false;
            for (let parent = target.Parent; parent; parent = parent.Parent) {
                if (parent.Entry.Definition.AllowChildAction?.(component.Type, action) === false) return false;
            }
            return true;
        });
    }

    private requiresGrant(action: AgentComponentAction): boolean {
        return action.Effect === 'edit' || action.Effect === 'destructive';
    }

    private async execute(target: Target, name: string, params: AgentArguments, readOnly: boolean): Promise<AgentActionResult> {
        const args = Object.freeze({ ...params });
        const matches = this.available(target, readOnly).filter(a => a.Name === name);
        const action = matches[0];
        if (!action || matches.length !== 1) return ComponentFailure('Action unavailable or ambiguous.');
        if (!ValidateAgentArguments(action, args)) return ComponentFailure('Invalid action parameters. Request capabilities.');
        if (this.requiresGrant(action)) {
            if (!await this.policy.AuthorizeChange?.(target.Token, action, args)) return ComponentFailure('Permission denied.');
            const current = this.lookup(target.Token);
            if (!current) return stale();
            const approved = this.available(current, readOnly).filter(a => a.Name === name);
            const fresh = approved[0];
            if (!fresh || approved.length !== 1 || action.Effect !== fresh.Effect || !ValidateAgentArguments(fresh, args)) return stale();
            return this.invoke(current, fresh, args);
        }
        return this.invoke(target, action, args);
    }

    private async invoke(target: Target, action: AgentComponentAction, args: AgentArguments): Promise<AgentActionResult> {
        const result = await action.Execute(args);
        // Navigation can legitimately remove the caller. Never forward a late read from another context.
        if (action.Effect === 'read') {
            const current = this.lookup(target.Token);
            if (!current || !this.available(current, true).some(a => a.Name === action.Name)) return stale();
        }
        return result;
    }
}
