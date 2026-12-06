declare module 'css-tree' {
  export interface CssParseError {
    message: string;
    line?: number;
    column?: number;
  }

  export interface CssIdentifierNode {
    type: 'Identifier';
    name: string;
  }

  export interface CssNumberNode {
    type: 'Number';
    value: string;
  }

  export interface CssDimensionNode {
    type: 'Dimension';
    value: string;
    unit: string;
  }

  export interface CssPercentageNode {
    type: 'Percentage';
    value: string;
  }

  export interface CssHashNode {
    type: 'Hash';
    value: string;
  }

  export interface CssFunctionNode {
    type: 'Function';
    name: string;
  }

  export interface CssOperatorNode {
    type: 'Operator';
    value: string;
  }

  export interface CssRawNode {
    type: 'Raw';
    value: string;
  }

  export interface CssMediaFeatureNode {
    type: 'MediaFeature';
    name: string;
  }

  export interface CssClassSelectorNode {
    type: 'ClassSelector';
    name: string;
  }

  export interface CssDeclarationNode {
    type: 'Declaration';
    property: string;
    value: CssNode;
  }

  export interface CssBlockNode {
    type: 'Block';
    children: Iterable<CssNode>;
  }

  export interface CssRuleNode {
    type: 'Rule';
    prelude: CssNode;
    block: CssBlockNode;
  }

  export interface CssStyleSheetNode {
    type: 'StyleSheet';
    children: Iterable<CssNode>;
  }

  export interface CssAtruleNode {
    type: 'Atrule';
    name: string;
    prelude: CssNode | null;
    block?: CssBlockNode | null;
  }

  export interface CssGenericNode {
    type:
      | 'Value'
      | 'SelectorList'
      | 'Selector'
      | 'TypeSelector'
      | 'AttributeSelector'
      | 'PseudoClassSelector'
      | 'PseudoElementSelector'
      | 'Combinator'
      | 'Url'
      | 'Parentheses'
      | 'WhiteSpace'
      | 'MediaQueryList'
      | 'MediaQuery'
      | 'String'
      | 'Nth'
      | 'AnPlusB'
      | 'Brackets';
  }

  export type CssNode =
    | CssIdentifierNode
    | CssNumberNode
    | CssDimensionNode
    | CssPercentageNode
    | CssHashNode
    | CssFunctionNode
    | CssOperatorNode
    | CssRawNode
    | CssMediaFeatureNode
    | CssClassSelectorNode
    | CssDeclarationNode
    | CssBlockNode
    | CssRuleNode
    | CssStyleSheetNode
    | CssAtruleNode
    | CssGenericNode;

  export interface ParseOptions {
    onParseError?: (error: CssParseError) => void;
  }

  export function parse(css: string, options?: ParseOptions): CssNode;
  export function walk(node: CssNode, callback: (node: CssNode) => void): void;
  export function generate(node: CssNode): string;
}
