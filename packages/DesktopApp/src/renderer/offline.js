(() => {
    const diagnosticsEl = document.getElementById('offline-diagnostics');
    const retryBtn = document.getElementById('offline-retry-btn');
    const shellBtn = document.getElementById('offline-shell-btn');
    const themeBtn = document.getElementById('offline-theme-btn');

    function updateDiagnostics() {
        if (!diagnosticsEl) {
            return;
        }
        const onlineText = navigator.onLine ? 'OS network online (MJAPI unreachable)' : 'OS network offline';
        const bridge = window.mjDesktopBridge;
        const platformText = bridge ? ` · Desktop ${bridge.Platform} (Bridge v${bridge.BridgeVersion})` : '';
        diagnosticsEl.textContent = `${onlineText}${platformText}`;
    }

    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.setAttribute('data-theme', 'dark');
    }

    themeBtn?.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', current === 'dark' ? 'light' : 'dark');
    });

    retryBtn?.addEventListener('click', () => {
        window.location.href = 'app://mj-shell/index.html';
    });

    shellBtn?.addEventListener('click', () => {
        window.location.href = 'app://mj-shell/index.html#/connect';
    });

    window.addEventListener('online', updateDiagnostics);
    window.addEventListener('offline', updateDiagnostics);
    updateDiagnostics();
})();
