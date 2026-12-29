/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-tree-view`.
 * Zero MemberJunction runtime dependencies.
 */

export type TreeViewNodeType = 'branch' | 'leaf';
export type TreeViewSelectionMode = 'single' | 'multiple' | 'none';
export type TreeViewSelectableTypes = 'branch' | 'leaf' | 'both';
export type TreeViewDefaultExpansion = 'first-level' | 'all' | 'none';

/** Pure data node accepted by `<mj-tree-view>`. */
export interface TreeViewNode<TData = Record<string, unknown>> {
  ID: string;
  Label: string;
  Type: TreeViewNodeType;
  ParentID: string | null;
  Icon?: string;
  Color?: string;
  Description?: string;
  Badge?: string;
  Disabled?: boolean;
  Data?: TData;
  Children: TreeViewNode<TData>[];
  Expanded: boolean;
  Selected: boolean;
  Level: number;
  Visible: boolean;
  MatchesSearch: boolean;
}

/** Options controlling `Filter()` matching behavior. */
export interface TreeViewFilterOptions {
  CaseSensitive?: boolean;
  SearchBranches?: boolean;
  SearchLeaves?: boolean;
  SearchDescription?: boolean;
}

/** Serializable expansion & selection state for `GetState()` / `ApplyState()`. */
export interface TreeViewState {
  SelectedIDs: string[];
  ExpandedIDs: string[];
  FocusedID: string | null;
  SearchText: string;
}

/** Context supplied to custom `NodeTemplate` slot. */
export interface TreeViewNodeSlotContext<TData = Record<string, unknown>> {
  $implicit: TreeViewNode<TData>;
  Node: TreeViewNode<TData>;
  IsFocused: boolean;
}

/** Helper factory for constructing normalized tree view nodes. */
export function CreateTreeViewNode<TData = Record<string, unknown>>(
  partial: Partial<TreeViewNode<TData>> & Pick<TreeViewNode<TData>, 'ID' | 'Label'>,
): TreeViewNode<TData> {
  return {
    Type: 'branch',
    ParentID: null,
    Children: [],
    Expanded: false,
    Selected: false,
    Level: 0,
    Visible: true,
    MatchesSearch: false,
    ...partial,
  };
}
