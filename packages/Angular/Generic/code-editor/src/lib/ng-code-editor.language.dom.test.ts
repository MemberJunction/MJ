import { describe, it, expect, vi } from 'vitest';
import { ElementRef } from '@angular/core';
import { LanguageDescription } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { CodeEditorComponent } from './ng-code-editor.component';

// Use the component's actual default catalog without mounting an EditorView.
const editor = new CodeEditorComponent(new ElementRef(document.createElement('div')));
const find = (name: string) => editor['_findLanguage'](name);

describe('CodeEditorComponent._findLanguage', () => {
  it('resolves a name that CodeMirror registers only as a file extension', () => {
    // 'jinja2' is one of Jinja's extensions (["j2","jinja","jinja2"]) and its only name is "Jinja".
    // core-entity-forms' template editors ask for 'jinja2', which matched nothing before.
    expect(find('jinja2')?.name).toBe('Jinja');
  });

  it('resolves by name, case-insensitively', () => {
    expect(find('Jinja')?.name).toBe('Jinja');
    expect(find('TYPESCRIPT')?.name).toBe('TypeScript');
  });

  it('lets a name outrank an extension, never the other way round', () => {
    // The ordering guarantee behind making extensions a FALLBACK: a string that is one language's
    // name must resolve to it even when it also appears among some other language's extensions.
    expect(find('r')?.name).toBe('R');
    expect(find('html')?.name).toBe('HTML');
  });

  it('returns null when nothing matches by name, alias or extension', () => {
    expect(find('definitely-not-a-language')).toBeNull();
  });
});

describe('GraphQL editor support', () => {
  it.each(['graphql', 'gql'])('loads %s by name and filename without logging an error', async name => {
    const error = vi.spyOn(console, 'error');
    try {
      editor.SetLanguage(name);
      const description = find(name);
      expect(error).not.toHaveBeenCalled();
      expect(description?.name).toBe('GraphQL');
      expect(description?.alias).toContain('gql');
      expect(LanguageDescription.matchFilename(editor.Languages, `query.${name}`)).toBe(description);
      expect((await description?.load())?.language.name).toBe('GraphQL');
    } finally {
      error.mockRestore();
    }
  });

  it('highlights a query and resumes after an escaped delimiter in a multiline block string', async () => {
    const support = await find('GraphQL')?.load();
    if (!support) throw new Error('GraphQL support missing');
    const query = String.raw`query List($id: ID!) { # select
      user(id: $id, limit: -2.5e3, name: "a\"b", bio: """one
        \""" # still in string
      two""") @include(if: true) { name }
    }`;
    const tokens: string[] = [];
    const highlighter = tagHighlighter([
      { tag: tags.keyword, class: 'keyword' },
      { tag: tags.typeName, class: 'type' },
      { tag: tags.variableName, class: 'variable' },
      { tag: tags.meta, class: 'directive' },
      { tag: tags.comment, class: 'comment' },
      { tag: tags.string, class: 'string' },
      { tag: tags.number, class: 'number' },
    ]);
    highlightTree(support.language.parser.parse(query), highlighter, (from, to, style) => {
      tokens.push(`${style}:${query.slice(from, to)}`);
    });
    expect(tokens).toEqual(expect.arrayContaining([
      'keyword:query', 'variable:$id', 'type:ID', 'comment:# select', 'number:-2.5e3',
      String.raw`string:"a\"b"`, 'directive:@include',
    ]));
    expect(tokens.some(token => token.startsWith('string:') && token.includes('# still in string'))).toBe(true);
  });
});
