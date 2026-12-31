import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { FsomeClient, type FsomeRecord, type FsomeTable } from './FsomeClient';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

/** Shared plumbing: read inputs, resolve the key, and turn failures into results. */
export abstract class FsomeBaseAction extends BaseAction {
    /** The value of an input parameter, matched without regard to case. */
    protected Input(params: RunActionParams, name: string): unknown {
        return params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;
    }

    /** A trimmed text input, or null when it is absent or empty. */
    protected Text(params: RunActionParams, name: string): string | null {
        const value = this.Input(params, name);
        return typeof value === 'string' && value.trim() ? value.trim() : null;
    }

    protected Output(params: RunActionParams, values: FsomeRecord): void {
        for (const [Name, Value] of Object.entries(values)) {
            const existing = params.Params.find((p) => p.Name === Name && p.Type === 'Output');
            if (existing) existing.Value = Value;
            else params.Params.push({ Name, Type: 'Output', Value });
        }
    }

    protected Invalid(message: string): ActionResultSimple {
        return { Success: false, Message: message, ResultCode: 'VALIDATION_ERROR' };
    }

    /** Run `work` with a client, or answer why it could not run. */
    protected async WithClient(work: (client: FsomeClient) => Promise<ActionResultSimple>): Promise<ActionResultSimple> {
        const apiKey = process.env.FSOME_API_KEY?.trim();
        if (!apiKey) {
            return { Success: false, Message: 'Set the FSOME_API_KEY environment variable.', ResultCode: 'CREDENTIALS_NOT_FOUND' };
        }
        try {
            return await work(new FsomeClient(apiKey));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`${this.constructor.name}: ${message}`);
            return { Success: false, Message: message, ResultCode: 'ERROR' };
        }
    }
}

export abstract class FsomeSearchAction extends FsomeBaseAction {
    protected abstract get Table(): FsomeTable;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const filters = this.parseFilters(this.Input(params, 'Filters'));
        if (!filters) {
            return this.Invalid('Filters must be a JSON object with at least one filter.');
        }
        const rawLimit = this.Input(params, 'Limit');
        const limit = rawLimit === undefined || rawLimit === null || rawLimit === '' ? DEFAULT_LIMIT : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
            return this.Invalid(`Limit must be a whole number from 1 to ${MAX_LIMIT}.`);
        }
        return this.WithClient(async (client) => {
            const page = await client.Search(this.Table, filters, limit, this.Text(params, 'Cursor'));
            this.Output(params, { ...page });
            return {
                Success: true,
                Message: `Found ${page.Results.length} records${page.HasMore ? ', and there are more' : ''}.`,
                ResultCode: 'SUCCESS',
                Params: params.Params,
            };
        });
    }

    /** The filters as an object, or null when there are none: an empty search would spend credits on anything. */
    private parseFilters(raw: unknown): FsomeRecord | null {
        let value = raw;
        if (typeof raw === 'string') {
            try {
                value = JSON.parse(raw);
            } catch {
                return null;
            }
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
        const filters = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined && v !== ''));
        return Object.keys(filters).length > 0 ? filters : null;
    }
}

@RegisterClass(BaseAction, 'FsomeSearchContactsAction')
export class FsomeSearchContactsAction extends FsomeSearchAction {
    protected get Table(): FsomeTable {
        return 'contacts';
    }
}

@RegisterClass(BaseAction, 'FsomeSearchCompaniesAction')
export class FsomeSearchCompaniesAction extends FsomeSearchAction {
    protected get Table(): FsomeTable {
        return 'companies';
    }
}

@RegisterClass(BaseAction, 'FsomeSearchFundingRoundsAction')
export class FsomeSearchFundingRoundsAction extends FsomeSearchAction {
    protected get Table(): FsomeTable {
        return 'funding_rounds';
    }
}

export abstract class FsomeEnrichAction extends FsomeBaseAction {
    /** Look `match` up and answer with it under `outputName`. */
    protected Enrich(
        params: RunActionParams,
        table: 'contacts' | 'companies',
        match: FsomeRecord,
        outputName: string,
    ): Promise<ActionResultSimple> {
        return this.WithClient(async (client) => {
            const record = await client.Enrich(table, match);
            this.Output(params, { Found: record !== null, [outputName]: record });
            return {
                Success: true,
                Message: record ? `${outputName} found.` : `No ${outputName.toLowerCase()} matches.`,
                ResultCode: record ? 'SUCCESS' : 'NOT_FOUND',
                Params: params.Params,
            };
        });
    }
}

@RegisterClass(BaseAction, 'FsomeEnrichContactAction')
export class FsomeEnrichContactAction extends FsomeEnrichAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const email = this.Text(params, 'Email');
        const linkedin = this.Text(params, 'LinkedInURL');
        const name = this.Text(params, 'Name');
        const domain = this.Text(params, 'Domain');
        if (email) return this.Enrich(params, 'contacts', { email }, 'Contact');
        if (linkedin) return this.Enrich(params, 'contacts', { linkedin_url: linkedin }, 'Contact');
        if (name && domain) return this.Enrich(params, 'contacts', { name, domain }, 'Contact');
        return this.Invalid('Give an Email, a LinkedInURL, or a Name together with a Domain.');
    }
}

@RegisterClass(BaseAction, 'FsomeEnrichCompanyAction')
export class FsomeEnrichCompanyAction extends FsomeEnrichAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const domain = this.Text(params, 'Domain');
        const linkedin = this.Text(params, 'LinkedInURL');
        if (domain) return this.Enrich(params, 'companies', { domain }, 'Company');
        if (linkedin) return this.Enrich(params, 'companies', { linkedin_url: linkedin }, 'Company');
        return this.Invalid('Give a Domain or a LinkedInURL.');
    }
}
