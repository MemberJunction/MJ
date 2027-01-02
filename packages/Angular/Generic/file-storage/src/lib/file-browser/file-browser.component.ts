import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, Optional, ViewChild } from '@angular/core';
import { FolderTreeComponent } from './folder-tree.component';
import { StorageProvidersListComponent } from './storage-providers-list.component';
import { StorageAdminTab } from '../admin/storage-admin-dialog.component';
import { StorageAccountWithProvider } from '@memberjunction/core-entities';

/**
 * Mac Finder-style file browser component with three-panel layout.
 *
 * Layout:
 * - Left sidebar: Storage account selection & folder tree navigation
 * - Right panel: File grid with current folder contents
 *
 * In the enterprise model, users select from organizational storage accounts
 * rather than connecting their own OAuth credentials.
 *
 * Features responsive design with a slide-over drawer at `<= 960px` (backdrop click,
 * Escape key, focus management, and auto-close on folder selection).
 */
@Component({
  standalone: false,
  selector: 'mj-file-browser',
  templateUrl: './file-browser.component.html',
  styleUrls: ['./file-browser.component.css'],
})
export class FileBrowserComponent implements OnInit, OnDestroy {
  public static readonly DRAWER_BREAKPOINT_PX = 960; // Tablet/mobile breakpoint below which sidebar becomes a slide-over drawer

  /**
   * Reference to the folder tree component for programmatic navigation
   */
  @ViewChild(FolderTreeComponent) FolderTree!: FolderTreeComponent;
  @ViewChild(StorageProvidersListComponent) StorageProvidersList?: StorageProvidersListComponent;
  @ViewChild('sidebarDrawer') private sidebarDrawer?: ElementRef<HTMLElement>;
  @ViewChild('sidebarToggleBtn') private sidebarToggleBtn?: ElementRef<HTMLButtonElement>;
  @ViewChild('sidebarCloseBtn') private sidebarCloseBtn?: ElementRef<HTMLButtonElement>;

  /** @deprecated Use {@link FolderTree}. */
  get folderTree(): FolderTreeComponent {
    return this.FolderTree;
  }
  /** @deprecated Use {@link FolderTree}. */
  set folderTree(value: FolderTreeComponent) {
    this.FolderTree = value;
  }

  /**
   * True when the viewport is at or below {@link DRAWER_BREAKPOINT_PX} and the sidebar operates as a slide-over drawer.
   */
  public IsDrawerViewport: boolean = false;

  /**
   * Controls collapse of the sidebar (collapsed by default on narrow drawer viewports, expanded on desktop).
   */
  public IsSidebarCollapsed: boolean = false;

  /** @deprecated Use {@link IsSidebarCollapsed}. */
  public get isSidebarCollapsed(): boolean {
    return this.IsSidebarCollapsed;
  }
  /** @deprecated Use {@link IsSidebarCollapsed}. */
  public set isSidebarCollapsed(value: boolean) {
    this.IsSidebarCollapsed = value;
  }

  /**
   * Currently selected storage account with its provider details.
   */
  public SelectedAccount: StorageAccountWithProvider | null = null;

  /** @deprecated Use {@link SelectedAccount}. */
  public get selectedAccount(): StorageAccountWithProvider | null {
    return this.SelectedAccount;
  }
  /** @deprecated Use {@link SelectedAccount}. */
  public set selectedAccount(value: StorageAccountWithProvider | null) {
    this.SelectedAccount = value;
  }

  /**
   * Currently selected folder path in the tree.
   */
  public SelectedFolderPath: string = '/';

  /**
   * Controls visibility of the top-level Storage Administration dialog hosted outside the sidebar drawer.
   */
  public IsAdminDialogOpen: boolean = false;

  /**
   * Initial tab shown when opening the top-level Storage Administration dialog.
   */
  public AdminDialogTab: StorageAdminTab = 'accounts';

  /** @deprecated Use {@link SelectedFolderPath}. */
  public get selectedFolderPath(): string {
    return this.SelectedFolderPath;
  }
  /** @deprecated Use {@link SelectedFolderPath}. */
  public set selectedFolderPath(value: string) {
    this.SelectedFolderPath = value;
  }

  private drawerMediaQuery: MediaQueryList | null = null;
  private readonly boundMediaChange = (): void => this.SyncResponsiveViewport();

  constructor(@Optional() private cdr?: ChangeDetectorRef) {}

