export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'auth' | 'error';
export type ShowcaseTheme = 'light' | 'dark';
export type ShowcaseSurfaceTab = 'displays' | 'calendar' | 'inbox' | 'scheduling' | 'media' | 'record-digests';

export interface HeaderBarProps {
  Status: ConnectionStatus;
  MJAPIBaseUrl: string;
  UserName: string | null;
  EntityCount: number;
  QueryCount: number;
  Theme: ShowcaseTheme;
  ActiveSurfaceTab?: ShowcaseSurfaceTab;
  ShowConnectionBar: boolean;
  ShowPropertySheet: boolean;
  OnSelectSurfaceTab?: (tab: ShowcaseSurfaceTab) => void;
  ShowBindingRequestDemo?: boolean;
  OnToggleBindingRequestDemo?: () => void;
  ShowHtmlEditor: boolean;
  OnToggleConnectionBar: () => void;
  OnToggleTheme: () => void;
  OnTogglePropertySheet: () => void;
  OnToggleHtmlEditor: () => void;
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
    ActiveSurfaceTab = 'displays',
    ShowConnectionBar,
    ShowPropertySheet,
    OnSelectSurfaceTab,
    ShowBindingRequestDemo,
    OnToggleBindingRequestDemo,
    ShowHtmlEditor,
    OnToggleConnectionBar,
    OnToggleTheme,
    OnTogglePropertySheet,
    OnToggleHtmlEditor,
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
        {OnSelectSurfaceTab ? (
          <div className="showcase-segmented" role="group" aria-label="Showcase surface">
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'displays'}
              onClick={() => OnSelectSurfaceTab('displays')}
              data-testid="showcase-tab-displays-btn"
            >
              Displays
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'calendar'}
              onClick={() => OnSelectSurfaceTab('calendar')}
              data-testid="showcase-tab-calendar-btn"
            >
              Calendar
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'inbox'}
              onClick={() => OnSelectSurfaceTab('inbox')}
              data-testid="showcase-tab-inbox-btn"
            >
              Inbox
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'scheduling'}
              onClick={() => OnSelectSurfaceTab('scheduling')}
              data-testid="showcase-tab-scheduling-btn"
            >
              Scheduling
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'media'}
              onClick={() => OnSelectSurfaceTab('media')}
              data-testid="showcase-tab-media-btn"
            >
              Media Studio
            </button>
            <button
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={ActiveSurfaceTab === 'record-digests'}
              onClick={() => OnSelectSurfaceTab('record-digests')}
              data-testid="showcase-tab-record-digests-btn"
            >
              Record Digests
            </button>
          </div>
        ) : null}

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

        {OnToggleBindingRequestDemo ? (
          <button
            type="button"
            className="showcase-btn"
            aria-pressed={Boolean(ShowBindingRequestDemo)}
            onClick={OnToggleBindingRequestDemo}
            data-testid="toggle-brc-demo-btn"
          >
            {ShowBindingRequestDemo ? 'Display Modalities' : 'Binding Request Card'}
          </button>
        ) : null}

        <button
          type="button"
          className="showcase-btn"
          aria-pressed={ShowHtmlEditor}
          onClick={OnToggleHtmlEditor}
          data-testid="toggle-html-editor-btn"
        >
          HTML Editor
        </button>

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
      </div>
    </header>
  );
}
