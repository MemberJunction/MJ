import { describe, it, expect, vi, afterEach } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type {
    RealtimeCard,
    RealtimeCardAppLink,
    RealtimeCardEntityLink,
    RealtimeCardFeedback,
    RealtimeCardProposedAction,
} from '@memberjunction/ai-core-plus';
import { RealtimeCardItemComponent } from './realtime-card-item.component';

function buildBaseCard(overrides: Partial<RealtimeCard> = {}): RealtimeCard {
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        Kind: 'info',
        Format: 'structured',
        Title: 'Account Context',
        Subtitle: 'Enterprise tier',
        SourceAgentName: 'Sage',
        Body: 'Customer is evaluating an expansion.',
        Fields: [
            { Label: 'ARR', Value: '$120k', Copyable: true },
            { Label: 'Owner', Value: 'Jane Doe', Copyable: false },
        ],
        Bullets: ['Confirm Q3 renewal owner', 'Share security whitepaper'],
        Reason: 'Matched account mention in transcript',
        TimestampMs: 1000,
        Pinned: false,
        Dismissed: false,
        ...overrides,
    };
}

describe('RealtimeCardItemComponent DOM behavior', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders structured card content, kind badge, fields, bullets, and reason', async () => {
        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: { Card: buildBaseCard({ Kind: 'warning' }) },
        });
        const host = fixture.nativeElement as HTMLElement;

        expect(host.querySelector('.rc-card')?.getAttribute('data-kind')).toBe('warning');
        expect(host.querySelector('.rc-card__kind-badge')?.textContent).toContain('Warning');
        expect(host.querySelector('.rc-card__agent')?.textContent).toContain('Sage');
        expect(host.querySelector('.rc-card__title')?.textContent).toContain('Account Context');
        expect(host.querySelector('.rc-card__subtitle')?.textContent).toContain('Enterprise tier');
        expect(host.querySelector('.rc-card__body')?.textContent).toContain('Customer is evaluating an expansion.');
        expect(host.querySelector('.rc-card__fields')?.textContent).toContain('$120k');
        expect(host.querySelectorAll('.rc-card__bullets li')).toHaveLength(2);
        expect(host.querySelector('.rc-card__reason')?.textContent).toContain('Matched account mention in transcript');

        fixture.destroy();
    });

    it('emits PinToggled, FeedbackSelected, and DismissClicked from toolbar buttons and hides toolbar in ReadOnly mode', async () => {
        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: { Card: buildBaseCard({ Pinned: false }) },
        });

        const pins: boolean[] = [];
        const feedbacks: RealtimeCardFeedback[] = [];
        let dismissCount = 0;

        fixture.componentInstance.PinToggled.subscribe((v) => pins.push(v));
        fixture.componentInstance.FeedbackSelected.subscribe((f) => feedbacks.push(f));
        fixture.componentInstance.DismissClicked.subscribe(() => {
            dismissCount++;
        });

        const host = fixture.nativeElement as HTMLElement;
        host.querySelector<HTMLButtonElement>('button[aria-label="Pin card"]')?.click();
        host.querySelector<HTMLButtonElement>('button[aria-label="Thumbs up"]')?.click();
        host.querySelector<HTMLButtonElement>('button[aria-label="Thumbs down"]')?.click();
        host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss card"]')?.click();

        expect(pins).toEqual([true]);
        expect(feedbacks).toEqual(['up', 'down']);
        expect(dismissCount).toBe(1);

        fixture.componentRef.setInput('ReadOnly', true);
        fixture.detectChanges();
        expect(host.querySelector('.rc-card__toolbar')).toBeNull();

        fixture.destroy();
    });

    it('emits EntityLinkClicked + CardOpened only for verified entity links, and emits AppLinkClicked + CardOpened for app links', async () => {
        const verifiedLink: RealtimeCardEntityLink = {
            EntityName: 'CRM: Accounts',
            RecordID: 'acc-42',
            DisplayText: 'Acme Corp',
            Verified: true,
        };
        const appLink: RealtimeCardAppLink = {
            AppNameOrID: 'CRM',
            Label: 'Open CRM',
            NavItemName: 'Accounts',
        };

        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: {
                Card: buildBaseCard({
                    EntityLink: verifiedLink,
                    AppLink: appLink,
                }),
            },
        });

        const entityLinks: RealtimeCardEntityLink[] = [];
        const appLinks: RealtimeCardAppLink[] = [];
        let openedCount = 0;

        fixture.componentInstance.EntityLinkClicked.subscribe((l) => entityLinks.push(l));
        fixture.componentInstance.AppLinkClicked.subscribe((l) => appLinks.push(l));
        fixture.componentInstance.CardOpened.subscribe(() => {
            openedCount++;
        });

        const host = fixture.nativeElement as HTMLElement;
        host.querySelector<HTMLButtonElement>('.rc-card__entity-link')?.click();
        expect(entityLinks).toEqual([verifiedLink]);
        expect(openedCount).toBe(1);

        const linkButtons = host.querySelectorAll<HTMLButtonElement>('.rc-card__links button');
        expect(linkButtons).toHaveLength(2);
        linkButtons[1].click();
        expect(appLinks).toEqual([appLink]);
        expect(openedCount).toBe(2);

        // Unverified entity link renders warning status badge instead of clickable button
        fixture.componentRef.setInput(
            'Card',
            buildBaseCard({
                EntityLink: { ...verifiedLink, Verified: false },
                AppLink: undefined,
            }),
        );
        fixture.detectChanges();
        expect(host.querySelector('.rc-card__entity-link')).toBeNull();
        expect(host.querySelector('.rc-card__unverified-link')?.textContent).toContain('Unverified link: Acme Corp');

        fixture.destroy();
    });

    it('disables unverified open-entity and unsafe open-url proposed actions and emits ProposedActionClicked for valid ones', async () => {
        const actions: RealtimeCardProposedAction[] = [
            {
                ID: '22222222-2222-4222-8222-222222222221',
                Label: 'Unverified Record',
                Kind: 'open-entity',
                EntityName: 'Accounts',
                RecordID: 'acc-1',
                Verified: false,
            },
            {
                ID: '22222222-2222-4222-8222-222222222222',
                Label: 'Unsafe Link',
                Kind: 'open-url',
                Url: 'javascript:alert(1)',
            },
            {
                ID: '22222222-2222-4222-8222-222222222223',
                Label: 'Ask Follow-Up',
                Kind: 'ask-agent',
                ActionName: 'SummarizeRisks',
                Style: 'primary',
            },
        ];

        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: { Card: buildBaseCard({ ProposedActions: actions }) },
        });

        const clicked: RealtimeCardProposedAction[] = [];
        fixture.componentInstance.ProposedActionClicked.subscribe((a) => clicked.push(a));

        const host = fixture.nativeElement as HTMLElement;
        const unverifiedBtn = host.querySelector<HTMLButtonElement>(
            '[data-action-id="22222222-2222-4222-8222-222222222221"]',
        );
        const unsafeBtn = host.querySelector<HTMLButtonElement>(
            '[data-action-id="22222222-2222-4222-8222-222222222222"]',
        );
        const validBtn = host.querySelector<HTMLButtonElement>(
            '[data-action-id="22222222-2222-4222-8222-222222222223"]',
        );

        expect(unverifiedBtn?.disabled).toBe(true);
        expect(unsafeBtn?.disabled).toBe(true);
        expect(validBtn?.disabled).toBe(false);

        validBtn?.click();
        expect(clicked).toEqual([actions[2]]);

        fixture.destroy();
    });

    it('sanitizes Level 2 HTML cards and delegates [data-mj-action-id] clicks strictly to declared ProposedActions[]', async () => {
        const declaredAction: RealtimeCardProposedAction = {
            ID: '33333333-3333-4333-8333-333333333333',
            Label: 'Deep Dive',
            Kind: 'ask-agent',
            ActionName: 'DeepDive',
        };

        const fixture = await RenderComponentFixture(RealtimeCardItemComponent, {
            inputs: {
                Card: buildBaseCard({
                    Kind: 'suggestion',
                    Format: 'html',
                    Html:
                        '<div class="mj-card-metric"><script>window.__xss=1</script>' +
                        '<button data-mj-action-id="33333333-3333-4333-8333-333333333333">Declared</button>' +
                        '<button data-mj-action-id="99999999-9999-4999-8999-999999999999">Undeclared</button></div>',
                    ProposedActions: [declaredAction],
                }),
            },
        });

        const clicked: string[] = [];
        fixture.componentInstance.ProposedActionClicked.subscribe((a) => clicked.push(a.ID));

        const host = fixture.nativeElement as HTMLElement;
        expect(host.innerHTML.toLowerCase()).not.toContain('<script');

        host.querySelector<HTMLButtonElement>('[data-mj-action-id="99999999-9999-4999-8999-999999999999"]')?.click();
        expect(clicked).toEqual([]);

        host.querySelector<HTMLButtonElement>('[data-mj-action-id="33333333-3333-4333-8333-333333333333"]')?.click();
        expect(clicked).toEqual([declaredAction.ID]);

        fixture.destroy();
    });
});
