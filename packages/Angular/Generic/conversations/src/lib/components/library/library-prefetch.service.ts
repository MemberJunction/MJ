import { DestroyRef, Injectable, OnDestroy } from '@angular/core';
import { BaseEntity, BaseEntityEvent, IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import { Subscription } from 'rxjs';
import { DEFAULT_LIBRARY_PAGE_SIZE, InitialScopedWorkspaceLoadResult, LoadLibraryFirstPage } from './library-workspace-data';

// A short handoff for the next navigation from Chat. Never retain a page for the
// lifetime of a tab, even when the browser misses a remote change notification.
const HANDOFF_WINDOW_MS = 30_000;
const LIBRARY_ENTITIES = new Set([
  'MJ: Artifacts', 'MJ: Artifact Versions', 'MJ: Artifact Permissions', 'MJ: Collections',
  'MJ: Collection Artifacts', 'MJ: Collection Permissions', 'MJ: Resource Permissions',
  'MJ: User Roles', 'MJ: Roles', 'MJ: Entity Permissions', 'MJ: Entity Field Permissions',
].map(name => name.toLowerCase()));

interface PendingPage {
  Provider: IMetadataProvider;
  EnvironmentId: string;
  Scope: string;
  Deadline: number;
  Lifetime: Subscription;
  Page: Promise<InitialScopedWorkspaceLoadResult | null>;
}

/**
 * Single-use handoff from an idle, authorized host to the first Library view.
 * Only the first page is prepared. Drive accounts, permission fallback and
 * off-page items are resolved by the live workspace. No browser storage.
 */
@Injectable({ providedIn: 'root' })
export class LibraryPrefetchService implements OnDestroy {
  private pending?: PendingPage;
  private openWorkspaces = 0;

  /** A restored tab already owns its page, even when Explorer has detached it behind Chat. */
  public RegisterWorkspace(lifetime: DestroyRef): void {
    this.openWorkspaces++;
    lifetime.onDestroy(() => this.openWorkspaces--);
  }

  public Prewarm(provider: IMetadataProvider, environmentId: string): void {
    if (this.openWorkspaces > 0) return;
    const user = provider.CurrentUser;
    const scope = this.scope(user, environmentId);
    if (!scope) {
      this.pending?.Lifetime.unsubscribe();
      return;
    }
    if (this.pending && this.matches(this.pending, provider, scope)) return;
    this.pending?.Lifetime.unsubscribe();

    const lifetime = new Subscription();
    const abort = new AbortController();
    lifetime.add(() => abort.abort());
    const pending: PendingPage = {
      Provider: provider,
      EnvironmentId: environmentId,
      Scope: scope,
      Deadline: Date.now() + HANDOFF_WINDOW_MS,
      Lifetime: lifetime,
      // Stop making a user wait for an obsolete request if the session or data changes mid-read.
      Page: Promise.race([
        LoadLibraryFirstPage(RunView.FromMetadataProvider(provider), user, environmentId, DEFAULT_LIBRARY_PAGE_SIZE, abort.signal),
        new Promise<null>(resolve => lifetime.add(() => resolve(null))),
      ]).catch(() => {
        // A foreground open always gets its own retry after a failed background read.
        lifetime.unsubscribe();
        return null;
      }),
    };
    this.pending = pending;
    lifetime.add(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    const expiry = setTimeout(() => lifetime.unsubscribe(), HANDOFF_WINDOW_MS);
    lifetime.add(() => clearTimeout(expiry));
    lifetime.add(MJGlobal.Instance.GetEventListener(false).subscribe(event => {
      if (event.event === MJEventType.LoggedOut || event.event === MJEventType.LoggedIn || event.event === MJEventType.TenantChanged) {
        lifetime.unsubscribe();
        return;
      }
      if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode || !event.args) return;
      const change = event.args as BaseEntityEvent;
      if (change.type !== 'remote-invalidate' && change.type !== 'save' && change.type !== 'delete' && change.type !== 'graph_save') return;
      const entity = change.type === 'remote-invalidate' ? change.entityName : change.baseEntity?.EntityInfo?.Name;
      if (entity && LIBRARY_ENTITIES.has(entity.toLowerCase())) lifetime.unsubscribe();
    }));
  }

  /** Join an in-flight read or consume it once. Recheck the identity after every wait. */
  public async Take(
    provider: IMetadataProvider, user: UserInfo, environmentId: string, pageSize: number
  ): Promise<InitialScopedWorkspaceLoadResult | null> {
    const pending = this.pending;
    if (!pending) return null;
    const scope = this.scope(user, environmentId);
    if (pageSize !== DEFAULT_LIBRARY_PAGE_SIZE || !this.matches(pending, provider, scope)) {
      pending.Lifetime.unsubscribe();
      return null;
    }
    const page = await pending.Page;
    const valid = pending === this.pending && this.matches(pending, provider, this.scope(user, environmentId));
    pending.Lifetime.unsubscribe();
    return valid ? page : null;
  }

  public ngOnDestroy(): void {
    this.pending?.Lifetime.unsubscribe();
  }

  private matches(page: PendingPage, provider: IMetadataProvider, scope: string | null): boolean {
    return provider === page.Provider && !page.Lifetime.closed && Date.now() < page.Deadline
      && page.Scope === scope && this.scope(provider.CurrentUser, page.EnvironmentId) === scope;
  }

  private scope(user: UserInfo, environmentId: string): string | null {
    if (!environmentId || !user?.ID || user.IsActive === false || user.IsMagicLinkAnonymous ||
        user.MagicLinkScope || user.WidgetGuestContext || user.APIKeyActingContext || user.SupportAccessScope) return null;
    return JSON.stringify([NormalizeUUID(environmentId), NormalizeUUID(user.ID), user.TenantContext?.TenantID,
      (user.UserRoles ?? []).map(role => NormalizeUUID(role.RoleID)).sort()]);
  }
}
