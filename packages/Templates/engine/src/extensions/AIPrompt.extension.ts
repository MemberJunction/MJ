import nunjucks from "nunjucks";
import { type IMetadataProvider, UserInfo } from "@memberjunction/core";
import { MJGlobal, RegisterClass } from "@memberjunction/global";
import { NunjucksCallback, TemplateExtensionBase, Parser, Nodes, Lexer, ExtensionArgument } from "./TemplateExtensionBase.js";
import { CurrentRenderScope } from '../TemplateRenderUser.js';
import { HardenNunjucksRuntime } from '../NunjucksSandbox.js';
import { AIEngine } from "@memberjunction/aiengine";
import { BaseLLM, GetAIAPIKey } from "@memberjunction/ai";
import { MJAIModelEntityExtended } from "@memberjunction/ai-core-plus";

// Ensure nunjucks compile and runtime guards are active before creating the inline wrapper env.
HardenNunjucksRuntime();

/** Usage reservation request issued before executing an inline `{% AIPrompt %}` LLM call. */
export interface TemplatePromptUsageRequest {
    readonly Kind: 'TemplatePrompt';
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly ModelID?: string;
    readonly InputBytes?: number;
}

/** Settlement receipt passed to a {@link TemplatePromptUsageReservation} after the LLM call completes. */
export interface TemplatePromptUsageReceipt {
    readonly CostUsd?: number;
    readonly TokensUsed?: number;
    readonly DurationMs?: number;
    readonly UnpricedUnits?: number;
}

export interface TemplatePromptUsageReservation {
    Complete(receipt?: TemplatePromptUsageReceipt): Promise<void>;
    Release(): Promise<void>;
}

export interface TemplatePromptUsagePolicy {
    Reserve(request: TemplatePromptUsageRequest): Promise<TemplatePromptUsageReservation>;
}

let templatePromptUsagePolicy: TemplatePromptUsagePolicy | null = null;

/** Installs the host prompt usage policy for inline `{% AIPrompt %}` template tags. */
export function SetTemplatePromptUsagePolicy(policy: TemplatePromptUsagePolicy | null | undefined): void {
    templatePromptUsagePolicy = policy ?? null;
}

/** Returns the installed template prompt usage policy, if any. */
export function GetTemplatePromptUsagePolicy(): TemplatePromptUsagePolicy | null {
    return templatePromptUsagePolicy;
}

/** Seeded `MJ: AI Prompts` name for the inline `{% AIPrompt %}` system wrapper. */
export const INLINE_AI_PROMPT_WRAPPER_PROMPT_NAME = 'Template Engine - Inline AIPrompt System Wrapper';

const inlinePromptTemplateEnv = new nunjucks.Environment(null, {
    autoescape: false,
    throwOnUndefined: false,
});
type PromptBody = (callback?: NunjucksCallback) => string;

/**
 * This class is an extension for the Nunjucks template engine that allows for the use of an AI prompt in a template.
 */
@RegisterClass(TemplateExtensionBase, 'AIPrompt')
export class AIPromptExtension extends TemplateExtensionBase {

    AllowFormattingText: string = "Do not use markdown, HTML, or any other special formatting."

    constructor(contextUser: UserInfo) {
        super(contextUser);
        this.tags = ['AIPrompt'];
    }
    
    public parse(parser: Parser, nodes: Nodes, lexer: Lexer) {
        const token = parser.nextToken();
        const params = parser.parseSignature(null, true);
        parser.advanceAfterBlockEnd(token.value);
        const body = parser.parseUntilBlocks('error', 'endAIPrompt');
        if (parser.skipSymbol('error')) {
            parser.skip(lexer.TOKEN_BLOCK_END);
            parser.parseUntilBlocks('endAIPrompt');
        }
        parser.advanceAfterBlockEnd();
        return new nodes.CallExtensionAsync(this, 'run', params, [body]);
    }

