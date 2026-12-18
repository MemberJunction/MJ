/**
 * @fileoverview `Parse Document Layout` core action — exposes `BaseDocumentParser` + PDF rasterization
 * to MJ agents, workflows, and external callers through the shared {@link DocumentLayoutService}.
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    DocumentLayoutMode,
    DocumentLayoutService,
    NoDocumentParserConfiguredError,
    UnsupportedDocumentFileTypeError,
} from '@memberjunction/ai-prompts';
import { PdfPageLimitExceededError, PdfRasterizerUnavailableError } from '@memberjunction/document-parsing';
import { BaseFileHandlerAction } from '../utilities/base-file-handler';

/** Default page limit protecting agents from accidentally rasterizing hundred-page PDFs unbounded. */
const DEFAULT_ACTION_MAX_PAGES = 25;

/** Hard upper bound on `MaxPages` in action calls to prevent unbounded GPU/API fan-out. */
const MAX_ACTION_MAX_PAGES = 200;

/**
 * Thin action boundary over {@link DocumentLayoutService} that turns scanned PDFs and page images
 * (PNG, JPEG, TIFF) into structured Markdown and normalized layout elements (with optional 0..1
 * bounding boxes).
 *
 * Inputs:
 * - `FileURL` | `FileID` (MJ Storage) | base64 `Content`
 * - `FileType` (optional explicit format hint: `pdf`, `png`, `jpg`, `jpeg`, `tiff`)
 * - `Pages` (optional page range string, e.g. `"1-5"` or `"1,3,5"`)
 * - `Mode` (`'Fallback'` | `'Always'`, default `'Fallback'`)
 * - `ModelName` (optional `Document Parser` model name override)
 * - `IncludeBoundingBoxes` (boolean, default `true`)
 * - `MaxPages` (positive integer, default `25`)
 *
 * Outputs: `Markdown`, `Elements`, `PageCount`, `UsedModel`, `UsedTextLayer`.
 * Result codes: `SUCCESS`, `MISSING_PARAMETER`, `NO_PARSER_CONFIGURED`, `UNSUPPORTED_FILE_TYPE`,
 * `PAGE_LIMIT_EXCEEDED`, `PARSER_ERROR`.
 */
@RegisterClass(BaseAction, '__ParseDocumentLayout')
export class ParseDocumentLayoutAction extends BaseFileHandlerAction {
    private readonly _service: DocumentLayoutService;

