import { expect, it } from 'vitest';
import { TokenizeDocument } from '../document-tokenizer.js';

const directive = ':::mj-block\n{"BlockID":"a","Mode":"Live","Kind":"EntityView"}\n:::';

it.each(['Use `<!--` to begin a comment.', 'Use ``a ` <!--`` in code.', 'Use \\<!-- as text.'])(
    'preserves directives and headings after %s', prose => {
        const tokens = [...TokenizeDocument(prose + '\n\n' + directive + '\n\n# More')];
        expect(tokens.filter(token => token.RawText)).toMatchObject([
            { Kind: 'markdown', VisibleText: prose },
            { Kind: 'mj-block', BlockSpec: { BlockID: 'a' }, StartLine: 3, EndLine: 5 },
            { Kind: 'markdown', VisibleText: '# More' },
        ]);
        const withComment = [...TokenizeDocument(prose + '\n<!-- private -->\n' + directive)];
        expect(withComment.map(token => token.Kind)).toEqual(['markdown', 'comment', 'mj-block']);
    },
);

it('keeps triple-backtick inline prose separate from comments, directives and headings', () => {
    const prose = '```<!--``` is an opener.';
    const tokens = [...TokenizeDocument(prose + '\n<!-- private -->\n' + directive + '\n# More')];
    expect(tokens).toMatchObject([
        { Kind: 'markdown', VisibleText: prose },
        { Kind: 'comment' },
        { Kind: 'mj-block', BlockSpec: { BlockID: 'a' } },
        { Kind: 'markdown', VisibleText: '# More' },
    ]);
});

it('still recognizes real comments after inline code and unmatched backticks', () => {
    const tokens = [...TokenizeDocument('A `<!--` <!-- hidden --> B\n`unmatched <!-- hidden --> C')];
    expect(tokens.map(token => token.VisibleText)).toEqual(['A `<!--`  B', '`unmatched  C']);
});

it('respects soft breaks in code spans without matching across a directive', () => {
    const prose = 'A ``code\n<!--`` example';
    const tokens = [...TokenizeDocument(prose + '\n<!-- private -->\n' + directive)];
    expect(tokens.map(token => token.Kind)).toEqual(['markdown', 'comment', 'mj-block']);
    expect(tokens[0].VisibleText).toBe(prose);
});
