import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/global');
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});
vi.mock('@memberjunction/actions-base', () => ({}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));

const mockFindTemplate = vi.fn();
const mockRenderTemplate = vi.fn();
vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: {
        Instance: {
            FindTemplate: (...args: unknown[]) => mockFindTemplate(...args),
            RenderTemplate: (...args: unknown[]) => mockRenderTemplate(...args),
        },
    },
}));

const referenceMock = vi.fn();
vi.mock('@memberjunction/ai-diagrams', () => ({
    GetDiagramReference: (...args: unknown[]) => referenceMock(...args),
}));

import {
    DIAGRAM_SPEC_TEMPLATE_NAMES,
    GetArchitectureDiagramReferenceAction,
} from '../custom/visualization/get-architecture-diagram-reference.action';

class TestableAction extends GetArchitectureDiagramReferenceAction {
    public RunForTest(params: RunActionParams): Promise<ActionResultSimple> {
        return this.InternalRunAction(params);
    }
}

const run = (inputs: Record<string, unknown>) =>
    new TestableAction().RunForTest({
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Type: 'Input', Value })),
    } as RunActionParams);

describe('GetArchitectureDiagramReferenceAction', () => {
    beforeEach(() => {
        referenceMock.mockReset();
        mockFindTemplate.mockReset();
        mockRenderTemplate.mockReset();
        mockFindTemplate.mockReturnValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns the reference guide for a specific DiagramType', async () => {
        referenceMock.mockReturnValue({ Success: true, Content: '# MJ Data Flow Diagram Spec' });

        const result = await run({ DiagramType: 'Dataflow' });

        expect(referenceMock).toHaveBeenCalledWith('Dataflow');
        expect(result).toEqual({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: '# MJ Data Flow Diagram Spec',
        });
    });

    it('returns all reference guides when DiagramType is omitted', async () => {
        referenceMock.mockReturnValue({ Success: true, Content: '# All MJ Diagram Specs' });

        const result = await run({});

        expect(referenceMock).toHaveBeenCalledWith(undefined);
        expect(result).toEqual({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: '# All MJ Diagram Specs',
        });
    });

    it('passes the package error code through when DiagramType is unknown', async () => {
        referenceMock.mockReturnValue({ Success: false, ErrorCode: 'NOT_FOUND', Message: 'Unknown diagram kind' });

        expect(await run({ DiagramType: 'unknown' })).toEqual({
            Success: false,
            ResultCode: 'NOT_FOUND',
            Message: 'Unknown diagram kind',
        });
    });

    it('renders the matching metadata template when available', async () => {
        const content = {
            ID: 'c-1',
            TemplateID: 't-1',
            TypeID: 'text-id',
            TemplateText: '# Custom Workflow Spec\n{{ limitsLine }}',
            Priority: 100,
            IsActive: true,
        } as unknown as MJTemplateContentEntity;
        const stored = {
            ID: 't-1',
            Name: DIAGRAM_SPEC_TEMPLATE_NAMES.workflow,
            IsActive: true,
            GetHighestPriorityContent: () => content,
        } as unknown as MJTemplateEntityExtended;
        mockFindTemplate.mockReturnValue(stored);
        mockRenderTemplate.mockResolvedValue({ Success: true, Output: '# Custom Workflow Spec\n- **Limits**: ...' });

        const result = await run({ DiagramType: 'workflow' });

        expect(mockFindTemplate).toHaveBeenCalledWith(DIAGRAM_SPEC_TEMPLATE_NAMES.workflow);
        expect(mockRenderTemplate).toHaveBeenCalledTimes(1);
        expect(referenceMock).not.toHaveBeenCalled();
        expect(result).toEqual({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: '# Custom Workflow Spec\n- **Limits**: ...',
        });
    });

    it('ships all four diagram spec template files with the limitsLine placeholder', () => {
        const templatesDir = resolve(process.cwd(), '../../../metadata/templates/templates');
        for (const kind of ['workflow', 'lifecycle', 'sequence', 'dataflow'] as const) {
            const text = readFileSync(resolve(templatesDir, `diagram-spec-${kind}.template.md`), 'utf8');
            expect(text).toContain(`kind: "${kind}"`);
            expect(text).toContain('{{ limitsLine }}');
        }
    });
});
