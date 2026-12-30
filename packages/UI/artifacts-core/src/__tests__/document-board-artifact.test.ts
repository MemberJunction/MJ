import { describe, expect, it } from 'vitest';
import { ParseDocumentWhiteboard } from '../docs/document-whiteboard.js';

const DIAGRAM_ID = 'a1000000-0000-4000-8000-000000000010';
const WORKFLOW_ID = 'b2000000-0000-4000-8000-000000000020';

describe('PR3-S01: ParseDocumentWhiteboard native artifact normalization', () => {
  it('normalizes Diagram & Workflow artifact cards and orthogonal connectors anchored to them', () => {
    const payload = JSON.stringify({
      version: 2,
      activePageId: 'page-1',
      pages: [
        {
          id: 'page-1',
          name: 'ICF Architecture',
          items: [
            {
              ID: 'artifact-1',
              Kind: 'artifact',
              Author: 'user',
              X: 60,
              Y: 80,
              W: 480,
              H: 320,
              ArtifactID: DIAGRAM_ID,
              ArtifactType: 'Diagram',
              Mode: 'Live',
              PageID: 'overview',
              Title: 'ICF Member Renewal Map',
              Html: '<script>must-not-leak</script>',
              RawKpi: 42000,
            },
            {
              ID: 'artifact-2',
              Kind: 'artifact',
              Author: 'agent',
              X: 640,
              Y: 80,
              W: 440,
              H: 300,
              ArtifactID: WORKFLOW_ID,
              ArtifactType: 'Workflow',
              Mode: 'Frozen',
              VersionID: 'v3000000-0000-4000-8000-000000000030',
              Title: 'Claire Dubois Cup Judging',
            },
            {
              ID: 'connector-1',
              Kind: 'connector',
              Author: 'user',
              FromItemID: 'artifact-1',
              ToItemID: 'artifact-2',
              Routing: 'orthogonal',
              Waypoints: [{ X: 580, Y: 230 }],
            },
          ],
        },
      ],
    });

    const elements = ParseDocumentWhiteboard(payload);
    expect(elements).not.toBeNull();
    expect(elements).toHaveLength(3);

    const first = elements![0];
    expect(first).toMatchObject({
      ID: 'artifact-1',
      Kind: 'artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      ArtifactMode: 'Live',
      PageID: 'overview',
      Title: 'ICF Member Renewal Map',
      X: 60,
      Y: 80,
      W: 480,
      H: 320,
    });
    expect('Html' in first).toBe(false);
    expect('RawKpi' in first).toBe(false);

    const conn = elements![2];
    expect(conn.Kind).toBe('connector');
    expect(conn.Routing).toBe('orthogonal');
    expect(conn.Waypoints).toEqual([{ X: 580, Y: 230 }]);
  });

  it('rejects artifact items missing ArtifactID, using unsupported ArtifactType, or carrying mismatched BlockRef', () => {
    const missingId = JSON.stringify({
      items: [{ ID: 'a1', Kind: 'artifact', ArtifactType: 'Diagram', Mode: 'Live', X: 0, Y: 0, W: 300, H: 200 }],
    });
    expect(ParseDocumentWhiteboard(missingId)).toBeNull();

    const wrongType = JSON.stringify({
      items: [{ ID: 'a2', Kind: 'artifact', ArtifactID: DIAGRAM_ID, ArtifactType: 'HTML', Mode: 'Live', X: 0, Y: 0, W: 300, H: 200 }],
    });
    expect(ParseDocumentWhiteboard(wrongType)).toBeNull();

    const badBlockRef = JSON.stringify({
      items: [{
        ID: 'a3',
        Kind: 'artifact',
        ArtifactID: DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
        X: 0,
        Y: 0,
        W: 300,
        H: 200,
        BlockRef: { ArtifactID: WORKFLOW_ID, ArtifactType: 'Workflow' },
      }],
    });
    expect(ParseDocumentWhiteboard(badBlockRef)).toBeNull();
  });
});
