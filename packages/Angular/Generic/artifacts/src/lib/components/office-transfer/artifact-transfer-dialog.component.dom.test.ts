import { describe, expect, it, vi } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { ArtifactTransferDialogComponent } from './artifact-transfer-dialog.component';

describe('ArtifactTransferDialogComponent (DOM)', () => {
    it('stays hidden when Open is false', () => {
        const fixture = renderComponentFixture(ArtifactTransferDialogComponent, {
            imports: [ArtifactTransferDialogComponent],
            inputs: { Open: false },
        });
        expect(query(fixture, '[data-testid="artifact-transfer-dialog"]')).toBeNull();
    });

    it('renders modal dialog with embedded LibraryTransferPanel when Open is true', () => {
        const fixture = renderComponentFixture(ArtifactTransferDialogComponent, {
            imports: [ArtifactTransferDialogComponent],
            inputs: {
                Open: true,
                Title: 'Import Folder Tree',
                Mode: 'import',
            },
        });
        expect(query(fixture, '[data-testid="artifact-transfer-dialog"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="office-transfer-panel"]')).not.toBeNull();
        expect(query(fixture, '.mj-transfer-modal-title')?.textContent).toContain('Import Folder Tree');
    });

    it('emits Closed when close button or Escape key is triggered', () => {
        const fixture = renderComponentFixture(ArtifactTransferDialogComponent, {
            imports: [ArtifactTransferDialogComponent],
            inputs: { Open: true },
        });
        const spy = vi.fn();
        fixture.componentInstance.Closed.subscribe(spy);
        (query(fixture, '[data-testid="artifact-transfer-dialog-close"]') as HTMLButtonElement | null)?.click();
        expect(spy).toHaveBeenCalledTimes(1);

        fixture.componentInstance.OnEscape();
        expect(spy).toHaveBeenCalledTimes(2);
    });
});
