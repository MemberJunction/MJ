import { describe, expect, it } from 'vitest';
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import {
    RunDiagramFormatsRoundTripCheck,
    RunDiagramFrozenProjectionSecurityCheck,
    RunDiagramSixPeersTwoPodsRelayCheck,
    RunDiagramToolLibraryContractCheck,
    RunWorkflowDecorativePaletteAndEquivalenceCheck,
} from '../checks/diagram-collaboration';
import '../checks/agent-artifact-tools.checks';
import '../checks/workflow-demo-agents.checks';
import '../checks/docs-slides-sheets-library.checks';
import '../checks/workflow-artifact-studio.checks';

describe('PR1-S49 Diagram pillar & Workflow collaboration integration contract', () => {
    it('registers extended checks across IT57, IT76, IT170, IT171, IT250, and diagram-collaboration bundles', () => {
        const expectedCheckIds = [
            'agent-artifact-tools.AT15',
            'workflow-demo-agents.WD6',
            'docs-slides-sheets-library.DSL14',
            'docs-slides-sheets-library-client.DSLC17',
            'workflow-artifact-studio.WAS5',
            'diagram-collaboration.DC1',
            'diagram-collaboration.DC2',
            'diagram-collaboration.DC3',
            'diagram-collaboration.DC4',
            'diagram-collaboration.DC5',
        ];
        for (const id of expectedCheckIds) {
            expect(IntegrationCheckRegistry.Instance.Get(id), `Expected check '${id}' to be registered`).toBeDefined();
        }
    });

    it('DC1: exercises DiagramToolLibrary CRUD, atomic batch, export, PNG_BROWSER_ONLY guard, and restricted reader denial', async () => {
        await expect(RunDiagramToolLibraryContractCheck()).resolves.toBeUndefined();
    });

    it('DC2: round-trips .vsdx, .drawio, .lucid, all 5 Mermaid dialects, SVG, and JSON on fictional ICF fixtures', () => {
        expect(() => RunDiagramFormatsRoundTripCheck()).not.toThrow();
    });

    it('DC3: masks frozen Diagram cards and strips Workflow secret sentinels for restricted readers', () => {
        expect(() => RunDiagramFrozenProjectionSecurityCheck()).not.toThrow();
    });

    // Cold dynamic import of @memberjunction/server inside loadServerCollaborationModule() can take 15-35s on loaded CI runners.
    it('DC4: converges six concurrent peers across two pods over IYjsRoomRelay with deterministic MaterializeDiagram repair', async () => {
        await expect(RunDiagramSixPeersTwoPodsRelayCheck()).resolves.toBeUndefined();
    }, 60_000);

    it('DC5: applies Workflow decorative annotation palette & crisp connector pills with zero execution drift', () => {
        expect(() => RunWorkflowDecorativePaletteAndEquivalenceCheck()).not.toThrow();
    });
});
