/**
 * Pure, zero-dependency, DOM-free syntax highlighter for React Native.
 *
 * Replaces `prismjs` + 9 grammar files so code highlighting adds ~3 KB instead of
 * pulling Prism's runtime and language tables into the Hermes entry bundle.
 * Returns a flat list of colored text runs whose concatenated text always equals
 * the input source verbatim.
 */
import { Colors, type MobileColorPalette } from '@/theme/tokens';

/** A contiguous run of source text rendered in a single color. */
export type HighlightRun = { Text: string; Color: string };

type TokenKind =
    | 'comment'
    | 'property'
    | 'tag'
    | 'boolean'
    | 'number'
    | 'string'
    | 'keyword'
    | 'function'
    | 'punctuation'
    | 'variable'
    | 'attrName';

function buildTokenColors(palette: MobileColorPalette): Readonly<Record<TokenKind, string>> {
    return {
        comment: palette.ink3,
        property: palette.brand,
        tag: palette.brand,
        boolean: palette.warn,
        number: palette.agentAnalyst,
        string: palette.agentForecaster,
        keyword: palette.agentResearch,
        function: palette.brand,
        punctuation: palette.ink2,
        variable: palette.agentAnalyst,
        attrName: palette.agentAnalyst,
    };
}

type LanguageId = 'json' | 'typescript' | 'javascript' | 'sql' | 'python' | 'bash' | 'yaml' | 'markup' | 'css';

type TokenRule = {
    readonly Pattern: RegExp;
    readonly Kind: TokenKind;
};

const LANGUAGE_ALIASES: Readonly<Record<string, LanguageId>> = {
    json: 'json',
    ts: 'typescript',
    tsx: 'typescript',
    typescript: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    javascript: 'javascript',
    node: 'javascript',
    sql: 'sql',
    py: 'python',
    python: 'python',
    sh: 'bash',
    shell: 'bash',
    zsh: 'bash',
    bash: 'bash',
    yml: 'yaml',
    yaml: 'yaml',
    html: 'markup',
    xml: 'markup',
    svg: 'markup',
    markup: 'markup',
    css: 'css',
};

const JS_TS_KEYWORDS =
    /\b(?:async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|finally|for|from|function|if|implements|import|in|instanceof|interface|let|namespace|new|of|private|protected|public|readonly|return|static|super|switch|this|throw|try|type|typeof|var|void|while|with|yield)\b/y;

const SQL_KEYWORDS =
    /\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|ON|GROUP|BY|ORDER|ASC|DESC|HAVING|LIMIT|OFFSET|TOP|AS|AND|OR|NOT|IN|IS|NULL|LIKE|BETWEEN|EXISTS|CASE|WHEN|THEN|ELSE|END|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|VIEW|INDEX|DISTINCT|UNION|ALL|WITH|EXEC|DECLARE|BEGIN|COMMIT|ROLLBACK)\b/iy;

const PYTHON_KEYWORDS =
    /\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b/y;

const BASH_KEYWORDS =
    /\b(?:if|then|else|elif|fi|for|in|do|done|while|until|case|esac|function|return|local|export|readonly|unset|shift|exit|echo|printf|cd|pwd|grep|sed|awk|curl|cat|ls|rm|cp|mv|mkdir|chmod|sudo)\b/y;

