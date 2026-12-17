/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core` dashboard properties & resolver.
 */

import type { PropertyResolutionContext, PropertyValue } from '@memberjunction/core';
import {
    ComponentTypeToValueType as CoreComponentTypeToValueType,
    DashboardPartEventArgs as CoreDashboardPartEventArgs,
    DashboardPropertyResolver as CoreDashboardPropertyResolver,
    EMPTY_PART_INTERFACE as CORE_EMPTY_PART_INTERFACE,
    FillUrlPlaceholders as CoreFillUrlPlaceholders,
    GetInputMappings as CoreGetInputMappings,
    INPUT_MAPPINGS_KEY as CORE_INPUT_MAPPINGS_KEY,
    IsTypeCompatible as CoreIsTypeCompatible,
    IsValueOfDashboardType as CoreIsValueOfDashboardType,
    MappingProblem as CoreMappingProblem,
    NormalizeEventValue as CoreNormalizeEventValue,
    PartInputProblemMessage as CorePartInputProblemMessage,
    PartInputResolutionKey as CorePartInputResolutionKey,
    ParseUrlPlaceholders as CoreParseUrlPlaceholders,
    RECORD_SELECTED_EVENT as CORE_RECORD_SELECTED_EVENT,
    ResolvePartInputs as CoreResolvePartInputs,
    ROW_SELECTED_EVENT as CORE_ROW_SELECTED_EVENT,
    SqlTypeToValueType as CoreSqlTypeToValueType,
    type DashboardEventValue as CoreDashboardEventValue,
    type DashboardPartContext as CoreDashboardPartContext,
    type DashboardPartEventInfo as CoreDashboardPartEventInfo,
    type DashboardPartInput as CoreDashboardPartInput,
    type DashboardPartInputMapping as CoreDashboardPartInputMapping,
    type DashboardPartInterface as CoreDashboardPartInterface,
    type DashboardProperty as CoreDashboardProperty,
    type DashboardPropertyValues as CoreDashboardPropertyValues,
    type DashboardValueType as CoreDashboardValueType,
    type DashboardWire as CoreDashboardWire,
    type PartInputResolution as CorePartInputResolution,
} from '@memberjunction/dashboards-core';

export type DashboardProperty = CoreDashboardProperty;
export type DashboardPartInputMapping = CoreDashboardPartInputMapping;
export type DashboardWire = CoreDashboardWire;
export type DashboardValueType = CoreDashboardValueType;
export type DashboardPartInput = CoreDashboardPartInput;
export type DashboardEventValue = CoreDashboardEventValue;
export type DashboardPartEventInfo = CoreDashboardPartEventInfo;
export type DashboardPartInterface = CoreDashboardPartInterface;
export type DashboardPropertyValues = CoreDashboardPropertyValues;
export type DashboardPartContext = CoreDashboardPartContext;
export type PartInputResolution = CorePartInputResolution;

export const EMPTY_PART_INTERFACE: DashboardPartInterface = CORE_EMPTY_PART_INTERFACE;
export const INPUT_MAPPINGS_KEY = CORE_INPUT_MAPPINGS_KEY;
export const RECORD_SELECTED_EVENT = CORE_RECORD_SELECTED_EVENT;
export const ROW_SELECTED_EVENT = CORE_ROW_SELECTED_EVENT;

export class DashboardPartEventArgs extends CoreDashboardPartEventArgs {}
export class DashboardPropertyResolver extends CoreDashboardPropertyResolver {}

export function IsTypeCompatible(source: DashboardValueType, target: DashboardValueType): boolean {
    return CoreIsTypeCompatible(source, target);
}

export function SqlTypeToValueType(sqlType: string | null | undefined): DashboardValueType {
    return CoreSqlTypeToValueType(sqlType);
}

export function ComponentTypeToValueType(type: string | null | undefined): DashboardValueType {
    return CoreComponentTypeToValueType(type);
}

export function ParseUrlPlaceholders(url: string | null | undefined): string[] {
    return CoreParseUrlPlaceholders(url);
}

export function FillUrlPlaceholders(url: string, values: Record<string, PropertyValue>): string {
    return CoreFillUrlPlaceholders(url, values);
}

export function GetInputMappings(config: Record<string, unknown> | null | undefined): DashboardPartInputMapping[] {
    return CoreGetInputMappings(config);
}

export function NormalizeEventValue(value: unknown): PropertyValue {
    return CoreNormalizeEventValue(value);
}

export function MappingProblem(
    mapping: DashboardPartInputMapping,
    inputs: DashboardPartInput[],
    properties: DashboardProperty[],
): string | null {
    return CoreMappingProblem(mapping, inputs, properties);
}

export function ResolvePartInputs(
    inputs: DashboardPartInput[],
    mappings: DashboardPartInputMapping[],
    properties: DashboardProperty[],
    values: DashboardPropertyValues,
    ctx: PropertyResolutionContext,
): PartInputResolution {
    return CoreResolvePartInputs(inputs, mappings, properties, values, ctx);
}

export function PartInputResolutionKey(resolution: PartInputResolution | null): string {
    return CorePartInputResolutionKey(resolution);
}

export function PartInputProblemMessage(resolution: PartInputResolution | null): string | null {
    return CorePartInputProblemMessage(resolution);
}

export function IsValueOfDashboardType(value: PropertyValue, type: DashboardValueType): boolean {
    return CoreIsValueOfDashboardType(value, type);
}
