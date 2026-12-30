import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTemplateEntityExtended, MJTemplateContentEntity } from '@memberjunction/core-entities';
import type { TemplateRenderLimits } from '@memberjunction/templates-base-types';
import { UUIDsEqual } from '@memberjunction/global';

export interface TemplateRenderPrincipal {
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
}

export interface TemplateRenderScope {
    readonly Principal?: TemplateRenderPrincipal;
    readonly Ancestors: readonly string[];
    readonly Budget: TemplateRenderBudget;
    readonly ContentType?: string;
}

const ceilings: TemplateRenderLimits = {
    MaxDepth: 16, // Bound recursive expansion while allowing nested layout fragments.
    MaxEmbeds: 128, // Limit total fan-out across sibling fragments.
    MaxPromptCalls: 8, // Bound paid requests from one render.
    MaxOutputBytes: 8 * 1024 * 1024, // Allow large documents while bounding cumulative UTF-8 output.
    TimeoutMs: 120_000, // Allow model latency but release stalled renders after two minutes.
};

function limit(value: number | undefined, ceiling: number): number {
    if (value === undefined) return ceiling;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid render limit');
    return Math.min(value, ceiling);
}

export class TemplateRenderBudget {
    private readonly deadline: number;
    private embeds: number;
    private prompts: number;
    private bytes: number;
    private readonly depth: number;
    private closed = false;

    constructor(options: Partial<TemplateRenderLimits> = {}) {
        this.deadline = performance.now() + limit(options.TimeoutMs, ceilings.TimeoutMs);
        this.embeds = limit(options.MaxEmbeds, ceilings.MaxEmbeds);
        this.prompts = limit(options.MaxPromptCalls, ceilings.MaxPromptCalls);
        this.bytes = limit(options.MaxOutputBytes, ceilings.MaxOutputBytes);
        this.depth = limit(options.MaxDepth, ceilings.MaxDepth);
    }

    public ReserveEmbed(templateID: string, ancestors: readonly string[] = []): void {
        this.ThrowIfExpired();
        if (!templateID?.trim()) throw new Error('Missing template ID');
        if (ancestors.some(id => UUIDsEqual(id, templateID))) throw new Error('Cycle detected in template embedding');
        if (ancestors.length >= this.depth) throw new Error('Template depth exceeded');
        if (--this.embeds < 0) throw new Error('Template embed limit exceeded');
    }

    public ReservePrompt(): void {
        this.ThrowIfExpired();
        if (--this.prompts < 0) throw new Error('Template prompt limit exceeded');
    }

    public AccountOutput(value: string): void {
        this.ThrowIfExpired();
        this.bytes -= Buffer.byteLength(value, 'utf8');
        if (this.bytes < 0) throw new Error('Template output limit exceeded');
    }

    public Close(): void {
        this.closed = true;
    }

    public ThrowIfExpired(): void {
        if (this.closed || performance.now() >= this.deadline) throw new Error('Template deadline expired');
    }

    public async WithinDeadline<T>(work: () => Promise<T>): Promise<T> {
        this.ThrowIfExpired();
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Template deadline expired')), Math.ceil(this.deadline - performance.now()));
        });
        try {
            const result = await Promise.race([work(), timeout]);
            this.ThrowIfExpired();
            return result;
        } finally {
            clearTimeout(timer!);
        }
    }
}

/** Smaller priority numbers win, matching the entity helper without sorting shared content. */
export function SelectActiveContent(template: MJTemplateEntityExtended, type?: string): MJTemplateContentEntity | undefined {
    if (template.IsActive === false) return undefined;
    return template.Content.filter(row => row.IsActive !== false && row.TemplateText &&
        (!type || row.Type.trim().toLowerCase() === type.trim().toLowerCase()))
        .sort((a, b) => a.Priority - b.Priority)[0];
}
