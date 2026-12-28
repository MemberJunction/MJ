import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { WorkQueueOperatorService } from '../services/work-queue-operator.service';

vi.mock('@memberjunction/core-entities', () => ({}));

describe('WorkQueueOperatorService', () => {
    it('is provided in root for dashboards created outside WorkQueueDashboardsModule', () => {
        expect(WorkQueueOperatorService).toHaveProperty('ɵprov.providedIn', 'root');
    });
});
