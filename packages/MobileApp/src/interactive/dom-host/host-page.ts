/**
 * @fileoverview The HTML document that hosts a component in a real DOM WebView.
 *
 * Resolves React 19, Babel Standalone, `@memberjunction/react-runtime`, `tokens.css`,
 * `primitives.css`, and SRI integrity metadata exclusively through the P7 host asset resolver
 * (`ResolveDomHostCoreAssets` backed by `@memberjunction/react-runtime`). Injects
 * `props.primitives` (strictly isolated from `props.components`), `WidgetHostProps`,
 * `utilities.ops.Execute`, and P11 `RunView` Date vs `RunQuery` ISO-string revival.
 */

import type { DomHostLibrary } from './bridge-protocol';
import {
    ResolveDomHostCoreAssets,
    type DomHostAssetEntry,
    type DomHostCoreAssetOptions,
} from './library-definitions';

/** Options controlling {@link BuildHostPage}. */
export type BuildHostPageOptions = DomHostCoreAssetOptions;

/** Escapes a string for safe inclusion in an HTML attribute or text node. */
function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatStylesheetLink(entry: {
    Url: string;
    Integrity?: string | null;
    CrossOrigin?: 'anonymous' | 'use-credentials' | null;
}): string {
    const integrityAttr = entry.Integrity ? ` integrity="${escapeHtml(entry.Integrity)}"` : '';
    const crossOriginAttr = entry.Integrity
        ? ` crossorigin="${escapeHtml(entry.CrossOrigin || 'anonymous')}"`
        : '';
    return `<link rel="stylesheet" href="${escapeHtml(entry.Url)}"${integrityAttr}${crossOriginAttr}>`;
}

function serializeAssetEntry(entry: DomHostAssetEntry): {
    Url: string;
    Integrity: string | null;
    CrossOrigin: string | null;
} {
    return {
        Url: entry.Url,
        Integrity: entry.Integrity ?? null,
        CrossOrigin: entry.CrossOrigin ?? null,
    };
}

/**
 * Builds the P7 host-resolved HTML document for WebView interactive component execution.
 *
 * @param libraries The libraries to load before mounting, from `MJ: Component Libraries`.
 * @param options Optional P7 asset base URL, debug mode, pinned versions, and Gate G10 SRI hashes.
 */
