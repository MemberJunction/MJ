import { RegisterClass } from '@memberjunction/global';
import { BaseNotetaker } from './BaseNotetaker';
import type { INotetakerDependencies } from './notetaker-types';

/**
 * Built-in horizontal MJ Core notetaker driver (`DriverClass = 'StandardNotetaker'`).
 * Inherits the full capture, dual-track transcription, retention purge, scratchpad-anchored
 * enhancement, and MJ Doc publishing lifecycle from {@link BaseNotetaker}.
 */
@RegisterClass(BaseNotetaker, 'StandardNotetaker')
export class StandardNotetaker extends BaseNotetaker {
    constructor(deps?: INotetakerDependencies) {
        super(deps);
    }
}
