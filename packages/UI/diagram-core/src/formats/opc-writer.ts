/**
 * Deterministic OPC package writer for `.vsdx` drawing archives (§3.2, PR1-S11).
 *
 * Generates `[Content_Types].xml`, package/part `.rels` files, and ordered PKZIP entries
 * via `DiagramArchivePort.WriteZip`.
 */
import {
    GetOpcRelsPathForPart,
    NormalizeDiagramArchivePath,
    type DiagramArchiveEntry,
    type DiagramArchivePort,
} from './archive-port.js';
import { DecodeDiagramUtf8, EncodeDiagramUtf8, EnsureDiagramFormatError, EscapeFormatXmlAttribute, FailFormat } from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    DRAWING_CONTENT_TYPES,
    DRAWING_XML_NAMESPACE,
    OFFICE_DOC_RELS_NAMESPACE,
    OPC_CONTENT_TYPES_NAMESPACE,
    OPC_RELS_NAMESPACE,
} from './opc-parts.js';
import { StreamStrictXml, type StrictXmlEventBudget } from './xml-reader.js';

const PACKAGE_XML_EVENT_MULTIPLIER = 3; // Cumulative OPC package XML event cap scales at most 3x caller-lowered XmlMaxEvents

const VSDX_EXPORT_NAMESPACES: ReadonlySet<string> = new Set([
    OPC_CONTENT_TYPES_NAMESPACE,
    OPC_RELS_NAMESPACE,
    DRAWING_XML_NAMESPACE,
    OFFICE_DOC_RELS_NAMESPACE,
]);

interface PendingRel {
    Id: string;
    Type: string;
    Target: string;
}

/** Deterministic OPC archive builder collecting XML parts, content types, and relationships. */
export class OpcPackageBuilder {
    private readonly parts = new Map<string, Uint8Array>();
    private readonly overrides = new Map<string, string>();
    private readonly relsBySource = new Map<string, PendingRel[]>();

    /** Adds a UTF-8 XML part with an explicit OPC content-type override. */
    public AddXmlPart(partPath: string, xml: string, contentType: string): void {
        const normalized = NormalizeDiagramArchivePath(partPath);
        this.parts.set(normalized, EncodeDiagramUtf8(xml));
        this.overrides.set(normalized, contentType);
    }

    /** Registers a relative internal OPC relationship from `sourcePart` (`''` for package root) to `targetPart`. */
    public AddRelationship(sourcePart: string, relType: string, targetPart: string): string {
        const normalizedSource = sourcePart ? NormalizeDiagramArchivePath(sourcePart) : '';
        const normalizedTarget = NormalizeDiagramArchivePath(targetPart);
        const list = this.relsBySource.get(normalizedSource) ?? [];
        const relId = `rId${list.length + 1}`;
        const relTarget = computeRelativeOpcTarget(normalizedSource, normalizedTarget);
        list.push({ Id: relId, Type: relType, Target: relTarget });
        this.relsBySource.set(normalizedSource, list);
        return relId;
    }

