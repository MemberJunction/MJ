import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Image,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
    type StyleProp,
    type ViewStyle,
} from 'react-native';
import { Icons } from '@/components/Icon';
import { SvgXml } from 'react-native-svg';
import * as Clipboard from 'expo-clipboard';
import type { Token, Tokens } from 'marked';
import { IsSafeImageUri, OpenSafeExternalUrl } from '@/artifacts/safe-url';
import {
    MarkdownEngine,
    formatLanguageName,
    type MathMLToken,
    type MathToken,
    type SvgCodeBlockToken,
} from '@memberjunction/markdown-core';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import { HighlightCode } from './highlight';
import { DecodeEntities } from './decode-entities';
import { ParseInlineBoldFallback } from './inline-bold-fallback';

/**
 * Native markdown renderer.
 *
 * Parses markdown into a token tree with `@memberjunction/markdown-core`
 * (`parseToTokens`, the same engine that drives the web `ng-markdown`
 * component) and renders that AST into React Native primitives — no DOM,
 * no `dangerouslySetInnerHTML`. The web component renders the same tokens to
 * HTML; this renders them to <View>/<Text>/<Pressable>.
 *
 * Coverage: headings, paragraphs, lists (incl. task lists), blockquotes,
 * tables, code blocks (with copy), inline code, bold/italic/strikethrough,
 * links, horizontal rules, and ```svg``` blocks (via react-native-svg).
 *
 * Code blocks are syntax-highlighted on-device via `prismjs` (pure JS, no DOM),
 * rendered as colored <Text> spans — see `./highlight`.
 *
 * NOT yet handled (tracked for on-device QA, blocked on simulator/Xcode):
 * - Mermaid diagrams (web-only; needs a browser render step — likely a WebView on mobile).
 */

// Single shared engine. The token path ignores the (web-only) highlight fn,
// and svg block tokenization is on by default.
const engine = new MarkdownEngine();

export function MarkdownView({ value, style }: { value: string; style?: StyleProp<ViewStyle> }) {
    const styles = UseThemedStyles(createStyles);
    const tokens = useMemo<Token[] | null>(() => {
        if (!value) return [];
        try {
            return engine.parseToTokens(value);
        } catch {
            return null;
        }
    }, [value]);

    // Parsing failure → show the raw text rather than nothing.
    if (tokens === null) {
        return <Text style={styles.paragraph}>{value}</Text>;
    }

    return <View style={style}>{renderBlocks(tokens, 'b', styles)}</View>;
}

// ---------------------------------------------------------------------------
// Block-level rendering
// ---------------------------------------------------------------------------

type MarkdownStyles = ReturnType<typeof createStyles>;

function renderBlocks(tokens: Token[], keyPrefix: string, styles: MarkdownStyles): React.ReactNode[] {
    return tokens.map((token, i) => renderBlock(token, `${keyPrefix}-${i}`, styles));
}