const GRAMMARS: Readonly<Record<LanguageId, readonly TokenRule[]>> = {
    json: [
        { Pattern: /"(?:\\.|[^"\\])*"(?=\s*:)/y, Kind: 'property' },
        { Pattern: /"(?:\\.|[^"\\])*"/y, Kind: 'string' },
        { Pattern: /\b(?:true|false|null)\b/y, Kind: 'boolean' },
        { Pattern: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y, Kind: 'number' },
        { Pattern: /[{}[\],:]/y, Kind: 'punctuation' },
    ],
    typescript: [
        { Pattern: /\/\/[^\n]*/y, Kind: 'comment' },
        { Pattern: /\/\*[\s\S]*?\*\//y, Kind: 'comment' },
        { Pattern: /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/y, Kind: 'string' },
        { Pattern: JS_TS_KEYWORDS, Kind: 'keyword' },
        { Pattern: /\b(?:true|false|null|undefined)\b/y, Kind: 'boolean' },
        { Pattern: /\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?\b/y, Kind: 'number' },
        { Pattern: /\b[A-Za-z_$][\w$]*(?=\s*\()/y, Kind: 'function' },
        { Pattern: /[{}()[\].,;:?]/y, Kind: 'punctuation' },
    ],
    javascript: [
        { Pattern: /\/\/[^\n]*/y, Kind: 'comment' },
        { Pattern: /\/\*[\s\S]*?\*\//y, Kind: 'comment' },
        { Pattern: /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/y, Kind: 'string' },
        { Pattern: JS_TS_KEYWORDS, Kind: 'keyword' },
        { Pattern: /\b(?:true|false|null|undefined)\b/y, Kind: 'boolean' },
        { Pattern: /\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?\b/y, Kind: 'number' },
        { Pattern: /\b[A-Za-z_$][\w$]*(?=\s*\()/y, Kind: 'function' },
        { Pattern: /[{}()[\].,;:?]/y, Kind: 'punctuation' },
    ],
    sql: [
        { Pattern: /--[^\n]*/y, Kind: 'comment' },
        { Pattern: /\/\*[\s\S]*?\*\//y, Kind: 'comment' },
        { Pattern: /'(?:''|[^'])*'/y, Kind: 'string' },
        { Pattern: SQL_KEYWORDS, Kind: 'keyword' },
        { Pattern: /\b\d+(?:\.\d+)?\b/y, Kind: 'number' },
        { Pattern: /[(),.;*]/y, Kind: 'punctuation' },
    ],
    python: [
        { Pattern: /#[^\n]*/y, Kind: 'comment' },
        { Pattern: /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/y, Kind: 'string' },
        { Pattern: PYTHON_KEYWORDS, Kind: 'keyword' },
        { Pattern: /\b(?:True|False|None)\b/y, Kind: 'boolean' },
        { Pattern: /\b\d+(?:\.\d+)?\b/y, Kind: 'number' },
        { Pattern: /\b[A-Za-z_]\w*(?=\s*\()/y, Kind: 'function' },
        { Pattern: /[{}()[\].,;:]/y, Kind: 'punctuation' },
    ],
    bash: [
        { Pattern: /#[^\n]*/y, Kind: 'comment' },
        { Pattern: /"(?:\\.|[^"\\])*"|'[^']*'/y, Kind: 'string' },
        { Pattern: /\$(?:\{[^}]+\}|[A-Za-z_]\w*|\d+)/y, Kind: 'variable' },
        { Pattern: BASH_KEYWORDS, Kind: 'keyword' },
        { Pattern: /\b\d+\b/y, Kind: 'number' },
        { Pattern: /[|&;()<>]/y, Kind: 'punctuation' },
    ],
    yaml: [
        { Pattern: /#[^\n]*/y, Kind: 'comment' },
        { Pattern: /^[ \t]*[\w.-]+(?=\s*:)/my, Kind: 'property' },
        { Pattern: /"(?:\\.|[^"\\])*"|'[^']*'/y, Kind: 'string' },
        { Pattern: /\b(?:true|false|yes|no|null|~)\b/iy, Kind: 'boolean' },
        { Pattern: /-?\b\d+(?:\.\d+)?\b/y, Kind: 'number' },
        { Pattern: /[:[\]{},-]/y, Kind: 'punctuation' },
    ],
    markup: [
        { Pattern: /<!--[\s\S]*?-->/y, Kind: 'comment' },
        { Pattern: /<\/?[A-Za-z][\w:-]*/y, Kind: 'tag' },
        { Pattern: /"(?:\\.|[^"\\])*"|'[^']*'/y, Kind: 'string' },
        { Pattern: /\b[A-Za-z_:][\w:.-]*(?=\s*=)/y, Kind: 'attrName' },
        { Pattern: /\/?>/y, Kind: 'tag' },
    ],
    css: [
        { Pattern: /\/\*[\s\S]*?\*\//y, Kind: 'comment' },
        { Pattern: /"(?:\\.|[^"\\])*"|'[^']*'/y, Kind: 'string' },
        { Pattern: /@[a-z-]+/iy, Kind: 'keyword' },
        { Pattern: /[a-z-]+(?=\s*:)/iy, Kind: 'property' },
        { Pattern: /#[0-9a-fA-F]{3,8}\b|-?\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|ms|s)?\b/y, Kind: 'number' },
        { Pattern: /[{}();:,]/y, Kind: 'punctuation' },
    ],
};

function resolveLanguageId(language: string | undefined): LanguageId | undefined {
    if (!language) return undefined;
    return LANGUAGE_ALIASES[language.trim().toLowerCase()];
}

function appendRun(runs: HighlightRun[], text: string, color: string): void {
    if (text.length === 0) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.Color === color) {
        prev.Text += text;
        return;
    }
    runs.push({ Text: text, Color: color });
}

function tokenizeWithRules(
    code: string,
    rules: readonly TokenRule[],
    tokenColors: Readonly<Record<TokenKind, string>>,
    plainColor: string,
): HighlightRun[] {
    const runs: HighlightRun[] = [];
    let index = 0;
    const length = code.length;

    while (index < length) {
        let matched = false;
        for (const rule of rules) {
            rule.Pattern.lastIndex = index;
            const match = rule.Pattern.exec(code);
            if (match && match[0].length > 0) {
                appendRun(runs, match[0], tokenColors[rule.Kind]);
                index += match[0].length;
                matched = true;
                break;
            }
        }
        if (!matched) {
            // Advance a single word or non-word character as plain text to keep scanning linear.
            const ch = code[index];
            if (/[A-Za-z_$]/.test(ch)) {
                let end = index + 1;
                while (end < length && /[\w$]/.test(code[end])) end += 1;
                appendRun(runs, code.slice(index, end), plainColor);
                index = end;
            } else {
                appendRun(runs, ch, plainColor);
                index += 1;
            }
        }
    }

    return runs;
}

/**
 * Highlight `code` for `language`, returning an ordered list of colored runs.
 * Falls back to a single plain run when the language is unknown or empty.
 *
 * @param code     The raw source text.
 * @param language A language hint (e.g. `ts`, `python`, `json`); may be empty.
 * @param palette  Optional active mobile color palette (defaults to light `Colors`).
 * @returns        Ordered colored runs whose concatenated text equals `code`.
 */
export function HighlightCode(
    code: string,
    language: string | undefined,
    palette: MobileColorPalette = Colors,
): HighlightRun[] {
    const plainColor = palette.ink;
    if (code.length === 0) return [{ Text: '', Color: plainColor }];
    const grammarId = resolveLanguageId(language);
    const rules = grammarId ? GRAMMARS[grammarId] : undefined;
    if (!rules) return [{ Text: code, Color: plainColor }];
    try {
        const runs = tokenizeWithRules(code, rules, buildTokenColors(palette), plainColor);
        return runs.length > 0 ? runs : [{ Text: code, Color: plainColor }];
    } catch {
        return [{ Text: code, Color: plainColor }];
    }
}

/** @deprecated Use {@link HighlightCode}. */
export function highlightCode(
    code: string,
    language: string | undefined,
    palette: MobileColorPalette = Colors,
): HighlightRun[] {
    return HighlightCode(code, language, palette);
}
