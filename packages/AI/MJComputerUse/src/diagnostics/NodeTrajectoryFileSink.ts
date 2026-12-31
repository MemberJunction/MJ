/**
 * @fileoverview Node filesystem {@link TrajectoryLineSink} writing sanitized `traj.jsonl`
 * lines to disk on behalf of {@link SanitizedTrajectoryWriter}.
 *
 * Lives in `@memberjunction/computer-use-engine` (Node-only) so `@memberjunction/computer-use`
 * stays 100% browser-safe and isomorphic.
 *
 * @module @memberjunction/computer-use-engine
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TrajectoryLineSink } from '@memberjunction/computer-use';

/** Creates a Node filesystem {@link TrajectoryLineSink} that appends sanitized JSONL lines to `filePath`. */
export function CreateNodeTrajectoryFileSink(filePath: string): TrajectoryLineSink {
    let dirEnsured = false;
    return {
        AppendLine(line: string): void {
            if (!dirEnsured) {
                mkdirSync(dirname(filePath), { recursive: true });
                dirEnsured = true;
            }
            appendFileSync(filePath, line, 'utf8');
        },
    };
}
