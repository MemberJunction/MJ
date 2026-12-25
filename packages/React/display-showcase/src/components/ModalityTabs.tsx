import { useRef, type KeyboardEvent } from 'react';
import type {
  BuiltInViewTypeName,
  DisplayAvailabilityMap,
} from '@memberjunction/display-core';
import {
  SHOWCASE_MODALITIES,
  SHOWCASE_MODALITY_BY_NAME,
} from '../lib/modality-registry.js';

export type HierarchyRenderMode = 'canvas' | 'tree';

export interface ModalityTabsProps {
  ActiveViewType: BuiltInViewTypeName;
  Availability: DisplayAvailabilityMap | null;
  HierarchyMode: HierarchyRenderMode;
  OnSelectViewType: (viewType: BuiltInViewTypeName) => void;
  OnHierarchyModeChange: (mode: HierarchyRenderMode) => void;
}

/** Accessible `role="tablist"` switcher across all 13 display modalities with roving tabindex. */
export function ModalityTabs(props: ModalityTabsProps) {
  const {
    ActiveViewType,
    Availability,
    HierarchyMode,
    OnSelectViewType,
    OnHierarchyModeChange,
  } = props;

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeMeta = SHOWCASE_MODALITY_BY_NAME[ActiveViewType];
  const activeAvailability = Availability ? Availability[ActiveViewType] : null;

  const focusTabAt = (index: number) => {
    const count = SHOWCASE_MODALITIES.length;
    const nextIndex = (index + count) % count;
    const target = SHOWCASE_MODALITIES[nextIndex];
    if (!target) return;
    OnSelectViewType(target.Name);
    tabRefs.current[nextIndex]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        focusTabAt(index + 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        focusTabAt(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusTabAt(0);
        break;
      case 'End':
        event.preventDefault();
        focusTabAt(SHOWCASE_MODALITIES.length - 1);
        break;
      default:
        break;
    }
  };

  return (
    <nav className="showcase-modality-bar" aria-label="Display modalities">
      <div
        className="showcase-tablist"
        role="tablist"
        aria-label="13 React display modalities"
        data-testid="modality-tablist"
      >
        {SHOWCASE_MODALITIES.map((modality, index) => {
          const isSelected = modality.Name === ActiveViewType;
          const entry = Availability ? Availability[modality.Name] : null;
          const isAvailable = entry ? entry.Available : true;

          return (
            <button
              key={modality.Name}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${modality.Name}`}
              aria-selected={isSelected}
              aria-controls="showcase-tabpanel"
              tabIndex={isSelected ? 0 : -1}
              className="showcase-tab"
              title={entry?.Reason ?? modality.Summary}
              onClick={() => OnSelectViewType(modality.Name)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              data-testid={`modality-tab-${modality.Name}`}
            >
              <span
                className="showcase-tab-dot"
                data-available={isAvailable ? 'true' : 'false'}
                aria-hidden="true"
              />
              {modality.Label}
            </button>
          );
        })}
      </div>

      <div className="showcase-modality-meta">
        <div className="showcase-header-actions">
          <strong>{activeMeta.ComponentName}</strong>
          <span>{activeMeta.Summary}</span>
          {activeMeta.HighlightBadge ? (
            <span className="showcase-badge" data-tone="success">
              {activeMeta.HighlightBadge}
            </span>
          ) : null}
          {activeAvailability && !activeAvailability.Available ? (
            <span className="showcase-badge" data-tone="warning">
              Needs field config: {activeAvailability.Reason}
            </span>
          ) : null}
        </div>

        {ActiveViewType === 'Hierarchy' ? (
          <div className="showcase-segmented" role="group" aria-label="Hierarchy view mode">
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={HierarchyMode === 'canvas'}
              onClick={() => OnHierarchyModeChange('canvas')}
              data-testid="hierarchy-mode-canvas"
            >
              HierarchyTree
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={HierarchyMode === 'tree'}
              onClick={() => OnHierarchyModeChange('tree')}
              data-testid="hierarchy-mode-tree"
            >
              TreeView
            </button>
          </div>
        ) : null}
      </div>
    </nav>
  );
}