    /** Finalizes `[Content_Types].xml` and all `.rels` parts, optionally enforcing reader limits, returning PKZIP bytes. */
    public Build(archive: DiagramArchivePort, limits?: Readonly<DiagramFormatLimits>): Uint8Array {
        const entries: DiagramArchiveEntry[] = [];
        entries.push({
            Name: '[Content_Types].xml',
            Data: EncodeDiagramUtf8(this.renderContentTypesXml()),
        });

        const relSources = [...this.relsBySource.keys()].sort();
        for (const source of relSources) {
            const rels = this.relsBySource.get(source)!;
            if (rels.length === 0) continue;
            entries.push({
                Name: GetOpcRelsPathForPart(source),
                Data: EncodeDiagramUtf8(renderRelationshipsXml(rels)),
            });
        }

        const partNames = [...this.parts.keys()].sort();
        for (const name of partNames) {
            entries.push({
                Name: name,
                Data: this.parts.get(name)!,
            });
        }

        if (limits) {
            if (entries.length > limits.ZipMaxEntries) {
                FailFormat('ZIP_ENTRY_LIMIT_EXCEEDED', `Exported .vsdx archive has ${entries.length} entries, exceeding limit (${limits.ZipMaxEntries}).`, 'vsdx');
            }
            let totalUncompressed = 0;
            const packageEventBudget: StrictXmlEventBudget = {
                Consumed: 0,
                Max: Math.min(limits.XmlMaxPackageEvents, limits.XmlMaxEvents * PACKAGE_XML_EVENT_MULTIPLIER),
            };
            for (const entry of entries) {
                if (entry.Data.byteLength > limits.ZipMaxSingleEntryBytes) {
                    FailFormat('ZIP_ENTRY_SIZE_LIMIT_EXCEEDED', `Exported part '${entry.Name}' (${entry.Data.byteLength} bytes) exceeds single-entry limit (${limits.ZipMaxSingleEntryBytes} bytes).`, 'vsdx', { File: entry.Name });
                }
                totalUncompressed += entry.Data.byteLength;
                if (totalUncompressed > limits.ZipMaxTotalUncompressedBytes) {
                    FailFormat('ZIP_TOTAL_SIZE_LIMIT_EXCEEDED', `Exported .vsdx uncompressed total (${totalUncompressed} bytes) exceeds limit (${limits.ZipMaxTotalUncompressedBytes} bytes).`, 'vsdx', { File: entry.Name });
                }
                const xml = DecodeDiagramUtf8(entry.Data, limits.ZipMaxSingleEntryBytes, entry.Name);
                try {
                    StreamStrictXml(xml, {}, {
                        FileName: entry.Name,
                        Limits: limits,
                        AllowedNamespaces: VSDX_EXPORT_NAMESPACES,
                        AllowUnqualified: false,
                        ForeignNamespacePolicy: 'reject',
                        PackageEventBudget: packageEventBudget,
                    });
                } catch (err) {
                    throw EnsureDiagramFormatError(err, 'vsdx', entry.Name);
                }
            }
        }

        const zipBytes = archive.WriteZip(entries);
        if (limits && zipBytes.byteLength > limits.ZipMaxCompressedBytes) {
            FailFormat('BYTE_LIMIT_EXCEEDED', `Exported .vsdx archive (${zipBytes.byteLength} bytes) exceeds compressed limit (${limits.ZipMaxCompressedBytes} bytes).`, 'vsdx');
        }
        return zipBytes;
    }

    private renderContentTypesXml(): string {
        const lines: string[] = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            `<Types xmlns="${OPC_CONTENT_TYPES_NAMESPACE}">`,
            `<Default Extension="rels" ContentType="${DRAWING_CONTENT_TYPES.Relationships}"/>`,
            '<Default Extension="xml" ContentType="application/xml"/>',
        ];
        const sortedPaths = [...this.overrides.keys()].sort();
        for (const path of sortedPaths) {
            const ct = this.overrides.get(path)!;
            lines.push(`<Override PartName="/${EscapeFormatXmlAttribute(path)}" ContentType="${EscapeFormatXmlAttribute(ct)}"/>`);
        }
        lines.push('</Types>');
        return lines.join('\n');
    }
}

function renderRelationshipsXml(rels: readonly PendingRel[]): string {
    const lines: string[] = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        `<Relationships xmlns="${OPC_RELS_NAMESPACE}">`,
    ];
    for (const rel of rels) {
        lines.push(
            `<Relationship Id="${EscapeFormatXmlAttribute(rel.Id)}" Type="${EscapeFormatXmlAttribute(rel.Type)}" Target="${EscapeFormatXmlAttribute(rel.Target)}"/>`,
        );
    }
    lines.push('</Relationships>');
    return lines.join('\n');
}

function computeRelativeOpcTarget(sourcePart: string, targetPart: string): string {
    if (!sourcePart) {
        return targetPart;
    }
    const sourceDir = sourcePart.split('/').slice(0, -1);
    const targetParts = targetPart.split('/');
    let common = 0;
    while (common < sourceDir.length && common < targetParts.length - 1 && sourceDir[common] === targetParts[common]) {
        common++;
    }
    const up = new Array<string>(sourceDir.length - common).fill('..');
    return [...up, ...targetParts.slice(common)].join('/');
}
