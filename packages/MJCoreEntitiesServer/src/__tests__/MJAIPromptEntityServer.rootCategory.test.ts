/**
 * Unit tests for `MJAIPromptEntityServer.createRootTemplateCategory()`: the root Template
 * Category is recorded only after its save has finished and succeeded. A failed save
 * throws and leaves `RootTemplateCategoryID` unset.
 *
 * The generated base (`MJAIPromptEntityExtended`) is mocked to a minimal stub that exposes
 * `ProviderToUse` and `ContextCurrentUser`. The provider hands out a Template Category stub
 * whose `Save()` result each test controls.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

vi.mock('../custom/template-extraction', () => ({ RunTemplateExtractionPipeline: vi.fn() }));

vi.mock('@memberjunction/ai-core-plus', () => {
    class MockMJAIPromptEntityExtended {
        public ProviderToUse: unknown = undefined;
        public ContextCurrentUser: { ID: string } | undefined = undefined;
    }
    return { MJAIPromptEntityExtended: MockMJAIPromptEntityExtended };
});

import { MJAIPromptEntityServer } from '../custom/MJAIPromptEntityServer.server';

/** Template Category stand-in; `Save` is replaced per test. */
class FakeTemplateCategory {
    public ID = 'root-cat-1';
    public Name = '';
    public Description = '';
    public UserID = '';
    public NewRecord(): void { /* no-op */ }
    public Save: () => Promise<boolean> = () => Promise.resolve(true);
}

/** Exposes the protected method under test. */
class TestablePromptServer extends MJAIPromptEntityServer {
    public CreateRoot(name: string): Promise<string> {
        return this.createRootTemplateCategory(name);
    }
}

function makePrompt(category: FakeTemplateCategory): TestablePromptServer {
    const prompt = new TestablePromptServer() as TestablePromptServer & {
        ProviderToUse: { GetEntityObject: () => Promise<FakeTemplateCategory> };
        ContextCurrentUser: { ID: string };
    };
    prompt.ProviderToUse = { GetEntityObject: () => Promise.resolve(category) };
    prompt.ContextCurrentUser = { ID: 'user-1' };
    return prompt;
}

describe('MJAIPromptEntityServer.createRootTemplateCategory', () => {
    beforeEach(() => {
        MJAIPromptEntityServer.RootTemplateCategoryID = null;
    });

    it('throws and records nothing when the category save fails', async () => {
        const category = new FakeTemplateCategory();
        category.Save = () => Promise.resolve(false);
        const prompt = makePrompt(category);

        await expect(prompt.CreateRoot('AI Prompts')).rejects.toThrow(/Failed to create root template category/);
        expect(MJAIPromptEntityServer.RootTemplateCategoryID).toBeNull();
    });

    it('records the category ID only after the save has finished', async () => {
        const category = new FakeTemplateCategory();
        let finishSave: (ok: boolean) => void = () => undefined;
        category.Save = () => new Promise<boolean>(resolve => { finishSave = resolve; });
        const prompt = makePrompt(category);

        const pending = prompt.CreateRoot('AI Prompts');
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        expect(MJAIPromptEntityServer.RootTemplateCategoryID).toBeNull();

        finishSave(true);
        await expect(pending).resolves.toBe('root-cat-1');
        expect(MJAIPromptEntityServer.RootTemplateCategoryID).toBe('root-cat-1');
    });
});
