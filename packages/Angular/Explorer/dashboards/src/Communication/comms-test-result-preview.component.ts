import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { CommsSendTestMessageOutput } from '@memberjunction/core-entities';
import {
  FormatSendTestResultHeadline,
  ResolveDefaultTestPreviewTab,
  type TestPreviewTab,
} from './comms-template-test.helpers';

/**
 * Shared result & sandboxed rendered-email preview card for `Communications.SendTestMessage`.
 * Used by both `CommsSendTestModalComponent` and `CommunicationsNewMessageResource`.
 */
@Component({
  selector: 'mj-comms-test-result-preview',
  standalone: true,
  imports: [MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './comms-test-result-preview.component.html',
  styleUrls: ['./comms-test-result-preview.component.css'],
})
export class CommsTestResultPreviewComponent {
  private _result: CommsSendTestMessageOutput | null = null;

  @Input()
  public set Result(value: CommsSendTestMessageOutput | null) {
    this._result = value;
    if (value) {
      this.ActivePreviewTab = ResolveDefaultTestPreviewTab(value);
    }
  }
  public get Result(): CommsSendTestMessageOutput | null {
    return this._result;
  }

  @Input() public FallbackToAddress = '';
  @Output() public OpenLogRequested = new EventEmitter<string>();

  public ActivePreviewTab: TestPreviewTab = 'text';

  public get Headline(): string {
    return FormatSendTestResultHeadline(this._result, this.FallbackToAddress);
  }

  public get HasRenderedPreview(): boolean {
    const r = this._result;
    return Boolean(r && (r.RenderedSubject || r.RenderedBody || r.RenderedHTMLBody));
  }

  public OnOpenLogClick(logId: string): void {
    this.OpenLogRequested.emit(logId);
  }
}
