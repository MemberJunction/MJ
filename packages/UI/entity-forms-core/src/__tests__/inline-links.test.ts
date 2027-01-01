import { describe, it, expect, vi } from 'vitest';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { ParseInAppLinkTokens, SerializeAppLinkToken, SerializeMentionToken, SerializeRecordLinkToken, type InAppLinkToken } from '@memberjunction/global';
import {
    AppChipClickedEventArgs,
    BuildChipActivation,
    BuildTokenFromPickerItem,
    NormalizeChipIconClass,
    RecordChipClickedEventArgs,
    ResolveInAppLinkChipView,
    ResolveRecordChipCompositeKey,
    SearchLinkableEntities,
    SearchLinkableRecords,
} from '../inline-links/index.js';

/** Minimal metadata fake (cache-only lookups the chip model performs). */
function provider(opts: { nameReadable?: boolean } = {}): IMetadataProvider {
    const readable = { GetUserPermisions: () => ({ CanRead: true }), IncludeInAPI: true };
    const accounts = {
        ...readable, Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-building',
        PrimaryKeys: [{ Name: 'AccountID' }], NameField: { Name: 'Account Name' },
        IsFieldReadableByUser: () => opts.nameReadable !== false,
    };
    const lines = { ...readable, Name: 'Order Lines', DisplayNameOrName: 'Order Lines', Icon: null, PrimaryKeys: [{ Name: 'OrderID' }, { Name: 'LineNo' }], NameField: null };
    const hidden = { ...readable, IncludeInAPI: false, Name: 'Hidden', DisplayNameOrName: 'Hidden', Icon: null, PrimaryKeys: [{ Name: 'ID' }], NameField: null };
    const keyless = { ...readable, Name: 'Keyless', DisplayNameOrName: 'Keyless', Icon: null, PrimaryKeys: [], NameField: null };
    const secret = { GetUserPermisions: () => ({ CanRead: false }), IncludeInAPI: true, Name: 'Secrets', DisplayNameOrName: 'Secrets', Icon: null, PrimaryKeys: [{ Name: 'ID' }], NameField: null };
    const byName: Record<string, unknown> = { Accounts: accounts, 'Order Lines': lines };
    return {
        CurrentUser: { ID: 'u1' },
        Entities: [accounts, lines, hidden, keyless, secret],
        EntityByName: (n: string) => byName[n],
        Applications: [{ ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox' }],
    } as unknown as IMetadataProvider;
}

const tok = (text: string): InAppLinkToken => ParseInAppLinkTokens(text).Tokens[0];

describe('inline-link chip model (L2)', () => {
    it('resolves the entity\'s real PK field names, never assuming ID', () => {
        const key = ResolveRecordChipCompositeKey(tok(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })), provider());
        expect(key?.KeyValuePairs).toEqual([{ FieldName: 'AccountID', Value: 'a1' }]);
    });

    it('a single-PK entity accepts the conventional ID key (wiki [[Entity|id]]) — Chat fallback', () => {
        const key = ResolveRecordChipCompositeKey(tok('[[Accounts|a9|Acme]]'), provider());
        expect(key?.KeyValuePairs).toEqual([{ FieldName: 'AccountID', Value: 'a9' }]);
    });

    it('never mistakes an unrelated sibling field for the key', () => {
        const t = tok('@{"type":"record","entityName":"Accounts","Status":"Active","name":"Acme"}');
        expect(ResolveRecordChipCompositeKey(t, provider())).toBeNull();
        expect(ResolveInAppLinkChipView(t, provider()).Navigable).toBe(false);
    });

    it('resolves composite keys and rejects partial ones', () => {
        const ok = ResolveRecordChipCompositeKey(tok(SerializeRecordLinkToken('Order Lines', 'L', { OrderID: 'o1', LineNo: 3 })), provider());
        expect(ok?.KeyValuePairs).toEqual([{ FieldName: 'OrderID', Value: 'o1' }, { FieldName: 'LineNo', Value: '3' }]);
        expect(ResolveRecordChipCompositeKey(tok(SerializeRecordLinkToken('Order Lines', 'L', { OrderID: 'o1' })), provider())).toBeNull();
    });

    it('builds chip views for records, apps and mentions', () => {
        const rec = ResolveInAppLinkChipView(tok(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })), provider());
        expect(rec).toMatchObject({ KindClass: 'mj-ilink-chip--record', IconClass: 'fa-solid fa-building', Label: 'Acme', Navigable: true });
        const app = ResolveInAppLinkChipView(tok(SerializeAppLinkToken({ AppNameOrID: 'inbox', Label: 'Mail' })!), provider());
        expect(app).toMatchObject({ KindClass: 'mj-ilink-chip--app', IconClass: 'fa-solid fa-inbox', Navigable: true });
        const agent = ResolveInAppLinkChipView(tok(SerializeMentionToken('agent', 'g', 'Sage')), provider());
        expect(agent).toMatchObject({ KindClass: 'mj-ilink-chip--agent', Label: '@Sage', Navigable: false });
    });

    it('builds activation args per kind', () => {
        expect(BuildChipActivation(tok(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })), provider(), true)).toBeInstanceOf(RecordChipClickedEventArgs);
        const app = BuildChipActivation(tok(SerializeAppLinkToken({ AppNameOrID: 'Inbox', NavItemName: 'Cal', QueryParams: { v: 'w' } })!), provider(), false);
        expect(app).toBeInstanceOf(AppChipClickedEventArgs);
        expect(app).toMatchObject({ AppNameOrID: 'Inbox', NavItemName: 'Cal', QueryParams: { v: 'w' } });
        expect(BuildChipActivation(tok(SerializeMentionToken('agent', 'g', 'Sage')), provider(), false)).toBeNull();
    });

    it('normalizes metadata icons', () => {
        expect(NormalizeChipIconClass('fa-user', 'x')).toBe('fa-solid fa-user');
        expect(NormalizeChipIconClass('fa-regular fa-user', 'x')).toBe('fa-regular fa-user');
        expect(NormalizeChipIconClass('javascript:alert(1)', 'fb')).toBe('fb');
        expect(NormalizeChipIconClass(null, 'fb')).toBe('fb');
    });
});

