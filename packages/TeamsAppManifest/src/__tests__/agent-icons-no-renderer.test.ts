import { describe, expect, it, vi } from 'vitest';

vi.mock('../icon-render.js', () => ({
    RenderPng: vi.fn(async () => null),
    HasVisiblePixel: vi.fn(() => true),
    HasTransparentPixel: vi.fn(() => false),
}));

import * as core from '@memberjunction/core';
import { MakeAgentColorIcon, type AgentIconRequest } from '../agent-icons.js';

const MJ_REQUEST: AgentIconRequest = { AgentID: '', AgentName: 'MJ', LogoURL: null, IconClass: null, AccentColor: null };

describe('MakeAgentColorIcon without the renderer', () => {
    it('warns that the MJ icon is 192 px when another size is asked for', async () => {
        const warn = vi.spyOn(core, 'LogWarning').mockImplementation(() => undefined);

        const icon = await MakeAgentColorIcon(MJ_REQUEST, 512);

        expect(icon.Source).toBe('MJ');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(/192 px.*512 px/);
    });
});
