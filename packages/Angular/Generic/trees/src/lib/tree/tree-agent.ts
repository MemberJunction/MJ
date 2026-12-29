import type { AgentComponentAction, AgentComponentDefinition, AgentState } from '@memberjunction/ui-primitives-core/core';
import type { TreeNode } from '../models/tree-types';

export interface TreeAgentHost {
    Name(): string;
    Ready(): boolean;
    Visible(): TreeNode[];
    CanSelect(): boolean;
    Select(node: TreeNode): boolean;
    Expand(node: TreeNode, expanded: boolean): void;
    Filter(text: string): void;
}

/** Keep node pages small enough to inspect in one voice turn; callers can request the next offset. */
const pageSize = 20;

/** Opaque references only resolve against the current visible nodes, even if the data was reloaded. */
export function TreeAgent(host: TreeAgentHost): AgentComponentDefinition {
    const refs = new WeakMap<TreeNode, string>();
    let next = 0;
    const page = (offset: number): AgentState => {
        const nodes = host.Visible();
        const items = nodes.slice(offset, offset + pageSize).map(node => {
            const ref = refs.get(node) ?? 'n' + (++next);
            refs.set(node, ref);
            return { ref, label: node.Label, level: node.Level, selected: node.Selected, expanded: node.Expanded, type: node.Type };
        });
        return { count: nodes.length, items, nextOffset: offset + items.length < nodes.length ? offset + items.length : null };
    };
    const nodeAction = (name: 'expand' | 'collapse' | 'select'): AgentComponentAction => ({
        Name: name,
        Description: name + ' a visible node by ref from inspect or list.',
        Parameters: { ref: { Type: 'string', Required: true } },
        Available: () => name !== 'select' || host.CanSelect(),
        Execute: ({ ref }) => {
            const node = host.Visible().find(item => refs.get(item) === ref);
            if (!node || node.Loading) return { Success: false, Message: 'Node unavailable. Inspect the tree again.' };
            if (name === 'select') return { Success: host.Select(node) };
            if (node.Type !== 'branch' || !node.Children.length) return { Success: false, Message: 'Select a branch with children.' };
            const expand = name === 'expand';
            if (node.Expanded !== expand) host.Expand(node, expand);
            return { Success: node.Expanded === expand };
        },
    });
    return {
        Type: 'tree',
        Label: host.Name,
        Identity: host.Name,
        Enabled: host.Ready,
        State: () => page(0),
        Actions: () => [
            nodeAction('expand'), nodeAction('collapse'), nodeAction('select'),
            {
                Name: 'list', Effect: 'read', Description: 'Get the next page of visible nodes.',
                Parameters: { offset: { Type: 'number', Required: true } },
                Execute: ({ offset }) => typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0
                    ? { Success: true, Data: page(offset) }
                    : { Success: false, Message: 'Invalid offset.' },
            },
            {
                Name: 'search', Description: 'Filter node labels. Empty text clears the filter.',
                Parameters: { text: { Type: 'string', Required: true } },
                Execute: ({ text }) => {
                    if (typeof text !== 'string') return { Success: false };
                    host.Filter(text);
                    return { Success: true, Data: page(0) };
                },
            },
        ],
    };
}
