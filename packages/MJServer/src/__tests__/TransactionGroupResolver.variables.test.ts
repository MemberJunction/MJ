/**
 * Transaction variables sent by a network caller.
 *
 * A 'Use' variable sets its field at Submit(), after each item's Save() checks have run, so the
 * resolver accepts only the shape that links a new record to the record that refers to it: the
 * 'Define' side reads the primary key of an item the group creates, and each 'Use' side writes a
 * foreign key of a different item that relates to the entity of the 'Define' item. Any other shape
 * is refused before any item is saved.
 */
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../config.js', () => ({ configInfo: { multiTenancy: { enabled: false, contextSource: 'header' } } }));

import { BaseEntityResult, EntityInfo, TransactionVariable, UserInfo } from '@memberjunction/core';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: () => undefined };
});

import {
    TransactionResolver,
    TransactionInputType,
    TransactionOperationType,
    TransactionVariableInputType,
    TransactionVariableType,
} from '../resolvers/TransactionGroupResolver.js';
import type { AppContext } from '../types.js';

/** A signed-in user for the calls; field-level rules are not part of these tests. */
function BuildUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-1';
    u.Name = 'Test User';
    u.Email = 'user-1@test.com';
    return u;
}

const PROJECTS_ID = 'entity-projects';
const TASKS_ID = 'entity-tasks';
const USERS_ID = 'entity-users';
const GRAPH_EDGES_ID = 'entity-graph-edges';
const ENTITIES_ID = 'entity-entities';

type FieldInit = Record<string, unknown>;

function entityInit(id: string, name: string, fields: FieldInit[]): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: 'dbo',
        BaseTable: name,
        BaseView: `vw${name}`,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Fields: fields.map((f, i) => ({ ID: `${id}-f${i}`, EntityID: id, Entity: name, Sequence: i + 1, Type: 'nvarchar', ...f })),
    });
}

/** `Projects`: a primary key and a text field. */
function ProjectsEntity(): EntityInfo {
    return entityInit(PROJECTS_ID, 'Projects', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'Name' },
    ]);
}

/** `Tasks`: a key to `Projects`, a key to `Users`, a key to itself and a text field. */
function TasksEntity(): EntityInfo {
    return entityInit(TASKS_ID, 'Tasks', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'ProjectID', Type: 'uniqueidentifier', RelatedEntityID: PROJECTS_ID, RelatedEntity: 'Projects', RelatedEntityFieldName: 'ID' },
        { Name: 'ProjectCode', Type: 'nvarchar', RelatedEntityID: PROJECTS_ID, RelatedEntity: 'Projects', RelatedEntityFieldName: 'Code' },
        { Name: 'AssigneeID', Type: 'uniqueidentifier', RelatedEntityID: USERS_ID, RelatedEntity: 'Users', RelatedEntityFieldName: 'ID' },
        { Name: 'ParentTaskID', Type: 'uniqueidentifier', RelatedEntityID: TASKS_ID, RelatedEntity: 'Tasks', RelatedEntityFieldName: 'ID' },
        { Name: 'Notes' },
    ]);
}

/** `GraphEdges`: polymorphic source/target record keys paired with sibling entity-ID fields. */
function GraphEdgesEntity(): EntityInfo {
    return entityInit(GRAPH_EDGES_ID, 'Graph Edges', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'SourceEntityID', Type: 'uniqueidentifier', RelatedEntityID: ENTITIES_ID, RelatedEntity: 'Entities', RelatedEntityFieldName: 'ID' },
        { Name: 'SourceRecordID', Type: 'nvarchar', EntityIDFieldName: 'SourceEntityID' },
        { Name: 'TargetEntityID', Type: 'uniqueidentifier', RelatedEntityID: ENTITIES_ID, RelatedEntity: 'Entities', RelatedEntityFieldName: 'ID' },
        { Name: 'TargetRecordID', Type: 'nvarchar', EntityIDFieldName: 'TargetEntityID' },
    ]);
}

/** `Entities`: target entity for polymorphic sibling entity-ID foreign keys. */
function EntitiesEntity(): EntityInfo {
    return entityInit(ENTITIES_ID, 'Entities', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'Name' },
    ]);
}

class FakeTransactionGroup {
    public Variables: unknown[] = [];
    public AddTransaction(): void { /* enrolment is not under test here */ }
    public AddVariable(variable: unknown): void { this.Variables.push(variable); }
    public async Submit(): Promise<boolean> { return true; }
}