export function BuildHostPage(
    libraries: readonly DomHostLibrary[],
    options: BuildHostPageOptions = {},
): string {
    const coreAssets = ResolveDomHostCoreAssets(options);
    const baseStylesheetLinks = [
        formatStylesheetLink(coreAssets.TokensCss),
        formatStylesheetLink(coreAssets.PrimitivesCss),
    ];
    const libCssLinks = libraries
        .filter((l) => !!l.CdnCssUrl)
        .map((l) =>
            formatStylesheetLink({
                Url: l.CdnCssUrl as string,
                Integrity: null,
                CrossOrigin: null,
            }),
        );
    const cssLinks = [...baseStylesheetLinks, ...libCssLinks].join('\n  ');

    const coreScriptDescriptors = coreAssets.CoreScripts.map(serializeAssetEntry);
    const runtimeScriptDescriptor = serializeAssetEntry(coreAssets.RuntimeScript);

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
  <style>
    /* The page is a panel inside a native screen, not a web page: no margins of its own, and a
       transparent ground so the native surface colour shows through via --mj-* tokens. */
    html, body { margin: 0; padding: 0; background: transparent; }
    body { font: 14px var(--mj-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif); color: var(--mj-text-primary, #1e293b); }
    #root { padding: 2px; }
    .mj-host-error { padding: 12px; font-size: 13px; color: var(--mj-status-error-text, #991b1b); background: var(--mj-status-error-bg, #fef2f2);
                     border: 1px solid var(--mj-status-error-border, #fecaca); border-radius: var(--mj-radius-lg, 10px); }
  </style>
  ${cssLinks}
</head>
<body>
  <div id="root"></div>
  <script>
  (function () {
    var pending = {};
    var rpcSeq = 0;

    function send(msg) {
      if (window.ReactNativeWebView) { window.ReactNativeWebView.postMessage(JSON.stringify(msg)); }
    }
    function fail(message) {
      send({ Type: 'error', Message: String(message) });
      var root = document.getElementById('root');
      if (root) { root.innerHTML = '<div class="mj-host-error"></div>'; root.firstChild.textContent = String(message); }
    }

    window.addEventListener('error', function (e) { fail(e.message || 'Script error'); });
    window.addEventListener('unhandledrejection', function (e) {
      fail((e.reason && e.reason.message) || 'Unhandled promise rejection');
    });

    /** Issues a request the native side answers, as a promise the component can await. */
    function rpc(method, args) {
      return new Promise(function (resolve, reject) {
        var id = 'r' + (++rpcSeq);
        pending[id] = { resolve: resolve, reject: reject };
        send({ Type: 'rpc', ID: id, Method: method, Args: args });
      });
    }
    function callback(name, args) { send({ Type: 'callback', Name: name, Args: args }); }

    /** Revives { __mjBridgeDateIso } sentinels inside RunView results into real Date instances. */
    function reviveBridgeDates(value) {
      if (!value || typeof value !== 'object') { return value; }
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) { value[i] = reviveBridgeDates(value[i]); }
        return value;
      }
      var keys = Object.keys(value);
      if (keys.length === 1 && keys[0] === '__mjBridgeDateIso' && typeof value.__mjBridgeDateIso === 'string') {
        var dt = new Date(value.__mjBridgeDateIso);
        return isNaN(dt.getTime()) ? value.__mjBridgeDateIso : dt;
      }
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        value[k] = reviveBridgeDates(value[k]);
      }
      return value;
    }

    window.__mjReceive = function (raw) {
      var msg;
      try { msg = JSON.parse(raw); } catch (e) { return; }
      if (msg.Type === 'rpc-result') {
        var p = pending[msg.ID];
        if (!p) return;
        delete pending[msg.ID];
        if (msg.Error) { p.reject(new Error(msg.Error)); } else { p.resolve(msg.Value); }
        return;
      }
      if (msg.Type === 'init') { mount(msg).catch(function (e) { fail(e && e.message ? e.message : e); }); }
    };

    function loadScript(entry) {
      var url = typeof entry === 'string' ? entry : entry.Url;
      return new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = url;
        s.async = false;
        if (entry && typeof entry === 'object' && entry.Integrity) {
          s.integrity = entry.Integrity;
          s.crossOrigin = entry.CrossOrigin || 'anonymous';
        }
        s.onload = resolve;
        s.onerror = function () { reject(new Error('Could not load ' + url)); };
        document.head.appendChild(s);
      });
    }

    /** Reports the rendered height so the native container can size itself to the content. */
    function reportHeight() {
      var h = Math.ceil(document.documentElement.scrollHeight || document.body.scrollHeight || 0);
      if (h > 0) send({ Type: 'height', Pixels: h });
    }

    /** Builds host-controlled props.primitives backed by tokens.css and primitives.css. */
    function buildHostPrimitives(React) {
      if (window.MJUIPrimitives && typeof window.MJUIPrimitives.CreateUIPrimitiveRegistry === 'function') {
        return window.MJUIPrimitives.CreateUIPrimitiveRegistry();
      }
      var h = React.createElement;
      function part(cls) {
        return function (p) { return h('div', { className: cls + (p.className ? ' ' + p.className : '') }, p.children); };
      }
      function Surface(p) {
        var lvl = p.Level || p.level || 'base';
        return h('div', { className: 'mj-surface mj-surface--level-' + lvl }, p.children);
      }
      function Row(p) {
        var cls = 'mj-row' + (p.Interactive || p.interactive ? ' is-interactive' : '');
        return h('div', { className: cls, onClick: p.OnAfterSelect || p.onClick }, p.children);
      }
      function Badge(p) {
        var tone = p.Tone || p.tone || 'neutral';
        return h('span', { className: 'mj-badge mj-badge--tone-' + tone }, p.children);
      }
      function Metric(p) {
        var label = p.Label || p.label || '';
        var value = p.Value !== undefined ? p.Value : p.value;
        return h('div', { className: 'mj-metric' }, [
          label ? h('span', { key: 'l', className: 'mj-metric__label' }, label) : null,
          h('span', { key: 'v', className: 'mj-metric__value' }, value !== undefined ? String(value) : '')
        ]);
      }
      function Card(p) {
        var lvl = p.Level || p.level || 'base';
        return h('div', { className: 'mj-card mj-card--level-' + lvl, onClick: p.OnAfterActivate || p.onClick }, p.children);
      }
      function StatTile(p) {
        return h(Card, { Level: 'base', Interactive: p.Interactive, OnAfterActivate: p.OnAfterActivate },
          h(Metric, { Label: p.Label, Value: p.Value })
        );
      }
      function Icon(p) {
        var name = p.Name || p.name || '';
        return h('span', { className: 'mj-icon', 'aria-hidden': p.Decorative ? 'true' : undefined }, name);
      }
      function EmptyState(p) {
        return h('div', { className: 'mj-empty-state' }, [
          h('strong', { key: 't' }, p.Title || p.title || ''),
          p.Message || p.message ? h('p', { key: 'm' }, p.Message || p.message) : null
        ]);
      }
      function ProgressRing(p) {
        var val = typeof p.Value === 'number' ? p.Value : (typeof p.value === 'number' ? p.value : 0);
        return h('div', { className: 'mj-progress-ring', role: 'progressbar', 'aria-valuenow': val }, String(Math.round(val)) + '%');
      }
      function Button(p) {
        var variant = p.Variant || p.variant || 'primary';
        return h('button', {
          type: 'button',
          className: 'mj-button mj-button--variant-' + variant,
          disabled: Boolean(p.Disabled || p.disabled),
          onClick: p.OnPress || p.onPress || p.onClick
        }, p.children !== undefined ? p.children : (p.Label || p.label || ''));
      }
      return {
        Surface: Surface,
        SurfaceHeader: part('mj-surface__header'),
        SurfaceBody: part('mj-surface__body'),
        SurfaceFooter: part('mj-surface__footer'),
        Row: Row,
        RowLeading: part('mj-row__leading'),
        RowContent: part('mj-row__content'),
        RowTrailing: part('mj-row__trailing'),
        Badge: Badge,
        Metric: Metric,
        Card: Card,
        CardHeader: part('mj-card__header'),
        CardBody: part('mj-card__body'),
        CardFooter: part('mj-card__footer'),
        StatTile: StatTile,
        Icon: Icon,
        EmptyState: EmptyState,
        ProgressRing: ProgressRing,
        Button: Button
      };
    }

    async function mount(init) {
      for (var i = 0; i < CORE.length; i++) { await loadScript(CORE[i]); }
      await loadScript(RUNTIME_ASSET);

      var libs = {};
      for (var j = 0; j < init.Libraries.length; j++) {
        var lib = init.Libraries[j];
        try {
          await loadScript({ Url: lib.CdnUrl, Integrity: lib.Integrity || null, CrossOrigin: lib.CrossOrigin || null });
          libs[lib.GlobalVariable] = window[lib.GlobalVariable];
        } catch (e) {
          send({ Type: 'error', Message: 'Library ' + lib.Name + ' failed to load' });
        }
      }

      var RT = window.MJReactRuntime;
      if (!RT || !RT.createReactRuntime) { throw new Error('MemberJunction React runtime did not load'); }

      var runtime = RT.createReactRuntime(window.Babel, undefined, {
        React: window.React, ReactDOM: window.ReactDOM, libraries: libs
      });

      var result = await runtime.manager.loadHierarchy(init.Spec, {
        defaultNamespace: 'Global',
        defaultVersion: (init.Spec && init.Spec.version) || 'mobile-dom-host',
        returnType: 'both'
      });
      if (!result.success || !result.rootComponent) {
        var first = (result.errors && result.errors[0]) || {};
        throw new Error((first.componentName ? first.componentName + ': ' : '') + (first.message || 'Component failed to load'));
      }

      var utilities = {
        rv: {
          RunView: function (p) { return rpc('rv.RunView', [p]).then(reviveBridgeDates); },
          RunViews: function (p) { return rpc('rv.RunViews', [p]).then(reviveBridgeDates); }
        },
        rq: { RunQuery: function (p) { return rpc('rq.RunQuery', [p]); } },
        md: { Entities: [] },
        ops: {
          Execute: function (operationKey, input) { return rpc('ops.Execute', [operationKey, input || {}]); }
        },
        ai: {
          ExecutePrompt: function (p) { return rpc('ai.ExecutePrompt', [p]); },
          EmbedText: function (p) { return rpc('ai.EmbedText', [p]); }
        },
        ml: {
          listModels: function (f) { return rpc('ml.listModels', [f]); },
          score: function (id, records, opts) { return rpc('ml.score', [id, records, opts]); }
        },
        search: {
          Search: function (p) { return rpc('search.Search', [p]); },
          PreviewSearch: function (q, n) { return rpc('search.PreviewSearch', [q, n]); }
        }
      };
      try { utilities.md.Entities = await rpc('md.Entities', []); } catch (e) { /* non-fatal */ }

      var props = RT.buildComponentProps(init.ComponentProps || {}, init.SavedUserSettings || {}, utilities, {
        OpenEntityRecord: function (entityName, key) { callback('OpenEntityRecord', [entityName, key]); },
        CreateSimpleNotification: function (message, style) { callback('CreateSimpleNotification', [message, style]); },
        NotifyEvent: function (name, args) { callback('NotifyEvent', [name, args]); },
        RegisterMethod: function () {}
      }, result.components || {}, init.Styles);
      Object.assign(props, init.ComponentProps || {});
      props.libraries = libs;
      props.primitives = buildHostPrimitives(window.React);
      props.savedUserSettings = init.SavedUserSettings || {};
      props.onSaveUserSettings = function (s) { callback('SaveUserSettings', [s]); };

      if (init.WidgetHost) {
        var wh = init.WidgetHost;
        props.componentRole = wh.componentRole || 'widget';
        props.surface = wh.surface;
        props.surfaceKind = wh.surfaceKind || wh.surface;
        props.placementId = wh.placementId;
        props.sizeClass = wh.sizeClass;
        props.hostContext = wh.hostContext;
        props.userSettings = wh.userSettings || init.SavedUserSettings || {};
        props.settings = wh.settings || props.userSettings;
        if (wh.settingsSchema) { props.settingsSchema = wh.settingsSchema; }
        props.onOpenRecord = function (req) { callback('OpenRecord', [req]); };
        props.onRecordOpenRequested = props.onOpenRecord;
        props.onInvokeAction = function (req) { return rpc('widget.InvokeAction', [req]); };
        props.onActionRequested = props.onInvokeAction;
        props.onNotify = function (req) { callback('CreateSimpleNotification', [req && req.message, (req && req.severity) || 'info']); };
        props.onSaveUserSettings = function (s) { callback('SaveUserSettings', [s]); };
      }

      var Root = result.rootComponent.component || result.rootComponent;
      var Boundary = RT.createErrorBoundary(window.React, { logErrors: true, recovery: 'retry' });
      window.ReactDOM.createRoot(document.getElementById('root'))
        .render(window.React.createElement(Boundary, null, window.React.createElement(Root, props)));

      send({ Type: 'ready' });
      reportHeight();
      if (window.ResizeObserver) { new ResizeObserver(reportHeight).observe(document.body); }
      setTimeout(reportHeight, 300);
      setTimeout(reportHeight, 1200);
    }

    var CORE = ${JSON.stringify(coreScriptDescriptors)};
    var RUNTIME_ASSET = ${JSON.stringify(runtimeScriptDescriptor)};
  })();
  </script>
</body>
</html>`;
}
