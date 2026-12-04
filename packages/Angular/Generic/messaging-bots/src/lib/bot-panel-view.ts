import type { MessagingBotFieldError } from '@memberjunction/core-entities';
import type { BotRowState } from './bot-row-view';
import { UnplacedErrors } from './messaging-bot-form';
import type { PublishStep } from './publish-steps';

/** How the stepper shows a step. */
export type StepStateName = 'Done' | 'Current' | 'Todo';

/** The first sentence of a text, with the white space made single. */
export function FirstSentence(text: string | null | undefined): string {
    const clean = (text ?? '').replace(/\s+/g, ' ').trim();
    return clean.split(/(?<=[.!?])\s/)[0] ?? '';
}

/** The choices whose name contains the search text, with no case. An empty search keeps all. */
export function FilterAgentChoices<T extends { Name: string }>(choices: readonly T[], search: string): T[] {
    const text = search.trim().toLowerCase();
    return text ? choices.filter((choice) => choice.Name.toLowerCase().includes(text)) : [...choices];
}

/** The state of a step in the stepper, for the current step. */
export function StepState(step: PublishStep, current: PublishStep): StepStateName {
    if (step < current) {
        return 'Done';
    }
    return step === current ? 'Current' : 'Todo';
}

/** The heading of the last publish step, from the live state of the new bot. */
export function PublishedHeading(name: string, state: BotRowState): string {
    switch (state) {
        case 'Running':
            return `${name} is running`;
        case 'Failed':
            return `${name} did not start`;
        case 'Disabled':
            return `${name} is disabled`;
        default:
            return `${name} is saved`;
    }
}

/** The path part of an endpoint URL. A text that is not a URL comes back as it is. */
export function EndpointPath(url: string | null): string | null {
    if (url === null) {
        return null;
    }
    try {
        return new URL(url).pathname;
    } catch {
        return url;
    }
}

/** The errors that the panels show at the top: the Name error and the errors with no input. */
export function TopErrors(errors: readonly MessagingBotFieldError[]): MessagingBotFieldError[] {
    return [...errors.filter((error) => error.Field === 'Name'), ...UnplacedErrors(errors)];
}

/** The footer text of the edit panel, or null when nothing changed. */
export function UnsavedChangesText(count: number): string | null {
    if (count === 0) {
        return null;
    }
    return `${count} unsaved ${count === 1 ? 'change' : 'changes'}`;
}
