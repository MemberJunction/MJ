import { describe, expect, it } from 'vitest';
import {
    CanonicalOpcPartKey,
    CollectXmlText,
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    DEFAULT_DIAGRAM_FORMAT_LIMITS,
    DiagramFormatError,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    EscapeFormatXmlAttribute,
    FormatIdAllocator,
    GetXmlAttribute,
    NormalizeDiagramArchivePath,
    ParseBoundedJson,
    ParseStrictXmlTree,
    ResolveDiagramFormatLimits,
    ResolveOpcRelationshipTarget,
    SliceUtf8Prefix,
    StreamStrictXml,
    StripHtmlToPlainText,
} from '../formats/index.js';

describe('PR1-S09: Strict XML reader, policy limits, JSON/Base64/OPC bounds', () => {
    it('parses valid namespaced XML with xml declaration cleanly', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Root xmlns="urn:icf:test" title="Claire Dubois — ICF Flight Review">
  <Child id="c1">Comté d&apos;Affinage &amp; Brie</Child>
</Root>`;
        const tree = ParseStrictXmlTree(xml, {
            FileName: 'icf.xml',
            AllowedNamespaces: new Set(['urn:icf:test']),
            AllowUnqualified: false,
        });
        expect(tree.LocalName).toBe('Root');
        expect(tree.NamespaceUri).toBe('urn:icf:test');
        expect(GetXmlAttribute(tree, 'title')).toBe('Claire Dubois — ICF Flight Review');
        expect(tree.Children).toHaveLength(1);
        expect(tree.Children[0]?.Text).toBe("Comté d'Affinage & Brie");
    });

    it('fatally rejects DOCTYPE and XXE entity declarations before child processing', () => {
        let openedTags = 0;
        const xxe = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<root>&xxe;</root>`;
        expect(() =>
            StreamStrictXml(xxe, {
                OnOpenTag() {
                    openedTags++;
                },
            }),
        ).toThrowError(DiagramFormatError);
        expect(openedTags).toBe(0);
    });

    it('rejects XML processing instructions other than the XML declaration', () => {
        const xml = `<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="evil.xsl"?><root/>`;
        expect(() => ParseStrictXmlTree(xml)).toThrow(/XML_PI_FORBIDDEN/);
    });

    it('enforces depth, event, attribute, and aggregate text budgets', () => {
        const deepXml = '<a>'.repeat(20) + 'ok' + '</a>'.repeat(20);
        expect(() => ParseStrictXmlTree(deepXml, { Limits: { XmlMaxDepth: 10 } })).toThrow(/XML_DEPTH_LIMIT_EXCEEDED/);

        const manyEvents = `<root>${'<n/>'.repeat(40)}</root>`;
        expect(() => ParseStrictXmlTree(manyEvents, { Limits: { XmlMaxEvents: 30 } })).toThrow(/XML_EVENT_LIMIT_EXCEEDED/);

        const manyAttrs = `<root ${Array.from({ length: 12 }, (_, i) => `a${i}="${i}"`).join(' ')}/>`;
        expect(() => ParseStrictXmlTree(manyAttrs, { Limits: { XmlMaxAttributesPerElement: 8 } })).toThrow(/XML_ATTRIBUTE_LIMIT_EXCEEDED/);

        const bigText = `<root>${'x'.repeat(200)}</root>`;
        expect(() => ParseStrictXmlTree(bigText, { MaxTextBytes: 50 })).toThrow(/XML_TEXT_LIMIT_EXCEEDED/);
    });

    it('rejects unmapped foreign namespaces by default and skips them only when configured', () => {
        const xml = `<root xmlns="urn:icf:a" xmlns:ext="urn:evil:b"><ext:payload>bad</ext:payload><ok>good</ok></root>`;
        expect(() =>
            ParseStrictXmlTree(xml, {
                AllowedNamespaces: new Set(['urn:icf:a']),
                AllowUnqualified: false,
            }),
        ).toThrow(/XML_FOREIGN_NAMESPACE/);

        const skipped = ParseStrictXmlTree(xml, {
            AllowedNamespaces: new Set(['urn:icf:a']),
            AllowUnqualified: false,
            ForeignNamespacePolicy: 'skip',
        });
        expect(skipped.Children).toHaveLength(1);
        expect(skipped.Children[0]?.LocalName).toBe('ok');
    });

    it('reports location on malformed XML syntax and respects abort signals', () => {
        expect(() => ParseStrictXmlTree('<root><unclosed></root>', { FileName: 'broken.xml' })).toThrow(/XML_SYNTAX_ERROR/);
        expect(() => ParseStrictXmlTree('<root/>', { Signal: { aborted: true } })).toThrow(/ABORTED/);
    });

    it('enforces downward-only policy ceiling in ResolveDiagramFormatLimits', () => {
        const lowered = ResolveDiagramFormatLimits({ XmlMaxDepth: 32, MermaidMaxNestingDepth: 16 });
        expect(lowered.XmlMaxDepth).toBe(32);
        expect(lowered.MermaidMaxNestingDepth).toBe(16);

        expect(() =>
            ResolveDiagramFormatLimits({ XmlMaxDepth: DEFAULT_DIAGRAM_FORMAT_LIMITS.XmlMaxDepth + 1 }),
        ).toThrow(/cannot exceed policy ceiling/i);
        expect(() => ResolveDiagramFormatLimits({ XmlMaxDepth: 0 })).toThrow(/positive integer/i);
    });

    it('guards ParseBoundedJson against duplicate keys, prototype keys, depth, and tokens', () => {
        expect(() => ParseBoundedJson('{"a":1,"a":2}', 1024, 16, 100)).toThrow(/JSON_DUPLICATE_KEY/);
        expect(() => ParseBoundedJson('{"__proto__":{"polluted":true}}', 1024, 16, 100)).toThrow(/JSON_FORBIDDEN_KEY/);
        expect(() => ParseBoundedJson('{"constructor":{}}', 1024, 16, 100)).toThrow(/JSON_FORBIDDEN_KEY/);
        expect(() => ParseBoundedJson('[[[[[1]]]]]', 1024, 3, 100)).toThrow(/JSON_DEPTH_LIMIT_EXCEEDED/);
        expect(() => ParseBoundedJson('[1,2,3,4,5,6]', 1024, 16, 5)).toThrow(/JSON_TOKEN_LIMIT_EXCEEDED/);
        expect(ParseBoundedJson('{"reviewer":"Claire Dubois"}', 1024, 16, 100)).toEqual({ reviewer: 'Claire Dubois' });
    });

    it('validates strict RFC 4648 Base64 encoding and rejects malformed or oversized payloads', () => {
        const bytes = EncodeDiagramUtf8('ICF World Cheese Cup — Claire Dubois');
        const b64 = EncodeDiagramBase64(bytes);
        expect(DecodeDiagramBase64Strict(b64)).toEqual(bytes);

        expect(() => DecodeDiagramBase64Strict('abc')).toThrow(/INVALID_BASE64/);
        expect(() => DecodeDiagramBase64Strict('ab$d')).toThrow(/INVALID_BASE64/);
        expect(() => DecodeDiagramBase64Strict('AA=A')).toThrow(/INVALID_BASE64/);
        // Non-canonical trailing padding bits ('AB==' has low 4 bits = 0001)
        expect(() => DecodeDiagramBase64Strict('AB==')).toThrow(/INVALID_BASE64/);
        expect(() => DecodeDiagramBase64Strict(b64, 4)).toThrow(/BASE64_LIMIT_EXCEEDED/);
    });

    it('validates OPC paths and relationship targets against traversal and external URIs', () => {
        expect(NormalizeDiagramArchivePath('visio\\pages/./page1.xml')).toBe('visio/pages/page1.xml');
        expect(CanonicalOpcPartKey('visio/pages/Page%31.xml')).toBe('visio/pages/page1.xml');
        expect(ResolveOpcRelationshipTarget('visio/pages/pages.xml', '../masters/masters.xml')).toBe('visio/masters/masters.xml');

        expect(() => NormalizeDiagramArchivePath('../escape.xml')).toThrow(/traversal/i);
        expect(() => NormalizeDiagramArchivePath('/abs/path.xml')).toThrow(/Absolute/i);
        expect(() => NormalizeDiagramArchivePath('C:\\secret\\a.xml')).toThrow(/Absolute/i);
        expect(() => NormalizeDiagramArchivePath('a/__proto__/b.xml')).toThrow(/prototype/i);
        expect(() => NormalizeDiagramArchivePath('a\0b.xml')).toThrow(/null byte/i);

        expect(() => ResolveOpcRelationshipTarget('visio/document.xml', 'https://evil.example/x.xml')).toThrow(/External/i);
        expect(() => ResolveOpcRelationshipTarget('visio/document.xml', 'pages/page1.xml', 'External')).toThrow(/External/i);
        expect(() => ResolveOpcRelationshipTarget('visio/document.xml', '../../escape.xml')).toThrow(/escapes/i);
    });

    it('strips HTML tags and script/style bodies in linear time while preserving literal < comparisons', () => {
        const dirty = '<div><b>Claire Dubois</b><script>alert("xss")</script><br/>ICF Jury<style>body{background:url(x)}</style></div>';
        expect(StripHtmlToPlainText(dirty)).toBe('Claire Dubois\nICF Jury');
        expect(StripHtmlToPlainText('Amount < 500 EUR')).toBe('Amount < 500 EUR');
        expect(StripHtmlToPlainText('Rate <10% or >20%')).toBe('Rate <10% or >20%');
        expect(StripHtmlToPlainText('<span>A &lt; B and C < 10</span>')).toBe('A < B and C < 10');
        expect(EscapeFormatXmlAttribute('Line 1\nLine 2\tCol\rCR')).toBe('Line 1&#10;Line 2&#9;Col&#13;CR');
        const parsedAttr = ParseStrictXmlTree(`<root v="${EscapeFormatXmlAttribute('Line 1\nLine 2\tCol')}"/>`);
        expect(GetXmlAttribute(parsedAttr, 'v')).toBe('Line 1\nLine 2\tCol');
    });

    it('allocates distinct sanitized IDs in amortized O(1) time and trims UTF-8 previews on character boundaries', () => {
        const alloc = new FormatIdAllocator();
        expect(alloc.Allocate('node.1')).toBe('node_1');
        expect(alloc.Allocate('node_1')).toBe('node_1_2');
        expect(alloc.Allocate('node-1')).toBe('node-1');

        const buf2 = EncodeDiagramUtf8(`${'a'.repeat(4095)}é!`);
        expect(DecodeDiagramUtf8(SliceUtf8Prefix(buf2, 4096))).toBe('a'.repeat(4095));
        const buf3 = EncodeDiagramUtf8(`${'a'.repeat(4094)}—!`);
        expect(DecodeDiagramUtf8(SliceUtf8Prefix(buf3, 4096))).toBe('a'.repeat(4094));
        const buf4 = EncodeDiagramUtf8(`${'a'.repeat(4093)}🧀!`);
        expect(DecodeDiagramUtf8(SliceUtf8Prefix(buf4, 4096))).toBe('a'.repeat(4093));
    });

    it('Cycle 4 F-7: preserves document order for mixed-content XML text across inline child elements', () => {
        const vsdxLike = ParseStrictXmlTree('<Text>Case <fld>42</fld> for <cp/>Claire</Text>');
        expect(CollectXmlText(vsdxLike)).toBe('Case 42 for Claire');

        const svgLike = ParseStrictXmlTree('<text>Client <tspan>Claire <tspan>M.</tspan></tspan> Dubois</text>');
        expect(CollectXmlText(svgLike)).toBe('Client Claire M. Dubois');
    });
});
