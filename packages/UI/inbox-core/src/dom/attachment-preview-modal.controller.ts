/**
 * L1 Vanilla DOM Controller #9: `MJInboxAttachmentPreviewModalController` (`MJInboxAttachmentPreviewModal`).
 * Sleek, accessible, keyboard-navigable (`Esc` closes) provider-abstracted Attachment Preview Modal
 * backed by `Inbox.GetAttachmentContent` (`{ Name, ContentType, Base64Content, SizeBytes }`).
 *
 * Security & Modern Web Guidance compliance:
 * - Native `<dialog closedby="any">` opened via `showModal()` (with graceful fallback for jsdom & Safari `closedby`)
 * - Zero `innerHTML` / `document.write` anywhere in preview OR print paths
 * - `image/svg+xml` rendered exclusively inside `<img src="data:image/svg+xml;base64,...">`, never inline SVG DOM
 * - PDF magic-header verified (`%PDF-`) and rendered via HiDPI PDF.js canvas toolbar/zoom viewer with unsandboxed `blob:` iframe fallback (no `sandbox=""` blocking Chromium's PDF plugin) + Download CTA
 * - Spreadsheets (`.xlsx`, `.xls`, `.csv`, `.tsv`) parsed safely into bounded multi-sheet tabular grid with sticky header
 * - Text / JSON / Markdown / Code / HTML-source decoded via `TextDecoder` into `<pre><code>.textContent`
 * - DOCX extracted safely via zero-dep bounded ZIP XML parser with clean Office fallback card
 */

import {
  BuildSafeImageDataUrl,
  BuildSandboxedHtmlPreviewDocument,
  ClassifyAttachmentForPreview,
  DEFAULT_MEDIA_PLAYBACK_RATES,
  DecodeAttachmentText,
  DecodeBase64ToBytes,
  ExtractDocxParagraphs,
  InferAttachmentSourceLabel,
  IsSafeAudioMime,
  IsSafeVideoMime,
  IsValidPdfBytes,
  NextMediaPlaybackRate,
  ValidateSafeHttpsUrl,
  type InboxAttachmentPreviewDescriptor,
  type InboxAttachmentPreviewKind,
  type InboxDecodedTextPreview,
  type InboxDocxPreviewResult,
} from '../engines/attachment-preview.engine.js';
import type { InboxMediaPlaybackCoordinator } from '../engines/media-attachment-cache.engine.js';
import {
  ParseMarkdownDocument,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
} from '../engines/markdown-preview.engine.js';
import {
  ParseSpreadsheetAttachment,
  type InboxSpreadsheetPreviewModel,
  type InboxSpreadsheetSheetModel,
} from '../engines/spreadsheet-preview.engine.js';
import type {
  InboxAttachmentContentResult,
  InboxAttachmentKind,
  InboxAttachmentModel,
  InboxMessageModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateInboxIconButton,
  FormatAttachmentSize,
  InboxDomListenerBag,
} from './dom-helpers.js';

interface PdfJsViewportShim {
  width: number;
  height: number;
}

interface PdfJsRenderTaskShim {
  promise: Promise<void>;
  cancel(): void;
}

interface PdfJsPageProxyShim {
  getViewport(params: { scale: number }): PdfJsViewportShim;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfJsViewportShim;
  }): PdfJsRenderTaskShim;
}

interface PdfJsDocumentProxyShim {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageProxyShim>;
  destroy(): Promise<void> | void;
}

interface PdfJsLibShim {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(source: { data: Uint8Array }): { promise: Promise<PdfJsDocumentProxyShim> };
}

let cachedPdfJsPromise: Promise<PdfJsLibShim> | null = null;

function loadPdfJs(): Promise<PdfJsLibShim> {
  if (!cachedPdfJsPromise) {
    // Genuine bundle-size deferral (AGENTS.md §8 #3): pdfjs-dist is heavy and only needed
    // when the user opens a PDF attachment in the inline preview pane.
    cachedPdfJsPromise = import('pdfjs-dist').then((mod) => {
      const lib = mod as unknown as PdfJsLibShim;
      if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = '/assets/pdf.worker.min.mjs';
      }
      return lib;
    });
  }
  return cachedPdfJsPromise;
}

/** Discrete zoom multipliers offered by the inline PDF canvas viewer toolbar. */
const PDF_ZOOM_STEPS: ReadonlyArray<number> = Object.freeze([0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0]);

/** Base scale (CSS px per PDF point at 100% zoom) matching MJ's PDF artifact viewer. */
const PDF_BASE_SCALE = 1.35; // readable default size for a 480px–680px side-by-side preview pane

/** Deferred cleanup delay for browser-triggered Blob download URLs in milliseconds. */
const BLOB_DOWNLOAD_REVOKE_DELAY_MS = 10_000; // allows browser download manager to consume blob before revocation

/** Safety timeout removing a hidden print iframe if `afterprint` never fires. */
const PRINT_IFRAME_CLEANUP_DELAY_MS = 60_000; // bounds detached hidden print iframe lifetime

/** Async attachment fetcher contract matching `Inbox.GetAttachmentContent`. */
export type InboxAttachmentContentFetcher = (
  messageID: string,
  attachmentID: string,
) => Promise<InboxAttachmentContentResult>;

/** Descriptor passed into {@link MJInboxAttachmentPreviewModalController.OpenPreview}. */
export interface InboxAttachmentPreviewItem {
  MessageID?: string;
  AttachmentID?: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  ContentBase64?: string | null;
  ExternalUrl?: string | null;
  SourceLabel?: string | null;
  AttachmentKind?: InboxAttachmentKind | null;
}

/** Structured payload emitted to optional custom print hook / hidden-iframe printer. */
export interface InboxAttachmentPreviewPrintPayload {
  FileName: string;
  Kind: InboxAttachmentPreviewKind;
  ContentType: string;
  TextContent?: string;
  Paragraphs?: ReadonlyArray<string>;
  ImageDataUrl?: string;
  PdfBlobUrl?: string;
}

/** Active content view mode for HTML and Markdown attachment previews. */
export type InboxAttachmentContentViewMode = 'preview' | 'source';

/** Presentation surface for {@link MJInboxAttachmentPreviewModalController}. */
export type InboxAttachmentPreviewPresentation = 'modal' | 'pane';

/** Configuration passed into {@link MJInboxAttachmentPreviewModalController}. */
export interface InboxAttachmentPreviewModalControllerOptions {
  IsOpen: boolean;
  /** Render as a slide-in side-by-side pane (`'pane'`) or centered `<dialog>` (`'modal'`, default). */
  Presentation?: InboxAttachmentPreviewPresentation;
  /** Whether the side-by-side pane is currently widened for reading long documents. */
  IsExpandedWidth?: boolean;
  /** Invoked when the user toggles wide/normal width in `'pane'` mode. */
  OnToggleExpandedWidth?: () => void;
  /** Invoked whenever open state transitions (`true` on open, `false` on close). */
  OnOpenChange?: (isOpen: boolean) => void;
  OnClose?: () => void;
  /** Shared media playback coordinator so Preview Pane playback pauses inline thread tiles. */
  PlaybackCoordinator?: InboxMediaPlaybackCoordinator;
  OnDownload?: (fileName: string, contentType: string, bytes: Uint8Array) => void;
  OnPrint?: (payload: InboxAttachmentPreviewPrintPayload) => void;
}

let modalTitleInstanceSeq = 0;

/** Standalone L1 Vanilla DOM Attachment Preview Modal controller. */
// mj-ui-layers-allow: mounted internally by MJInboxWorkspaceController and MJInboxThreadDetailController (both consumed by @memberjunction/ng-inbox)
export class MJInboxAttachmentPreviewModalController {
  private container: HTMLElement | null = null;
  private dialogEl: HTMLDialogElement | null = null;
  private paneEl: HTMLElement | null = null;
  private options: InboxAttachmentPreviewModalControllerOptions;
  private readonly dialogListeners = new InboxDomListenerBag();
  private readonly contentListeners = new InboxDomListenerBag();
  private readonly titleId = `mj-inbox-att-preview-title-${++modalTitleInstanceSeq}`;

  private item: InboxAttachmentPreviewItem | null = null;
  private fetcher: InboxAttachmentContentFetcher | undefined;
  private descriptor: InboxAttachmentPreviewDescriptor | null = null;
  private rawBase64: string | null = null;
  private rawBytes: Uint8Array | null = null;
  private decodedText: InboxDecodedTextPreview | null = null;
  private sandboxedHtmlSrcdoc: string | null = null;
  private markdownBlocks: MarkdownBlockNode[] | null = null;
  private contentViewMode: InboxAttachmentContentViewMode = 'preview';
  private docxPreview: InboxDocxPreviewResult | null = null;
  private spreadsheetPreview: InboxSpreadsheetPreviewModel | null = null;
  private activeSheetIndex = 0;
  private pdfBlobUrl: string | null = null;
  private pdfValidBytes = false;
  private pdfDoc: PdfJsDocumentProxyShim | null = null;
  private pdfRenderTask: PdfJsRenderTaskShim | null = null;
  private pdfCurrentPage = 1;
  private pdfTotalPages = 0;
  private pdfZoomLevel = 1.0;
  private pdfFitWidth = true;
  private pdfMode: 'canvas' | 'iframe' = 'iframe';
  private pdfCanvasEl: HTMLCanvasElement | null = null;
  private imageDataUrl: string | null = null;
  private mediaBlobUrl: string | null = null;
  private mediaDecodeFailed = false;
  private mediaPlaybackDisposer: (() => void) | null = null;
  private externalReferenceUrl: string | null = null;
  private fallbackReason: string | null = null;
  private previewConvertedFrom: string | null = null;
  private imageZoomMode: 'fit' | 'actual' = 'fit';
  private isLoading = false;
  private errorMessage: string | null = null;
  private isNativeModalOpen = false;
  private isDestroyed = false;
  private openSeq = 0;
  private readonly activeBlobUrls = new Set<string>();
  private readonly activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private activePrintFrame: HTMLIFrameElement | null = null;

