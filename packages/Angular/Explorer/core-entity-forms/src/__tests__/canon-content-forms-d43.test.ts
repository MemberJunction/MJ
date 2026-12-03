import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockConfirmDelete = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@angular/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@angular/core')>();
    return {
        ...actual,
        inject: (token: { name?: string }) => {
            if (token?.name === 'MJConfirmService') return { ConfirmDelete: mockConfirmDelete };
            return {};
        },
    };
});

import { ConfirmCanonSoleSourceDeleteOnForm } from '../lib/custom/ContentItems/canon-delete-warning-form.helper';
import type { MJConfirmService } from '@memberjunction/ng-ui-components';

describe('D43 Pre-Delete Warning on Content Item & Content Source Forms (Findings 1011, 1012, 1017, 1046)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockConfirmDelete.mockResolvedValue(true);
    });

    it('shows Document warning with unreadable count and respects cancel vs proceed without blocking', async () => {
        const confirmService = { ConfirmDelete: mockConfirmDelete } as unknown as MJConfirmService;
        mockConfirmDelete.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

        const checkHandler = vi.fn().mockResolvedValue({
            Success: true,
            HasWarnings: true,
            UnreadableAffectedConceptCount: 2,
            SummaryMessage: 'Sole source',
            AffectedConcepts: [
                {
                    ConceptID: 'c-1',
                    ConceptName: 'Grace Period',
                    GraphID: 'g-1',
                    GraphName: 'Core Canon',
                    ApprovalMode: 'Person',
                    WarningMessage: 'Sole source',
                },
            ],
        });

        const cancelled = await ConfirmCanonSoleSourceDeleteOnForm({
            EntityName: 'MJ: Content Items',
            ResourceTypeLabel: 'Document',
            RecordID: 'item-1',
            Provider: null,
            ConfirmService: confirmService,
            CheckHandler: checkHandler,
        });
        expect(cancelled).toBe(false);
        expect(mockConfirmDelete).toHaveBeenCalledWith(
            expect.objectContaining({
                confirmText: 'Delete Document Anyway',
                detail: expect.stringContaining('2 additional approved concepts are in graphs you do not have access to view'),
            }),
        );

        const proceeded = await ConfirmCanonSoleSourceDeleteOnForm({
            EntityName: 'MJ: Content Sources',
            ResourceTypeLabel: 'Content Source',
            RecordID: 'src-1',
            Provider: null,
            ConfirmService: confirmService,
            CheckHandler: checkHandler,
        });
        expect(proceeded).toBe(true);
        expect(mockConfirmDelete).toHaveBeenLastCalledWith(
            expect.objectContaining({
                confirmText: 'Delete Content Source Anyway',
            }),
        );
    });

    it('Finding 1012: logs failed D43 check and visibly discloses unavailability to user instead of swallowing error', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const confirmService = { ConfirmDelete: mockConfirmDelete } as unknown as MJConfirmService;
        const checkHandler = vi.fn().mockRejectedValue(new Error('GraphQL 503 unavailable'));

        const proceeded = await ConfirmCanonSoleSourceDeleteOnForm({
            EntityName: 'MJ: Content Sources',
            ResourceTypeLabel: 'Content Source',
            RecordID: 'src-2',
            Provider: null,
            ConfirmService: confirmService,
            CheckHandler: checkHandler,
        });

        expect(proceeded).toBe(true);
        expect(mockConfirmDelete).toHaveBeenCalledWith(
            expect.objectContaining({
                title: expect.stringContaining('Unavailable'),
                detail: expect.stringContaining('GraphQL 503 unavailable'),
                confirmText: 'Delete Content Source Anyway',
            }),
        );
        errSpy.mockRestore();
    });
});