  public ngOnInit(): void {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.drawerMediaQuery = window.matchMedia(`(max-width: ${FileBrowserComponent.DRAWER_BREAKPOINT_PX}px)`);
      this.drawerMediaQuery.addEventListener?.('change', this.boundMediaChange);
    }
    this.SyncResponsiveViewport(true);
  }

  public ngOnDestroy(): void {
    this.drawerMediaQuery?.removeEventListener?.('change', this.boundMediaChange);
    this.drawerMediaQuery = null;
  }

  public get IsDrawerOpen(): boolean {
    return this.IsDrawerViewport && !this.IsSidebarCollapsed;
  }

  @HostListener('window:resize')
  public OnWindowResize(): void {
    this.SyncResponsiveViewport(false);
  }

  @HostListener('document:keydown.escape', ['$event'])
  public OnDocumentEscape(event: Event): void {
    if (this.IsDrawerOpen && !this.hasNestedModalOpen()) {
      event.preventDefault();
      this.CloseSidebarDrawer(true);
    }
  }

  /**
   * Contains keyboard Tab navigation inside the slide-over drawer while open on <= 960px viewports.
   */
  public OnDrawerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !this.IsDrawerOpen || this.hasNestedModalOpen()) {
      return;
    }
    const container = this.sidebarDrawer?.nativeElement;
    if (!container) return;
    const focusables = this.getDrawerFocusableElements(container);
    if (focusables.length === 0) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey) {
      if (active === first || active === container || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !container.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  private hasNestedModalOpen(): boolean {
    if (typeof document === 'undefined') return false;
    const drawerEl = this.sidebarDrawer?.nativeElement ?? null;
    const modals = document.querySelectorAll('[role="dialog"][aria-modal="true"], .mj-dialog-backdrop');
    return Array.from(modals).some((el) => el !== drawerEl);
  }

  private getDrawerFocusableElements(container: HTMLElement): HTMLElement[] {
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.hasAttribute('hidden') || el.hasAttribute('inert')) {
        return false;
      }
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
      }
      return true;
    });
  }

  public SyncResponsiveViewport(isInitial = false): void {
    const matchesMedia = this.drawerMediaQuery?.matches ?? false;
    const matchesInnerWidth =
      typeof window !== 'undefined' &&
      window.innerWidth > 0 &&
      window.innerWidth <= FileBrowserComponent.DRAWER_BREAKPOINT_PX;
    const nextDrawer = matchesMedia || matchesInnerWidth;
    const wasDrawer = this.IsDrawerViewport;
    this.IsDrawerViewport = nextDrawer;
    if (isInitial) {
      if (nextDrawer) {
        this.IsSidebarCollapsed = true;
      }
      this.cdr?.markForCheck();
      return;
    }
    if (nextDrawer && !wasDrawer) {
      this.IsSidebarCollapsed = true;
    } else if (!nextDrawer && wasDrawer) {
      this.IsSidebarCollapsed = false;
    }
    this.cdr?.markForCheck();
  }

  /**
   * Toggles the visibility of the accounts sidebar.
   * Used for manual toggle on tablet/mobile devices.
   */
  public ToggleSidebar(): void {
    if (this.IsDrawerOpen) {
      this.CloseSidebarDrawer(true);
      return;
    }
    this.IsSidebarCollapsed = !this.IsSidebarCollapsed;
    this.cdr?.markForCheck();
    if (this.IsDrawerOpen) {
      queueMicrotask(() => {
        this.sidebarCloseBtn?.nativeElement?.focus();
      });
    }
  }

  /** @deprecated Use {@link ToggleSidebar}. */
  public toggleSidebar(): void {
    return this.ToggleSidebar();
  }

  public CloseSidebarDrawer(restoreFocus = false): void {
    if (!this.IsDrawerViewport) return;
    this.IsSidebarCollapsed = true;
    this.cdr?.markForCheck();
    if (restoreFocus) {
      this.sidebarToggleBtn?.nativeElement?.focus();
    }
  }

  /**
   * Handles storage account selection from the sidebar.
   *
   * @param accountWithProvider - The selected storage account with provider details, or null if no accounts available
   */
  public OnAccountSelected(accountWithProvider: StorageAccountWithProvider | null): void {
    this.SelectedAccount = accountWithProvider;
    this.SelectedFolderPath = '/'; // Reset to root when switching accounts
  }

  /** @deprecated Use {@link OnAccountSelected}. */
  public onAccountSelected(accountWithProvider: StorageAccountWithProvider | null): void {
    return this.OnAccountSelected(accountWithProvider);
  }

  /**
   * Handles folder selection from the tree navigation.
   *
   * @param folderPath - The full path of the selected folder
   */
  public OnFolderSelected(folderPath: string): void {
    this.SelectedFolderPath = folderPath;
    if (this.IsDrawerViewport) {
      this.CloseSidebarDrawer(false);
    }
  }

  /** @deprecated Use {@link OnFolderSelected}. */
  public onFolderSelected(folderPath: string): void {
    return this.OnFolderSelected(folderPath);
  }

  /**
   * Handles folder navigation from the file grid (double-click on folder).
   * Updates the folder tree to navigate to the selected folder.
   *
   * @param folderPath - The full path of the folder to navigate to
   */
  public OnFolderNavigate(folderPath: string): void {
    if (this.FolderTree) {
      this.FolderTree.navigateToPath(folderPath);
    }
  }

  /** @deprecated Use {@link OnFolderNavigate}. */
  public onFolderNavigate(folderPath: string): void {
    return this.OnFolderNavigate(folderPath);
  }

  /**
   * Handles folder structure changes (e.g., new folder created, folder deleted).
   * Refreshes the folder tree to show the new structure.
   */
  public OnFolderStructureChanged(): void {
    if (this.FolderTree) {
      // Trigger a refresh of the folder tree without changing navigation
      // This will reload the folders at the current location
      this.FolderTree.refresh();
    }
  }

  /** @deprecated Use {@link OnFolderStructureChanged}. */
  public onFolderStructureChanged(): void {
    return this.OnFolderStructureChanged();
  }

  /**
   * Opens the Storage Administration dialog outside the sidebar drawer so responsive
   * drawer transforms or collapse/inert states never clip or trap the dialog.
   */
  public OpenAdminDialog(tab: StorageAdminTab = 'accounts'): void {
    if (this.IsDrawerOpen) {
      this.CloseSidebarDrawer(false);
    }
    this.AdminDialogTab = tab;
    this.IsAdminDialogOpen = true;
    this.cdr?.markForCheck();
  }

  /**
   * Closes the Storage Administration dialog.
   */
  public CloseAdminDialog(): void {
    this.IsAdminDialogOpen = false;
    this.cdr?.markForCheck();
  }

  /**
   * Refreshes the sidebar storage accounts list when accounts are updated in the admin dialog.
   */
  public OnAdminAccountsChanged(): void {
    this.StorageProvidersList?.Refresh();
  }
}
