import type { UserInfo } from "@memberjunction/core";
import { CurrentTemplateRenderUser, IsInsideTemplateRender, CurrentRenderScope, RejectRender } from '../TemplateRenderUser.js';
import { TemplateRenderBudget } from '../TemplateRenderPolicy.js';

export interface Parser {
    nextToken(): { value: string };
    parseSignature(parenthesized: null, noParens: boolean): object;
    advanceAfterBlockEnd(name?: string): void;
    parseUntilBlocks(...names: string[]): object;
    skipSymbol(name: string): boolean;
    skip(token: string): void;
}
export interface Nodes {
    CallExtensionAsync: new (extension: object, method: string, args: object, bodies?: object[]) => object;
}
export interface Lexer { TOKEN_BLOCK_END: string }
export type NunjucksCallback = (err: Error | null, result?: string) => void;
export type ExtensionArgument = string | number | boolean | object | null | undefined;

/**
 * Used for extending the functionality of the template engine (Nunjucks). Sub-class this class to create a new template extension.
 */
export abstract class TemplateExtensionBase {
    /** Deliver one terminal callback, even if the work outlives the render. */
    protected Settle(callback: NunjucksCallback, work: (budget: TemplateRenderBudget) => Promise<string>): void {
        const inherited = CurrentRenderScope()?.Budget;
        const budget = inherited ?? new TemplateRenderBudget();
        // Use separate handlers so a throwing continuation cannot cause a second callback.
        void budget.WithinDeadline(() => work(budget)).then(
            value => callback(null, value),
            error => callback(error instanceof Error ? error : new Error(String(error))),
        ).catch(error => RejectRender(error instanceof Error ? error : new Error(String(error))))
            .finally(() => { if (!inherited) budget.Close(); });
    }

    protected Keywords(value: ExtensionArgument): Map<string, ExtensionArgument> {
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
            throw new Error('Expected keyword arguments');
        }
        const result = new Map<string, ExtensionArgument>();
        for (const [key, item] of Object.entries(value)) {
            if (key === '__keywords' && item === true) continue;
            const name = key.toLowerCase().replace(/\s+/g, '');
            if (result.has(name)) throw new Error('Duplicate keyword argument');
            result.set(name, item);
        }
        return result;
    }

    /** Tag names registered with Nunjucks (kept as a field for 5.x subclass compatibility). */
    public tags: string[] = [];

    /** Alias for {@link tags}. */
    public get Tags(): string[] {
        return this.tags;
    }
    public set Tags(value: string[]) {
        this.tags = value;
    }

    /**
     * The user this extension acts for: the user of the render in progress. An extension instance is
     * shared by every render in the process, so it must read this at run time and never cache it.
     * Inside a render that has no user it is undefined; it never falls back to the user the instance
     * was constructed with, which is whichever caller first configured the engine. Outside a render
     * it returns the constructed user.
     */
    public get ContextUser(): UserInfo | undefined {
        return IsInsideTemplateRender() ? CurrentTemplateRenderUser() : this._contextUser;
    }
    private _contextUser: UserInfo;

    /**
     * @param contextUser fallback for {@link ContextUser} outside a render. The engine builds its
     *   extensions once, with whichever user configured it first, so a render never relies on this.
     */
    constructor(contextUser: UserInfo) {
        this._contextUser = contextUser;
    }

    /**
     * Required, must implement this method to parse the template and return the results of a call to nodes.CallExtensionAsync()
     * @param parser 
     * @param nodes 
     * @param lexer 
     */
    public abstract parse(parser: Parser, nodes: Nodes, lexer: Lexer): object;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to
    /**
     * Required, must implement this method to run the extension.
     * 
     * **IMPORTANT**: The actual signature of this method depends on what you pass to 
     * `nodes.CallExtensionAsync()` in your `parse()` method. The parameters listed here
     * are just placeholders - your actual implementation will have different parameters.
     * 
     * **Common Patterns:**
     * - `CallExtensionAsync(this, 'run', params)` → `run(context, body, callBack)`
     * - `CallExtensionAsync(this, 'run', params, [body])` → `run(context, params, body, callBack)`
     * - `CallExtensionAsync(this, 'run', params, [body, error])` → `run(context, params, body, error, callBack)`
     * 
     * @param context - Always the first parameter: Nunjucks rendering context
     * @param callBack - Always the last parameter: Async callback for results/errors
     * @param ...rest - Middle parameters determined by CallExtensionAsync array argument
     * 
     * @see README.md in this directory for detailed documentation on parameter mapping
     */
    public abstract run(context: object, ...args: never[]): void;  // case-violation-ok-legacy-back-compat: abstract member — there is nothing for a stub to delegate to
}