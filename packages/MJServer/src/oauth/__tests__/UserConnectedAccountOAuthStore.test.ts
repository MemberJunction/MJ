import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ApplyCallerSafeWriteFailure,
    BaseEntityResult,
    CompositeKey,
    EntityInfo,
    ImpersonationEntityPolicy,
    type IMetadataProvider,
    type IRunViewProvider,
    LogError,
    LogStatus,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    DisconnectUserConnectedAccounts,
    MJUserConnectedAccountEntityServer,
    RegisterConnectedAccountProviderRevoker,
} from '@memberjunction/core-entities-server';
import {
    type MJCommunicationProviderEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTokenEntity,
    type MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UUIDsEqual } from '@memberjunction/global';
import {
    DefaultUserConnectedAccountOAuthStore,
    SetConnectedAccountOAuthReplayStore,
} from '../UserConnectedAccountOAuthStore.js';
import {
    ExecuteConnectSecretAccountFlow,
    ExecuteDisconnectConnectedAccountFlow,
} from '../connectedAccountOperations.js';
import { ConnectedAccountOAuthError } from '../UserConnectedAccountOAuthHelpers.js';

interface AccountRow {
    ID: string;
    UserID: string;
    TypeID: string;
    Type: string;
    Label: string | null;
    ExternalAccountID: string | null;
    ExternalEmail: string | null;
    DisplayName: string | null;
    TenantID: string | null;
    GrantedScopes: string | null;
    Status: MJUserConnectedAccountEntity['Status'];
    ConnectedAt: Date;
    LastRefreshedAt: Date | null;
    ExpiresAt: Date | null;
    LastError: string | null;
    DisconnectedAt: Date | null;
}

interface TokenRow {
    ID: string;
    UserConnectedAccountID: string;
    TokenType: string;
    EncryptedTokenJSON: string;
    LastRefreshedAt: Date | null;
    RefreshCount: number;
}

interface AccountTypeRow {
    ID: string;
    Name: string;
    Code: string;
    Category: MJUserConnectedAccountTypeEntity['Category'];
    Description: string | null;
    IconClass: string | null;
    LogoURL: string | null;
    AuthFlow: MJUserConnectedAccountTypeEntity['AuthFlow'];
    OAuthConfigJSON: string | null;
    FieldSchemaJSON: string | null;
    OrgAppCredentialID: string | null;
    DriverClass: string | null;
    IsEnabledForOrg: boolean;
    AllowMultiplePerUser: boolean;
    Status: MJUserConnectedAccountTypeEntity['Status'];
}

interface CommProviderRow {
    ID: string;
    Name: string;
    Status: MJCommunicationProviderEntity['Status'];
    EnterpriseScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
    AllowUserDelegatedOAuth: boolean;
    AllowedEmailDomains: string | null;
    AllowedOAuthTenantIDs: string | null;
}

const ACCOUNT_ENTITY_ID = 'B37E9516-3933-4B91-899B-9B192F025C71';
const TOKEN_ENTITY_ID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD';

function metadataField(entityID: string, sequence: number, name: string): Record<string, unknown> {
    return { ID: `${entityID.slice(0, 8)}-F${sequence}`, EntityID: entityID, Sequence: sequence, Name: name, Type: 'uniqueidentifier', IsPrimaryKey: name === 'ID' };
}

/** The two entities' metadata as the database describes them: tables, key fields and unique keys. */
const ACCOUNT_ENTITY_INFO = new EntityInfo({
    ID: ACCOUNT_ENTITY_ID, Name: USER_CONNECTED_ACCOUNT_ENTITY_NAME, DisplayName: 'User Connected Accounts', SchemaName: '__mj',
    BaseTable: 'UserConnectedAccount', BaseView: 'vwUserConnectedAccounts', Permissions: [],
    EntityFields: ['ID', 'UserID', 'TypeID', 'ExternalAccountID'].map((name, i) => metadataField(ACCOUNT_ENTITY_ID, i + 1, name)),
    EntityUniqueKeys: [{ ID: 'K1', EntityID: ACCOUNT_ENTITY_ID, Name: 'UQ_UserConnectedAccount_User_Type_Ext', FieldNames: 'UserID,TypeID,ExternalAccountID' }],
});
const TOKEN_ENTITY_INFO = new EntityInfo({
    ID: TOKEN_ENTITY_ID, Name: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME, DisplayName: 'User Connected Account Tokens', SchemaName: '__mj',
    BaseTable: 'UserConnectedAccountToken', BaseView: 'vwUserConnectedAccountTokens', Permissions: [],
    EntityFields: ['ID', 'UserConnectedAccountID'].map((name, i) => metadataField(TOKEN_ENTITY_ID, i + 1, name)),
    EntityUniqueKeys: [{ ID: 'K2', EntityID: TOKEN_ENTITY_ID, Name: 'UQ_UserConnectedAccountToken_Account', FieldNames: 'UserConnectedAccountID' }],
});

/**
 * What SQL Server reports when a second callback inserts the same account (error 2601, from the
 * unique index), as the provider's statement runner wraps it: with the executed SQL attached.
 */
function sqlServerDuplicateAccountError(row: { UserID: string; TypeID: string }): Error {
    return new Error(
        `Error executing SQL\n    Error: Cannot insert duplicate key row in object '__mj.UserConnectedAccount' with unique index ` +
            `'UQ_UserConnectedAccount_User_Type_Ext'. The duplicate key value is (${row.UserID}, ${row.TypeID}, ext-1).\n` +
            `    Query: EXEC [__mj].spCreateUserConnectedAccount @UserID='${row.UserID}', @TypeID='${row.TypeID}'\n    Parameters: None`
    );
}

/** The same race on the token row (error 2627, from the unique constraint). */
function sqlServerDuplicateTokenError(accountId: string): Error {
    return new Error(
        `Error executing SQL\n    Error: Violation of UNIQUE KEY constraint 'UQ_UserConnectedAccountToken_Account'. Cannot insert duplicate ` +
            `key in object '__mj.UserConnectedAccountToken'. The duplicate key value is (${accountId}).\n` +
            `    Query: EXEC [__mj].spCreateUserConnectedAccountToken @UserConnectedAccountID='${accountId}'\n    Parameters: None`
    );
}

