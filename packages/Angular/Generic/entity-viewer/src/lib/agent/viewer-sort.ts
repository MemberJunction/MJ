import type { EntityInfo, UserInfo } from '@memberjunction/core';

interface ViewerAgentSortRequest {
  Entity: EntityInfo | null;
  User: UserInfo | null;
  Column: string;
  Direction: string;
  /** Generic components limit sorting to rendered columns. Explorer also permits named entity fields. */
  VisibleFields?: readonly string[];
  Apply(field: string, direction: 'asc' | 'desc'): boolean;
}

/** Both the Data Explorer SetSort tool and reusable viewer use the canonical metadata spelling and FLS. */
export function ApplyViewerAgentSort(request: ViewerAgentSortRequest) {
  const { Entity: entity, User: user, VisibleFields: visible } = request;
  const column = request.Column.trim().toLowerCase();
  const field = entity?.Fields.find(f => f.Name.toLowerCase() === column ||
    (!visible && f.DisplayNameOrName.toLowerCase() === column));
  if (!field || !user || !entity?.IsFieldReadableByUser(field.Name, user) || (visible && !visible.includes(field.Name))) {
    return { Success: false, ErrorMessage: 'Choose an available column.' };
  }
  const direction = request.Direction.toLowerCase();
  if (direction !== 'asc' && direction !== 'desc') {
    return { Success: false, ErrorMessage: 'Choose asc or desc.' };
  }
  if (!request.Apply(field.Name, direction)) {
    return { Success: false, ErrorMessage: 'The record grid is not ready to sort yet.' };
  }
  return { Success: true, Data: { SortColumn: field.Name, SortDirection: direction } };
}
