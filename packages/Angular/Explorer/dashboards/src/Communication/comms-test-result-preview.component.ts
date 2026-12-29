import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective, MJViewToggleComponent, type ViewToggleOption } from '@memberjunction/ng-ui-components';
import type { CommsSendTestMessageOutput } from '@memberjunction/core-entities';
import {
  FormatSendTestResultHeadline,
  ResolveDefaultTestPreviewTab,
  SanitizePreviewLinkUrl,
  type TestPreviewTab,
} from './comms-template-test.helpers';

const TEXT_TAB: ViewToggleOption = { key: 'text', label: 'Text' };
const HTML_TABS: ViewToggleOption[] = [
  { key: 'html-rendered', label: 'HTML Preview' },
  { key: 'html-source', label: 'HTML Source' },
];
const PREVIEW_TAB_KEYS: ReadonlySet<string> = new Set<TestPreviewTab>(['text', 'html-rendered', 'html-source']);

/**
 * Shared result & sandboxed rendered-email preview card for `Communications.SendTestMessage`.
 * Used by both `CommsSendTestModalComponent` and `CommunicationsNewMessageResource`.
 */
@Component({
  selector: 'mj-comms-test-result-preview',
  standalone: true,
  imports: [MJButtonDirective, MJViewToggleComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './comms-test-result-preview.component.html',
  styleUrls: ['./comms-test-result-preview.component.css'],
})
export class CommsTestResultPreviewComponent {
  private _result: CommsSendTestMessageOutput | null = null;

  @Input()
  public set Result(value: CommsSendTestMessageOutput | null) {
    this._result = value;
    this.PreviewTabOptions = value?.RenderedHTMLBody ? [TEXT_TAB, ...HTML_TABS] : [TEXT_TAB];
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
  /** The preview tabs on offer: the HTML tabs appear only when the result has an HTML body. */
  public PreviewTabOptions: ViewToggleOption[] = [TEXT_TAB];

  public get Headline(): string {
    return FormatSendTestResultHeadline(this._result, this.FallbackToAddress);
  }

  public get HasRenderedPreview(): boolean {
    const r = this._result;
    return Boolean(r && (r.RenderedSubject || r.RenderedBody || r.RenderedHTMLBody));
  }

  public get SafeUnsubscribeUrl(): string {
    return SanitizePreviewLinkUrl(this._result?.UnsubscribeUrl);
  }

  public get SafePreferenceCenterUrl(): string {
    return SanitizePreviewLinkUrl(this._result?.PreferenceCenterUrl);
  }

  public OnPreviewTabChange(key: string): void {
    if (PREVIEW_TAB_KEYS.has(key)) {
      this.ActivePreviewTab = key as TestPreviewTab;
    }
  }

  public OnOpenLogClick(logId: string): void {
    this.OpenLogRequested.emit(logId);
  }
}
