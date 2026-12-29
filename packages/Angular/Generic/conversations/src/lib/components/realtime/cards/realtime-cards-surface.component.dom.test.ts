import { describe, it, expect } from 'vitest';
import { By } from '@angular/platform-browser';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { RealtimeCard } from '@memberjunction/ai-core-plus';
import { CardsChannelStateEngine } from '@memberjunction/realtime-runtime';
import { RealtimeCardItemComponent } from './realtime-card-item.component';
import { RealtimeCardsSurfaceComponent } from './realtime-cards-surface.component';

describe('RealtimeCardItemComponent & RealtimeCardsSurfaceComponent DOM behavior', () => {
    it('renders Level 1 structured fields, verified vs unverified link badges, and Reason', async () => {
        const unverifiedCard: RealtimeCard = {
            ID: 'c-unverified',
            Kind: 'warning',
            Format: 'structured',
            Title: 'Renewal Risk',
            Body: 'Customer mentioned budget freeze.',
            Fields: [{ Label: 'ARR', Value: '$120k', Copyable: true }],
            Bullets: ['Confirm Q3 budget holder'],
            EntityLink: { EntityName: 'Accounts', RecordID: 'acc-1', DisplayText: 'Acme', Verified: false },
            Reason: 'Detected pricing objection',
            TimestampMs: 1000,
            Pinned: false,
            Dismissed: false,
        };

        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: { Card: unverifiedCard },
        });
        const host = fixture.nativeElement as HTMLElement;
        expect(host.textContent).toContain('Renewal Risk');
        expect(host.textContent).toContain('$120k');
        expect(host.textContent).toContain('Confirm Q3 budget holder');
        expect(host.textContent).toContain('Unverified link: Acme');
        expect(host.textContent).toContain('Detected pricing objection');
        expect(host.querySelector('.rc-card__entity-link')).toBeNull();
        fixture.destroy();
    });

    it('renders Level 2 sanitized HTML with [data-mj-action-id] delegation restricted strictly to ProposedActions[]', async () => {
        const htmlCard: RealtimeCard = {
            ID: 'c-html',
            Kind: 'suggestion',
            Format: 'html',
            Title: 'Actionable HTML Card',
            Html:
                '<div class="mj-card-metric" style="color: var(--mj-text-primary); background: #ff0000">' +
                '<script>window.__xss = true;</script>' +
                '<button data-mj-action-id="valid-act">Run Valid</button>' +
                '<button data-mj-action-id="undeclared-act">Sneaky</button>' +
                '</div>',
            ProposedActions: [
                { ID: 'valid-act', Label: 'Run Valid', Kind: 'ask-agent', ActionName: 'DeepDive' },
            ],
            TimestampMs: 2000,
            Pinned: false,
            Dismissed: false,
        };

        const triggered: string[] = [];
        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: { Card: htmlCard },
        });
        fixture.componentInstance.ProposedActionClicked.subscribe((a) => triggered.push(a.ID));

        const host = fixture.nativeElement as HTMLElement;
        expect(host.innerHTML.toLowerCase()).not.toContain('<script');
        expect(host.innerHTML).not.toContain('#ff0000');

        const sneakyBtn = host.querySelector<HTMLButtonElement>('[data-mj-action-id="undeclared-act"]');
        sneakyBtn?.click();
        expect(triggered).toEqual([]);

        const validBtn = host.querySelector<HTMLButtonElement>('[data-mj-action-id="valid-act"]');
        validBtn?.click();
        expect(triggered).toEqual(['valid-act']);

        fixture.destroy();
    });

    it('renders pinned cards above recent cards in RealtimeCardsSurfaceComponent', async () => {
        const engine = new CardsChannelStateEngine({ Now: () => 1000 });
        engine.ShowCard({ ID: 'c1', Title: 'Older Pinned' });
        engine.ShowCard({ ID: 'c2', Title: 'Newer Recent' });
        engine.PinCard('c1', true);

        const fixture = await RenderComponentFixture(RealtimeCardsSurfaceComponent, {
            inputs: { Engine: engine, AgentName: 'Sage' },
        });
        const items = fixture.debugElement.queryAll(By.directive(RealtimeCardItemComponent));
        expect(items).toHaveLength(2);
        expect((items[0].componentInstance as RealtimeCardItemComponent).Card.ID).toBe('c1');
        expect((items[1].componentInstance as RealtimeCardItemComponent).Card.ID).toBe('c2');

        fixture.destroy();
        engine.Dispose();
    });

    it('renders the in-progress working banner when thinking or delegating and clears on completion', async () => {
        const engine = new CardsChannelStateEngine({ Now: () => 1000 });
        const startedAt = Date.now() - 14_000;

        const fixture = await RenderComponentFixture(RealtimeCardsSurfaceComponent, {
            inputs: {
                Engine: engine,
                AgentName: 'Sage',
                WorkingState: {
                    IsWorking: true,
                    ActiveLabels: ['Query Builder', 'Research Agent'],
                    StartedAtMs: startedAt,
                    DetailText: 'Running query against AI Models',
                },
            },
        });
        const host = fixture.nativeElement as HTMLElement;
        const banner = host.querySelector('.rc-surface__working');
        expect(banner).not.toBeNull();
        expect(banner?.textContent).toContain('Working with Query Builder, Research Agent…');
        expect(banner?.textContent).toContain('(14s)');
        expect(banner?.textContent).toContain('Running query against AI Models');

        // Thinking-only state (no active delegation labels yet) falls back to "<AgentName> is thinking…"
        fixture.componentRef.setInput('WorkingState', {
            IsWorking: true,
            ActiveLabels: [],
            StartedAtMs: Date.now() - 3_000,
        });
        fixture.detectChanges();
        expect(host.querySelector('.rc-surface__working')?.textContent).toContain('Sage is thinking…');

        // Clearing WorkingState removes the banner smoothly once the turn finishes
        fixture.componentRef.setInput('WorkingState', null);
        fixture.detectChanges();
        expect(host.querySelector('.rc-surface__working')).toBeNull();

        fixture.destroy();
        engine.Dispose();
    });

    it('hides the working banner in ReadOnly review mode', async () => {
        const engine = new CardsChannelStateEngine({ Now: () => 1000 });
        const fixture = await RenderComponentFixture(RealtimeCardsSurfaceComponent, {
            inputs: {
                Engine: engine,
                AgentName: 'Sage',
                ReadOnly: true,
                WorkingState: {
                    IsWorking: true,
                    ActiveLabels: ['Query Builder'],
                    StartedAtMs: Date.now() - 5_000,
                },
            },
        });
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('.rc-surface__working')).toBeNull();

        fixture.destroy();
        engine.Dispose();
    });
});