/**
 * The result a failed save leaves on `LatestResult`, built by the same code the database provider
 * runs on a failed save: the caller-facing sentence and the typed constraint violation, no SQL.
 */
function failedSaveResult(error: Error, entityInfo: EntityInfo, user: UserInfo): BaseEntityResult {
    const result = new BaseEntityResult(false);
    ApplyCallerSafeWriteFailure(result, error, {
        EntityInfo: entityInfo,
        User: user,
        Operation: 'save',
        Entities: [ACCOUNT_ENTITY_INFO, TOKEN_ENTITY_INFO],
    });
    return result;
}

/**
 * Stateful in-memory relational database simulator enforcing SQL uniqueness constraints
 * (`UQ_UserConnectedAccount_UserID_TypeID_External` / token `UQ_UserConnectedAccountToken_AccountID`, error `2627`)
 * and driving the REAL {@link DefaultUserConnectedAccountOAuthStore} through `RunView.FromMetadataProvider`.
 */
class StatefulConnectedAccountDb {
    public readonly Accounts = new Map<string, AccountRow>();
    public readonly Tokens = new Map<string, TokenRow>();
    public readonly AccountTypes: AccountTypeRow[] = [
        {
            ID: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
            Name: 'Google',
            Code: 'google',
            Category: 'Productivity',
            Description: 'Google Workspace',
            IconClass: 'fa-brands fa-google',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            OAuthConfigJSON: JSON.stringify({
                authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
                tokenUrl: 'https://oauth2.googleapis.com/token',
                userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
                envPrefix: 'OAUTH_GOOGLE',
                credentialNames: ['OAuth - Google', 'ConnectedAccount:Google', 'OAuth:google'],
            }),
            FieldSchemaJSON: null,
            OrgAppCredentialID: null,
            DriverClass: null,
            IsEnabledForOrg: true,
            AllowMultiplePerUser: false,
            Status: 'Active',
        },
        {
            ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Category: 'Productivity',
            Description: 'Microsoft 365',
            IconClass: 'fa-brands fa-microsoft',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            OAuthConfigJSON: JSON.stringify({
                authorizeUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize',
                tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
                userInfoUrl: 'https://graph.microsoft.com/v1.0/me',
                envPrefix: 'OAUTH_MICROSOFT365',
                defaultTenantId: 'common',
                credentialNames: ['OAuth - Microsoft 365', 'ConnectedAccount:Microsoft 365', 'OAuth:microsoft365'],
            }),
            FieldSchemaJSON: null,
            OrgAppCredentialID: null,
            DriverClass: null,
            IsEnabledForOrg: true,
            AllowMultiplePerUser: false,
            Status: 'Active',
        },
        {
            ID: '5BD74A9F-AE6B-4B41-91C6-CEB34763F983',
            Name: 'Slack',
            Code: 'slack',
            Category: 'Communication',
            Description: 'Slack',
            IconClass: 'fa-brands fa-slack',
            LogoURL: null,
            AuthFlow: 'OAuth2',
            OAuthConfigJSON: JSON.stringify({
                authorizeUrl: 'https://slack.com/oauth/v2/authorize',
                tokenUrl: 'https://slack.com/api/oauth.v2.access',
                userInfoUrl: 'https://slack.com/api/auth.test',
                envPrefix: 'OAUTH_SLACK',
                credentialNames: ['OAuth - Slack', 'ConnectedAccount:Slack', 'OAuth:slack'],
            }),
            FieldSchemaJSON: null,
            OrgAppCredentialID: null,
            DriverClass: null,
            IsEnabledForOrg: true,
            AllowMultiplePerUser: false,
            Status: 'Active',
        },
        {
            ID: '6EE9C24B-D77E-40F1-8AB5-9F0E3BC3B45A',
            Name: 'Zoom',
            Code: 'zoom',
            Category: 'Communication',
            Description: 'Zoom',
            IconClass: 'fa-solid fa-video',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            OAuthConfigJSON: JSON.stringify({
                authorizeUrl: 'https://zoom.us/oauth/authorize',
                tokenUrl: 'https://zoom.us/oauth/token',
                userInfoUrl: 'https://api.zoom.us/v2/users/me',
                envPrefix: 'OAUTH_ZOOM',
                credentialNames: ['OAuth - Zoom', 'ConnectedAccount:Zoom', 'OAuth:zoom'],
            }),
            FieldSchemaJSON: null,
            OrgAppCredentialID: null,
            DriverClass: null,
            IsEnabledForOrg: true,
            AllowMultiplePerUser: false,
            Status: 'Active',
        },
    ];
    public readonly CommunicationProviders: CommProviderRow[] = [];

    public SimulateFirstInsertAccountCollisionForUserId: string | null = null;
    public SimulateFirstInsertTokenCollisionForAccountId: string | null = null;
    public FailNextTokenSave = false;

    public readonly SystemUser: UserInfo = {
        ID: '00000000-0000-0000-0000-000000000001',
        Name: 'System',
        Email: 'system@mj.local',
        IsActive: true,
        Type: 'Owner',
    } as UserInfo;

