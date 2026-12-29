import { vi } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { ClassFactory, MJGlobal } from '@memberjunction/global';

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
    // Bind the class's own method, not the instance property: after an earlier stub that property is
    // the spy itself, and delegating to it would recurse forever on the first non-LLM class.
    const realCreateInstance = ClassFactory.prototype.CreateInstance.bind(factory);
    vi.spyOn(factory, 'CreateInstance').mockImplementation((baseClass, key, ...args) =>
        baseClass === BaseLLM ? (llm as never) : realCreateInstance(baseClass, key, ...args)
    );
}
