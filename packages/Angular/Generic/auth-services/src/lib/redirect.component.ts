import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { MJAuthBase } from './mjexplorer-auth-base.service';

/**
 * Generic redirect component that handles OAuth callbacks for all providers
 * This replaces the MSAL-specific redirect component to work with any auth provider
 */
@Component({
  standalone: false,
  selector: 'app-redirect',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (isProcessing) {
      <div style="display: flex; justify-content: center; align-items: center; height: 100vh;">
        <div style="text-align: center;">
          <h2>Processing authentication...</h2>
          <p>Please wait while we complete your login.</p>
        </div>
      </div>
    }
    `
})
export class RedirectComponent implements OnInit {
  IsProcessing = false;

  /** @deprecated Use {@link IsProcessing}. */
  get isProcessing() {
    return this.IsProcessing;
  }
  /** @deprecated Use {@link IsProcessing}. */
  set isProcessing(value) {
    this.IsProcessing = value;
  }

  constructor(
    private authService: MJAuthBase,
    private cdr: ChangeDetectorRef
  ) {}

  async ngOnInit() {
    // Only show the processing message if we're actually handling an auth redirect
    // Check for auth codes in the URL that indicate we're in a redirect flow
    const hasAuthCode = window.location.hash.includes('code=') ||
                       window.location.hash.includes('id_token=') ||
                       window.location.search.includes('code=') ||
                       window.location.search.includes('state=');

    // Don't handle MCP OAuth callbacks - those go to /oauth/callback and are handled
    // by the OAuthCallbackComponent in explorer-core. This component only handles
    // the main application auth (MSAL/Azure AD).
    const isMCPOAuthCallback = window.location.pathname.startsWith('/oauth/callback');

    if (hasAuthCode && !isMCPOAuthCallback) {
      this.IsProcessing = true;
      this.cdr.markForCheck();
      try {
        // Handle the callback for the current auth provider
        await this.authService.handleCallback();
        // Restore any safe same-origin deep link (e.g. /app/inbox?notification=<id>) stashed before login.
        const returnUrl = this.authService.consumePostLoginReturnUrl();
        if (returnUrl) {
          const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
          if (returnUrl !== currentRelative) {
            window.location.replace(returnUrl);
          }
        }
      } catch (error) {
        console.error('Error handling auth callback:', error);
      } finally {
        // Always hide the component after processing
        this.IsProcessing = false;
        this.cdr.markForCheck();
      }
    }
  }
}