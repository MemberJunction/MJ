(() => {
    const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
    const diagnosticsEl = document.getElementById('offline-diagnostics');
    const retryBtn = document.getElementById('offline-retry-btn');
    const shellBtn = document.getElementById('offline-shell-btn');
    const themeBtn = document.getElementById('offline-theme-btn');

    function rawAuthorityContainsCredentials(rawUrl) {
        const schemeSep = rawUrl.indexOf('://');
        if (schemeSep < 0) {
            return false;
        }
        const afterScheme = rawUrl.slice(schemeSep + 3);
        const pathStart = afterScheme.search(/[/?#]/);
        const authority = pathStart >= 0 ? afterScheme.slice(0, pathStart) : afterScheme;
        return authority.includes('@');
    }

    function isLoopbackHttpUrl(parsed) {
        return (
            parsed.protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
        );
    }

    function parseValidatedRetryUrl(search) {
        let rawRetryUrl = null;
        try {
            const params = new URLSearchParams(search || '');
            rawRetryUrl = params.get('retryUrl');
        } catch {
            return null;
        }
        if (typeof rawRetryUrl !== 'string') {
            return null;
        }
        const trimmed = rawRetryUrl.trim();
        if (
            !trimmed ||
            CONTROL_CHARS_REGEX.test(trimmed) ||
            /\s/.test(trimmed) ||
            rawAuthorityContainsCredentials(trimmed)
        ) {
            return null;
        }
        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            return null;
        }
        if (parsed.username !== '' || parsed.password !== '') {
            return null;
        }
        if (parsed.protocol !== 'https:' && !isLoopbackHttpUrl(parsed)) {
            return null;
        }
        if (!parsed.origin || parsed.origin === 'null' || !parsed.hostname) {
            return null;
        }
        return parsed.href;
    }

    const validatedRetryUrl = parseValidatedRetryUrl(window.location.search);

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
        const shell = window.mjDesktopBridge?.Shell;
        if (validatedRetryUrl) {
            if (typeof shell?.ConnectWorkspace === 'function') {
                void Promise.resolve(shell.ConnectWorkspace(validatedRetryUrl)).catch(() => {
                    window.location.href = validatedRetryUrl;
                });
                return;
            }
            window.location.href = validatedRetryUrl;
            return;
        }
        if (typeof shell?.SwitchWorkspace === 'function') {
            void Promise.resolve(shell.SwitchWorkspace()).catch(() => {
                window.location.reload();
            });
            return;
        }
        window.location.reload();
    });

    shellBtn?.addEventListener('click', () => {
        const shell = window.mjDesktopBridge?.Shell;
        if (typeof shell?.SwitchWorkspace === 'function') {
            void Promise.resolve(shell.SwitchWorkspace()).catch(() => {
                window.location.href = 'app://mj-shell/index.html#/workspaces';
            });
            return;
        }
        window.location.href = 'app://mj-shell/index.html#/workspaces';
    });

    window.addEventListener('online', updateDiagnostics);
    window.addEventListener('offline', updateDiagnostics);
    updateDiagnostics();
})();
