// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BuildSyntheticICFWorkspaceState } from '../index.js';
import { RecordDigestWorkspaceController } from '../dom/index.js';

describe('Astra R3 H15 Studio Source Toggle Isolation', () => {
    it('toggles only the exact matching source row when two apps share the same SourceKey', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const base = BuildSyntheticICFWorkspaceState();
        base.ActiveTab = 'studio';
        base.Studio.Sources = [
            {
                SourceID: 'src-app-a',
                Sequence: 1,
                SourceKey: 'shared.profile',
                Kind: 'Plugin',
                OwnerApp: 'bizapps-sales',
                EngineLabel: 'Plugin',
                TrustGateLabel: 'High',
                LimitsLabel: 'max 10 rows',
                Enabled: false,
            },
            {
                SourceID: 'src-app-b',
                Sequence: 2,
                SourceKey: 'shared.profile',
                Kind: 'Plugin',
                OwnerApp: 'bizapps-marketing',
                EngineLabel: 'Plugin',
                TrustGateLabel: 'High',
                LimitsLabel: 'max 10 rows',
                Enabled: false,
            },
        ];

        const ctrl = new RecordDigestWorkspaceController({
            Container: container,
            InitialState: base,
            Mode: 'live',
        });

        const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
        expect(checkboxes.length).toBe(2);
        checkboxes[0].checked = true;
        checkboxes[0].dispatchEvent(new Event('change'));

        const nextSources = ctrl.GetState().Studio.Sources;
        expect(nextSources[0].Enabled).toBe(true);
        expect(nextSources[1].Enabled).toBe(false);
        ctrl.Destroy();
        container.remove();
    });

    it('H15-R5: clears EditedSourceKeys when toggled back to baseline and blocks no-op live Save', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const base = BuildSyntheticICFWorkspaceState();
        base.ActiveTab = 'studio';
        base.Studio.Sources = [
            {
                SourceID: 'src-net-1',
                Sequence: 1,
                SourceKey: 'sales.profile',
                Kind: 'Plugin',
                OwnerApp: 'bizapps-sales',
                EngineLabel: 'Plugin',
                TrustGateLabel: 'High',
                LimitsLabel: 'max 10',
                Enabled: false,
            },
        ];
        let saveCalls = 0;
        const ctrl = new RecordDigestWorkspaceController({
            Container: container,
            InitialState: base,
            Mode: 'live',
            Callbacks: { OnSaveTypePolicy: () => { saveCalls += 1; } },
        });
        const saveBtn = container.querySelector<HTMLButtonElement>('.mj-rd-btn-primary')!;
        // Zero edits -> live Save is a no-op
        saveBtn.click();
        expect(saveCalls).toBe(0);

        // Toggle ON -> dirty set contains src-net-1
        const chk1 = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        chk1.checked = true;
        chk1.dispatchEvent(new Event('change'));
        expect(ctrl.GetState().Studio.EditedSourceKeys).toEqual(['src-net-1']);

        // Toggle back OFF -> dirty set is empty again!
        const chk2 = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        chk2.checked = false;
        chk2.dispatchEvent(new Event('change'));
        expect(ctrl.GetState().Studio.EditedSourceKeys).toEqual([]);
        container.querySelector<HTMLButtonElement>('.mj-rd-btn-primary')!.click();
        expect(saveCalls).toBe(0);

        ctrl.Destroy();
        container.remove();
    });
});
