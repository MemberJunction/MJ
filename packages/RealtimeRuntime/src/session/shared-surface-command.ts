/** Handles are opaque and valid only for the last inspection of this grant's target. */
export type SharedSurfaceCommand =
    | { operation: 'inspect'; offset?: number }
    | { operation: 'click'; target: string }
    | { operation: 'type'; target: string; text: string }
    | { operation: 'scroll'; target: string; direction: 'up' | 'down' | 'left' | 'right' };

export interface SharedSurfaceElement {
    target: string;
    role: 'link' | 'tab' | 'button' | 'searchbox' | 'region';
    label: string;
}

export interface SharedSurfaceResult {
    Success: boolean;
    Data?: { Controls: SharedSurfaceElement[]; Total: number; NextOffset: number | null };
    ErrorMessage?: string;
}

export interface SharedSurfaceAudit {
    Operation: SharedSurfaceCommand['operation'] | 'invalid' | 'grant' | 'revoke';
    Outcome: 'success' | 'denied' | 'failed';
}

/** Copy validated primitives before enqueueing. No selectors, coordinates or ambient-window fallback. */
export function ParseSurfaceCommand(params: Record<string, unknown>): SharedSurfaceCommand | null {
    const { operation, offset, target, text, direction } = params;
    const only = (...keys: string[]) => Object.keys(params).every(key => key === 'operation' || keys.includes(key));
    if (operation === 'inspect' && only('offset')) {
        if (offset === undefined) return { operation };
        return typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? { operation, offset } : null;
    }
    if (typeof target !== 'string' || !target.trim()) return null;
    if (operation === 'click' && only('target')) return { operation, target };
    if (operation === 'type' && only('target', 'text') && typeof text === 'string' && !/[\r\n]/.test(text)) {
        return { operation, target, text };
    }
    if (operation === 'scroll' && only('target', 'direction') &&
        (direction === 'left' || direction === 'right' || direction === 'up' || direction === 'down')) {
        return { operation, target, direction };
    }
    return null;
}
