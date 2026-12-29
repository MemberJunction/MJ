/**
 * Strict OPC package reader for `.vsdx` drawing archives (§3.1–3.2).
 */
import {
    CanonicalOpcPartKey,
    GetOpcRelsPathForPart,
    NormalizeDiagramArchivePath,
    ResolveOpcRelationshipTarget,
    ToDiagramArchiveLimits,
    type DiagramArchivePort,
} from './archive-port.js';
import { AssertFormatNotAborted, DecodeDiagramUtf8, EnsureDiagramFormatError, FailFormat, type DiagramAbortSignalLike } from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import { FindXmlChildren, GetXmlAttribute, ParseStrictXmlTree, type StrictXmlElement, type StrictXmlEventBudget } from './xml-reader.js';

export const OPC_RELS_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const OPC_CONTENT_TYPES_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const DRAWING_XML_NAMESPACE = 'http://schemas.microsoft.com/office/visio/2012/main';
export const OFFICE_DOC_RELS_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export const DRAWING_REL_TYPES = Object.freeze({
    Document: 'http://schemas.microsoft.com/visio/2010/relationships/document',
    Pages: 'http://schemas.microsoft.com/visio/2010/relationships/pages',
    Page: 'http://schemas.microsoft.com/visio/2010/relationships/page',
    Masters: 'http://schemas.microsoft.com/visio/2010/relationships/masters',
    Master: 'http://schemas.microsoft.com/visio/2010/relationships/master',
});

export const DRAWING_CONTENT_TYPES = Object.freeze({
    Document: 'application/vnd.ms-visio.drawing.main+xml',
    Pages: 'application/vnd.ms-visio.pages+xml',
    Page: 'application/vnd.ms-visio.page+xml',
    Masters: 'application/vnd.ms-visio.masters+xml',
    Master: 'application/vnd.ms-visio.master+xml',
    Relationships: 'application/vnd.openxmlformats-package.relationships+xml',
});

const RELS_NS: ReadonlySet<string> = new Set([OPC_RELS_NAMESPACE]);
const CT_NS: ReadonlySet<string> = new Set([OPC_CONTENT_TYPES_NAMESPACE]);
const PACKAGE_XML_EVENT_MULTIPLIER = 3; // Cumulative OPC package XML event cap scales at most 3x caller-lowered XmlMaxEvents

export interface OpcRelationship { Id: string; Type: string; TargetPart: string; }

export class OpcPackageReader {
    private readonly partsByKey = new Map<string, { Path: string; Bytes: Uint8Array }>();
    private readonly relsCache = new Map<string, ReadonlyArray<OpcRelationship>>();
    private readonly ctOverrides = new Map<string, string>();
    private readonly ctDefaults = new Map<string, string>();
    private readonly xmlEventBudget: StrictXmlEventBudget;
    private xmlPartsParsed = 0;

    public constructor(
        zipBytes: Uint8Array,
        archive: DiagramArchivePort,
        private readonly limits: Readonly<DiagramFormatLimits>,
        private readonly signal?: DiagramAbortSignalLike,
    ) {
        AssertFormatNotAborted(signal, 'vsdx');
        this.xmlEventBudget = {
            Consumed: 0,
            Max: Math.min(limits.XmlMaxPackageEvents, limits.XmlMaxEvents * PACKAGE_XML_EVENT_MULTIPLIER),
        };
        let rawParts: Map<string, Uint8Array>;
        try { rawParts = archive.ReadZip(zipBytes, ToDiagramArchiveLimits(limits, true)); }
        catch (err) { FailFormat('OPC_ARCHIVE_INVALID', err instanceof Error ? err.message : 'Failed to extract OPC archive.', 'vsdx'); }
        for (const [entryPath, entryBytes] of rawParts.entries()) {
            const normalized = NormalizeDiagramArchivePath(entryPath);
            const key = CanonicalOpcPartKey(normalized);
            if (this.partsByKey.has(key)) FailFormat('OPC_DUPLICATE_PART', `Duplicate OPC part collision detected for '${normalized}'.`, 'vsdx', { File: normalized });
            this.partsByKey.set(key, { Path: normalized, Bytes: entryBytes });
        }
        this.loadContentTypes();
    }

    /** Total cumulative XML streaming events consumed across all parts parsed from this package. */
    public get TotalXmlEvents(): number { return this.xmlEventBudget.Consumed; }

    /** Total number of XML part parses executed by this package reader. */
    public get XmlPartsParsed(): number { return this.xmlPartsParsed; }

    public HasPart(partPath: string): boolean { return this.partsByKey.has(CanonicalOpcPartKey(partPath)); }

    public GetPartBytes(partPath: string): Uint8Array {
        const entry = this.partsByKey.get(CanonicalOpcPartKey(partPath));
        if (!entry) FailFormat('OPC_MISSING_PART', `Required OPC part '${partPath}' is missing from archive.`, 'vsdx', { File: partPath });
        return entry.Bytes;
    }

