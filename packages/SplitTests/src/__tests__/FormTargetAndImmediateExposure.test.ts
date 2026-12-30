import { describe, it, expect } from 'vitest';
import { SplitTestSurfaceAdapterRegistry, type ISplitTestSurfaceAdapter, type SplitTestSurfaceKind } from '@memberjunction/split-tests-client';
import { CreateAndPartitionSplitTestAction } from '../actions/CreateAndPartitionSplitTestAction.js';

describe('SplitTests — Form TargetKind & Surface Adapter Registration', () => {
    it('accepts Form in SplitTestSurfaceKind and registers a Form surface adapter', () => {
        const kind: SplitTestSurfaceKind = 'Form';
        const registry = new SplitTestSurfaceAdapterRegistry();
        const formAdapter: ISplitTestSurfaceAdapter<{ FormID: string; VisitorID?: string }, { VariantKey: string }> = {
            SurfaceKind: kind,
            AdapterName: 'FormsSurfaceAdapter',
            ResolveSubject: (ctx) => (ctx.VisitorID ? { SubjectKind: 'Visitor', VisitorID: ctx.VisitorID } : null),
            ExtractCarryoverToken: () => null,
            ApplyVariant: (_ctx, assignment) => ({ VariantKey: assignment.VariantKey }),
            BuildExposureMetadata: (ctx, assignment) => ({
                SurfaceKind: 'Form',
                FormID: ctx.FormID,
                VariantKey: assignment.VariantKey,
            }),
        };

        registry.RegisterAdapter(formAdapter);
        expect(registry.GetAdapter('Form')).toBe(formAdapter);
    });

    it('accepts TargetKind = Form in CreateAndPartitionSplitTestAction parameter validation', async () => {
        const action = new CreateAndPartitionSplitTestAction();
        // Calling with TargetKind = 'Form' should pass TargetKind validation and proceed to Variants check
        const res = await action.Run({
            Action: {} as never,
            ContextUser: { ID: 'u1', UserRoles: [] } as never,
            Filters: [],
            Params: [
                { Name: 'Name', Value: 'Universal Inbox Messaging', Type: 'Input' },
                { Name: 'Slug', Value: 'universal-inbox-messaging', Type: 'Input' },
                { Name: 'TargetKind', Value: 'Form', Type: 'Input' },
            ],
        });
        expect(res.Success).toBe(false);
        expect(res.Message).toContain('Variants');
        expect(res.Message).not.toContain('TargetKind');
    });
});
