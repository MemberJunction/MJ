import { InjectionToken } from '@angular/core';
import type { Observable } from 'rxjs';

/** Panel actions available to live call controls only when hosted in the chat floater. */
export interface FloatingCallHost {
    readonly CallElapsed$: Observable<string>;
    readonly Maximized: boolean;
    Collapse(): void;
    ToggleMaximize(): void;
    OnOpenFullChatWorkspace(): void;
}

export const FLOATING_CALL_HOST = new InjectionToken<FloatingCallHost>('Floating call host');
