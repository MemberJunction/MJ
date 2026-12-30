import { BaseEntity, CompositeKey, IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import * as Config from '../config.js';
import type {
    AccountEntityFields,
    ContactEducationHistoryEntityFields,
    ContactEntityFields,
} from '../generic/apollo.types.js';
import type { ApolloEducationEntry, ApolloEmploymentEntry } from '../people/ApolloPeopleClient.js';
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
    SaveEntityOrLog,
    SetFieldIfMapped,
    SinglePrimaryKeyName,
    TruncateToColumnLength,
    ValidateMappedField,
} from './apollo-entity-helpers.js';
import { AmbiguousOrganizationError } from './ApolloPersonSyncEngine.js';
import type {
    ContactEmailHistoryEntityFields,
    CreateEmploymentRelationshipInput,
    CreatePersonStoreInput,
    CreatePersonStoreResult,
    EndEmploymentRelationshipsInput,
    HistorySyncResult,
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

/** Optional employment history entity mapping for flat-FK contact stores. */
export interface FlatFKEmploymentHistoryMapping {
    EntityName: string;
    ContactIDFieldName: string;
    OrganizationFieldName: string;
    TitleFieldName: string;
    StartDateFieldName?: string;
    EndDateFieldName?: string;
    IsCurrentFieldName?: string;
}

/** Optional education history entity mapping for flat-FK contact stores. */
export interface FlatFKEducationHistoryMapping {
    EntityName: string;
    ContactIDFieldName: string;
    InstitutionFieldName: string;
    DegreeFieldName: string;
    GradeLevelFieldName?: string;
    StartDateFieldName?: string;
    EndDateFieldName?: string;
    IsCurrentFieldName?: string;
    /** Parse GradeLevel as integer (defaulting invalid/null to 0) to match legacy accounts schema. */
    ParseGradeLevelAsInteger?: boolean;
}

/** Contact entity mapping accepted by {@link FlatFKContactStoreAdapter}. */
export interface FlatFKContactMapping {
    EntityName: string;
    EmailField: string;
    FirstNameField: string;
    LastNameField: string;
    TitleField: string;
    EnrichedAtField: string;
    AccountIDField?: string;
    AccountNameField?: string;
    EmailSourceField?: string;
    ActivityCountField?: string;
    ApolloPersonIDField?: string;
    LinkedInField?: string;
    TwitterField?: string;
    FacebookField?: string;
    ProfilePictureURLField?: string;
}

/** Full configuration for {@link FlatFKContactStoreAdapter}. */
export interface FlatFKContactStoreConfig {
    Md: IMetadataProvider;
    User: UserInfo;
    Contact?: FlatFKContactMapping | null;
    Account?: AccountEntityFields | null;
    EmailHistory?: ContactEmailHistoryEntityFields | null;
    EmploymentHistory?: FlatFKEmploymentHistoryMapping | null;
    EducationHistory?: FlatFKEducationHistoryMapping | null;
    /** Optional custom transaction runner (defaults to strict `DefaultTransactionRunner(Md, true)`). */
    TransactionRunner?: SyncTransactionRunner;
}

/** Converts legacy {@link ContactEntityFields} into a {@link FlatFKContactMapping}. */
export function ContactMappingFromLegacy(legacy: ContactEntityFields): FlatFKContactMapping {
    return {
        EntityName: legacy.EntityName,
        EmailField: legacy.EmailField,
        FirstNameField: legacy.FirstNameField,
        LastNameField: legacy.LastNameField,
        TitleField: legacy.TitleField,
        EnrichedAtField: legacy.EnrichedAtField,
        AccountIDField: legacy.AccountIDField,
        EmailSourceField: legacy.EmailSourceField,
        ActivityCountField: legacy.ActivityCountField,
        ApolloPersonIDField: legacy.ApolloPersonIDField,
        LinkedInField: legacy.LinkedInField,
        TwitterField: legacy.TwitterField,
        FacebookField: legacy.FacebookField,
        ProfilePictureURLField: legacy.ProfilePictureURLField,
    };
}

/** Converts legacy {@link ContactEducationHistoryEntityFields} into a {@link FlatFKEducationHistoryMapping}. */
export function EducationMappingFromLegacy(
    legacy: ContactEducationHistoryEntityFields | null | undefined,
): FlatFKEducationHistoryMapping | null {
    if (!legacy) return null;
    return {
        EntityName: legacy.EntityName,
        ContactIDFieldName: legacy.ContactIDField,
        InstitutionFieldName: legacy.InstitutionField,
        DegreeFieldName: legacy.DegreeField,
        GradeLevelFieldName: legacy.GradeLevelField,
        StartDateFieldName: legacy.StartDateField,
        EndDateFieldName: legacy.EndDateField,
        IsCurrentFieldName: legacy.IsCurrentField,
        ParseGradeLevelAsInteger: true,
    };
}

/**
 * Default {@link IApolloPersonStoreAdapter} for flat-FK `Contact` ↔ `Account` schemas.
 *
 * Enforces strict metadata-validated SQL predicates, uncapped completeness-checked identity reads,
 * atomic transactions, single-primary email history rotation, return-employment history safety,
 * and strict zero-write idempotency on unmapped columns.
 */
export class FlatFKContactStoreAdapter implements IApolloPersonStoreAdapter {
    private readonly md: IMetadataProvider;
    private readonly user: UserInfo;
    private readonly contactMapping: FlatFKContactMapping | null;
    private readonly account: AccountEntityFields | null;
    private readonly emailHistory: ContactEmailHistoryEntityFields | null;
    private readonly employmentHistory: FlatFKEmploymentHistoryMapping | null;
    private readonly educationHistory: FlatFKEducationHistoryMapping | null;
    private readonly txRunner: SyncTransactionRunner;

    public constructor(config: FlatFKContactStoreConfig) {
        this.md = config.Md;
        this.user = config.User;
        this.contactMapping = config.Contact ?? null;
        this.account = config.Account ?? null;
        this.emailHistory = config.EmailHistory ?? null;
        this.employmentHistory = config.EmploymentHistory ?? null;
        this.educationHistory = config.EducationHistory ?? null;
        this.txRunner = config.TransactionRunner ?? DefaultTransactionRunner(config.Md, true);
    }

    private get contact(): FlatFKContactMapping {
        if (!this.contactMapping) {
            throw new Error('FlatFKContactStoreAdapter: Contact mapping is required for person operations');
        }
        return this.contactMapping;
    }

    public get LockScope(): object {
        return this.md;
    }

    public get SupportsOrganizationAffiliation(): boolean {
        return Boolean(this.contactMapping?.AccountIDField);
    }

    public RunInTransaction<T>(work: () => Promise<T>): Promise<T> {
        return this.txRunner(work);
    }

    // ─── Cross-Org Identity Lookups ──────────────────────────────────────────

    public async FindByApolloPersonID(apolloPersonID: string): Promise<StoredPersonRecord[]> {
        const fieldName = this.contact.ApolloPersonIDField;
        if (!fieldName) return [];
        const col = ValidateMappedField(this.md, this.contact.EntityName, fieldName).Name;
        const trimmed = apolloPersonID.trim();
        const filter = `LTRIM(RTRIM([${col}])) = '${EscapeSQLString(trimmed)}'`;
        const candidates = await this.queryContacts(filter);
        return candidates.filter((p) => p.ApolloPersonID?.trim() === trimmed);
    }

    public async FindByNormalizedLinkedInURL(normalizedLinkedInPath: string): Promise<StoredPersonRecord[]> {
        const fieldName = this.contact.LinkedInField;
        if (!fieldName) return [];
        const col = ValidateMappedField(this.md, this.contact.EntityName, fieldName).Name;
        const filter = BuildLinkedInPrefilter(col, normalizedLinkedInPath);
        const candidates = await this.queryContacts(filter);
        return candidates.filter((person) => NormalizeLinkedInURL(person.LinkedInURL) === normalizedLinkedInPath);
    }

    public async FindByEmail(normalizedEmail: string): Promise<StoredPersonRecord[]> {
        const col = ValidateMappedField(this.md, this.contact.EntityName, this.contact.EmailField).Name;
        const directFilter = BuildCaseInsensitiveEqualsFilter(col, normalizedEmail);
        const directMatches = (await this.queryContacts(directFilter)).filter(
            (p) => NormalizeEmail(p.PrimaryEmail) === normalizedEmail,
        );
        const historicalMatches = await this.findContactsByHistoricalEmail(normalizedEmail);
        return DedupeStoredPeople([...directMatches, ...historicalMatches]);
    }

    public async FindByNormalizedName(
        normalizedFirstName: string,
        normalizedLastName: string,
    ): Promise<StoredPersonRecord[]> {
        const firstCol = ValidateMappedField(this.md, this.contact.EntityName, this.contact.FirstNameField).Name;
        const lastCol = ValidateMappedField(this.md, this.contact.EntityName, this.contact.LastNameField).Name;
        const filter = `${BuildNormalizedNameFilter(firstCol, normalizedFirstName)} AND ${BuildNormalizedNameFilter(lastCol, normalizedLastName)}`;
        const candidates = await this.queryContacts(filter);
        return candidates.filter((p) => {
            const norm = NormalizePersonName(p.FirstName, p.LastName);
            return norm !== null && norm.FirstName === normalizedFirstName && norm.LastName === normalizedLastName;
        });
    }

    public async LoadPersonByID(personID: string | number): Promise<StoredPersonRecord | null> {
        try {
            const entity = await LoadEntityBySingleKey(this.md, this.contact.EntityName, personID, this.user);
            const emailsByPerson = await this.batchLoadHistoricalEmails([personID]);
            const emailInfo = emailsByPerson.get(CanonicalRecordKey(personID)) ?? { Emails: [], PrimaryCount: 0 };
            return this.mapContactEntity(entity, personID, emailInfo);
        } catch {
            return null;
        }
    }

    // ─── Person Mutations ────────────────────────────────────────────────────

    public async CreatePerson(input: CreatePersonStoreInput): Promise<CreatePersonStoreResult> {
        const info = RequireEntityInfo(this.md, this.contact.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'FlatFKContactStoreAdapter.CreatePerson');
        const entity = await this.md.GetEntityObject<BaseEntity>(this.contact.EntityName, this.user);
        entity.NewRecord();

        if (this.contact.AccountIDField && input.OrganizationID != null) {
            entity.Set(this.contact.AccountIDField, input.OrganizationID);
        }
        SetFieldIfMapped(entity, this.contact.AccountNameField, input.OrganizationName);
        SetFieldIfMapped(entity, this.contact.ActivityCountField, 0);
        SetFieldIfMapped(entity, this.contact.EmailSourceField, Config.EmailSourceName);
        entity.Set(this.contact.FirstNameField, input.FirstName);
        entity.Set(this.contact.LastNameField, input.LastName);
        entity.Set(this.contact.TitleField, input.Title);
        if (input.PrimaryEmail) entity.Set(this.contact.EmailField, input.PrimaryEmail);
        SetFieldIfMapped(entity, this.contact.ApolloPersonIDField, input.ApolloPersonID);
        SetFieldIfMapped(entity, this.contact.LinkedInField, input.LinkedInURL);
        SetFieldIfMapped(entity, this.contact.TwitterField, input.TwitterURL);
        SetFieldIfMapped(entity, this.contact.FacebookField, input.FacebookURL);
        SetFieldIfMapped(entity, this.contact.ProfilePictureURLField, input.PhotoURL);
        entity.Set(this.contact.EnrichedAtField, input.EnrichedAt);

        const saved = await SaveEntityOrLog(entity, `${this.contact.EntityName} create`);
        if (!saved) {
            throw new Error(`Error creating ${this.contact.EntityName}: ${entity.LatestResult?.CompleteMessage ?? 'no details'}`);
        }
        const personID = entity.Get(pkName) as string | number;

        if (this.emailHistory && input.PrimaryEmail) {
            const ok = await this.upsertEmailHistoryRow(personID, input.PrimaryEmail, true, input.EnrichedAt);
            if (!ok) {
                throw new Error(`Failed to record initial primary email history for contact '${String(personID)}'`);
            }
        }

        return { PersonID: personID, RelationshipID: input.OrganizationID != null ? personID : null };
    }

    public async UpdatePersonFields(personID: string | number, fields: PersonFieldPatch): Promise<boolean> {
        const entity = await LoadEntityBySingleKey(this.md, this.contact.EntityName, personID, this.user);
        this.applyPersonPatch(entity, fields);
        return SaveEntityOrLog(entity, `${this.contact.EntityName} update`);
    }

    public async RotatePrimaryEmail(input: RotatePrimaryEmailInput): Promise<boolean> {
        const entity = await LoadEntityBySingleKey(this.md, this.contact.EntityName, input.PersonID, this.user);
        entity.Set(this.contact.EmailField, input.NewEmail);
        const saved = await SaveEntityOrLog(entity, `${this.contact.EntityName} email rotation`);
        if (!saved) return false;

        if (this.emailHistory) {
            // Demote ALL currently primary email history rows except NewEmail (enforces single primary).
            const demoted = await this.demoteAllPrimaryEmailHistory(input.PersonID, input.NewEmail);
            if (!demoted) return false;

            if (input.PreviousEmail && NormalizeEmail(input.PreviousEmail) !== NormalizeEmail(input.NewEmail)) {
                const prevOk = await this.upsertEmailHistoryRow(input.PersonID, input.PreviousEmail, false, input.RecordedAt);
                if (!prevOk) return false;
            }
            const nextOk = await this.upsertEmailHistoryRow(input.PersonID, input.NewEmail, true, input.RecordedAt);
            if (!nextOk) return false;
        }
        return true;
    }

    public async EndEmploymentRelationships(input: EndEmploymentRelationshipsInput): Promise<boolean> {
        if (this.employmentHistory) {
            if (!this.employmentHistory.IsCurrentFieldName && !this.employmentHistory.EndDateFieldName) {
                throw new Error(
                    `FlatFKContactStoreAdapter: EmploymentHistory '${this.employmentHistory.EntityName}' requires IsCurrentFieldName or EndDateFieldName to end prior employment`,
                );
            }
            const endedHistory = await this.endCurrentFlatEmploymentHistory(input.PersonID, input.EndDate);
            if (!endedHistory) return false;
        }
        return true;
    }

    public async CreateEmploymentRelationship(
        input: CreateEmploymentRelationshipInput,
    ): Promise<string | number | null> {
        if (this.contact.AccountIDField) {
            const entity = await LoadEntityBySingleKey(this.md, this.contact.EntityName, input.PersonID, this.user);
            entity.Set(this.contact.AccountIDField, input.OrganizationID);
            if (this.contact.AccountNameField && input.OrganizationName) {
                entity.Set(this.contact.AccountNameField, input.OrganizationName);
            }
            if (input.Title) {
                entity.Set(this.contact.TitleField, input.Title);
            }
            const saved = await SaveEntityOrLog(entity, `${this.contact.EntityName} employer move`);
            if (!saved) {
                throw new Error(`Failed to update ${this.contact.AccountIDField} for contact '${String(input.PersonID)}'`);
            }
        }

        if (this.employmentHistory) {
            const orgName = await this.resolveMoveOrganizationName(input.OrganizationID, input.OrganizationName);
            const entry: ApolloEmploymentEntry = {
                OrganizationName: orgName,
                ApolloOrganizationID: null,
                OrganizationDomain: null,
                Title: input.Title,
                StartDate: input.StartDate.toISOString().slice(0, 10),
                EndDate: null,
                IsCurrent: true,
            };
            const res = await this.upsertSingleEmploymentHistory(input.PersonID, entry);
            if (!res.Success) {
                throw new Error(`Failed to create employment history row for contact '${String(input.PersonID)}'`);
            }
        }
        return input.PersonID;
    }

    public async UpdateActiveRelationshipTitle(
        relationshipID: string | number,
        newTitle: string | null,
    ): Promise<boolean> {
        const entity = await LoadEntityBySingleKey(this.md, this.contact.EntityName, relationshipID, this.user);
        entity.Set(this.contact.TitleField, newTitle);
        return SaveEntityOrLog(entity, `${this.contact.EntityName} title update`);
    }

    // ─── Histories ───────────────────────────────────────────────────────────

    public async SyncEmploymentHistory(
        personID: string | number,
        entries: ApolloEmploymentEntry[],
    ): Promise<HistorySyncResult> {
        if (!this.employmentHistory || entries.length === 0) return { Success: true, Changed: false };
        let allOk = true;
        let anyChanged = false;
        for (const entry of entries) {
            const res = await this.upsertSingleEmploymentHistory(personID, entry);
            allOk = allOk && res.Success;
            anyChanged = anyChanged || res.Changed;
        }
        return { Success: allOk, Changed: anyChanged };
    }

    public async SyncEducationHistory(
        personID: string | number,
        entries: ApolloEducationEntry[],
    ): Promise<HistorySyncResult> {
        if (!this.educationHistory || entries.length === 0) return { Success: true, Changed: false };
        let allOk = true;
        let anyChanged = false;
        for (const entry of entries) {
            const res = await this.upsertSingleEducationHistory(personID, entry);
            allOk = allOk && res.Success;
            anyChanged = anyChanged || res.Changed;
        }
        return { Success: allOk, Changed: anyChanged };
    }

    // ─── Organization Enrichment & Discovery Delta ───────────────────────────

    public async ResolveOrganizationID(organization: {
        ApolloOrganizationID: string | null;
        Name: string | null;
        Domain: string | null;
    }): Promise<string | number | null> {
        if (!this.account || !organization.Domain) return null;
        const domainCol = ValidateMappedField(this.md, this.account.EntityName, this.account.DomainField).Name;
        const normalizedDomain = organization.Domain.trim().toLowerCase();
        const filter = BuildCaseInsensitiveEqualsFilter(domainCol, normalizedDomain);
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.account.EntityName, ExtraFilter: filter },
            this.user,
        );
        const exact = rows.filter(
            (r) => NonEmptyString(r[this.account!.DomainField])?.toLowerCase() === normalizedDomain,
        );
        if (exact.length === 0) return null;
        if (exact.length > 1) {
            throw new AmbiguousOrganizationError(
                `Multiple organizations match domain '${normalizedDomain}' in '${this.account.EntityName}'`,
                exact.map((r) => r[this.account!.AccountIDField] as string | number),
            );
        }
        return (exact[0][this.account.AccountIDField] as string | number) ?? null;
    }

    public async LoadOrganization(organizationID: string | number): Promise<StoredOrganizationRecord | null> {
        if (!this.account) return null;
        const info = RequireEntityInfo(this.md, this.account.EntityName);
        if (
            info.PrimaryKeys.length === 1 &&
            info.FirstPrimaryKey.Name.toLowerCase() === this.account.AccountIDField.toLowerCase() // first-pk-ok: single PK checked above
        ) {
            try {
                const entity = await LoadEntityBySingleKey(this.md, this.account.EntityName, organizationID, this.user);
                return this.mapOrganizationEntity(entity, organizationID);
            } catch {
                return null;
            }
        }
        const filter = BuildFieldPredicate(this.md, this.account.EntityName, this.account.AccountIDField, organizationID);
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.account.EntityName, ExtraFilter: filter },
            this.user,
        );
        if (rows.length === 0) return null;
        if (rows.length > 1) {
            throw new AmbiguousOrganizationError(
                `Multiple rows match ${this.account.AccountIDField}='${String(organizationID)}' in '${this.account.EntityName}'`,
                [organizationID],
            );
        }
        return this.mapOrganizationRow(rows[0]);
    }

    public async UpdateOrganizationFields(
        organizationID: string | number,
        fields: OrganizationFieldPatch,
    ): Promise<boolean> {
        if (!this.account) return false;
        const info = RequireEntityInfo(this.md, this.account.EntityName);
        let entity: BaseEntity;
        if (
            info.PrimaryKeys.length === 1 &&
            info.FirstPrimaryKey.Name.toLowerCase() === this.account.AccountIDField.toLowerCase() // first-pk-ok: single PK checked above
        ) {
            entity = await LoadEntityBySingleKey(this.md, this.account.EntityName, organizationID, this.user);
        } else {
            const filter = BuildFieldPredicate(this.md, this.account.EntityName, this.account.AccountIDField, organizationID);
            const rows = await RunCompleteView(
                this.md,
                { EntityName: this.account.EntityName, ExtraFilter: filter },
                this.user,
            );
            if (rows.length === 0) {
                LogError(`Organization '${String(organizationID)}' not found in '${this.account.EntityName}'`);
                return false;
            }
            if (rows.length > 1) {
                throw new AmbiguousOrganizationError(
                    `Multiple rows match ${this.account.AccountIDField}='${String(organizationID)}' in '${this.account.EntityName}'`,
                    [organizationID],
                );
            }
            entity = await this.md.GetEntityObject<BaseEntity>(
                this.account.EntityName,
                CompositeKey.FromEntityRecord(info, rows[0]),
                this.user,
            );
        }
        this.applyOrganizationPatch(entity, fields);
        return SaveEntityOrLog(entity, `${this.account.EntityName} organization update`);
    }

    public async FindRecentExternalMatches(apolloPersonIDs: string[]): Promise<RecentExternalMatchInfo[]> {
        const field = this.contact.ApolloPersonIDField;
        if (!field || apolloPersonIDs.length === 0) return [];
        const filter = BuildTrimmedInPredicate(this.md, this.contact.EntityName, field, apolloPersonIDs);
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.contact.EntityName, ExtraFilter: filter },
            this.user,
        );
        const info = RequireEntityInfo(this.md, this.contact.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'FlatFKContactStoreAdapter.FindRecentExternalMatches');
        const requested = new Set(apolloPersonIDs.map((id) => id.trim()));

        return rows
            .map((row) => ({
                ApolloPersonID: NonEmptyString(row[field]),
                PersonID: row[pkName] as string | number,
                ActiveOrganizationID: this.contact.AccountIDField
                    ? ((row[this.contact.AccountIDField] as string | number | null | undefined) ?? null)
                    : null,
                Title: NonEmptyString(row[this.contact.TitleField]),
                LastEnrichedAt: ParseOptionalDate(row[this.contact.EnrichedAtField]),
            }))
            .filter((r): r is RecentExternalMatchInfo => r.ApolloPersonID !== null && requested.has(r.ApolloPersonID));
    }

    // ─── Internal Query & Mapping Helpers ────────────────────────────────────

    private async queryContacts(filter: string): Promise<StoredPersonRecord[]> {
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.contact.EntityName, ExtraFilter: filter },
            this.user,
        );
        if (rows.length === 0) return [];
        const info = RequireEntityInfo(this.md, this.contact.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'FlatFKContactStoreAdapter.queryContacts');
        const personIDs = rows.map((row) => row[pkName] as string | number);
        const historicalByPerson = await this.batchLoadHistoricalEmails(personIDs);

        return rows.map((row) => {
            const personID = row[pkName] as string | number;
            const emailInfo = historicalByPerson.get(CanonicalRecordKey(personID)) ?? { Emails: [], PrimaryCount: 0 };
            return this.mapContactRow(row, personID, emailInfo);
        });
    }

    private async findContactsByHistoricalEmail(normalizedEmail: string): Promise<StoredPersonRecord[]> {
        if (!this.emailHistory) return [];
        const emailCol = ValidateMappedField(this.md, this.emailHistory.EntityName, this.emailHistory.EmailField).Name;
        const filter = BuildCaseInsensitiveEqualsFilter(emailCol, normalizedEmail);
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.emailHistory.EntityName, ExtraFilter: filter },
            this.user,
        );
        const contactIDs: (string | number)[] = [];
        for (const row of rows) {
            if (NormalizeEmail(NonEmptyString(row[this.emailHistory.EmailField])) !== normalizedEmail) continue;
            const id = row[this.emailHistory.ContactIDField] as string | number | null | undefined;
            if (id != null && !contactIDs.some((existing) => RecordKeysEqual(existing, id))) {
                contactIDs.push(id);
            }
        }
        if (contactIDs.length === 0) return [];
        const info = RequireEntityInfo(this.md, this.contact.EntityName);
        const pkName = SinglePrimaryKeyName(info, 'FlatFKContactStoreAdapter.findContactsByHistoricalEmail');
        return this.queryContacts(BuildInPredicate(this.md, this.contact.EntityName, pkName, contactIDs));
    }

    private async batchLoadHistoricalEmails(
        personIDs: (string | number)[],
    ): Promise<Map<string, { Emails: string[]; PrimaryCount: number }>> {
        const grouped = new Map<string, { Emails: string[]; PrimaryCount: number }>();
        if (!this.emailHistory || personIDs.length === 0) return grouped;
        const filter = BuildInPredicate(
            this.md,
            this.emailHistory.EntityName,
            this.emailHistory.ContactIDField,
            personIDs,
        );
        const rows = await RunCompleteView(
            this.md,
            { EntityName: this.emailHistory.EntityName, ExtraFilter: filter },
            this.user,
        );
        for (const row of rows) {
            const personID = row[this.emailHistory.ContactIDField] as string | number | null | undefined;
            const email = NonEmptyString(row[this.emailHistory.EmailField]);
            if (personID == null || !email) continue;
            const key = CanonicalRecordKey(personID);
            const bucket = grouped.get(key) ?? { Emails: [], PrimaryCount: 0 };
            bucket.Emails.push(email);
            if (Boolean(row[this.emailHistory.IsPrimaryField])) {
                bucket.PrimaryCount++;
            }
            grouped.set(key, bucket);
        }
        return grouped;
    }

    private mapContactEntity(
        entity: BaseEntity,
        personID: string | number,
        emailInfo: { Emails: string[]; PrimaryCount: number },
    ): StoredPersonRecord {
        return this.mapContactValues((f) => (f ? entity.Get(f) : undefined), personID, emailInfo);
    }

    private mapContactRow(
        row: Record<string, unknown>,
        personID: string | number,
        emailInfo: { Emails: string[]; PrimaryCount: number },
    ): StoredPersonRecord {
        return this.mapContactValues((f) => (f ? row[f] : undefined), personID, emailInfo);
    }

    private mapContactValues(
        read: (fieldName: string | undefined) => unknown,
        personID: string | number,
        emailInfo: { Emails: string[]; PrimaryCount: number },
    ): StoredPersonRecord {
        const accountID = this.contact.AccountIDField
            ? ((read(this.contact.AccountIDField) as string | number | null | undefined) ?? null)
            : null;
        const accountName = NonEmptyString(read(this.contact.AccountNameField));
        const title = NonEmptyString(read(this.contact.TitleField));
        const activeRelationships: StoredEmploymentRelationship[] =
            accountID != null
                ? [
                      {
                          RelationshipID: personID,
                          PersonID: personID,
                          OrganizationID: accountID,
                          OrganizationName: accountName,
                          Title: title,
                          StartDate: null,
                          EndDate: null,
                          Status: 'Active',
                      },
                  ]
                : [];
        const primaryEmail = NonEmptyString(read(this.contact.EmailField));
        const primaryEmailInHistory =
            this.emailHistory && (emailInfo.PrimaryCount > 1 || (emailInfo.PrimaryCount === 0 && primaryEmail !== null))
                ? false
                : undefined;

        return {
            PersonID: personID,
            FirstName: NonEmptyString(read(this.contact.FirstNameField)),
            LastName: NonEmptyString(read(this.contact.LastNameField)),
            Title: title,
            PrimaryEmail: primaryEmail,
            ...(primaryEmailInHistory !== undefined ? { PrimaryEmailInHistory: primaryEmailInHistory } : {}),
            HistoricalEmails: emailInfo.Emails,
            // Only populate optional mapped properties so unmapped vendor attributes remain `undefined` (H11).
            ...(this.contact.ApolloPersonIDField ? { ApolloPersonID: NonEmptyString(read(this.contact.ApolloPersonIDField)) } : {}),
            ...(this.contact.LinkedInField ? { LinkedInURL: NonEmptyString(read(this.contact.LinkedInField)) } : {}),
            ...(this.contact.TwitterField ? { TwitterURL: NonEmptyString(read(this.contact.TwitterField)) } : {}),
            ...(this.contact.FacebookField ? { FacebookURL: NonEmptyString(read(this.contact.FacebookField)) } : {}),
            ...(this.contact.ProfilePictureURLField ? { PhotoURL: NonEmptyString(read(this.contact.ProfilePictureURLField)) } : {}),
            ...(this.contact.AccountNameField ? { AccountName: accountName } : {}),
            ActiveRelationships: activeRelationships,
            EnrichedAt: ParseOptionalDate(read(this.contact.EnrichedAtField)),
        };
    }

    private applyPersonPatch(entity: BaseEntity, fields: PersonFieldPatch): void {
        if (fields.FirstName !== undefined) entity.Set(this.contact.FirstNameField, fields.FirstName);
        if (fields.LastName !== undefined) entity.Set(this.contact.LastNameField, fields.LastName);
        if (fields.Title !== undefined) entity.Set(this.contact.TitleField, fields.Title);
        if (fields.AccountName !== undefined) SetFieldIfMapped(entity, this.contact.AccountNameField, fields.AccountName);
        if (fields.ApolloPersonID !== undefined) SetFieldIfMapped(entity, this.contact.ApolloPersonIDField, fields.ApolloPersonID);
        if (fields.LinkedInURL !== undefined) SetFieldIfMapped(entity, this.contact.LinkedInField, fields.LinkedInURL);
        if (fields.TwitterURL !== undefined) SetFieldIfMapped(entity, this.contact.TwitterField, fields.TwitterURL);
        if (fields.FacebookURL !== undefined) SetFieldIfMapped(entity, this.contact.FacebookField, fields.FacebookURL);
        if (fields.PhotoURL !== undefined) SetFieldIfMapped(entity, this.contact.ProfilePictureURLField, fields.PhotoURL);
        if (fields.EnrichedAt !== undefined) entity.Set(this.contact.EnrichedAtField, fields.EnrichedAt);
    }

    private mapOrganizationEntity(entity: BaseEntity, organizationID: string | number): StoredOrganizationRecord {
        return this.mapOrganizationValues((f) => (f ? entity.Get(f) : undefined), organizationID);
    }

    private mapOrganizationRow(row: Record<string, unknown>): StoredOrganizationRecord {
        const a = this.account!;
        return this.mapOrganizationValues((f) => (f ? row[f] : undefined), row[a.AccountIDField] as string | number);
    }

    private mapOrganizationValues(
        read: (fieldName: string | undefined) => unknown,
        organizationID: string | number,
    ): StoredOrganizationRecord {
        const a = this.account!;
        return {
            OrganizationID: organizationID,
            Domain: NonEmptyString(read(a.DomainField)),
            ...(a.AddressField ? { Address: NonEmptyString(read(a.AddressField)) } : {}),
            ...(a.CityField ? { City: NonEmptyString(read(a.CityField)) } : {}),
            ...(a.StateProvinceField ? { StateProvince: NonEmptyString(read(a.StateProvinceField)) } : {}),
            ...(a.PostalCodeField ? { PostalCode: NonEmptyString(read(a.PostalCodeField)) } : {}),
            ...(a.DescriptionField ? { Description: NonEmptyString(read(a.DescriptionField)) } : {}),
            ...(a.PhoneNumberField ? { PhoneNumber: NonEmptyString(read(a.PhoneNumberField)) } : {}),
            ...(a.CountryField ? { Country: NonEmptyString(read(a.CountryField)) } : {}),
            ...(a.LinkedInField ? { LinkedInURL: NonEmptyString(read(a.LinkedInField)) } : {}),
            ...(a.LogoURLField ? { LogoURL: NonEmptyString(read(a.LogoURLField)) } : {}),
            ...(a.FacebookField ? { FacebookURL: NonEmptyString(read(a.FacebookField)) } : {}),
            ...(a.TwitterField ? { TwitterURL: NonEmptyString(read(a.TwitterField)) } : {}),
            EnrichedAt: ParseOptionalDate(read(a.EnrichedAtField)),
        };
    }

    private applyOrganizationPatch(entity: BaseEntity, fields: OrganizationFieldPatch): void {
        const a = this.account!;
        SetFieldIfMapped(entity, a.AddressField, fields.Address);
        SetFieldIfMapped(entity, a.CityField, fields.City);
        SetFieldIfMapped(entity, a.StateProvinceField, fields.StateProvince);
        SetFieldIfMapped(entity, a.PostalCodeField, fields.PostalCode);
        SetFieldIfMapped(entity, a.DescriptionField, fields.Description);
        SetFieldIfMapped(entity, a.PhoneNumberField, fields.PhoneNumber);
        SetFieldIfMapped(entity, a.CountryField, fields.Country);
        SetFieldIfMapped(entity, a.LinkedInField, fields.LinkedInURL);
        SetFieldIfMapped(entity, a.LogoURLField, fields.LogoURL);
        SetFieldIfMapped(entity, a.FacebookField, fields.FacebookURL);
        SetFieldIfMapped(entity, a.TwitterField, fields.TwitterURL);
        if (fields.EnrichedAt !== undefined) entity.Set(a.EnrichedAtField, fields.EnrichedAt);
    }

    private async demoteAllPrimaryEmailHistory(
        personID: string | number,
        keepPrimaryEmail: string,
    ): Promise<boolean> {
        const eh = this.emailHistory!;
        const isPrimaryCol = ValidateMappedField(this.md, eh.EntityName, eh.IsPrimaryField).Name;
        const filter = `${BuildFieldPredicate(this.md, eh.EntityName, eh.ContactIDField, personID)} AND [${isPrimaryCol}] = 1`;
        const rows = await RunCompleteView(
            this.md,
            { EntityName: eh.EntityName, ExtraFilter: filter },
            this.user,
        );
        const keepNorm = NormalizeEmail(keepPrimaryEmail);
        const info = RequireEntityInfo(this.md, eh.EntityName);
        let keptOnePrimary = false;
        for (const row of rows) {
            const isTargetEmail = NormalizeEmail(NonEmptyString(row[eh.EmailField])) === keepNorm;
            if (isTargetEmail && !keptOnePrimary) {
                keptOnePrimary = true;
                continue;
            }
            const entity = await this.md.GetEntityObject<BaseEntity>(
                eh.EntityName,
                CompositeKey.FromEntityRecord(info, row),
                this.user,
            );
            entity.Set(eh.IsPrimaryField, false);
            const ok = await SaveEntityOrLog(entity, `${eh.EntityName} demote email`);
            if (!ok) return false;
        }
        return true;
    }

    private async upsertEmailHistoryRow(
        personID: string | number,
        email: string,
        isPrimary: boolean,
        recordedAt: Date,
    ): Promise<boolean> {
        const eh = this.emailHistory!;
        const emailCol = ValidateMappedField(this.md, eh.EntityName, eh.EmailField).Name;
        const normalized = NormalizeEmail(email) ?? email.trim().toLowerCase();
        const filter = `${BuildFieldPredicate(this.md, eh.EntityName, eh.ContactIDField, personID)} AND ${BuildCaseInsensitiveEqualsFilter(emailCol, normalized)}`;
        const rows = await RunCompleteView(
            this.md,
            { EntityName: eh.EntityName, ExtraFilter: filter },
            this.user,
        );
        const info = RequireEntityInfo(this.md, eh.EntityName);
        let row: BaseEntity;
        if (rows.length > 0) {
            if (isPrimary && rows.some((r) => Boolean(r[eh.IsPrimaryField]))) return true;
            if (!isPrimary && rows.every((r) => !Boolean(r[eh.IsPrimaryField]))) return true;
            row = await this.md.GetEntityObject<BaseEntity>(
                eh.EntityName,
                CompositeKey.FromEntityRecord(info, rows[0]),
                this.user,
            );
        } else {
            row = await this.md.GetEntityObject<BaseEntity>(eh.EntityName, this.user);
            row.NewRecord();
            row.Set(eh.ContactIDField, personID);
            row.Set(eh.EmailField, email);
            SetFieldIfMapped(row, eh.RecordedAtField, recordedAt);
        }
        row.Set(eh.IsPrimaryField, isPrimary);
        return SaveEntityOrLog(row, `${eh.EntityName} email history`);
    }

    private async endCurrentFlatEmploymentHistory(personID: string | number, endDate: Date): Promise<boolean> {
        const emp = this.employmentHistory!;
        const clauses = [BuildFieldPredicate(this.md, emp.EntityName, emp.ContactIDFieldName, personID)];
        if (emp.IsCurrentFieldName) {
            const col = ValidateMappedField(this.md, emp.EntityName, emp.IsCurrentFieldName).Name;
            clauses.push(`[${col}] = 1`);
        }
        const rows = await RunCompleteView(
            this.md,
            { EntityName: emp.EntityName, ExtraFilter: clauses.join(' AND ') },
            this.user,
        );
        const info = RequireEntityInfo(this.md, emp.EntityName);
        for (const record of rows) {
            if (!emp.IsCurrentFieldName && emp.EndDateFieldName && record[emp.EndDateFieldName] != null) {
                continue;
            }
            const row = await this.md.GetEntityObject<BaseEntity>(
                emp.EntityName,
                CompositeKey.FromEntityRecord(info, record),
                this.user,
            );
            if (emp.IsCurrentFieldName) row.Set(emp.IsCurrentFieldName, false);
            SetFieldIfMapped(row, emp.EndDateFieldName, endDate);
            const ok = await SaveEntityOrLog(row, `${emp.EntityName} end current role`);
            if (!ok) return false;
        }
        return true;
    }

    private async resolveMoveOrganizationName(
        organizationID: string | number,
        providedName: string | null,
    ): Promise<string> {
        if (providedName && providedName.trim().length > 0) return providedName.trim();
        const org = await this.LoadOrganization(organizationID);
        if (org?.Name) return org.Name;
        if (org?.Domain) return org.Domain;
        return String(organizationID);
    }

    private async upsertSingleEmploymentHistory(
        personID: string | number,
        entry: ApolloEmploymentEntry,
    ): Promise<HistorySyncResult> {
        const m = this.employmentHistory!;
        const info = this.md.EntityByName(m.EntityName);
        if (!info) {
            LogError(`Employment history entity '${m.EntityName}' was not found`);
            return { Success: false, Changed: false };
        }
        const orgCol = ValidateMappedField(this.md, m.EntityName, m.OrganizationFieldName).Name;
        const titleCol = ValidateMappedField(this.md, m.EntityName, m.TitleFieldName).Name;
        const organization = TruncateToColumnLength(info, m.OrganizationFieldName, entry.OrganizationName);
        const title = TruncateToColumnLength(info, m.TitleFieldName, entry.Title ?? '');
        const clauses = [
            BuildFieldPredicate(this.md, m.EntityName, m.ContactIDFieldName, personID),
            `[${orgCol}] = '${EscapeSQLString(organization)}'`,
            `[${titleCol}] = '${EscapeSQLString(title)}'`,
        ];
        // For active entries, only reuse an open/active row so return employment (A -> B -> A)
        // creates a new period instead of reopening a closed historical period (H13).
        if (entry.IsCurrent) {
            if (m.IsCurrentFieldName) {
                const curCol = ValidateMappedField(this.md, m.EntityName, m.IsCurrentFieldName).Name;
                clauses.push(`[${curCol}] = 1`);
            } else if (m.EndDateFieldName) {
                const endCol = ValidateMappedField(this.md, m.EntityName, m.EndDateFieldName).Name;
                clauses.push(`[${endCol}] IS NULL`);
            }
        }

        const loaded = await this.loadOrNewHistoryRow(m.EntityName, m.ContactIDFieldName, personID, clauses.join(' AND '));
        if (!loaded) return { Success: false, Changed: false };
        const { Row: row, IsNew: isNew } = loaded;
        const startDate = ParseOptionalDate(entry.StartDate);
        const endDate = ParseOptionalDate(entry.EndDate);
        if (!isNew && this.employmentRowMatches(row, m, organization, title, startDate, endDate, entry.IsCurrent)) {
            return { Success: true, Changed: false };
        }
        row.Set(m.OrganizationFieldName, organization);
        row.Set(m.TitleFieldName, title);
        if (m.StartDateFieldName && startDate) row.Set(m.StartDateFieldName, startDate);
        if (m.EndDateFieldName) {
            if (endDate) row.Set(m.EndDateFieldName, endDate);
            else if (entry.IsCurrent) row.Set(m.EndDateFieldName, null);
        }
        if (m.IsCurrentFieldName) row.Set(m.IsCurrentFieldName, entry.IsCurrent);
        const ok = await SaveEntityOrLog(row, `${m.EntityName} employment history`);
        return { Success: ok, Changed: ok };
    }

    private async upsertSingleEducationHistory(
        personID: string | number,
        entry: ApolloEducationEntry,
    ): Promise<HistorySyncResult> {
        const m = this.educationHistory!;
        const info = this.md.EntityByName(m.EntityName);
        if (!info) {
            LogError(`Education history entity '${m.EntityName}' was not found`);
            return { Success: false, Changed: false };
        }
        const instCol = ValidateMappedField(this.md, m.EntityName, m.InstitutionFieldName).Name;
        const degCol = ValidateMappedField(this.md, m.EntityName, m.DegreeFieldName).Name;
        const institution = TruncateToColumnLength(info, m.InstitutionFieldName, entry.InstitutionName);
        const degree = TruncateToColumnLength(info, m.DegreeFieldName, entry.Degree ?? '');
        const filter = `${BuildFieldPredicate(this.md, m.EntityName, m.ContactIDFieldName, personID)} AND [${instCol}] = '${EscapeSQLString(institution)}' AND [${degCol}] = '${EscapeSQLString(degree)}'`;
        const loaded = await this.loadOrNewHistoryRow(m.EntityName, m.ContactIDFieldName, personID, filter);
        if (!loaded) return { Success: false, Changed: false };
        const { Row: row, IsNew: isNew } = loaded;
        const startDate = ParseOptionalDate(entry.StartDate);
        const endDate = ParseOptionalDate(entry.EndDate);
        const gradeValue = resolveGradeLevelValue(entry.GradeLevel, m.ParseGradeLevelAsInteger === true);
        if (!isNew && this.educationRowMatches(row, m, institution, degree, gradeValue, startDate, endDate)) {
            return { Success: true, Changed: false };
        }
        row.Set(m.InstitutionFieldName, institution);
        row.Set(m.DegreeFieldName, degree);
        if (m.GradeLevelFieldName && gradeValue !== undefined) {
            row.Set(m.GradeLevelFieldName, gradeValue);
        }
        if (m.StartDateFieldName && startDate) row.Set(m.StartDateFieldName, startDate);
        if (m.EndDateFieldName && endDate) row.Set(m.EndDateFieldName, endDate);
        if (m.IsCurrentFieldName) row.Set(m.IsCurrentFieldName, entry.EndDate === null);
        const ok = await SaveEntityOrLog(row, `${m.EntityName} education history`);
        return { Success: ok, Changed: ok };
    }

    private employmentRowMatches(
        row: BaseEntity,
        m: FlatFKEmploymentHistoryMapping,
        organization: string,
        title: string,
        startDate: Date | null,
        endDate: Date | null,
        isCurrent: boolean,
    ): boolean {
        if (NonEmptyString(row.Get(m.OrganizationFieldName)) !== organization) return false;
        if ((NonEmptyString(row.Get(m.TitleFieldName)) ?? '') !== title) return false;
        if (m.StartDateFieldName && startDate && !sameDateValue(row.Get(m.StartDateFieldName), startDate)) return false;
        if (m.EndDateFieldName) {
            if (endDate && !sameDateValue(row.Get(m.EndDateFieldName), endDate)) return false;
            if (!endDate && isCurrent && row.Get(m.EndDateFieldName) != null) return false;
        }
        if (m.IsCurrentFieldName && Boolean(row.Get(m.IsCurrentFieldName)) !== isCurrent) return false;
        return true;
    }

    private educationRowMatches(
        row: BaseEntity,
        m: FlatFKEducationHistoryMapping,
        institution: string,
        degree: string,
        gradeValue: number | string | undefined,
        startDate: Date | null,
        endDate: Date | null,
    ): boolean {
        if (NonEmptyString(row.Get(m.InstitutionFieldName)) !== institution) return false;
        if ((NonEmptyString(row.Get(m.DegreeFieldName)) ?? '') !== degree) return false;
        if (m.GradeLevelFieldName && gradeValue !== undefined) {
            const stored = row.Get(m.GradeLevelFieldName);
            if (typeof gradeValue === 'number') {
                if (Number(stored) !== gradeValue) return false;
            } else if (String(stored ?? '') !== gradeValue) {
                return false;
            }
        }
        if (m.StartDateFieldName && startDate && !sameDateValue(row.Get(m.StartDateFieldName), startDate)) return false;
        if (m.EndDateFieldName && endDate && !sameDateValue(row.Get(m.EndDateFieldName), endDate)) return false;
        if (m.IsCurrentFieldName && Boolean(row.Get(m.IsCurrentFieldName)) !== (endDate === null)) return false;
        return true;
    }

    private async loadOrNewHistoryRow(
        entityName: string,
        contactIDField: string,
        personID: string | number,
        filter: string,
    ): Promise<{ Row: BaseEntity; IsNew: boolean } | null> {
        try {
            const rows = await RunCompleteView(
                this.md,
                { EntityName: entityName, ExtraFilter: filter },
                this.user,
            );
            if (rows.length > 0) {
                const info = RequireEntityInfo(this.md, entityName);
                const row = await this.md.GetEntityObject<BaseEntity>(
                    entityName,
                    CompositeKey.FromEntityRecord(info, rows[0]),
                    this.user,
                );
                return { Row: row, IsNew: false };
            }
            const row = await this.md.GetEntityObject<BaseEntity>(entityName, this.user);
            row.NewRecord();
            row.Set(contactIDField, personID);
            return { Row: row, IsNew: true };
        } catch (error) {
            LogError(`Error querying history entity '${entityName}': ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }
}

function resolveGradeLevelValue(
    gradeLevel: string | null,
    parseAsInteger: boolean,
): number | string | undefined {
    if (parseAsInteger) {
        return gradeLevel !== null && !Number.isNaN(Number(gradeLevel)) ? Number.parseInt(gradeLevel, 10) : 0;
    }
    return gradeLevel !== null && gradeLevel !== undefined ? gradeLevel : undefined;
}

function sameDateValue(stored: unknown, target: Date): boolean {
    const parsed = ParseOptionalDate(stored);
    return parsed !== null && parsed.getTime() === target.getTime();
}
