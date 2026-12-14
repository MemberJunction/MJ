import { describe, it, expect } from 'vitest';
import { NewestEdgeTag, NewestLtsBranch, TargetPlan, PortsOverlay } from '../target.mjs';

describe('NewestEdgeTag', () => {
    it('gives the edge tag with the highest version', () => {
        expect(NewestEdgeTag(['v6.2.2', 'v6.3.0-edge.2', 'v6.3.0-edge.10', 'v6.2.9-edge.40', 'v6.3.0-edge.9'])).toBe('v6.3.0-edge.10');
        expect(NewestEdgeTag(['v6.10.0-edge.0', 'v6.9.0-edge.7'])).toBe('v6.10.0-edge.0');
    });

    it('gives null when no edge tag exists', () => {
        expect(NewestEdgeTag(['v6.2.2', 'edge', 'v6.3.0-beta.1'])).toBeNull();
    });
});

describe('NewestLtsBranch', () => {
    it('gives the lts branch with the highest version', () => {
        expect(NewestLtsBranch(['origin/lts/5', 'origin/lts/6.1', 'origin/lts/6.2', 'origin/next'])).toBe('origin/lts/6.2');
        expect(NewestLtsBranch(['origin/lts/6.9', 'origin/lts/6.10', 'origin/lts/7'])).toBe('origin/lts/7');
    });

    it('gives null when no lts branch exists', () => {
        expect(NewestLtsBranch(['origin/next', 'origin/main'])).toBeNull();
    });
});

describe('TargetPlan', () => {
    const refs = { Tags: ['v6.3.0-edge.1', 'v6.3.0-edge.2'], Branches: ['origin/next', 'origin/lts/6.1', 'origin/lts/6.2'] };

    it('gives next the head of next and the tolerant install', () => {
        expect(TargetPlan('next', refs)).toEqual({
            Target: 'next', Ref: 'origin/next', Project: 'mj-regression-next', Strict: false,
            Ports: { Sql: 21435, Api: 34002, Explorer: 24202 },
        });
    });

    it('gives edge the newest edge tag and the strict install', () => {
        const plan = TargetPlan('edge', refs);
        expect(plan.Ref).toBe('v6.3.0-edge.2');
        expect(plan.Project).toBe('mj-regression-edge');
        expect(plan.Strict).toBe(true);
    });

    it('gives lts the newest lts branch and the strict install', () => {
        const plan = TargetPlan('lts', refs);
        expect(plan.Ref).toBe('origin/lts/6.2');
        expect(plan.Strict).toBe(true);
    });

    it('gives each target its own ports', () => {
        const ports = ['next', 'edge', 'lts'].flatMap((target) => Object.values(TargetPlan(target, refs).Ports));
        expect(new Set(ports).size).toBe(9);
    });

    it('fails for a target that is not known or has no source', () => {
        expect(() => TargetPlan('main', refs)).toThrow('Unknown target: main');
        expect(() => TargetPlan('edge', { Tags: [], Branches: [] })).toThrow('No source found for the target edge');
    });
});

describe('PortsOverlay', () => {
    it('gives a compose file that replaces the host ports', () => {
        expect(PortsOverlay({ Sql: 21435, Api: 34002, Explorer: 24202 })).toBe([
            'services:',
            '  sqlserver:',
            '    ports: !override',
            '      - "127.0.0.1:21435:1433"',
            '  mjapi:',
            '    ports: !override',
            '      - "34002:4000"',
            '  mjexplorer:',
            '    ports: !override',
            '      - "24202:4200"',
            '',
        ].join('\n'));
    });
});
