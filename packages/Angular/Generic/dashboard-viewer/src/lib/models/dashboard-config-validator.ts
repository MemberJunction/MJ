/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core` save-time validation.
 */

import {
    ValidateDashboardBindings as CoreValidateDashboardBindings,
    ValidateDashboardProperties as CoreValidateDashboardProperties,
    ValidateDashboardWires as CoreValidateDashboardWires,
    ValidatePartMappings as CoreValidatePartMappings,
    type DashboardBindingsToValidate as CoreDashboardBindingsToValidate,
} from '@memberjunction/dashboards-core';
import type { DashboardPanel } from './dashboard-types';
import type { DashboardPartInputMapping, DashboardPartInterface, DashboardProperty, DashboardWire } from './dashboard-properties';

export type DashboardBindingsToValidate = CoreDashboardBindingsToValidate;

export function ValidateDashboardProperties(properties: DashboardProperty[]): string[] {
    return CoreValidateDashboardProperties(properties);
}

export function ValidatePartMappings(
    partTitle: string,
    mappings: DashboardPartInputMapping[],
    partInterface: DashboardPartInterface,
    properties: DashboardProperty[],
): string[] {
    return CoreValidatePartMappings(partTitle, mappings, partInterface, properties);
}

export function ValidateDashboardWires(
    wires: DashboardWire[],
    panels: DashboardPanel[],
    interfaces: Map<string, DashboardPartInterface | null>,
    properties: DashboardProperty[],
): string[] {
    return CoreValidateDashboardWires(wires, panels, interfaces, properties);
}

export function ValidateDashboardBindings(bindings: DashboardBindingsToValidate): string[] {
    return CoreValidateDashboardBindings(bindings);
}