  constructor(options: InboxAttachmentPreviewModalControllerOptions = { IsOpen: false }) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    ClearEl(container);
    if (this.isPaneMode()) {
      this.createPaneShell(container.ownerDocument);
    } else {
      this.createDialogShell(container.ownerDocument);
    }
    this.Render();
  }

  private isPaneMode(): boolean {
    return this.options.Presentation === 'pane';
  }

  public Update(next: Partial<InboxAttachmentPreviewModalControllerOptions>): void {
    const prevExpanded = Boolean(this.options.IsExpandedWidth);
    const prevPresentation = this.options.Presentation;
    this.options = { ...this.options, ...next };
    if (next.IsOpen === false) {
      this.Close();
    } else {
      const presentationUnchanged =
        next.Presentation === undefined || next.Presentation === prevPresentation;
      const isActiveMediaPreview =
        this.options.IsOpen &&
        presentationUnchanged &&
        Boolean(this.mediaBlobUrl) &&
        !this.mediaDecodeFailed &&
        (this.descriptor?.Kind === 'video' || this.descriptor?.Kind === 'audio') &&
        Boolean((this.isPaneMode() ? this.paneEl : this.dialogEl)?.querySelector('video, audio'));
      if (isActiveMediaPreview) {
        this.syncExpandButtonInPlace();
        return;
      }
      this.Render();
      if (
        next.IsExpandedWidth !== undefined &&
        Boolean(next.IsExpandedWidth) !== prevExpanded &&
        this.pdfMode === 'canvas' &&
        this.pdfDoc &&
        this.pdfFitWidth
      ) {
        const seq = this.openSeq;
        const raf = this.container?.ownerDocument.defaultView?.requestAnimationFrame;
        if (typeof raf === 'function') {
          raf(() => {
            void this.renderActivePdfCanvasPage(seq);
          });
        } else {
          void this.renderActivePdfCanvasPage(seq);
        }
      }
    }
  }

  /** Open the preview modal for a thread message attachment (provider-abstracted via `Inbox.GetAttachmentContent`). */
  public OpenAttachment(
    message: Pick<InboxMessageModel, 'ID'>,
    attachment: InboxAttachmentModel,
    fetcher?: InboxAttachmentContentFetcher,
  ): void {
    this.OpenPreview(
      {
        MessageID: message.ID,
        AttachmentID: attachment.ID,
        FileName: attachment.FileName,
        ContentType: attachment.ContentType || 'application/octet-stream',
        SizeBytes: attachment.SizeBytes,
        ContentBase64: attachment.ContentBase64 ?? null,
        ExternalUrl: ValidateSafeHttpsUrl(attachment.ExternalUrl) ?? null,
        SourceLabel: attachment.SourceLabel ?? null,
        AttachmentKind: attachment.AttachmentKind ?? null,
      },
      fetcher,
    );
  }

  /** Open the preview modal for an arbitrary attachment descriptor and optional async fetcher. */
  public OpenPreview(
    item: InboxAttachmentPreviewItem,
    fetcher?: InboxAttachmentContentFetcher,
  ): void {
    this.openSeq++;
    const seq = this.openSeq;
    this.resetPreviewArtifacts();

    this.item = { ...item };
    this.fetcher = fetcher;
    this.descriptor = ClassifyAttachmentForPreview(item.FileName, item.ContentType);
    this.externalReferenceUrl = ValidateSafeHttpsUrl(item.ExternalUrl) ?? null;
    this.imageZoomMode = 'fit';
    this.contentViewMode = 'preview';
    this.errorMessage = null;
    const wasOpen = this.options.IsOpen;
    this.options.IsOpen = true;
    if (!wasOpen) {
      this.options.OnOpenChange?.(true);
    }

    if (item.ContentBase64) {
      this.isLoading = false;
      this.openDialogElement();
      void this.hydratePayload(seq, item.FileName, item.ContentType, item.ContentBase64, item.SizeBytes);
      return;
    }

    if (fetcher && item.MessageID && item.AttachmentID) {
      this.isLoading = true;
      this.openDialogElement();
      this.Render();
      void this.loadFromFetcher(seq, item.MessageID, item.AttachmentID, fetcher);
      return;
    }

    if (this.externalReferenceUrl) {
      this.isLoading = false;
      this.openDialogElement();
      this.Render();
      return;
    }

    this.isLoading = false;
    this.errorMessage = 'Attachment content is unavailable for preview.';
    this.openDialogElement();
    this.Render();
  }

  public Close(): void {
    const wasOpen = this.options.IsOpen;
    this.openSeq++;
    this.options.IsOpen = false;
    this.isLoading = false;
    this.resetPreviewArtifacts();
    this.closeDialogElement();
    this.Render();
    if (wasOpen) {
      this.options.OnOpenChange?.(false);
      this.options.OnClose?.();
    }
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public GetCurrentItem(): InboxAttachmentPreviewItem | null {
    return this.item ? { ...this.item } : null;
  }

  /** Active content view mode (`'preview'` or `'source'`) for HTML and Markdown previews. */
  public GetContentViewMode(): InboxAttachmentContentViewMode {
    return this.contentViewMode;
  }

  /** Switch content view mode (`'preview'` or `'source'`) and re-render immediately. */
  public SetContentViewMode(mode: InboxAttachmentContentViewMode): void {
    if (this.contentViewMode === mode) return;
    this.contentViewMode = mode;
    this.Render();
  }

  /** Stable case-preserving `messageId:attachmentId` key of the currently previewed attachment, or `null` when closed. */
  public GetActiveAttachmentKey(): string | null {
    if (!this.options.IsOpen || !this.item?.MessageID || !this.item?.AttachmentID) {
      return null;
    }
    return `${this.item.MessageID.trim()}:${this.item.AttachmentID.trim()}`;
  }

  public Render(): void {
    const hostEl = this.isPaneMode() ? this.paneEl : this.dialogEl;
    if (!this.container || !hostEl) return;
    this.disposeMediaPlaybackRegistration();
    this.contentListeners.Clear();
    ClearEl(hostEl);

    hostEl.dataset['open'] = String(this.options.IsOpen);
    if (this.isPaneMode()) {
      hostEl.hidden = !this.options.IsOpen;
    }
    if (!this.options.IsOpen || !this.item || !this.descriptor) {
      return;
    }

    const doc = this.container.ownerDocument;
    const shell = CreateEl(
      doc,
      'div',
      this.isPaneMode() ? 'mj-inbox-att-preview-shell mj-inbox-att-preview-shell--pane' : 'mj-inbox-att-preview-shell',
    );
    shell.append(this.buildHeader(doc, this.item, this.descriptor), this.buildBody(doc, this.item, this.descriptor));
    hostEl.appendChild(shell);

    if (this.isPaneMode() || !this.isNativeModalOpen) {
      this.contentListeners.Add(doc, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        if (keyEvt.defaultPrevented) return;
        if (keyEvt.key === 'Escape' && this.options.IsOpen) {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          if (this.isPaneMode() && this.options.IsExpandedWidth && this.options.OnToggleExpandedWidth) {
            this.options.OnToggleExpandedWidth();
            return;
          }
          this.Close();
        }
      });
    }
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.openSeq++;
    this.options.IsOpen = false;
    this.resetPreviewArtifacts();
    this.cleanupPrintFrame();
    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();
    this.closeDialogElement();
    this.contentListeners.Clear();
    this.dialogListeners.Clear();
    this.dialogEl = null;
    this.paneEl = null;
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private createPaneShell(doc: Document): void {
    this.dialogListeners.Clear();
    const pane = doc.createElement('aside');
    pane.className = 'mj-inbox-att-preview-pane';
    pane.setAttribute('role', 'region');
    pane.setAttribute('aria-labelledby', this.titleId);
    pane.dataset['testid'] = 'inbox-attachment-preview-pane';
    pane.dataset['open'] = 'false';
    pane.hidden = true;
    this.paneEl = pane;
    this.container?.appendChild(pane);
  }

  private createDialogShell(doc: Document): void {
    this.dialogListeners.Clear();
    const dialog = doc.createElement('dialog');
    dialog.className = 'mj-inbox-att-preview-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', this.titleId);
    dialog.dataset['testid'] = 'inbox-attachment-preview-modal';
    dialog.dataset['open'] = 'false';

    // Native <dialog> close event (Esc, light-dismiss closedby="any", or dialog.close()).
    this.dialogListeners.Add(dialog, 'close', () => {
      dialog.returnValue = '';
      this.isNativeModalOpen = false;
      if (this.options.IsOpen) {
        this.options.IsOpen = false;
        this.openSeq++;
        this.isLoading = false;
        this.resetPreviewArtifacts();
        this.Render();
        this.options.OnClose?.();
      }
    });

    // Mandatory Modern Web Guidance fallback for browsers without native `closedby="any"` (Safari / jsdom).
    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    if (!supportsClosedBy) {
      let pressedOutside = false;
      const isOutsideDialogBox = (evt: MouseEvent): boolean => {
        if (evt.target !== dialog) return false;
        const rect = dialog.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return true;
        return (
          evt.clientX < rect.left ||
          evt.clientX > rect.right ||
          evt.clientY < rect.top ||
          evt.clientY > rect.bottom
        );
      };
      this.dialogListeners.Add(dialog, 'pointerdown', (evt) => {
        pressedOutside = isOutsideDialogBox(evt as MouseEvent);
      });
      this.dialogListeners.Add(dialog, 'pointerup', (evt) => {
        if (pressedOutside && isOutsideDialogBox(evt as MouseEvent)) {
          this.Close();
        }
        pressedOutside = false;
      });
      this.dialogListeners.Add(dialog, 'click', (evt) => {
        if (isOutsideDialogBox(evt as MouseEvent)) {
          this.Close();
        }
      });
    }

    this.dialogEl = dialog;
    this.container?.appendChild(dialog);
  }

  private openDialogElement(): void {
    const dialog = this.dialogEl;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        try {
          dialog.showModal();
          this.isNativeModalOpen = true;
          return;
        } catch {
          // Fall back cleanly if dialog is detached or browser rejects showModal.
        }
      } else {
        this.isNativeModalOpen = true;
        return;
      }
    }
    // Fallback for test environments (jsdom) without native showModal().
    dialog.setAttribute('open', '');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    this.isNativeModalOpen = false;
  }

  private closeDialogElement(): void {
    const dialog = this.dialogEl;
    if (!dialog) return;
    this.isNativeModalOpen = false;
    if (typeof dialog.close === 'function' && dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
    dialog.removeAttribute('role');
    dialog.removeAttribute('aria-modal');
    dialog.returnValue = '';
  }

  private async loadFromFetcher(
    seq: number,
    messageID: string,
    attachmentID: string,
    fetcher: InboxAttachmentContentFetcher,
  ): Promise<void> {
    try {
      const res = await fetcher(messageID, attachmentID);
      if (this.isDestroyed || seq !== this.openSeq || !this.item) return;
      const safeReturnedUrl = ValidateSafeHttpsUrl(res.ExternalUrl) ?? this.externalReferenceUrl;
      this.fallbackReason = res.FallbackReason?.trim() || null;
      this.previewConvertedFrom = res.PreviewConvertedFrom?.trim() || null;
      if (res.Success && !res.Base64Content && safeReturnedUrl) {
        this.externalReferenceUrl = safeReturnedUrl;
        const nextName = res.Name?.trim() || this.item.FileName;
        const nextType = res.ContentType?.trim() || this.item.ContentType;
        this.item = { ...this.item, FileName: nextName, ContentType: nextType, ExternalUrl: safeReturnedUrl };
        this.descriptor = ClassifyAttachmentForPreview(nextName, nextType);
        this.isLoading = false;
        this.errorMessage = null;
        this.Render();
        return;
      }
      if (!res.Success || !res.Base64Content) {
        this.isLoading = false;
        this.errorMessage = res.ErrorMessage || 'Failed to load attachment content.';
        this.Render();
        return;
      }
      if (safeReturnedUrl) {
        this.externalReferenceUrl = safeReturnedUrl;
      }
      const nextName = res.Name?.trim() || this.item.FileName;
      const nextType = res.ContentType?.trim() || this.item.ContentType;
      const nextSize = typeof res.SizeBytes === 'number' && res.SizeBytes > 0 ? res.SizeBytes : this.item.SizeBytes;
      await this.hydratePayload(seq, nextName, nextType, res.Base64Content, nextSize);
    } catch (err) {
      if (this.isDestroyed || seq !== this.openSeq) return;
      this.isLoading = false;
      this.errorMessage = err instanceof Error ? err.message : 'Unable to load attachment.';
      this.Render();
    }
  }

  private async hydratePayload(
    seq: number,
    fileName: string,
    contentType: string,
    base64: string,
    sizeBytes: number,
  ): Promise<void> {
    const descriptor = ClassifyAttachmentForPreview(fileName, contentType);
    const bytes = DecodeBase64ToBytes(base64);
    const effectiveSize = sizeBytes > 0 ? sizeBytes : bytes.byteLength;

    if (this.item) {
      this.item = {
        ...this.item,
        FileName: fileName,
        ContentType: descriptor.NormalizedContentType,
        SizeBytes: effectiveSize,
        ContentBase64: base64,
      };
    }
    this.descriptor = descriptor;
    this.rawBase64 = base64;
    this.rawBytes = bytes;
    this.errorMessage = null;

    if (descriptor.Kind === 'image') {
      this.imageDataUrl = BuildSafeImageDataUrl(base64, descriptor.NormalizedContentType);
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'video' || descriptor.Kind === 'audio') {
      const safeMime =
        descriptor.Kind === 'video'
          ? IsSafeVideoMime(descriptor.NormalizedContentType)
          : IsSafeAudioMime(descriptor.NormalizedContentType);
      if (safeMime && bytes.byteLength > 0) {
        const blobUrl = this.createTrackedBlobUrl(bytes, descriptor.NormalizedContentType);
        const cleaned = base64.replace(/\s+/g, '');
        this.mediaBlobUrl = blobUrl ?? `data:${descriptor.NormalizedContentType};base64,${cleaned}`;
      } else {
        this.mediaBlobUrl = null;
    this.mediaDecodeFailed = false;
      }
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'pdf') {
      this.pdfValidBytes = IsValidPdfBytes(bytes);
      this.pdfBlobUrl = this.pdfValidBytes ? this.createTrackedBlobUrl(bytes, 'application/pdf') : null;
      this.pdfMode = 'iframe';
      this.pdfCurrentPage = 1;
      this.pdfTotalPages = 0;
      this.pdfZoomLevel = 1.0;
      this.pdfFitWidth = true;
      this.isLoading = false;
      this.Render();
      if (this.pdfValidBytes && this.canUseCanvasPdfRenderer()) {
        void this.tryInitPdfJsDocument(seq, bytes);
      }
      return;
    }

    if (descriptor.Kind === 'spreadsheet') {
      this.isLoading = true;
      this.Render();
      const parsedSheet = await ParseSpreadsheetAttachment(bytes, fileName, descriptor.NormalizedContentType);
      if (this.isDestroyed || seq !== this.openSeq) return;
      this.spreadsheetPreview = parsedSheet;
      this.activeSheetIndex = 0;
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'html') {
      this.decodedText = DecodeAttachmentText(bytes, false);
      this.sandboxedHtmlSrcdoc = BuildSandboxedHtmlPreviewDocument(this.decodedText.Text);
      this.markdownBlocks = null;
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'markdown') {
      this.decodedText = DecodeAttachmentText(bytes, false);
      this.markdownBlocks = ParseMarkdownDocument(this.decodedText.Text);
      this.sandboxedHtmlSrcdoc = null;
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'text') {
      this.decodedText = DecodeAttachmentText(bytes, descriptor.IsJson);
      this.isLoading = false;
      this.Render();
      return;
    }

    if (descriptor.Kind === 'docx') {
      this.isLoading = true;
      this.Render();
      const extracted = await ExtractDocxParagraphs(bytes);
      if (this.isDestroyed || seq !== this.openSeq) return;
      this.docxPreview = extracted;
      this.isLoading = false;
      this.Render();
      return;
    }

    this.isLoading = false;
    this.Render();
  }

  private createTrackedBlobUrl(bytes: Uint8Array, contentType: string): string | null {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return null;
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: contentType });
    const url = URL.createObjectURL(blob);
    this.activeBlobUrls.add(url);
    return url;
  }

  private canUseCanvasPdfRenderer(): boolean {
    if (!this.container) return false;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
      return false;
    }
    try {
      const testCanvas = this.container.ownerDocument.createElement('canvas');
      return typeof testCanvas.getContext === 'function' && testCanvas.getContext('2d') !== null;
    } catch {
      return false;
    }
  }

  private async tryInitPdfJsDocument(seq: number, bytes: Uint8Array): Promise<void> {
    try {
      const pdfjs = await loadPdfJs();
      if (this.isDestroyed || seq !== this.openSeq) return;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const docProxy = await pdfjs.getDocument({ data: copy }).promise;
      if (this.isDestroyed || seq !== this.openSeq) {
        void docProxy.destroy();
        return;
      }
      this.pdfDoc = docProxy;
      this.pdfTotalPages = Math.max(1, docProxy.numPages);
      this.pdfCurrentPage = 1;
      this.pdfMode = 'canvas';
      this.Render();
      await this.renderActivePdfCanvasPage(seq);
    } catch {
      // Keep clean unsandboxed blob: iframe viewer when PDF.js worker or document init fails.
      if (this.isDestroyed || seq !== this.openSeq) return;
      this.pdfDoc = null;
      this.pdfMode = 'iframe';
      this.Render();
    }
  }

  private async renderActivePdfCanvasPage(seq: number): Promise<void> {
    if (this.isDestroyed || seq !== this.openSeq || !this.pdfDoc || !this.pdfCanvasEl) return;
    if (this.pdfRenderTask) {
      try {
        this.pdfRenderTask.cancel();
      } catch {
        // Ignore cancellation errors.
      }
      this.pdfRenderTask = null;
    }
    try {
      const page = await this.pdfDoc.getPage(this.pdfCurrentPage);
      if (this.isDestroyed || seq !== this.openSeq || !this.pdfCanvasEl) return;
      const canvas = this.pdfCanvasEl;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        this.pdfMode = 'iframe';
        this.Render();
        return;
      }

      if (this.pdfFitWidth) {
        const natural = page.getViewport({ scale: PDF_BASE_SCALE });
        const stage = canvas.closest<HTMLElement>('.mj-inbox-pdf-canvas-stage');
        const availWidth = Math.max(240, (stage?.clientWidth ?? 440) - 32);
        if (natural.width > 0) {
          this.pdfZoomLevel = Math.max(0.5, Math.min(2.5, availWidth / natural.width));
        }
      }

      const dpr = Math.max(1, Math.min(3, this.container?.ownerDocument.defaultView?.devicePixelRatio ?? 1));
      const viewport = page.getViewport({ scale: PDF_BASE_SCALE * this.pdfZoomLevel * dpr });
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const cssW = viewport.width / dpr;
      const cssH = viewport.height / dpr;
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const task = page.render({ canvasContext: ctx, viewport });
      this.pdfRenderTask = task;
      await task.promise;
      if (this.pdfRenderTask === task) {
        this.pdfRenderTask = null;
      }
      this.syncPdfToolbarReadout();
    } catch {
      if (this.isDestroyed || seq !== this.openSeq) return;
      this.pdfRenderTask = null;
    }
  }

  private syncPdfToolbarReadout(): void {
    const zoomEl = this.container?.querySelector<HTMLElement>('[data-testid="inbox-pdf-zoom-label"]');
    if (zoomEl) {
      zoomEl.textContent = `${Math.round(this.pdfZoomLevel * 100)}%`;
    }
    const pageEl = this.container?.querySelector<HTMLElement>('[data-testid="inbox-pdf-page-label"]');
    if (pageEl) {
      pageEl.textContent = `${this.pdfCurrentPage} / ${this.pdfTotalPages}`;
    }
  }

  private resetPreviewArtifacts(): void {
    this.mediaDecodeFailed = false;
    this.rawBase64 = null;
    this.rawBytes = null;
    this.decodedText = null;
    this.sandboxedHtmlSrcdoc = null;
    this.markdownBlocks = null;
    this.contentViewMode = 'preview';
    this.docxPreview = null;
    this.spreadsheetPreview = null;
    this.activeSheetIndex = 0;
    this.pdfBlobUrl = null;
    this.pdfValidBytes = false;
    this.pdfCanvasEl = null;
    if (this.pdfRenderTask) {
      try {
        this.pdfRenderTask.cancel();
      } catch {
        // Ignore cancellation error on teardown.
      }
      this.pdfRenderTask = null;
    }
    if (this.pdfDoc) {
      try {
        void this.pdfDoc.destroy();
      } catch {
        // Ignore cleanup error.
      }
      this.pdfDoc = null;
    }
    this.pdfCurrentPage = 1;
    this.pdfTotalPages = 0;
    this.pdfZoomLevel = 1.0;
    this.pdfFitWidth = true;
    this.pdfMode = 'iframe';
    this.imageDataUrl = null;
    this.mediaBlobUrl = null;
    this.disposeMediaPlaybackRegistration();
    this.externalReferenceUrl = null;
    this.fallbackReason = null;
    this.previewConvertedFrom = null;
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of this.activeBlobUrls) {
        URL.revokeObjectURL(url);
      }
    }
    this.activeBlobUrls.clear();
  }

  private buildHeader(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
  ): HTMLElement {
    const header = CreateEl(doc, 'header', 'mj-inbox-att-preview-header');

    const titleGroup = CreateEl(doc, 'div', 'mj-inbox-att-preview-title-group');
    const iconBadge = CreateEl(doc, 'span', 'mj-inbox-att-preview-icon-badge');
    const icon = CreateEl(doc, 'i', descriptor.IconClass);
    icon.setAttribute('aria-hidden', 'true');
    iconBadge.appendChild(icon);

    const metaWrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-title-meta');
    const heading = CreateEl(doc, 'h1', 'mj-inbox-att-preview-title', item.FileName);
    heading.id = this.titleId;
    heading.title = item.FileName;

    const badges = CreateEl(doc, 'div', 'mj-inbox-att-preview-badges');
    if (item.SizeBytes > 0) {
      const sizeBadge = CreateEl(doc, 'span', 'mj-inbox-pill', FormatAttachmentSize(item.SizeBytes));
      sizeBadge.dataset['testid'] = 'inbox-att-preview-size';
      badges.appendChild(sizeBadge);
    } else if (this.externalReferenceUrl) {
      const sourceLabel = item.SourceLabel || InferAttachmentSourceLabel(this.externalReferenceUrl) || 'External link';
      const sourceBadge = CreateEl(doc, 'span', 'mj-inbox-pill', sourceLabel);
      sourceBadge.dataset['testid'] = 'inbox-att-preview-source';
      badges.appendChild(sourceBadge);
    }
    const typeBadge = CreateEl(
      doc,
      'span',
      'mj-inbox-chip',
      this.previewConvertedFrom ? 'PDF Preview' : descriptor.KindLabel,
    );
    typeBadge.dataset['testid'] = 'inbox-att-preview-kind';
    badges.appendChild(typeBadge);
    metaWrap.append(heading, badges);
    titleGroup.append(iconBadge, metaWrap);

    const actions = CreateEl(doc, 'div', 'mj-inbox-att-preview-actions');
    const ready = !this.isLoading && !this.errorMessage && this.rawBytes !== null;

    if (ready && (descriptor.Kind === 'html' || descriptor.Kind === 'markdown')) {
      actions.appendChild(this.buildPreviewModeToggle(doc));
    }

    // MJ Convention: Primary action button sits leftmost before secondary actions and Close.
    if (ready || !this.externalReferenceUrl) {
      const downloadBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-att-preview-download');
      const dlIcon = CreateEl(doc, 'i', 'fa-solid fa-download');
      dlIcon.setAttribute('aria-hidden', 'true');
      downloadBtn.append(dlIcon, doc.createTextNode('Download'));
      downloadBtn.disabled = !ready;
      this.contentListeners.Add(downloadBtn, 'click', () => this.triggerDownload(doc));
      actions.appendChild(downloadBtn);
    }

    if (this.externalReferenceUrl) {
      const openExt = doc.createElement('a');
      openExt.className = ready ? 'mj-inbox-btn-secondary' : 'mj-inbox-btn-primary';
      openExt.href = this.externalReferenceUrl;
      openExt.target = '_blank';
      openExt.rel = 'noopener noreferrer';
      openExt.dataset['testid'] = 'inbox-att-preview-open-external';
      const extIcon = CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square');
      extIcon.setAttribute('aria-hidden', 'true');
      const sourceName = item.SourceLabel || InferAttachmentSourceLabel(this.externalReferenceUrl);
      openExt.append(extIcon, doc.createTextNode(sourceName ? `Open in ${sourceName}` : 'Open link'));
      actions.appendChild(openExt);
    }

    if (this.canPrintCurrentPreview(descriptor, ready)) {
      const printBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', '', 'inbox-att-preview-print');
      const printIcon = CreateEl(doc, 'i', 'fa-solid fa-print');
      printIcon.setAttribute('aria-hidden', 'true');
      printBtn.append(printIcon, doc.createTextNode('Print'));
      this.contentListeners.Add(printBtn, 'click', () => this.triggerPrint(doc));
      actions.appendChild(printBtn);
    }

    if (ready && descriptor.Kind === 'image' && this.imageDataUrl) {
      const zoomBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        this.imageZoomMode === 'fit' ? '100%' : 'Fit',
        'inbox-att-preview-zoom',
      );
      zoomBtn.setAttribute('aria-pressed', String(this.imageZoomMode === 'actual'));
      zoomBtn.title = this.imageZoomMode === 'fit' ? 'View actual size' : 'Fit image to modal';
      this.contentListeners.Add(zoomBtn, 'click', () => {
        this.imageZoomMode = this.imageZoomMode === 'fit' ? 'actual' : 'fit';
        this.Render();
      });
      actions.appendChild(zoomBtn);
    }

    if (this.isPaneMode() && this.options.OnToggleExpandedWidth) {
      const isExpanded = Boolean(this.options.IsExpandedWidth);
      const expandBtn = CreateBtn(
        doc,
        isExpanded
          ? 'mj-inbox-btn-secondary mj-inbox-att-preview-expand-btn'
          : 'mj-inbox-btn-subtle mj-inbox-att-preview-expand-btn',
        '',
        'inbox-att-preview-expand',
      );
      expandBtn.setAttribute('aria-pressed', String(isExpanded));
      expandBtn.setAttribute(
        'aria-label',
        isExpanded ? 'Collapse to side-by-side split view' : 'Expand preview to full width',
      );
      expandBtn.title = isExpanded
        ? 'Back to split view (Esc)'
        : 'Expand preview to full reading width';
      const expandIcon = CreateEl(
        doc,
        'i',
        isExpanded
          ? 'fa-solid fa-down-left-and-up-right-to-center'
          : 'fa-solid fa-up-right-and-down-left-from-center',
      );
      expandIcon.setAttribute('aria-hidden', 'true');
      expandBtn.append(
        expandIcon,
        doc.createTextNode(isExpanded ? 'Back to Split View' : 'Expand'),
      );
      this.contentListeners.Add(expandBtn, 'click', () => {
        this.options.OnToggleExpandedWidth?.();
      });
      actions.appendChild(expandBtn);
    }

    const closeBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-xmark',
      'Close attachment preview',
      'inbox-att-preview-close',
    );
    if (!this.isPaneMode()) {
      closeBtn.setAttribute('autofocus', '');
    }
    this.contentListeners.Add(closeBtn, 'click', () => this.Close());
    actions.appendChild(closeBtn);

    header.append(titleGroup, actions);
    return header;
  }

  private buildPreviewModeToggle(doc: Document): HTMLElement {
    const group = CreateEl(doc, 'div', 'mj-inbox-att-preview-mode-toggle');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Document preview mode');
    group.dataset['testid'] = 'inbox-att-preview-mode-toggle';

    const previewBtn = CreateBtn(doc, 'mj-inbox-att-preview-mode-btn', '', 'inbox-att-preview-mode-preview');
    previewBtn.setAttribute('aria-pressed', String(this.contentViewMode === 'preview'));
    const eyeIcon = CreateEl(doc, 'i', 'fa-solid fa-eye');
    eyeIcon.setAttribute('aria-hidden', 'true');
    previewBtn.append(eyeIcon, doc.createTextNode('Preview'));
    this.contentListeners.Add(previewBtn, 'click', () => this.SetContentViewMode('preview'));

    const sourceBtn = CreateBtn(doc, 'mj-inbox-att-preview-mode-btn', '', 'inbox-att-preview-mode-source');
    sourceBtn.setAttribute('aria-pressed', String(this.contentViewMode === 'source'));
    const codeIcon = CreateEl(doc, 'i', 'fa-solid fa-code');
    codeIcon.setAttribute('aria-hidden', 'true');
    sourceBtn.append(codeIcon, doc.createTextNode('Source'));
    this.contentListeners.Add(sourceBtn, 'click', () => this.SetContentViewMode('source'));

    group.append(previewBtn, sourceBtn);
    return group;
  }

  private canPrintCurrentPreview(
    descriptor: InboxAttachmentPreviewDescriptor,
    ready: boolean,
  ): boolean {
    if (!ready || !descriptor.CanPrint) return false;
    if (descriptor.Kind === 'image') return Boolean(this.imageDataUrl);
    if (descriptor.Kind === 'pdf') return Boolean(this.pdfBlobUrl);
    if (descriptor.Kind === 'spreadsheet') return Boolean(this.spreadsheetPreview && this.spreadsheetPreview.Sheets.length > 0);
    if (descriptor.Kind === 'html') return this.decodedText !== null;
    if (descriptor.Kind === 'markdown') return this.decodedText !== null;
    if (descriptor.Kind === 'text') return this.decodedText !== null;
    if (descriptor.Kind === 'docx') return Boolean(this.docxPreview && this.docxPreview.Paragraphs.length > 0);
    return false;
  }

  private buildBody(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
  ): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-att-preview-body');

    if (this.isLoading) {
      const state = CreateEl(doc, 'div', 'mj-inbox-att-preview-state');
      state.dataset['testid'] = 'inbox-att-preview-loading';
      const spin = CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin mj-inbox-att-preview-state-icon');
      spin.setAttribute('aria-hidden', 'true');
      state.append(spin, CreateEl(doc, 'p', 'mj-inbox-att-preview-state-title', `Loading ${item.FileName}...`));
      body.appendChild(state);
      return body;
    }

    if (this.errorMessage) {
      body.appendChild(this.buildErrorState(doc, item));
      return body;
    }

    if (!this.rawBytes && this.externalReferenceUrl) {
      body.appendChild(this.buildExternalReferenceCard(doc, item, descriptor, this.externalReferenceUrl));
      return body;
    }

    switch (descriptor.Kind) {
      case 'image':
        body.appendChild(this.buildImagePreview(doc, item));
        break;
      case 'video':
        body.appendChild(this.buildVideoPreview(doc, item));
        break;
      case 'audio':
        body.appendChild(this.buildAudioPreview(doc, item));
        break;
      case 'pdf':
        body.appendChild(this.buildPdfPreview(doc, item));
        break;
      case 'spreadsheet':
        body.appendChild(this.buildSpreadsheetPreview(doc, item, descriptor));
        break;
      case 'html':
        body.appendChild(
          this.contentViewMode === 'source'
            ? this.buildTextPreview(doc)
            : this.buildHtmlPreview(doc, item),
        );
        break;
      case 'markdown':
        body.appendChild(
          this.contentViewMode === 'source'
            ? this.buildTextPreview(doc)
            : this.buildMarkdownPreview(doc),
        );
        break;
      case 'text':
        body.appendChild(this.buildTextPreview(doc));
        break;
      case 'docx':
        body.appendChild(this.buildDocxPreview(doc, item, descriptor));
        break;
      default:
        body.appendChild(this.buildUnsupportedCard(doc, item, descriptor));
        break;
    }

    return body;
  }

  private buildErrorState(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    const state = CreateEl(doc, 'div', 'mj-inbox-att-preview-state');
    state.dataset['testid'] = 'inbox-att-preview-error';
    state.setAttribute('role', 'alert');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation mj-inbox-att-preview-state-icon');
    icon.setAttribute('aria-hidden', 'true');
    state.append(
      icon,
      CreateEl(doc, 'p', 'mj-inbox-att-preview-state-title', 'Unable to preview attachment'),
      CreateEl(doc, 'p', 'mj-inbox-att-preview-state-sub', this.errorMessage ?? 'Unknown error.'),
    );
    if (this.fetcher && item.MessageID && item.AttachmentID) {
      const retryBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Retry', 'inbox-att-preview-retry');
      this.contentListeners.Add(retryBtn, 'click', () => {
        this.OpenPreview({ ...item, ContentBase64: null }, this.fetcher);
      });
      state.appendChild(retryBtn);
    }
    return state;
  }

  private buildImagePreview(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    if (!this.imageDataUrl) {
      return this.buildUnsupportedCard(
        doc,
        item,
        this.descriptor ?? ClassifyAttachmentForPreview(item.FileName, item.ContentType),
      );
    }
    const stage = CreateEl(doc, 'div', 'mj-inbox-att-preview-image-stage');
    stage.dataset['zoom'] = this.imageZoomMode;
    const img = doc.createElement('img');
    img.className = 'mj-inbox-att-preview-img';
    img.dataset['testid'] = 'inbox-att-preview-image';
    img.dataset['zoom'] = this.imageZoomMode;
    img.src = this.imageDataUrl;
    img.alt = item.FileName;
    img.decoding = 'async';
    this.contentListeners.Add(img, 'click', () => {
      this.imageZoomMode = this.imageZoomMode === 'fit' ? 'actual' : 'fit';
      this.Render();
    });
    stage.appendChild(img);
    return stage;
  }

  private disposeMediaPlaybackRegistration(): void {
    if (this.mediaPlaybackDisposer) {
      this.mediaPlaybackDisposer();
      this.mediaPlaybackDisposer = null;
    }
  }

  /** Update the Preview Pane expand/collapse header button in place without recreating playing media elements. */
  private syncExpandButtonInPlace(): void {
    const hostEl = this.isPaneMode() ? this.paneEl : this.dialogEl;
    if (!hostEl) return;
    const expandBtn = hostEl.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-expand"]');
    if (!expandBtn) return;
    const doc = hostEl.ownerDocument;
    const isExpanded = Boolean(this.options.IsExpandedWidth);
    expandBtn.className = isExpanded
      ? 'mj-inbox-btn-secondary mj-inbox-att-preview-expand-btn'
      : 'mj-inbox-btn-subtle mj-inbox-att-preview-expand-btn';
    expandBtn.setAttribute('aria-pressed', String(isExpanded));
    expandBtn.setAttribute(
      'aria-label',
      isExpanded ? 'Collapse to side-by-side split view' : 'Expand preview to full width',
    );
    expandBtn.title = isExpanded
      ? 'Back to split view (Esc)'
      : 'Expand preview to full reading width';
    ClearEl(expandBtn);
    const expandIcon = CreateEl(
      doc,
      'i',
      isExpanded
        ? 'fa-solid fa-down-left-and-up-right-to-center'
        : 'fa-solid fa-up-right-and-down-left-from-center',
    );
    expandIcon.setAttribute('aria-hidden', 'true');
    expandBtn.append(
      expandIcon,
      doc.createTextNode(isExpanded ? 'Back to Split View' : 'Expand'),
    );
  }

  private bindPreviewMediaCoordinator(mediaEl: HTMLMediaElement, key: string): void {
    const coordinator = this.options.PlaybackCoordinator;
    if (!coordinator) return;
    this.disposeMediaPlaybackRegistration();
    this.mediaPlaybackDisposer = coordinator.Register(key, () => {
      if (!mediaEl.paused) {
        try {
          mediaEl.pause();
        } catch {
          // Ignore jsdom unimplemented pause errors.
        }
      }
    });
    this.contentListeners.Add(mediaEl, 'play', () => coordinator.NotifyPlay(key));
    this.contentListeners.Add(mediaEl, 'pause', () => coordinator.NotifyPause(key));
    this.contentListeners.Add(mediaEl, 'ended', () => coordinator.NotifyPause(key));
  }

  private handlePreviewMediaDecodeError(
    doc: Document,
    stage: HTMLElement,
    item: InboxAttachmentPreviewItem,
    coordKey: string,
  ): void {
    this.mediaDecodeFailed = true;
    this.options.PlaybackCoordinator?.NotifyPause(coordKey);
    this.disposeMediaPlaybackRegistration();
    ClearEl(stage);
    stage.appendChild(
      this.buildUnsupportedCard(
        doc,
        item,
        this.descriptor ?? ClassifyAttachmentForPreview(item.FileName, item.ContentType),
      ),
    );
  }

  private buildVideoPreview(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    if (!this.mediaBlobUrl || this.mediaDecodeFailed) {
      return this.buildUnsupportedCard(
        doc,
        item,
        this.descriptor ?? ClassifyAttachmentForPreview(item.FileName, item.ContentType),
      );
    }
    const stage = CreateEl(doc, 'div', 'mj-inbox-att-preview-video-stage');
    const video = doc.createElement('video');
    video.className = 'mj-inbox-att-preview-video';
    video.dataset['testid'] = 'inbox-att-preview-video';
    video.src = this.mediaBlobUrl;
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-label', `Video preview: ${item.FileName}`);
    const coordKey = `preview::${this.GetActiveAttachmentKey() ?? item.FileName}`;
    this.bindPreviewMediaCoordinator(video, coordKey);
    this.contentListeners.Add(video, 'error', () => {
      this.handlePreviewMediaDecodeError(doc, stage, item, coordKey);
    });
    stage.appendChild(video);
    return stage;
  }

  private buildAudioPreview(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    if (!this.mediaBlobUrl || this.mediaDecodeFailed) {
      return this.buildUnsupportedCard(
        doc,
        item,
        this.descriptor ?? ClassifyAttachmentForPreview(item.FileName, item.ContentType),
      );
    }
    const stage = CreateEl(doc, 'div', 'mj-inbox-att-preview-audio-stage');
    const card = CreateEl(doc, 'div', 'mj-inbox-att-preview-audio-card');

    const headerRow = CreateEl(doc, 'div', 'mj-inbox-att-preview-audio-head');
    const iconWrap = CreateEl(doc, 'span', 'mj-inbox-att-preview-audio-icon');
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(CreateEl(doc, 'i', 'fa-solid fa-music'));
    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-audio-meta');
    titleWrap.append(
      CreateEl(doc, 'strong', 'mj-inbox-att-preview-audio-name', item.FileName),
      CreateEl(
        doc,
        'span',
        'mj-inbox-att-preview-audio-sub',
        [this.descriptor?.NormalizedContentType, item.SizeBytes > 0 ? FormatAttachmentSize(item.SizeBytes) : null]
          .filter(Boolean)
          .join(' · '),
      ),
    );
    headerRow.append(iconWrap, titleWrap);

    const audio = doc.createElement('audio');
    audio.className = 'mj-inbox-att-preview-audio';
    audio.dataset['testid'] = 'inbox-att-preview-audio';
    audio.src = this.mediaBlobUrl;
    audio.controls = true;
    audio.preload = 'metadata';
    audio.setAttribute('aria-label', `Audio preview: ${item.FileName}`);
    const coordKey = `preview::${this.GetActiveAttachmentKey() ?? item.FileName}`;
    this.bindPreviewMediaCoordinator(audio, coordKey);
    this.contentListeners.Add(audio, 'error', () => {
      this.handlePreviewMediaDecodeError(doc, stage, item, coordKey);
    });

    let rate = DEFAULT_MEDIA_PLAYBACK_RATES[0] ?? 1;
    const speedBar = CreateEl(doc, 'div', 'mj-inbox-att-preview-audio-speed-row');
    speedBar.appendChild(CreateEl(doc, 'span', 'mj-inbox-att-preview-audio-speed-label', 'Playback speed'));
    const speedBtn = CreateBtn(doc, 'mj-inbox-audio-speed-btn', `${rate}x`, 'inbox-att-preview-audio-speed');
    this.contentListeners.Add(speedBtn, 'click', () => {
      rate = NextMediaPlaybackRate(rate);
      speedBtn.textContent = `${rate}x`;
      audio.playbackRate = rate;
    });
    speedBar.appendChild(speedBtn);

    card.append(headerRow, audio, speedBar);
    stage.appendChild(card);
    return stage;
  }

  private buildPdfPreview(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-pdf-wrap');
    if (this.pdfMode === 'canvas' && this.pdfDoc) {
      const seq = this.openSeq;
      const toolbar = CreateEl(doc, 'div', 'mj-inbox-pdf-toolbar');
      toolbar.dataset['testid'] = 'inbox-pdf-toolbar';

      const navGroup = CreateEl(doc, 'div', 'mj-inbox-pdf-toolbar-group');
      const prevBtn = CreateInboxIconButton(doc, 'fa-solid fa-chevron-left', 'Previous page', 'inbox-pdf-prev-page');
      prevBtn.disabled = this.pdfCurrentPage <= 1;
      this.contentListeners.Add(prevBtn, 'click', () => {
        if (this.pdfCurrentPage > 1) {
          this.pdfCurrentPage--;
          this.Render();
          void this.renderActivePdfCanvasPage(seq);
        }
      });
      const pageLabel = CreateEl(
        doc,
        'span',
        'mj-inbox-pdf-toolbar-readout',
        `${this.pdfCurrentPage} / ${this.pdfTotalPages}`,
      );
      pageLabel.dataset['testid'] = 'inbox-pdf-page-label';
      const nextBtn = CreateInboxIconButton(doc, 'fa-solid fa-chevron-right', 'Next page', 'inbox-pdf-next-page');
      nextBtn.disabled = this.pdfCurrentPage >= this.pdfTotalPages;
      this.contentListeners.Add(nextBtn, 'click', () => {
        if (this.pdfCurrentPage < this.pdfTotalPages) {
          this.pdfCurrentPage++;
          this.Render();
          void this.renderActivePdfCanvasPage(seq);
        }
      });
      navGroup.append(prevBtn, pageLabel, nextBtn);

      const zoomGroup = CreateEl(doc, 'div', 'mj-inbox-pdf-toolbar-group');
      const zoomOutBtn = CreateInboxIconButton(doc, 'fa-solid fa-minus', 'Zoom out', 'inbox-pdf-zoom-out');
      zoomOutBtn.disabled = this.pdfZoomLevel <= PDF_ZOOM_STEPS[0]!;
      this.contentListeners.Add(zoomOutBtn, 'click', () => {
        this.pdfFitWidth = false;
        const lower = [...PDF_ZOOM_STEPS].reverse().find((z) => z < this.pdfZoomLevel - 0.01);
        if (lower !== undefined) {
          this.pdfZoomLevel = lower;
          this.Render();
          void this.renderActivePdfCanvasPage(seq);
        }
      });
      const zoomLabel = CreateEl(
        doc,
        'span',
        'mj-inbox-pdf-toolbar-readout',
        `${Math.round(this.pdfZoomLevel * 100)}%`,
      );
      zoomLabel.dataset['testid'] = 'inbox-pdf-zoom-label';
      const zoomInBtn = CreateInboxIconButton(doc, 'fa-solid fa-plus', 'Zoom in', 'inbox-pdf-zoom-in');
      zoomInBtn.disabled = this.pdfZoomLevel >= PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]!;
      this.contentListeners.Add(zoomInBtn, 'click', () => {
        this.pdfFitWidth = false;
        const higher = PDF_ZOOM_STEPS.find((z) => z > this.pdfZoomLevel + 0.01);
        if (higher !== undefined) {
          this.pdfZoomLevel = higher;
          this.Render();
          void this.renderActivePdfCanvasPage(seq);
        }
      });
      const fitBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Fit', 'inbox-pdf-zoom-fit');
      fitBtn.setAttribute('aria-pressed', String(this.pdfFitWidth));
      this.contentListeners.Add(fitBtn, 'click', () => {
        this.pdfFitWidth = true;
        this.Render();
        void this.renderActivePdfCanvasPage(seq);
      });
      zoomGroup.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn);
      toolbar.append(navGroup, zoomGroup);
      wrap.appendChild(toolbar);

      const stage = CreateEl(doc, 'div', 'mj-inbox-pdf-canvas-stage');
      stage.dataset['testid'] = 'inbox-att-preview-pdf';
      const canvas = doc.createElement('canvas');
      canvas.className = 'mj-inbox-pdf-canvas';
      canvas.dataset['testid'] = 'inbox-pdf-canvas';
      canvas.setAttribute('aria-label', `${item.FileName} page ${this.pdfCurrentPage}`);
      this.pdfCanvasEl = canvas;
      stage.appendChild(canvas);
      wrap.appendChild(stage);
      return wrap;
    }

    if (this.pdfBlobUrl && this.pdfValidBytes) {
      // Unsandboxed blob:application/pdf iframe (PDF magic bytes %PDF- verified above):
      // Chromium blocks its built-in PDF viewer plugin inside sandbox="" frames, showing a sad-page icon.
      const frame = doc.createElement('iframe');
      frame.className = 'mj-inbox-att-preview-pdf-frame';
      frame.dataset['testid'] = 'inbox-att-preview-pdf';
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.title = item.FileName;
      frame.src = this.pdfBlobUrl;
      wrap.appendChild(frame);
    } else {
      wrap.appendChild(
        this.buildUnsupportedCard(
          doc,
          item,
          this.descriptor ?? ClassifyAttachmentForPreview(item.FileName, item.ContentType),
          this.pdfValidBytes
            ? undefined
            : 'This file does not have a valid PDF header for inline preview. Download it to inspect locally.',
        ),
      );
    }

    const fallbackBar = CreateEl(doc, 'div', 'mj-inbox-att-preview-fallback-bar');
    fallbackBar.appendChild(
      CreateEl(
        doc,
        'span',
        'mj-inbox-att-preview-fallback-note',
        'If your browser blocks inline PDF rendering, download the file directly.',
      ),
    );
    const dlBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Download PDF',
      'inbox-att-preview-pdf-fallback-download',
    );
    this.contentListeners.Add(dlBtn, 'click', () => this.triggerDownload(doc));
    fallbackBar.appendChild(dlBtn);
    wrap.appendChild(fallbackBar);
    return wrap;
  }

  private buildSpreadsheetPreview(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
  ): HTMLElement {
    const workbook = this.spreadsheetPreview;
    if (!workbook || workbook.Sheets.length === 0) {
      return this.buildUnsupportedCard(
        doc,
        item,
        descriptor,
        `Spreadsheet ready to download (${FormatAttachmentSize(item.SizeBytes)}). Unable to parse tabular rows for inline preview.`,
        'inbox-att-preview-spreadsheet-fallback',
      );
    }

    const clampedIdx = Math.max(0, Math.min(this.activeSheetIndex, workbook.Sheets.length - 1));
    this.activeSheetIndex = clampedIdx;
    const sheet: InboxSpreadsheetSheetModel = workbook.Sheets[clampedIdx]!;

    const wrap = CreateEl(doc, 'div', 'mj-inbox-sheet-preview');
    wrap.dataset['testid'] = 'inbox-att-preview-spreadsheet';

    if (workbook.Sheets.length > 1) {
      const tabBar = CreateEl(doc, 'div', 'mj-inbox-sheet-tabs');
      tabBar.setAttribute('role', 'tablist');
      tabBar.setAttribute('aria-label', 'Worksheets');
      tabBar.dataset['testid'] = 'inbox-sheet-tabs';
      for (let i = 0; i < workbook.Sheets.length; i++) {
        const s = workbook.Sheets[i]!;
        const tab = CreateBtn(doc, 'mj-inbox-sheet-tab', s.Name, `inbox-sheet-tab-${i}`);
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(i === clampedIdx));
        this.contentListeners.Add(tab, 'click', () => {
          if (this.activeSheetIndex !== i) {
            this.activeSheetIndex = i;
            this.Render();
          }
        });
        tabBar.appendChild(tab);
      }
      wrap.appendChild(tabBar);
    }

    const metaParts: string[] = [
      `${sheet.TotalRows.toLocaleString()} row${sheet.TotalRows === 1 ? '' : 's'}`,
      `${sheet.TotalCols.toLocaleString()} column${sheet.TotalCols === 1 ? '' : 's'}`,
    ];
    if (sheet.TruncatedRows || sheet.TruncatedCols || workbook.TruncatedSheets) {
      const capReasons: string[] = [];
      if (sheet.TruncatedRows) capReasons.push(`first ${sheet.Rows.length.toLocaleString()} rows`);
      if (sheet.TruncatedCols) capReasons.push(`first ${sheet.Headers.length.toLocaleString()} cols`);
      if (workbook.TruncatedSheets) capReasons.push(`first ${workbook.Sheets.length} sheets`);
      metaParts.push(`Showing ${capReasons.join(', ')} — download for full workbook`);
    }
    const metaBar = CreateEl(doc, 'div', 'mj-inbox-sheet-meta', metaParts.join(' · '));
    metaBar.dataset['testid'] = 'inbox-sheet-meta';
    wrap.appendChild(metaBar);

    if (sheet.Headers.length === 0) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-att-preview-state');
      empty.appendChild(CreateEl(doc, 'p', 'mj-inbox-att-preview-state-sub', `Worksheet "${sheet.Name}" is empty.`));
      wrap.appendChild(empty);
      return wrap;
    }

    const scroll = CreateEl(doc, 'div', 'mj-inbox-sheet-scroll');
    const table = doc.createElement('table');
    table.className = 'mj-inbox-sheet-table';
    table.dataset['testid'] = 'inbox-sheet-table';

    const thead = doc.createElement('thead');
    const headerRow = doc.createElement('tr');
    const cornerTh = doc.createElement('th');
    cornerTh.className = 'mj-inbox-sheet-row-num';
    cornerTh.scope = 'col';
    cornerTh.textContent = '#';
    headerRow.appendChild(cornerTh);

    for (let c = 0; c < sheet.Headers.length; c++) {
      const th = doc.createElement('th');
      th.scope = 'col';
      th.textContent = sheet.Headers[c] ?? '';
      if (sheet.ColumnAlignments[c] === 'right') {
        th.dataset['align'] = 'right';
      }
      headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    for (let r = 0; r < sheet.Rows.length; r++) {
      const rowData = sheet.Rows[r]!;
      const tr = doc.createElement('tr');
      const numCell = doc.createElement('td');
      numCell.className = 'mj-inbox-sheet-row-num';
      numCell.textContent = String(r + 1);
      tr.appendChild(numCell);
      for (let c = 0; c < sheet.Headers.length; c++) {
        const td = doc.createElement('td');
        const cellVal = rowData[c] ?? '';
        td.textContent = cellVal;
        td.title = cellVal;
        if (sheet.ColumnAlignments[c] === 'right') {
          td.dataset['align'] = 'right';
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    scroll.appendChild(table);
    wrap.appendChild(scroll);
    return wrap;
  }

  private buildHtmlPreview(doc: Document, item: InboxAttachmentPreviewItem): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-html-wrap');
    const frame = doc.createElement('iframe');
    frame.className = 'mj-inbox-att-preview-html-frame';
    frame.dataset['testid'] = 'inbox-att-preview-html-frame';
    // Strictly empty sandbox="" — ZERO allow-scripts, ZERO allow-same-origin, ZERO allow-forms,
    // ZERO allow-popups, ZERO allow-top-navigation. Combined with strict CSP meta & pre-stripping.
    frame.setAttribute('sandbox', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = item.FileName;
    frame.srcdoc = this.sandboxedHtmlSrcdoc ?? BuildSandboxedHtmlPreviewDocument(this.decodedText?.Text ?? '');
    wrap.appendChild(frame);

    if (this.decodedText?.Truncated) {
      const notice = CreateEl(
        doc,
        'div',
        'mj-inbox-att-preview-fallback-bar',
        `Showing first ${this.decodedText.Text.length.toLocaleString()} of ${this.decodedText.TotalChars.toLocaleString()} characters. Download the file to view the full HTML document.`,
      );
      notice.dataset['testid'] = 'inbox-att-preview-truncated-notice';
      wrap.appendChild(notice);
    }
    return wrap;
  }

  private buildMarkdownPreview(doc: Document): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-markdown-wrap');
    const article = CreateEl(doc, 'article', 'mj-inbox-att-preview-markdown');
    article.dataset['testid'] = 'inbox-att-preview-markdown';

    const blocks = this.markdownBlocks ?? [];
    if (blocks.length === 0) {
      article.appendChild(CreateEl(doc, 'p', 'mj-inbox-att-preview-state-sub', 'This Markdown document is empty.'));
    } else {
      appendMarkdownBlocksDom(doc, blocks, article);
    }
    wrap.appendChild(article);

    if (this.decodedText?.Truncated) {
      const notice = CreateEl(
        doc,
        'div',
        'mj-inbox-att-preview-fallback-bar',
        `Showing first ${this.decodedText.Text.length.toLocaleString()} of ${this.decodedText.TotalChars.toLocaleString()} characters. Download the file to view the full Markdown document.`,
      );
      notice.dataset['testid'] = 'inbox-att-preview-truncated-notice';
      wrap.appendChild(notice);
    }
    return wrap;
  }

  private buildTextPreview(doc: Document): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-att-preview-text-wrap');
    const pre = CreateEl(doc, 'pre', 'mj-inbox-att-preview-pre');
    pre.dataset['testid'] = 'inbox-att-preview-text';
    const code = CreateEl(doc, 'code');
    code.textContent = this.decodedText?.Text ?? '';
    pre.appendChild(code);
    wrap.appendChild(pre);

    if (this.decodedText?.Truncated) {
      const notice = CreateEl(
        doc,
        'div',
        'mj-inbox-att-preview-fallback-bar',
        `Showing first ${this.decodedText.Text.length.toLocaleString()} of ${this.decodedText.TotalChars.toLocaleString()} characters. Download the file to view the full contents.`,
      );
      notice.dataset['testid'] = 'inbox-att-preview-truncated-notice';
      wrap.appendChild(notice);
    }
    return wrap;
  }

  private buildDocxPreview(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
  ): HTMLElement {
    if (!this.docxPreview || this.docxPreview.Paragraphs.length === 0) {
      return this.buildUnsupportedCard(
        doc,
        item,
        descriptor,
        'Word document ready to download. Open in Microsoft Word or a compatible viewer for full formatting.',
        'inbox-att-preview-docx-card',
      );
    }

    const paper = CreateEl(doc, 'article', 'mj-inbox-att-preview-docx');
    paper.dataset['testid'] = 'inbox-att-preview-docx';
    const metaStrip = CreateEl(
      doc,
      'div',
      'mj-inbox-att-preview-docx-meta',
      `Word Document · ${FormatAttachmentSize(item.SizeBytes)} · ${this.docxPreview.Paragraphs.length} paragraph${this.docxPreview.Paragraphs.length === 1 ? '' : 's'} extracted`,
    );
    paper.appendChild(metaStrip);

    const content = CreateEl(doc, 'div', 'mj-inbox-att-preview-docx-content');
    for (const para of this.docxPreview.Paragraphs) {
      content.appendChild(CreateEl(doc, 'p', 'mj-inbox-att-preview-docx-p', para));
    }
    paper.appendChild(content);

    if (this.docxPreview.Truncated) {
      paper.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-att-preview-fallback-bar',
          'Showing preview excerpt. Download the .docx file to view the complete document.',
        ),
      );
    }
    return paper;
  }

  private buildExternalReferenceCard(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
    safeExternalUrl: string,
  ): HTMLElement {
    const card = CreateEl(doc, 'div', 'mj-inbox-att-preview-state');
    card.dataset['testid'] = 'inbox-att-preview-external-card';
    const sourceLabel = item.SourceLabel || InferAttachmentSourceLabel(safeExternalUrl) || 'cloud storage';
    const icon = CreateEl(doc, 'i', `${descriptor.IconClass} mj-inbox-att-preview-state-icon`);
    icon.setAttribute('aria-hidden', 'true');
    const title = CreateEl(doc, 'p', 'mj-inbox-att-preview-state-title', item.FileName);
    const details = CreateEl(
      doc,
      'p',
      'mj-inbox-att-preview-state-sub',
      this.fallbackReason ||
        `${descriptor.KindLabel} hosted in ${sourceLabel}. Open the file directly in a new tab to view or download it.`,
    );
    if (this.fallbackReason) {
      details.dataset['testid'] = 'inbox-att-preview-fallback-reason';
    }
    const openLink = doc.createElement('a');
    openLink.className = 'mj-inbox-btn-primary';
    openLink.href = safeExternalUrl;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.dataset['testid'] = 'inbox-att-preview-card-open-external';
    const openIcon = CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square');
    openIcon.setAttribute('aria-hidden', 'true');
    openLink.append(openIcon, doc.createTextNode(`Open in ${sourceLabel}`));
    card.append(icon, title, details, openLink);
    return card;
  }

  private buildUnsupportedCard(
    doc: Document,
    item: InboxAttachmentPreviewItem,
    descriptor: InboxAttachmentPreviewDescriptor,
    message?: string,
    testId = 'inbox-att-preview-unsupported',
  ): HTMLElement {
    const card = CreateEl(doc, 'div', 'mj-inbox-att-preview-state');
    card.dataset['testid'] = testId;
    const icon = CreateEl(doc, 'i', `${descriptor.IconClass} mj-inbox-att-preview-state-icon`);
    icon.setAttribute('aria-hidden', 'true');
    const title = CreateEl(doc, 'p', 'mj-inbox-att-preview-state-title', item.FileName);
    const details = CreateEl(
      doc,
      'p',
      'mj-inbox-att-preview-state-sub',
      message ??
        `Inline preview isn't available for ${descriptor.KindLabel} (${descriptor.NormalizedContentType}, ${FormatAttachmentSize(item.SizeBytes)}).`,
    );
    const dlBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-att-preview-card-download');
    const dlIcon = CreateEl(doc, 'i', 'fa-solid fa-download');
    dlIcon.setAttribute('aria-hidden', 'true');
    dlBtn.append(dlIcon, doc.createTextNode(`Download ${item.FileName}`));
    this.contentListeners.Add(dlBtn, 'click', () => this.triggerDownload(doc));
    card.append(icon, title, details, dlBtn);
    return card;
  }

  private triggerDownload(doc: Document): void {
    if (!this.item || !this.rawBytes || !this.descriptor) return;
    if (this.options.OnDownload) {
      this.options.OnDownload(this.item.FileName, this.descriptor.NormalizedContentType, this.rawBytes);
      return;
    }
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;

    const copy = new Uint8Array(this.rawBytes.byteLength);
    copy.set(this.rawBytes);
    const blob = new Blob([copy], { type: this.descriptor.NormalizedContentType });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = this.item.FileName;
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    doc.body.appendChild(link);
    link.click();
    link.remove();

    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      URL.revokeObjectURL(url);
    }, BLOB_DOWNLOAD_REVOKE_DELAY_MS);
    this.activeTimers.add(timer);
  }

  private triggerPrint(doc: Document): void {
    if (!this.item || !this.descriptor) return;
    const activeSheet =
      this.spreadsheetPreview && this.spreadsheetPreview.Sheets[this.activeSheetIndex]
        ? this.spreadsheetPreview.Sheets[this.activeSheetIndex]
        : null;
    const spreadsheetText = activeSheet
      ? [activeSheet.Headers.join('\t'), ...activeSheet.Rows.map((r) => r.join('\t'))].join('\n')
      : undefined;
    const payload: InboxAttachmentPreviewPrintPayload = {
      FileName: this.item.FileName,
      Kind: this.descriptor.Kind,
      ContentType: this.descriptor.NormalizedContentType,
      ...(this.decodedText ? { TextContent: this.decodedText.Text } : {}),
      ...(spreadsheetText ? { TextContent: spreadsheetText } : {}),
      ...(this.docxPreview ? { Paragraphs: this.docxPreview.Paragraphs } : {}),
      ...(this.imageDataUrl ? { ImageDataUrl: this.imageDataUrl } : {}),
      ...(this.pdfBlobUrl ? { PdfBlobUrl: this.pdfBlobUrl } : {}),
    };
    if (this.options.OnPrint) {
      this.options.OnPrint(payload);
      return;
    }
    this.printViaHiddenIframe(doc, payload);
  }

  private printViaHiddenIframe(doc: Document, payload: InboxAttachmentPreviewPrintPayload): void {
    this.cleanupPrintFrame();
    const frame = doc.createElement('iframe');
    frame.className = 'mj-inbox-att-preview-print-frame';
    frame.dataset['testid'] = 'inbox-att-preview-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.position = 'fixed';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.style.opacity = '0';
    frame.style.pointerEvents = 'none';
    this.activePrintFrame = frame;

    const scheduleCleanup = (): void => {
      const timer = setTimeout(() => {
        this.activeTimers.delete(timer);
        if (this.activePrintFrame === frame) {
          this.cleanupPrintFrame();
        }
      }, PRINT_IFRAME_CLEANUP_DELAY_MS);
      this.activeTimers.add(timer);
    };

    const runPrint = (): void => {
      const win = frame.contentWindow;
      if (!win) {
        this.cleanupPrintFrame();
        return;
      }
      win.addEventListener(
        'afterprint',
        () => {
          if (this.activePrintFrame === frame) {
            this.cleanupPrintFrame();
          }
        },
        { once: true },
      );
      try {
        win.focus();
        win.print();
      } catch {
        // Ignore print failures in headless/non-interactive environments.
      }
      scheduleCleanup();
    };

    if (payload.Kind === 'pdf' && payload.PdfBlobUrl) {
      frame.addEventListener('load', () => runPrint(), { once: true });
      frame.src = payload.PdfBlobUrl;
      doc.body.appendChild(frame);
      scheduleCleanup();
      return;
    }

    doc.body.appendChild(frame);
    const frameDoc = frame.contentDocument;
    if (!frameDoc) {
      this.cleanupPrintFrame();
      return;
    }
    this.populatePrintDocumentSafely(frameDoc, payload, runPrint);
  }

  private populatePrintDocumentSafely(
    frameDoc: Document,
    payload: InboxAttachmentPreviewPrintPayload,
    onReady: () => void,
  ): void {
    frameDoc.title = payload.FileName;
    const style = frameDoc.createElement('style');
    style.textContent =
      'body{margin:20px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;line-height:1.5;}' +
      'h1{font-size:15px;margin:0 0 12px;word-break:break-word;}' +
      'pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;}' +
      'img{max-width:100%;height:auto;display:block;}' +
      'p{margin:0 0 10px;font-size:13px;}';
    frameDoc.head?.appendChild(style);
    if (!frameDoc.body) return;
    ClearEl(frameDoc.body);

    const heading = frameDoc.createElement('h1');
    heading.textContent = payload.FileName;
    frameDoc.body.appendChild(heading);

    if (payload.Kind === 'image' && payload.ImageDataUrl) {
      const img = frameDoc.createElement('img');
      img.alt = payload.FileName;
      img.addEventListener('load', () => onReady(), { once: true });
      img.addEventListener('error', () => onReady(), { once: true });
      img.src = payload.ImageDataUrl;
      frameDoc.body.appendChild(img);
      if (img.complete) {
        onReady();
      }
      return;
    }

    if (payload.Kind === 'docx' && payload.Paragraphs) {
      for (const para of payload.Paragraphs) {
        const p = frameDoc.createElement('p');
        p.textContent = para;
        frameDoc.body.appendChild(p);
      }
      onReady();
      return;
    }

    if (payload.Kind === 'markdown' && payload.TextContent !== undefined) {
      const blocks = ParseMarkdownDocument(payload.TextContent);
      appendMarkdownBlocksDom(frameDoc, blocks, frameDoc.body);
      onReady();
      return;
    }

    const pre = frameDoc.createElement('pre');
    pre.textContent = payload.TextContent ?? '';
    frameDoc.body.appendChild(pre);
    onReady();
  }

  private cleanupPrintFrame(): void {
    if (this.activePrintFrame) {
      this.activePrintFrame.remove();
      this.activePrintFrame = null;
    }
  }
}

