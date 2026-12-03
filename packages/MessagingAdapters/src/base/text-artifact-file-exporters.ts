/**
 * @module @memberjunction/messaging-adapters
 * @description Makes one file with the text content of a JSON, HTML, SVG or code artifact.
 */

import type { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';

/** A file type with the extension of its file name. The key is the extension. */
interface TextFileType {
    Name: string;
    Extension: string;
}

/** File name extensions of code artifacts, by the content type of their artifact type. */
const CODE_FILE_EXTENSIONS: Readonly<Record<string, string>> = {
    'text/x-csharp': 'cs',
    'text/css': 'css',
    'text/x-java': 'java',
    'application/javascript': 'js',
    'text/x-python': 'py',
    'application/sql': 'sql',
    'application/typescript': 'ts',
    'application/xml': 'xml',
};

/** Extension of a code file whose content type has no known extension. */
const PLAIN_TEXT_EXTENSION = 'txt';

/** Offers the text content of the artifact as one file of the type {@link TextFileTypeOf} names. */
export abstract class TextArtifactFileExporter extends BaseArtifactFileExporter {
    /** The file type of the artifact's text. */
    protected abstract TextFileTypeOf(source: ArtifactFileSource): TextFileType;

    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        const type = this.TextFileTypeOf(source);
        return ArtifactText(source) ? [{ Key: type.Extension, Name: type.Name }] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, _contextUser: UserInfo): Promise<ArtifactFile | null> {
        const type = this.TextFileTypeOf(source);
        const text = ArtifactText(source);
        if (!text || fileType.Key !== type.Extension) {
            return null;
        }
        return {
            FileName: `${ArtifactFileBaseName(ArtifactTitle(source.Latest))}.${type.Extension}`,
            Data: new TextEncoder().encode(text),
            Description: `The content in ${type.Name} format.`,
        };
    }
}

@RegisterClass(BaseArtifactFileExporter, 'JsonArtifactViewerPlugin')
export class JsonArtifactFileExporter extends TextArtifactFileExporter {
    protected TextFileTypeOf(): TextFileType {
        return { Name: 'JSON', Extension: 'json' };
    }
}

@RegisterClass(BaseArtifactFileExporter, 'HtmlArtifactViewerPlugin')
export class HtmlArtifactFileExporter extends TextArtifactFileExporter {
    protected TextFileTypeOf(): TextFileType {
        return { Name: 'HTML', Extension: 'html' };
    }
}

@RegisterClass(BaseArtifactFileExporter, 'SvgArtifactViewerPlugin')
export class SvgArtifactFileExporter extends TextArtifactFileExporter {
    protected TextFileTypeOf(): TextFileType {
        return { Name: 'SVG', Extension: 'svg' };
    }
}

/** Code artifacts: the file type is named after the artifact type, for example "TypeScript". */
@RegisterClass(BaseArtifactFileExporter, 'CodeArtifactViewerPlugin')
export class CodeArtifactFileExporter extends TextArtifactFileExporter {
    protected TextFileTypeOf(source: ArtifactFileSource): TextFileType {
        const contentType = (source.Type.ContentType ?? '').toLowerCase();
        return { Name: source.Type.Name, Extension: CODE_FILE_EXTENSIONS[contentType] ?? PLAIN_TEXT_EXTENSION };
    }
}