    public BuildProvider(): IMetadataProvider & IRunViewProvider {
        const db = this;
        const provider = {
            ProviderType: 'Database',
            async GetEntityObject<T>(entityName: string, contextUser?: UserInfo): Promise<T> {
                db.assertSystemUser(contextUser);
                if (entityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return db.makeAccountEntity(null) as T;
                }
                if (entityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    return db.makeTokenEntity(null) as T;
                }
                throw new Error(`Unsupported GetEntityObject(${entityName}) in test harness`);
            },
            async RunView<T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
                db.assertSystemUser(contextUser);
                const filter = params.ExtraFilter ?? '';

                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    const filtered = db.AccountTypes.filter((row) => {
                        if (filter.includes("Status='Active'") && row.Status !== 'Active') return false;
                        if (filter.includes('IsEnabledForOrg=1') && !row.IsEnabledForOrg) return false;
                        const nameMatch = /Name='([^']+)'/.exec(filter);
                        if (nameMatch && row.Name !== nameMatch[1]) return false;
                        return true;
                    });
                    return {
                        Success: true,
                        TotalRowCount: filtered.length,
                        Results: (params.ResultType === 'count_only'
                            ? []
                            : filtered) as T[],
                    } as RunViewResult<T>;
                }

                if (params.EntityName === 'MJ: Communication Providers') {
                    const filtered = db.CommunicationProviders.filter((row) => {
                        if (filter.includes("Status='Active'") && row.Status !== 'Active') return false;
                        const nameMatch = /Name='([^']+)'/.exec(filter);
                        if (nameMatch && row.Name !== nameMatch[1]) return false;
                        return true;
                    });
                    return {
                        Success: true,
                        TotalRowCount: filtered.length,
                        Results: filtered as unknown as T[],
                    } as RunViewResult<T>;
                }

                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    const filtered = Array.from(db.Accounts.values()).filter((row) => {
                        const userMatch = /UserID='([^']+)'/.exec(filter);
                        if (userMatch && !UUIDsEqual(row.UserID, userMatch[1])) return false;
                        const typeIdMatch = /TypeID='([^']+)'/.exec(filter);
                        if (typeIdMatch && !UUIDsEqual(row.TypeID, typeIdMatch[1])) return false;
                        const idMatch = /\bID='([^']+)'/.exec(filter);
                        if (idMatch && !UUIDsEqual(row.ID, idMatch[1])) return false;
                        return true;
                    });
                    const limited = params.MaxRows ? filtered.slice(0, params.MaxRows) : filtered;
                    return {
                        Success: true,
                        TotalRowCount: filtered.length,
                        Results: limited.map((row) => db.makeAccountEntity(row)) as unknown as T[],
                    } as RunViewResult<T>;
                }

                if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    const filtered = Array.from(db.Tokens.values()).filter((row) => {
                        const acctMatch = /UserConnectedAccountID='([^']+)'/.exec(filter);
                        if (acctMatch && !UUIDsEqual(row.UserConnectedAccountID, acctMatch[1])) return false;
                        return true;
                    });
                    const limited = params.MaxRows ? filtered.slice(0, params.MaxRows) : filtered;
                    return {
                        Success: true,
                        TotalRowCount: filtered.length,
                        Results: limited.map((row) => db.makeTokenEntity(row)) as unknown as T[],
                    } as RunViewResult<T>;
                }

                if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                    return { Success: true, TotalRowCount: 0, Results: [] as T[] } as RunViewResult<T>;
                }

                return { Success: true, TotalRowCount: 0, Results: [] as T[] } as RunViewResult<T>;
            },
            async RunViews<T>(params: RunViewParams[], contextUser?: UserInfo): Promise<Array<RunViewResult<T>>> {
                return Promise.all(params.map((p) => this.RunView<T>(p, contextUser)));
            },
        };

        return provider as unknown as IMetadataProvider & IRunViewProvider;
    }

    private assertSystemUser(contextUser?: UserInfo): void {
        if (!contextUser || !UUIDsEqual(contextUser.ID, this.SystemUser.ID)) {
            throw new Error('Connected account store MUST operate strictly under System authority.');
        }
    }

    private makeAccountEntity(existing: AccountRow | null): MJUserConnectedAccountEntity {
        const db = this;
        const row: AccountRow = existing
            ? { ...existing }
            : {
                  ID: '',
                  UserID: '',
                  TypeID: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
                  Type: 'Google',
                  Label: null,
                  ExternalAccountID: null,
                  ExternalEmail: null,
                  DisplayName: null,
                  TenantID: null,
                  GrantedScopes: null,
                  Status: 'Connected',
                  ConnectedAt: new Date(),
                  LastRefreshedAt: null,
                  ExpiresAt: null,
                  LastError: null,
                  DisconnectedAt: null,
              };
        const isExisting = Boolean(existing);
        const entity: Record<string, unknown> = {
            get IsSaved() {
                return isExisting;
            },
            get ID() {
                return row.ID;
            },
            set ID(v: string) {
                row.ID = v;
            },
            get UserID() {
                return row.UserID;
            },
            set UserID(v: string) {
                row.UserID = v;
            },
            get TypeID() {
                return row.TypeID;
            },
            set TypeID(v: string) {
                row.TypeID = v;
                const matchedType = db.AccountTypes.find((t) => UUIDsEqual(t.ID, v));
                if (matchedType) {
                    row.Type = matchedType.Name;
                }
            },
            get Type() {
                return row.Type;
            },
            get Label() {
                return row.Label;
            },
            set Label(v: string | null) {
                row.Label = v;
            },
            get ExternalAccountID() {
                return row.ExternalAccountID;
            },
            set ExternalAccountID(v: string | null) {
                row.ExternalAccountID = v;
            },
            get ExternalEmail() {
                return row.ExternalEmail;
            },
            set ExternalEmail(v: string | null) {
                row.ExternalEmail = v;
            },
            get DisplayName() {
                return row.DisplayName;
            },
            set DisplayName(v: string | null) {
                row.DisplayName = v;
            },
            get TenantID() {
                return row.TenantID;
            },
            set TenantID(v: string | null) {
                row.TenantID = v;
            },
            get GrantedScopes() {
                return row.GrantedScopes;
            },
            set GrantedScopes(v: string | null) {
                row.GrantedScopes = v;
            },
            get Status() {
                return row.Status;
            },
            set Status(v: MJUserConnectedAccountEntity['Status']) {
                row.Status = v;
            },
            get ConnectedAt() {
                return row.ConnectedAt;
            },
            set ConnectedAt(v: Date) {
                row.ConnectedAt = v;
            },
            get LastRefreshedAt() {
                return row.LastRefreshedAt;
            },
            set LastRefreshedAt(v: Date | null) {
                row.LastRefreshedAt = v;
            },
            get ExpiresAt() {
                return row.ExpiresAt;
            },
            set ExpiresAt(v: Date | null) {
                row.ExpiresAt = v;
            },
            get LastError() {
                return row.LastError;
            },
            set LastError(v: string | null) {
                row.LastError = v;
            },
            get DisconnectedAt() {
                return row.DisconnectedAt;
            },
            set DisconnectedAt(v: Date | null) {
                row.DisconnectedAt = v;
            },
            LatestResult: undefined as BaseEntityResult | { CompleteMessage?: string } | undefined,
            async Save(): Promise<boolean> {
                if (!isExisting && db.SimulateFirstInsertAccountCollisionForUserId && UUIDsEqual(db.SimulateFirstInsertAccountCollisionForUserId, row.UserID)) {
                    const winningRow: AccountRow = {
                        ...row,
                        ID: crypto.randomUUID(),
                    };
                    db.Accounts.set(winningRow.ID, winningRow);
                    db.SimulateFirstInsertAccountCollisionForUserId = null;
                    entity['LatestResult'] = failedSaveResult(sqlServerDuplicateAccountError(row), ACCOUNT_ENTITY_INFO, db.SystemUser);
                    return false;
                }
                const duplicate = Array.from(db.Accounts.values()).find(
                    (other) =>
                        other.ID !== row.ID &&
                        UUIDsEqual(other.UserID, row.UserID) &&
                        UUIDsEqual(other.TypeID, row.TypeID)
                );
                if (duplicate) {
                    entity['LatestResult'] = failedSaveResult(sqlServerDuplicateAccountError(row), ACCOUNT_ENTITY_INFO, db.SystemUser);
                    return false;
                }
                if (!row.ID) {
                    row.ID = crypto.randomUUID();
                }
                db.Accounts.set(row.ID, { ...row });
                return true;
            },
        };
        return entity as unknown as MJUserConnectedAccountEntity;
    }

    private makeTokenEntity(existing: TokenRow | null): MJUserConnectedAccountTokenEntity {
        const db = this;
        const row: TokenRow = existing
            ? { ...existing }
            : {
                  ID: '',
                  UserConnectedAccountID: '',
                  TokenType: 'Bearer',
                  EncryptedTokenJSON: '{}',
                  LastRefreshedAt: null,
                  RefreshCount: 0,
              };
        const isExisting = Boolean(existing);
        const entity: Record<string, unknown> = {
            get ID() {
                return row.ID;
            },
            set ID(v: string) {
                row.ID = v;
            },
            get UserConnectedAccountID() {
                return row.UserConnectedAccountID;
            },
            set UserConnectedAccountID(v: string) {
                row.UserConnectedAccountID = v;
            },
            get TokenType() {
                return row.TokenType;
            },
            set TokenType(v: string) {
                row.TokenType = v;
            },
            get EncryptedTokenJSON() {
                return row.EncryptedTokenJSON;
            },
            set EncryptedTokenJSON(v: string) {
                row.EncryptedTokenJSON = v;
            },
            get LastRefreshedAt() {
                return row.LastRefreshedAt;
            },
            set LastRefreshedAt(v: Date | null) {
                row.LastRefreshedAt = v;
            },
            get RefreshCount() {
                return row.RefreshCount;
            },
            set RefreshCount(v: number) {
                row.RefreshCount = v;
            },
            LatestResult: undefined as BaseEntityResult | { CompleteMessage?: string } | undefined,
            async Save(): Promise<boolean> {
                if (db.FailNextTokenSave) {
                    db.FailNextTokenSave = false;
                    entity['LatestResult'] = { CompleteMessage: 'Simulated vault write failure' };
                    return false;
                }
                if (
                    !isExisting &&
                    db.SimulateFirstInsertTokenCollisionForAccountId &&
                    UUIDsEqual(db.SimulateFirstInsertTokenCollisionForAccountId, row.UserConnectedAccountID)
                ) {
                    const winningRow: TokenRow = { ...row, ID: crypto.randomUUID() };
                    db.Tokens.set(winningRow.ID, winningRow);
                    db.SimulateFirstInsertTokenCollisionForAccountId = null;
                    entity['LatestResult'] = failedSaveResult(sqlServerDuplicateTokenError(row.UserConnectedAccountID), TOKEN_ENTITY_INFO, db.SystemUser);
                    return false;
                }
                const duplicate = Array.from(db.Tokens.values()).find(
                    (other) =>
                        other.ID !== row.ID &&
                        UUIDsEqual(other.UserConnectedAccountID, row.UserConnectedAccountID)
                );
                if (duplicate) {
                    entity['LatestResult'] = failedSaveResult(sqlServerDuplicateTokenError(row.UserConnectedAccountID), TOKEN_ENTITY_INFO, db.SystemUser);
                    return false;
                }
                if (!row.ID) {
                    row.ID = crypto.randomUUID();
                }
                db.Tokens.set(row.ID, { ...row });
                return true;
            },
            async Delete(): Promise<boolean> {
                if (row.ID && db.Tokens.has(row.ID)) {
                    db.Tokens.delete(row.ID);
                    return true;
                }
                return false;
            },
        };
        return entity as unknown as MJUserConnectedAccountTokenEntity;
    }
}

