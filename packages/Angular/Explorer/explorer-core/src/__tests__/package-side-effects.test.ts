/**
 * Some `@RegisterClass` classes of this package, for example `NotificationsResource` and
 * `ChatTasksResource`, are not in the class registration manifest. Only their NgModule declares them,
 * and ClassFactory finds them by key. In a production build, the Angular optimizer removes the NgModule
 * declarations and lets the bundler remove a decorated class of a package that `package.json` marks as
 * free of side effects. `sideEffects: true` keeps these classes and their registrations.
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
