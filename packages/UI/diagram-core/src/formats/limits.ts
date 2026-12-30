/**
 * Configurable denial-of-service limits for `@memberjunction/diagram-core/formats`.
 *
 * All values represent measured default resource ceilings aligned with §3.1 of the
 * MJ Diagrams architecture specification. Server policy is authoritative: callers may
 * only lower limits below the configured ceiling, never raise them.
 */

export interface DiagramFormatLimits {
    /** Maximum compressed ZIP archive size in bytes. */
    ZipMaxCompressedBytes: number;
    /** Maximum central-directory entry count in one ZIP archive. */
    ZipMaxEntries: number;
    /** Maximum uncompressed byte size for any single ZIP entry. */
    ZipMaxSingleEntryBytes: number;
    /** Maximum cumulative uncompressed byte size across one ZIP archive. */
    ZipMaxTotalUncompressedBytes: number;
    /** Maximum decompression ratio guarding against zip bombs. */
    ZipMaxCompressionRatio: number;
    /** Minimum uncompressed byte allowance floor before ratio enforcement triggers. */
    ZipMinExpansionAllowanceBytes: number;
    /** Maximum total uncompressed content bytes for Standard Import archives. */
    StandardImportMaxTotalBytes: number;
    /** Maximum byte size for Standard Import `document.json`. */
    StandardImportMaxDocumentBytes: number;
    /** Maximum byte size for Standard Import data payloads. */
    StandardImportMaxDataBytes: number;
    /** Maximum aggregate image byte budget for Standard Import packages. */
    StandardImportMaxImageBytes: number;
    /** Maximum inflated bytes for a single compressed mxGraph page. */
    CompressedPageMaxInflatedBytes: number;
    /** Maximum aggregate inflated bytes across all compressed mxGraph pages. */
    CompressedPageMaxAggregateBytes: number;
    /** Maximum XML element nesting depth. */
    XmlMaxDepth: number;
    /** Maximum XML streaming parser events per document. */
    XmlMaxEvents: number;
    /** Maximum cumulative XML streaming parser events across all parts of one OPC package. */
    XmlMaxPackageEvents: number;
    /** Maximum attribute count on any single XML element. */
    XmlMaxAttributesPerElement: number;
    /** Maximum JSON container nesting depth. */
    JsonMaxDepth: number;
    /** Maximum JSON token budget before object materialization. */
    JsonMaxTokens: number;
    /** Maximum Mermaid text input size in UTF-8 bytes. */
    MermaidMaxInputBytes: number;
    /** Maximum nesting depth for Mermaid subgraphs, composite states, and fragments. */
    MermaidMaxNestingDepth: number;
    /** Maximum SVG text input size in UTF-8 bytes. */
    SvgMaxInputBytes: number;
    /** Maximum authored diagram elements (nodes, edges, groups, annotations) per import. */
    MaxImportedElements: number;
    /** Maximum path command segments parsed from any single SVG or shape path. */
    MaxPathCommands: number;
    /** Maximum connection points parsed or materialized on any single drawing shape. */
    MaxConnectionPointsPerShape: number;
    /** Maximum aggregate expanded ports across a single drawing import. */
    MaxExpandedPorts: number;
    /** Maximum aggregate expanded shape cells across a single drawing import. */
    MaxExpandedCells: number;
    /** Maximum aggregate expanded geometry rows across a single drawing import. */
    MaxExpandedGeometryRows: number;
    /** Maximum master inheritance hop depth for OPC drawing packages. */
    MaxMasterInheritanceDepth: number;
    /** Maximum `<Master>` index entries allowed in a single `.vsdx` package. */
    MaxVsdxMasters: number;
    /** Maximum `<Page>` index entries allowed in a single `.vsdx` package. */
    MaxVsdxPages: number;
    /** Maximum nodes allowed for synchronous Dagre hierarchical layout during Mermaid import. */
    MermaidMaxHierarchicalLayoutNodes: number;
    /** Maximum edges allowed for synchronous Dagre hierarchical layout during Mermaid import. */
    MermaidMaxHierarchicalLayoutEdges: number;
    /** Maximum node*edge product allowed for synchronous Dagre layout during Mermaid import. */
    MermaidMaxHierarchicalLayoutComplexity: number;
    /** Maximum browser canvas rasterization budget in megapixels per page. */
    MaxRenderMegapixels: number;
}

