import { vi } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';

/**
 * Makes the class factory hand out `llm` whenever the runner asks for an LLM driver, and resolve
 * every other class normally.
 *
 * Stub only `BaseLLM`. The runner resolves other classes through the same factory (for example
 * `WellKnownUserSource`, which writes prompt runs as the system user, MJ#7634), and a blanket
 * `CreateInstance` stub silently turns those into the fake LLM.
 */
export function StubLLMCreation(llm: object): void {
    const factory = MJGlobal.Instance.ClassFactory;
    const realCreateInstance = factory.CreateInstance.bind(factory);
    vi.spyOn(factory, 'CreateInstance').mockImplementation((baseClass, key, ...args) =>
        baseClass === BaseLLM ? (llm as never) : realCreateInstance(baseClass, key, ...args)
    );
}
