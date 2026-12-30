import { describe, expect, it } from 'vitest';
import { ElementRef } from '@angular/core';
import { BuildSyntheticICFWorkspaceState } from '@memberjunction/record-digests-core';
import { MJRecordDigestWorkspaceComponent } from './mj-record-digest-workspace.component';

describe('MJRecordDigestWorkspaceComponent (L1A)', () => {
    it('mounts RecordDigestWorkspaceController cleanly into l1Host and destroys on ngOnDestroy', () => {
        const hostEl = document.createElement('div');
        document.body.appendChild(hostEl);

        const comp = new MJRecordDigestWorkspaceComponent();
        comp.State = BuildSyntheticICFWorkspaceState();
        (comp as unknown as { l1Host: ElementRef<HTMLElement> }).l1Host = new ElementRef(hostEl);

        comp.ngAfterViewInit();
        expect(hostEl.querySelector('.mj-rd-root')).not.toBeNull();
        expect(hostEl.textContent).toContain('Claire Dubois');

        comp.ngOnDestroy();
        expect(hostEl.innerHTML).toBe('');
        hostEl.remove();
    });
});
