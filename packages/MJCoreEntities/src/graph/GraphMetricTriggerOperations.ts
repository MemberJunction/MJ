/**
 * @fileoverview Shared contracts, threshold evaluator, and Remote Operation client stub for
 * Canon Metric Threshold Triggers (Wave 8 Slice 8.2 / Decisions A55, A56, A60, A61, S10, S13/S19).
 *
 * @module @memberjunction/core-entities
 */

import { BaseRemotableOperation } from '@memberjunction/core';
import type {
    MJGraphMetricTriggerEntity,
    MJGraphMetricTriggerEventEntity,
} from '../generated/entities/__mj';

export const GRAPH_METRIC_TRIGGERS_ENTITY = 'MJ: Graph Metric Triggers';
export const GRAPH_METRIC_TRIGGER_EVENTS_ENTITY = 'MJ: Graph Metric Trigger Events';

/** Server-engine operation key authorizing system sweep writes to `MJ: Graph Metric Trigger Events` (A55). */
export const GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION = 'Canon.MetricTrigger.WriteEvent';

/** Remote Operation key authorizing human acknowledgement/resolution of a metric trigger event (A60). */
export const GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION = 'Graph.AcknowledgeMetricTriggerEvent';

/** Derived comparison operator type from generated `MJGraphMetricTriggerEntity` (Rule 2c). */
export type GraphMetricComparisonOperator = MJGraphMetricTriggerEntity['ComparisonOperator'];

/** Derived trigger event triage status type (Rule 2c). */
export type GraphMetricTriggerEventStatus = MJGraphMetricTriggerEventEntity['Status'];

/** Input for the `Graph.AcknowledgeMetricTriggerEvent` Remote Operation (Decision A60). */
export interface GraphAcknowledgeMetricTriggerEventInput {
    /** UUID of the `MJ: Graph Metric Trigger Events` row to acknowledge or resolve. */
    readonly EventID: string;
    /** Target triage status: `'Acknowledged'` (default) or `'Resolved'`. */
    readonly TargetStatus?: Extract<GraphMetricTriggerEventStatus, 'Acknowledged' | 'Resolved'>;
    /** Optional operator triage note appended to event diagnostics. */
    readonly Note?: string | null;
}

/** Output of the `Graph.AcknowledgeMetricTriggerEvent` Remote Operation (Decision A60). */
export interface GraphAcknowledgeMetricTriggerEventOutput {
    readonly Success: boolean;
    readonly EventID: string;
    readonly Status?: GraphMetricTriggerEventStatus;
    readonly AcknowledgedByUserID?: string | null;
    readonly AcknowledgedAt?: string | null;
    readonly ErrorMessage?: string;
}

/**
 * Client-safe Remote Operation contract for acknowledging or resolving a
 * `MJ: Graph Metric Trigger Events` row (Decision A60).
 * Server execution is implemented by `GraphAcknowledgeMetricTriggerEventServerOperation`
 * in `@memberjunction/core-entities-server`.
 */
export class GraphAcknowledgeMetricTriggerEventOperation extends BaseRemotableOperation<
    GraphAcknowledgeMetricTriggerEventInput,
    GraphAcknowledgeMetricTriggerEventOutput
> {
    public readonly OperationKey = GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION;
    public override readonly RequiredScope = 'graph:write';
}

/**
 * Pure threshold evaluator shared by the sweep runner and unit/integration tests.
 * Derives `operator` directly from `MJGraphMetricTriggerEntity['ComparisonOperator']` (Rule 2c)
 * with an exhaustive switch + safe default.
 */
export function EvaluateMetricThreshold(
    measuredValue: number,
    operator: GraphMetricComparisonOperator,
    thresholdValue: number,
    upperThresholdValue?: number | null,
): boolean {
    if (!Number.isFinite(measuredValue) || !Number.isFinite(thresholdValue)) {
        return false;
    }
    switch (operator) {
        case 'Greater Than':
            return measuredValue > thresholdValue;
        case 'Greater Than Or Equal':
            return measuredValue >= thresholdValue;
        case 'Less Than':
            return measuredValue < thresholdValue;
        case 'Less Than Or Equal':
            return measuredValue <= thresholdValue;
        case 'Equal':
            return measuredValue === thresholdValue;
        case 'Not Equal':
            return measuredValue !== thresholdValue;
        case 'Inside Range':
            return (
                typeof upperThresholdValue === 'number' &&
                Number.isFinite(upperThresholdValue) &&
                measuredValue >= thresholdValue &&
                measuredValue <= upperThresholdValue
            );
        case 'Outside Range':
            return (
                typeof upperThresholdValue === 'number' &&
                Number.isFinite(upperThresholdValue) &&
                (measuredValue < thresholdValue || measuredValue > upperThresholdValue)
            );
        default: {
            const _exhaustive: never = operator;
            void _exhaustive;
            return false;
        }
    }
}

/** Returns true when `operator` requires a non-null `UpperThresholdValue >= ThresholdValue`. */
export function IsRangeComparisonOperator(operator: GraphMetricComparisonOperator): boolean {
    return operator === 'Inside Range' || operator === 'Outside Range';
}
