import { describe, it } from 'vitest';
import { WorkflowArtifactStudioChecks } from '../checks/workflow-artifact-studio.checks';

// Exercise the same registered functions even in a checkout without a seeded integration database.
describe('Workflow Artifact Studio in memory', () => {
    for (const check of WorkflowArtifactStudioChecks) {
        it(check.Id + ' ' + check.Name, () => check.Fn());
    }
});