/** The part of `BaseEntity` the resolver touches, with a real `EntityInfo`. */
class FakeEntity {
    public TransactionGroup: FakeTransactionGroup | null = null;
    public LatestResult: BaseEntityResult | null = null;
    public SaveCalls = 0;
    private values: Record<string, unknown> = {};

    constructor(public readonly EntityInfo: EntityInfo) {}

    public get PrimaryKeys() { return this.EntityInfo.PrimaryKeys; }
    public SetMany(values: Record<string, unknown>): void { this.values = { ...this.values, ...values }; }
    public async InnerLoad(): Promise<boolean> { return true; }
    public async GetDataObject(): Promise<Record<string, unknown>> { return { ...this.values }; }
    public async GetDataObjectJSON(): Promise<string> { return JSON.stringify(this.values); }
    public async Save(): Promise<boolean> { return this.write(); }
    public async Delete(): Promise<boolean> { return this.write(); }
    private write(): boolean {
        this.SaveCalls++;
        const result = new BaseEntityResult();
        result.Success = true;
        this.LatestResult = result;
        return true;
    }
}

function buildContext(entities: FakeEntity[], user: UserInfo, tg: FakeTransactionGroup = new FakeTransactionGroup()): AppContext {
    let next = 0;
    const provider = {
        CreateTransactionGroup: async () => tg,
        GetEntityObject: async () => entities[next++],
    };
    return {
        providers: [{ type: 'Read-Write', provider }],
        userPayload: { userRecord: user, email: user.Email },
    } as unknown as AppContext;
}

interface ItemSpec {
    Entity: FakeEntity;
    Operation: TransactionOperationType;
    Values: Record<string, unknown>;
}

function groupOf(items: ItemSpec[], variables: TransactionVariableInputType[]): TransactionInputType {
    return {
        Items: items.map((i) => ({ EntityName: i.Entity.EntityInfo.Name, EntityObjectJSON: JSON.stringify(i.Values), OperationType: i.Operation })),
        Variables: variables,
    };
}

const define = (itemIndex: number, fieldName: string): TransactionVariableInputType =>
    ({ Name: 'v', ItemIndex: itemIndex, FieldName: fieldName, Type: TransactionVariableType.Define });
const use = (itemIndex: number, fieldName: string): TransactionVariableInputType =>
    ({ Name: 'v', ItemIndex: itemIndex, FieldName: fieldName, Type: TransactionVariableType.Use });

const newProject = (): ItemSpec => ({ Entity: new FakeEntity(ProjectsEntity()), Operation: TransactionOperationType.Create, Values: { Name: 'p' } });
const newTask = (): ItemSpec => ({ Entity: new FakeEntity(TasksEntity()), Operation: TransactionOperationType.Create, Values: { Notes: 't' } });

/** Asserts that the run is refused for variable "v" with `reason`. */
async function expectVariableRefusal(run: Promise<unknown>, reason: string): Promise<void> {
    const error = await run.then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/transaction variable "v"/i);
    expect(error?.message).toContain(reason);
}

async function expectRefused(items: ItemSpec[], variables: TransactionVariableInputType[], reason: string): Promise<void> {
    const run = new TransactionResolver().ExecuteTransactionGroup(groupOf(items, variables), buildContext(items.map((i) => i.Entity), BuildUser()));
    await expectVariableRefusal(run, reason);
    for (const item of items) {
        expect(item.Entity.SaveCalls).toBe(0);
    }
}

