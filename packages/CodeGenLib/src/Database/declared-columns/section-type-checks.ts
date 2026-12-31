/**
 * Compile-time checks that the self-contained JSONType section interfaces in `@memberjunction/core`
 * stay identical to the types CodeGen reads from `additionalSchemaInfo.json` (minus the owning
 * entity's schema and table names). Compiled by `pnpm run build`.
 */
import type {
    IMaterializedBaseViewDeclaration,
    IOrganicKeyDeclaration,
    IOrganicKeyRelatedEntityDeclaration,
    IOrganicKeyTransitiveViewDeclaration,
    IProposedIndexDeclaration,
    ISoftForeignKeyDeclaration,
    ISoftPrimaryKeyDeclaration,
    ISoftValueListDeclaration,
} from '@memberjunction/core';
import type { ProposedIndexInput } from '../entity-index-sync';
import type {
    MaterializedBaseViewConfig,
    OrganicKeyConfig,
    OrganicKeyRelatedEntityConfig,
    OrganicKeyTransitiveViewConfig,
    SoftFKFieldConfig,
    SoftFieldValueListConfig,
    SoftPKFieldConfig,
} from '../manage-metadata';

type Expect<T extends true> = T;
type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Flat<T> = { [K in keyof T]: T[K] };

export type SectionTypeChecks = [
    Expect<Equal<ISoftPrimaryKeyDeclaration, SoftPKFieldConfig>>,
    Expect<Equal<ISoftForeignKeyDeclaration, SoftFKFieldConfig>>,
    Expect<Equal<IOrganicKeyTransitiveViewDeclaration, OrganicKeyTransitiveViewConfig>>,
    Expect<Equal<IOrganicKeyRelatedEntityDeclaration, OrganicKeyRelatedEntityConfig>>,
    Expect<Equal<IOrganicKeyDeclaration, OrganicKeyConfig>>,
    Expect<Equal<ISoftValueListDeclaration, SoftFieldValueListConfig>>,
    Expect<Equal<Flat<IProposedIndexDeclaration>, Omit<ProposedIndexInput, 'SchemaName' | 'TableName'>>>,
    Expect<Equal<Flat<IMaterializedBaseViewDeclaration>, Omit<MaterializedBaseViewConfig, 'EntityName' | 'BaseTable' | 'SchemaName'>>>,
];
