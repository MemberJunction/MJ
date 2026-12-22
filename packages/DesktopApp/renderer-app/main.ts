/**
 * @fileoverview Entry point for the lean bundled Angular 21 MemberJunction Desktop
 * local `app://mj-shell/index.html` runtime (Workspace Picker / Connect Screen,
 * Companion Overlays, and Tamper-Proof Security Dialogs).
 */

import { provideHttpClient } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { DesktopShellAppComponent } from './app/desktop-shell-app.component';

bootstrapApplication(DesktopShellAppComponent, {
  providers: [provideHttpClient()],
}).catch((err: unknown) => {
  console.error('[MJDesktopRenderer] Angular bootstrap failed:', err);
});