    constructor(service?: DocumentLayoutService) {
        super();
        // ActionEngineServer instantiates BaseAction subclasses via ClassFactory passing metadata args;
        // guard with instanceof so only an explicit DocumentLayoutService override is accepted.
        this._service = service instanceof DocumentLayoutService ? service : new DocumentLayoutService();
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'ContextUser is required to resolve document layout parser models and credentials.',
            };
        }

        const hasFileID = Boolean(this.getParamValue(params, 'fileid'));
        const hasFileURL = Boolean(this.getParamValue(params, 'fileurl'));
        const hasContent = Boolean(this.getParamValue(params, 'content'));
        if (!hasFileID && !hasFileURL && !hasContent) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Provide one of FileURL, FileID, or base64 Content.',
            };
        }

        const modeRaw = this.getParamValue(params, 'mode');
        const mode = parseMode(modeRaw);
        if (!mode) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: `Invalid Mode '${String(modeRaw)}'; expected 'Fallback' or 'Always'.`,
            };
        }

        const pagesRaw = this.getParamValue(params, 'pages');
        const pages = typeof pagesRaw === 'string' && pagesRaw.trim().length > 0
            ? pagesRaw.trim()
            : Array.isArray(pagesRaw)
                ? (pagesRaw as number[])
                : undefined;

        const modelNameRaw = this.getParamValue(params, 'modelname');
        const modelName = typeof modelNameRaw === 'string' && modelNameRaw.trim().length > 0
            ? modelNameRaw.trim()
            : undefined;

        const includeBoundingBoxes = this.getBooleanParam(params, 'includeboundingboxes', true);
        const maxPagesParam = this.getParamValue(params, 'maxpages');
        let maxPages = DEFAULT_ACTION_MAX_PAGES;
        if (maxPagesParam !== undefined && maxPagesParam !== null && String(maxPagesParam).trim() !== '') {
            const parsedMax = Number(maxPagesParam);
            if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > MAX_ACTION_MAX_PAGES) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: `Invalid MaxPages '${String(maxPagesParam)}'; expected an integer between 1 and ${MAX_ACTION_MAX_PAGES}.`,
                };
            }
            maxPages = parsedMax;
        }

        const explicitFileTypeRaw = this.getParamValue(params, 'filetype');
        const explicitFileType = typeof explicitFileTypeRaw === 'string' && explicitFileTypeRaw.trim().length > 0
            ? explicitFileTypeRaw.trim()
            : undefined;

        try {
            const loaded = await this.getFileBytes(params, 'content', 'fileid', 'fileurl');
            if (loaded.bytes.byteLength === 0) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Loaded document content is empty.',
                };
            }

            const fileType = explicitFileType ?? detectFileType(loaded.bytes, loaded.fileName, loaded.mimeType);
            if (!fileType) {
                return {
                    Success: false,
                    ResultCode: 'UNSUPPORTED_FILE_TYPE',
                    Message: 'Could not determine a supported file type (pdf, png, jpg, jpeg, tiff). Pass FileType explicitly if supplying raw bytes.',
                };
            }

            const result = await this._service.ParseDocument({
                Bytes: loaded.bytes,
                FileType: fileType,
                ContextUser: params.ContextUser,
                Mode: mode,
                Pages: pages,
                MaxPages: maxPages,
                ModelName: modelName,
                IncludeBoundingBoxes: includeBoundingBoxes,
            });

            this.setOutputParam(params, 'Markdown', result.Markdown);
            this.setOutputParam(params, 'Elements', result.Elements);
            this.setOutputParam(params, 'PageCount', result.PageCount);
            this.setOutputParam(params, 'UsedModel', result.UsedModel ?? null);
            this.setOutputParam(params, 'UsedTextLayer', result.UsedTextLayer);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify(
                    {
                        PageCount: result.PageCount,
                        UsedModel: result.UsedModel ?? null,
                        UsedTextLayer: result.UsedTextLayer,
                        ElementCount: result.Elements.length,
                        MarkdownLength: result.Markdown.length,
                    },
                    null,
                    2,
                ),
            };
        } catch (error: unknown) {
            if (error instanceof NoDocumentParserConfiguredError) {
                return {
                    Success: false,
                    ResultCode: 'NO_PARSER_CONFIGURED',
                    Message: error.message,
                };
            }
            if (error instanceof UnsupportedDocumentFileTypeError) {
                return {
                    Success: false,
                    ResultCode: 'UNSUPPORTED_FILE_TYPE',
                    Message: error.message,
                };
            }
            if (error instanceof PdfPageLimitExceededError) {
                return {
                    Success: false,
                    ResultCode: 'PAGE_LIMIT_EXCEEDED',
                    Message: error.message,
                };
            }
            if (error instanceof PdfRasterizerUnavailableError) {
                return {
                    Success: false,
                    ResultCode: 'PARSER_ERROR',
                    Message: error.message,
                };
            }
            const message = error instanceof Error ? error.message : String(error);
            LogError(`ParseDocumentLayoutAction failed: ${message}`);
            return {
                Success: false,
                ResultCode: 'PARSER_ERROR',
                Message: `Failed to parse document layout: ${message}`,
            };
        }
    }

    private setOutputParam(params: RunActionParams, name: string, value: unknown): void {
        const existing = params.Params.find(
            (p) => p.Name.trim().toLowerCase() === name.toLowerCase() && p.Type === 'Output',
        );
        if (existing) {
            existing.Value = value;
        } else {
            params.Params.push({ Name: name, Type: 'Output', Value: value });
        }
    }
}

function parseMode(raw: unknown): DocumentLayoutMode | null {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return 'Fallback';
    }
    const normalized = String(raw).trim().toLowerCase();
    if (normalized === 'fallback') {
        return 'Fallback';
    }
    if (normalized === 'always') {
        return 'Always';
    }
    return null;
}

/** Detects PDF / PNG / JPEG / TIFF from magic bytes first, then MIME type, then filename extension. */
function detectFileType(bytes: Uint8Array, fileName?: string, mimeType?: string): string | null {
    // %PDF
    if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
        return 'pdf';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return 'png';
    }
    // JPEG: FF D8 FF
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'jpg';
    }
    // TIFF: II*\0 or MM\0*
    if (
        bytes.length >= 4 &&
        ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
            (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
    ) {
        return 'tiff';
    }

    const mime = mimeType?.split(';')[0]?.trim().toLowerCase();
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'image/png') return 'png';
    if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
    if (mime === 'image/tiff') return 'tiff';

    if (fileName) {
        const dotIdx = fileName.lastIndexOf('.');
        if (dotIdx !== -1 && dotIdx < fileName.length - 1) {
            return fileName.slice(dotIdx + 1).trim().toLowerCase();
        }
    }
    return null;
}
