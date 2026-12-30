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
});
