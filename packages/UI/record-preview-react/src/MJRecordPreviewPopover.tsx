import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  BuildInitialEditDrafts, ComputeQuickEditDiff,
  type AfterRecordPreviewSavedEvent, type BeforeRecordPreviewSaveEvent, type RecordPreviewData,
} from '@memberjunction/record-preview-core';
import { MJRecordPreviewPopoverController, type RecordPreviewPopoverOptions } from '@memberjunction/record-preview-core/dom';

export interface MJRecordPreviewPopoverProps extends Pick<RecordPreviewPopoverOptions,
  'Summary' | 'AnchorRect' | 'Visible' | 'IsLoading' | 'AllowQuickEdit' | 'OnNavigate' |
  'OnMouseEnter' | 'OnMouseLeave' | 'OnClose' | 'OnCopiedChange'> {
  HostRef?: RefObject<HTMLDivElement | null>;
  OnEditingChange?: (editing: boolean) => void;
  BeforeQuickEditSave?: (event: BeforeRecordPreviewSaveEvent) => void;
  /** Persist the diff, rejecting with a user-facing message if saving fails. */
  OnSave?: (event: AfterRecordPreviewSavedEvent) => void | Promise<void>;
  /** Supply the updated Summary on the next render. */
  AfterQuickEditSaved?: (event: AfterRecordPreviewSavedEvent) => void;
}

/** Portal for the shared DOM controller. Each record has its own edit and clipboard lifetime. */
export function MJRecordPreviewPopover(props: MJRecordPreviewPopoverProps) {
  const summary = props.Summary;
  if (!summary || props.Visible === false || typeof document === 'undefined') return null;
  return createPortal(
    <PreviewHost {...props} Summary={summary} key={JSON.stringify([summary.EntityName, summary.RecordID])} />,
    document.body,
  );
}

function PreviewHost(props: MJRecordPreviewPopoverProps & { Summary: RecordPreviewData }) {
  const localHost = useRef<HTMLDivElement>(null);
  const host = props.HostRef ?? localHost;
  const controller = useRef<MJRecordPreviewPopoverController | null>(null);
  const [drafts, setDrafts] = useState<BeforeRecordPreviewSaveEvent['Drafts'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useLayoutEffect(() => {
    props.OnEditingChange?.(drafts !== null);
    return () => props.OnEditingChange?.(false);
  }, [drafts !== null, props.OnEditingChange]);

  function cancel() {
    setDrafts(null);
    setError(null);
  }

  async function save() {
    if (!drafts || saving) return;
    const before = { Summary: props.Summary, Drafts: drafts, Cancel: false };
    props.BeforeQuickEditSave?.(before);
    if (before.Cancel) return;

    const event = { Summary: props.Summary, UpdatedFields: ComputeQuickEditDiff(props.Summary, before.Drafts) };
    setSaving(true);
    try {
      if (props.OnSave) await props.OnSave(event);
      cancel();
      props.AfterQuickEditSaved?.(event);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this record.');
    } finally {
      setSaving(false);
    }
  }

  useLayoutEffect(() => {
    if (!host.current) return;
    const options: RecordPreviewPopoverOptions = {
      ...props,
      IsEditing: drafts !== null,
      IsSavingEdit: saving,
      EditErrorMessage: error,
      EditDrafts: drafts ?? {},
      OnStartEdit: () => setDrafts(BuildInitialEditDrafts(props.Summary)),
      OnCancelEdit: cancel,
      OnDraftChange: (name, value) => setDrafts(previous => ({ ...previous, [name]: value })),
      OnSaveEdit: save,
    };
    if (controller.current) controller.current.Update(options);
    else controller.current = new MJRecordPreviewPopoverController(host.current, options);
  });

  useLayoutEffect(() => () => {
    controller.current?.Destroy();
    controller.current = null;
  }, [host]);

  return <div ref={host} className="mj-record-preview-host" data-mj-ui-layer="L1R" data-mj-ui-name="MJRecordPreviewPopover" />;
}
