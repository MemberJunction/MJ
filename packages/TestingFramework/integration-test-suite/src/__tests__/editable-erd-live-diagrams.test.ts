import { describe, it } from 'vitest';
import { EditableErdLiveDiagramsChecks } from '../checks/editable-erd-live-diagrams.checks';

describe('Editable Custom ERDs & Live Data-Bound Diagrams Suite in memory (IT261)', () => {
    for (const check of EditableErdLiveDiagramsChecks) {
        it(check.Id + ' ' + check.Name, () => check.Fn());
    }
});
