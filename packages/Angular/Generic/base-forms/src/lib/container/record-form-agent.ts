import type { AgentComponentAction, AgentComponentDefinition } from '@memberjunction/ui-primitives-core/core';
import type { MjRecordFormContainerComponent } from './record-form-container.component';

type FormHost = Pick<MjRecordFormContainerComponent,
  'EffectiveEntityInfo' | 'EffectiveRecord' | 'EffectiveEditMode' | 'EffectiveIsDirty' |
  'ChromeFirstClassGroups' | 'ChromeMoreItems' | 'ChromeActiveGroupKey' | 'ChromeLayout' |
  'EffectiveToolbarConfig' | 'EffectiveShowToolbar' | 'HasActiveSearchFilter' | 'OnFilterChange' |
  'ShowMoreToggle' | 'MoreExpanded' | 'EffectiveMoreExpanded' | 'OnMoreToggle' | 'OnMoreFolderToggle' |
  'OnChromeGroupActivate' | 'Panels'>;

// Keep inspections compact. Large forms can request subsequent pages by offset.
const previewSize = 16;

function sections(host: FormHost) {
  if (host.ChromeLayout === 'accordion') {
    return (host.Panels?.toArray() ?? []).filter(p => p.IsVisible && !p.Hidden && !!p.SectionKey)
      .map(p => ({ key: p.SectionKey, title: p.SectionName, active: p.Expanded, more: false }));
  }
  const describe = (item: { Key: string; Title: string }, more: boolean) => ({
    key: item.Key, title: item.Title, active: item.Key === host.ChromeActiveGroupKey, more
  });
  return [
    ...host.ChromeFirstClassGroups.map(g => describe(g, false)),
    ...host.ChromeMoreItems.map(g => describe(g, true))
  ];
}

function showSection(host: FormHost, key: string): boolean {
  const matches = sections(host).filter(s => s.key === key);
  const section = matches[0];
  if (!section || matches.length !== 1) return false;
  if (host.ChromeLayout === 'accordion') {
    const panel = host.Panels?.find(p => p.SectionKey === key && p.IsVisible && !p.Hidden);
    if (!panel) return false;
    if (!panel.Expanded && panel.Collapsible) panel.Toggle();
    return panel.Expanded;
  }
  host.OnChromeGroupActivate(key);
  if (host.ChromeActiveGroupKey !== key) return false;
  if (section.more && !host.EffectiveMoreExpanded) host.OnMoreFolderToggle();
  return true;
}

/**
 * Project only captions from rendered controls. ClaimableFields also contains suppressed fields.
 * Never use textContent, title attributes, input values, or the record composition snapshot.
 */
export function VisibleFieldCaptions(element: HTMLElement, permitted: (field: string) => string | null): string[] {
  const result = new Set<string>();
  for (const label of Array.from(element.querySelectorAll<HTMLElement>('mj-form-field[data-field-name] .mj-forms-field-label'))) {
    if (label.closest('mj-record-form-container') !== element || !label.getClientRects().length ||
        label.closest('[hidden],[inert],[aria-hidden="true"],[data-mj-sensitive],[data-mj-agent-exclude],[data-mj-tab-control-exclude]') ||
        (label.checkVisibility && !label.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) continue;
    const name = label.closest('mj-form-field')?.getAttribute('data-field-name');
    const caption = name && permitted(name);
    if (caption) result.add(caption);
  }
  return [...result];
}

export function RecordFormAgent(host: FormHost, captions: () => string[]): AgentComponentDefinition {
  const canSearch = () => host.EffectiveShowToolbar && host.EffectiveToolbarConfig.ShowSectionControls &&
    host.EffectiveToolbarConfig.ShowSectionFilter;
  const page = (offset: number) => {
    const items = sections(host);
    const fields = captions();
    return {
      sectionCount: items.length, sections: items.slice(offset, offset + previewSize),
      fieldCount: fields.length, fieldCaptions: fields.slice(offset, offset + previewSize),
      nextOffset: offset + previewSize < Math.max(items.length, fields.length) ? offset + previewSize : null
    };
  };
  return {
    Type: 'recordForm',
    Label: () => host.EffectiveEntityInfo?.Name ?? 'Record form',
    Enabled: () => !!host.EffectiveEntityInfo && !!host.EffectiveRecord,
    Identity: () => JSON.stringify([host.EffectiveEntityInfo?.Name,
      host.EffectiveRecord?.IsSaved ? host.EffectiveRecord.PrimaryKey?.ToURLSegment() : null]),
    State: () => ({
      layout: host.ChromeLayout, editing: host.EffectiveEditMode, dirty: host.EffectiveIsDirty,
      hasSearch: host.HasActiveSearchFilter, ...page(0)
    }),
    Actions: (): AgentComponentAction[] => [
      {
        Name: 'listSections', Effect: 'read',
        Description: 'List visible section choices and readable field captions. Continue with nextOffset when present.',
        Parameters: { offset: { Type: 'number' } },
        Execute: ({ offset = 0 }) => {
          if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return { Success: false };
          return { Success: true, Data: page(offset) };
        }
      },
      {
        Name: 'showSection', Effect: 'navigate',
        Description: 'Open a listed form section by its key, including a related grid in More.',
        Parameters: { key: { Type: 'string', Required: true } },
        Available: () => sections(host).length > 0,
        Execute: ({ key }) => {
          if (typeof key === 'string' && showSection(host, key)) return { Success: true };
          return { Success: false, Message: 'Section unavailable or activation cancelled.' };
        }
      },
      {
        Name: 'showMore', Effect: 'navigate',
        Description: 'Expand the More folder on an accordion form.',
        Available: () => host.ShowMoreToggle && !host.MoreExpanded,
        Execute: () => { host.OnMoreToggle(); return { Success: host.MoreExpanded }; }
      },
      {
        Name: 'search', Effect: 'navigate',
        Description: 'Filter section choices using the form search box. Empty text clears the search.',
        Parameters: { text: { Type: 'string', Required: true } },
        Available: canSearch,
        Execute: ({ text }) => {
          if (typeof text !== 'string') return { Success: false };
          host.OnFilterChange(text);
          return { Success: true };
        }
      }
    ]
  };
}
