import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockConfirmDelete = vi.hoisted(() => vi.fn(async () => true));
const mockBaseOnDeleteRequested = vi.hoisted(() => vi.fn(async () => undefined));
const mockLogError = vi.hoisted(() => vi.fn());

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

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: mockLogError,
    };
});

vi.mock('@memberjunction/ng-base-forms', () => {
    class MockBaseFormComponent {
        public record: unknown;
        public async OnDeleteRequested(): Promise<void> {
            await mockBaseOnDeleteRequested();
        }
    }
    return { BaseFormComponent: MockBaseFormComponent };
});

vi.mock('../lib/generated/Entities/MJContentItem/mjcontentitem.form.component', () => {
    class MockMJContentItemFormComponent {
        public record: unknown;
        public async OnDeleteRequested(): Promise<void> {
            await mockBaseOnDeleteRequested();
        }
    }
    return { MJContentItemFormComponent: MockMJContentItemFormComponent };
});

vi.mock('../lib/generated/Entities/MJContentSource/mjcontentsource.form.component', () => {
    class MockMJContentSourceFormComponent {
        public record: unknown;
        public async OnDeleteRequested(): Promise<void> {
            await mockBaseOnDeleteRequested();
        }
    }
    return { MJContentSourceFormComponent: MockMJContentSourceFormComponent };
});

import type { MJContentItemEntity, MJContentSourceEntity } from '@memberjunction/core-entities';
import type { CanonSoleSourceWarningClientResult } from '@memberjunction/graphql-dataprovider';
import { MJContentItemFormComponentExtended } from '../lib/custom/ContentItems/content-item-form.component';
import { MJContentSourceFormComponentExtended } from '../lib/custom/ContentSources/content-source-form.component';

class TestableContentItemForm extends MJContentItemFormComponentExtended {
    public SetCheckHandler(
        handler: (entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>,
    ): void {
        this.checkSoleSourceHandler = handler;
    }
}

class TestableContentSourceForm extends MJContentSourceFormComponentExtended {
    public SetCheckHandler(
        handler: (entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>,
    ): void {
        this.checkSoleSourceHandler = handler;
    }
}

describe('D43 Pre-Delete Warning on Content Item & Content Source Forms (Findings 1011, 1012, 1046, 1086, 1116)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockConfirmDelete.mockResolvedValue(true);
    });

    it('instantiates MJContentItemFormComponentExtended, runs D43 check in OnDeleteRequested, and respects cancel vs proceed', async () => {
        const form = new TestableContentItemForm();
        form.record = { ID: 'item-1', IsSaved: true, ProviderToUse: null } as unknown as MJContentItemEntity;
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
        form.SetCheckHandler(checkHandler);

        // Cancel stops super.OnDeleteRequested()
        mockConfirmDelete.mockResolvedValueOnce(false);
        await form.OnDeleteRequested();
        expect(checkHandler).toHaveBeenCalledWith('MJ: Content Items', 'item-1');
        expect(mockConfirmDelete).toHaveBeenCalledWith(
            expect.objectContaining({
                confirmText: 'Delete Document Anyway',
                detail: expect.stringContaining('2 additional approved concepts are in graphs you do not have access to view'),
            }),
        );
        expect(mockBaseOnDeleteRequested).not.toHaveBeenCalled();

        // Proceed calls super.OnDeleteRequested()
        mockConfirmDelete.mockResolvedValueOnce(true);
        await form.OnDeleteRequested();
        expect(mockBaseOnDeleteRequested).toHaveBeenCalledTimes(1);
    });

    it('instantiates MJContentSourceFormComponentExtended, logs failed D43 check via LogError, and visibly discloses unavailability', async () => {
        const form = new TestableContentSourceForm();
        form.record = { ID: 'src-2', IsSaved: true, ProviderToUse: null } as unknown as MJContentSourceEntity;
        const checkHandler = vi.fn().mockRejectedValue(new Error('GraphQL 503 unavailable'));
        form.SetCheckHandler(checkHandler);

        await form.OnDeleteRequested();

        expect(checkHandler).toHaveBeenCalledWith('MJ: Content Sources', 'src-2');
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('GraphQL 503 unavailable'));
        expect(mockConfirmDelete).toHaveBeenCalledWith(
            expect.objectContaining({
                title: expect.stringContaining('Unavailable'),
                detail: expect.stringContaining('GraphQL 503 unavailable'),
                confirmText: 'Delete Content Source Anyway',
            }),
        );
        expect(mockBaseOnDeleteRequested).toHaveBeenCalledTimes(1);
    });
});
