import type { DiagramDocument } from '@memberjunction/diagram-core';
import { MJDiagramCanvasController } from '@memberjunction/diagram-core/dom';

export interface DiagramStudioOptions {
    readonly Document: DiagramDocument;
    readonly ReadOnly: boolean;
}

/** The host owns document changes and calls Destroy when its view is disposed. */
export function MountDiagramStudioCanvas(host: HTMLElement, options: DiagramStudioOptions): MJDiagramCanvasController {
    return new MJDiagramCanvasController(host, { ...options, Controlled: true });
}