function renderBlock(token: Token, key: string, styles: MarkdownStyles): React.ReactNode {
    switch (token.type) {
        case 'space':
            return null;

        case 'heading': {
            const h = token as Tokens.Heading;
            return (
                <View key={key} style={styles.headingWrap}>
                    <Text style={[styles.heading, headingSize(h.depth, styles)]}>{renderInline(h.tokens, key, styles)}</Text>
                </View>
            );
        }

        case 'paragraph': {
            const p = token as Tokens.Paragraph;
            const pTokens = p.tokens ?? [];
            const hasRenderableImage = pTokens.some(
                (t) => t.type === 'image' && IsSafeImageUri((t as Tokens.Image).href),
            );
            if (!hasRenderableImage) {
                return (
                    <Text key={key} style={styles.paragraph}>
                        {renderInline(pTokens, key, styles)}
                    </Text>
                );
            }
            const nodes: React.ReactNode[] = [];
            let pendingInline: Token[] = [];
            const flushInline = (suffix: number) => {
                if (pendingInline.length === 0) return;
                const rendered = renderInline(pendingInline, `${key}-t${suffix}`, styles);
                const hasContent = Array.isArray(rendered)
                    ? rendered.some((r) => r !== null && r !== '')
                    : rendered !== null && rendered !== undefined && rendered !== '';
                if (hasContent) {
                    nodes.push(
                        <Text key={`${key}-p${suffix}`} style={styles.paragraph}>
                            {rendered}
                        </Text>,
                    );
                }
                pendingInline = [];
            };
            pTokens.forEach((child, idx) => {
                if (child.type === 'image' && IsSafeImageUri((child as Tokens.Image).href)) {
                    flushInline(idx);
                    const img = child as Tokens.Image;
                    nodes.push(
                        <MarkdownImageBlock
                            key={`${key}-img${idx}`}
                            Uri={img.href}
                            Alt={img.text || img.title || 'Image'}
                        />,
                    );
                } else {
                    pendingInline.push(child);
                }
            });
            flushInline(pTokens.length);
            return <View key={key}>{nodes}</View>;
        }

        case 'text': {
            const t = token as Tokens.Text;
            return (
                <Text key={key} style={styles.paragraph}>
                    {t.tokens ? renderInline(t.tokens, key, styles) : renderPlainTextWithBoldFallback(DecodeEntities(t.text), key, styles)}
                </Text>
            );
        }

        case 'code': {
            const c = token as Tokens.Code;
            return <CodeBlock key={key} code={c.text} lang={c.lang} />;
        }

        case 'blockquote': {
            const bq = token as Tokens.Blockquote;
            return (
                <View key={key} style={styles.blockquote}>
                    {renderBlocks(bq.tokens, key, styles)}
                </View>
            );
        }

        case 'list':
            return <ListView key={key} list={token as Tokens.List} keyPrefix={key} />;

        case 'table':
            return <TableView key={key} table={token as Tokens.Table} keyPrefix={key} />;

        case 'hr':
            return <View key={key} style={styles.hr} />;

        case 'svgCodeBlock': {
            const svg = token as Tokens.Generic as SvgCodeBlockToken;
            return <SvgBlock key={key} xml={svg.svgContent} />;
        }

        case 'mathBlock':
        case 'mathmlBlock':
            // TeX or MathML (markdown-core's math extension). No typesetter on mobile yet: show
            // the source as code.
            return <CodeBlock key={key} code={(token as Tokens.Generic as MathToken | MathMLToken).text} />;

        case 'def':
            return null;

        default: {
            // Includes raw inline/block 'html' and any unmodeled token: show its
            // text if present, otherwise skip.
            const g = token as Tokens.Generic;
            return typeof g.text === 'string'
                ? <Text key={key} style={styles.paragraph}>{DecodeEntities(g.text)}</Text>
                : null;
        }
    }
}

// ---------------------------------------------------------------------------
// Inline rendering
// ---------------------------------------------------------------------------

