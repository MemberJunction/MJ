/**
 * Shared L1 DOM helpers for outbound file attachments:
 * - FileReader base64 conversion
 * - Crisp semantic-token attachment chip cards (icon badge, filename, size, remove button)
 * - Paperclip Attach File button + hidden file input
 * - Drag-and-drop dropzone wiring onto any composer surface
 *
 * Mounted identically by `MJInboxComposeModalController` and `MJInboxComposerController`
 * so `+ Compose` and inline/expanded Reply / Reply All / Forward stay 100% consistent.
 */

import {
  FormatAttachmentFileSize,
  ResolveAttachmentFileTone,
} from '../engines/outbound-attachments.engine.js';
import type { InboxAttachmentModel } from '../types/inbox-models.js';
import {
  CreateBtn,
  CreateEl,
  type InboxDomListenerBag,
} from './dom-helpers.js';

/** Options for rendering a single staged outbound attachment chip. */
export interface OutboundAttachmentChipOptions {
  Disabled: boolean;
  RemoveTestId: string;
  OnRemove: () => void;
}

/** Options for rendering the Attach File (`📎`) button + hidden `<input type="file">`. */
export interface AttachFileControlOptions {
  ButtonTestId: string;
  InputTestId: string;
  Disabled: boolean;
  Compact?: boolean;
  Label?: string;
  Tooltip?: string;
  OnFilesSelected: (files: FileList) => void;
}

/** Options for wiring drag-and-drop file attachment onto a composer surface. */
export interface ComposerDropZoneOptions {
  Enabled: boolean;
  IsDisabled: () => boolean;
  OnFilesDropped: (files: FileList) => void;
}

/** Convert a browser `File` into a clean unprefixed base64 string. */
export async function ReadFileToBase64(file: File): Promise<string> {
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000; // 32 KiB chunks avoid call-stack overflow on large files
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
      binary += String.fromCharCode(...slice);
    }
    if (typeof btoa === 'function') {
      return btoa(binary);
    }
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read file.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

/** Build a crisp staged outbound attachment chip with file-type icon, filename, formatted size, and `×` remove button. */
export function BuildOutboundAttachmentChip(
  doc: Document,
  listeners: InboxDomListenerBag,
  attachment: InboxAttachmentModel,
  options: OutboundAttachmentChipOptions,
): HTMLElement {
  const tone = ResolveAttachmentFileTone(attachment.FileName, attachment.ContentType);
  const chip = CreateEl(doc, 'div', 'mj-inbox-compose-att-chip');
  chip.dataset['fileTone'] = tone.Tone;

  const iconBadge = CreateEl(doc, 'span', 'mj-inbox-att-chip-icon');
  iconBadge.dataset['fileTone'] = tone.Tone;
  iconBadge.setAttribute('aria-hidden', 'true');
  iconBadge.appendChild(CreateEl(doc, 'i', tone.IconClass));

  const info = CreateEl(doc, 'span', 'mj-inbox-att-chip-info');
  const nameEl = CreateEl(doc, 'span', 'mj-inbox-att-chip-name', attachment.FileName);
  nameEl.title = attachment.FileName;
  const sizeEl = CreateEl(
    doc,
    'span',
    'mj-inbox-att-chip-size',
    FormatAttachmentFileSize(attachment.SizeBytes),
  );
  info.append(nameEl, sizeEl);

  const removeBtn = CreateBtn(doc, 'mj-inbox-att-chip-remove', '×', options.RemoveTestId);
  removeBtn.setAttribute('aria-label', `Remove attachment ${attachment.FileName}`);
  removeBtn.title = `Remove ${attachment.FileName}`;
  removeBtn.disabled = options.Disabled;
  listeners.Add(removeBtn, 'click', () => {
    if (options.Disabled) return;
    options.OnRemove();
  });

  chip.append(iconBadge, info, removeBtn);
  return chip;
}

