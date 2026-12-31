import { describe, it, expect, vi } from 'vitest';
import { BuildSyntheticICFWorkspaceState } from '../index.js';
import { RecordDigestWorkspaceController } from '../dom/index.js';

describe('@memberjunction/record-digests-core L0 + L1 DOM controller', () => {
    it('renders Dossier Viewer, switches to inline diff, enforces fail-closed revocation clearing BOTH body and citations', () => {
        const container = document.createElement('div');
        const onRefresh = vi.fn();
        const ctrl = new RecordDigestWorkspaceController({
            Container: container,
            InitialState: BuildSyntheticICFWorkspaceState(),
            Callbacks: { OnRefreshDigest: onRefresh },
        });

        expect(container.textContent).toContain('Claire Dubois');
        expect(container.textContent).toContain('Identity Disambiguation Hold');
        expect(container.textContent).toContain('Citations & Source Provenance (5)');

        // Leftmost primary CTA is Refresh Digest
        const buttons = container.querySelectorAll('.mj-rd-entity-header .mj-rd-btn');
        expect(buttons[0].textContent).toBe('Refresh Digest');
        (buttons[0] as HTMLButtonElement).click();
        expect(onRefresh).toHaveBeenCalledWith('common.person.professional');
        expect(container.textContent).toContain('SourceHash matched v4');

        // Toggle inline diff
        const diffBtn = container.querySelector('[data-rd-action="toggle-diff"]') as HTMLButtonElement;
        diffBtn.click();
        expect(container.querySelector('.mj-rd-diff-del')).not.toBeNull();
        expect(container.querySelector('.mj-rd-diff-add')).not.toBeNull();

        // Simulate Epoch Revocation -> Fail-Closed clears BOTH dossier body AND citations
        const accessSelect = container.querySelector('[data-rd-control="viewer-access"]') as HTMLSelectElement;
        accessSelect.value = 'revoked';
        accessSelect.dispatchEvent(new Event('change'));
        expect(container.textContent).toContain('Access Denied — Revocation Epoch Advanced (Fail-Closed)');
        expect(container.textContent).toContain('Citations Withheld (Epoch Revoked)');
        expect(container.textContent).toContain('Citations & Source Provenance (0)');
        expect(container.textContent).not.toContain('Fromagerie Saint-Clair (14 full-time staff');

        ctrl.Destroy();
    });

    it('renders Multi-App Sources Studio and Work Queue with RSP-1 terminal cancel enforcement', () => {
        const container = document.createElement('div');
        const ctrl = new RecordDigestWorkspaceController({ Container: container });

        ctrl.SetActiveTab('studio');
        expect(container.textContent).toContain('bizapps-marketing');
        expect(container.textContent).toContain('forms.direct-answers');

        ctrl.SetActiveTab('queue');
        expect(container.textContent).toContain('Monthly ICF Association CEO Dossier Refresh');
        expect(container.querySelectorAll('.mj-rd-hist-bar')).toHaveLength(30);

        // Pause -> resumable -> Resume -> Cancel -> terminal (cannot resume)
        (container.querySelector('[data-rd-queue-action="pause"]') as HTMLButtonElement).click();
        expect(container.textContent).toContain('Paused · Resumable');
        (container.querySelector('[data-rd-queue-action="resume"]') as HTMLButtonElement).click();
        expect(container.textContent).toContain('Running · Gen 4');
        (container.querySelector('[data-rd-queue-action="cancel"]') as HTMLButtonElement).click();
        expect(container.textContent).toContain('Cancelled · Terminal');
        (container.querySelector('[data-rd-queue-action="resume"]') as HTMLButtonElement).click();
        expect(container.textContent).toContain('Cancelled · Terminal');

        ctrl.Destroy();
    });

    it('H19: disables Pause on Pending runs and renders PeriodTotalCount in the spread histogram header', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const state = BuildSyntheticICFWorkspaceState();
        state.ActiveTab = 'queue';
        state.Queue.RunStatus = 'Pending';
        state.Queue.PeriodTotalCount = 300;
        const ctrl = new RecordDigestWorkspaceController({
            Container: host,
            InitialState: state,
            Callbacks: { OnQueueControl: () => {} },
        });
        const buttons = Array.from(host.querySelectorAll('button'));
        const pauseBtn = buttons.find((b) => b.textContent?.includes('Pause')) as HTMLButtonElement | undefined;
        const cancelBtn = buttons.find((b) => b.textContent?.includes('Cancel')) as HTMLButtonElement | undefined;
        expect(pauseBtn?.disabled).toBe(true);
        expect(cancelBtn?.disabled).toBe(false);
        expect(host.textContent).toContain('300');
        ctrl.Destroy();
        host.remove();
    });

    it('H19: allows Resume to withdraw a pending Pause on materialized Running runs and disables Resume on unmaterialized Paused Queue runs', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const state = BuildSyntheticICFWorkspaceState();
        state.ActiveTab = 'queue';
        state.Queue.RunStatus = 'Running';
        state.Queue.ControlIntent = 'Pause';
        state.Queue.IsMaterialized = true;
        const ctrl = new RecordDigestWorkspaceController({
            Container: host,
            InitialState: state,
            Callbacks: { OnQueueControl: () => {} },
        });
        const resumeRunning = host.querySelector<HTMLButtonElement>('[data-rd-queue-action="resume"]');
        expect(resumeRunning?.disabled).toBe(false);

        state.Queue.RunStatus = 'Paused';
        state.Queue.ControlIntent = 'None';
        state.Queue.ExecutionMode = 'Queue';
        state.Queue.IsMaterialized = false;
        ctrl.SetState(state);
        const resumeUnmat = host.querySelector<HTMLButtonElement>('[data-rd-queue-action="resume"]');
        expect(resumeUnmat?.disabled).toBe(true);

        ctrl.Destroy();
        host.remove();
    });
});
