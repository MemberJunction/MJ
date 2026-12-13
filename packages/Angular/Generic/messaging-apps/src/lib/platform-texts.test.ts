import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import { NormalizePlatform, PLATFORM_TEXTS } from './platform-texts';

describe('PLATFORM_TEXTS', () => {
    it('names the endpoint of an app with the platform noun', () => {
        expect(PLATFORM_TEXTS[TEAMS_PROVIDER_NAME].EndpointNoun).toBe('endpoint URL');
        expect(PLATFORM_TEXTS[SLACK_PROVIDER_NAME].EndpointNoun).toBe('request URL');
    });

    it('tells that Slack takes the new manifest for a change of the texts, the URLs or the export files', () => {
        expect(PLATFORM_TEXTS[SLACK_PROVIDER_NAME].EditNote).toBe(
            'Slack does not update an app from MJ. To change the name, the description, the URLs or the export files, paste the new manifest in Slack under App Manifest.',
        );
    });
});

describe('NormalizePlatform', () => {
    it('maps Teams, Microsoft Teams and Slack to MessagingAppsPlatform values', () => {
        expect(NormalizePlatform('Teams')).toBe(TEAMS_PROVIDER_NAME);
        expect(NormalizePlatform('Microsoft Teams')).toBe(TEAMS_PROVIDER_NAME);
        expect(NormalizePlatform('Slack')).toBe(SLACK_PROVIDER_NAME);
        expect(NormalizePlatform(null)).toBe(TEAMS_PROVIDER_NAME);
    });
});

describe('the install step', () => {
    it('labels the Teams app button "Download Teams app"', () => {
        const source = readFileSync(join(__dirname, 'messaging-app-install-step.component.ts'), 'utf8');
        expect(source).toContain("'Download Teams app'");
    });
});
