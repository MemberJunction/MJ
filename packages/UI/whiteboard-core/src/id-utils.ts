/**
 * Pure L0 case-insensitive ID comparison helper (zero `@memberjunction/global` dependency).
 */
export function CompareWhiteboardIds(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a == null || b == null) {
        return a == null && b == null;
    }
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}