function appendMarkdownBlocksDom(
  doc: Document,
  blocks: ReadonlyArray<MarkdownBlockNode>,
  parent: HTMLElement,
): void {
  for (const block of blocks) {
    switch (block.Kind) {
      case 'heading': {
        const el = doc.createElement(`h${block.Level}`);
        appendMarkdownInlinesDom(doc, block.Children, el);
        parent.appendChild(el);
        break;
      }
      case 'paragraph': {
        const p = doc.createElement('p');
        block.Lines.forEach((line, idx) => {
          if (idx > 0) p.appendChild(doc.createElement('br'));
          appendMarkdownInlinesDom(doc, line, p);
        });
        parent.appendChild(p);
        break;
      }
      case 'code': {
        const blockWrap = CreateEl(doc, 'div', 'mj-inbox-md-code-block');
        if (block.Language) {
          blockWrap.appendChild(CreateEl(doc, 'div', 'mj-inbox-md-code-lang', block.Language));
        }
        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        code.textContent = block.Code;
        pre.appendChild(code);
        blockWrap.appendChild(pre);
        parent.appendChild(blockWrap);
        break;
      }
      case 'hr': {
        parent.appendChild(doc.createElement('hr'));
        break;
      }
      case 'blockquote': {
        const bq = doc.createElement('blockquote');
        appendMarkdownBlocksDom(doc, block.Children, bq);
        parent.appendChild(bq);
        break;
      }
      case 'list': {
        const listEl = doc.createElement(block.Ordered ? 'ol' : 'ul');
        if (block.Ordered && block.Start > 1) {
          (listEl as HTMLOListElement).start = block.Start;
        }
        for (const item of block.Items) {
          const li = doc.createElement('li');
          if (item.Checked !== null) {
            li.className = 'mj-inbox-md-task-item';
            const check = CreateEl(
              doc,
              'span',
              item.Checked ? 'mj-inbox-md-task-box mj-inbox-md-task-box--checked' : 'mj-inbox-md-task-box',
            );
            check.setAttribute('aria-hidden', 'true');
            const icon = CreateEl(
              doc,
              'i',
              item.Checked ? 'fa-solid fa-check' : 'fa-regular fa-square',
            );
            check.appendChild(icon);
            const taskText = CreateEl(doc, 'span', 'mj-inbox-md-task-text');
            appendMarkdownInlinesDom(doc, item.Children, taskText);
            li.append(check, taskText);
          } else {
            appendMarkdownInlinesDom(doc, item.Children, li);
          }
          listEl.appendChild(li);
        }
        parent.appendChild(listEl);
        break;
      }
      case 'table': {
        const tableWrap = CreateEl(doc, 'div', 'mj-inbox-md-table-wrap');
        const table = doc.createElement('table');
        const thead = doc.createElement('thead');
        const headTr = doc.createElement('tr');
        block.Headers.forEach((h, idx) => {
          const th = doc.createElement('th');
          th.scope = 'col';
          th.dataset['align'] = block.Alignments[idx] ?? 'left';
          appendMarkdownInlinesDom(doc, h, th);
          headTr.appendChild(th);
        });
        thead.appendChild(headTr);
        table.appendChild(thead);

        const tbody = doc.createElement('tbody');
        for (const row of block.Rows) {
          const tr = doc.createElement('tr');
          row.forEach((cell, idx) => {
            const td = doc.createElement('td');
            td.dataset['align'] = block.Alignments[idx] ?? 'left';
            appendMarkdownInlinesDom(doc, cell, td);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        parent.appendChild(tableWrap);
        break;
      }
    }
  }
}

function appendMarkdownInlinesDom(
  doc: Document,
  inlines: ReadonlyArray<MarkdownInlineNode>,
  parent: HTMLElement,
): void {
  for (const node of inlines) {
    switch (node.Kind) {
      case 'text':
        parent.appendChild(doc.createTextNode(node.Text));
        break;
      case 'code': {
        const code = doc.createElement('code');
        code.textContent = node.Text;
        parent.appendChild(code);
        break;
      }
      case 'strong': {
        const strong = doc.createElement('strong');
        appendMarkdownInlinesDom(doc, node.Children, strong);
        parent.appendChild(strong);
        break;
      }
      case 'em': {
        const em = doc.createElement('em');
        appendMarkdownInlinesDom(doc, node.Children, em);
        parent.appendChild(em);
        break;
      }
      case 'del': {
        const del = doc.createElement('del');
        appendMarkdownInlinesDom(doc, node.Children, del);
        parent.appendChild(del);
        break;
      }
      case 'link': {
        const anchor = doc.createElement('a');
        anchor.href = node.Href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        appendMarkdownInlinesDom(doc, node.Children, anchor);
        parent.appendChild(anchor);
        break;
      }
      case 'image': {
        if (node.SafeHref) {
          const anchor = doc.createElement('a');
          anchor.className = 'mj-inbox-md-image-link';
          anchor.href = node.SafeHref;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.textContent = `[Image: ${node.Alt}]`;
          parent.appendChild(anchor);
        } else {
          parent.appendChild(CreateEl(doc, 'span', 'mj-inbox-md-image-alt', `[Image: ${node.Alt}]`));
        }
        break;
      }
    }
  }
}

export { MJInboxAttachmentPreviewModalController as MJInboxAttachmentPreviewModal };
