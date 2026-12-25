import { useEffect } from 'react';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import type { AfterDeleteFormEventArgs, AfterSaveFormEventArgs, FormConfigSpec } from '@memberjunction/forms-core';
import { EntityForm } from '@memberjunction/forms-react';

export interface FormNavigationEntry {
  EntityName: string;
  RecordId: string | null;
  Label?: string;
}

export interface EntityFormDrawerProps {
  Stack: readonly FormNavigationEntry[];
  Provider: GraphQLDataProvider;
  OnNavigate: (entityName: string, recordId: string) => void;
  OnBack: () => void;
  OnClose: () => void;
  OnSaved?: (args: AfterSaveFormEventArgs) => void;
  OnDeleted?: (args: AfterDeleteFormEventArgs) => void;
}

const DRAWER_ENTITY_FORM_CONFIG: FormConfigSpec = {
  ShowRelatedEntities: true,
  CollapsibleSections: true,
  WidthMode: 'full-width',
  EnableRecordLinks: true,
};

/**
 * L5 live Entity Form slide-in drawer for the React Display Showcase.
 * Renders `@memberjunction/forms-react` `<EntityForm />` against live MJAPI
 * with Layer X-Ray nesting (`L5 -> L2R -> L1R`), Escape key dismissal, and FK back-stack navigation.
 */
export function EntityFormDrawer(props: EntityFormDrawerProps) {
  const { Stack, Provider, OnNavigate, OnBack, OnClose, OnSaved, OnDeleted } = props;
  const current = Stack[Stack.length - 1];

  useEffect(() => {
    if (!current) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        OnClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [current, OnClose]);

  if (!current) return null;

  return (
    <div
      className="showcase-form-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Entity Form: ${current.EntityName}`}
      data-testid="showcase-entity-form-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          OnClose();
        }
      }}
    >
      <div
        className="showcase-form-drawer-panel"
        data-mj-ui-layer="L5"
        data-mj-ui-name="EntityFormDrawer"
      >
        <div className="showcase-form-drawer-header">
          <div className="showcase-form-drawer-crumbs">
            {Stack.length > 1 && (
              <button
                type="button"
                className="showcase-btn showcase-btn-sm"
                onClick={OnBack}
                data-testid="showcase-form-back-btn"
              >
                ← Back
              </button>
            )}
            <span className="showcase-form-drawer-badge">L2R EntityForm</span>
            <span className="showcase-form-drawer-title">
              {current.EntityName}
              {current.RecordId ? ` · ${current.Label ?? current.RecordId}` : ' · New Record'}
            </span>
          </div>
          <button
            type="button"
            className="showcase-btn showcase-btn-sm"
            onClick={OnClose}
            data-testid="showcase-form-drawer-close"
          >
            Close
          </button>
        </div>
        <div className="showcase-form-drawer-body">
          <EntityForm
            key={`${current.EntityName}::${current.RecordId ?? 'new'}`}
            EntityName={current.EntityName}
            PrimaryKey={current.RecordId}
            Provider={Provider}
            Config={DRAWER_ENTITY_FORM_CONFIG}
            OnNavigate={OnNavigate}
            OnSaved={OnSaved}
            OnDeleted={OnDeleted}
          />
        </div>
      </div>
    </div>
  );
}
