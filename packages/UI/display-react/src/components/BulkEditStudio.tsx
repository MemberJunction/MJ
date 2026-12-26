/**
 * Pure L1R `<BulkEditStudio />` React wrapper over `@memberjunction/display-core/dom`
 * `MJBulkEditStudioController`.
 */

import { useEffect, useRef } from 'react';
import type {
  BulkEditDiffFilter,
  BulkEditStudioDraftRule,
  BulkEditStudioMode,
  BulkEditStudioViewState,
} from '@memberjunction/display-core';
import { MJBulkEditStudioController } from '@memberjunction/display-core/dom';

/** Strict-PascalCase props for {@link BulkEditStudio}. */
export interface BulkEditStudioProps {
  State: BulkEditStudioViewState;
  OnRulesChange?: (rules: BulkEditStudioDraftRule[]) => void;
  OnModeChange?: (mode: BulkEditStudioMode) => void;
  OnDiffFilterChange?: (filter: BulkEditDiffFilter) => void;
  OnAiPromptChange?: (prompt: string) => void;
  OnAiSuggestRequested?: (prompt: string) => void;
  OnPreviewRequested?: () => void;
  OnApplyRequested?: () => void;
  OnCancelRequested?: () => void;
  OnTemplateSelected?: (templateId: string) => void;
  OnSaveTemplateRequested?: (name: string, description?: string) => void;
  OnTemplatesRefreshRequested?: () => void;
  OnRetryFailedRequested?: () => void;
}

/** Thin L1R React wrapper mounting `MJBulkEditStudioController` with zero duplicated UI logic. */
export function BulkEditStudio(props: BulkEditStudioProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJBulkEditStudioController | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ctrl = new MJBulkEditStudioController({
      Container: el,
      State: propsRef.current.State,
      OnRulesChange: (rules) => propsRef.current.OnRulesChange?.(rules),
      OnModeChange: (mode) => propsRef.current.OnModeChange?.(mode),
      OnDiffFilterChange: (filter) => propsRef.current.OnDiffFilterChange?.(filter),
      OnAiPromptChange: (prompt) => propsRef.current.OnAiPromptChange?.(prompt),
      OnAiSuggestRequested: (prompt) => propsRef.current.OnAiSuggestRequested?.(prompt),
      OnPreviewRequested: () => propsRef.current.OnPreviewRequested?.(),
      OnApplyRequested: () => propsRef.current.OnApplyRequested?.(),
      OnCancelRequested: () => propsRef.current.OnCancelRequested?.(),
      OnTemplateSelected: (id) => propsRef.current.OnTemplateSelected?.(id),
      OnSaveTemplateRequested: (name, description) => propsRef.current.OnSaveTemplateRequested?.(name, description),
      OnTemplatesRefreshRequested: () => propsRef.current.OnTemplatesRefreshRequested?.(),
      OnRetryFailedRequested: () => propsRef.current.OnRetryFailedRequested?.(),
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      State: props.State,
      OnSaveTemplateRequested: props.OnSaveTemplateRequested
        ? (name, description) => propsRef.current.OnSaveTemplateRequested?.(name, description)
        : undefined,
      OnTemplatesRefreshRequested: props.OnTemplatesRefreshRequested
        ? () => propsRef.current.OnTemplatesRefreshRequested?.()
        : undefined,
      OnRetryFailedRequested: props.OnRetryFailedRequested
        ? () => propsRef.current.OnRetryFailedRequested?.()
        : undefined,
    });
  }, [props.State, props.OnSaveTemplateRequested, props.OnTemplatesRefreshRequested, props.OnRetryFailedRequested]);

  return <div ref={hostRef} className="mj-bulk-edit-studio-react-host" />;
}
