/**
 * Strict, bounded streaming XML reader backed by `saxes` (`{ xmlns: true }`, §3.1).
 */
import { SaxesParser, type SaxesAttributeNS, type SaxesTagNS } from 'saxes';
import {
    AssertFormatNotAborted,
    DiagramFormatError,
    MeasureUtf8ByteLength,
    type DiagramAbortSignalLike,
    type DiagramFormatLocation,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';

export interface StrictXmlAttribute { LocalName: string; NamespaceUri: string; Value: string; }
export type StrictXmlContentNode = string | StrictXmlElement;

export interface StrictXmlElement {
    LocalName: string;
    NamespaceUri: string;
    Attributes: ReadonlyArray<StrictXmlAttribute>;
    Text: string;
    Children: ReadonlyArray<StrictXmlElement>;
    Content?: ReadonlyArray<StrictXmlContentNode>;
    Location: DiagramFormatLocation;
}

export interface StrictXmlEventBudget {
    Consumed: number;
    Max: number;
}

export interface StrictXmlOptions {
    FileName?: string;
    Limits?: Partial<DiagramFormatLimits>;
    MaxTextBytes?: number;
    AllowedNamespaces?: ReadonlySet<string>;
    AllowUnqualified?: boolean;
    ForeignNamespacePolicy?: 'reject' | 'skip';
    Signal?: DiagramAbortSignalLike;
    PackageEventBudget?: StrictXmlEventBudget;
}

export interface StrictXmlHandlers {
    OnOpenTag?: (localName: string, namespaceUri: string, attributes: ReadonlyArray<StrictXmlAttribute>, location: DiagramFormatLocation) => void;
    OnCloseTag?: (localName: string, namespaceUri: string, location: DiagramFormatLocation) => void;
    OnText?: (text: string, location: DiagramFormatLocation) => void;
}

const STREAM_CHUNK_CHARS = 65_536; // Feed saxes in 64K-char chunks to honor abort signals promptly

export function StreamStrictXml(xml: string, handlers: StrictXmlHandlers, options: StrictXmlOptions = {}): void {
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const inputBytes = MeasureUtf8ByteLength(xml);
    const maxTextBytes = options.MaxTextBytes !== undefined ? Math.min(options.MaxTextBytes, Math.max(inputBytes, 1)) : Math.max(inputBytes, 1);
    const allowUnqualified = options.AllowUnqualified ?? true;
    const foreignPolicy = options.ForeignNamespacePolicy ?? 'reject';
    const parser = new SaxesParser({ xmlns: true, position: true, fileName: options.FileName });

    let depth = 0, events = 0, textBytes = 0, skipDepth = 0;
    let fatalError: DiagramFormatError | null = null;
    const loc = (): DiagramFormatLocation => ({ File: options.FileName, Line: parser.line, Column: parser.column, Offset: parser.position });
    const fail = (code: string, message: string): never => { const err = new DiagramFormatError(code, message, loc()); fatalError = err; throw err; };
    const bumpEvent = (): void => {
        if (++events > limits.XmlMaxEvents) fail('XML_EVENT_LIMIT_EXCEEDED', `XML event count exceeded limit (${limits.XmlMaxEvents}).`);
        if (options.PackageEventBudget && ++options.PackageEventBudget.Consumed > options.PackageEventBudget.Max) {
            fail('XML_PACKAGE_EVENT_LIMIT_EXCEEDED', `Cumulative XML event count exceeded package limit (${options.PackageEventBudget.Max}).`);
        }
    };
    const handleText = (text: string): void => {
        bumpEvent();
        if (skipDepth > 0) return;
        textBytes += MeasureUtf8ByteLength(text);
        if (textBytes > maxTextBytes) fail('XML_TEXT_LIMIT_EXCEEDED', `Aggregate XML text exceeded budget (${maxTextBytes} bytes).`);
        handlers.OnText?.(text, loc());
    };

    parser.on('doctype', () => fail('XML_DOCTYPE_FORBIDDEN', 'XML DOCTYPE and entity declarations are forbidden.'));
    parser.on('processinginstruction', (pi) => fail('XML_PI_FORBIDDEN', `XML processing instruction '<?${pi.target}?>' is forbidden.`));
    parser.on('error', (err) => { if (!fatalError) fail('XML_SYNTAX_ERROR', err.message || 'Malformed XML input.'); });
    parser.on('text', handleText);
    parser.on('cdata', handleText);

    parser.on('opentag', (tag: SaxesTagNS) => {
        bumpEvent();
        if (++depth > limits.XmlMaxDepth) fail('XML_DEPTH_LIMIT_EXCEEDED', `XML nesting depth exceeded limit (${limits.XmlMaxDepth}).`);
        if (skipDepth > 0) { skipDepth++; return; }
        const nsAllowed = !tag.uri ? allowUnqualified : !options.AllowedNamespaces || options.AllowedNamespaces.has(tag.uri);
        if (!nsAllowed) {
            if (foreignPolicy === 'skip') { skipDepth = 1; return; }
            fail('XML_FOREIGN_NAMESPACE', `Unmapped XML namespace '${tag.uri}' on element '${tag.local}'.`);
        }
        const rawAttrs = Object.values(tag.attributes) as SaxesAttributeNS[];
        if (rawAttrs.length > limits.XmlMaxAttributesPerElement) {
            fail('XML_ATTRIBUTE_LIMIT_EXCEEDED', `Element '${tag.local}' has ${rawAttrs.length} attributes, exceeding limit (${limits.XmlMaxAttributesPerElement}).`);
        }
        const attrs: StrictXmlAttribute[] = [];
        for (const a of rawAttrs) {
            if (a.uri !== 'http://www.w3.org/2000/xmlns/' && a.name !== 'xmlns') attrs.push({ LocalName: a.local, NamespaceUri: a.uri, Value: a.value });
        }
        handlers.OnOpenTag?.(tag.local, tag.uri, attrs, loc());
    });

    parser.on('closetag', (tag: SaxesTagNS) => {
        bumpEvent();
        depth = Math.max(0, depth - 1);
        if (skipDepth > 0) { skipDepth--; return; }
        handlers.OnCloseTag?.(tag.local, tag.uri, loc());
    });

    for (let offset = 0; offset < xml.length; offset += STREAM_CHUNK_CHARS) {
        AssertFormatNotAborted(options.Signal);
        parser.write(xml.slice(offset, offset + STREAM_CHUNK_CHARS));
    }
    parser.close();
}

export function ParseStrictXmlTree(xml: string, options: StrictXmlOptions = {}): StrictXmlElement {
    interface MutableNode {
        LocalName: string;
        NamespaceUri: string;
        Attributes: ReadonlyArray<StrictXmlAttribute>;
        TextParts: string[];
        Children: StrictXmlElement[];
        Content: StrictXmlContentNode[];
        Location: DiagramFormatLocation;
    }
    const stack: MutableNode[] = [];
    let root: StrictXmlElement | null = null;
    StreamStrictXml(xml, {
        OnOpenTag(LocalName, NamespaceUri, Attributes, Location) {
            stack.push({ LocalName, NamespaceUri, Attributes, TextParts: [], Children: [], Content: [], Location });
        },
        OnText(text) {
            const top = stack[stack.length - 1];
            if (!top) return;
            top.TextParts.push(text);
            top.Content.push(text);
        },
        OnCloseTag() {
            const p = stack.pop();
            if (!p) return;
            const node: StrictXmlElement = {
                LocalName: p.LocalName, NamespaceUri: p.NamespaceUri, Attributes: p.Attributes,
                Text: p.TextParts.join(''), Children: p.Children, Content: p.Content, Location: p.Location,
            };
            const parent = stack[stack.length - 1];
            if (parent) {
                parent.Children.push(node);
                parent.Content.push(node);
            } else {
                root = node;
            }
        },
    }, options);
    if (!root) throw new DiagramFormatError('XML_EMPTY', 'XML input contained no root element.', { File: options.FileName });
    return root;
}

export function GetXmlAttribute(el: StrictXmlElement, localName: string, namespaceUri?: string): string | undefined {
    return el.Attributes.find((a) => a.LocalName === localName && (namespaceUri === undefined || a.NamespaceUri === namespaceUri))?.Value;
}

export function FindXmlChild(el: StrictXmlElement, localName: string, namespaceUri?: string): StrictXmlElement | undefined {
    return el.Children.find((c) => c.LocalName === localName && (namespaceUri === undefined || c.NamespaceUri === namespaceUri));
}

export function FindXmlChildren(el: StrictXmlElement, localName: string, namespaceUri?: string): StrictXmlElement[] {
    return el.Children.filter((c) => c.LocalName === localName && (namespaceUri === undefined || c.NamespaceUri === namespaceUri));
}

export function CollectXmlText(element: StrictXmlElement): string {
    const parts: string[] = [];
    const stack: StrictXmlContentNode[] = [element];
    while (stack.length > 0) {
        const item = stack.pop()!;
        if (typeof item === 'string') { parts.push(item); continue; }
        if (item.Content) {
            for (let i = item.Content.length - 1; i >= 0; i--) stack.push(item.Content[i]!);
        } else {
            for (let i = item.Children.length - 1; i >= 0; i--) stack.push(item.Children[i]!);
            if (item.Text) stack.push(item.Text);
        }
    }
    return parts.join('');
}