function renderInline(tokens: Token[] | undefined, keyPrefix: string, styles: MarkdownStyles): React.ReactNode {
    if (!tokens) return null;
    return tokens.map((token, i) => {
        const key = `${keyPrefix}-i${i}`;
        switch (token.type) {
            case 'text': {
                const t = token as Tokens.Text;
                return t.tokens
                    ? <Text key={key}>{renderInline(t.tokens, key, styles)}</Text>
                    : renderPlainTextWithBoldFallback(DecodeEntities(t.text), key, styles);
            }
            case 'strong':
                return <Text key={key} style={styles.bold}>{renderInline((token as Tokens.Strong).tokens, key, styles)}</Text>;
            case 'em':
                return <Text key={key} style={styles.italic}>{renderInline((token as Tokens.Em).tokens, key, styles)}</Text>;
            case 'del':
                return <Text key={key} style={styles.del}>{renderInline((token as Tokens.Del).tokens, key, styles)}</Text>;
            case 'codespan':
                return <Text key={key} style={styles.codespan}>{DecodeEntities((token as Tokens.Codespan).text)}</Text>;
            case 'math':
            case 'mathml':
                return <Text key={key} style={styles.codespan}>{(token as Tokens.Generic as MathToken | MathMLToken).text}</Text>;
            case 'link': {
                const l = token as Tokens.Link;
                return (
                    <Text key={key} style={styles.link} onPress={() => openUrl(l.href)}>
                        {renderInline(l.tokens, key, styles)}
                    </Text>
                );
            }
            case 'image': {
                const img = token as Tokens.Image;
                return <Text key={key} style={styles.muted}>{img.text || img.title || 'image'}</Text>;
            }
            case 'br':
                return <Text key={key}>{'\n'}</Text>;
            case 'escape':
                return (token as Tokens.Escape).text;
            default: {
                const g = token as Tokens.Generic;
                return typeof g.text === 'string' ? DecodeEntities(g.text) : null;
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function MarkdownImageBlock({ Uri, Alt }: { readonly Uri: string; readonly Alt: string }) {
    const styles = UseThemedStyles(createStyles);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        setFailed(false);
    }, [Uri]);

    if (failed || !IsSafeImageUri(Uri)) {
        return <Text style={styles.muted}>{Alt}</Text>;
    }

    return (
        <View style={styles.imageFrame} testID="markdown-image-block">
            <Image
                source={{ uri: Uri.trim() }}
                accessibilityLabel={Alt}
                style={styles.markdownImage}
                resizeMode="contain"
                onError={() => setFailed(true)}
            />
            {Alt && Alt !== 'Image' ? (
                <Text style={styles.imageCaption} numberOfLines={2}>
                    {Alt}
                </Text>
            ) : null}
        </View>
    );
}

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [copied, setCopied] = useState(false);

    const onCopy = useCallback(async () => {
        try {
            await Clipboard.setStringAsync(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard failures are non-fatal; leave the label unchanged.
        }
    }, [code]);

    return (
        <View style={styles.codeBlock}>
            <View style={styles.codeHeader}>
                <Text style={styles.codeLang}>{lang ? formatLanguageName(lang) : 'Code'}</Text>
                <Pressable onPress={onCopy} hitSlop={8} style={styles.codeCopyBtn}>
                    {copied ? (
                        <Icons.Check size={12} color={Colors.positive} strokeWidth={2.5} />
                    ) : (
                        <Icons.Copy size={12} color={Colors.ink3} strokeWidth={2} />
                    )}
                    <Text style={[styles.codeCopy, copied && { color: Colors.positive }]}>
                        {copied ? 'Copied' : 'Copy'}
                    </Text>
                </Pressable>
            </View>
            <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator={false}>
                <Text style={styles.codeText}>
                    {HighlightCode(code, lang, Colors).map((run, i) => (
                        <Text key={i} style={{ color: run.Color }}>{run.Text}</Text>
                    ))}
                </Text>
            </ScrollView>
        </View>
    );
}

function ListView({ list, keyPrefix }: { list: Tokens.List; keyPrefix: string }) {
    const styles = UseThemedStyles(createStyles);
    const start = typeof list.start === 'number' ? list.start : 1;
    return (
        <View style={styles.list}>
            {list.items.map((item, i) => {
                const marker = item.task
                    ? (item.checked ? '☑' : '☐')
                    : list.ordered ? `${start + i}.` : '•';
                return (
                    <View key={`${keyPrefix}-li${i}`} style={styles.listItem}>
                        <Text style={styles.listMarker}>{marker}</Text>
                        <View style={styles.listItemBody}>
                            {renderBlocks(item.tokens, `${keyPrefix}-li${i}`, styles)}
                        </View>
                    </View>
                );
            })}
        </View>
    );
}

function TableView({ table, keyPrefix }: { table: Tokens.Table; keyPrefix: string }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator={false} style={styles.tableScroll}>
            <View style={styles.table}>
                <View style={[styles.tableRow, styles.tableHeaderRow]}>
                    {table.header.map((cell, c) => (
                        <View key={`${keyPrefix}-h${c}`} style={styles.tableCell}>
                            <Text style={[styles.tableCellText, styles.bold]}>{renderInline(cell.tokens, `${keyPrefix}-h${c}`, styles)}</Text>
                        </View>
                    ))}
                </View>
                {table.rows.map((row, r) => (
                    <View key={`${keyPrefix}-r${r}`} style={[styles.tableRow, r % 2 === 1 && styles.tableAltRow]}>
                        {row.map((cell, c) => (
                            <View key={`${keyPrefix}-r${r}c${c}`} style={styles.tableCell}>
                                <Text style={styles.tableCellText}>{renderInline(cell.tokens, `${keyPrefix}-r${r}c${c}`, styles)}</Text>
                            </View>
                        ))}
                    </View>
                ))}
            </View>
        </ScrollView>
    );
}

function SvgBlock({ xml }: { xml: string }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.svgBlock}>
            <SvgXml xml={xml} width="100%" />
        </View>
    );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderPlainTextWithBoldFallback(
    text: string,
    keyPrefix: string,
    styles: MarkdownStyles,
): React.ReactNode {
    if (!text.includes('**')) {
        return text;
    }
    const segments = ParseInlineBoldFallback(text);
    if (segments.length === 1 && !segments[0].Bold) {
        return segments[0].Text;
    }
    return segments.map((seg, idx) =>
        seg.Bold ? (
            <Text key={`${keyPrefix}-bf${idx}`} style={styles.bold}>
                {seg.Text}
            </Text>
        ) : (
            <Text key={`${keyPrefix}-bf${idx}`}>{seg.Text}</Text>
        ),
    );
}

function openUrl(href: string | null | undefined): void {
    OpenSafeExternalUrl(href);
}

function headingSize(depth: number, styles: MarkdownStyles) {
    switch (depth) {
        case 1: return styles.h1;
        case 2: return styles.h2;
        case 3: return styles.h3;
        default: return styles.h4;
    }
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    headingWrap: {
        marginTop: Spacing.lg,
        marginBottom: Spacing.xs,
    },
    heading: {
        color: Colors.ink,
        fontWeight: Type.bold,
        letterSpacing: -0.3,
    },
    h1: { fontSize: 21, lineHeight: 28 },
    h2: { fontSize: 18.5, lineHeight: 25 },
    h3: { fontSize: 16.5, lineHeight: 23, fontWeight: Type.semibold },
    h4: { fontSize: 15.5, lineHeight: 22, fontWeight: Type.semibold },
    paragraph: {
        color: Colors.ink,
        fontSize: 15.5,
        lineHeight: 23.5,
        marginBottom: 10,
    },
    bold: { fontWeight: Type.bold, color: Colors.ink },
    italic: { fontStyle: 'italic' },
    del: { textDecorationLine: 'line-through', color: Colors.ink3 },
    link: { color: Colors.brand, textDecorationLine: 'underline', fontWeight: Type.medium },
    muted: { color: Colors.ink3 },
    codespan: {
        fontFamily: MONO_FONT,
        fontSize: 13.5,
        color: Colors.brand,
        backgroundColor: Colors.surface2,
    },
    blockquote: {
        borderLeftWidth: 3,
        borderLeftColor: Colors.brand,
        backgroundColor: Colors.surface2,
        borderTopRightRadius: Radius.sm,
        borderBottomRightRadius: Radius.sm,
        paddingLeft: Spacing.md,
        paddingRight: Spacing.md,
        paddingVertical: Spacing.sm,
        marginBottom: 10,
    },
    list: { marginBottom: 10, gap: 4 },
    listItem: { flexDirection: 'row', marginBottom: 4 },
    listMarker: {
        color: Colors.ink3,
        fontSize: 15,
        fontWeight: Type.semibold,
        lineHeight: 23.5,
        width: 24,
    },
    listItemBody: { flex: 1 },
    hr: {
        height: StyleSheet.hairlineWidth,
        backgroundColor: Colors.line2,
        marginVertical: Spacing.lg,
    },
    codeBlock: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: 1,
        borderColor: Colors.line2,
        marginBottom: 12,
        overflow: 'hidden',
    },
    codeHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: Spacing.md,
        paddingVertical: 8,
        backgroundColor: Colors.surface2,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
    },
    codeLang: { color: Colors.ink2, fontSize: Type.caption, fontWeight: Type.semibold, letterSpacing: 0.2 },
    codeCopyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    codeCopy: { color: Colors.ink2, fontSize: Type.caption, fontWeight: Type.semibold },
    codeText: {
        fontFamily: MONO_FONT,
        fontSize: 13,
        lineHeight: 19.5,
        color: Colors.ink,
        padding: Spacing.md,
    },
    tableScroll: { marginBottom: 12 },
    table: {
        backgroundColor: Colors.surface,
        borderWidth: 1,
        borderColor: Colors.line2,
        borderRadius: Radius.md,
        overflow: 'hidden',
    },
    tableRow: { flexDirection: 'row' },
    tableHeaderRow: { backgroundColor: Colors.surface2 },
    tableAltRow: { backgroundColor: Colors.bg },
    tableCell: {
        paddingHorizontal: Spacing.md,
        paddingVertical: 9,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        minWidth: 104,
    },
    tableCellText: { color: Colors.ink, fontSize: 13.5, lineHeight: 19 },
    svgBlock: {
        marginBottom: Spacing.sm,
        alignItems: 'center',
    },
    imageFrame: {
        borderRadius: Radius.md,
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        overflow: 'hidden',
        marginBottom: Spacing.sm,
    },
    markdownImage: {
        width: '100%',
        height: 200,
        backgroundColor: Colors.surface2,
    },
    imageCaption: {
        fontSize: Type.caption,
        color: Colors.ink3,
        paddingHorizontal: Spacing.sm,
        paddingVertical: 6,
    },
});