    public run(_context: object, ...args: ExtensionArgument[]): void {
        const callback = args.pop();
        if (typeof callback !== 'function') throw new Error('Missing prompt callback');
        const principal = CurrentRenderScope()?.Principal;
        const user = principal?.User;
        if (!user?.ID?.trim()) {
            callback(new Error(AIPromptExtension.NoRenderUserMessage));
            return;
        }
        this.Settle(callback as NunjucksCallback, async budget => {
            const body = args.pop();
            if (typeof body !== 'function' || args.length > 1) throw new Error('Invalid prompt arguments');
            const config = this.ParseConfig(args.length ? args[0] : {});
            budget.ReservePrompt();
            const prompt = await this.readBody(body as PromptBody);
            if (typeof prompt !== 'string') throw new Error('Invalid prompt body');
            budget.ThrowIfExpired();
            const response = await this.runPrompt(prompt, config, user);
            budget.AccountOutput(response);
            return response;
        });
    }

    private readBody(body: PromptBody): Promise<string> {
        if (!body.length) return Promise.resolve(body());
        return new Promise((resolve, reject) => body((error, result) => {
            if (error) reject(error);
            else resolve(result ?? '');
        }));
    }

    /** Why an `{% AIPrompt %}` tag fails in a render that has no user. */
    public static readonly NoRenderUserMessage =
        'The AIPrompt template tag needs the user the render runs as, and this render has no user. ' +
        'Pass ContextUser in the render options.';

    /** Maps the tag's parameters onto an {@link AIPromptConfig}, matching names case- and space-insensitively. */
    protected ParseConfig(params: ExtensionArgument): AIPromptConfig {
        const config: AIPromptConfig = {};
        for (const [key, value] of this.Keywords(params)) {
            if (key === 'aimodel') {
                if (typeof value !== 'string' || !value.trim()) {
                    throw new Error('AIModel must be a string naming a model, received ' + typeof value);
                }
                config.AIModel = value.trim();
            } else if (key === 'allowformatting') {
                const flag = typeof value === 'string' ? value.trim().toLowerCase() : value;
                if (flag === true || flag === 'true' || flag === 'yes') config.AllowFormatting = true;
                else if (flag === false || flag === 'false' || flag === 'no') config.AllowFormatting = false;
                else throw new Error('Invalid AllowFormatting argument');
            } else {
                throw new Error('Unsupported prompt argument');
            }
        }
        return config;
    }

    /**
     * Resolves the system instruction wrapper from `MJ: AI Prompts` cache when available,
     * falling back to the built-in wrapper for DB-less tests or un-synced deployments.
     */
    protected resolveSystemWrapperPrompt(allowFormatting: boolean): string {
        try {
            const wanted = INLINE_AI_PROMPT_WRAPPER_PROMPT_NAME.toLowerCase();
            const row = (AIEngine.Instance.Prompts ?? []).find(
                (p) => p.Name?.trim().toLowerCase() === wanted && p.Status === 'Active',
            );
            if (row?.TemplateText?.trim()) {
                return inlinePromptTemplateEnv.renderString(row.TemplateText, {
                    allowFormatting,
                    allowFormattingText: this.AllowFormattingText,
                });
            }
        } catch {
            // Fall back cleanly when AIEngine metadata is unavailable.
        }
        return `Background: The output from this will be DIRECTLY inserted into a messaging template going to a recipient. For this reason whenever
                                          you are prompted to provide a result, do not preface it with any text, just provide the result itself. ${allowFormatting ? "" : this.AllowFormattingText }  Assume that the text you are generating will go directly into a message.
                              <IMPORTANT>ONLY PROVIDE THE RESPONSE REQUESTED FOR THE MESSAGE - **** DO NOT ADD ANYTHING ELSE ****</IMPORTANT>`;
    }

