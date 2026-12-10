import { Component, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FileBrowserComponent } from '@memberjunction/ng-file-storage';

interface FileBrowserPrefs {
  AccountID?: string;
  FolderPath?: string;
  SidebarCollapsed?: boolean;
}

/**
 * File Browser Resource Wrapper — displays the multi-provider file browser inside an Explorer workspace tab.
 * Relocated to Layer 3 (`@memberjunction/ng-explorer-core`) so `@memberjunction/ng-file-storage` stays purely L2 widgets.
 */
@RegisterClass(BaseResourceComponent, 'FileBrowserResource')
@Component({
  standalone: false,
  selector: 'mj-file-browser-resource',
  template: `
    <div class="file-browser-resource-container">
      <mj-file-browser #fileBrowser></mj-file-browser>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }
    .file-browser-resource-container {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
    /* The inner mj-file-browser needs to fill the container. */
    .file-browser-resource-container :is(mj-file-browser) {
      flex: 1;
      min-height: 0;
      min-width: 0;
      display: flex;
    }
  `]
})
export class FileBrowserResource extends BaseResourceComponent implements OnInit, OnDestroy {
  private static readonly PREFS_KEY = 'mj.fileBrowser.prefs.v1';

  @ViewChild('fileBrowser') private fileBrowserRef?: FileBrowserComponent;

  private dataLoaded = false;
  private pendingPath: string | null = null;
  private pendingAccountId: string | null = null;
  private pendingSidebarCollapsed: boolean | null = null;

  constructor() {
    super();
  }

  public override ngOnInit(): void {
    super.ngOnInit();
    this.restorePreferences();
    this.applyQueryParams(this.GetQueryParams());
    this.publishAgentContext();
    this.registerAgentClientTools();
  }

  public override ngOnDestroy(): void {
    this.persistPreferences();
    void FlushPendingUserJsonSetting(FileBrowserResource.PREFS_KEY);
    super.ngOnDestroy();
  }

  override set Data(value: ResourceData) {
    super.Data = value;
    if (!this.dataLoaded) {
      this.dataLoaded = true;
      void this.loadFileBrowser();
    }
  }

  override get Data(): ResourceData {
    return super.Data;
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.publishAgentContext();
  }

  private restorePreferences(): void {
    const prefs = ReadUserJsonSetting<FileBrowserPrefs>(FileBrowserResource.PREFS_KEY, {});
    if (typeof prefs.FolderPath === 'string' && prefs.FolderPath.trim()) {
      this.pendingPath = prefs.FolderPath.trim();
    }
    if (typeof prefs.AccountID === 'string' && prefs.AccountID.trim()) {
      this.pendingAccountId = prefs.AccountID.trim();
    }
    if (typeof prefs.SidebarCollapsed === 'boolean') {
      this.pendingSidebarCollapsed = prefs.SidebarCollapsed;
    }
  }

  private applyQueryParams(params: Record<string, string>): void {
    if (typeof params['path'] === 'string' && params['path'].trim()) {
      this.pendingPath = params['path'].trim();
      if (this.fileBrowserRef?.FolderTree) {
        this.fileBrowserRef.OnFolderNavigate(this.pendingPath);
      }
    }
    if (typeof params['account'] === 'string' && params['account'].trim()) {
      this.pendingAccountId = params['account'].trim();
    }
  }

  private persistPreferences(): void {
    const fb = this.fileBrowserRef;
    const folderPath = fb?.SelectedFolderPath ?? this.pendingPath ?? '/';
    const accountId = fb?.SelectedAccount?.account?.ID ?? this.pendingAccountId;
    const sidebarCollapsed = fb?.IsSidebarCollapsed ?? this.pendingSidebarCollapsed ?? false;
    WriteUserJsonSettingDebounced(FileBrowserResource.PREFS_KEY, {
      AccountID: accountId,
      FolderPath: folderPath,
      SidebarCollapsed: sidebarCollapsed,
    });
    if (this.getTabId()) {
      this.UpdateQueryParams({
        path: folderPath && folderPath !== '/' ? folderPath : null,
        account: accountId ?? null,
      });
    }
  }

