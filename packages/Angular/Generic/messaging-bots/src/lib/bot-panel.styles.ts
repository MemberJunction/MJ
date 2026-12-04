/** Styles that the publish panel, the edit panel and the Teams app fields share. */
export const BOT_PANEL_STYLES = `
  :host { display: contents; }
  .bp { height: 100%; display: flex; flex-direction: column; min-height: 0; color: var(--mj-text-primary); }
  .bp-head { padding: var(--mj-space-4) var(--mj-space-6); border-bottom: 1px solid var(--mj-border-default); flex-shrink: 0; }
  .bp-body {
    flex: 1; min-height: 0; overflow-y: auto; padding: var(--mj-space-5) var(--mj-space-6);
    display: flex; flex-direction: column; gap: var(--mj-space-4);
  }
  .bp-foot {
    display: flex; align-items: center; gap: var(--mj-space-3); flex-shrink: 0;
    padding: var(--mj-space-4) var(--mj-space-6); border-top: 1px solid var(--mj-border-default);
    background: var(--mj-bg-surface-card);
  }
  .bp-foot-text { margin-left: auto; font-size: var(--mj-text-sm); color: var(--mj-text-muted); }
  .bp-foot-text.bp-unsaved { color: var(--mj-status-warning-text); font-weight: var(--mj-font-medium); }

  .bp-h2 { margin: 0; font-size: var(--mj-text-base); font-weight: var(--mj-font-semibold); }
  .bp-lede { margin: var(--mj-space-1) 0 0; color: var(--mj-text-muted); }
  .bp-muted { color: var(--mj-text-muted); }
  .bp-small { font-size: var(--mj-text-sm); }
  .bp-mono { font-family: var(--mj-font-family-mono); }
  .bp-card {
    border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-lg);
    padding: var(--mj-space-4); display: flex; flex-direction: column; gap: var(--mj-space-3);
  }
  .bp-card-sunken { background: var(--mj-bg-surface-sunken); }
  .bp-card-danger { border-color: color-mix(in srgb, var(--mj-status-error) 40%, transparent); }
  .bp-row { display: flex; align-items: center; gap: var(--mj-space-3); flex-wrap: wrap; }
  .bp-grow { flex: 1; min-width: 0; }

  .bp-field { display: flex; flex-direction: column; gap: var(--mj-space-1-5); min-width: 0; }
  .bp-label { font-weight: var(--mj-font-medium); }
  .bp-label-row { display: flex; justify-content: space-between; align-items: center; gap: var(--mj-space-2); }
  .bp-input { min-height: 44px; width: 100%; box-sizing: border-box; }
  .bp-input[aria-invalid="true"] { border-color: var(--mj-status-error); }
  .bp-input.bp-changed { border-color: var(--mj-status-warning); }
  .bp-hint { font-size: var(--mj-text-xs); color: var(--mj-text-muted); font-weight: var(--mj-font-normal); }
  .bp-error { font-size: var(--mj-text-xs); color: var(--mj-status-error-text); }
  .bp-changed-mark {
    display: inline-flex; align-items: center; gap: var(--mj-space-1-5);
    font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); color: var(--mj-status-warning-text);
  }
  .bp-changed-mark::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--mj-status-warning); }
  .bp-counts { display: inline-flex; align-items: center; gap: var(--mj-space-2); }

  .bp-ok { display: inline-flex; align-items: center; gap: var(--mj-space-2); color: var(--mj-status-success-text); font-size: var(--mj-text-sm); }
  .bp-fail { display: inline-flex; align-items: center; gap: var(--mj-space-2); color: var(--mj-status-error-text); font-size: var(--mj-text-sm); }

  .bp-chip {
    display: inline-flex; align-items: center; gap: var(--mj-space-1-5); padding: 2px var(--mj-space-2-5);
    border-radius: var(--mj-radius-full); font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold);
    background: var(--mj-bg-surface-sunken); color: var(--mj-text-secondary); white-space: nowrap;
  }
  .bp-chip::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
  .bp-chip-plain::before { content: none; }
  .bp-chip-Running, .bp-chip-success { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
  .bp-chip-Failed { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
  .bp-chip-Active { background: var(--mj-status-info-bg); color: var(--mj-status-info-text); }

  .bp-copy {
    display: flex; align-items: center; gap: var(--mj-space-1); padding-left: var(--mj-space-3);
    border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); background: var(--mj-bg-surface);
  }
  .bp-copy code, .bp-code {
    flex: 1; min-width: 0; font-family: var(--mj-font-family-mono); font-size: var(--mj-text-xs);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .bp-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .bp-switch-row { display: flex; gap: var(--mj-space-3-5); align-items: flex-start; }
`;
