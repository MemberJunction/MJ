import { describe, expect, it } from 'vitest';
import {
    SERVER_MANAGED_NOTETAKER_SESSION_FIELDS,
    ValidateNotetakerSessionClientMutation,
} from '../custom/MJNotetakerSessionEntityServer.server';

function makeFieldStates(overrides?: Record<string, { value?: unknown; dirty?: boolean }>) {
    return SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(name => ({
        Name: name,
        Value: overrides?.[name]?.value ?? null,
        Dirty: overrides?.[name]?.dirty ?? false,
    }));
}

describe('MJNotetakerSessionEntityServer disclosure & status forgery protection (B3)', () => {
    it('rejects client create attempting to forge DisclosureMethod or DisclosurePostedAt', () => {
        const methodRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates({
                DisclosureMethod: { value: 'Posted To Meeting', dirty: true },
            }),
        });
        expect(methodRefusal).toContain('DisclosureMethod');

        const tsRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates({
                DisclosurePostedAt: { value: new Date(), dirty: true },
            }),
        });
        expect(tsRefusal).toContain('DisclosurePostedAt');
    });

    it('rejects client create attempting to start a session directly in Recording status', () => {
        const refusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Recording',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates(),
        });
        expect(refusal).toContain('Preparing');
    });

    it('rejects client update attempting to modify disclosure evidence or transition Status to Recording/Completed', () => {
        const disclosureRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: false,
            serverManagedFieldStates: makeFieldStates({
                DisclosurePostedAt: { value: new Date(), dirty: true },
            }),
        });
        expect(disclosureRefusal).toContain('DisclosurePostedAt');

        const statusRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: false,
            status: 'Recording',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates(),
        });
        expect(statusRefusal).toContain('server-managed');
    });

    it('allows client create in Preparing with clean fields, client update to Cancelled or Scratchpad, and full System transitions', () => {
        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: false,
                isSystemUser: false,
                status: 'Preparing',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates(),
            })
        ).toBeNull();

        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: true,
                isSystemUser: false,
                status: 'Cancelled',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates(),
            })
        ).toBeNull();

        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: true,
                isSystemUser: true,
                status: 'Recording',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates({
                    DisclosureMethod: { value: 'Posted To Meeting', dirty: true },
                    DisclosurePostedAt: { value: new Date(), dirty: true },
                    StartedAt: { value: new Date(), dirty: true },
                }),
            })
        ).toBeNull();
    });
});
