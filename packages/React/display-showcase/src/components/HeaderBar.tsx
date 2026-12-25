export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'auth' | 'error';
export type ShowcaseTheme = 'light' | 'dark';
export type ShowcaseWorkspaceMode = 'displays' | 'artifacts';

export interface HeaderBarProps {
  Status: ConnectionStatus;
  MJAPIBaseUrl: string;
  UserName: string | null;
  EntityCount: number;
  QueryCount: number;
  Theme: ShowcaseTheme;
  WorkspaceMode: ShowcaseWorkspaceMode;
  ShowConnectionBar: boolean;
  ShowPropertySheet: boolean;
  OnWorkspaceModeChange: (mode: ShowcaseWorkspaceMode) => void;
  OnToggleConnectionBar: () => void;
  OnToggleTheme: () => void;
  OnTogglePropertySheet: () => void;
}

function getStatusLabel(
  status: ConnectionStatus,
  userName: string | null,
  entityCount: number,
  queryCount: number,
): string {
  switch (status) {
    case 'connected':
      return userName
        ? `Connected · ${userName} (${entityCount}E / ${queryCount}Q)`
        : `Connected (${entityCount}E / ${queryCount}Q)`;
    case 'connecting':
      return 'Connecting to MJAPI...';
    case 'auth':
      return 'Authentication required';
    case 'error':
      return 'Connection error';
    default:
      return 'Disconnected';
  }
}

/** Top application header bar with connection status pill, theme toggle, and panel toggles. */
export function HeaderBar(props: HeaderBarProps) {
  const {
    Status,
    MJAPIBaseUrl,
    UserName,
    EntityCount,
    QueryCount,
    Theme,
    WorkspaceMode,
    ShowConnectionBar,
    ShowPropertySheet,
    OnWorkspaceModeChange,
    OnToggleConnectionBar,
    OnToggleTheme,
    OnTogglePropertySheet,
  } = props;

  const statusLabel = getStatusLabel(Status, UserName, EntityCount, QueryCount);
  const pillState = Status === 'disconnected' ? 'idle' : Status;

  return (
    <header className="showcase-header" role="banner">
      <div className="showcase-brand">
        <div className="showcase-brand-mark" aria-hidden="true">
          MJ
        </div>
        <div className="showcase-brand-copy">
          <h1 className="showcase-brand-title">React Display Showcase</h1>
          <p className="showcase-brand-subtitle">
            L5R Host · 13 @memberjunction/display-react Modalities · {MJAPIBaseUrl}
          </p>
        </div>
      </div>

      <div className="showcase-header-actions">
        <div className="showcase-segmented" role="group" aria-label="Showcase workspace">
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={WorkspaceMode === 'displays'}
            onClick={() => OnWorkspaceModeChange('displays')}
            data-testid="workspace-mode-displays"
          >
            Data Displays
          </button>
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={WorkspaceMode === 'artifacts'}
            onClick={() => OnWorkspaceModeChange('artifacts')}
            data-testid="workspace-mode-artifacts"
          >
            Docs / Sheets / Slides / Whiteboard
          </button>
        </div>

        <span
          className="showcase-status-pill"
          data-state={pillState}
          role="status"
          aria-live="polite"
          data-testid="connection-status-pill"
        >
          <span className="showcase-status-dot" aria-hidden="true" />
          {statusLabel}
        </span>

        <button
          type="button"
          className="showcase-btn"
          aria-expanded={ShowConnectionBar}
          aria-controls="showcase-connection-panel"
          onClick={OnToggleConnectionBar}
          data-testid="toggle-connection-btn"
        >
          Connection
        </button>

        <button
          type="button"
          className="showcase-btn"
          aria-pressed={Theme === 'dark'}
          aria-label={Theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={OnToggleTheme}
          data-testid="theme-toggle-btn"
        >
          {Theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
        </button>

        {WorkspaceMode === 'displays' ? (
          <button
            type="button"
            className="showcase-btn"
            aria-expanded={ShowPropertySheet}
            aria-controls="showcase-property-sheet"
            onClick={OnTogglePropertySheet}
            data-testid="toggle-sheet-btn"
          >
            Property Sheet
          </button>
        ) : null}
      </div>
    </header>
  );
}
