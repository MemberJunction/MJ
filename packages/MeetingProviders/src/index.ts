// Engine
export * from './engine/meeting-provider-engine.js';

// Base classes, credential resolution, transcript parsing, and recording sync
export * from './base/transcript-parsing.js';
export * from './base/meeting-provider-credentials.js';
export * from './base/transcript-persistence-store.js';
export * from './base/meeting-recording-types.js';
export * from './base/meeting-recording-naming.js';
export * from './base/meeting-recording-download.js';
export * from './base/base-meeting-provider.js';
export * from './base/base-transcript-source.js';
export * from './base/meeting-recording-sync.service.js';

// Concrete meeting platform providers
export * from './providers/zoom/index.js';
export * from './providers/teams/index.js';
export * from './providers/google-meet/index.js';
export * from './providers/attached-file/index.js';
export * from './providers/mj-meet/index.js';

// Generalized Graph Engine contributor & derived edge provider for Notetaker
export * from './graph/notetaker-edge-provider.js';
export * from './graph/notetaker-graph-contributor.js';

import { RegisterNotetakerGraphContributor } from './graph/notetaker-graph-contributor.js';
RegisterNotetakerGraphContributor();
