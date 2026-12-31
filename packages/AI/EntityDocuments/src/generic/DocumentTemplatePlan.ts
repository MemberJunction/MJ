export type DocumentExpression =
  | { readonly Kind: 'Field'; readonly Path: readonly string[] }
  | { readonly Kind: 'Function'; readonly Name: 'Relationship'; readonly Arguments: readonly string[] };

export interface DocumentTemplateSlot {
  readonly Index: number;
  readonly Source: string;
  readonly Expression: DocumentExpression;
}

export interface DocumentTemplatePlan {
  readonly RenderSource: string;
  readonly Slots: readonly DocumentTemplateSlot[];
  /** Literal spans permit direct assembly when the source has no template language constructs. */
  readonly Literals: readonly string[];
  readonly RequiresEngine: boolean;
}

export function ParseDocumentExpression(source: string): DocumentExpression {
  const call = /^\s*(\w+)\(([^)]*)\)\s*$/.exec(source);
  if (!call) return { Kind: 'Field', Path: source.split('.') };
  if (call[1] !== 'Relationship') throw new Error('Unsupported document function');
  const args = call[2].split(',').map(arg => arg.trim().replace(/^(["'])(.*)\1$/, '$2'));
  if (!args[0] || args.length > 3 || (args[1] && (!/^\d+$/.test(args[1]) || !Number.isSafeInteger(Number(args[1]))))) {
    throw new Error('Invalid relationship arguments');
  }
  return { Kind: 'Function', Name: 'Relationship', Arguments: args };
}

/** Skip quoted delimiters inside tags and treat comments and raw text as opaque. */
function tagEnd(source: string, start: number): number {
  const marker = source[start + 1];
  if (marker === '#') {
    const end = source.indexOf('#}', start + 2);
    return end < 0 ? source.length : end + 2;
  }
  const close = marker === '%' ? '%}' : '}}';
  let quote = '';
  for (let i = start + 2; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (source.startsWith(close, i)) {
      return i + 2;
    }
  }
  return source.length;
}

export function CreateDocumentTemplatePlan(source: string): DocumentTemplatePlan {
  const slots: DocumentTemplateSlot[] = [];
  const literals: string[] = [];
  const parts: string[] = [];
  const tokens = /\{[{%#]|\$\{([^{}]+)\}/g;
  let cursor = 0;
  let requiresEngine = false;
  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    if (!token[1]) {
      requiresEngine = true;
      tokens.lastIndex = tagEnd(source, token.index);
      const raw = /^\{%-?\s*(raw|verbatim)\s*-?%\}$/.exec(source.slice(token.index, tokens.lastIndex));
      if (raw) {
        const end = raw[1] === 'raw' ? /\{%-?\s*endraw\s*-?%\}/g : /\{%-?\s*endverbatim\s*-?%\}/g;
        end.lastIndex = tokens.lastIndex;
        tokens.lastIndex = end.exec(source) ? end.lastIndex : source.length;
      }
      continue;
    }
    const index = slots.length;
    slots.push({ Index: index, Source: token[1], Expression: ParseDocumentExpression(token[1]) });
    const literal = source.slice(cursor, token.index);
    literals.push(literal);
    // Document substitutions historically emit literal data. Ordinary interpolations still autoescape.
    parts.push(literal, '{{ ' + index + ' | documentSlot | safe }}');
    cursor = tokens.lastIndex;
  }
  literals.push(source.slice(cursor));
  parts.push(source.slice(cursor));
  return { RenderSource: parts.join(''), Slots: slots, Literals: literals, RequiresEngine: requiresEngine };
}
