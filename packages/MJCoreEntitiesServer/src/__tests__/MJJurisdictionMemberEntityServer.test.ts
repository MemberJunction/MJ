import { describe, expect, it } from 'vitest';
import {
    WouldJurisdictionMembershipCreateCycle,
    type JurisdictionMemberEdge,
} from '../custom/MJJurisdictionMemberEntityServer.server';

describe('WouldJurisdictionMembershipCreateCycle', () => {
    const edges: JurisdictionMemberEdge[] = [
        { ID: 'e1', GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' },
        { ID: 'e2', GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-de' },
        { ID: 'e3', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-us-ca' },
    ];

    it('rejects self-membership (case-insensitive UUID match)', () => {
        expect(WouldJurisdictionMembershipCreateCycle('JUR-US', 'jur-us', edges)).toBe(true);
    });

    it('rejects direct reverse edge creating a 2-node cycle', () => {
        expect(WouldJurisdictionMembershipCreateCycle('jur-us-ca', 'jur-us', edges)).toBe(true);
    });

    it('rejects multi-hop cycle (DE -> EEA when EEA -> EU -> DE exists)', () => {
        expect(WouldJurisdictionMembershipCreateCycle('jur-de', 'jur-eea', edges)).toBe(true);
    });

    it('allows valid non-cyclic edges including diamond DAGs', () => {
        const withWestCoast: JurisdictionMemberEdge[] = [
            ...edges,
            { ID: 'e4', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-west' },
        ];
        // Diamond: US -> WestCoast -> US-CA alongside US -> US-CA is a valid DAG
        expect(WouldJurisdictionMembershipCreateCycle('jur-west', 'jur-us-ca', withWestCoast)).toBe(false);
        expect(WouldJurisdictionMembershipCreateCycle('jur-eu', 'jur-fr', edges)).toBe(false);
    });

    it('ignores the edge being updated when ignoreEdgeId is supplied', () => {
        // Reversing e3 alone when ignoring e3 does not form a cycle
        expect(WouldJurisdictionMembershipCreateCycle('jur-us-ca', 'jur-us', edges, 'e3')).toBe(false);
    });
});
