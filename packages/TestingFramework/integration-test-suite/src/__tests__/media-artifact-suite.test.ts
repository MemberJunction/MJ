import { describe, it } from 'vitest';
import { MediaArtifactSuiteChecks } from '../checks/media-artifact-suite.checks';

describe('MJ Media Artifact Suite in memory (IT260)', () => {
    for (const check of MediaArtifactSuiteChecks) {
        it(check.Id + ' ' + check.Name, () => check.Fn());
    }
});
