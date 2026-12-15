import { MJMeetProvider } from './mj-meet-provider.js';
import { MJMeetTranscriptSource } from './mj-meet-transcript-source.js';

export * from './mj-meet-provider.js';
export * from './mj-meet-transcript-source.js';
export * from './mj-meet-url-helpers.js';

/**
 * Tree-shaking retention helper ensuring {@link MJMeetProvider} and
 * {@link MJMeetTranscriptSource} `@RegisterClass` decorators execute at startup.
 */
export function LoadMJMeetProvider(): void {
    // Reference both classes so bundlers never tree-shake their @RegisterClass side effects.
    void MJMeetProvider;
    void MJMeetTranscriptSource;
}
