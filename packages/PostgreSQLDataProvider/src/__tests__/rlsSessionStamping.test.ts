import { describe, it, expect, vi } from 'vitest';
import {
    BuildRLSSessionStamp,
    EMPTY_RLS_SESSION_STAMP,
    RLS_SESSION_KEYS,
    UserInfo,
} from '@memberjunction/core';
import {
    ApplyPostgreSQLSessionStamp,
    BuildPostgreSQLSessionStampQuery,
    type PGRLSStampableClient,
} from '../rlsSessionStamping.js';

function makeUser(overrides: Partial<{
    ID: string;
    Email: string;
    UserRoles: Array<{ RoleID: string; Role: string }>;
    MagicLinkScope: { ResourceID: string; ResourceType: string };
    APIKeyActingContext: {
        ActingOrganizationID?: string | null;
        ActingPersonID?: string | null;
        ActingScopeID?: string | null;
    };
}> = {}): UserInfo {
    const user = new UserInfo(undefined, {
        ID: overrides.ID ?? '11111111-2222-3333-4444-555555555555',
        Email: overrides.Email ?? 'Alice@Example.com',
        Name: 'Alice',
        UserRoles: overrides.UserRoles ?? [
            { RoleID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', Role: 'UI' },
        ],
    });
    if (overrides.MagicLinkScope) {
        user.MagicLinkScope = overrides.MagicLinkScope as UserInfo['MagicLinkScope'];
    }
    if (overrides.APIKeyActingContext) {
        user.APIKeyActingContext = overrides.APIKeyActingContext as UserInfo['APIKeyActingContext'];
    }
    return user;
}

describe('BuildPostgreSQLSessionStampQuery', () => {
    it('builds a single-statement 8-key set_config query defaulting isLocal to true', () => {
        const stamp = BuildRLSSessionStamp(
            makeUser({
                MagicLinkScope: { ResourceID: 'conv-7', ResourceType: 'Conversation' },
                APIKeyActingContext: {
                    ActingOrganizationID: 'org-1',
                    ActingPersonID: 'person-2',
                    ActingScopeID: 'scope-3',
                },
            })
        );

        const built = BuildPostgreSQLSessionStampQuery(stamp);
        for (const key of Object.values(RLS_SESSION_KEYS)) {
            expect(built.SQL).toContain(`set_config('${key}'`);
        }
        expect(built.Params).toEqual([
            '11111111-2222-3333-4444-555555555555',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'alice@example.com',
            'conv-7',
            'Conversation',
            'org-1',
            'person-2',
            'scope-3',
            true,
        ]);
    });

    it('maps absent fields and EMPTY_RLS_SESSION_STAMP to empty strings so PG resets prior GUC values cleanly', () => {
        const built = BuildPostgreSQLSessionStampQuery(EMPTY_RLS_SESSION_STAMP);
        expect(built.Params).toEqual(['', '', '', '', '', '', '', '', true]);
    });

    it('honors explicit isLocal = false when requested', () => {
        const built = BuildPostgreSQLSessionStampQuery(EMPTY_RLS_SESSION_STAMP, false);
        expect(built.Params[8]).toBe(false);
    });
});

describe('ApplyPostgreSQLSessionStamp', () => {
    it('executes exactly one parameterized query on the provided client', async () => {
        const queryMock = vi.fn().mockResolvedValue({ rows: [{}] });
        const client: PGRLSStampableClient = { query: queryMock };
        const stamp = BuildRLSSessionStamp(makeUser());

        await ApplyPostgreSQLSessionStamp(client, stamp, true);

        expect(queryMock).toHaveBeenCalledTimes(1);
        const [sqlText, params] = queryMock.mock.calls[0];
        expect(sqlText).toContain("set_config('mj.user_id', $1, $9)");
        expect(params).toEqual([
            '11111111-2222-3333-4444-555555555555',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'alice@example.com',
            '',
            '',
            '',
            '',
            '',
            true,
        ]);
    });
});
