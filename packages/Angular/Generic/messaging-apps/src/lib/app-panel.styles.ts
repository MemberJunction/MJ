/** Styles that the add panel, the edit panel and the app fields share. */
export const APP_PANEL_STYLES = `
  :host { display: contents; }
  .mp { height: 100%; display: flex; flex-direction: column; min-height: 0; color: var(--mj-text-primary); }
  .mp-head { padding: var(--mj-space-4) var(--mj-space-6); border-bottom: 1px solid var(--mj-border-default); flex-shrink: 0; }
  .mp-body {
    flex: 1; min-height: 0; overflow-y: auto; padding: var(--mj-space-5) var(--mj-space-6);
    display: flex; flex-direction: column; gap: var(--mj-space-4);
  }
  .mp-foot {
    display: flex; align-items: center; gap: var(--mj-space-3); flex-shrink: 0;
    padding: var(--mj-space-4) var(--mj-space-6); border-top: 1px solid var(--mj-border-default);
    background: var(--mj-bg-surface-card);
  }
  .mp-foot-text { margin-left: auto; font-size: var(--mj-text-sm); color: var(--mj-text-muted); }
  .mp-foot-text.mp-unsaved { color: var(--mj-status-warning-text); font-weight: var(--mj-font-medium); }

  .mp-h2 { margin: 0; font-size: var(--mj-text-base); font-weight: var(--mj-font-semibold); }
  .mp-lede { margin: var(--mj-space-1) 0 0; color: var(--mj-text-muted); }
  .mp-muted { color: var(--mj-text-muted); }
  .mp-small { font-size: var(--mj-text-sm); }
  .mp-mono { font-family: var(--mj-font-family-mono); }
  .mp-card {
    border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-lg);
    padding: var(--mj-space-4); display: flex; flex-direction: column; gap: var(--mj-space-3);
  }
  .mp-card-sunken { background: var(--mj-bg-surface-sunken); }
  .mp-card-danger { border-color: color-mix(in srgb, var(--mj-status-error) 40%, transparent); }
  .mp-row { display: flex; align-items: center; gap: var(--mj-space-3); flex-wrap: wrap; }
  .mp-grow { flex: 1; min-width: 0; }

  .mp-field { display: flex; flex-direction: column; gap: var(--mj-space-1-5); min-width: 0; }
  .mp-label { font-weight: var(--mj-font-medium); }
  .mp-label-row { display: flex; justify-content: space-between; align-items: center; gap: var(--mj-space-2); }
  .mp-input { min-height: 44px; width: 100%; box-sizing: border-box; }
  .mp-input[aria-invalid="true"] { border-color: var(--mj-status-error); }
  .mp-input.mp-changed { border-color: var(--mj-status-warning); }
  .mp-hint { font-size: var(--mj-text-xs); color: var(--mj-text-muted); font-weight: var(--mj-font-normal); }
  .mp-error { font-size: var(--mj-text-xs); color: var(--mj-status-error-text); }
  .mp-changed-mark {
    display: inline-flex; align-items: center; gap: var(--mj-space-1-5);
    font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); color: var(--mj-status-warning-text);
  }
  .mp-changed-mark::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--mj-status-warning); }
  .mp-counts { display: inline-flex; align-items: center; gap: var(--mj-space-2); }

  .mp-ok { display: inline-flex; align-items: center; gap: var(--mj-space-2); color: var(--mj-status-success-text); font-size: var(--mj-text-sm); }
  .mp-fail { display: inline-flex; align-items: center; gap: var(--mj-space-2); color: var(--mj-status-error-text); font-size: var(--mj-text-sm); }

  .mp-chip {
    display: inline-flex; align-items: center; gap: var(--mj-space-1-5); padding: 2px var(--mj-space-2-5);
    border-radius: var(--mj-radius-full); font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold);
    background: var(--mj-bg-surface-sunken); color: var(--mj-text-secondary); white-space: nowrap;
  }
  .mp-chip::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
  .mp-chip-plain::before { content: none; }
  .mp-chip-Running, .mp-chip-success { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
  .mp-chip-Failed { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
  .mp-chip-Active { background: var(--mj-status-info-bg); color: var(--mj-status-info-text); }

  .mp-copy {
    display: flex; align-items: center; gap: var(--mj-space-1); padding-left: var(--mj-space-3);
    border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); background: var(--mj-bg-surface);
  }
  .mp-copy code, .mp-code {
    flex: 1; min-width: 0; font-family: var(--mj-font-family-mono); font-size: var(--mj-text-xs);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .mp-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .mp-switch-row { display: flex; gap: var(--mj-space-3-5); align-items: flex-start; }
`;
