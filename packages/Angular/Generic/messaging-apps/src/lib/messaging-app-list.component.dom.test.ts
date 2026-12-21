import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppsGetStatusOutput,
    type MessagingAppsPlatform,
} from '@memberjunction/core-entities';
import { MessagingAppListComponent } from './messaging-app-list.component';

/**
 * DOM spec for the Agent Relay platform page: the permission notice, the App listing card and the
 * layout that Teams and Slack share. The load is skipped; the test sets the loaded state.
 */

/** A status where both platforms are on and the App listing is not saved. */
function statusInfo(): MessagingAppsGetStatusOutput {
    return {
        Providers: [
            {
                ProviderID: 'CCCCCCCC-0000-0000-0000-000000000001',
                ProviderName: TEAMS_PROVIDER_NAME,
                Enabled: true,
                EndpointBaseURL: 'https://relay.example.org/webhook/teams',
                States: [],
            },
            {
                ProviderID: 'CCCCCCCC-0000-0000-0000-000000000002',
                ProviderName: SLACK_PROVIDER_NAME,
                Enabled: true,
                EndpointBaseURL: 'https://relay.example.org/webhook/slack',
                States: [],
            },
        ],
        PublisherDetails: null,
        MissingPublisherFields: ['PublisherName'],
    };
}

interface RenderOptions {
    Platform: MessagingAppsPlatform;
    CanCreate?: boolean;
    CanUpdate?: boolean;
    CanEditAppListing?: boolean;
}

function render(options: RenderOptions): HTMLElement {
    vi.spyOn(MessagingAppListComponent.prototype, 'ngOnInit').mockResolvedValue();
    const fixture = TestBed.createComponent(MessagingAppListComponent);
    fixture.componentRef.setInput('Platform', options.Platform);
    const page = fixture.componentInstance;
    page.Loading = false;
    page.StatusInfo = statusInfo();
    page.CanCreate = options.CanCreate ?? true;
    page.CanUpdate = options.CanUpdate ?? true;
    page.AppListingPermissions = { CanCreate: options.CanEditAppListing ?? true, CanUpdate: options.CanEditAppListing ?? true };
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
}

const buttonTexts = (root: Element | null) => Array.from(root?.querySelectorAll('button') ?? []).map((button) => button.textContent?.trim() ?? '');

describe('MessagingAppListComponent (DOM)', () => {
    afterEach(() => vi.restoreAllMocks());

    it('tells the user why there is no add button', () => {
        const page = render({ Platform: SLACK_PROVIDER_NAME, CanCreate: false, CanUpdate: false });

        expect(page.textContent).toContain('You can see the apps, but you cannot add or change them. Ask an admin for permission.');
    });

    it('gives Teams and Slack the same setup cards and toolbar', () => {
        const teams = render({ Platform: TEAMS_PROVIDER_NAME });
        const slack = render({ Platform: SLACK_PROVIDER_NAME });

        expect(teams.querySelectorAll('.ca-setup .ca-setup-item').length).toBe(2);
        expect(slack.querySelectorAll('.ca-setup .ca-setup-item').length).toBe(2);
        expect(buttonTexts(teams.querySelector('.ca-toolbar'))).toEqual(['Add an agent to Teams']);
        expect(buttonTexts(slack.querySelector('.ca-toolbar'))).toEqual(['Add an agent to Slack']);
    });

    it('shows in the App listing card that the App listing is not complete', () => {
        const page = render({ Platform: TEAMS_PROVIDER_NAME });
        const card = page.querySelector('#ca-publisher-title')?.closest('section');

        expect(card?.textContent).toContain('The App listing is not complete');
        expect(buttonTexts(card ?? null)).toContain('Edit');
    });

    it('hides the App listing Edit button and says why when the user cannot save it', () => {
        const page = render({ Platform: TEAMS_PROVIDER_NAME, CanEditAppListing: false });
        const card = page.querySelector('#ca-publisher-title')?.closest('section');

        expect(buttonTexts(card ?? null)).not.toContain('Edit');
        expect(card?.textContent).toContain('You cannot change the App listing. Ask an admin for permission.');
    });
});
