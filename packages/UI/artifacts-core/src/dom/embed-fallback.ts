/**
 * L1 DOM helper for mounting host-provided live embed renderers (`OnRenderEmbedSlot`) or
 * deterministic L1 frozen-snapshot tables/cards inside MJ Docs, MJ Sheets, and MJ Slides.
 */

import { SanitizeMediaUrl } from '../brand/brand-kit-theme.js';
import type {
    ArtifactEmbedCleanupFn,
    ArtifactEmbedSlotRequest,
} from '../embed/embed-slot-contract.js';

/** Host callback that mounts a live view, query, component, or nested artifact into `container`. */
export type ArtifactEmbedDomRenderer = (
    container: HTMLElement,
    request: ArtifactEmbedSlotRequest,
) => ArtifactEmbedCleanupFn | void;

const MAX_FALLBACK_PREVIEW_ROWS = 25; // Caps default L1 frozen-snapshot preview table height

/**
 * Render an embed slot container: delegates to `hostRenderer` when supplied, otherwise renders
 * the frozen snapshot table / image / metadata card natively in L1 DOM.
 */
export function MountArtifactEmbedSlot(
    parent: HTMLElement,
    request: ArtifactEmbedSlotRequest,
    options: {
        HostRenderer?: ArtifactEmbedDomRenderer;
        OnOpenRequested?: (request: ArtifactEmbedSlotRequest) => void;
    },
): ArtifactEmbedCleanupFn {
    const doc = parent.ownerDocument;
    const card = doc.createElement('div');
    card.className = 'mj-art-embed';
    card.setAttribute('data-mj-embed-kind', request.Kind);
    card.setAttribute('data-mj-embed-block-id', request.BlockID);

    const header = doc.createElement('div');
    header.className = 'mj-art-embed-header';

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'mj-art-embed-title-wrap';

    const badge = doc.createElement('span');
    badge.className = 'mj-art-badge';
    badge.textContent = formatEmbedKindLabel(request);

    const title = doc.createElement('strong');
    title.className = 'mj-art-embed-title';
    title.textContent =
        request.Title ||
        request.ViewName ||
        request.QueryName ||
        request.EntityName ||
        request.ArtifactTypeName ||
        request.Kind;

    titleWrap.append(badge, title);

    const actions = doc.createElement('div');
    actions.className = 'mj-art-embed-actions';

    const modeBadge = doc.createElement('span');
    modeBadge.className = `mj-art-mode-pill mj-art-mode-pill--${request.Mode === 'Frozen' ? 'frozen' : 'live'}`;
    modeBadge.textContent = request.Mode === 'Frozen' ? 'Snapshot' : 'Live';
    actions.appendChild(modeBadge);

    if (options.OnOpenRequested) {
        const openBtn = doc.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'mj-art-btn mj-art-btn--sm';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', () => options.OnOpenRequested?.(request));
        actions.appendChild(openBtn);
    }

    header.append(titleWrap, actions);

    const body = doc.createElement('div');
    body.className = 'mj-art-embed-body';

    card.append(header, body);
    parent.appendChild(card);

    if (options.HostRenderer) {
        try {
            const cleanup = options.HostRenderer(body, request);
            return () => {
                if (typeof cleanup === 'function') {
                    cleanup();
                }
            };
        } catch (err) {
            body.textContent = '';
            const alert = doc.createElement('div');
            alert.className = 'mj-art-embed-empty';
            alert.setAttribute('role', 'alert');
            alert.textContent = `Embedded block failed to render: ${err instanceof Error ? err.message : String(err)}`;
            body.appendChild(alert);
            return () => undefined;
        }
    }

    renderFrozenFallback(body, request);
    return () => undefined;
}

function renderFrozenFallback(container: HTMLElement, request: ArtifactEmbedSlotRequest): void {
    const doc = container.ownerDocument;
    const snap = request.FrozenSnapshot;

    const safeImg = SanitizeMediaUrl(snap?.ImageDataUri);
    if (safeImg) {
        const img = doc.createElement('img');
        img.src = safeImg;
        img.alt = request.Title || 'Embedded visual snapshot';
        img.className = 'mj-art-embed-image';
        container.appendChild(img);
        return;
    }

    if (snap?.Rows && snap.Rows.length > 0) {
        const columns =
            snap.Columns && snap.Columns.length > 0
                ? snap.Columns
                : Object.keys(snap.Rows[0]).map((key) => ({ Name: key, DisplayName: key }));

        const scroll = doc.createElement('div');
        scroll.className = 'mj-art-table-scroll';
        const table = doc.createElement('table');
        table.className = 'mj-art-table';

        const thead = doc.createElement('thead');
        const headTr = doc.createElement('tr');
        for (const col of columns) {
            const th = doc.createElement('th');
            th.scope = 'col';
            th.textContent = col.DisplayName || col.Name;
            headTr.appendChild(th);
        }
        thead.appendChild(headTr);

        const tbody = doc.createElement('tbody');
        const visibleRows = snap.Rows.slice(0, MAX_FALLBACK_PREVIEW_ROWS);
        for (const row of visibleRows) {
            const tr = doc.createElement('tr');
            for (const col of columns) {
                const td = doc.createElement('td');
                const val = row[col.Name];
                td.textContent = val === null || val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val);
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }
        table.append(thead, tbody);
        scroll.appendChild(table);
        container.appendChild(scroll);

        if (snap.TotalRowCount && snap.TotalRowCount > visibleRows.length) {
            const meta = doc.createElement('p');
            meta.className = 'mj-art-embed-meta';
            meta.textContent = `Showing ${visibleRows.length} of ${snap.TotalRowCount} snapshot rows`;
            container.appendChild(meta);
        }
        return;
    }

    if (snap?.SummaryText || snap?.ContentPreview) {
        const p = doc.createElement('p');
        p.className = 'mj-art-embed-summary';
        p.textContent = snap.SummaryText || snap.ContentPreview || '';
        container.appendChild(p);
        return;
    }

    const placeholder = doc.createElement('div');
    placeholder.className = 'mj-art-embed-placeholder';
    const target =
        request.ViewName ||
        request.QueryName ||
        request.EntityName ||
        request.ComponentName ||
        request.ArtifactID ||
        request.BlockID;
    placeholder.textContent = `${request.Kind} embed slot (${target}) — connect a host embed renderer to hydrate live data.`;
    container.appendChild(placeholder);
}

function formatEmbedKindLabel(request: ArtifactEmbedSlotRequest): string {
    switch (request.Kind) {
        case 'EntityView':
            return request.EntityName ? `View · ${request.EntityName}` : 'Entity View';
        case 'SavedQuery':
            return 'Saved Query';
        case 'DashboardPart':
            return 'Dashboard';
        case 'InteractiveComponent':
            return 'Component';
        case 'Artifact':
            return request.ArtifactTypeName || 'Artifact';
    }
}
