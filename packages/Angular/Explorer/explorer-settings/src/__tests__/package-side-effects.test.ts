/**
 * MJ Explorer loads this package only through lazy `import('@memberjunction/ng-explorer-settings/settings.module')`
 * calls, and the class registration manifest of `@memberjunction/ng-bootstrap-lite` leaves it out. So no
 * code refers to its `@RegisterClass` classes by name; ClassFactory finds them by key. In a production
 * build, the Angular optimizer lets the bundler remove a decorated class of a package that `package.json`
 * marks as free of side effects. `sideEffects: true` keeps these classes and their registrations.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('package.json sideEffects', () => {
  it('is true, so production builds keep the classes that register with ClassFactory', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { sideEffects?: boolean | string[] };
    expect(manifest.sideEffects).toBe(true);
  });
});