    public GetContentType(partPath: string): string | undefined {
        const canonical = CanonicalOpcPartKey(partPath);
        const override = this.ctOverrides.get(canonical);
        if (override) return override;
        const dotIdx = canonical.lastIndexOf('.');
        return dotIdx >= 0 ? this.ctDefaults.get(canonical.slice(dotIdx + 1)) : undefined;
    }

    public ReadPartXml(partPath: string, allowedNamespaces: ReadonlySet<string>, allowUnqualified = false, foreignPolicy: 'reject' | 'skip' = 'reject'): StrictXmlElement {
        AssertFormatNotAborted(this.signal, 'vsdx');
        const bytes = this.GetPartBytes(partPath);
        const xmlText = DecodeDiagramUtf8(bytes, this.limits.ZipMaxSingleEntryBytes, partPath);
        this.xmlPartsParsed++;
        try {
            return ParseStrictXmlTree(xmlText, {
                FileName: partPath, Limits: this.limits, MaxTextBytes: bytes.byteLength,
                AllowedNamespaces: allowedNamespaces, AllowUnqualified: allowUnqualified, ForeignNamespacePolicy: foreignPolicy,
                Signal: this.signal, PackageEventBudget: this.xmlEventBudget,
            });
        } catch (err) {
            throw EnsureDiagramFormatError(err, 'vsdx', partPath);
        }
    }

    public ReadRelationships(sourcePartPath: string): ReadonlyArray<OpcRelationship> {
        const cacheKey = sourcePartPath ? CanonicalOpcPartKey(sourcePartPath) : '';
        const cached = this.relsCache.get(cacheKey);
        if (cached) return cached;
        const relsPath = GetOpcRelsPathForPart(sourcePartPath);
        if (!this.HasPart(relsPath)) { this.relsCache.set(cacheKey, []); return []; }
        const root = this.ReadPartXml(relsPath, RELS_NS, false);
        if (root.LocalName !== 'Relationships') FailFormat('OPC_INVALID_RELS', `Expected <Relationships> root in '${relsPath}', got <${root.LocalName}>.`, 'vsdx', { File: relsPath });
        const rels: OpcRelationship[] = [];
        const seenIds = new Set<string>();
        for (const child of FindXmlChildren(root, 'Relationship', OPC_RELS_NAMESPACE)) {
            const id = GetXmlAttribute(child, 'Id')?.trim() ?? '';
            const type = GetXmlAttribute(child, 'Type')?.trim() ?? '';
            const target = GetXmlAttribute(child, 'Target')?.trim() ?? '';
            const targetMode = GetXmlAttribute(child, 'TargetMode')?.trim();
            if (!id || !type || !target) FailFormat('OPC_INVALID_RELS', `Incomplete <Relationship> entry in '${relsPath}'.`, 'vsdx', child.Location);
            if (seenIds.has(id)) FailFormat('OPC_DUPLICATE_REL_ID', `Duplicate relationship Id '${id}' in '${relsPath}'.`, 'vsdx', child.Location);
            seenIds.add(id);
            let targetPart: string;
            try { targetPart = ResolveOpcRelationshipTarget(sourcePartPath, target, targetMode); }
            catch (err) { FailFormat('OPC_UNSAFE_REL_TARGET', err instanceof Error ? err.message : `Unsafe relationship target '${target}'.`, 'vsdx', child.Location); }
            rels.push({ Id: id, Type: type, TargetPart: targetPart });
        }
        this.relsCache.set(cacheKey, rels);
        return rels;
    }

    public ResolveTargetByType(sourcePartPath: string, relType: string): string | undefined {
        return this.ReadRelationships(sourcePartPath).find((r) => r.Type === relType)?.TargetPart;
    }

    public ResolveTargetById(sourcePartPath: string, relId: string): string | undefined {
        return this.ReadRelationships(sourcePartPath).find((r) => r.Id === relId)?.TargetPart;
    }

    private loadContentTypes(): void {
        const ctPath = '[Content_Types].xml';
        if (!this.HasPart(ctPath)) FailFormat('OPC_MISSING_CONTENT_TYPES', 'Required OPC [Content_Types].xml part is missing.', 'vsdx', { File: ctPath });
        const root = this.ReadPartXml(ctPath, CT_NS, false);
        if (root.LocalName !== 'Types') FailFormat('OPC_INVALID_CONTENT_TYPES', `Expected <Types> root in [Content_Types].xml, got <${root.LocalName}>.`, 'vsdx', root.Location);
        for (const def of FindXmlChildren(root, 'Default', OPC_CONTENT_TYPES_NAMESPACE)) {
            const ext = GetXmlAttribute(def, 'Extension')?.trim().toLowerCase();
            const ct = GetXmlAttribute(def, 'ContentType')?.trim();
            if (ext && ct) this.ctDefaults.set(ext, ct);
        }
        for (const ov of FindXmlChildren(root, 'Override', OPC_CONTENT_TYPES_NAMESPACE)) {
            const pn = GetXmlAttribute(ov, 'PartName')?.trim();
            const ct = GetXmlAttribute(ov, 'ContentType')?.trim();
            if (pn && ct) this.ctOverrides.set(CanonicalOpcPartKey(pn.startsWith('/') ? pn.slice(1) : pn), ct);
        }
    }
}