  /**
   * Load the file browser (defers NotifyLoadComplete until microtask completes).
   */
  private async loadFileBrowser(): Promise<void> {
    await Promise.resolve();
    if (this.fileBrowserRef) {
      if (this.pendingSidebarCollapsed != null) {
        this.fileBrowserRef.IsSidebarCollapsed = this.pendingSidebarCollapsed;
      }
      if (this.pendingPath && this.fileBrowserRef.FolderTree) {
        this.fileBrowserRef.OnFolderNavigate(this.pendingPath);
      }
    }
    this.publishAgentContext();
    this.NotifyLoadComplete();
  }

  private publishAgentContext(): void {
    if (!this.navigationService) {
      return;
    }
    const fb = this.fileBrowserRef;
    const selectedAccount = fb?.SelectedAccount;
    const selectedAccountId = selectedAccount?.account?.ID ?? this.pendingAccountId ?? null;
    const folderPath = fb?.SelectedFolderPath ?? this.pendingPath ?? '/';
    this.navigationService.SetAgentContext(this, {
      ApplicationName: 'Library',
      Surface: 'File Browser',
      FolderPath: folderPath,
      SelectedAccountID: selectedAccountId,
      SelectedAccountName: selectedAccount?.account?.Name ?? null,
      SidebarCollapsed: fb?.IsSidebarCollapsed ?? this.pendingSidebarCollapsed ?? false,
    });
  }

  private registerAgentClientTools(): void {
    if (!this.navigationService) {
      return;
    }
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'navigate_file_browser_folder',
        Description: 'Navigate the open File Browser tab to a specific folder path or toggle the sidebar.',
        ParameterSchema: {
          type: 'object',
          properties: {
            folderPath: { type: 'string', description: 'Folder path to navigate to (for example, "/Documents").' },
            sidebarCollapsed: { type: 'boolean', description: 'Optional boolean to show or collapse the accounts sidebar.' },
          },
        },
        Handler: async (args: Record<string, unknown>) => {
          const fb = this.fileBrowserRef;
          if (!fb) {
            return { Success: false, Message: 'File Browser is not yet mounted.' };
          }
          if (typeof args['sidebarCollapsed'] === 'boolean') {
            fb.IsSidebarCollapsed = args['sidebarCollapsed'];
          }
          if (typeof args['folderPath'] === 'string' && args['folderPath'].trim()) {
            const targetPath = args['folderPath'].trim();
            fb.OnFolderNavigate(targetPath);
            fb.SelectedFolderPath = targetPath;
          }
          this.persistPreferences();
          this.publishAgentContext();
          return {
            Success: true,
            Data: {
              FolderPath: fb.SelectedFolderPath,
              SidebarCollapsed: fb.IsSidebarCollapsed,
              SelectedAccountID: fb.SelectedAccount?.account?.ID ?? null,
            },
          };
        },
      },
      {
        Name: 'refresh_file_browser',
        Description: 'Refresh the current folder structure in the active File Browser tab.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          const fb = this.fileBrowserRef;
          if (!fb) {
            return { Success: false, Message: 'File Browser is not yet mounted.' };
          }
          fb.OnFolderStructureChanged();
          this.publishAgentContext();
          return {
            Success: true,
            Data: {
              FolderPath: fb.SelectedFolderPath,
              SelectedAccountMatches: fb.SelectedAccount?.account?.ID
                ? UUIDsEqual(fb.SelectedAccount.account.ID, this.pendingAccountId)
                : false,
            },
          };
        },
      },
    ]);
  }

  /**
   * Get the display name for the file browser resource
   */
  override async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return data.Name || 'File Browser';
  }

  /**
   * Get the icon class for file browser resources
   */
  override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-folder-tree';
  }
}