describe('ExecuteTransactionGroup: transaction variables from a network caller', () => {
    it('refuses a Use on a field that is not a foreign key', async () => {
        await expectRefused([newProject(), newTask()], [define(0, 'ID'), use(1, 'Notes')], "a Use must write a foreign key field that relates to 'Projects'");
    });

    it('refuses a Define on a field that is not the primary key', async () => {
        await expectRefused([newProject(), newTask()], [define(0, 'Name'), use(1, 'ProjectID')], 'a Define must read a primary key field');
    });

    it('refuses a Define on the primary key of an item the group does not create', async () => {
        const existing: ItemSpec = { Entity: new FakeEntity(ProjectsEntity()), Operation: TransactionOperationType.Update, Values: { ID: 'p-1', Name: 'p' } };
        await expectRefused([existing, newTask()], [define(0, 'ID'), use(1, 'ProjectID')], 'a Define must read an item that the group creates');
    });

    it('refuses a Use on a foreign key that relates to a different entity than the Define item', async () => {
        await expectRefused([newProject(), newTask()], [define(0, 'ID'), use(1, 'AssigneeID')], "a Use must write a foreign key field that relates to 'Projects'");
    });

    it('refuses a Use on the same item as its Define', async () => {
        await expectRefused([newTask()], [define(0, 'ID'), use(0, 'ParentTaskID')], 'a Use must write a different item than its Define');
    });

    it('refuses a Use that has no Define', async () => {
        await expectRefused([newProject(), newTask()], [use(1, 'ProjectID')], 'it has no Define');
    });

    it.each([
        ['an Update', TransactionOperationType.Update],
        ['a Delete', TransactionOperationType.Delete],
    ])('refuses a Use on %s item, also on a writable key to the Define entity', async (_label, operation) => {
        const existingTask: ItemSpec = { Entity: new FakeEntity(TasksEntity()), Operation: operation, Values: { ID: 't-1', Notes: 'edited' } };
        await expectRefused([newTask(), existingTask], [define(0, 'ID'), use(1, 'ParentTaskID')], 'a Use must write an item that the group creates');
    });

    it('refuses a Use on a foreign key whose RelatedEntityFieldName does not match the Define field', async () => {
        await expectRefused([newProject(), newTask()], [define(0, 'ID'), use(1, 'ProjectCode')], 'a Use must write a foreign key field that relates to the field its Define reads');
    });

    it('accepts a Use on a polymorphic foreign key when the sibling EntityIDFieldName matches the Define entity', async () => {
        const edge: ItemSpec = {
            Entity: new FakeEntity(GraphEdgesEntity()),
            Operation: TransactionOperationType.Create,
            Values: { SourceEntityID: PROJECTS_ID.toUpperCase(), TargetEntityID: TASKS_ID, TargetRecordID: 't-1' },
        };
        const items = [newProject(), edge];
        const tg = new FakeTransactionGroup();
        const context = buildContext(items.map((i) => i.Entity), BuildUser(), tg);

        const result = await new TransactionResolver().ExecuteTransactionGroup(groupOf(items, [define(0, 'ID'), use(1, 'SourceRecordID')]), context);

        expect(result.Success).toBe(true);
        expect((tg.Variables as TransactionVariable[]).map((v) => v.FieldName)).toEqual(['ID', 'SourceRecordID']);
    });

    it.each([
        ['mismatched', { SourceEntityID: USERS_ID }],
        ['missing', {}],
        ['null', { SourceEntityID: null }],
    ])('refuses a Use on a polymorphic foreign key when the sibling EntityIDFieldName is %s', async (_label, values) => {
        const edge: ItemSpec = {
            Entity: new FakeEntity(GraphEdgesEntity()),
            Operation: TransactionOperationType.Create,
            Values: values,
        };
        await expectRefused([newProject(), edge], [define(0, 'ID'), use(1, 'SourceRecordID')], "a Use must write a foreign key field that relates to 'Projects'");
    });

    it('refuses a Use on a polymorphic foreign key when another Use variable overwrites its sibling EntityIDFieldName', async () => {
        const entityItem: ItemSpec = {
            Entity: new FakeEntity(EntitiesEntity()),
            Operation: TransactionOperationType.Create,
            Values: { Name: 'NewEntity' },
        };
        const edge: ItemSpec = {
            Entity: new FakeEntity(GraphEdgesEntity()),
            Operation: TransactionOperationType.Create,
            Values: { SourceEntityID: PROJECTS_ID, TargetEntityID: TASKS_ID, TargetRecordID: 't-1' },
        };
        const variables: TransactionVariableInputType[] = [
            define(0, 'ID'),
            { Name: 'entityVar', ItemIndex: 1, FieldName: 'ID', Type: TransactionVariableType.Define },
            { Name: 'entityVar', ItemIndex: 2, FieldName: 'SourceEntityID', Type: TransactionVariableType.Use },
            use(2, 'SourceRecordID'),
        ];
        await expectRefused([newProject(), entityItem, edge], variables, "a Use must write a foreign key field that relates to 'Projects'");
    });

    it('registers each variable with the entity field name, whatever case and spaces the caller sent', async () => {
        const items = [newProject(), newTask()];
        const tg = new FakeTransactionGroup();
        const context = buildContext(items.map((i) => i.Entity), BuildUser(), tg);

        await new TransactionResolver().ExecuteTransactionGroup(groupOf(items, [define(0, ' id '), use(1, 'projectid')]), context);

        expect((tg.Variables as TransactionVariable[]).map((v) => v.FieldName)).toEqual(['ID', 'ProjectID']);
    });
});
