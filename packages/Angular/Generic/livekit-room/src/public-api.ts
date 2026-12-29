/*
 * Public API Surface of @memberjunction/ng-livekit-room
 *
 * A full-featured, framework-portable Angular LiveKit room UI. All components are standalone — import
 * the ones you need directly. The core room logic + types live in `@memberjunction/livekit-room-core`;
 * import those from there (not re-exported here, per MJ package rules).
 */

export * from './lib/livekit-room.component';
export * from './lib/livekit-room-slots';
export * from './lib/components/livekit-participant-tile.component';
export * from './lib/components/livekit-participant-audio.component';
export * from './lib/components/livekit-control-bar.component';
export * from './lib/components/livekit-chat-panel.component';
export * from './lib/components/livekit-captions-panel.component';
export * from './lib/components/livekit-device-menu.component';
export * from './lib/components/livekit-participants-panel.component';
export * from './lib/components/livekit-connection-overlay.component';
export * from './lib/components/livekit-audio-meter.component';
export * from './lib/components/livekit-prejoin.component';
export * from './lib/components/livekit-agent-state.component';
export * from './lib/components/livekit-turn-state.component';
export * from './lib/components/livekit-whiteboard-surface.component';
export * from './lib/diagnostics/livekit-diagnostics-drawer.component';
export * from './lib/shortcuts/livekit-shortcuts-overlay.component';
export * from './lib/shortcuts/meeting-shortcuts';
export * from './lib/livekit-room-logic';
export * from './lib/livekit-turn-state-logic';
export * from './lib/whiteboard-sync';
export * from './lib/models';
export * from './lib/widgets/index';
