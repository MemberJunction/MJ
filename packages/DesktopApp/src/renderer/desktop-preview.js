(function () {
  const rootEl = document.documentElement;
  const navButtons = Array.from(document.querySelectorAll('.mj-nav-item'));
  const views = {
    chat: document.getElementById('view-chat'),
    dashboards: document.getElementById('view-dashboards'),
    explorer: document.getElementById('view-explorer'),
  };
  const statusBanner = document.getElementById('shell-status-banner');
  const statusText = document.getElementById('shell-status-text');
  const dismissBtn = document.getElementById('btn-dismiss-banner');
  const updateBtn = document.getElementById('btn-update-ready');
  const themeBtn = document.getElementById('btn-theme-toggle');
  const summonBtn = document.getElementById('btn-quick-summon');
  const tearoffBtn = document.getElementById('btn-tearoff-dashboard');
  const tearoffChip = document.getElementById('tearoff-counter-chip');
  const pinModeBtn = document.getElementById('btn-toggle-pin-mode');
  const explorerBadge = document.getElementById('explorer-entity-badge');
  const explorerTitle = document.getElementById('explorer-record-title');
  const explorerId = document.getElementById('explorer-record-id');
  const explorerSubtitle = document.getElementById('explorer-subtitle');

  let tearoffCount = 0;
  let pinMode = 'floating-hud';

  function showBanner(msg) {
    if (!statusBanner || !statusText) return;
    statusText.textContent = msg;
    statusBanner.hidden = false;
  }

  function setRoute(route) {
    for (const btn of navButtons) {
      const isMatch = btn.getAttribute('data-route') === route;
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    }
    for (const [key, panel] of Object.entries(views)) {
      if (panel) {
        panel.hidden = key !== route;
      }
    }
  }

  for (const btn of navButtons) {
    btn.addEventListener('click', () => {
      const route = btn.getAttribute('data-route');
      if (route) setRoute(route);
    });
  }

  dismissBtn?.addEventListener('click', () => {
    if (statusBanner) statusBanner.hidden = true;
  });

  themeBtn?.addEventListener('click', () => {
    const next = rootEl.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    rootEl.setAttribute('data-theme', next);
    showBanner('Theme switched to ' + next + ' mode via @memberjunction/ui-primitives-core tokens.css.');
  });

  updateBtn?.addEventListener('click', () => {
    showBanner('Workspace snapshot saved (Chat + Torn-off Dashboards + Pinned Widgets). Restarting via quitAndInstall()...');
  });

  summonBtn?.addEventListener('click', () => {
    setRoute('chat');
    showBanner('Global shortcut Option+Space / Alt+Space summoned Quick Chat & Realtime Voice.');
  });

  tearoffBtn?.addEventListener('click', () => {
    tearoffCount += 1;
    setRoute('dashboards');
    if (tearoffChip) {
      tearoffChip.textContent = 'Torn-off windows: ' + String(tearoffCount);
    }
    showBanner('Opened dedicated tear-off Dashboard window #' + String(tearoffCount) + ' (surface: dashboard).');
  });

  pinModeBtn?.addEventListener('click', () => {
    pinMode = pinMode === 'floating-hud' ? 'wallpaper' : 'floating-hud';
    pinModeBtn.textContent = pinMode === 'floating-hud' ? 'Pin: Floating HUD' : 'Pin: Wallpaper';
    showBanner('Pinned desktop widget mode updated to ' + pinMode + ' and persisted.');
  });

  const recordOpenButtons = Array.from(document.querySelectorAll('[data-entity][data-record-id]'));
  for (const btn of recordOpenButtons) {
    btn.addEventListener('click', () => {
      const entity = btn.getAttribute('data-entity') || 'MJ: Records';
      const recordId = btn.getAttribute('data-record-id') || '';
      const title = btn.getAttribute('data-record-title') || recordId;
      setRoute('explorer');
      if (explorerBadge) explorerBadge.textContent = entity;
      if (explorerTitle) explorerTitle.textContent = title;
      if (explorerId) explorerId.textContent = 'ID: ' + recordId;
      if (explorerSubtitle) explorerSubtitle.textContent = 'Opened via RecordOpenRequested (' + entity + ')';
      showBanner('RecordOpenRequested focused main Desktop shell on ' + entity + ' [' + recordId + '].');
    });
  }
})();
