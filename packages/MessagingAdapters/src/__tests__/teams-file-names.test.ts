/**
 * Unit tests for teams-file-names.ts — names of the files the bot uploads to a user's OneDrive.
 */
import { describe, it, expect } from 'vitest';
import { LocalDate, TeamsFileNames } from '../teams/teams-file-names.js';

describe('TeamsFileNames', () => {
    it('adds the date, and a counter from the second file with the same name on the same day', () => {
        const names = new TeamsFileNames();

        expect([
            names.Next('Actions.csv', 'user-1', '2026-12-01'),
            names.Next('actions.CSV', 'user-1', '2026-12-01'),
            names.Next('Actions.csv', 'user-2', '2026-12-01'),
            names.Next('Actions.csv', 'user-1', '2026-12-02'),
        ]).toEqual([
            'Actions 2026-12-01.csv',
            'actions 2026-12-01 (2).CSV',
            'Actions 2026-12-01.csv',
            'Actions 2026-12-02.csv',
        ]);
    });
});

describe('LocalDate', () => {
    it('gives the date in the time zone, or in UTC when the time zone is unknown', () => {
        const now = new Date('2026-12-02T05:24:44Z');

        expect([LocalDate('America/Chicago', now), LocalDate('Not/AZone', now), LocalDate(undefined, now)])
            .toEqual(['2026-12-01', '2026-12-02', '2026-12-02']);
    });
});
