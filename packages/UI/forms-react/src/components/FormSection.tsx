import type { ReactNode } from 'react';

export interface FormSectionProps {
  SectionKey: string;
  Title: string;
  Subtitle?: string;
  Icon?: string;
  Expanded: boolean;
  Collapsible?: boolean;
  Count?: number;
  DirtyCount?: number;
  ErrorCount?: number;
  OnToggle?: (sectionKey: string) => void;
  Children?: ReactNode;
  children?: ReactNode;
}

/**
 * L1R collapsible/always-expanded form section card with count, dirty, and error badges.
 */
export function FormSection(props: FormSectionProps) {
  const {
    SectionKey,
    Title,
    Subtitle,
    Expanded,
    Collapsible = true,
    Count,
    DirtyCount = 0,
    ErrorCount = 0,
    OnToggle,
    Children,
    children,
  } = props;

  const isExpanded = !Collapsible || Expanded;
  const content = Children ?? children;

  return (
    <section
      className="mj-form-section"
      data-mj-ui-layer="L1R"
      data-mj-ui-name="FormSection"
      data-section-key={SectionKey}
      aria-label={Title}
    >
      <button
        type="button"
        className="mj-form-section-header"
        data-collapsible={Collapsible ? 'true' : 'false'}
        aria-expanded={isExpanded}
        disabled={!Collapsible}
        onClick={() => {
          if (Collapsible) {
            OnToggle?.(SectionKey);
          }
        }}
      >
        <span className="mj-form-section-heading">
          {Collapsible && <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>}
          <span>{Title}</span>
          {Subtitle && <span className="mj-form-toolbar-subtitle">{Subtitle}</span>}
        </span>
        <span className="mj-form-section-meta">
          {Count !== undefined && <span className="mj-form-badge">{Count}</span>}
          {DirtyCount > 0 && (
            <span className="mj-form-badge mj-form-badge-dirty">{DirtyCount} edited</span>
          )}
          {ErrorCount > 0 && (
            <span className="mj-form-badge mj-form-badge-error">{ErrorCount} error{ErrorCount === 1 ? '' : 's'}</span>
          )}
        </span>
      </button>
      {isExpanded && <div className="mj-form-section-content">{content}</div>}
    </section>
  );
}
