/**
 * @fileoverview Entry point for the bundled Angular 21 MemberJunction Desktop L3 renderer
 * served locally from `app://mj-shell/index.html` inside Electron.
 */

import { provideHttpClient } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { DesktopShellAppComponent } from './app/desktop-shell-app.component';
import { DESKTOP_RENDERER_REGISTERED_CLASS_NAMES } from './generated/class-registrations';

// Retain @RegisterClass decorators across core-entities, AI runtime, and L1/L2 Angular widgets
void DESKTOP_RENDERER_REGISTERED_CLASS_NAMES.length;

bootstrapApplication(DesktopShellAppComponent, {
  providers: [provideAnimations(), provideHttpClient()],
}).catch((err: unknown) => {
  console.error('[MJDesktopRenderer] Angular bootstrap failed:', err);
});