/** Default measured denial-of-service policy ceilings for all diagram import/export codecs (§3.1). */
export const DEFAULT_DIAGRAM_FORMAT_LIMITS: Readonly<DiagramFormatLimits> = Object.freeze({
    ZipMaxCompressedBytes: 50 * 1024 * 1024, // 50 MiB compressed ZIP ceiling matching Office archive defaults
    ZipMaxEntries: 1024, // 1,024 entries ceiling matching Office archive defaults
    ZipMaxSingleEntryBytes: 24 * 1024 * 1024, // 24 MiB single unpacked part ceiling
    ZipMaxTotalUncompressedBytes: 96 * 1024 * 1024, // 96 MiB aggregate unpacked archive heap ceiling
    ZipMaxCompressionRatio: 150, // 150:1 compression ratio ceiling guarding against zip bombs
    ZipMinExpansionAllowanceBytes: 1024 * 1024, // 1 MiB minimum allowance floor before ratio rejection triggers
    StandardImportMaxTotalBytes: 50 * 1000 * 1000, // 50 MB total Standard Import package budget
    StandardImportMaxDocumentBytes: 2 * 1000 * 1000, // 2 MB Standard Import document.json ceiling
    StandardImportMaxDataBytes: 1 * 1000 * 1000, // 1 MB Standard Import data payload ceiling
    StandardImportMaxImageBytes: 50 * 1000 * 1000, // 50 MB Standard Import images ceiling
    CompressedPageMaxInflatedBytes: 16 * 1024 * 1024, // 16 MiB per-page inflated mxGraph ceiling
    CompressedPageMaxAggregateBytes: 64 * 1024 * 1024, // 64 MiB multi-page aggregate inflated mxGraph ceiling
    XmlMaxDepth: 128, // 128-level XML element depth limit bounding recursion and stack usage
    XmlMaxEvents: 200_000, // 200,000 XML streaming events per part bounding CPU time
    XmlMaxPackageEvents: 600_000, // 600,000 cumulative XML events per OPC package (3x per-part ceiling) bounding multi-part CPU time
    XmlMaxAttributesPerElement: 128, // 128 attributes per XML element preventing attribute-flooding DoS
    JsonMaxDepth: 128, // 128-level JSON container nesting ceiling matching native wire reader
    JsonMaxTokens: 320_000, // 320,000 JSON tokens bounding object allocation before materialization
    MermaidMaxInputBytes: 2 * 1024 * 1024, // 2 MiB Mermaid source text ceiling
    MermaidMaxNestingDepth: 64, // 64 nested Mermaid blocks (subgraphs, composite states, fragments)
    SvgMaxInputBytes: 16 * 1024 * 1024, // 16 MiB SVG source ceiling bounding XML/path memory
    MaxImportedElements: 10_000, // 10,000 authored elements per import matching native validation budget
    MaxPathCommands: 4096, // 4,096 SVG/geometry path commands per shape bounding CPU
    MaxConnectionPointsPerShape: 256, // 256 connection points per shape preventing single-master port amplification
    MaxExpandedPorts: 24_000, // 24,000 aggregate expanded ports aligned with native document 24,000-port budget
    MaxExpandedCells: 250_000, // 250,000 aggregate expanded shape cells bounding master cell replication heap
    MaxExpandedGeometryRows: 100_000, // 100,000 aggregate expanded geometry rows bounding master geometry heap
    MaxMasterInheritanceDepth: 16, // 16-hop master inheritance limit preventing cyclic/deep expansion
    MaxVsdxMasters: 1024, // 1,024 <Master> index entries aligned with ZipMaxEntries preventing master-index amplification
    MaxVsdxPages: 1024, // 1,024 <Page> index entries aligned with ZipMaxEntries preventing page-index amplification
    MermaidMaxHierarchicalLayoutNodes: 250, // 250-node Dagre ceiling keeping call-stack depth safe and layout responsive
    MermaidMaxHierarchicalLayoutEdges: 400, // 400-edge Dagre ceiling preventing super-linear crossing-minimization stalls
    MermaidMaxHierarchicalLayoutComplexity: 65_000, // 65,000 node*edge Dagre complexity budget before O(V+E) fallback
    MaxRenderMegapixels: 32, // 32 megapixels (~128 MB RGBA) browser canvas page allocation ceiling
});

const LIMIT_KEYS = Object.keys(DEFAULT_DIAGRAM_FORMAT_LIMITS) as ReadonlyArray<keyof DiagramFormatLimits>;

/**
 * Resolves effective format limits against an authoritative ceiling.
 * Callers may only lower limits below the ceiling; invalid or higher values throw.
 */
export function ResolveDiagramFormatLimits(
    overrides?: Partial<DiagramFormatLimits>,
    ceiling: Readonly<DiagramFormatLimits> = DEFAULT_DIAGRAM_FORMAT_LIMITS,
): Readonly<DiagramFormatLimits> {
    if (!overrides) {
        return ceiling;
    }
    const resolved: DiagramFormatLimits = { ...ceiling };
    for (const key of LIMIT_KEYS) {
        const candidate = overrides[key];
        if (candidate === undefined) {
            continue;
        }
        const maxAllowed = ceiling[key];
        if (typeof candidate !== 'number' || !Number.isFinite(candidate) || !Number.isSafeInteger(candidate) || candidate < 1) {
            throw new Error(`Invalid format limit '${key}': expected a positive integer.`);
        }
        if (candidate > maxAllowed) {
            throw new Error(`Format limit '${key}' (${candidate}) cannot exceed policy ceiling (${maxAllowed}).`);
        }
        resolved[key] = candidate;
    }
    return Object.freeze(resolved);
}
