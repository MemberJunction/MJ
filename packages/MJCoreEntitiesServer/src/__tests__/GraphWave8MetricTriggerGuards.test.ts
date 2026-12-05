/**
 * @fileoverview Unit tests for Wave 8 Slice 8.2 Metric Trigger server guards
 * (Decisions A55, A60, A61, S10, S13/S19, and #7191 ADV-4).
 */

import { describe, expect, it, vi } from 'vitest';
import {
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
} from '@memberjunction/core-entities';
import {
    GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE,
    GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR,
    GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR,
    MJGraphMetricTriggerEventEntityServer,
} from '../custom/GraphMetricTriggerGuards.server';

const TRIGGER_ID = '11111111-1111-4111-8111-111111111111';
const GRAPH_A = '22222222-2222-4222-8222-222222222222';

describe('GraphWave8MetricTriggerGuards (A55, A60, A61, S13/S19)', () => {
    it('exports expected Wave 8 trigger operation keys and refusal messages', () => {
        expect(GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION).toBe('Canon.MetricTrigger.WriteEvent');
        expect(GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION).toBe('Graph.AcknowledgeMetricTriggerEvent');
        expect(GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE).toContain('A55');
        expect(GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR).toContain('A61');
        expect(GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR).toContain('S13/S19');
    });

    it('refuses client CRUD Save and Delete on MJGraphMetricTriggerEventEntityServer outside server scope (A55)', async () => {
        const entity = Object.create(MJGraphMetricTriggerEventEntityServer.prototype) as MJGraphMetricTriggerEventEntityServer;
        Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
        Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
        Object.defineProperty(entity, 'ContextCurrentUser', {
            value: { ID: 'u-ui-1', Type: 'User', UserRoles: [] } as unknown as UserInfo,
            writable: true,
        });

        expect(await entity.Save()).toBe(false);
        expect(entity.ResultHistory[0]?.Message).toContain('A55');
        expect(await entity.Delete()).toBe(false);
        expect(entity.ResultHistory[1]?.Message).toContain('A55');
    });

    it('enforces S13/S19 Status = Resolved for Recovered and Error trigger events', async () => {
        const sysUser = { ID: 'u-sys', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-trig' }),
            RunView: async (_params: RunViewParams) => ({
                Success: true,
                Results: [{ ID: TRIGGER_ID, GraphID: GRAPH_A }],
            }),
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        try {
            const entity = Object.create(MJGraphMetricTriggerEventEntityServer.prototype) as MJGraphMetricTriggerEventEntityServer;
            Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(entity, 'ContextCurrentUser', { value: sysUser, writable: true });
            Object.defineProperty(entity, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(entity, 'ID', { get: () => 'ev-1' });
            Object.defineProperty(entity, 'MetricTriggerID', { get: () => TRIGGER_ID });
            Object.defineProperty(entity, 'EventType', { get: () => 'Recovered' });
            Object.defineProperty(entity, 'Status', { get: () => 'Open' });
            Object.defineProperty(entity, 'ValidateAsync', {
                value: MJGraphMetricTriggerEventEntityServer.prototype.ValidateAsync,
            });
            vi.spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEventEntityServer.prototype), 'ValidateAsync').mockResolvedValue({
                Success: true,
                Errors: [],
            });

            const val = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
                    allowedEntities: [GRAPH_METRIC_TRIGGER_EVENTS_ENTITY],
                    source: 'ServerEngine',
                    userId: sysUser.ID,
                },
                async () => entity.ValidateAsync(),
            );
            expect(val.Success).toBe(false);
            expect(val.Errors[0]?.Message).toContain('S13/S19');
        } finally {
            sysSpy.mockRestore();
        }
    });
});
