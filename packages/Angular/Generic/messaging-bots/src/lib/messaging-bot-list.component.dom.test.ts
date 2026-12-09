import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { MessagingBotsGetSetupInfoOutput, MessagingBotsPlatform } from '@memberjunction/core-entities';
import { MessagingBotListComponent } from './messaging-bot-list.component';

/**
 * DOM spec for the Agent Relay platform page: the permission notice, the App listing card and the
 * layout that Teams and Slack share. The load is skipped; the test sets the loaded state.
 */

/** A setup where both platforms are on and the App listing is not saved. */
function setupInfo(): MessagingBotsGetSetupInfoOutput {
    return {
        Platforms: [
            { Platform: 'Teams', Enabled: true, EndpointBaseURL: 'https://relay.example.org/webhook/teams', States: [] },
            { Platform: 'Slack', Enabled: true, EndpointBaseURL: 'https://relay.example.org/webhook/slack', States: [] },
        ],
        PublisherDetails: null,
        MissingPublisherFields: ['PublisherName'],
    };
}

interface RenderOptions {
    Platform: MessagingBotsPlatform;
    CanCreate?: boolean;
    CanUpdate?: boolean;
    CanEditAppListing?: boolean;
}

function render(options: RenderOptions): HTMLElement {
    vi.spyOn(MessagingBotListComponent.prototype, 'ngOnInit').mockResolvedValue();
    const fixture = TestBed.createComponent(MessagingBotListComponent);
    fixture.componentRef.setInput('Platform', options.Platform);
    const page = fixture.componentInstance;
    page.Loading = false;
    page.SetupInfo = setupInfo();
    page.CanCreate = options.CanCreate ?? true;
    page.CanUpdate = options.CanUpdate ?? true;
    page.AppListingPermissions = { CanCreate: options.CanEditAppListing ?? true, CanUpdate: options.CanEditAppListing ?? true };
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
}

const buttonTexts = (root: Element | null) => Array.from(root?.querySelectorAll('button') ?? []).map((button) => button.textContent?.trim() ?? '');

describe('MessagingBotListComponent (DOM)', () => {
    afterEach(() => vi.restoreAllMocks());

    it('tells the user why there is no add button', () => {
        const page = render({ Platform: 'Slack', CanCreate: false, CanUpdate: false });

        expect(page.textContent).toContain('You can see the apps, but you cannot add or change them. Ask an admin for permission.');
    });

    it('gives Teams and Slack the same setup cards and toolbar', () => {
        const teams = render({ Platform: 'Teams' });
        const slack = render({ Platform: 'Slack' });

        expect(teams.querySelectorAll('.ca-setup .ca-setup-item').length).toBe(2);
        expect(slack.querySelectorAll('.ca-setup .ca-setup-item').length).toBe(2);
        expect(buttonTexts(teams.querySelector('.ca-toolbar'))).toEqual(['Add an agent to Teams']);
        expect(buttonTexts(slack.querySelector('.ca-toolbar'))).toEqual(['Add an agent to Slack']);
    });

    it('shows in the App listing card that the App listing is not complete', () => {
        const page = render({ Platform: 'Teams' });
        const card = page.querySelector('#ca-publisher-title')?.closest('section');

        expect(card?.textContent).toContain('The App listing is not complete');
        expect(buttonTexts(card ?? null)).toContain('Edit');
    });

    it('hides the App listing Edit button and says why when the user cannot save it', () => {
        const page = render({ Platform: 'Teams', CanEditAppListing: false });
        const card = page.querySelector('#ca-publisher-title')?.closest('section');

        expect(buttonTexts(card ?? null)).not.toContain('Edit');
        expect(card?.textContent).toContain('You cannot change the App listing. Ask an admin for permission.');
    });
});
