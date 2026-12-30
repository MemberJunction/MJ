import { RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ExtensionArgument, Nodes, NunjucksCallback, Parser, TemplateExtensionBase } from './TemplateExtensionBase.js';
import { TemplateEngineServer } from '../TemplateEngine.js';
import { CurrentRenderScope } from '../TemplateRenderUser.js';
import { SelectActiveContent } from '../TemplateRenderPolicy.js';
import { GetTemplateRunRefusal } from '../operations/TemplateRunAuthorization.js';

export type TemplateEmbedConfig = {
    type?: string;
    data?: object;
};

interface EmbedContext {
    ctx: object;
    env?: { opts?: { autoescape?: boolean } };
}

@RegisterClass(TemplateExtensionBase, 'TemplateEmbed')
export class TemplateEmbedExtension extends TemplateExtensionBase {
    // The child renders with the parent's escape policy. Never escape that output twice.
    // case-violation-ok-legacy-back-compat: The extension compiler reads this property by its exact name.
    public get autoescape(): boolean { return false; }

    constructor(contextUser: UserInfo) {
        super(contextUser);
        this.Tags = ['template'];
    }

    public parse(parser: Parser, nodes: Nodes): object {
        const token = parser.nextToken();
        const params = parser.parseSignature(null, true);
        parser.advanceAfterBlockEnd(token.value);
        return new nodes.CallExtensionAsync(this, 'run', params);
    }

    public run(context: EmbedContext, ...args: ExtensionArgument[]): void {
        const callback = args.pop();
        if (typeof callback !== 'function') throw new Error('Missing template callback');
        this.Settle(callback as NunjucksCallback, async budget => {
            const scope = CurrentRenderScope();
            const principal = scope?.Principal;
            if (!principal?.User.ID?.trim()) throw new Error('Template embedding requires a render principal');
            const refusal = GetTemplateRunRefusal(principal.User, principal.Provider);
            if (refusal) throw new Error(refusal);
            const [name, keywords] = args;
            if (typeof name !== 'string' || !name.trim() || args.length > 2) throw new Error('Invalid template name or arguments');
            const config = this.parseOptions(args.length === 2 ? keywords : {});
            const engine = TemplateEngineServer.Instance;
            const template = await engine.ResolveTemplate({ Name: name.trim() }, principal.User, principal.Provider);
            if (!template?.ID?.trim() || !template.IsActive) throw new Error('Template unavailable');
            const view = RunView.FromMetadataProvider(principal.Provider);
            if (typeof view.ProviderToUse.RunView !== 'function') throw new Error('Template unavailable');
            const visible = await view.RunView<{ ID: string }>({
                EntityName: 'MJ: Templates', Fields: ['ID'], ResultType: 'simple', BypassCache: true,
                ExtraFilter: `ID = '${EscapeSQLString(template.ID)}'`,
            }, principal.User);
            if (!visible.Success || !visible.Results.some(row => UUIDsEqual(row.ID, template.ID))) {
                throw new Error('Template unavailable');
            }
            const content = SelectActiveContent(template, config.type ?? scope.ContentType)
                ?? (!config.type ? SelectActiveContent(template) : undefined);
            if (!content) throw new Error('No active template content available');
            budget.ThrowIfExpired();
            const result = await engine.RenderTemplate(template, content, { ...context.ctx, ...config.data }, true, true, {
                autoescape: context.env?.opts?.autoescape !== false,
                ContextUser: principal.User,
                Provider: principal.Provider,
            });
            if (!result.Success) throw new Error(result.Message || 'Embedded template failed');
            return result.Output;
        });
    }

    private parseOptions(options: ExtensionArgument): TemplateEmbedConfig {
        const config: TemplateEmbedConfig = {};
        for (const [key, value] of this.Keywords(options)) {
            if (key === 'type' && typeof value === 'string' && value.trim()) {
                config.type = value.trim();
            } else if (key === 'data' && value && typeof value === 'object' && !Array.isArray(value) &&
                       [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
                config.data = value;
            } else {
                throw new Error('Invalid template keyword argument');
            }
        }
        return config;
    }
}
