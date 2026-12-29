/**
 * @fileoverview Regression tests for GitHub issue #7571.
 *
 * When a user lacked read permission on an entity (e.g. opening a related-entity
 * section whose role grants no `CanRead`), `EntityDataGridComponent.FriendlyErrorMessage`
 * showed "The server may be busy or briefly unreachable — retrying usually fixes this."
 * with a Retry button. Retrying cannot fix a permission refusal.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';

function createGridWithError(message: string): EntityDataGridComponent {
    const component = Object.create(EntityDataGridComponent.prototype) as EntityDataGridComponent;
    Object.assign(component as object, { _errorMessage: message });
    return component;
}

describe('EntityDataGridComponent — permission error handling (#7571)', () => {
    const permissionErrors: Array<[string, string]> = [
        [
            'MJCore / MJServer plural read permission refusal (exact #7571 message)',
            'User alice@example.com does not have read permissions on MJ_BizApps_Common: Activity Sync Run Details',
        ],
        [
            'MJCore singular permission refusal',
            'User does not have Read permission on Entities',
        ],
        [
            'Alternate base view permission refusal',
            "User 'alice@example.com' does not have permission to read entity 'Orders'.",
        ],
        [
            'PostgreSQL permission denied',
            'permission denied for table AIAgentRequest',
        ],
        [
            'SQL Server SELECT permission denied',
            "The SELECT permission was denied on the object 'Orders', database 'MJ', schema '__mj'.",
        ],
        [
            'HTTP 401 Unauthorized',
            '401 Unauthorized',
        ],
        [
            'HTTP 403 Forbidden',
            'HTTP 403 Forbidden',
        ],
        [
            'not authorized error',
            'Caller is not authorized to view this entity.',
        ],
        [
            'Access denied error',
            'Access denied',
        ],
        [
            'do not have permission error',
            'You do not have permission to view this data.',
        ],
        [
            "don't have access error",
            "You don't have access to this resource.",
        ],
        [
            'insufficient permissions error',
            'Insufficient permissions to load records.',
        ],
    ];

    it.each(permissionErrors)(
        'recognizes %s as a permission error without blaming the server or offering Retry',
        (_label, rawError) => {
            const grid = createGridWithError(rawError);

            expect(grid.IsPermissionError).toBe(true);
            expect(grid.ErrorStateTitle).toBe('Access denied');
            expect(grid.ErrorStateIcon).toBe('fa-solid fa-lock');
            expect(grid.ErrorStateVariant).toBe('warning');
            expect(grid.ErrorStateActionText).toBe('');
            expect(grid.FriendlyErrorMessage).toContain("You don't have permission");
            expect(grid.FriendlyErrorMessage).not.toContain('server may be busy');
            expect(grid.FriendlyErrorMessage).toContain(`(Detail: ${rawError})`);
        },
    );

    const transientErrors: Array<[string, string]> = [
        ['empty message', ''],
        ['network fetch failure', 'Failed to fetch'],
        ['timeout', 'Request timed out after 30000ms'],
        ['server 500 error', '500 Internal Server Error'],
        ['connection refused', 'ECONNREFUSED'],
        ['generic load failure', 'Failed to load data'],
        ['incidental mention of permission entity name', 'Timeout querying Entity Permissions'],
        ['permission word separated by sentence terminator', 'Record does not have any items; contact admin for permissions'],
    ];

    it.each(transientErrors)(
        'treats %s as a retryable load error',
        (_label, rawError) => {
            const grid = createGridWithError(rawError);

            expect(grid.IsPermissionError).toBe(false);
            expect(grid.ErrorStateTitle).toBe("Couldn't load this data");
            expect(grid.ErrorStateIcon).toBe('fa-solid fa-triangle-exclamation');
            expect(grid.ErrorStateVariant).toBe('error');
            expect(grid.ErrorStateActionText).toBe('Retry');
            expect(grid.FriendlyErrorMessage).toContain('The server may be busy or briefly unreachable');
            if (rawError) {
                expect(grid.FriendlyErrorMessage).toContain(`(Detail: ${rawError})`);
            } else {
                expect(grid.FriendlyErrorMessage).not.toContain('(Detail:');
            }
        },
    );

    it('binds error-state properties dynamically in entity-data-grid.component.html', () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const templatePath = resolve(here, '../lib/entity-data-grid/entity-data-grid.component.html');
        const html = readFileSync(templatePath, 'utf8');

        expect(html).toContain('[Variant]="ErrorStateVariant"');
        expect(html).toContain('[Icon]="ErrorStateIcon"');
        expect(html).toContain('[Title]="ErrorStateTitle"');
        expect(html).toContain('[Message]="FriendlyErrorMessage"');
        expect(html).toContain('[ActionText]="ErrorStateActionText"');
        expect(html).not.toContain('ActionText="Retry"');
    });
});
