// The resolver module pulls in type-graphql decorators, which need the Reflect.metadata polyfill.
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DatabaseProviderBase, UserInfo } from '@memberjunction/core';
import type { EntityCommunicationParams } from '@memberjunction/entity-communications-base';

/**
 * `RunEntityCommunicationByViewID` hands the engine the authenticated caller and the request's
 * provider, runs the view's client clauses through the RunView clause screen, and only accepts a
 * view of the requested entity.
 */

const { captured } = vi.hoisted(() => ({ captured: { params: [] as EntityCommunicationParams[] } }));

// The resolver's input types declare fields without explicit GraphQL types; the test runner emits no
// decorator metadata, so the decorators are stubbed out.
vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

vi.mock('@memberjunction/entity-communications-server', () => ({
    EntityCommunicationsEngine: {
        Instance: {
            Config: vi.fn(),
            RunEntityCommunication: vi.fn(async (params: EntityCommunicationParams) => {
                captured.params.push(params);
                return { Success: true, Results: [] };
            }),
        },
    },
}));

vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: { Instance: { Config: vi.fn(), FindTemplate: vi.fn() } },
}));

import { ReportResolver } from '../resolvers/EntityCommunicationsResolver.js';
import type { AppContext } from '../types.js';
import type { RunViewByIDInput } from '../generic/RunViewResolver.js';
import type { CommunicationMessageInput } from '../resolvers/EntityCommunicationsResolver.js';

const SENDER = { ID: 'sender', Email: 'sender@example.com' } as UserInfo;

/** Saved views by ID, as the caller can load them: `view-1` is a Customers view, `view-salaries` is not. */
const VIEWS: Record<string, { ID: string; EntityID: string }> = {
    'view-1': { ID: 'view-1', EntityID: 'Customers' },
    'view-salaries': { ID: 'view-salaries', EntityID: 'Salaries' },
};

function fakeView() {
    const view = {
        ID: undefined as string | undefined,
        EntityID: undefined as string | undefined,
        async Load(id: string) {
            const found = VIEWS[id];
            if (!found) return false;
            Object.assign(view, found);
            return true;
        },
    };
    return view;
}

/** Entity metadata the clause screen reads: one entity the sender can read, one it cannot. */
function fakeProvider(): DatabaseProviderBase {
    const entity = (name: string, view: string, canRead: boolean) => ({
        ID: name,
        Name: name,
        SchemaName: '__mj',
        BaseView: view,
        BaseTable: view.replace(/^vw/, ''),
        Fields: [{ Name: 'ID', NeedsQuotes: true }, { Name: 'Email', NeedsQuotes: true }],
        GetUserPermisions: () => ({ CanRead: canRead }),
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
    });
    return {
        Entities: [entity('Customers', 'vwCustomers', true), entity('Salaries', 'vwSalaries', false), entity('MJ: Record Changes', 'vwRecordChanges', true)],
        GetEntityObject: async () => fakeView(),
    } as unknown as DatabaseProviderBase;
}

const PROVIDER = fakeProvider();

function context(): AppContext {
    return {
        userPayload: { email: SENDER.Email, userRecord: SENDER },
        providers: [{ provider: PROVIDER, type: 'Read-Write' }],
    } as unknown as AppContext;
}

function run(extraFilter?: string, viewID: string | undefined = 'view-1', entityID = 'Customers') {
    const viewInput = { ViewID: viewID, ExtraFilter: extraFilter } as RunViewByIDInput;
    const message = { MessageType: {}, From: 'a@example.com', To: '' } as unknown as CommunicationMessageInput;
    return new ReportResolver().RunEntityCommunicationByViewID(entityID, viewInput, 'SendGrid', 'Email', message, true, true, context());
}

describe('RunEntityCommunicationByViewID: acting user', () => {
    beforeEach(() => {
        captured.params = [];
    });

    it('runs a view of the requested entity and returns the engine result', async () => {
        const result = await run();
        expect(result.Success).toBe(true);
        expect(captured.params).toHaveLength(1);
        expect(captured.params[0].EntityID).toBe('Customers');
        expect(captured.params[0].RunViewParams.ViewID).toBe('view-1');
    });

    it('passes the authenticated caller and the request provider to the engine', async () => {
        await run();
        expect(captured.params[0].ContextUser).toBe(SENDER);
        expect(captured.params[0].Provider).toBe(PROVIDER);
    });

    it('accepts a request without a view ID', async () => {
        const result = await run(undefined, undefined);
        expect(result.Success).toBe(true);
        expect(captured.params).toHaveLength(1);
    });
});

describe('RunEntityCommunicationByViewID: client clause screen', () => {
    beforeEach(() => {
        captured.params = [];
    });

    it('applies the RunView clause screen to ExtraFilter before the engine runs', async () => {
        const result = await run('ID IN (SELECT ID FROM __mj.vwSalaries)');
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/ExtraFilter/);
        expect(captured.params).toHaveLength(0);
    });

    it('refuses a filter on the change history columns of MJ: Record Changes before the engine runs', async () => {
        const result = await run("ChangesJSON LIKE '%a%'", undefined, 'MJ: Record Changes');
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(captured.params).toHaveLength(0);
    });

    it('refuses an ExtraFilter with more than one statement', async () => {
        const result = await run('1=1; SELECT 1');
        expect(result.Success).toBe(false);
        expect(captured.params).toHaveLength(0);
    });
});

describe('RunEntityCommunicationByViewID: view must match the entity', () => {
    beforeEach(() => {
        captured.params = [];
    });

    it('refuses a view of a different entity before the engine runs', async () => {
        const result = await run(undefined, 'view-salaries');
        expect(result.Success).toBe(false);
        expect(captured.params).toHaveLength(0);
    });

    it('gives the same error for a view of another entity as for a missing view', async () => {
        const mismatched = await run(undefined, 'view-salaries');
        const missing = await run(undefined, 'view-missing');
        expect(missing.Success).toBe(false);
        expect(mismatched.ErrorMessage).toBe(missing.ErrorMessage);
        expect(mismatched.ErrorMessage).toMatch(/does not exist or you do not have access/);
        expect(captured.params).toHaveLength(0);
    });
});
