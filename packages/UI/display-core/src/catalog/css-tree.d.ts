declare module 'css-tree' {
  export interface CssParseError {
    message: string;
    line?: number;
    column?: number;
  }

  export interface CssAttributeSelectorNode {
    type: 'AttributeSelector';
    name: {
      type: 'Identifier';
      name: string;
    };
  }

  export interface CssDeclarationNode {
    type: 'Declaration';
    property: string;
    value: CssNode;
  }

  export interface CssAtruleNode {
    type: 'Atrule';
    name: string;
    prelude: CssNode | null;
  }

  export interface CssGenericNode {
    type:
      | 'StyleSheet'
      | 'Rule'
      | 'Block'
      | 'Value'
      | 'SelectorList'
      | 'Selector'
      | 'TypeSelector'
      | 'ClassSelector'
      | 'PseudoClassSelector'
      | 'PseudoElementSelector'
      | 'Combinator'
      | 'Identifier'
      | 'Number'
      | 'Dimension'
      | 'Percentage'
      | 'Hash'
      | 'Function'
      | 'Operator'
      | 'Raw'
      | 'MediaFeature'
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
    | CssAttributeSelectorNode
    | CssDeclarationNode
    | CssAtruleNode
    | CssGenericNode;

  export interface ParseOptions {
    onParseError?: (error: CssParseError) => void;
  }

  export function parse(css: string, options?: ParseOptions): CssNode;
  export function walk(node: CssNode, callback: (node: CssNode) => void): void;
  export function generate(node: CssNode): string;
}
