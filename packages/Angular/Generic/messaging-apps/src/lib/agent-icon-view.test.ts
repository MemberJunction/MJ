import { describe, expect, it } from 'vitest';
import { DEFAULT_ICON_ACCENT, SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import { AgentIconViewFor, AppIconText, IconSourceFor, IconSourceText } from './agent-icon-view';

describe('AgentIconViewFor', () => {
    it('uses an https or image data URL logo first', () => {
        expect(AgentIconViewFor({ LogoURL: 'https://cdn.example.org/a.png', IconClass: 'fa-solid fa-brain' }, null)).toEqual({ Kind: 'Image', Src: 'https://cdn.example.org/a.png' });
        expect(AgentIconViewFor({ LogoURL: 'data:image/png;base64,AAAA', IconClass: null }, null).Kind).toBe('Image');
    });

    it('ignores an http logo and uses the Font Awesome icon on the accent color', () => {
        expect(AgentIconViewFor({ LogoURL: 'http://x.org/a.png', IconClass: 'fa-light fa-brain fa-fw' }, '#6D28D9'))
            .toEqual({ Kind: 'FontAwesome', IconClass: 'fa-solid fa-brain', Background: '#6D28D9' });
        expect(AgentIconViewFor({ LogoURL: null, IconClass: 'fab fa-github' }, null))
            .toEqual({ Kind: 'FontAwesome', IconClass: 'fa-brands fa-github', Background: DEFAULT_ICON_ACCENT });
    });

    it('uses the MJ icon for a custom class, no agent, or a bad accent color', () => {
        expect(AgentIconViewFor({ LogoURL: null, IconClass: 'mj-icon-betty' }, 'blue')).toEqual({ Kind: 'MJ', Background: DEFAULT_ICON_ACCENT });
        expect(AgentIconViewFor(null, null).Kind).toBe('MJ');
    });
});

describe('IconSourceFor', () => {
    it('maps each AgentIconView kind to its source name', () => {
        expect(IconSourceFor({ Kind: 'Image', Src: 'https://cdn.example.org/a.png' })).toBe('Logo');
        expect(IconSourceFor({ Kind: 'FontAwesome', IconClass: 'fa-solid fa-brain', Background: DEFAULT_ICON_ACCENT })).toBe('FontAwesome');
        expect(IconSourceFor({ Kind: 'MJ', Background: DEFAULT_ICON_ACCENT })).toBe('MJ');
    });
});

describe('IconSourceText', () => {
    it('names the source and how to change the icon', () => {
        expect(IconSourceText('FontAwesome', false)).toBe("From the agent's Font Awesome icon. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('Logo', false)).toBe("From the agent's logo. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('MJ', false)).toBe("The MJ icon, because the agent has no logo or Font Awesome icon. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('MJ', true)).toBe('The All agents app uses the MJ icon.');
    });
});

describe('AppIconText', () => {
    it('says where a Slack app gets its icon', () => {
        const slackText = 'Upload an app icon in Slack under Basic Information > Display Information.';
        expect(AppIconText(SLACK_PROVIDER_NAME, 'Logo', false)).toBe(slackText);
        expect(AppIconText(SLACK_PROVIDER_NAME, 'MJ', true)).toBe(slackText);
    });
    it('names the source of a Teams app icon', () => {
        expect(AppIconText(TEAMS_PROVIDER_NAME, 'Logo', false)).toBe(IconSourceText('Logo', false));
    });
});
