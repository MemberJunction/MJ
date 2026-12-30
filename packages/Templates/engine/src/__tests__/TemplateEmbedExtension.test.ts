import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '../TemplateEngine.js';
import { TemplateEmbedExtension } from '../extensions/TemplateEmbed.extension.js';
import { CurrentRenderScope, CurrentTemplateRenderUser, IsInsideTemplateRender } from '../TemplateRenderUser.js';

const user = { ID: 'reader' } as UserInfo;
const canRead = vi.fn(() => ({ CanRead: true }));
const runView = vi.fn();
const provider = { RunView: runView, EntityByName: () => ({ GetUserPermisions: canRead }) } as Partial<IMetadataProvider> as IMetadataProvider;
const engine = TemplateEngineServer.Instance;
const id = '695e28fb-ff6e-4ae6-82ea-c60175b0e0cc';
function target(text: string, templateID = id) {
    return {
        IsActive: true, ID: templateID, Name: 'Child',
        Content: [
            { ID: 'disabled', Type: 'Text', Priority: 0, TemplateText: 'disabled', IsActive: false },
            { ID: 'alternate', Type: 'Text', Priority: 2, TemplateText: 'alternate', IsActive: true },
            { ID: 'body', Type: 'HTML', Priority: 1, TemplateText: text, IsActive: true },
        ],
        GetParametersForContent: () => [],
    } as MJTemplateEntityExtended;
}

describe('controlled template composition', () => {
    const tag = '{% template "Child" %}';
    beforeEach(() => {
        runView.mockResolvedValue({ Success: true, Results: [{ ID: id }] });
        canRead.mockReturnValue({ CanRead: true });
        vi.spyOn(engine, 'FindTemplate').mockReturnValue(target('{{ title }}'));
        engine.SetupNunjucks();
    });

    it('rejects a cached target hidden from the render user', async () => {
        runView.mockResolvedValueOnce({ Success: true, Results: [] });
        const result = await engine.RenderTemplateSimple(tag, {}, { ContextUser: user, Provider: provider });
        expect(result.Message).toMatch(/Template unavailable/);
        expect(runView).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: Templates' }), user);
    });

    it('drops the user and deadline in a deferred continuation', async () => {
        let resume!: () => void;
        const gate = new Promise<void>(resolve => { resume = resolve; });
        let deferred!: Promise<void>;
        runView.mockImplementationOnce(() => {
            expect(CurrentTemplateRenderUser()).toBe(user);
            deferred = gate.then(async () => {
                expect(CurrentRenderScope()).toBeUndefined();
                expect(CurrentTemplateRenderUser()).toBeUndefined();
                expect(IsInsideTemplateRender()).toBe(false);
                expect((await engine.RenderTemplateSimple('fresh', {})).Output).toBe('fresh');
            });
            return { Success: true, Results: [{ ID: id }] };
        });
        const result = await engine.RenderTemplateSimple(tag, {}, { ContextUser: user, Provider: provider });
        expect(result.Success, result.Message).toBe(true);
        expect(deferred).toBeDefined();
        resume();
        await deferred;
    });

    it.each([true, false])('preserves filters, extensions and escape mode after setup (%s)', async autoescape => {
        engine.SetupNunjucks();
        const result = await engine.RenderTemplateSimple(
            '{% template "Child", data={title: "A&B"} %}|{% template "Child", type="Text" %}|{{ n | jsoninline }}',
            { n: 2 }, { ContextUser: user, Provider: provider, autoescape });
        expect(result.Output, result.Message).toBe((autoescape ? 'A&amp;B' : 'A&B') + '|alternate|2');
        expect(CurrentRenderScope()).toBeUndefined();
    });

    it('keeps sibling ancestry independent, sharing the embed allowance', async () => {
        const data = { title: 'x', _mjRenderContext: { templateStack: ['Child'] } };
        const options = { ContextUser: user, Provider: provider, Limits: { MaxEmbeds: 2 } };
        expect((await engine.RenderTemplateSimple(tag + tag, data, options)).Output).toBe('xx');
        expect((await engine.RenderTemplateSimple(tag.repeat(3), data, options)).Message).toMatch(/embed limit/);
        expect(data._mjRenderContext.templateStack).toEqual(['Child']);
    });

    it('detects cycles by identifier across aliases and case variants', async () => {
        const parent = target(tag, id.toUpperCase());
        const result = await engine.RenderTemplate(parent, parent.Content[2], {}, true, true, { ContextUser: user, Provider: provider });
        expect(result.Message).toMatch(/cycle/i);
    });

    it('refuses missing, scoped and unreadable principals before looking up the target', async () => {
        expect((await engine.RenderTemplateSimple(tag, {})).Success).toBe(false);
        const limited = { ID: 'limited', IsMagicLinkAnonymous: true } as UserInfo;
        expect((await engine.RenderTemplateSimple(tag, {}, { ContextUser: limited, Provider: provider })).Success).toBe(false);
        canRead.mockReturnValue({ CanRead: false });
        expect((await engine.RenderTemplateSimple(tag, {}, { ContextUser: user, Provider: provider })).Success).toBe(false);
        expect(engine.FindTemplate).not.toHaveBeenCalled();
    });

    it.each(['', '"Child", type="Other"', '"Child", data=1', '"Child", bad=true', '"Child", "extra"'])(
        'settles invalid arguments %s', async args => {
            const result = await engine.RenderTemplateSimple('{% template ' + args + ' %}', {}, { ContextUser: user, Provider: provider });
            expect(result.Success).toBe(false);
        });

    it('refuses missing or inactive targets and content', async () => {
        const child = target('x');
        const lookup = vi.mocked(engine.FindTemplate);
        const render = () => engine.RenderTemplateSimple(tag, {}, { ContextUser: user, Provider: provider });
        lookup.mockReturnValueOnce(undefined);
        expect((await render()).Success).toBe(false);
        child.IsActive = false;
        lookup.mockReturnValue(child);
        expect((await render()).Success).toBe(false);
        child.IsActive = true;
        child.Content.forEach(row => { row.IsActive = false; });
        expect((await render()).Success).toBe(false);
    });

    it('settles once outside a render even when constructed with a user', async () => {
        const callback = vi.fn();
        new TemplateEmbedExtension(user).run({ ctx: {} }, 'Child', callback);
        await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
        expect(callback).toHaveBeenCalledWith(expect.any(Error));
    });
});
