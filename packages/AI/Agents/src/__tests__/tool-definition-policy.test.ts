import { describe, expect, it } from 'vitest';
import {
    BaseArtifactToolLibrary,
    ValidateArtifactToolDefinition,
    type ArtifactToolDefinition,
    type ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import { CSVToolLibrary } from '../artifact-tools/CSVToolLibrary';
import { DataSnapshotToolLibrary } from '../artifact-tools/DataSnapshotToolLibrary';
import { DiagramToolLibrary } from '../artifact-tools/DiagramToolLibrary';
import { DocumentToolLibrary } from '../artifact-tools/DocumentToolLibrary';
import { DocxToolLibrary } from '../artifact-tools/DocxToolLibrary';
import { ExcelToolLibrary } from '../artifact-tools/ExcelToolLibrary';
import { GenericBinaryToolLibrary } from '../artifact-tools/GenericBinaryToolLibrary';
import { JSONToolLibrary } from '../artifact-tools/JSONToolLibrary';
import { PDFToolLibrary } from '../artifact-tools/PDFToolLibrary';
import { SearchResultSetToolLibrary } from '../artifact-tools/SearchResultSetToolLibrary';
import { SlideDeckToolLibrary } from '../artifact-tools/SlideDeckToolLibrary';
import { SpreadsheetToolLibrary } from '../artifact-tools/SpreadsheetToolLibrary';
import { TextToolLibrary } from '../artifact-tools/TextToolLibrary';
import { WhiteboardToolLibrary } from '../artifact-tools/WhiteboardToolLibrary';
import { WorkflowToolLibrary } from '../artifact-tools/WorkflowToolLibrary';
import {
    FilteredArtifactToolLibrary,
    ResolveValidatedToolDefinition,
} from '../artifact-tools/artifact-inheritance-policy';

class BrokenClassificationLibrary extends BaseArtifactToolLibrary {
    public override GetToolList(): ArtifactToolDefinition[] {
        return [
            {
                name: 'broken_read',
                description: 'Contradictory read flag',
                inputSchema: { type: 'object', properties: {} },
                Mutates: true,
                Permission: 'read',
            },
        ];
    }

    public override async InvokeTool(): Promise<ArtifactToolResult> {
        return { success: true, data: {} };
    }
}

describe('Artifact Tool Definition Classification Policy (§4.1)', () => {
    const allLibraries: Array<[string, BaseArtifactToolLibrary]> = [
        ['CSVToolLibrary', new CSVToolLibrary()],
        ['DataSnapshotToolLibrary', new DataSnapshotToolLibrary()],
        ['DiagramToolLibrary', new DiagramToolLibrary()],
        ['DocumentToolLibrary', new DocumentToolLibrary()],
        ['DocxToolLibrary', new DocxToolLibrary()],
        ['ExcelToolLibrary', new ExcelToolLibrary()],
        ['GenericBinaryToolLibrary', new GenericBinaryToolLibrary()],
        ['JSONToolLibrary', new JSONToolLibrary()],
        ['PDFToolLibrary', new PDFToolLibrary()],
        ['SearchResultSetToolLibrary', new SearchResultSetToolLibrary()],
        ['SlideDeckToolLibrary', new SlideDeckToolLibrary()],
        ['SpreadsheetToolLibrary', new SpreadsheetToolLibrary()],
        ['TextToolLibrary', new TextToolLibrary()],
        ['WhiteboardToolLibrary', new WhiteboardToolLibrary()],
        ['WorkflowToolLibrary', new WorkflowToolLibrary()],
    ];

    it('enforces valid boolean Mutates and consistent Permission on every shipped tool library', () => {
        let totalToolsChecked = 0;
        for (const [label, lib] of allLibraries) {
            const defs = lib.GetToolList();
            expect(defs.length, `${label} should declare at least get_full`).toBeGreaterThan(0);
            for (const def of defs) {
                const check = ValidateArtifactToolDefinition(def);
                expect(check.Valid, `${label}.${def.name}: ${check.ErrorMessage ?? ''}`).toBe(true);
                expect(typeof def.Mutates).toBe('boolean');
                if (def.Permission === 'read') {
                    expect(def.Mutates, `${label}.${def.name} read must have Mutates=false`).toBe(false);
                } else {
                    expect(def.Mutates, `${label}.${def.name} ${def.Permission} must have Mutates=true`).toBe(true);
                }
                totalToolsChecked++;
            }
        }
        expect(totalToolsChecked).toBeGreaterThan(100);
    });

    it('rejects unclassified, unknown, and contradictory tool definitions at runtime', () => {
        const broken = new BrokenClassificationLibrary();
        expect(() => new FilteredArtifactToolLibrary({ LeafTypeName: 'Broken', LeafLibrary: broken })).toThrow(
            /contradictory classification/i,
        );
        const resolved = ResolveValidatedToolDefinition(broken, 'broken_read');
        expect(resolved.Definition).toBeUndefined();
        expect(resolved.ErrorMessage).toMatch(/contradictory classification/i);

        const unknown = ResolveValidatedToolDefinition(new DiagramToolLibrary(), 'nonexistent_tool');
        expect(unknown.Definition).toBeUndefined();
        expect(unknown.ErrorMessage).toMatch(/not defined/i);
    });
});
