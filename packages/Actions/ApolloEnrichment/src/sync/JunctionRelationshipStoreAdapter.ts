import { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import {
    BuildCaseInsensitiveEqualsFilter,
    BuildLinkedInPrefilter,
    BuildNormalizedNameFilter,
    CanonicalRecordKey,
    DedupeStoredPeople,
    NormalizeEmail,
    NormalizeLinkedInURL,
    NormalizePersonName,
    RecordKeysEqual,
} from './apollo-identity.js';
import {
    BuildFieldPredicate,
    BuildInPredicate,
    BuildTrimmedInPredicate,
    DefaultTransactionRunner,
    LoadEntityBySingleKey,
    NonEmptyString,
    ParseOptionalDate,
    RequireEntityInfo,
    RunCompleteView,
    RunCompleteViews,
    SaveEntityOrLog,
    SetFieldIfMapped,
    SinglePrimaryKeyName,
    ValidateMappedField,
} from './apollo-entity-helpers.js';
import { AmbiguousOrganizationError } from './ApolloPersonSyncEngine.js';
import type {
    CreateEmploymentRelationshipInput,
    CreatePersonStoreInput,
    CreatePersonStoreResult,
    EndEmploymentRelationshipsInput,
    IApolloPersonStoreAdapter,
    OrganizationFieldPatch,
    PersonFieldPatch,
    RecentExternalMatchInfo,
    RotatePrimaryEmailInput,
    StoredEmploymentRelationship,
    StoredOrganizationRecord,
    StoredPersonRecord,
    SyncTransactionRunner,
} from './apollo-sync.types.js';

/** Mapping for the Person entity in a normalized junction-table directory schema. */
export interface JunctionPersonMapping {
    EntityName: string;
    FirstNameField: string;
    LastNameField: string;
    TitleField: string;
    /** Optional primary email column directly on Person (synced in lockstep with ContactMethod). */
    PrimaryEmailField?: string;
    /** Optional direct LinkedIn URL column on Person (used when ContactMethod LinkedIn is not configured). */
    LinkedInURLField?: string;
    /** Optional direct Apollo external ID column on Person (used when ExternalIdentity entity is not configured). */
    ApolloPersonIDField?: string;
    TwitterURLField?: string;
    FacebookURLField?: string;
    PhotoURLField?: string;
    EnrichedAtField?: string;
    /** Optional default field values applied when creating new Person records (e.g. Status: 'Active'). */
    DefaultCreateFields?: Record<string, unknown>;
}

/** Mapping for the Person ↔ Organization employment Relationship junction entity. */
export interface JunctionRelationshipMapping {
    EntityName: string;
    PersonIDField: string;
    OrganizationIDField: string;
    TitleField: string;
    StartDateField: string;
    EndDateField: string;
    StatusField: string;
    /** Optional relationship type column + value identifying employment rows (e.g. Employee UUID). */
    RelationshipTypeIDField?: string;
    EmployeeRelationshipTypeID?: string | number;
    /** Status value for active employment rows (default: `'Active'`). */
    ActiveStatusValue?: string;
    /** Status value assigned when an employment relationship ends on a move (default: `'Former'`). */
    FormerStatusValue?: string;
    /** Optional organization name column cached on the relationship row or view. */
    OrganizationNameField?: string;
    /** Optional provenance fields recorded on newly created relationships. */
    SourceField?: string;
    SourceValue?: string;
    SourceSystemField?: string;
    SourceSystemValue?: string;
}

/** Mapping for the ContactMethod entity holding email history (`IsPrimary`) and optional LinkedIn profiles. */
export interface JunctionContactMethodMapping {
    EntityName: string;
    PersonIDField: string;
    ValueField: string;
    IsPrimaryField: string;
    /** Optional type column + values distinguishing Email vs LinkedIn contact methods. */
    ContactTypeIDField?: string;
    EmailContactTypeID?: string | number;
    LinkedInContactTypeID?: string | number;
    LabelField?: string;
    WorkEmailLabel?: string;
    FormerEmailLabel?: string;
}

/** Optional mapping for an external-identity table storing vendor IDs such as ApolloPersonID. */
export interface JunctionExternalIdentityMapping {
    EntityName: string;
    PersonIDField: string;
    ExternalIDField: string;
    SourceSystemField?: string;
    SourceSystemValue?: string;
    MatchStatusField?: string;
    MatchedStatusValue?: string;
    LastEnrichedAtField?: string;
}

/** Optional mapping for the Organization entity enabling domain lookup and org-level enrichment. */
export interface JunctionOrganizationMapping {
    EntityName: string;
    NameField?: string;
    DomainField: string;
    AddressField?: string;
    CityField?: string;
    StateProvinceField?: string;
    PostalCodeField?: string;
    CountryField?: string;
    DescriptionField?: string;
    PhoneNumberField?: string;
    LinkedInField?: string;
    LogoURLField?: string;
    FacebookField?: string;
    TwitterField?: string;
    EnrichedAtField?: string;
}

/** Configuration for {@link JunctionRelationshipStoreAdapter}. */
export interface JunctionRelationshipStoreConfig {
    Md: IMetadataProvider;
    User: UserInfo;
    Person: JunctionPersonMapping;
    Relationship: JunctionRelationshipMapping;
    ContactMethod: JunctionContactMethodMapping;
    ExternalIdentity?: JunctionExternalIdentityMapping | null;
    Organization?: JunctionOrganizationMapping | null;
    /** Optional custom transaction runner (defaults to strict `DefaultTransactionRunner(Md, true)`). */
    TransactionRunner?: SyncTransactionRunner;
}

const DEFAULT_ACTIVE_STATUS = 'Active';
const DEFAULT_FORMER_STATUS = 'Former';
const DEFAULT_SOURCE_SYSTEM = 'Apollo';

interface HydratedContactMethods {
    PrimaryEmail: string | null;
    PrimaryEmailCount: number;
    HistoricalEmails: string[];
    LinkedInURL: string | null;
}

interface HydratedExternalIdentity {
    ApolloPersonID: string | null;
    ConflictingApolloPersonIDs: string[];
    LastEnrichedAt: Date | null;
}

/**
 * Generic {@link IApolloPersonStoreAdapter} for normalized junction-table schemas where:
 *   - `Person` is the durable identity record ("One Person, One Record, For Life")
 *   - `Relationship` tracks historical and active `Person` ↔ `Organization` employment periods
 *     with `StartDate`, `EndDate`, and `Status` (`Active` → `Former`/`Inactive`)
 *   - `ContactMethod` stores current and historical email addresses (`IsPrimary = true | false`)
 *     and optional LinkedIn profile URLs
 *   - Optional `ExternalIdentity` stores vendor IDs with `MatchStatus` enforcement
 *   - Optional `Organization` supports unique domain/name resolution and merge-policy enrichment
 */
export class JunctionRelationshipStoreAdapter implements IApolloPersonStoreAdapter {
    private readonly md: IMetadataProvider;
    private readonly user: UserInfo;
    private readonly person: JunctionPersonMapping;
    private readonly relationship: JunctionRelationshipMapping;
    private readonly contactMethod: JunctionContactMethodMapping;
    private readonly externalIdentity: JunctionExternalIdentityMapping | null;
    private readonly organization: JunctionOrganizationMapping | null;
    private readonly txRunner: SyncTransactionRunner;

    public constructor(config: JunctionRelationshipStoreConfig) {
        this.md = config.Md;
        this.user = config.User;
        this.person = config.Person;
        this.relationship = config.Relationship;
        this.contactMethod = config.ContactMethod;
        this.externalIdentity = config.ExternalIdentity ?? null;
        this.organization = config.Organization ?? null;
        this.txRunner = config.TransactionRunner ?? DefaultTransactionRunner(config.Md, true);
    }

    public get LockScope(): object {
        return this.md;
    }

    public get SupportsOrganizationAffiliation(): boolean {
        return true;
    }

    public RunInTransaction<T>(work: () => Promise<T>): Promise<T> {
        return this.txRunner(work);
    }

    // ─── Cross-Org Identity Lookups ──────────────────────────────────────────

    public async FindByApolloPersonID(apolloPersonID: string): Promise<StoredPersonRecord[]> {
        const trimmed = apolloPersonID.trim();
        if (this.externalIdentity) {
            const personIDs = await this.findPersonIDsByExternalIdentity(trimmed);
            return this.hydratePeopleByIDs(personIDs);
        }
        if (!this.person.ApolloPersonIDField) return [];
        const col = ValidateMappedField(this.md, this.person.EntityName, this.person.ApolloPersonIDField).Name;
        const filter = `LTRIM(RTRIM([${col}])) = '${EscapeSQLString(trimmed)}'`;
        const candidates = await this.queryAndHydratePeople(filter);
        return candidates.filter((p) => p.ApolloPersonID?.trim() === trimmed);
    }

    public async FindByNormalizedLinkedInURL(normalizedLinkedInPath: string): Promise<StoredPersonRecord[]> {
        const personIDs: (string | number)[] = [];

        if (this.hasLinkedInContactMethod()) {
            const cmIDs = await this.findPersonIDsByContactMethodLinkedIn(normalizedLinkedInPath);
            for (const id of cmIDs) pushUniqueKey(personIDs, id);
        }

        if (this.person.LinkedInURLField) {
            const col = ValidateMappedField(this.md, this.person.EntityName, this.person.LinkedInURLField).Name;
            const filter = BuildLinkedInPrefilter(col, normalizedLinkedInPath);
            const directRows = await this.queryPersonRows(filter);
            const info = RequireEntityInfo(this.md, this.person.EntityName);
            const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.FindByNormalizedLinkedInURL');
            for (const row of directRows) {
                if (NormalizeLinkedInURL(NonEmptyString(row[this.person.LinkedInURLField])) !== normalizedLinkedInPath) continue;
                const id = row[pkName] as string | number | null | undefined;
                if (id != null) pushUniqueKey(personIDs, id);
            }
        }

        return this.hydratePeopleByIDs(personIDs);
    }

    public async FindByEmail(normalizedEmail: string): Promise<StoredPersonRecord[]> {
        const personIDs: (string | number)[] = [];

        // Search ALL email ContactMethods (primary + historical) across all organizations.
        const cmIDs = await this.findPersonIDsByContactMethodEmail(normalizedEmail);
        for (const id of cmIDs) pushUniqueKey(personIDs, id);

        if (this.person.PrimaryEmailField) {
            const emailCol = ValidateMappedField(this.md, this.person.EntityName, this.person.PrimaryEmailField).Name;
            const direct = await this.queryPersonRows(BuildCaseInsensitiveEqualsFilter(emailCol, normalizedEmail));
            const info = RequireEntityInfo(this.md, this.person.EntityName);
            const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.FindByEmail');
            for (const row of direct) {
                if (NormalizeEmail(NonEmptyString(row[this.person.PrimaryEmailField])) !== normalizedEmail) continue;
                const id = row[pkName] as string | number | null | undefined;
                if (id != null) pushUniqueKey(personIDs, id);
            }
        }

        return this.hydratePeopleByIDs(personIDs);
    }

    public async FindByNormalizedName(
        normalizedFirstName: string,
        normalizedLastName: string,
    ): Promise<StoredPersonRecord[]> {
        const firstCol = ValidateMappedField(this.md, this.person.EntityName, this.person.FirstNameField).Name;
        const lastCol = ValidateMappedField(this.md, this.person.EntityName, this.person.LastNameField).Name;
        const filter = `${BuildNormalizedNameFilter(firstCol, normalizedFirstName)} AND ${BuildNormalizedNameFilter(lastCol, normalizedLastName)}`;
        const candidates = await this.queryAndHydratePeople(filter);
        return candidates.filter((p) => {
            const norm = NormalizePersonName(p.FirstName, p.LastName);
            return norm !== null && norm.FirstName === normalizedFirstName && norm.LastName === normalizedLastName;
        });
    }

    public async LoadPersonByID(personID: string | number): Promise<StoredPersonRecord | null> {
        const people = await this.hydratePeopleByIDs([personID]);
        return people[0] ?? null;
    }

    // ─── Person & Relationship Mutations ─────────────────────────────────────

    public async CreatePerson(input: CreatePersonStoreInput): Promise<CreatePersonStoreResult> {
        const info = RequireEntityInfo(this.md, this.person.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.CreatePerson');
        const entity = await this.md.GetEntityObject<BaseEntity>(this.person.EntityName, this.user);
        entity.NewRecord();

        if (this.person.DefaultCreateFields) {
            for (const [field, value] of Object.entries(this.person.DefaultCreateFields)) {
                entity.Set(field, value);
            }
        }
        entity.Set(this.person.FirstNameField, input.FirstName);
        entity.Set(this.person.LastNameField, input.LastName);
        entity.Set(this.person.TitleField, input.Title);
        if (input.PrimaryEmail) SetFieldIfMapped(entity, this.person.PrimaryEmailField, input.PrimaryEmail);
        SetFieldIfMapped(entity, this.person.ApolloPersonIDField, input.ApolloPersonID);
        SetFieldIfMapped(entity, this.person.LinkedInURLField, input.LinkedInURL);
        SetFieldIfMapped(entity, this.person.TwitterURLField, input.TwitterURL);
        SetFieldIfMapped(entity, this.person.FacebookURLField, input.FacebookURL);
        SetFieldIfMapped(entity, this.person.PhotoURLField, input.PhotoURL);
        SetFieldIfMapped(entity, this.person.EnrichedAtField, input.EnrichedAt);

        const saved = await SaveEntityOrLog(entity, `${this.person.EntityName} create`);
        if (!saved) {
            throw new Error(`Failed to create ${this.person.EntityName}: ${entity.LatestResult?.CompleteMessage ?? 'no details'}`);
        }
        const personID = entity.Get(pkName) as string | number;

        if (input.PrimaryEmail) {
            const ok = await this.upsertEmailContactMethod(personID, input.PrimaryEmail, true);
            if (!ok) throw new Error(`Failed to create primary email ContactMethod for person '${String(personID)}'`);
        }
        if (input.LinkedInURL && this.hasLinkedInContactMethod()) {
            const ok = await this.upsertLinkedInContactMethod(personID, input.LinkedInURL);
            if (!ok) throw new Error(`Failed to create LinkedIn ContactMethod for person '${String(personID)}'`);
        }
        if (input.ApolloPersonID && this.externalIdentity) {
            const ok = await this.upsertExternalIdentity(personID, input.ApolloPersonID, input.EnrichedAt);
            if (!ok) throw new Error(`Failed to create ExternalIdentity for person '${String(personID)}'`);
        }

        let relationshipID: string | number | null = null;
        if (input.OrganizationID != null) {
            relationshipID = await this.CreateEmploymentRelationship({
                PersonID: personID,
                OrganizationID: input.OrganizationID,
                OrganizationName: input.OrganizationName,
                Title: input.Title,
                StartDate: input.StartDate ?? input.EnrichedAt,
            });
        }

        return { PersonID: personID, RelationshipID: relationshipID };
    }

    public async UpdatePersonFields(personID: string | number, fields: PersonFieldPatch): Promise<boolean> {
        const entity = await LoadEntityBySingleKey(this.md, this.person.EntityName, personID, this.user);
        let personTouched = false;

        if (fields.FirstName !== undefined) { entity.Set(this.person.FirstNameField, fields.FirstName); personTouched = true; }
        if (fields.LastName !== undefined) { entity.Set(this.person.LastNameField, fields.LastName); personTouched = true; }
        if (fields.Title !== undefined) { entity.Set(this.person.TitleField, fields.Title); personTouched = true; }
        if (fields.ApolloPersonID !== undefined && this.person.ApolloPersonIDField) {
            entity.Set(this.person.ApolloPersonIDField, fields.ApolloPersonID);
            personTouched = true;
        }
        if (fields.LinkedInURL !== undefined && this.person.LinkedInURLField) {
            entity.Set(this.person.LinkedInURLField, fields.LinkedInURL);
            personTouched = true;
        }
        if (fields.TwitterURL !== undefined && this.person.TwitterURLField) {
            entity.Set(this.person.TwitterURLField, fields.TwitterURL);
            personTouched = true;
        }
        if (fields.FacebookURL !== undefined && this.person.FacebookURLField) {
            entity.Set(this.person.FacebookURLField, fields.FacebookURL);
            personTouched = true;
        }
        if (fields.PhotoURL !== undefined && this.person.PhotoURLField) {
            entity.Set(this.person.PhotoURLField, fields.PhotoURL);
            personTouched = true;
        }
        if (fields.EnrichedAt !== undefined && this.person.EnrichedAtField) {
            entity.Set(this.person.EnrichedAtField, fields.EnrichedAt);
            personTouched = true;
        }

        if (personTouched) {
            const saved = await SaveEntityOrLog(entity, `${this.person.EntityName} update`);
            if (!saved) return false;
        }

        if (fields.LinkedInURL && this.hasLinkedInContactMethod()) {
            const ok = await this.upsertLinkedInContactMethod(personID, fields.LinkedInURL);
            if (!ok) return false;
        }

        if (this.externalIdentity) {
            if (fields.ApolloPersonID) {
                const ok = await this.upsertExternalIdentity(personID, fields.ApolloPersonID, fields.EnrichedAt ?? new Date());
                if (!ok) return false;
            } else if (fields.EnrichedAt && this.externalIdentity.LastEnrichedAtField) {
                const ok = await this.touchExternalIdentityTimestamp(personID, fields.EnrichedAt);
                if (!ok) return false;
            }
        }

        return true;
    }

    public async RotatePrimaryEmail(input: RotatePrimaryEmailInput): Promise<boolean> {
        const demoted = await this.demotePrimaryEmailContactMethods(input.PersonID, input.NewEmail);
        if (!demoted) return false;

        if (input.PreviousEmail && NormalizeEmail(input.PreviousEmail) !== NormalizeEmail(input.NewEmail)) {
            const prevSaved = await this.upsertEmailContactMethod(input.PersonID, input.PreviousEmail, false);
            if (!prevSaved) return false;
        }

        const newSaved = await this.upsertEmailContactMethod(input.PersonID, input.NewEmail, true);
        if (!newSaved) return false;

        if (this.person.PrimaryEmailField) {
            const personEntity = await LoadEntityBySingleKey(this.md, this.person.EntityName, input.PersonID, this.user);
            if (NormalizeEmail(NonEmptyString(personEntity.Get(this.person.PrimaryEmailField))) !== NormalizeEmail(input.NewEmail)) {
                personEntity.Set(this.person.PrimaryEmailField, input.NewEmail);
                return SaveEntityOrLog(personEntity, `${this.person.EntityName} primary email rotation`);
            }
        }
        return true;
    }

    public async EndEmploymentRelationships(input: EndEmploymentRelationshipsInput): Promise<boolean> {
        const formerStatus = this.relationship.FormerStatusValue ?? DEFAULT_FORMER_STATUS;
        for (const relationshipID of input.RelationshipIDs) {
            const relEntity = await LoadEntityBySingleKey(
                this.md,
                this.relationship.EntityName,
                relationshipID,
                this.user,
            );
            relEntity.Set(this.relationship.EndDateField, input.EndDate);
            relEntity.Set(this.relationship.StatusField, formerStatus);
            const saved = await SaveEntityOrLog(relEntity, `${this.relationship.EntityName} end employment`);
            if (!saved) return false;
        }
        return true;
    }

    public async CreateEmploymentRelationship(
        input: CreateEmploymentRelationshipInput,
    ): Promise<string | number | null> {
        const info = RequireEntityInfo(this.md, this.relationship.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.CreateEmploymentRelationship');
        const relEntity = await this.md.GetEntityObject<BaseEntity>(this.relationship.EntityName, this.user);
        relEntity.NewRecord();

        relEntity.Set(this.relationship.PersonIDField, input.PersonID);
        relEntity.Set(this.relationship.OrganizationIDField, input.OrganizationID);
        relEntity.Set(this.relationship.TitleField, input.Title);
        relEntity.Set(this.relationship.StartDateField, input.StartDate);
        relEntity.Set(this.relationship.EndDateField, null);
        relEntity.Set(this.relationship.StatusField, this.relationship.ActiveStatusValue ?? DEFAULT_ACTIVE_STATUS);

        if (this.relationship.RelationshipTypeIDField && this.relationship.EmployeeRelationshipTypeID !== undefined) {
            relEntity.Set(this.relationship.RelationshipTypeIDField, this.relationship.EmployeeRelationshipTypeID);
        }
        if (this.relationship.SourceField && this.relationship.SourceValue !== undefined) {
            relEntity.Set(this.relationship.SourceField, this.relationship.SourceValue);
        }
        if (this.relationship.SourceSystemField && this.relationship.SourceSystemValue !== undefined) {
            relEntity.Set(this.relationship.SourceSystemField, this.relationship.SourceSystemValue);
        }

        const saved = await SaveEntityOrLog(relEntity, `${this.relationship.EntityName} create employment`);
        if (!saved) {
            throw new Error(
                `Failed to create ${this.relationship.EntityName} for person '${String(input.PersonID)}': ${relEntity.LatestResult?.CompleteMessage ?? 'no details'}`,
            );
        }
        return (relEntity.Get(pkName) as string | number) ?? null;
    }

    public async UpdateActiveRelationshipTitle(
        relationshipID: string | number,
        newTitle: string | null,
    ): Promise<boolean> {
        const relEntity = await LoadEntityBySingleKey(
            this.md,
            this.relationship.EntityName,
            relationshipID,
            this.user,
        );
        relEntity.Set(this.relationship.TitleField, newTitle);
        return SaveEntityOrLog(relEntity, `${this.relationship.EntityName} title update`);
    }

    // ─── Organization Enrichment & Discovery Delta ───────────────────────────

    public async ResolveOrganizationID(organization: {
        ApolloOrganizationID: string | null;
        Name: string | null;
        Domain: string | null;
    }): Promise<string | number | null> {
        if (!this.organization) return null;
        const info = RequireEntityInfo(this.md, this.organization.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.ResolveOrganizationID');

        if (organization.Domain) {
            const domainCol = ValidateMappedField(this.md, this.organization.EntityName, this.organization.DomainField).Name;
            const normDomain = organization.Domain.trim().toLowerCase();
            const rows = await RunCompleteView(
                this.md,
                { EntityName: this.organization.EntityName, ExtraFilter: BuildCaseInsensitiveEqualsFilter(domainCol, normDomain) },
                this.user,
            );
            const exact = rows.filter(
                (r) => NonEmptyString(r[this.organization!.DomainField])?.toLowerCase() === normDomain,
            );
            if (exact.length > 1) {
                throw new AmbiguousOrganizationError(
                    `Multiple organizations match domain '${normDomain}' in '${this.organization.EntityName}'`,
                    exact.map((r) => r[pkName] as string | number),
                );
            }
            if (exact.length === 1) {
                return (exact[0][pkName] as string | number) ?? null;
            }
        }

        if (organization.Name && this.organization.NameField) {
            const nameCol = ValidateMappedField(this.md, this.organization.EntityName, this.organization.NameField).Name;
            const normName = organization.Name.trim().toLowerCase();
            const rows = await RunCompleteView(
                this.md,
                { EntityName: this.organization.EntityName, ExtraFilter: BuildCaseInsensitiveEqualsFilter(nameCol, normName) },
                this.user,
            );
            const exact = rows.filter(
                (r) => NonEmptyString(r[this.organization!.NameField!])?.toLowerCase() === normName,
            );
            if (exact.length > 1) {
                throw new AmbiguousOrganizationError(
                    `Multiple organizations match name '${organization.Name}' in '${this.organization.EntityName}'`,
                    exact.map((r) => r[pkName] as string | number),
                );
            }
            if (exact.length === 1) {
                return (exact[0][pkName] as string | number) ?? null;
            }
        }

        return null;
    }

    public async LoadOrganization(organizationID: string | number): Promise<StoredOrganizationRecord | null> {
        if (!this.organization) return null;
        const info = RequireEntityInfo(this.md, this.organization.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.LoadOrganization');
        const filter = BuildFieldPredicate(this.md, this.organization.EntityName, pkName, organizationID);
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.organization.EntityName, ExtraFilter: filter },
            this.user,
        );
        if (rows.length === 0) return null;
        const row = rows[0];
        const o = this.organization;
        return {
            OrganizationID: row[pkName] as string | number,
            Domain: NonEmptyString(row[o.DomainField]),
            ...(o.NameField ? { Name: NonEmptyString(row[o.NameField]) } : {}),
            ...(o.AddressField ? { Address: NonEmptyString(row[o.AddressField]) } : {}),
            ...(o.CityField ? { City: NonEmptyString(row[o.CityField]) } : {}),
            ...(o.StateProvinceField ? { StateProvince: NonEmptyString(row[o.StateProvinceField]) } : {}),
            ...(o.PostalCodeField ? { PostalCode: NonEmptyString(row[o.PostalCodeField]) } : {}),
            ...(o.CountryField ? { Country: NonEmptyString(row[o.CountryField]) } : {}),
            ...(o.DescriptionField ? { Description: NonEmptyString(row[o.DescriptionField]) } : {}),
            ...(o.PhoneNumberField ? { PhoneNumber: NonEmptyString(row[o.PhoneNumberField]) } : {}),
            ...(o.LinkedInField ? { LinkedInURL: NonEmptyString(row[o.LinkedInField]) } : {}),
            ...(o.LogoURLField ? { LogoURL: NonEmptyString(row[o.LogoURLField]) } : {}),
            ...(o.FacebookField ? { FacebookURL: NonEmptyString(row[o.FacebookField]) } : {}),
            ...(o.TwitterField ? { TwitterURL: NonEmptyString(row[o.TwitterField]) } : {}),
            ...(o.EnrichedAtField ? { EnrichedAt: ParseOptionalDate(row[o.EnrichedAtField]) } : {}),
        };
    }

    public async UpdateOrganizationFields(
        organizationID: string | number,
        fields: OrganizationFieldPatch,
    ): Promise<boolean> {
        if (!this.organization) return false;
        const entity = await LoadEntityBySingleKey(this.md, this.organization.EntityName, organizationID, this.user);
        const o = this.organization;
        SetFieldIfMapped(entity, o.AddressField, fields.Address);
        SetFieldIfMapped(entity, o.CityField, fields.City);
        SetFieldIfMapped(entity, o.StateProvinceField, fields.StateProvince);
        SetFieldIfMapped(entity, o.PostalCodeField, fields.PostalCode);
        SetFieldIfMapped(entity, o.CountryField, fields.Country);
        SetFieldIfMapped(entity, o.DescriptionField, fields.Description);
        SetFieldIfMapped(entity, o.PhoneNumberField, fields.PhoneNumber);
        SetFieldIfMapped(entity, o.LinkedInField, fields.LinkedInURL);
        SetFieldIfMapped(entity, o.LogoURLField, fields.LogoURL);
        SetFieldIfMapped(entity, o.FacebookField, fields.FacebookURL);
        SetFieldIfMapped(entity, o.TwitterField, fields.TwitterURL);
        if (fields.EnrichedAt !== undefined) SetFieldIfMapped(entity, o.EnrichedAtField, fields.EnrichedAt);
        return SaveEntityOrLog(entity, `${o.EntityName} organization update`);
    }

    public async FindRecentExternalMatches(apolloPersonIDs: string[]): Promise<RecentExternalMatchInfo[]> {
        if (apolloPersonIDs.length === 0) return [];
        const people = await this.findPeopleByApolloIDBatch(apolloPersonIDs);
        const requested = new Set(apolloPersonIDs.map((id) => id.trim()));
        return people
            .filter((p) => p.ApolloPersonID != null && requested.has(p.ApolloPersonID.trim()))
            .map((p) => ({
                ApolloPersonID: p.ApolloPersonID as string,
                PersonID: p.PersonID,
                ActiveOrganizationID: p.ActiveRelationships[0]?.OrganizationID ?? null,
                Title: p.ActiveRelationships[0]?.Title ?? p.Title,
                LastEnrichedAt: p.EnrichedAt ?? null,
            }));
    }

    // ─── Internal Batched Hydration & Query Helpers ──────────────────────────

    private buildExternalIdentityStatusClauses(): string[] {
        const ext = this.externalIdentity!;
        const clauses: string[] = [];
        if (ext.SourceSystemField) {
            const srcCol = ValidateMappedField(this.md, ext.EntityName, ext.SourceSystemField).Name;
            clauses.push(`[${srcCol}] = '${EscapeSQLString(ext.SourceSystemValue ?? DEFAULT_SOURCE_SYSTEM)}'`);
        }
        if (ext.MatchStatusField && ext.MatchedStatusValue) {
            const statusCol = ValidateMappedField(this.md, ext.EntityName, ext.MatchStatusField).Name;
            clauses.push(`[${statusCol}] = '${EscapeSQLString(ext.MatchedStatusValue)}'`);
        }
        return clauses;
    }

    private async findPersonIDsByExternalIdentity(apolloPersonID: string): Promise<(string | number)[]> {
        const ext = this.externalIdentity!;
        const extCol = ValidateMappedField(this.md, ext.EntityName, ext.ExternalIDField).Name;
        const clauses = [
            `LTRIM(RTRIM([${extCol}])) = '${EscapeSQLString(apolloPersonID)}'`,
            ...this.buildExternalIdentityStatusClauses(),
        ];
        const rows = await RunCompleteView(
            this.md,
            { EntityName: ext.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const exact = rows.filter((r) => NonEmptyString(r[ext.ExternalIDField]) === apolloPersonID);
        return extractUniqueIDs(exact, ext.PersonIDField);
    }

    private async findPeopleByApolloIDBatch(apolloPersonIDs: string[]): Promise<StoredPersonRecord[]> {
        if (this.externalIdentity) {
            const ext = this.externalIdentity;
            const clauses = [
                BuildTrimmedInPredicate(this.md, ext.EntityName, ext.ExternalIDField, apolloPersonIDs),
                ...this.buildExternalIdentityStatusClauses(),
            ];
            const rows = await RunCompleteView(
                this.md,
                { EntityName: ext.EntityName, ExtraFilter: clauses.join(' AND ') },
                this.user,
            );
            return this.hydratePeopleByIDs(extractUniqueIDs(rows, ext.PersonIDField));
        }
        if (!this.person.ApolloPersonIDField) return [];
        const filter = BuildTrimmedInPredicate(this.md, this.person.EntityName, this.person.ApolloPersonIDField, apolloPersonIDs);
        return this.queryAndHydratePeople(filter);
    }

    private async findPersonIDsByContactMethodLinkedIn(normalizedLinkedInPath: string): Promise<(string | number)[]> {
        const cm = this.contactMethod;
        const valCol = ValidateMappedField(this.md, cm.EntityName, cm.ValueField).Name;
        const clauses = [BuildLinkedInPrefilter(valCol, normalizedLinkedInPath)];
        if (cm.ContactTypeIDField && cm.LinkedInContactTypeID !== undefined) {
            clauses.push(BuildFieldPredicate(this.md, cm.EntityName, cm.ContactTypeIDField, cm.LinkedInContactTypeID));
        }
        const rows = await RunCompleteView(
            this.md,
            { EntityName: cm.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const matchingRows = rows.filter(
            (row) => NormalizeLinkedInURL(NonEmptyString(row[cm.ValueField])) === normalizedLinkedInPath,
        );
        return extractUniqueIDs(matchingRows, cm.PersonIDField);
    }

    private async findPersonIDsByContactMethodEmail(normalizedEmail: string): Promise<(string | number)[]> {
        const cm = this.contactMethod;
        const valCol = ValidateMappedField(this.md, cm.EntityName, cm.ValueField).Name;
        const clauses = [BuildCaseInsensitiveEqualsFilter(valCol, normalizedEmail)];
        if (cm.ContactTypeIDField && cm.EmailContactTypeID !== undefined) {
            clauses.push(BuildFieldPredicate(this.md, cm.EntityName, cm.ContactTypeIDField, cm.EmailContactTypeID));
        }
        const rows = await RunCompleteView(
            this.md,
            { EntityName: cm.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const exact = rows.filter((r) => NormalizeEmail(NonEmptyString(r[cm.ValueField])) === normalizedEmail);
        return extractUniqueIDs(exact, cm.PersonIDField);
    }

    private async queryPersonRows(filter: string): Promise<Record<string, unknown>[]> {
        return RunCompleteView(
            this.md,
            { EntityName: this.person.EntityName, ExtraFilter: filter },
            this.user,
        );
    }

    private async queryAndHydratePeople(filter: string): Promise<StoredPersonRecord[]> {
        const rows = await this.queryPersonRows(filter);
        return this.hydratePersonRows(rows);
    }

    private async hydratePeopleByIDs(personIDs: (string | number)[]): Promise<StoredPersonRecord[]> {
        if (personIDs.length === 0) return [];
        const info = RequireEntityInfo(this.md, this.person.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.hydratePeopleByIDs');
        const filter = BuildInPredicate(this.md, this.person.EntityName, pkName, personIDs);
        return this.queryAndHydratePeople(filter);
    }

    /** Batches related Relationship, ContactMethod, and ExternalIdentity reads across all people (M8). */
    private async hydratePersonRows(rows: Record<string, unknown>[]): Promise<StoredPersonRecord[]> {
        if (rows.length === 0) return [];
        const info = RequireEntityInfo(this.md, this.person.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'JunctionRelationshipStoreAdapter.hydratePersonRows');
        const personIDs = rows.map((row) => row[pkName] as string | number);

        const rel = this.relationship;
        const cm = this.contactMethod;
        const activeStatus = rel.ActiveStatusValue ?? DEFAULT_ACTIVE_STATUS;
        const relStatusCol = ValidateMappedField(this.md, rel.EntityName, rel.StatusField).Name;
        const relClauses = [
            BuildInPredicate(this.md, rel.EntityName, rel.PersonIDField, personIDs),
            `[${relStatusCol}] = '${EscapeSQLString(activeStatus)}'`,
        ];
        if (rel.RelationshipTypeIDField && rel.EmployeeRelationshipTypeID !== undefined) {
            relClauses.push(BuildFieldPredicate(this.md, rel.EntityName, rel.RelationshipTypeIDField, rel.EmployeeRelationshipTypeID));
        }

        const queries = [
            { EntityName: rel.EntityName, ExtraFilter: relClauses.join(' AND ') },
            { EntityName: cm.EntityName, ExtraFilter: BuildInPredicate(this.md, cm.EntityName, cm.PersonIDField, personIDs) },
        ];
        if (this.externalIdentity) {
            const extClauses = [
                BuildInPredicate(this.md, this.externalIdentity.EntityName, this.externalIdentity.PersonIDField, personIDs),
                ...this.buildExternalIdentityStatusClauses(),
            ];
            queries.push({ EntityName: this.externalIdentity.EntityName, ExtraFilter: extClauses.join(' AND ') });
        }

        const batchResults = await RunCompleteViews(this.md, queries, this.user);
        const relsByPerson = this.groupActiveRelationships(batchResults[0], activeStatus);
        const cmByPerson = this.groupContactMethods(batchResults[1]);
        const extByPerson = this.externalIdentity
            ? this.groupExternalIdentities(batchResults[2])
            : new Map<string, HydratedExternalIdentity>();

        return rows.map((row) => {
            const personID = row[pkName] as string | number;
            const key = CanonicalRecordKey(personID);
            return this.assembleStoredPerson(
                row,
                personID,
                relsByPerson.get(key) ?? [],
                cmByPerson.get(key) ?? { PrimaryEmail: null, PrimaryEmailCount: 0, HistoricalEmails: [], LinkedInURL: null },
                extByPerson.get(key) ?? { ApolloPersonID: null, ConflictingApolloPersonIDs: [], LastEnrichedAt: null },
            );
        });
    }

    private groupActiveRelationships(
        rows: Record<string, unknown>[],
        activeStatus: string,
    ): Map<string, StoredEmploymentRelationship[]> {
        const rel = this.relationship;
        const relInfo = RequireEntityInfo(this.md, rel.EntityName);
        const relPkName = SinglePrimaryKeyName(relInfo, 'JunctionRelationshipStoreAdapter.groupActiveRelationships');
        const grouped = new Map<string, StoredEmploymentRelationship[]>();

        for (const row of rows) {
            const personID = row[rel.PersonIDField] as string | number | null | undefined;
            if (personID == null) continue;
            const key = CanonicalRecordKey(personID);
            const list = grouped.get(key) ?? [];
            list.push({
                RelationshipID: row[relPkName] as string | number,
                PersonID: personID,
                OrganizationID: (row[rel.OrganizationIDField] as string | number | null | undefined) ?? null,
                OrganizationName: rel.OrganizationNameField ? NonEmptyString(row[rel.OrganizationNameField]) : null,
                Title: NonEmptyString(row[rel.TitleField]),
                StartDate: ParseOptionalDate(row[rel.StartDateField]),
                EndDate: ParseOptionalDate(row[rel.EndDateField]),
                Status: NonEmptyString(row[rel.StatusField]) ?? activeStatus,
                Source: rel.SourceField ? NonEmptyString(row[rel.SourceField]) : null,
            });
            grouped.set(key, list);
        }
        return grouped;
    }

    private groupContactMethods(rows: Record<string, unknown>[]): Map<string, HydratedContactMethods> {
        const cm = this.contactMethod;
        const grouped = new Map<string, HydratedContactMethods>();

        for (const row of rows) {
            const personID = row[cm.PersonIDField] as string | number | null | undefined;
            const value = NonEmptyString(row[cm.ValueField]);
            if (personID == null || !value) continue;

            const key = CanonicalRecordKey(personID);
            const bucket = grouped.get(key) ?? { PrimaryEmail: null, PrimaryEmailCount: 0, HistoricalEmails: [], LinkedInURL: null };
            const typeValue = cm.ContactTypeIDField ? row[cm.ContactTypeIDField] : undefined;

            if (this.hasLinkedInContactMethod() && RecordKeysEqual(typeValue as string | number | null, cm.LinkedInContactTypeID!)) {
                if (!bucket.LinkedInURL || Boolean(row[cm.IsPrimaryField])) {
                    bucket.LinkedInURL = value;
                }
                grouped.set(key, bucket);
                continue;
            }

            const isEmailRow =
                !cm.ContactTypeIDField ||
                cm.EmailContactTypeID === undefined ||
                RecordKeysEqual(typeValue as string | number | null, cm.EmailContactTypeID);
            if (!isEmailRow) continue;

            if (Boolean(row[cm.IsPrimaryField])) {
                bucket.PrimaryEmail = value;
                bucket.PrimaryEmailCount++;
            } else {
                bucket.HistoricalEmails.push(value);
            }
            grouped.set(key, bucket);
        }
        return grouped;
    }

    private groupExternalIdentities(rows: Record<string, unknown>[]): Map<string, HydratedExternalIdentity> {
        const ext = this.externalIdentity!;
        const grouped = new Map<string, HydratedExternalIdentity>();

        for (const row of rows) {
            const personID = row[ext.PersonIDField] as string | number | null | undefined;
            const extID = NonEmptyString(row[ext.ExternalIDField]);
            if (personID == null || !extID) continue;

            const key = CanonicalRecordKey(personID);
            const bucket = grouped.get(key) ?? {
                ApolloPersonID: null,
                ConflictingApolloPersonIDs: [],
                LastEnrichedAt: null,
            };

            if (!bucket.ConflictingApolloPersonIDs.includes(extID)) {
                bucket.ConflictingApolloPersonIDs.push(extID);
            }
            if (!bucket.ApolloPersonID) {
                bucket.ApolloPersonID = extID;
            }
            const enrichedAt = ext.LastEnrichedAtField ? ParseOptionalDate(row[ext.LastEnrichedAtField]) : null;
            if (enrichedAt && (!bucket.LastEnrichedAt || enrichedAt.getTime() > bucket.LastEnrichedAt.getTime())) {
                bucket.LastEnrichedAt = enrichedAt;
            }
            grouped.set(key, bucket);
        }
        return grouped;
    }

    private assembleStoredPerson(
        row: Record<string, unknown>,
        personID: string | number,
        activeRelationships: StoredEmploymentRelationship[],
        contactMethods: HydratedContactMethods,
        extInfo: HydratedExternalIdentity,
    ): StoredPersonRecord {
        const directEmail = this.person.PrimaryEmailField ? NonEmptyString(row[this.person.PrimaryEmailField]) : null;
        const directLinkedIn = this.person.LinkedInURLField ? NonEmptyString(row[this.person.LinkedInURLField]) : null;
        const directApolloID = this.person.ApolloPersonIDField ? NonEmptyString(row[this.person.ApolloPersonIDField]) : null;
        const directEnrichedAt = this.person.EnrichedAtField ? ParseOptionalDate(row[this.person.EnrichedAtField]) : null;
        const latestEnrichedAt = pickLatestDate(extInfo.LastEnrichedAt, directEnrichedAt);
        const supportsApolloID = !!this.externalIdentity || !!this.person.ApolloPersonIDField;
        const supportsLinkedIn = this.hasLinkedInContactMethod() || !!this.person.LinkedInURLField;
        const primaryEmailInHistory =
            contactMethods.PrimaryEmailCount === 1
                ? true
                : contactMethods.PrimaryEmailCount > 1 || directEmail !== null
                  ? false
                  : undefined;

        return {
            PersonID: personID,
            FirstName: NonEmptyString(row[this.person.FirstNameField]),
            LastName: NonEmptyString(row[this.person.LastNameField]),
            Title: NonEmptyString(row[this.person.TitleField]),
            PrimaryEmail: contactMethods.PrimaryEmail ?? directEmail,
            ...(primaryEmailInHistory !== undefined ? { PrimaryEmailInHistory: primaryEmailInHistory } : {}),
            HistoricalEmails: contactMethods.HistoricalEmails,
            ...(supportsApolloID ? { ApolloPersonID: extInfo.ApolloPersonID ?? directApolloID } : {}),
            ...(extInfo.ConflictingApolloPersonIDs.length > 1
                ? { ConflictingApolloPersonIDs: extInfo.ConflictingApolloPersonIDs }
                : {}),
            ...(supportsLinkedIn ? { LinkedInURL: contactMethods.LinkedInURL ?? directLinkedIn } : {}),
            ...(this.person.TwitterURLField ? { TwitterURL: NonEmptyString(row[this.person.TwitterURLField]) } : {}),
            ...(this.person.FacebookURLField ? { FacebookURL: NonEmptyString(row[this.person.FacebookURLField]) } : {}),
            ...(this.person.PhotoURLField ? { PhotoURL: NonEmptyString(row[this.person.PhotoURLField]) } : {}),
            ActiveRelationships: activeRelationships,
            EnrichedAt: latestEnrichedAt,
        };
    }

    // ─── ContactMethod & ExternalIdentity Upserts ────────────────────────────

    private hasLinkedInContactMethod(): boolean {
        return !!this.contactMethod.ContactTypeIDField && this.contactMethod.LinkedInContactTypeID !== undefined;
    }

    private async demotePrimaryEmailContactMethods(
        personID: string | number,
        keepPrimaryEmail: string,
    ): Promise<boolean> {
        const cm = this.contactMethod;
        const isPrimaryCol = ValidateMappedField(this.md, cm.EntityName, cm.IsPrimaryField).Name;
        const clauses = [
            BuildFieldPredicate(this.md, cm.EntityName, cm.PersonIDField, personID),
            `[${isPrimaryCol}] = 1`,
        ];
        if (cm.ContactTypeIDField && cm.EmailContactTypeID !== undefined) {
            clauses.push(BuildFieldPredicate(this.md, cm.EntityName, cm.ContactTypeIDField, cm.EmailContactTypeID));
        }
        const rows = await RunCompleteView(
            this.md,
            { EntityName: cm.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const keepNorm = NormalizeEmail(keepPrimaryEmail);
        const info = RequireEntityInfo(this.md, cm.EntityName);
        let keptOnePrimary = false;
        for (const row of rows) {
            const isTargetEmail = NormalizeEmail(NonEmptyString(row[cm.ValueField])) === keepNorm;
            if (isTargetEmail && !keptOnePrimary) {
                keptOnePrimary = true;
                continue;
            }
            const entity = await this.md.GetEntityObject<BaseEntity>(
                cm.EntityName,
                CompositeKey.FromEntityRecord(info, row),
                this.user,
            );
            entity.Set(cm.IsPrimaryField, false);
            if (cm.LabelField && cm.FormerEmailLabel) {
                entity.Set(cm.LabelField, cm.FormerEmailLabel);
            }
            const ok = await SaveEntityOrLog(entity, `${cm.EntityName} demote email`);
            if (!ok) return false;
        }
        return true;
    }

    private async upsertEmailContactMethod(
        personID: string | number,
        email: string,
        isPrimary: boolean,
    ): Promise<boolean> {
        const cm = this.contactMethod;
        const valCol = ValidateMappedField(this.md, cm.EntityName, cm.ValueField).Name;
        const normalized = NormalizeEmail(email) ?? email.trim().toLowerCase();
        const clauses = [
            BuildFieldPredicate(this.md, cm.EntityName, cm.PersonIDField, personID),
            BuildCaseInsensitiveEqualsFilter(valCol, normalized),
        ];
        if (cm.ContactTypeIDField && cm.EmailContactTypeID !== undefined) {
            clauses.push(BuildFieldPredicate(this.md, cm.EntityName, cm.ContactTypeIDField, cm.EmailContactTypeID));
        }
        const rows = await RunCompleteView(
            this.md,
            { EntityName: cm.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const info = RequireEntityInfo(this.md, cm.EntityName);
        let entity: BaseEntity;
        if (rows.length > 0) {
            if (isPrimary && rows.some((r) => Boolean(r[cm.IsPrimaryField]))) return true;
            if (!isPrimary && rows.every((r) => !Boolean(r[cm.IsPrimaryField]))) return true;
            entity = await this.md.GetEntityObject<BaseEntity>(
                cm.EntityName,
                CompositeKey.FromEntityRecord(info, rows[0]),
                this.user,
            );
        } else {
            entity = await this.md.GetEntityObject<BaseEntity>(cm.EntityName, this.user);
            entity.NewRecord();
            entity.Set(cm.PersonIDField, personID);
            entity.Set(cm.ValueField, email);
            if (cm.ContactTypeIDField && cm.EmailContactTypeID !== undefined) {
                entity.Set(cm.ContactTypeIDField, cm.EmailContactTypeID);
            }
        }
        entity.Set(cm.IsPrimaryField, isPrimary);
        if (cm.LabelField) {
            const label = isPrimary ? cm.WorkEmailLabel : cm.FormerEmailLabel;
            if (label) entity.Set(cm.LabelField, label);
        }
        return SaveEntityOrLog(entity, `${cm.EntityName} email upsert`);
    }

    private async upsertLinkedInContactMethod(personID: string | number, linkedInURL: string): Promise<boolean> {
        const cm = this.contactMethod;
        const normalized = NormalizeLinkedInURL(linkedInURL);
        const clauses = [
            BuildFieldPredicate(this.md, cm.EntityName, cm.PersonIDField, personID),
            BuildFieldPredicate(this.md, cm.EntityName, cm.ContactTypeIDField!, cm.LinkedInContactTypeID!),
        ];
        const rows = await RunCompleteView(
            this.md,
            { EntityName: cm.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const info = RequireEntityInfo(this.md, cm.EntityName);

        // Demote any other primary LinkedIn ContactMethod so a person never holds two primary LinkedIn rows (H4).
        let alreadyExistsPrimary = false;
        for (const row of rows) {
            const rowNorm = NormalizeLinkedInURL(NonEmptyString(row[cm.ValueField]));
            const sameProfile = normalized !== null && rowNorm === normalized;
            const isPrimary = Boolean(row[cm.IsPrimaryField]);
            if (sameProfile) {
                if (isPrimary) {
                    alreadyExistsPrimary = true;
                    continue;
                }
                const entity = await this.md.GetEntityObject<BaseEntity>(
                    cm.EntityName,
                    CompositeKey.FromEntityRecord(info, row),
                    this.user,
                );
                entity.Set(cm.IsPrimaryField, true);
                const ok = await SaveEntityOrLog(entity, `${cm.EntityName} promote LinkedIn`);
                if (!ok) return false;
                alreadyExistsPrimary = true;
            } else if (isPrimary) {
                const entity = await this.md.GetEntityObject<BaseEntity>(
                    cm.EntityName,
                    CompositeKey.FromEntityRecord(info, row),
                    this.user,
                );
                entity.Set(cm.IsPrimaryField, false);
                const ok = await SaveEntityOrLog(entity, `${cm.EntityName} demote LinkedIn`);
                if (!ok) return false;
            }
        }
        if (alreadyExistsPrimary) return true;

        const entity = await this.md.GetEntityObject<BaseEntity>(cm.EntityName, this.user);
        entity.NewRecord();
        entity.Set(cm.PersonIDField, personID);
        entity.Set(cm.ContactTypeIDField!, cm.LinkedInContactTypeID!);
        entity.Set(cm.ValueField, linkedInURL);
        entity.Set(cm.IsPrimaryField, true);
        return SaveEntityOrLog(entity, `${cm.EntityName} LinkedIn upsert`);
    }

    private async upsertExternalIdentity(
        personID: string | number,
        apolloPersonID: string,
        enrichedAt: Date,
    ): Promise<boolean> {
        const ext = this.externalIdentity!;
        const clauses = [
            BuildFieldPredicate(this.md, ext.EntityName, ext.PersonIDField, personID),
            ...this.buildExternalIdentityStatusClauses(),
        ];
        const rows = await RunCompleteView(
            this.md,
            { EntityName: ext.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const info = RequireEntityInfo(this.md, ext.EntityName);

        // Refuse to overwrite an existing matched external identity with a different Apollo ID (H2/H3).
        const existingConflict = rows.find((r) => {
            const existingID = NonEmptyString(r[ext.ExternalIDField]);
            return existingID !== null && existingID !== apolloPersonID.trim();
        });
        if (existingConflict) {
            throw new Error(
                `Refusing to overwrite existing ApolloPersonID '${String(existingConflict[ext.ExternalIDField])}' with '${apolloPersonID}' for person '${String(personID)}'`,
            );
        }

        const matchingRow = rows.find((r) => NonEmptyString(r[ext.ExternalIDField]) === apolloPersonID.trim());
        let entity: BaseEntity;
        if (matchingRow) {
            entity = await this.md.GetEntityObject<BaseEntity>(
                ext.EntityName,
                CompositeKey.FromEntityRecord(info, matchingRow),
                this.user,
            );
        } else {
            entity = await this.md.GetEntityObject<BaseEntity>(ext.EntityName, this.user);
            entity.NewRecord();
            entity.Set(ext.PersonIDField, personID);
            if (ext.SourceSystemField) {
                entity.Set(ext.SourceSystemField, ext.SourceSystemValue ?? DEFAULT_SOURCE_SYSTEM);
            }
        }
        entity.Set(ext.ExternalIDField, apolloPersonID);
        if (ext.MatchStatusField && ext.MatchedStatusValue) {
            entity.Set(ext.MatchStatusField, ext.MatchedStatusValue);
        }
        SetFieldIfMapped(entity, ext.LastEnrichedAtField, enrichedAt);
        return SaveEntityOrLog(entity, `${ext.EntityName} external identity upsert`);
    }

    private async touchExternalIdentityTimestamp(personID: string | number, enrichedAt: Date): Promise<boolean> {
        const ext = this.externalIdentity!;
        if (!ext.LastEnrichedAtField) return true;
        const clauses = [
            BuildFieldPredicate(this.md, ext.EntityName, ext.PersonIDField, personID),
            ...this.buildExternalIdentityStatusClauses(),
        ];
        const rows = await RunCompleteView(
            this.md,
            { EntityName: ext.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const info = RequireEntityInfo(this.md, ext.EntityName);
        for (const row of rows) {
            const entity = await this.md.GetEntityObject<BaseEntity>(
                ext.EntityName,
                CompositeKey.FromEntityRecord(info, row),
                this.user,
            );
            entity.Set(ext.LastEnrichedAtField, enrichedAt);
            const ok = await SaveEntityOrLog(entity, `${ext.EntityName} refresh timestamp`);
            if (!ok) return false;
        }
        return true;
    }
}

function pushUniqueKey(list: (string | number)[], id: string | number): void {
    if (!list.some((existing) => RecordKeysEqual(existing, id))) {
        list.push(id);
    }
}

function extractUniqueIDs(rows: Record<string, unknown>[], fieldName: string): (string | number)[] {
    const ids: (string | number)[] = [];
    for (const row of rows) {
        const value = row[fieldName] as string | number | null | undefined;
        if (value != null) pushUniqueKey(ids, value);
    }
    return ids;
}

function pickLatestDate(a: Date | null, b: Date | null): Date | null {
    if (!a) return b;
    if (!b) return a;
    return a.getTime() >= b.getTime() ? a : b;
}
