import { describe, expect, it, vi } from 'vitest';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { LibraryTransferPanelComponent } from './library-transfer-panel.component';

describe('LibraryTransferPanelComponent (DOM)', () => {
    it('renders Import view by default with dropzone, conflict policy, and toggles', () => {
        const fixture = renderComponentFixture(LibraryTransferPanelComponent, {
            imports: [LibraryTransferPanelComponent],
            inputs: { Mode: 'import', TargetCollectionName: 'Q4 Strategy' },
        });
        expect(query(fixture, '[data-testid="transfer-import-view"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="transfer-dropzone"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="transfer-conflict-policy"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="transfer-import-comments-toggle"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="transfer-preserve-archive-toggle"]')).not.toBeNull();
        const submitBtn = query(fixture, '[data-testid="transfer-submit-import"]') as HTMLButtonElement | null;
        expect(submitBtn?.disabled).toBe(true);
    });

    it('switches to Export view showing OpenXML/ODF format selectors and Clean vs Markup toggles', () => {
        const fixture = renderComponentFixture(LibraryTransferPanelComponent, {
            imports: [LibraryTransferPanelComponent],
            inputs: { Mode: 'export', ExportScope: 'library' },
        });
        expect(query(fixture, '[data-testid="transfer-export-view"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-doc-format"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-sheet-format"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-slide-format"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-mode-clean"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-mode-markup"]')).not.toBeNull();
    });

    it('shows single-artifact format cards tailored to ArtifactTypeName', () => {
        const fixture = renderComponentFixture(LibraryTransferPanelComponent, {
            imports: [LibraryTransferPanelComponent],
            inputs: {
                Mode: 'export',
                ExportScope: 'artifact',
                ArtifactID: '11111111-1111-4111-8111-111111111111',
                ArtifactName: 'Board Deck',
                ArtifactTypeName: 'Presentation',
            },
        });
        expect(query(fixture, '[data-testid="export-format-pptx"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="export-format-odp"]')).not.toBeNull();
        expect(queryAll(fixture, '.mj-transfer-format-card').length).toBe(2);
    });

    it('emits CloseRequested when Close button is clicked', () => {
        const fixture = renderComponentFixture(LibraryTransferPanelComponent, {
            imports: [LibraryTransferPanelComponent],
        });
        const spy = vi.fn();
        fixture.componentInstance.CloseRequested.subscribe(spy);
        const buttons = queryAll(fixture, '.mj-transfer-footer button') as HTMLButtonElement[];
        buttons[0]?.click();
        expect(spy).toHaveBeenCalledTimes(1);
    });
});
