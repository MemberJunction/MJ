import { LanguageDescription, LanguageSupport, StreamLanguage, StringStream } from '@codemirror/language';

interface GraphQLState {
  InBlockString: boolean;
}

const keywords = new Set([
  'query', 'mutation', 'subscription', 'fragment', 'on', 'true', 'false', 'null',
  'schema', 'scalar', 'type', 'interface', 'implements', 'union', 'enum', 'input',
  'directive', 'extend', 'repeatable',
]);

function readBlockString(stream: StringStream, state: GraphQLState): string {
  state.InBlockString = true;
  while (!stream.eol()) {
    // GraphQL escapes a literal triple quote inside a block with a single backslash.
    if (stream.match('\\"""')) continue;
    if (stream.match('"""')) {
      state.InBlockString = false;
      break;
    }
    stream.next();
  }
  return 'string';
}

const graphql = StreamLanguage.define<GraphQLState>({
  name: 'GraphQL',
  startState: () => ({ InBlockString: false }),
  languageData: { commentTokens: { line: '#' } },
  token(stream, state) {
    if (state.InBlockString || stream.match('"""')) return readBlockString(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.eat('#')) {
      stream.skipToEnd();
      return 'lineComment';
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(/^@[_A-Za-z]\w*/)) return 'meta';
    if (stream.match(/^\$[_A-Za-z]\w*/)) return 'variableName';
    if (stream.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^[_A-Za-z]\w*/)) {
      const name = stream.current();
      if (keywords.has(name)) return 'keyword';
      // GraphQL convention uses PascalCase for scalar and user-defined type names.
      return /^[A-Z]/.test(name) ? 'typeName' : 'propertyName';
    }
    stream.next();
    return 'punctuation';
  },
});

export const GraphQLLanguage = LanguageDescription.of({
  name: 'GraphQL',
  alias: ['gql'],
  extensions: ['graphql', 'gql'],
  support: new LanguageSupport(graphql),
});
