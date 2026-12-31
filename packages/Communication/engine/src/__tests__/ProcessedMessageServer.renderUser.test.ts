import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { ProcessedMessageServer } from '../BaseProvider';

describe('ProcessedMessageServer render user propagation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('passes ContextUser to RenderTemplate for body, HTML body, and subject templates so embedded tags work', async () => {
        const caller = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', IsActive: true } as UserInfo;
        vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        const renderSpy = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate').mockResolvedValue({
            Success: true,
            Output: 'rendered',
        });

        const textContent = { ID: 'c-text', TemplateText: 'Hello {% template "Footer" %}' } as MJTemplateContentEntity;
        const htmlContent = { ID: 'c-html', TemplateText: '<p>Hello</p>' } as MJTemplateContentEntity;
        const makeTemplate = (id: string, byType: Record<string, MJTemplateContentEntity | undefined>) => ({
            ID: id,
            GetHighestPriorityContent: (type?: string) => byType[type ?? 'Text'],
        }) as unknown as MJTemplateEntityExtended;

        const message = new ProcessedMessageServer();
        message.ContextData = { name: 'Ada' };
        message.BodyTemplate = makeTemplate('t-body', { Text: textContent, HTML: htmlContent });
        message.SubjectTemplate = makeTemplate('t-subj', { HTML: htmlContent });

        const result = await message.Process(false, caller);
        expect(result.Success).toBe(true);
        expect(renderSpy).toHaveBeenCalledTimes(3);
        for (const call of renderSpy.mock.calls) {
            expect(call[5]).toEqual({ ContextUser: caller });
        }
    });
});
