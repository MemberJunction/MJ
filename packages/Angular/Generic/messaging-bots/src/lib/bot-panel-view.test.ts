import { describe, expect, it } from 'vitest';
import {
    EndpointPath,
    FilterAgentChoices,
    FirstSentence,
    PublishedHeading,
    StepState,
    TopErrors,
    UnsavedChangesText,
} from './bot-panel-view';

describe('FirstSentence', () => {
    it('returns the first sentence with the white space made single', () => {
        expect(FirstSentence('Does research.  Writes   reports.')).toBe('Does research.');
        expect(FirstSentence('No stop at the end')).toBe('No stop at the end');
        expect(FirstSentence(null)).toBe('');
    });
});

describe('FilterAgentChoices', () => {
    const choices = [{ Name: 'Research Agent' }, { Name: 'Sage' }, { Name: 'Betty' }];

    it('keeps names that contain the search text, with no case', () => {
        expect(FilterAgentChoices(choices, 'SEAR').map((choice) => choice.Name)).toEqual(['Research Agent']);
    });

    it('keeps all choices when the search is empty', () => {
        expect(FilterAgentChoices(choices, '  ')).toHaveLength(3);
    });
});

describe('StepState', () => {
    it('marks the earlier steps done and the given step current', () => {
        expect(StepState(1, 2)).toBe('Done');
        expect(StepState(2, 2)).toBe('Current');
        expect(StepState(3, 2)).toBe('Todo');
    });
});

describe('PublishedHeading', () => {
    it('names the state of the new bot', () => {
        expect(PublishedHeading('Sage', 'Running')).toBe('Sage is running');
        expect(PublishedHeading('Sage', 'Failed')).toBe('Sage did not start');
        expect(PublishedHeading('Sage', 'Disabled')).toBe('Sage is disabled');
        expect(PublishedHeading('Sage', 'Active')).toBe('Sage is saved');
    });
});

describe('EndpointPath', () => {
    it('returns the path of the endpoint URL', () => {
        expect(EndpointPath('https://api.example.org/webhook/teams/sage')).toBe('/webhook/teams/sage');
    });

    it('returns the text as it is when it is not a URL, and null for null', () => {
        expect(EndpointPath('not a url')).toBe('not a url');
        expect(EndpointPath(null)).toBeNull();
    });
});

describe('TopErrors', () => {
    it('returns the errors that have no input, and the Name error', () => {
        const errors = [
            { Field: 'AppID', Message: 'Bad app ID' },
            { Field: 'Name', Message: 'Name in use' },
            { Field: 'AgentID', Message: 'Agent has a bot' },
        ];
        expect(TopErrors(errors).map((error) => error.Field)).toEqual(['Name', 'AgentID']);
    });
});

describe('UnsavedChangesText', () => {
    it('counts the changes, or returns null for none', () => {
        expect(UnsavedChangesText(0)).toBeNull();
        expect(UnsavedChangesText(1)).toBe('1 unsaved change');
        expect(UnsavedChangesText(3)).toBe('3 unsaved changes');
    });
});
