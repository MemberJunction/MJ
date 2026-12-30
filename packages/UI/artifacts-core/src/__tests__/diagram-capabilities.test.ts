import { describe, expect, it } from 'vitest';
import {
    IsGuestShareAllowedForLeaf,
    ResolveArtifactCapabilityPolicy,
    ResolveArtifactTypeChain,
    ResolveLeafFallbackDriverClass,
    type ArtifactTypeCapabilityNode,
} from '../index.js';

const JSON_ID = '11111111-1111-1111-1111-111111111111';
const DIAGRAM_ID = '22222222-2222-2222-2222-222222222222';
const WORKFLOW_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
const WHITEBOARD_ID = '33333333-3333-3333-3333-333333333333';
const DOC_ID = '44444444-4444-4444-4444-444444444444';

function baseCatalog(): ArtifactTypeCapabilityNode[] {
    return [
        { ID: JSON_ID, Name: 'JSON', DriverClass: 'JsonArtifactViewerPlugin', ToolLibraryClass: 'JsonToolLibrary' },
        {
            ID: DIAGRAM_ID,
            Name: 'Diagram',
            ParentID: JSON_ID,
            DriverClass: 'DiagramArtifactViewerPlugin',
            ToolLibraryClass: 'DiagramToolLibrary',
        },
        {
            ID: WORKFLOW_ID,
            Name: 'Workflow',
            ParentID: DIAGRAM_ID,
            DriverClass: 'WorkflowArtifactViewerPlugin',
            ToolLibraryClass: 'WorkflowToolLibrary',
        },
        { ID: WHITEBOARD_ID, Name: 'Whiteboard', DriverClass: 'WhiteboardArtifactViewerPlugin' },
        { ID: DOC_ID, Name: 'Markdown Document', DriverClass: 'MarkdownArtifactViewerPlugin' },
    ];
}

describe('Diagram & Workflow leaf capability policy (PR1-S24 / §2.2)', () => {
    it('resolves exact leaf capabilities for Diagram, Workflow, Whiteboard, and Markdown Document', () => {
        const catalog = baseCatalog();

        const diagram = ResolveArtifactCapabilityPolicy(DIAGRAM_ID.toUpperCase(), catalog);
        expect(diagram.FailClosed).toBe(false);
        expect(diagram.Family).toBe('Diagrams');
        expect(diagram.RoomKind).toBe('diagram');
        expect(diagram.DriverClass).toBe('DiagramArtifactViewerPlugin');
        expect(diagram.EditMode).toBe('native');
        expect(diagram.CanEdit).toBe(true);
        expect(diagram.ReviewMode).toBe('structural');
        expect(diagram.ProjectedExportMode).toBe('native-reference-only');
        expect(diagram.EmbedMode).toBe('live-or-frozen');
        expect(diagram.GuestShareAllowed).toBe(false);
        expect(diagram.MessagingMode).toBe('title-only');
        expect(diagram.ThumbnailMode).toBe('Structural');

        const workflow = ResolveArtifactCapabilityPolicy(WORKFLOW_ID.toLowerCase(), catalog);
        expect(workflow.FailClosed).toBe(false);
        expect(workflow.Family).toBe('Diagrams');
        expect(workflow.FamilyBadge).toBe('Workflow');
        expect(workflow.RoomKind).toBe('workflow');
        expect(workflow.DriverClass).toBe('WorkflowArtifactViewerPlugin');
        expect(workflow.EditMode).toBe('workflow-draft');
        expect(workflow.ReviewMode).toBe('visual-only');
        expect(workflow.ProjectedExportMode).toBe('safe-visual-projection');
        expect(workflow.EmbedMode).toBe('readonly-visual-preview');
        expect(workflow.GuestShareAllowed).toBe(false);
        expect(workflow.MessagingMode).toBe('title-only');
        expect(workflow.ThumbnailMode).toBe('Structural');

        const whiteboard = ResolveArtifactCapabilityPolicy(WHITEBOARD_ID, catalog);
        expect(whiteboard.Family).toBe('Whiteboard');
        expect(whiteboard.ThumbnailMode).toBe('Rendered');

        const doc = ResolveArtifactCapabilityPolicy(DOC_ID, catalog);
        expect(doc.Family).toBe('Documents');
        expect(doc.GuestShareAllowed).toBe(true);
        expect(doc.MessagingMode).toBe('preview');
    });

    it('fails closed for editing on cycles and missing parents', () => {
        const cyclicCatalog: ArtifactTypeCapabilityNode[] = [
            { ID: JSON_ID, Name: 'JSON', ParentID: WORKFLOW_ID, DriverClass: 'JsonArtifactViewerPlugin' },
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, DriverClass: 'DiagramArtifactViewerPlugin' },
            { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, DriverClass: 'WorkflowArtifactViewerPlugin' },
        ];
        const cyclicChain = ResolveArtifactTypeChain(WORKFLOW_ID, cyclicCatalog);
        expect(cyclicChain.HasCycle).toBe(true);
        expect(cyclicChain.Valid).toBe(false);

        const cyclicCap = ResolveArtifactCapabilityPolicy(WORKFLOW_ID, cyclicCatalog);
        expect(cyclicCap.FailClosed).toBe(true);
        expect(cyclicCap.CanEdit).toBe(false);
        expect(cyclicCap.EditMode).toBe('closed');
        expect(cyclicCap.EmbedMode).toBe('disallowed');

        const missingParentCatalog: ArtifactTypeCapabilityNode[] = [
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: '99999999-9999-9999-9999-999999999999', DriverClass: 'DiagramArtifactViewerPlugin' },
        ];
        const missingCap = ResolveArtifactCapabilityPolicy(DIAGRAM_ID, missingParentCatalog);
        expect(missingCap.FailClosed).toBe(true);
        expect(missingCap.CanEdit).toBe(false);
        expect(missingCap.Issues.some((i) => i.Code === 'missing-parent')).toBe(true);
    });

    it('fails closed if protected leaf driver is missing or misconfigured to a generic JSON/Diagram viewer', () => {
        const misconfiguredCatalog: ArtifactTypeCapabilityNode[] = [
            { ID: JSON_ID, Name: 'JSON', DriverClass: 'JsonArtifactViewerPlugin' },
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, DriverClass: 'DiagramArtifactViewerPlugin' },
            { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, DriverClass: 'DiagramArtifactViewerPlugin' },
        ];
        const cap = ResolveArtifactCapabilityPolicy(WORKFLOW_ID, misconfiguredCatalog);
        expect(cap.FailClosed).toBe(true);
        expect(cap.CanEdit).toBe(false);
        // Never feed Workflow draft to generic Diagram viewer
        expect(cap.DriverClass).toBe('WorkflowArtifactViewerPlugin');
        expect(cap.Issues.some((i) => i.Code === 'missing-protected-driver')).toBe(true);
    });

    it('strictly excludes Diagram and Workflow from guest sharing and supplies literal fallbacks', () => {
        expect(IsGuestShareAllowedForLeaf('Diagram', 'DiagramArtifactViewerPlugin')).toBe(false);
        expect(IsGuestShareAllowedForLeaf('Workflow', 'WorkflowArtifactViewerPlugin')).toBe(false);
        expect(IsGuestShareAllowedForLeaf('Markdown Document', 'MarkdownArtifactViewerPlugin')).toBe(true);
        expect(ResolveLeafFallbackDriverClass('Diagram')).toBe('DiagramArtifactViewerPlugin');
        expect(ResolveLeafFallbackDriverClass('Workflow')).toBe('WorkflowArtifactViewerPlugin');
    });
});
