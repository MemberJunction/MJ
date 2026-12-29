import 'reflect-metadata';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Load the actual installed entry points. The pnpm patch must work for both
// MJAPI's ES modules and CommonJS consumers sharing the same metadata storage.
const nodeRequire = createRequire(import.meta.url);
const build = join(dirname(nodeRequire.resolve('type-graphql')), '..');
const storageKey = 'TypeGraphQLMetadataStorage';

class Base { declare label: string; }
class Child extends Base { declare children: Child[]; declare next: Leaf | null; }
class Leaf { declare value: string; declare parent: Child; }

type Target = typeof Base | typeof Leaf | typeof String;
interface InputField { name: string; getType: () => Target; }
interface Definition { target: Target; fields: InputField[]; }
interface Storage {
    inputTypes: Definition[];
    collectInputMetadata(input: Definition): void;
    build(options: object): void;
    clear(): void;
}
interface Converter {
    convertArgToInstance(arg: InputField, args: { input: object }): Child;
}

const field = (name: string, type: Target): InputField => ({ name, getType: () => type });
const argument = field('input', Child);
const leaf = (): Definition => ({ target: Leaf, fields: [field('value', String), field('parent', Child)] });

describe.each(['esm', 'cjs'])('TypeGraphQL input metadata index (%s)', format => {
    const metadata: { getMetadataStorage(): Storage } = nodeRequire(join(build, format, 'metadata/getMetadataStorage.js'));
    const converter: Converter = nodeRequire(join(build, format, 'resolvers/convert-args.js'));
    const convert = (input: object) => converter.convertArgToInstance(argument, { input });
    let previous: PropertyDescriptor | undefined;
    let storage: Storage;

    beforeEach(() => {
        previous = Object.getOwnPropertyDescriptor(globalThis, storageKey);
        Reflect.deleteProperty(globalThis, storageKey);
        storage = metadata.getMetadataStorage();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        Reflect.deleteProperty(globalThis, storageKey);
        if (previous) Object.defineProperty(globalThis, storageKey, previous);
    });

    it('keeps the resolver selection local to each schema and honors first registration', async () => {
        const api: typeof import('type-graphql') = nodeRequire(join(build, format, 'index.js'));
        const { graphql }: typeof import('graphql') = nodeRequire('graphql');
        class Item {}
        class Root { One() { return new Item(); } }
        class First { Selected() { return 'first'; } }
        class Second { Selected() { return 'second'; } }
        class Before { Duplicate() { return 'before'; } }
        class After { Duplicate() { return 'after'; } }

        api.Field(() => String)(Item.prototype, 'Selected');
        api.Field(() => String)(Item.prototype, 'Duplicate');
        api.ObjectType()(Item);
        api.Query(() => Item)(Root.prototype, 'One', Object.getOwnPropertyDescriptor(Root.prototype, 'One')!);
        api.Resolver()(Root);
        for (const [resolver, fieldName] of [
            [First, 'Selected'], [Second, 'Selected'], [Before, 'Duplicate'], [After, 'Duplicate']
        ] as const) {
            const descriptor = Object.getOwnPropertyDescriptor(resolver.prototype, fieldName)!;
            api.FieldResolver(() => String)(resolver.prototype, fieldName, descriptor);
            api.Resolver(() => Item)(resolver);
        }

        const make = (selected: typeof First) => api.buildSchemaSync({
            resolvers: [Root, selected, Before, After], validate: false
        });
        const schemas = [make(First), make(Second)];
        for (const [index, schema] of schemas.entries()) {
            const result = await graphql({ schema, source: '{ One { Selected Duplicate } }' });
            expect(result.errors).toBeUndefined();
            expect(result.data).toEqual({ One: { Selected: index === 0 ? 'first' : 'second', Duplicate: 'before' } });
        }
    });

    it('uses the first definition and creates fresh recursive objects without scanning input types', () => {
        storage.collectInputMetadata({ target: Base, fields: [field('label', String)] });
        storage.collectInputMetadata({ target: Child, fields: [field('children', Child), field('next', Leaf)] });
        storage.collectInputMetadata({ target: Child, fields: [] });
        storage.collectInputMetadata(leaf());
        storage.build({});
        const find = vi.spyOn(storage.inputTypes, 'find');
        const data = { label: 'root', children: [{ next: null }], next: { value: 'v', parent: { label: 'parent' } } };
        const a = convert(data);
        const b = convert(data);
        expect(a).toEqual(data);
        expect(a).toBeInstanceOf(Child);
        expect(a.children[0]).toBeInstanceOf(Child);
        expect(a.next).toBeInstanceOf(Leaf);
        expect(a.next?.parent).toBeInstanceOf(Child);
        expect(b.children[0]).not.toBe(a.children[0]);
        expect(b.next).not.toBe(a.next);
        expect(find).not.toHaveBeenCalled();
    });

    it('retires cached misses after append and old trees on same-size rebuild, clear and replacement', () => {
        const data = { next: { value: 'v' }, label: 'test' };
        storage.collectInputMetadata(leaf());
        storage.build({});
        expect(convert(data).next).not.toBeInstanceOf(Leaf);
        storage.collectInputMetadata({ target: Child, fields: [field('next', Leaf)] });
        expect(convert(data).next).toBeInstanceOf(Leaf);
        storage.build({});
        expect(convert(data).next).toBeInstanceOf(Leaf);
        storage.inputTypes[1] = { target: Child, fields: [field('label', String)] };
        storage.build({});
        expect(convert(data)).toEqual({ label: 'test' });
        storage.inputTypes = [leaf(), { target: Child, fields: [field('next', Leaf)] }];
        expect(convert(data).next).toBeInstanceOf(Leaf);
        storage.clear();
        expect(convert(data).next).not.toBeInstanceOf(Leaf);
        Reflect.deleteProperty(globalThis, storageKey);
        metadata.getMetadataStorage().collectInputMetadata({ target: Child, fields: [] });
        expect(convert(data)).toEqual({});
    });
});
