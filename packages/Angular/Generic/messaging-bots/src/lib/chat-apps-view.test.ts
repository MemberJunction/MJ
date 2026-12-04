import { describe, expect, it } from 'vitest';
import { BotRowSubtitle, ReadyAgentsShown, READY_AGENTS_PREVIEW_COUNT, SetupSummaryText, ShortURL } from './chat-apps-view';

describe('SetupSummaryText', () => {
    it('names the running bots and the bots that need attention', () => {
        expect(SetupSummaryText({ Running: 2, NeedAttention: 1 })).toBe('2 bots running · 1 needs attention');
        expect(SetupSummaryText({ Running: 1, NeedAttention: 2 })).toBe('1 bot running · 2 need attention');
    });

    it('leaves out the attention part when no bot failed', () => {
        expect(SetupSummaryText({ Running: 3, NeedAttention: 0 })).toBe('3 bots running');
    });

    it('says when no bot runs', () => {
        expect(SetupSummaryText({ Running: 0, NeedAttention: 0 })).toBe('No bots running');
        expect(SetupSummaryText({ Running: 0, NeedAttention: 1 })).toBe('No bots running · 1 needs attention');
    });
});

describe('ShortURL', () => {
    it('removes the protocol and the last slash', () => {
        expect(ShortURL('https://example.org/')).toBe('example.org');
        expect(ShortURL('https://example.org/privacy')).toBe('example.org/privacy');
        expect(ShortURL('http://example.org/terms/')).toBe('example.org/terms');
    });

    it('gives an empty text for no URL', () => {
        expect(ShortURL(null)).toBe('');
        expect(ShortURL(undefined)).toBe('');
    });
});

describe('ReadyAgentsShown', () => {
    const agents = ['A', 'B', 'C', 'D', 'E'];

    it('shows the first agents only', () => {
        expect(ReadyAgentsShown(agents, false)).toEqual(agents.slice(0, READY_AGENTS_PREVIEW_COUNT));
    });

    it('shows all agents when asked', () => {
        expect(ReadyAgentsShown(agents, true)).toEqual(agents);
    });
});

describe('BotRowSubtitle', () => {
    it('says the main bot reaches all agents', () => {
        expect(BotRowSubtitle({ IsMain: true, AgentLabel: 'All agents (main bot)' })).toBe('Reaches all agents');
    });

    it('names the agent of an agent bot', () => {
        expect(BotRowSubtitle({ IsMain: false, AgentLabel: 'Sage' })).toBe('Agent: Sage');
    });
});
