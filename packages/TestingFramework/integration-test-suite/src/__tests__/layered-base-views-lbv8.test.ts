import { describe, expect, it } from 'vitest';
import {
    FindMissingInnerReloptions,
    FindUnprotectedRLSLayeredViews,
    ParsePGReloptionFlags,
} from '../checks/layered-base-views.checks';

describe('layered-base-views.LBV8 reloption helpers', () => {
    it('normalizes boolean PostgreSQL reloption flags (true/on/1, false/off/0)', () => {
        expect([...ParsePGReloptionFlags('security_invoker=on, security_barrier=1, check_option=local')]).toEqual([
            'security_invoker=true',
            'security_barrier=true',
            'check_option=local',
        ]);
        expect([...ParsePGReloptionFlags('security_invoker=0, security_barrier=OFF')]).toEqual([
            'security_invoker=false',
            'security_barrier=false',
        ]);
        expect(ParsePGReloptionFlags('').size).toBe(0);
    });

    it('detects outer views missing reloptions carried by their inner view while skipping literal _Unfiltered', () => {
        const violations = FindMissingInnerReloptions([
            {
                Kind: 'layered',
                SchemaName: 'app',
                OuterView: 'vwOrders',
                InnerView: 'vwOrdersGenerated',
                OuterOpts: 'security_invoker=on,security_barrier=1',
                InnerOpts: 'security_invoker=true,security_barrier=true',
            },
            {
                Kind: 'layered',
                SchemaName: 'app',
                OuterView: 'vwContacts',
                InnerView: 'vwContactsGenerated',
                OuterOpts: 'security_invoker=true',
                InnerOpts: 'security_invoker=true,security_barrier=true',
            },
            {
                Kind: 'alternate',
                SchemaName: 'app',
                OuterView: 'vwOrders_Unfiltered',
                InnerView: 'vwOrders',
                OuterOpts: '',
                InnerOpts: 'security_invoker=true,security_barrier=true',
            },
        ]);

        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain('layered app.vwContacts (over vwContactsGenerated)');
        expect(violations[0]).toContain('security_barrier=true');
    });

    it('flags RLS-backed layered and alternate views missing security_invoker or security_barrier even when inner and outer both lost them', () => {
        const violations = FindUnprotectedRLSLayeredViews([
            {
                Kind: 'layered',
                ViewSchema: 'app',
                ViewName: 'vwContacts',
                ViewOpts: '',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
            {
                Kind: 'layered-inner',
                ViewSchema: 'app',
                ViewName: 'vwContactsGenerated',
                ViewOpts: '',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
            // Duplicate pair entry for the same view/table must be deduplicated
            {
                Kind: 'alternate-inner',
                ViewSchema: 'app',
                ViewName: 'vwContacts',
                ViewOpts: '',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
            // Compliant view passes
            {
                Kind: 'alternate',
                ViewSchema: 'app',
                ViewName: 'vwContactsActive',
                ViewOpts: 'security_invoker=on,security_barrier=1',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
            // Literal _Unfiltered wrapper is excluded
            {
                Kind: 'alternate',
                ViewSchema: 'app',
                ViewName: 'vwContacts_Unfiltered',
                ViewOpts: '',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
            // View ending in "unfiltered" without a leading underscore is NOT excluded
            {
                Kind: 'alternate',
                ViewSchema: 'app',
                ViewName: 'vwContactsAlphaunfiltered',
                ViewOpts: 'security_invoker=true',
                RLSTableSchema: 'app',
                RLSTableName: 'Contact',
            },
        ]);

        expect(violations).toHaveLength(3);
        expect(violations[0]).toContain('app.vwContacts (reads RLS table app.Contact)');
        expect(violations[0]).toContain('security_invoker=true, security_barrier=true');
        expect(violations[1]).toContain('app.vwContactsGenerated (reads RLS table app.Contact)');
        expect(violations[2]).toContain('app.vwContactsAlphaunfiltered (reads RLS table app.Contact)');
        expect(violations[2]).toContain('security_barrier=true');
    });
});
