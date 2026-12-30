import { UserInfo } from "@memberjunction/core";
import { MJGlobal, RegisterClass } from "@memberjunction/global";
import { ExtensionArgument, Lexer, Nodes, NunjucksCallback, Parser, TemplateExtensionBase } from "./TemplateExtensionBase.js";
import { GetTemplateRunRefusal } from "../operations/TemplateRunAuthorization.js";
import { CurrentRenderScope } from "../TemplateRenderUser.js";
import { AIEngine } from "@memberjunction/aiengine";
import { BaseLLM, GetAIAPIKey } from "@memberjunction/ai";
import { MJAIModelEntityExtended } from "@memberjunction/ai-core-plus";

type PromptBody = (callback?: NunjucksCallback) => string;

/**
 * This class is an extension for the Nunjucks template engine that allows for the use of an AI prompt in a template.
 */
@RegisterClass(TemplateExtensionBase, 'AIPrompt')
export class AIPromptExtension extends TemplateExtensionBase {

    AllowFormattingText: string = "Do not use markdown, HTML, or any other special formatting.";

    constructor(contextUser: UserInfo) {
        super(contextUser);
        this.Tags = ['AIPrompt'];
    }

    public parse(parser: Parser, nodes: Nodes, lexer: Lexer): object {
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
            const refusal = GetTemplateRunRefusal(user, principal.Provider);
            if (refusal) throw new Error(refusal);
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
                throw new Error(`Unknown AIPrompt argument: ${key}`);
            }
        }
        return config;
    }

    private async runPrompt(prompt: string, config: AIPromptConfig, contextUser: UserInfo): Promise<string> {
        await AIEngine.Instance.Config(false, contextUser);
        let model: MJAIModelEntityExtended | null = null;
        if (config.AIModel) {
            model = AIEngine.Instance.Models.find(m =>
                m.Name.toLowerCase() === config.AIModel!.toLowerCase() ||
                m.APIName?.toLowerCase() === config.AIModel!.toLowerCase()
            ) ?? null;
            if (!model) {
                throw new Error(`AI model '${config.AIModel}' not found.`);
            }
        } else {
            model = await AIEngine.Instance.GetHighestPowerModel('Groq', 'llm', contextUser);
            if (!model) {
                throw new Error("No AI model found for the vendor 'Groq' and type 'llm'.");
            }
        }
        const llm = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, model.DriverClass, GetAIAPIKey(model.DriverClass));
        if (!llm) {
            throw new Error(`Failed to instantiate LLM driver '${model.DriverClass}'.`);
        }
        const llmResult = await llm.ChatCompletion({
            messages: [
                {
                    role: 'system',
                    content: `Background: The output from this will be DIRECTLY inserted into a messaging template going to a recipient. For this reason whenever you are prompted to provide a result, do not preface it with any text, just provide the result itself. ${config.AllowFormatting ? '' : this.AllowFormattingText} Assume that the text you are generating will go directly into a message. <IMPORTANT>ONLY PROVIDE THE RESPONSE REQUESTED FOR THE MESSAGE - **** DO NOT ADD ANYTHING ELSE ****</IMPORTANT>`,
                },
                {
                    role: 'user',
                    content: prompt,
                }
            ],
            model: model.APINameOrName
        });
        if (!llmResult?.success) {
            throw new Error(llmResult?.errorMessage || 'AI prompt execution failed');
        }
        const response = llmResult.data?.choices?.[0]?.message?.content ?? '';
        return response.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }

    protected get DefaultAIVendorName(): string {
        return 'OpenAI';
    }

    protected async GetAIModel(vendorName: string, contextUser: UserInfo): Promise<MJAIModelEntityExtended> {
        await AIEngine.Instance.Config(false, contextUser);
        const models = AIEngine.Instance.Models.filter(m =>
            m.AIModelType.trim().toLowerCase() === 'llm' &&
            m.Vendor.trim().toLowerCase() === vendorName.trim().toLowerCase()
        );
        models.sort((a, b) => b.PowerRank - a.PowerRank);
        return models[0];
    }
}

export type AIPromptConfig = {
    AIModel?: string;
    AllowFormatting?: boolean;
};