/** Build a paperclip Attach File button paired with a hidden `<input type="file" multiple>`. */
export function BuildAttachFileControl(
  doc: Document,
  listeners: InboxDomListenerBag,
  options: AttachFileControlOptions,
): { Wrapper: HTMLElement; Button: HTMLButtonElement; Input: HTMLInputElement } {
  const wrapper = CreateEl(doc, 'span', 'mj-inbox-attach-control');

  const fileInput = doc.createElement('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.style.display = 'none';
  fileInput.dataset['testid'] = options.InputTestId;
  listeners.Add(fileInput, 'change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      options.OnFilesSelected(fileInput.files);
    }
    fileInput.value = '';
  });

  const btnClass = options.Compact
    ? 'mj-inbox-icon-btn mj-inbox-attach-icon-btn'
    : 'mj-inbox-btn-subtle mj-inbox-attach-btn';
  const btn = CreateBtn(doc, btnClass, '', options.ButtonTestId);
  btn.disabled = options.Disabled;
  const tooltip = options.Tooltip ?? 'Attach files (or drag and drop)';
  btn.title = tooltip;
  btn.setAttribute('aria-label', options.Label ? `${options.Label} (${tooltip})` : 'Attach files');

  const icon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
  icon.setAttribute('aria-hidden', 'true');
  btn.appendChild(icon);
  if (!options.Compact) {
    btn.appendChild(doc.createTextNode(options.Label ?? 'Attach'));
  }

  listeners.Add(btn, 'click', () => {
    if (btn.disabled) return;
    fileInput.click();
  });

  wrapper.append(btn, fileInput);
  return { Wrapper: wrapper, Button: btn, Input: fileInput };
}

/** Build a subtle dropzone overlay hint shown while the user drags files over a composer. */
export function BuildComposerDropOverlay(doc: Document, label = 'Drop files to attach'): HTMLElement {
  const overlay = CreateEl(doc, 'div', 'mj-inbox-drop-overlay');
  overlay.setAttribute('aria-hidden', 'true');
  const inner = CreateEl(doc, 'div', 'mj-inbox-drop-overlay-pill');
  const icon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
  inner.append(icon, CreateEl(doc, 'span', undefined, label));
  overlay.appendChild(inner);
  return overlay;
}

/** Wire drag-and-drop file attachment onto a composer element when `Enabled` is true. */
export function WireComposerDropZone(
  targetEl: HTMLElement,
  listeners: InboxDomListenerBag,
  options: ComposerDropZoneOptions,
): void {
  if (!options.Enabled) {
    delete targetEl.dataset['dropActive'];
    return;
  }

  let dragDepth = 0;

  const isFileDrag = (evt: Event): boolean => {
    const dragEvt = evt as DragEvent;
    const types = dragEvt.dataTransfer?.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i++) {
      if (types[i] === 'Files') return true;
    }
    return false;
  };

  listeners.Add(targetEl, 'dragenter', (evt) => {
    if (options.IsDisabled() || !isFileDrag(evt)) return;
    evt.preventDefault();
    dragDepth += 1;
    targetEl.dataset['dropActive'] = 'true';
  });

  listeners.Add(targetEl, 'dragover', (evt) => {
    if (options.IsDisabled() || !isFileDrag(evt)) return;
    evt.preventDefault();
    const dragEvt = evt as DragEvent;
    if (dragEvt.dataTransfer) {
      dragEvt.dataTransfer.dropEffect = 'copy';
    }
    targetEl.dataset['dropActive'] = 'true';
  });

  listeners.Add(targetEl, 'dragleave', (evt) => {
    if (dragDepth <= 0) return;
    if (!isFileDrag(evt) && targetEl.dataset['dropActive'] !== 'true') return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      delete targetEl.dataset['dropActive'];
    }
  });

  listeners.Add(targetEl, 'drop', (evt) => {
    const dragEvt = evt as DragEvent;
    dragDepth = 0;
    delete targetEl.dataset['dropActive'];
    if (options.IsDisabled()) return;
    const files = dragEvt.dataTransfer?.files;
    if (!files || files.length === 0) return;
    evt.preventDefault();
    evt.stopPropagation();
    options.OnFilesDropped(files);
  });
}
