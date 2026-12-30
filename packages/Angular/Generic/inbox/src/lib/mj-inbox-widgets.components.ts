import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnDestroy,
  ViewChild,
} from '@angular/core';
import {
  CreateFailClosedGovernancePolicy,
} from '@memberjunction/inbox-core';
import {
  MJInboxAttachModalController,
  MJInboxAttachmentPreviewModalController,
  MJInboxChannelRegistryController,
  MJInboxComposeModalController,
  MJInboxComposerController,
  MJInboxRulesController,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  type InboxAttachModalControllerOptions,
  type InboxAttachmentContentFetcher,
  type InboxAttachmentContentViewMode,
  type InboxAttachmentPreviewItem,
  type InboxAttachmentPreviewModalControllerOptions,
  type InboxChannelRegistryControllerOptions,
  type InboxComposeModalControllerOptions,
  type InboxComposerControllerOptions,
  type InboxRulesControllerOptions,
  type InboxThreadDetailControllerOptions,
  type InboxThreadListControllerOptions,
} from '@memberjunction/inbox-core/dom';

const DEFAULT_GOV = {
  EffectivePolicy: CreateFailClosedGovernancePolicy(),
  LockedByTier: {},
  AppliedPolicyIDs: [],
};

/** Pure L1A Angular wrapper mounting {@link MJInboxThreadListController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-thread-list',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-thread-list' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxThreadListComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxThreadListController | null = null;
  private options: InboxThreadListControllerOptions = {
    Threads: [],
    ActiveView: 'inbox',
    SelectedThreadID: null,
    UnreadOnly: false,
    Density: 'comfortable',
  };

  @Input()
  public set Options(value: InboxThreadListControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxThreadListControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxThreadListController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxThreadDetailController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-thread-detail',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-thread-detail' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxThreadDetailComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxThreadDetailController | null = null;
  private options: InboxThreadDetailControllerOptions = { Thread: null };

  @Input()
  public set Options(value: InboxThreadDetailControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxThreadDetailControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxThreadDetailController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxComposerController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-composer',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-composer' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxComposerComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxComposerController | null = null;
  private options: InboxComposerControllerOptions = { Thread: null, Governance: DEFAULT_GOV };

  @Input()
  public set Options(value: InboxComposerControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxComposerControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxComposerController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxComposeModalController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-compose-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-compose-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxComposeModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxComposeModalController | null = null;
  private options: InboxComposeModalControllerOptions = {
    IsOpen: false,
    Accounts: [],
    RecipientCandidates: [],
    Governance: DEFAULT_GOV,
  };

  @Input()
  public set Options(value: InboxComposeModalControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxComposeModalControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxComposeModalController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxAttachModalController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-attach-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-attach-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxAttachModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxAttachModalController | null = null;
  private options: InboxAttachModalControllerOptions = {
    IsOpen: false,
    Thread: null,
    Sinks: [],
    Targets: [],
  };

  @Input()
  public set Options(value: InboxAttachModalControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxAttachModalControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxAttachModalController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxChannelRegistryController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-channel-registry-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-channel-registry-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxChannelRegistryModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxChannelRegistryController | null = null;
  private options: InboxChannelRegistryControllerOptions = {
    IsOpen: false,
    ChannelTypes: [],
    Accounts: [],
  };

  @Input()
  public set Options(value: InboxChannelRegistryControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxChannelRegistryControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxChannelRegistryController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxAttachmentPreviewModalController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-attachment-preview-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-attachment-preview-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxAttachmentPreviewModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxAttachmentPreviewModalController | null = null;
  private options: InboxAttachmentPreviewModalControllerOptions = { IsOpen: false };

  @Input()
  public set Options(value: InboxAttachmentPreviewModalControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxAttachmentPreviewModalControllerOptions {
    return this.options;
  }

  public OpenPreview(item: InboxAttachmentPreviewItem, fetcher?: InboxAttachmentContentFetcher): void {
    this.controller?.OpenPreview(item, fetcher);
  }

  public Close(): void {
    this.controller?.Close();
  }

  public GetContentViewMode(): InboxAttachmentContentViewMode {
    return this.controller?.GetContentViewMode() ?? 'preview';
  }

  public SetContentViewMode(mode: InboxAttachmentContentViewMode): void {
    this.controller?.SetContentViewMode(mode);
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxAttachmentPreviewModalController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJInboxRulesController}. */
@Component({
  standalone: true,
  selector: 'mj-inbox-rules-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-inbox-rules-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxRulesModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxRulesController | null = null;
  private options: InboxRulesControllerOptions = {
    IsOpen: false,
    Mode: 'rules',
    Rules: [],
    Governance: DEFAULT_GOV,
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    Threads: [],
    ChannelTypes: [],
  };

  @Input()
  public set Options(value: InboxRulesControllerOptions | null | undefined) {
    if (!value) return;
    this.options = value;
    this.controller?.Update(value);
  }
  public get Options(): InboxRulesControllerOptions {
    return this.options;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxRulesController(this.options);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}