describe('inline-link picker search (L2)', () => {
    it('offers only API-exposed, keyed, readable entities', () => {
        expect(SearchLinkableEntities(provider(), '').map(e => e.Label)).toEqual(['Accounts', 'Order Lines']);
    });

    it('record search bracket-quotes OrderBy and selects the readable name field', async () => {
        const runView = vi.fn().mockResolvedValue({ Success: true, Results: [{ AccountID: 'a1', 'Account Name': 'Acme' }] });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);
        const items = await SearchLinkableRecords(provider(), 'Accounts', 'ac');
        expect(runView.mock.calls[0][0]).toMatchObject({ OrderBy: '[Account Name]', Fields: ['AccountID', 'Account Name'], UserSearchString: 'ac' });
        expect(runView.mock.calls[0][1]).toEqual({ ID: 'u1' }); // contextUser passed for server / multi-user providers
        expect(items.map(i => i.Label)).toEqual(['Acme']);
        expect(BuildTokenFromPickerItem(items[0])).toBe(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' }));
    });

    it('falls back to primary keys when field-level security hides the name field', async () => {
        const runView = vi.fn().mockResolvedValue({ Success: true, Results: [{ AccountID: 'a1' }] });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);
        const items = await SearchLinkableRecords(provider({ nameReadable: false }), 'Accounts', '');
        expect(runView.mock.calls[0][0]).toMatchObject({ OrderBy: undefined, Fields: ['AccountID'] });
        expect(items.map(i => i.Label)).toEqual(['a1']);
    });
});
