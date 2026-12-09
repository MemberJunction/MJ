/**
 * @fileoverview AI Agent Session lifecycle substrate (server-side, record + janitor layer).
 *
 * Exposes the session-record lifecycle manager, the orphan-reconciliation janitor, and the
 * host-instance identity (`hostname:port:pid:bootId`) the janitor matches sessions by, which the
 * realtime bridge engine is given for its bridge rows too (`BindBridgeEngineHostInstance`). The
 * audio/media (WebRTC) transport and the long-lived realtime agent run are deliberately **not**
 * part of this layer — they arrive in P5.
 *
 * @module @memberjunction/server
 */
import { LoadArtifactWorkspaceChannelServer, LoadCardsChannelServer, LoadWhiteboardChannelServer, LoadMeetingControlsChannelServer, LoadMediaChannelServer, LoadClientContextChannelServer, LoadClientOnlyChannelServer, LoadIdentityVerificationChannelServer, LoadInteractiveComponentChannelServer } from '@memberjunction/ai-agents';
import { LoadRemoteBrowserChannel } from '@memberjunction/remote-browser-server';
import { LoadSelfHostRemoteBrowser } from '@memberjunction/remote-browser-selfhost';
import { BindRemoteBrowserGoalEngine } from './remoteBrowserGoalEngine.js';

// Tree-shaking prevention: force the server-side channel plugin registrations
// (`@RegisterClass(BaseRealtimeChannelServer, ...)`) to execute on any static path that touches
// the session lifecycle — `SessionManager.CreateSession` resolves them via the ClassFactory.
LoadArtifactWorkspaceChannelServer();
LoadCardsChannelServer();
LoadWhiteboardChannelServer();
LoadMeetingControlsChannelServer();
LoadMediaChannelServer();
LoadClientContextChannelServer();
LoadClientOnlyChannelServer();
LoadIdentityVerificationChannelServer();
LoadInteractiveComponentChannelServer();
// Remote Browser native channel (client-direct): the lifecycle-only server channel plugin + the
// Self-Hosted Chrome backend driver (whose default runner launches a local headless Chromium via
// Playwright — pulled in transitively through the SelfHost package, documented and acceptable).
LoadRemoteBrowserChannel();
LoadSelfHostRemoteBrowser();
// Bind goal-driven browser control to MJ's computer-use engine (vision-model auto-selection, prompt-run
// logging, credential resolution). Without this, RunComputerUseGoal falls back to the bare base engine.
BindRemoteBrowserGoalEngine();

export * from './remoteBrowserGoalEngine.js';
export * from './HostInstance.js';
export * from './BridgeHostInstance.js';
export * from './SessionManager.js';
export * from './SessionJanitor.js';
export * from './SessionRunIDVerifier.js';
