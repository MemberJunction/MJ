/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core`'s `PartInputsEditor`.
 */
import {
    PartInputsEditor as CorePartInputsEditor,
    type PartInputRow as CorePartInputRow,
} from '@memberjunction/dashboards-core';

export type PartInputRow = CorePartInputRow;

export class PartInputsEditor extends CorePartInputsEditor {}
