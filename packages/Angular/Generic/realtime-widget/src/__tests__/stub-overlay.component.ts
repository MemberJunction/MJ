/**
 * A stand-in for MJ's `<mj-realtime-session-overlay>` in the widget's DOM tests. The real overlay needs the
 * media stack, so the widget's own contract (attributes, properties, methods, events, phase surfaces) is
 * tested against this stub, which records the inputs the widget hands it and lets a test fire `Ended` and
 * router-free card/navigation events.
 */
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { RealtimeOutputMode } from '@memberjunction/ai';
import type {
  RealtimeOpenAppEvent,
  RealtimeOpenEntityRecordEvent,
  RealtimeOpenUrlEvent,
  RealtimeRunProposedActionEvent,
  RealtimeToolPolicy
} from '@memberjunction/ai-core-plus';
import type { INotetakerAudioTap } from '@memberjunction/realtime-runtime';

@Component({
  selector: 'mj-realtime-session-overlay',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<div class="stub-overlay" ' +
    '[attr.data-chrome]="Chrome" ' +
    '[attr.data-agent]="AgentName" ' +
    '[attr.data-show-header]="ShowHeader" ' +
    '[attr.data-show-orb]="ShowOrb" ' +
    '[attr.data-show-transcript]="ShowTranscript" ' +
    '[attr.data-show-composer]="ShowComposer" ' +
    '[attr.data-show-channel-tabs]="ShowChannelTabs" ' +
    '[attr.data-show-surface-panel]="ShowSurfacePanel" ' +
    '[attr.data-output-mode]="OutputMode" ' +
    '[attr.data-tool-policy]="ToolPolicy"></div>'
})
export class StubRealtimeSessionOverlayComponent {
  @Input() AgentName = '';
  @Input() Chrome = 'orb';
  @Input() Compact: boolean | undefined;
  @Input() AllowTextReveal: boolean | undefined;
  @Input() AllowTyping: boolean | undefined;
  @Input() ShowHeader: boolean | undefined;
  @Input() ShowOrb: boolean | undefined;
  @Input() ShowTranscript: boolean | undefined;
  @Input() ShowComposer: boolean | undefined;
  @Input() ShowChannelTabs: boolean | undefined;
  @Input() ShowCaptionsControl: boolean | undefined;
  @Input() ShowDensityPicker: boolean | undefined;
  @Input() ShowMinimize: boolean | undefined;
  @Input() ShowEnd: boolean | undefined;
  @Input() ShowSurfacePanel: boolean | undefined;
  @Input() ShowChannels: boolean | undefined;
  @Input() ShowActivityRail: boolean | undefined;
  @Input() ShowDevLinks: boolean | undefined;
  @Input() AllowResize: boolean | undefined;
  @Input() OutputMode: RealtimeOutputMode | null = null;
  @Input() ToolPolicy: RealtimeToolPolicy | null = null;
  @Input() AllowedChannels: string[] | null = null;
  @Input() ExcludedChannels: string[] | null = null;
  @Input() ExternalAudioTap: INotetakerAudioTap | null = null;
  @Input() PreferredModelId: string | null = null;
  @Input() AgentIds: string[] | null = null;

  @Output() Ended = new EventEmitter<void>();
  @Output() OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();
  @Output() OpenApp = new EventEmitter<RealtimeOpenAppEvent>();
  @Output() OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();
  @Output() RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();
}
