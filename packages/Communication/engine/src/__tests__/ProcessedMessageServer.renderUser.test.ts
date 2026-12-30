import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { ProcessedMessageServer } from '../BaseProvider';

function template(id: string): MJTemplateEntityExtended {
  return {
    ID: id,
    GetHighestPriorityContent: (type?: string) => ({ ID: `${id}-${type ?? 'any'}`, Type: type, TemplateText: 'x' }),
  } as unknown as MJTemplateEntityExtended;
}

describe('ProcessedMessageServer renders message templates as the caller', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes the caller to every template render', async () => {
    const user = { ID: 'sender' } as UserInfo;
    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue(undefined);
    const render = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate').mockResolvedValue({ Success: true, Output: 'ok', Message: '', ElapsedTimeInMS: 0 } as never);
    const message = new ProcessedMessageServer();
    message.BodyTemplate = template('body');
    message.HTMLBodyTemplate = template('html');
    message.SubjectTemplate = template('subject');

    const result = await message.Process(false, user);

    expect(result.Success).toBe(true);
    expect(render).toHaveBeenCalledTimes(3);
    for (const call of render.mock.calls) {
      expect(call[5]).toEqual({ ContextUser: user });
    }
  });
});