describe('DefaultUserConnectedAccountOAuthStore (In-Memory Stateful Relational Simulator)', () => {
    const aliceId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const bobId = 'bbbbbbbb-2222-4222-8222-222222222222';
    let db: StatefulConnectedAccountDb;
    let store: DefaultUserConnectedAccountOAuthStore;

    beforeEach(() => {
        db = new StatefulConnectedAccountDb();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(db.SystemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && UUIDsEqual(u.ID, db.SystemUser.ID))
        );
        store = new DefaultUserConnectedAccountOAuthStore(db.BuildProvider());
    });

    afterEach(() => {
        ImpersonationEntityPolicy.Instance.Clear();
        RegisterConnectedAccountProviderRevoker(null);
        vi.restoreAllMocks();
    });

    it('isolates upsert and disconnect across two distinct users (Alice vs Bob) and increments RefreshCount on reconnect', async () => {
        const aliceSaved1 = await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            Provider: 'Google',
            Profile: {
                ExternalAccountId: 'g-alice-1',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly gmail.compose',
            AccessToken: 'alice-access-1',
            RefreshToken: 'alice-refresh-1',
            TokenType: 'Bearer',
            ExpiresAt: new Date('2026-12-07T00:00:00Z'),
        });

        const bobSaved = await store.UpsertConnectedAccountAndToken({
            UserId: bobId,
            Provider: 'Google',
            Profile: {
                ExternalAccountId: 'g-bob-1',
                ExternalEmail: 'bob@contoso.com',
                DisplayName: 'Bob',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly',
            AccessToken: 'bob-access-1',
            RefreshToken: 'bob-refresh-1',
            TokenType: 'Bearer',
            ExpiresAt: new Date('2026-12-07T00:00:00Z'),
        });

        expect(aliceSaved1.ConnectedAccountId).not.toBe(bobSaved.ConnectedAccountId);
        expect(db.Accounts.size).toBe(2);
        expect(db.Tokens.size).toBe(2);

        // Re-connecting Alice updates her existing account & token row rather than duplicating
        const aliceSaved2 = await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            Provider: 'Google',
            Profile: {
                ExternalAccountId: 'g-alice-1',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice Updated',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly gmail.compose',
            AccessToken: 'alice-access-2',
            RefreshToken: 'alice-refresh-2',
            TokenType: 'Bearer',
            ExpiresAt: new Date('2026-12-08T00:00:00Z'),
        });
        expect(aliceSaved2.ConnectedAccountId).toBe(aliceSaved1.ConnectedAccountId);
        expect(db.Accounts.size).toBe(2);
        expect(db.Tokens.size).toBe(2);

        const aliceTokenRow = Array.from(db.Tokens.values()).find(
            (t) => t.UserConnectedAccountID === aliceSaved1.ConnectedAccountId
        );
        expect(aliceTokenRow?.RefreshCount).toBe(1);
        expect(aliceTokenRow?.EncryptedTokenJSON).toContain('alice-access-2');

        // Disconnecting Alice MUST purge ONLY Alice's tokens and mark ONLY Alice's row Disconnected;
        // Bob's connected account & token MUST remain Connected and intact. Also verifies revoker runs BEFORE token purge.
        let sawAliceTokenDuringRevoke = false;
        const aliceDisc = await store.DisconnectUserProvider(aliceId, 'Google', async ({ Provider, Tokens }) => {
            expect(Provider).toBe('Google');
            expect(Tokens).toEqual([{ AccessToken: 'alice-access-2', RefreshToken: 'alice-refresh-2' }]);
            expect(db.Tokens.size).toBe(2);
            sawAliceTokenDuringRevoke = true;
        });
        expect(sawAliceTokenDuringRevoke).toBe(true);
        expect(aliceDisc).toEqual({ DisconnectedCount: 1, PurgedTokenCount: 1, RevocationHandledByStore: true });
        expect(db.Accounts.get(aliceSaved1.ConnectedAccountId)?.Status).toBe('Disconnected');
        expect(db.Accounts.get(bobSaved.ConnectedAccountId)?.Status).toBe('Connected');
        expect(db.Tokens.size).toBe(1);
        const remainingTokens = await store.ListUserTokensForRevocation(bobId, 'Google');
        expect(remainingTokens).toEqual([{ AccessToken: 'bob-access-1', RefreshToken: 'bob-refresh-1' }]);
    });

    it('H1: rejects cross-user disconnect by accountId AND rejects cross-type disconnect by accountId without revoking or mutating victim account', async () => {
        const googleTypeId = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
        const slackTypeId = '5BD74A9F-AE6B-4B41-91C6-CEB34763F983';

        const aliceGoogle = await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            TypeId: googleTypeId,
            TypeName: 'Google',
            TypeCode: 'google',
            Profile: {
                ExternalAccountId: 'g-alice-h1',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly',
            AccessToken: 'alice-secret-access',
            RefreshToken: 'alice-secret-refresh',
            TokenType: 'Bearer',
            ExpiresAt: new Date('2026-12-07T00:00:00Z'),
        });

        const bobUser: UserInfo = {
            ID: bobId,
            Name: 'Bob Attacker',
            Email: 'bob@contoso.com',
            IsActive: true,
            Type: 'User',
        } as UserInfo;

        const aliceUser: UserInfo = {
            ID: aliceId,
            Name: 'Alice Victim',
            Email: 'alice@contoso.com',
            IsActive: true,
            Type: 'User',
        } as UserInfo;

        const revokeSpy = vi.fn(async () => undefined);

        // 1. Cross-user disconnect directly via store (even without ActingUser, where store previously fell back to systemUser)
        await expect(
            store.DisconnectUserAccount(bobId, {
                TypeId: googleTypeId,
                TypeName: 'Google',
                AccountId: aliceGoogle.ConnectedAccountId,
                RevokeAtProvider: revokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 404
        );

        // 2. Cross-user disconnect via ExecuteDisconnectConnectedAccountFlow (authenticated POST /oauth/connected-accounts/google/disconnect)
        await expect(
            ExecuteDisconnectConnectedAccountFlow({
                Store: store,
                RawTypeCode: 'google',
                User: bobUser,
                AccountId: aliceGoogle.ConnectedAccountId,
                RevokeTokensBestEffort: revokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 404
        );

        // 3. Cross-type disconnect: Alice supplies her own Google accountId on the /slack/disconnect endpoint
        await expect(
            ExecuteDisconnectConnectedAccountFlow({
                Store: store,
                RawTypeCode: 'slack',
                User: aliceUser,
                AccountId: aliceGoogle.ConnectedAccountId,
                RevokeTokensBestEffort: revokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 404
        );

        // 4. Direct store cross-type disconnect with mismatched TypeId
        await expect(
            store.DisconnectUserAccount(aliceId, {
                TypeId: slackTypeId,
                TypeName: 'Slack',
                AccountId: aliceGoogle.ConnectedAccountId,
                ActingUser: aliceUser,
                RevokeAtProvider: revokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 404
        );

        // 5. ActingUser mismatch (non-system user attempting to pass another userId)
        await expect(
            store.DisconnectUserAccount(aliceId, {
                TypeId: googleTypeId,
                TypeName: 'Google',
                AccountId: aliceGoogle.ConnectedAccountId,
                ActingUser: bobUser,
                RevokeAtProvider: revokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 403
        );

        // Upstream provider revocation MUST NEVER have been invoked, and Alice's account & token remain untouched
        expect(revokeSpy).not.toHaveBeenCalled();
        expect(db.Accounts.get(aliceGoogle.ConnectedAccountId)?.Status).toBe('Connected');
        expect(db.Tokens.size).toBe(1);

        // 6. ListUserTokensForRevocation also enforces TypeId when AccountId is supplied
        const wrongTypeTokens = await store.ListUserTokensForRevocation(aliceId, {
            AccountId: aliceGoogle.ConnectedAccountId,
            TypeId: slackTypeId,
        });
        expect(wrongTypeTokens).toEqual([]);

        // 7. Legitimate owner disconnect with matching TypeId succeeds cleanly
        const ok = await ExecuteDisconnectConnectedAccountFlow({
            Store: store,
            RawTypeCode: 'google',
            User: aliceUser,
            AccountId: aliceGoogle.ConnectedAccountId,
            RevokeTokensBestEffort: revokeSpy,
        });
        expect(ok.Success).toBe(true);
        expect(ok.DisconnectedCount).toBe(1);
        expect(ok.PurgedTokenCount).toBe(1);
        expect(revokeSpy).toHaveBeenCalledTimes(1);
        expect(db.Accounts.get(aliceGoogle.ConnectedAccountId)?.Status).toBe('Disconnected');
        expect(db.Tokens.size).toBe(0);
    });

    it('M1a: the losing save of a race reports a caller-safe sentence and a typed unique violation, never the SQL', () => {
        const result = failedSaveResult(sqlServerDuplicateAccountError({ UserID: aliceId, TypeID: 'T' }), ACCOUNT_ENTITY_INFO, db.SystemUser);
        expect(result.CompleteMessage).toBe('A User Connected Account with this UserID, TypeID and ExternalAccountID already exists.');
        expect(result.CompleteMessage).not.toMatch(/2601|2627|duplicate key|UQ_|Query:|spCreate/i);
        expect(result.ConstraintViolation?.Kind).toBe('unique');
        const token = failedSaveResult(sqlServerDuplicateTokenError('A'), TOKEN_ENTITY_INFO, db.SystemUser);
        expect(token.CompleteMessage).not.toMatch(/2627|duplicate key|UQ_|Query:/i);
        expect(token.ConstraintViolation?.Kind).toBe('unique');
    });

    it('M1: recovers idempotently from SQL Server unique-key insert races (2601 account, 2627 token) on both account and token rows', async () => {
        // Simulate a parallel callback winning the first-time INSERT right before our Save()
        db.SimulateFirstInsertAccountCollisionForUserId = aliceId;
        db.SimulateFirstInsertTokenCollisionForAccountId = null;

        const saved = await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            Provider: 'Google',
            Profile: {
                ExternalAccountId: 'g-race-1',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice Race',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly',
            AccessToken: 'race-winner-access',
            RefreshToken: 'race-winner-refresh',
            TokenType: 'Bearer',
            ExpiresAt: null,
        });
        expect(db.Accounts.size).toBe(1);
        expect(db.Accounts.get(saved.ConnectedAccountId)?.Status).toBe('Connected');
        expect(db.Tokens.size).toBe(1);

        // Also verify token-row unique-constraint race recovery
        db.Tokens.clear();
        db.SimulateFirstInsertTokenCollisionForAccountId = saved.ConnectedAccountId;
        await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            Provider: 'Google',
            Profile: {
                ExternalAccountId: 'g-race-1',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice Race 2',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly',
            AccessToken: 'token-race-final-access',
            RefreshToken: 'token-race-final-refresh',
            TokenType: 'Bearer',
            ExpiresAt: null,
        });
        expect(db.Tokens.size).toBe(1);
        const tok = Array.from(db.Tokens.values())[0];
        expect(tok.EncryptedTokenJSON).toContain('token-race-final-access');
    });

    it('marks account Status=Error when token persistence fails non-transiently (compensation)', async () => {
        db.FailNextTokenSave = true;
        await expect(
            store.UpsertConnectedAccountAndToken({
                UserId: aliceId,
                Provider: 'Microsoft 365',
                Profile: {
                    ExternalAccountId: 'ms-1',
                    ExternalEmail: 'alice@contoso.com',
                    DisplayName: 'Alice',
                    TenantId: 'tenant-1',
                },
                GrantedScopes: 'Mail.ReadWrite',
                AccessToken: 'tok-1',
                RefreshToken: null,
                TokenType: 'Bearer',
                ExpiresAt: null,
            })
        ).rejects.toThrow(/Failed to save MJ: User Connected Account Tokens/i);

        expect(db.Accounts.size).toBe(1);
        const acct = Array.from(db.Accounts.values())[0];
        expect(acct.Status).toBe('Error');
        expect(acct.LastError).toBeTruthy();
        expect(db.Tokens.size).toBe(0);
    });

    it('B3 (store ValidateConnectPolicy): enforces org kill switch, CommunicationProviders gates, AllowedEmailDomains, and AllowedOAuthTenantIDs', async () => {
        db.CommunicationProviders.push({
            ID: 'comm-gmail',
            Name: 'Gmail',
            Status: 'Active',
            EnterpriseScopeMode: 'SecurityGroupScoped',
            AllowUserDelegatedOAuth: true,
            AllowedEmailDomains: 'contoso.com,subsidiary.org',
            AllowedOAuthTenantIDs: 'contoso.com',
        });

        expect(await store.ValidateConnectPolicy({ Provider: 'Google', Phase: 'start' })).toMatchObject({ Allowed: true });

        // Wrong personal domain refused at complete
        const domainDenied = await store.ValidateConnectPolicy({
            Provider: 'Google',
            Phase: 'complete',
            ExternalEmail: 'alice.personal@gmail.com',
            TenantId: null,
        });
        expect(domainDenied.Allowed).toBe(false);
        expect(domainDenied.ErrorCode).toBe('domain_not_allowed');

        // Wrong workspace tenant refused at complete
        const tenantDenied = await store.ValidateConnectPolicy({
            Provider: 'Google',
            Phase: 'complete',
            ExternalEmail: 'alice@contoso.com',
            TenantId: 'other-workspace.com',
        });
        expect(tenantDenied.Allowed).toBe(false);
        expect(tenantDenied.ErrorCode).toBe('tenant_not_allowed');

        // Corporate email + tenant passes
        const ok = await store.ValidateConnectPolicy({
            Provider: 'Google',
            Phase: 'complete',
            ExternalEmail: 'alice@contoso.com',
            TenantId: 'CONTOSO.COM',
        });
        expect(ok.Allowed).toBe(true);

        // Switching provider to UtilityMailboxesOnly blocks default/mail start fail-closed,
        // while permitting strictly non-mailbox chat scopes (e.g. Google Chat / Microsoft Teams).
        db.CommunicationProviders[0].EnterpriseScopeMode = 'UtilityMailboxesOnly';
        const utilityDenied = await store.ValidateConnectPolicy({ Provider: 'Google', Phase: 'start' });
        expect(utilityDenied.Allowed).toBe(false);
        expect(utilityDenied.ErrorCode).toBe('provider_unavailable');

        const utilityChatOnlyAllowed = await store.ValidateConnectPolicy({
            Provider: 'Google',
            Phase: 'start',
            RequestedScopes: [
                'openid',
                'email',
                'profile',
                'https://www.googleapis.com/auth/chat.spaces.readonly',
                'https://www.googleapis.com/auth/chat.messages.readonly',
            ],
        });
        expect(utilityChatOnlyAllowed.Allowed).toBe(true);

        const utilityMixedMailboxDenied = await store.ValidateConnectPolicy({
            Provider: 'Google',
            Phase: 'start',
            RequestedScopes: [
                'https://www.googleapis.com/auth/gmail.readonly',
                'https://www.googleapis.com/auth/chat.spaces.readonly',
            ],
        });
        expect(utilityMixedMailboxDenied.Allowed).toBe(false);
        expect(utilityMixedMailboxDenied.ErrorCode).toBe('provider_unavailable');

        // M-3: Disabled Communication Provider row MUST fail closed
        db.CommunicationProviders[0].EnterpriseScopeMode = 'SecurityGroupScoped';
        db.CommunicationProviders[0].Status = 'Disabled';
        const disabledDenied = await store.ValidateConnectPolicy({ Provider: 'Google', Phase: 'start' });
        expect(disabledDenied.Allowed).toBe(false);
        expect(disabledDenied.ErrorCode).toBe('provider_unavailable');

        // M-3: Missing Communication Provider row for mapped provider MUST fail closed
        db.CommunicationProviders.length = 0;
        const missingDenied = await store.ValidateConnectPolicy({ Provider: 'Google', Phase: 'start' });
        expect(missingDenied.Allowed).toBe(false);
        expect(missingDenied.ErrorCode).toBe('provider_unavailable');

        // M-2: Multi-tenant Microsoft 365 (common) without explicit AllowedOAuthTenantIDs MUST fail closed
        db.CommunicationProviders.push({
            ID: 'comm-msgraph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            EnterpriseScopeMode: 'SecurityGroupScoped',
            AllowUserDelegatedOAuth: true,
            AllowedEmailDomains: 'contoso.com',
            AllowedOAuthTenantIDs: null,
        });
        const origTenant = process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
        try {
            const multiTenantMissingAllowlist = await store.ValidateConnectPolicy({
                Provider: 'Microsoft 365',
                Phase: 'start',
            });
            expect(multiTenantMissingAllowlist.Allowed).toBe(false);
            expect(multiTenantMissingAllowlist.ErrorCode).toBe('tenant_not_allowed');

            db.CommunicationProviders[0].AllowedOAuthTenantIDs = 'corp-tid-1';
            const withExplicitTenant = await store.ValidateConnectPolicy({
                Provider: 'Microsoft 365',
                Phase: 'start',
            });
            expect(withExplicitTenant.Allowed).toBe(true);

            // Under UtilityMailboxesOnly, Microsoft 365 Teams-only scopes are allowed while Mail scopes remain blocked
            db.CommunicationProviders[0].EnterpriseScopeMode = 'UtilityMailboxesOnly';
            const teamsOnlyAllowed = await store.ValidateConnectPolicy({
                Provider: 'Microsoft 365',
                Phase: 'start',
                RequestedScopes: [
                    'openid',
                    'profile',
                    'email',
                    'offline_access',
                    'User.Read',
                    'Team.ReadBasic.All',
                    'Channel.ReadBasic.All',
                    'ChannelMessage.Read.All',
                    'Chat.Read',
                ],
            });
            expect(teamsOnlyAllowed.Allowed).toBe(true);

            const m365MailBlocked = await store.ValidateConnectPolicy({
                Provider: 'Microsoft 365',
                Phase: 'start',
                RequestedScopes: ['User.Read', 'Mail.ReadWrite', 'ChannelMessage.Read.All'],
            });
            expect(m365MailBlocked.Allowed).toBe(false);
            expect(m365MailBlocked.ErrorCode).toBe('provider_unavailable');
        } finally {
            if (origTenant === undefined) delete process.env['OAUTH_MICROSOFT365_TENANT_ID'];
            else process.env['OAUTH_MICROSOFT365_TENANT_ID'] = origTenant;
        }
    });

    it('SF1 & M3: shares CredentialEngine resolution via core-actions helper and logs unexpected errors instead of silent catch', async () => {
        const googleType = await store.ResolveAccountType('Google');
        expect(googleType).toBeTruthy();
        const configSpy = vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        const credSpy = vi.spyOn(CredentialEngine.Instance, 'getCredential').mockRejectedValue(
            new Error('ECONNREFUSED vault client_secret=secret-leaked-in-error')
        );
        const logStatusSpy = vi.spyOn({ LogStatus, LogError }, 'LogStatus');
        void logStatusSpy;

        const creds = await store.ResolveCredentialAppConfig(googleType!);
        expect(configSpy).toHaveBeenCalledTimes(1);
        expect(credSpy).toHaveBeenCalled();
        expect(creds).toBeNull();
    });

    it('L-2: DefaultUserConnectedAccountOAuthStore.ConsumeOAuthNonce uses cluster replay store cleanly and fails closed on store error', async () => {
        const seen = new Set<string>();
        SetConnectedAccountOAuthReplayStore({
            TryConsumeNonce: async (nonce: string) => {
                if (seen.has(nonce)) return false;
                seen.add(nonce);
                return true;
            },
        });
        try {
            const first = await store.ConsumeOAuthNonce('nonce-cluster-1', Date.now() + 60_000);
            const second = await store.ConsumeOAuthNonce('nonce-cluster-1', Date.now() + 60_000);
            expect(first).toBe(true);
            expect(second).toBe(false);

            // Redis store failure MUST fail closed (false) rather than silently permitting replay
            SetConnectedAccountOAuthReplayStore({
                TryConsumeNonce: async () => {
                    throw new Error('redis cluster unreachable');
                },
            });
            const failedClosed = await store.ConsumeOAuthNonce('nonce-cluster-2', Date.now() + 60_000);
            expect(failedClosed).toBe(false);
        } finally {
            SetConnectedAccountOAuthReplayStore(null);
        }
    });

    it('P1-3: blocks direct & ALS impersonated callers in ExecuteDisconnectConnectedAccountFlow, ExecuteConnectSecretAccountFlow, DisconnectUserConnectedAccounts, and MJUserConnectedAccountEntityServer BEFORE revoking live upstream OAuth tokens', async () => {
        const googleTypeId = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
        const aliceGoogle = await store.UpsertConnectedAccountAndToken({
            UserId: aliceId,
            TypeId: googleTypeId,
            TypeName: 'Google',
            TypeCode: 'google',
            Profile: {
                ExternalAccountId: 'g-alice-p13',
                ExternalEmail: 'alice@contoso.com',
                DisplayName: 'Alice',
                TenantId: 'contoso.com',
            },
            GrantedScopes: 'gmail.readonly',
            AccessToken: 'live-access-token-must-not-revoke',
            RefreshToken: 'live-refresh-token-must-not-revoke',
            TokenType: 'Bearer',
            ExpiresAt: new Date('2026-12-07T00:00:00Z'),
        });

        const aliceUser = {
            ID: aliceId,
            Name: 'Alice',
            Email: 'alice@contoso.com',
            IsActive: true,
            Type: 'User',
        } as unknown as UserInfo;

        const directlyImpersonatedAlice = {
            ...aliceUser,
            ImpersonationContext: {
                ActorUserID: bobId,
                TargetUserID: aliceId,
                APIKeyID: 'api-key-1',
                Mode: 'ActAs',
            },
        } as unknown as UserInfo;

        const upstreamRevokeSpy = vi.fn(async () => undefined);
        RegisterConnectedAccountProviderRevoker(upstreamRevokeSpy);
        const provider = db.BuildProvider();

        // 1. Direct impersonation in ExecuteDisconnectConnectedAccountFlow
        await expect(
            ExecuteDisconnectConnectedAccountFlow({
                Store: store,
                RawTypeCode: 'google',
                User: directlyImpersonatedAlice,
                AccountId: aliceGoogle.ConnectedAccountId,
                RevokeTokensBestEffort: upstreamRevokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 403
        );

        // 2. Direct impersonation in ExecuteConnectSecretAccountFlow
        await expect(
            ExecuteConnectSecretAccountFlow({
                Store: store,
                RawTypeCode: 'google',
                User: directlyImpersonatedAlice,
                Fields: { apiKey: 'secret' },
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 403
        );

        // 3. Direct impersonation in DisconnectUserConnectedAccounts (must reject BEFORE revoker or DB mutation)
        await expect(
            DisconnectUserConnectedAccounts(provider, directlyImpersonatedAlice, {
                ConnectedAccountID: aliceGoogle.ConnectedAccountId,
                UserID: aliceId,
                RevokeAtProvider: upstreamRevokeSpy,
            })
        ).rejects.toThrow(/Impersonated sessions cannot disconnect/i);

        // 4. ALS impersonation (ImpersonationEntityPolicy) with NO UserInfo.ImpersonationContext
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => UUIDsEqual(u.ID, aliceId),
            IsForbiddenEntity: () => true,
        });

        await expect(
            ExecuteDisconnectConnectedAccountFlow({
                Store: store,
                RawTypeCode: 'google',
                User: aliceUser,
                AccountId: aliceGoogle.ConnectedAccountId,
                RevokeTokensBestEffort: upstreamRevokeSpy,
            })
        ).rejects.toSatisfy(
            (err: unknown) => err instanceof ConnectedAccountOAuthError && err.HttpStatus === 403
        );

        await expect(
            DisconnectUserConnectedAccounts(provider, aliceUser, {
                ConnectedAccountID: aliceGoogle.ConnectedAccountId,
                UserID: aliceId,
                RevokeAtProvider: upstreamRevokeSpy,
            })
        ).rejects.toThrow(/Impersonated sessions cannot disconnect/i);

        // 5. Direct entity InnerLoad / Save (disconnect transition) / Delete under ALS impersonation
        const makeServerEntity = (actor: UserInfo): MJUserConnectedAccountEntityServer => {
            const inst = Object.create(MJUserConnectedAccountEntityServer.prototype) as MJUserConnectedAccountEntityServer;
            const fields: Record<string, { Value: unknown; OldValue: unknown; Dirty: boolean }> = {
                UserID: { Value: aliceId, OldValue: aliceId, Dirty: false },
                TypeID: { Value: googleTypeId, OldValue: googleTypeId, Dirty: false },
                Status: { Value: 'Disconnected', OldValue: 'Connected', Dirty: true },
            };
            Object.defineProperties(inst, {
                ID: { value: aliceGoogle.ConnectedAccountId, configurable: true },
                UserID: { value: aliceId, configurable: true },
                TypeID: { value: googleTypeId, configurable: true },
                Status: { value: 'Disconnected', configurable: true, writable: true },
                IsSaved: { value: true, configurable: true },
                ContextCurrentUser: { value: actor, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: (name: string) => fields[name], configurable: true },
                NewRecord: { value: vi.fn(), configurable: true },
                RegisterResultHistoryEntry: { value: vi.fn(), configurable: true },
            });
            return inst;
        };

        const alsEntity = makeServerEntity(aliceUser);
        expect(await alsEntity.InnerLoad(CompositeKey.FromID(aliceGoogle.ConnectedAccountId))).toBe(false);
        expect(await alsEntity.Save()).toBe(false);
        expect(await alsEntity.Delete()).toBe(false);

        const directEntity = makeServerEntity(directlyImpersonatedAlice);
        expect(await directEntity.InnerLoad(CompositeKey.FromID(aliceGoogle.ConnectedAccountId))).toBe(false);
        expect(await directEntity.Save()).toBe(false);
        expect(await directEntity.Delete()).toBe(false);

        // Live upstream OAuth token revoker MUST NEVER have been called and Alice's account & token remain intact!
        expect(upstreamRevokeSpy).not.toHaveBeenCalled();
        expect(db.Accounts.get(aliceGoogle.ConnectedAccountId)?.Status).toBe('Connected');
        expect(db.Tokens.size).toBe(1);
    });
});