    /**
     * Runs the prompt as `contextUser` and returns the model's reply. Rejects when the AI engine cannot be
     * configured, no model is found, or the model call does not succeed.
     */
    protected async runPrompt(prompt: string, config: AIPromptConfig, contextUser: UserInfo): Promise<string> {
        const scope = CurrentRenderScope();
        await AIEngine.Instance.Config(false, contextUser, scope?.Principal?.Provider);
        scope?.Budget.ThrowIfExpired();
        const model = await this.resolveModel(config, contextUser);
        scope?.Budget.ThrowIfExpired();
        const systemWrapper = this.resolveSystemWrapperPrompt(Boolean(config.AllowFormatting));
        const inputBytes = Buffer.byteLength(systemWrapper, 'utf8') + Buffer.byteLength(prompt, 'utf8');
        const usagePolicy = GetTemplatePromptUsagePolicy();
        const reservation = usagePolicy && scope?.Principal?.Provider
            ? await usagePolicy.Reserve({
                Kind: 'TemplatePrompt',
                User: contextUser,
                Provider: scope.Principal.Provider,
                ModelID: model.ID,
                InputBytes: inputBytes,
            })
            : undefined;
        const startedAt = Date.now();
        let completed = false;
        let tokensUsed = 0;
        let costUsd = 0;
        let unpricedUnits = 0;
        try {
            const { driver: llm } = await AIEngine.Instance.CreateGovernedAIDriver<BaseLLM>({
                Model: model,
                DriverClass: model.DriverClass,
                BaseClass: BaseLLM,
                Subsystem: 'Templates.AIPromptExtension',
                ContextUser: contextUser,
            });
            const llmResult = await llm.ChatCompletion({
                messages: [
                    {
                        role: 'system',
                        content: systemWrapper,
                    },
                    {
                        role: 'user',
                        content: `${prompt}`,
                    }
                ],
                model: model.APINameOrName
            });
            if (llmResult?.success || llmResult?.data?.usage) {
                completed = true;
                const usage = llmResult.data?.usage;
                tokensUsed = (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0);
                if (usage?.cost != null && usage.costCurrency?.toUpperCase() === 'USD' && Number.isFinite(usage.cost) && usage.cost >= 0) {
                    costUsd = usage.cost;
                } else {
                    unpricedUnits = 1;
                }
            }
            if (!llmResult?.success) {
                throw new Error(`AIPrompt: the model call did not succeed: ${llmResult?.errorMessage || 'the model returned no result'}`);
            }
            const response = llmResult.data.choices[0].message.content;
            return response.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
        } finally {
            if (reservation) {
                if (completed) {
                    await reservation.Complete({
                        CostUsd: costUsd,
                        TokensUsed: tokensUsed,
                        DurationMs: Date.now() - startedAt,
                        UnpricedUnits: unpricedUnits,
                    });
                } else {
                    await reservation.Release();
                }
            }
        }
    }

    /** The model the tag names, or the highest-power Groq LLM when it names none. */
    protected async resolveModel(config: AIPromptConfig, contextUser: UserInfo): Promise<MJAIModelEntityExtended> {
        if (config.AIModel) {
            const wanted = config.AIModel.toLowerCase();
            const model = AIEngine.Instance.Models.find(m => m.Name.toLowerCase() === wanted || m.APIName?.toLowerCase() === wanted);
            if (!model) {
                throw new Error(`AI model '${config.AIModel}' not found.`);
            }
            return model;
        }
        const model = await AIEngine.Instance.GetHighestPowerModel('Groq', 'llm', contextUser);
        if (!model) {
            throw new Error(`No AI model found for the vendor 'Groq' and type 'llm'.`);
        }
        return model;
    }


    /**
     * Default implementation simply returns 'OpenAI' - override this in your subclass if you are using a different AI vendor.
     * @returns 
     */
    protected get DefaultAIVendorName(): string {
        return 'OpenAI';
    }

    /**
     * Default implementation simply grabs the first AI model that matches GetAIModelName().
     * @returns 
     */
    protected async GetAIModel(vendorName: string, contextUser: UserInfo): Promise<MJAIModelEntityExtended> {
        await AIEngine.Instance.Config(false, contextUser); // most of the time this is already loaded, but just in case it isn't we will load it here
        const models = AIEngine.Instance.Models.filter(m => m.AIModelType.trim().toLowerCase() === 'llm' && 
                                                    m.Vendor.trim().toLowerCase() === vendorName.trim().toLowerCase())  
        // next, sort the models by the PowerRank field so that the highest power rank model is the first array element
        models.sort((a, b) => b.PowerRank - a.PowerRank); // highest power rank first
        return models[0];
    }
}

export type AIPromptConfig = {
    /**
     * The AI model to use for the prompt. If not provided, the extension will use the highest power model available.
     */
    AIModel?: string;
    /**
     * Whether or not to allow the AI Model to return its reponse formatted, HTML, Markdown, JSON, etc.
     * If false, the AI Model will return the response as plain text
     */
    AllowFormatting?: boolean;
};
