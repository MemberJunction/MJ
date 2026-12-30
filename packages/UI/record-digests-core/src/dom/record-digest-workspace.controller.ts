/**
 * @fileoverview Pure L1 Vanilla DOM controller rendering all 3 approved Record Digests &
 * Record Processes surfaces with strict `--mj-*` tokens, leftmost primary CTAs, accessible
 * keyboard tabs, and zero framework dependencies.
 * @module @memberjunction/record-digests-core/dom
 */

import { BuildSyntheticICFWorkspaceState } from '../demo-data.js';
import type {
    DossierVersionViewModel,
    RecordDigestWorkspaceCallbacks,
    RecordDigestWorkspaceState,
    RecordDigestWorkspaceTab,
    ViewerAccessMode,
} from '../types.js';

export interface RecordDigestWorkspaceControllerOptions {
    Container: HTMLElement;
    InitialState?: RecordDigestWorkspaceState;
    HideSubnav?: boolean;
    /** 'live' waits for host-confirmed persistence before mutating state; 'preview' simulates locally (Showcase). */
    Mode?: 'live' | 'preview';
    Callbacks?: RecordDigestWorkspaceCallbacks;
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * Framework-agnostic L1 Vanilla DOM controller consumed identically by React (`L1R`/`L2R`)
 * and Angular (`L2A`/`L3A`) surfaces.
 */
export class RecordDigestWorkspaceController {
    private readonly container: HTMLElement;
    private readonly hideSubnav: boolean;
    private mode: 'live' | 'preview';
    private readonly callbacks: RecordDigestWorkspaceCallbacks;
    private state: RecordDigestWorkspaceState;
    private baselineSourceEnabled = new Map<string, boolean>();
    private rootEl: HTMLElement | null = null;
    private destroyed = false;

    public constructor(options: RecordDigestWorkspaceControllerOptions) {
        this.container = options.Container;
        this.hideSubnav = options.HideSubnav === true;
        this.mode = options.Mode ?? 'preview';
        this.callbacks = options.Callbacks ?? {};
        this.state = options.InitialState ?? BuildSyntheticICFWorkspaceState();
        this.captureSourceBaseline(this.state.Studio.Sources);
        this.Render();
    }

    /** Replaces the state snapshot and re-renders cleanly. */
    public SetState(nextState: RecordDigestWorkspaceState): void {
        if (this.destroyed) return;
        this.state = nextState;
        if (nextState.Studio.CommittedSourceEnabled) {
            this.baselineSourceEnabled = new Map(Object.entries(nextState.Studio.CommittedSourceEnabled));
        } else if (!nextState.Studio.EditedSourceKeys || nextState.Studio.EditedSourceKeys.length === 0) {
            this.captureSourceBaseline(nextState.Studio.Sources);
        }
        this.Render();
    }

    private captureSourceBaseline(sources: RecordDigestWorkspaceState['Studio']['Sources']): void {
        this.baselineSourceEnabled = new Map();
        for (const src of sources) {
            const tok = src.SourceID || `${src.OwnerApp}::${src.SourceKey}::${src.Sequence}`;
            this.baselineSourceEnabled.set(tok, src.Enabled);
        }
    }

    /** Returns the current workspace state snapshot. */
    public GetState(): RecordDigestWorkspaceState {
        return this.state;
    }

    /** Updates controller execution mode (`'live'` vs `'preview'`) dynamically after hydration (H15). */
    public SetMode(mode: 'live' | 'preview'): void {
        if (this.destroyed) return;
        this.mode = mode;
    }

    /** Switches the active surface tab (`dossier` | `studio` | `queue`). */
    public SetActiveTab(tab: RecordDigestWorkspaceTab): void {
        if (this.destroyed) return;
        this.state = { ...this.state, ActiveTab: tab };
        this.callbacks.OnTabChanged?.(tab);
        this.Render();
    }

    /** Tears down all DOM nodes cleanly. */
    public Destroy(): void {
        this.destroyed = true;
        if (this.rootEl && this.rootEl.parentNode === this.container) {
            this.container.removeChild(this.rootEl);
        }
        this.rootEl = null;
    }

    /** Renders the current state into the container using safe DOM construction. */
    public Render(): void {
        if (this.destroyed) return;
        if (!this.rootEl) {
            this.rootEl = el('div', 'mj-rd-root');
            this.container.appendChild(this.rootEl);
        }
        this.rootEl.replaceChildren();

        if (!this.hideSubnav) {
            this.rootEl.appendChild(this.buildSubnav());
        }

        const main = el('div', 'mj-rd-main');
        if (this.state.ActiveTab === 'dossier') {
            main.appendChild(this.buildDossierSurface());
        } else if (this.state.ActiveTab === 'studio') {
            main.appendChild(this.buildStudioSurface());
        } else {
            main.appendChild(this.buildQueueSurface());
        }
        this.rootEl.appendChild(main);
    }

    private buildSubnav(): HTMLElement {
        const nav = el('nav', 'mj-rd-subnav');
        nav.setAttribute('aria-label', 'Record Digests workspaces');

        const tablist = el('div', 'mj-rd-tablist');
        tablist.setAttribute('role', 'tablist');

        const tabs: Array<{ id: RecordDigestWorkspaceTab; label: string; count: string }> = [
            { id: 'dossier', label: 'Record Dossier Viewer', count: `Person · v${this.state.Dossier.SelectedVersionNumber}` },
            { id: 'studio', label: 'Digest Types & Multi-App Sources', count: `${this.countDistinctApps()} Apps` },
            { id: 'queue', label: 'Record Processes Work Queue', count: `${this.state.Queue.TotalCount.toLocaleString()} Records` },
        ];

        for (const t of tabs) {
            const btn = el('button', 'mj-rd-tab-btn');
            btn.type = 'button';
            btn.setAttribute('role', 'tab');
            btn.setAttribute('aria-selected', String(this.state.ActiveTab === t.id));
            btn.dataset.rdTab = t.id;
            btn.appendChild(document.createTextNode(t.label));
            btn.appendChild(el('span', 'mj-rd-tab-count', t.count));
            btn.addEventListener('click', () => this.SetActiveTab(t.id));
            tablist.appendChild(btn);
        }

        nav.appendChild(tablist);
        nav.appendChild(el('div', 'mj-rd-arch-note', 'Consumed cleanly via pinned MJ Doc versions by Sales, Marketing, Forms & Caliber'));
        return nav;
    }

    private countDistinctApps(): number {
        const apps = new Set(
            this.state.Studio.Sources
                .filter((s) => !this.state.Studio.UninstalledApps.includes(s.OwnerApp))
                .map((s) => s.OwnerApp),
        );
        return apps.size;
    }

    // =========================================================================
    // Surface 1: Record Dossier Viewer
    // =========================================================================
    private buildDossierSurface(): HTMLElement {
        const d = this.state.Dossier;
        const version = d.Versions.find((v) => v.VersionNumber === d.SelectedVersionNumber) ?? d.Versions[0];
        const wrap = el('section');
        wrap.setAttribute('aria-label', 'Record Dossier Viewer');

        // Header Strip (Primary Refresh CTA ALWAYS leftmost!)
        const header = el('div', 'mj-rd-entity-header');
        const ident = el('div', 'mj-rd-entity-identity');
        ident.appendChild(el('div', 'mj-rd-avatar', d.Initials));

        const meta = el('div', 'mj-rd-entity-meta');
        const h2 = el('h2');
        h2.appendChild(document.createTextNode(d.DisplayName));
        h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-info', d.EntityName));
        h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-success', `MJ Doc Linked · ArtifactVersion v${version.VersionNumber}`));
        meta.appendChild(h2);

        const sub = el('div', 'mj-rd-entity-sub');
        sub.appendChild(el('span', undefined, d.Subtitle));
        sub.appendChild(el('span', undefined, '·'));
        sub.appendChild(el('span', 'mj-rd-mono', `RecordID: ${d.RecordID.slice(0, 8)}…${d.RecordID.slice(-4)}`));
        meta.appendChild(sub);

        const slotTabs = el('div', 'mj-rd-slot-tabs');
        for (const label of ['Overview', 'Relationships (6)', 'Activities (19)', 'Deals (2)', 'Record Digests']) {
            slotTabs.appendChild(el('span', label === 'Record Digests' ? 'mj-rd-slot-pill is-active' : 'mj-rd-slot-pill', label));
        }
        meta.appendChild(slotTabs);
        ident.appendChild(meta);
        header.appendChild(ident);

        const actions = el('div', 'mj-rd-btn-group');
        const refreshBtn = el('button', 'mj-rd-btn mj-rd-btn-primary', 'Refresh Digest');
        refreshBtn.type = 'button';
        refreshBtn.dataset.rdAction = 'refresh';
        refreshBtn.addEventListener('click', () => {
            this.state = {
                ...this.state,
                Dossier: {
                    ...d,
                    RefreshProgressPct: this.mode === 'live' ? 25 : 100,
                    RefreshStageText: this.mode === 'live'
                        ? 'Requesting RecordDigest.Refresh from server…'
                        : `SourceHash matched v${version.VersionNumber} (Unchanged · $0.00 synthesis cost) — Reused existing MJ Doc version`,
                },
            };
            this.callbacks.OnRefreshDigest?.(d.SelectedDigestTypeKey);
            this.Render();
        });
        actions.appendChild(refreshBtn);

        const diffBtn = el('button', 'mj-rd-btn', d.ShowDiff ? `Hide v${Math.max(1, version.VersionNumber - 1)} ↔ v${version.VersionNumber} Diff` : `Compare v${Math.max(1, version.VersionNumber - 1)} ↔ v${version.VersionNumber}`);
        diffBtn.type = 'button';
        diffBtn.setAttribute('aria-pressed', String(d.ShowDiff));
        diffBtn.dataset.rdAction = 'toggle-diff';
        diffBtn.addEventListener('click', () => {
            const nextDiff = !d.ShowDiff;
            this.state = { ...this.state, Dossier: { ...d, ShowDiff: nextDiff } };
            this.callbacks.OnToggleDiff?.(nextDiff);
            this.Render();
        });
        actions.appendChild(diffBtn);

        const copyPinBtn = el('button', 'mj-rd-btn', 'Copy Pinned Version ID');
        copyPinBtn.type = 'button';
        copyPinBtn.addEventListener('click', () => {
            copyPinBtn.textContent = `Copied: ${version.ArtifactVersionID} (v${version.VersionNumber})`;
            setTimeout(() => { copyPinBtn.textContent = 'Copy Pinned Version ID'; }, 1600);
        });
        actions.appendChild(copyPinBtn);
        header.appendChild(actions);
        wrap.appendChild(header);

        // Optional Progress Strip
        if (d.RefreshProgressPct !== null && d.RefreshStageText) {
            const prog = el('div', 'mj-rd-progress');
            prog.setAttribute('role', 'status');
            const top = el('div', 'mj-rd-progress-top');
            top.appendChild(el('span', undefined, d.RefreshStageText));
            top.appendChild(el('span', 'mj-rd-mono', `${d.RefreshProgressPct}%`));
            prog.appendChild(top);
            const track = el('div', 'mj-rd-progress-track');
            const fill = el('div', 'mj-rd-progress-fill');
            fill.style.width = `${d.RefreshProgressPct}%`;
            track.appendChild(fill);
            prog.appendChild(track);
            wrap.appendChild(prog);
        }

        // Control Bar
        const bar = el('div', 'mj-rd-control-bar');
        const left = el('div', 'mj-rd-control-group');
        left.appendChild(el('span', 'mj-rd-control-label', 'Digest Type'));
        const typeSelect = el('select', 'mj-rd-select');
        typeSelect.setAttribute('aria-label', 'Select digest type');
        for (const dt of d.DigestTypes) {
            const opt = el('option', undefined, dt.Label);
            opt.value = dt.TypeKey;
            opt.selected = dt.TypeKey === d.SelectedDigestTypeKey;
            typeSelect.appendChild(opt);
        }
        typeSelect.addEventListener('change', () => {
            this.state = { ...this.state, Dossier: { ...d, SelectedDigestTypeKey: typeSelect.value } };
            this.callbacks.OnDigestTypeChanged?.(typeSelect.value);
            this.Render();
        });
        left.appendChild(typeSelect);

        left.appendChild(el('span', 'mj-rd-control-label', 'Version'));
        const verSelect = el('select', 'mj-rd-select');
        verSelect.setAttribute('aria-label', 'Select digest version');
        for (const v of d.Versions) {
            const opt = el('option', undefined, v.Label);
            opt.value = String(v.VersionNumber);
            opt.selected = v.VersionNumber === d.SelectedVersionNumber;
            verSelect.appendChild(opt);
        }
        verSelect.addEventListener('change', () => {
            const nextVer = Number(verSelect.value);
            this.state = { ...this.state, Dossier: { ...d, SelectedVersionNumber: nextVer } };
            this.callbacks.OnVersionChanged?.(nextVer);
            this.Render();
        });
        left.appendChild(verSelect);
        bar.appendChild(left);

        const right = el('div', 'mj-rd-control-group');
        right.appendChild(el('span', 'mj-rd-control-label', 'Viewer Access (FLS / RLS / Epoch)'));
        const accessSelect = el('select', 'mj-rd-select');
        accessSelect.setAttribute('aria-label', 'Simulate viewer access');
        accessSelect.dataset.rdControl = 'viewer-access';
        const accessModes: Array<{ value: ViewerAccessMode; label: string }> = [
            { value: 'full', label: 'Sales Executive (ReaderRole · Full Approved Derivative)' },
            { value: 'restricted', label: 'Junior Analyst (FLS: Budget & Direct Email Denied)' },
            { value: 'revoked', label: 'After Consent Revocation (Epoch Advanced → Fail-Closed)' },
        ];
        for (const m of accessModes) {
            const opt = el('option', undefined, m.label);
            opt.value = m.value;
            opt.selected = m.value === d.ViewerAccessMode;
            accessSelect.appendChild(opt);
        }
        accessSelect.addEventListener('change', () => {
            this.state = {
                ...this.state,
                Dossier: { ...d, ViewerAccessMode: accessSelect.value as ViewerAccessMode },
            };
            this.Render();
        });
        right.appendChild(accessSelect);
        bar.appendChild(right);
        wrap.appendChild(bar);

        // Identity Disambiguation Hold Banner
        const pendingHolds = d.PendingDisambiguations.filter((p) => p.Status === 'Pending');
        if (pendingHolds.length > 0 && d.ViewerAccessMode !== 'revoked') {
            const hold = pendingHolds[0];
            const banner = el('div', 'mj-rd-alert mj-rd-alert-warning');
            const copy = el('div');
            const strong = el('strong', undefined, `Identity Disambiguation Hold (${pendingHolds.length} Candidate Omitted): `);
            copy.appendChild(strong);
            copy.appendChild(document.createTextNode(
                `Web search returned a namesake “${hold.DisplayName}” (match score ${hold.MatchScore.toFixed(2)} < ${hold.Threshold.toFixed(2)} threshold). Excluded automatically so unconfirmed facts never enter the digest.`,
            ));
            banner.appendChild(copy);
            const confirmBtn = el('button', 'mj-rd-btn mj-rd-btn-sm', 'Confirm Not Same Person');
            confirmBtn.type = 'button';
            confirmBtn.addEventListener('click', () => {
                const updated = d.PendingDisambiguations.map((p) =>
                    p.CandidateID === hold.CandidateID ? { ...p, Status: 'ConfirmedDifferent' as const } : p,
                );
                this.state = { ...this.state, Dossier: { ...d, PendingDisambiguations: updated } };
                this.callbacks.OnResolveDisambiguation?.(hold.CandidateID, 'ConfirmDifferent');
                this.Render();
            });
            banner.appendChild(confirmBtn);
            wrap.appendChild(banner);
        }

        // Two-Column Dossier + Citations Grid
        const grid = el('div', 'mj-rd-dossier-grid');
        grid.appendChild(this.buildDossierCard(version));
        grid.appendChild(this.buildCitationsCard());
        wrap.appendChild(grid);
        return wrap;
    }

    private buildDossierCard(version: DossierVersionViewModel): HTMLElement {
        const d = this.state.Dossier;
        const card = el('article', 'mj-rd-card');

        const header = el('div', 'mj-rd-card-header');
        const title = el('h3', 'mj-rd-card-title');
        title.appendChild(document.createTextNode(`Prospect Briefing · As of ${version.AsOfDate}`));
        title.appendChild(el('span', 'mj-rd-badge mj-rd-badge-neutral mj-rd-mono', `v${version.VersionNumber} · Hash ${version.SourceHashShort}`));
        header.appendChild(title);

        const rightBadges = el('div', 'mj-rd-btn-group');
        rightBadges.appendChild(el('span', 'mj-rd-badge mj-rd-badge-success', version.CostLabel));
        rightBadges.appendChild(el('span', 'mj-rd-badge mj-rd-badge-violet', 'No-Index Protected'));
        header.appendChild(rightBadges);
        card.appendChild(header);

        const body = el('div', 'mj-rd-card-body mj-rd-doc');
        if (d.ViewerAccessMode === 'revoked') {
            const denied = el('div', 'mj-rd-alert mj-rd-alert-error');
            const box = el('div');
            box.appendChild(el('strong', undefined, 'Access Denied — Revocation Epoch Advanced (Fail-Closed): '));
            box.appendChild(document.createTextNode(
                `Subject consent or policy epoch changed after version v${version.VersionNumber} was built. Historical reads, diffs, citations, and cached copies are immediately blocked until a new permitted digest is synthesized under the updated epoch.`,
            ));
            denied.appendChild(box);
            body.appendChild(denied);
        } else {
            const restricted = d.ViewerAccessMode === 'restricted';
            body.appendChild(el('h3', undefined, version.Title));

            const summaryP = el('p');
            summaryP.appendChild(document.createTextNode(version.SummaryText + ' '));
            summaryP.appendChild(this.makeCiteBtn(2));
            summaryP.appendChild(this.makeCiteBtn(5));
            if (version.ContactEmail) {
                summaryP.appendChild(document.createTextNode(' Primary contact: '));
                if (restricted) {
                    summaryP.appendChild(el('span', 'mj-rd-redacted', '[REDACTED · FLS Denied: Person.DirectEmail]'));
                } else {
                    summaryP.appendChild(el('code', 'mj-rd-mono', version.ContactEmail));
                }
                summaryP.appendChild(this.makeCiteBtn(2));
            }
            body.appendChild(summaryP);

            body.appendChild(el('h4', undefined, 'Strategic Priorities & Stated Pain Points'));
            const priUl = el('ul');
            for (const item of version.Priorities) {
                const li = el('li');
                if (d.ShowDiff && item.PreviousText) {
                    li.appendChild(el('span', 'mj-rd-diff-del', item.PreviousText));
                    li.appendChild(el('span', 'mj-rd-diff-add', item.Text));
                } else {
                    li.appendChild(document.createTextNode(item.Text));
                }
                for (const num of item.CitationNumbers) {
                    li.appendChild(this.makeCiteBtn(num));
                }
                priUl.appendChild(li);
            }
            body.appendChild(priUl);

            body.appendChild(el('h4', undefined, 'Commercial & Timing Signals'));
            const comUl = el('ul');
            for (const item of version.CommercialSignals) {
                const li = el('li');
                if (restricted && item.RedactedLabel) {
                    li.appendChild(document.createTextNode('Active Discovery deal (#D-2041) with '));
                    li.appendChild(el('span', 'mj-rd-redacted', `[REDACTED · FLS Denied: ${item.RedactedLabel}]`));
                    li.appendChild(document.createTextNode('; incumbent AMS contract runs through September 2027.'));
                } else {
                    li.appendChild(document.createTextNode(item.Text));
                }
                for (const num of item.CitationNumbers) {
                    li.appendChild(this.makeCiteBtn(num));
                }
                comUl.appendChild(li);
            }
            body.appendChild(comUl);

            body.appendChild(el('h4', undefined, 'Coverage & Exclusions'));
            body.appendChild(el('p', undefined, version.CoverageNote));
        }

        card.appendChild(body);

        const footer = el('div', 'mj-rd-meta-footer');
        footer.appendChild(el('span', undefined, 'Storage: MJ: Artifacts (Markdown Document · System Only)'));
        footer.appendChild(el('span', undefined, 'Link: MJ: Record Artifacts (Role: Record Digest)'));
        footer.appendChild(el('span', undefined, `Epoch Set: ${version.EpochSetLabel}`));
        card.appendChild(footer);
        return card;
    }

    private makeCiteBtn(num: number): HTMLButtonElement {
        const btn = el('button', this.state.Dossier.SelectedCitationNumber === num ? 'mj-rd-cite-btn is-selected' : 'mj-rd-cite-btn', `[${num}]`);
        btn.type = 'button';
        btn.dataset.rdCite = String(num);
        btn.addEventListener('click', () => {
            const cit = this.state.Dossier.Citations.find((c) => c.Number === num);
            this.state = { ...this.state, Dossier: { ...this.state.Dossier, SelectedCitationNumber: num } };
            if (cit) this.callbacks.OnCitationSelected?.(cit);
            this.Render();
        });
        return btn;
    }

    private buildCitationsCard(): HTMLElement {
        const d = this.state.Dossier;
        const aside = el('aside', 'mj-rd-card');
        aside.setAttribute('aria-label', 'Citations and Source Provenance');

        const header = el('div', 'mj-rd-card-header');
        header.appendChild(el('h3', 'mj-rd-card-title', `Citations & Source Provenance (${d.ViewerAccessMode === 'revoked' ? 0 : d.Citations.length})`));
        header.appendChild(el('span', 'mj-rd-badge mj-rd-badge-info', d.ViewerAccessMode === 'revoked' ? 'Fail-Closed' : 'Every fact cited'));
        aside.appendChild(header);

        const body = el('div', 'mj-rd-card-body');
        if (d.ViewerAccessMode === 'revoked') {
            const box = el('div', 'mj-rd-alert mj-rd-alert-error');
            const inner = el('div');
            inner.appendChild(el('strong', undefined, 'Citations Withheld (Epoch Revoked): '));
            inner.appendChild(document.createTextNode(
                'All source excerpts and provenance records for this revoked version are cleared and inaccessible until a new permitted digest is built.',
            ));
            box.appendChild(inner);
            body.appendChild(box);
        } else {
            for (const c of d.Citations) {
                const isSelected = c.Number === d.SelectedCitationNumber;
                const card = el('div', isSelected ? 'mj-rd-citation-card is-active' : 'mj-rd-citation-card');
                card.dataset.rdCiteCard = String(c.Number);
                card.addEventListener('click', () => {
                    this.state = { ...this.state, Dossier: { ...d, SelectedCitationNumber: c.Number } };
                    this.callbacks.OnCitationSelected?.(c);
                    this.Render();
                });

                const top = el('div');
                top.style.display = 'flex';
                top.style.justifyContent = 'space-between';
                top.style.alignItems = 'center';
                top.style.gap = '8px';
                top.appendChild(el('strong', undefined, c.Label));
                top.appendChild(el('span', c.OwnerApp === 'bizapps-forms' ? 'mj-rd-badge mj-rd-badge-violet' : 'mj-rd-badge mj-rd-badge-neutral', c.OwnerApp));
                card.appendChild(top);

                const p = el('p', undefined, c.ExcerptText);
                p.style.fontSize = '12px';
                p.style.margin = '6px 0 0';
                card.appendChild(p);

                if (isSelected) {
                    const kv = el('div', 'mj-rd-kv-grid');
                    const rows: Array<[string, string]> = [
                        ['Source Kind', c.SourceKind],
                        ['Trust / Score', c.TrustLabel],
                        ['Identity Proof', c.IdentityProof],
                        ['Source Date', c.SourceDate],
                        ['Access Rule', c.AccessRuleLabel],
                        ['Conflict Note', c.ConflictDisposition],
                    ];
                    for (const [k, v] of rows) {
                        kv.appendChild(el('div', 'mj-rd-kv-label', k));
                        kv.appendChild(el('div', 'mj-rd-kv-val', v));
                    }
                    card.appendChild(kv);
                }
                body.appendChild(card);
            }
        }
        aside.appendChild(body);
        return aside;
    }

    // =========================================================================
    // Surface 2: Digest Types & Multi-App Sources Studio
    // =========================================================================
    private buildStudioSurface(): HTMLElement {
        const s = this.state.Studio;
        const wrap = el('section');
        wrap.setAttribute('aria-label', 'Digest Types and Multi-App Sources Studio');

        const header = el('div', 'mj-rd-entity-header');
        const ident = el('div', 'mj-rd-entity-identity');
        ident.appendChild(el('div', 'mj-rd-avatar', 'TYPE'));
        const meta = el('div', 'mj-rd-entity-meta');
        const h2 = el('h2');
        h2.appendChild(document.createTextNode(s.DisplayName));
        h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-neutral mj-rd-mono', s.TypeKey));
        h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-success', `Status: ${s.Status} · Rev ${s.Revision}`));
        meta.appendChild(h2);
        meta.appendChild(el('div', 'mj-rd-entity-sub', `Owner App: ${s.OwnerApp} · Target Entity: ${s.TargetEntityName} · Modular multi-app source allowlist`));
        ident.appendChild(meta);
        header.appendChild(ident);

        const actions = el('div', 'mj-rd-btn-group');
        // Primary Save CTA ALWAYS leftmost
        const saveBtn = el('button', 'mj-rd-btn mj-rd-btn-primary', 'Save Type Policy');
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', () => {
            if (this.mode === 'live') {
                // H15: Do not submit a stale no-op policy snapshot when user made zero net edits!
                if (!s.EditedSourceKeys || s.EditedSourceKeys.length === 0) {
                    return;
                }
                this.callbacks.OnSaveTypePolicy?.(s);
                return;
            }
            const next = { ...s, Revision: s.Revision + 1 };
            this.state = { ...this.state, Studio: next };
            this.callbacks.OnSaveTypePolicy?.(next);
            this.Render();
        });
        actions.appendChild(saveBtn);

        const salesRemoved = s.UninstalledApps.includes('bizapps-sales');
        const showDemoControls = s.ShowDemoControls ?? (this.mode !== 'live');
        if (showDemoControls) {
            const uninstallBtn = el('button', 'mj-rd-btn mj-rd-btn-warning', salesRemoved ? 'Reinstall bizapps-sales' : 'Simulate Uninstall: bizapps-sales');
            uninstallBtn.type = 'button';
            uninstallBtn.addEventListener('click', () => {
                const nextUninstalled = salesRemoved
                    ? s.UninstalledApps.filter((a) => a !== 'bizapps-sales')
                    : [...s.UninstalledApps, 'bizapps-sales'];
                this.state = { ...this.state, Studio: { ...s, UninstalledApps: nextUninstalled } };
                this.Render();
            });
            actions.appendChild(uninstallBtn);
        }
        header.appendChild(actions);
        wrap.appendChild(header);

        if (salesRemoved) {
            const alert = el('div', 'mj-rd-alert mj-rd-alert-info');
            const box = el('div');
            box.appendChild(el('strong', undefined, 'Clean App Uninstall Verified: '));
            box.appendChild(document.createTextNode(
                `Removing bizapps-sales deleted only its contributed source row (sales.open-deals) and advanced Epoch(App, bizapps-sales). The ${s.TypeKey} type remains Active with zero broken references.`,
            ));
            alert.appendChild(box);
            wrap.appendChild(alert);
        }

        const kpis = el('div', 'mj-rd-kpi-grid');
        const kpiDefs: Array<[string, string, string]> = [
            ['Hard Cost Cap (MaxCostUSD)', `$${s.MaxCostUSD.toFixed(2)}`, 'Stops at first limit reached'],
            ['Time & Traversal Limits', `${s.MaxDurationSeconds}s · Depth ${s.MaxDepth}`, `MaxRecords: ${s.MaxRecords} · Never crawls unlisted FKs`],
            ['Target Length', `${s.TargetWords} words`, 'Strict claim-to-citation entailment'],
            ['Audience & RunAs', s.AudienceLabel, 'Built under builder ∩ audience'],
        ];
        for (const [label, val, sub] of kpiDefs) {
            const card = el('div', 'mj-rd-kpi-card');
            card.appendChild(el('div', 'mj-rd-kpi-label', label));
            card.appendChild(el('div', 'mj-rd-kpi-value', val));
            card.appendChild(el('div', 'mj-rd-kpi-sub', sub));
            kpis.appendChild(card);
        }
        wrap.appendChild(kpis);

        const card = el('div', 'mj-rd-card');
        const ch = el('div', 'mj-rd-card-header');
        ch.appendChild(el('h3', 'mj-rd-card-title', 'MJ: Record Digest Type Sources — Modular Multi-App Contributions'));
        ch.appendChild(el('span', 'mj-rd-badge mj-rd-badge-neutral', 'Apps register contributors cleanly without modifying core'));
        card.appendChild(ch);

        const body = el('div', 'mj-rd-card-body');
        const tableWrap = el('div', 'mj-rd-table-wrap');
        const table = el('table', 'mj-rd-table');
        const thead = el('thead');
        const hr = el('tr');
        for (const col of ['Priority', 'Source Key & Kind', 'Contributing App', 'Underlying Engine / Contract', 'Trust & Policy Gate', 'Limits', 'Enabled']) {
            hr.appendChild(el('th', undefined, col));
        }
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el('tbody');
        const visibleSources = s.Sources.filter((src) => !s.UninstalledApps.includes(src.OwnerApp));
        for (const src of visibleSources) {
            const tr = el('tr');
            tr.appendChild(el('td', 'mj-rd-mono', String(src.Sequence)));

            const tdKey = el('td');
            tdKey.appendChild(el('strong', undefined, src.SourceKey));
            tdKey.appendChild(el('br'));
            tdKey.appendChild(el('span', 'mj-rd-badge mj-rd-badge-neutral', src.Kind));
            tr.appendChild(tdKey);

            const tdApp = el('td');
            const appClass = src.OwnerApp === 'bizapps-sales'
                ? 'mj-rd-badge mj-rd-badge-warning'
                : src.OwnerApp === 'bizapps-forms' || src.OwnerApp === 'bizapps-marketing'
                    ? 'mj-rd-badge mj-rd-badge-violet'
                    : 'mj-rd-badge mj-rd-badge-info';
            tdApp.appendChild(el('span', appClass, src.OwnerApp));
            tr.appendChild(tdApp);

            tr.appendChild(el('td', undefined, src.EngineLabel));
            tr.appendChild(el('td', undefined, src.TrustGateLabel));
            tr.appendChild(el('td', 'mj-rd-mono', src.LimitsLabel));

            const tdToggle = el('td');
            const chk = el('input');
            chk.type = 'checkbox';
            chk.checked = src.Enabled;
            chk.setAttribute('aria-label', `Enable ${src.SourceKey}`);
            chk.addEventListener('change', () => {
                // H15: Identify toggled row strictly by immutable SourceID or full (OwnerApp, SourceKey, Sequence) tuple and record explicit dirty set!
                const editToken = src.SourceID || `${src.OwnerApp}::${src.SourceKey}::${src.Sequence}`;
                const updatedSources = s.Sources.map((x) => {
                    const isSameRow = src.SourceID && x.SourceID
                        ? x.SourceID === src.SourceID
                        : x.OwnerApp === src.OwnerApp && x.SourceKey === src.SourceKey && x.Sequence === src.Sequence;
                    return isSameRow ? { ...x, Enabled: chk.checked } : x;
                });
                // H15: Compute net-only EditedSourceKeys relative to original baseline snapshot (toggling back clears dirty flag!)
                const baseline = this.baselineSourceEnabled.get(editToken);
                const prevEdited = (s.EditedSourceKeys ?? []).filter((t) => t !== editToken);
                const nextEdited = baseline === undefined || chk.checked !== baseline
                    ? [...prevEdited, editToken]
                    : prevEdited;
                const nextStudio = { ...s, Sources: updatedSources, EditedSourceKeys: nextEdited };
                this.state = { ...this.state, Studio: nextStudio };
                this.callbacks.OnToggleSourceEnabled?.(src.SourceKey, chk.checked);
                this.callbacks.OnStudioStateChanged?.(nextStudio);
                this.Render();
            });
            tdToggle.appendChild(chk);
            tr.appendChild(tdToggle);
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        body.appendChild(tableWrap);
        card.appendChild(body);
        wrap.appendChild(card);
        return wrap;
    }

    // =========================================================================
    // Surface 3: Record Processes Work Queue Dashboard
    // =========================================================================
    private buildQueueSurface(): HTMLElement {
        const q = this.state.Queue;
        const wrap = el('section');
        wrap.setAttribute('aria-label', 'Record Processes Work Queue Dashboard');

        const header = el('div', 'mj-rd-entity-header');
        const ident = el('div', 'mj-rd-entity-identity');
        ident.appendChild(el('div', 'mj-rd-avatar', 'PROC'));
        const meta = el('div', 'mj-rd-entity-meta');
        const h2 = el('h2');
        h2.appendChild(document.createTextNode(q.ProcessName));
        if (q.WorkType) {
            h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-violet', `WorkType: ${q.WorkType}`));
        }
        h2.appendChild(el('span', 'mj-rd-badge mj-rd-badge-info', `ExecutionMode: ${q.ExecutionMode}`));
        const stateClass =
            q.RunStatus === 'Running'
                ? 'mj-rd-badge mj-rd-badge-success'
                : q.RunStatus === 'Pending' || q.RunStatus === 'Paused'
                    ? 'mj-rd-badge mj-rd-badge-warning'
                    : q.RunStatus === 'Completed'
                        ? 'mj-rd-badge mj-rd-badge-info'
                        : q.RunStatus === 'Idle'
                            ? 'mj-rd-badge mj-rd-badge-neutral'
                            : 'mj-rd-badge mj-rd-badge-error';
        const stateText =
            q.RunStatus === 'Running'
                ? `Running · Gen ${q.ControlGeneration}`
                : q.RunStatus === 'Pending'
                    ? `Pending · Gen ${q.ControlGeneration}`
                    : q.RunStatus === 'Paused'
                        ? `Paused · Resumable (Cursor #${q.ProcessedCount.toLocaleString()})`
                        : q.RunStatus === 'Completed'
                            ? `Completed · Gen ${q.ControlGeneration}`
                            : q.RunStatus === 'Failed'
                                ? `Failed · Gen ${q.ControlGeneration}`
                                : q.RunStatus === 'Idle'
                                    ? 'Idle · No Runs Recorded'
                                    : 'Cancelled · Terminal (Charges Settled)';
        h2.appendChild(el('span', stateClass, stateText));
        meta.appendChild(h2);
        meta.appendChild(el('div', 'mj-rd-entity-sub', `Scope: ${q.ScopeLabel} · Schedule: ${q.ScheduleLabel} · Missed-Run Policy: ${q.MissedRunPolicy}`));
        ident.appendChild(meta);
        header.appendChild(ident);

        const intent = q.ControlIntent ?? 'None';
        const isMaterialized = q.IsMaterialized ?? true;
        // Exact parity with RecordProcessControlOperations.ts: allow Resume on Paused runs AND to withdraw
        // a pending Pause intent on a Running run, while refusing unmaterialized Queue runs (H19).
        const canResume =
            intent !== 'Cancel' &&
            (q.RunStatus === 'Paused' || (q.RunStatus === 'Running' && intent === 'Pause')) &&
            (q.ExecutionMode !== 'Queue' || isMaterialized);
        // Server explicitly refuses Pause on Pending runs; only Running without a pending Pause/Cancel intent can Pause (H19)
        const canPause = q.RunStatus === 'Running' && intent !== 'Pause' && intent !== 'Cancel';
        const canCancel =
            (q.RunStatus === 'Running' || q.RunStatus === 'Pending' || q.RunStatus === 'Paused') &&
            intent !== 'Cancel';

        // Primary Resume CTA ALWAYS leftmost
        const actions = el('div', 'mj-rd-btn-group');
        const resumeBtn = el('button', 'mj-rd-btn mj-rd-btn-primary', 'Resume Run');
        resumeBtn.type = 'button';
        resumeBtn.dataset.rdQueueAction = 'resume';
        resumeBtn.disabled = !canResume;
        resumeBtn.addEventListener('click', () => {
            if (!canResume) return;
            if (this.mode === 'live') {
                this.callbacks.OnQueueControlAction?.('Resume');
                return;
            }
            this.state = {
                ...this.state,
                Queue: { ...q, RunStatus: 'Running', ControlGeneration: q.ControlGeneration + 1 },
            };
            this.callbacks.OnQueueControlAction?.('Resume');
            this.Render();
        });
        actions.appendChild(resumeBtn);

        const pauseBtn = el('button', 'mj-rd-btn mj-rd-btn-warning', 'Pause (Resumable)');
        pauseBtn.type = 'button';
        pauseBtn.dataset.rdQueueAction = 'pause';
        pauseBtn.disabled = !canPause;
        pauseBtn.addEventListener('click', () => {
            if (!canPause) return;
            if (this.mode === 'live') {
                this.callbacks.OnQueueControlAction?.('Pause');
                return;
            }
            this.state = {
                ...this.state,
                Queue: { ...q, RunStatus: 'Paused', ControlGeneration: q.ControlGeneration + 1 },
            };
            this.callbacks.OnQueueControlAction?.('Pause');
            this.Render();
        });
        actions.appendChild(pauseBtn);

        const cancelBtn = el('button', 'mj-rd-btn mj-rd-btn-danger', 'Cancel (Terminal)');
        cancelBtn.type = 'button';
        cancelBtn.dataset.rdQueueAction = 'cancel';
        cancelBtn.disabled = !canCancel;
        cancelBtn.addEventListener('click', () => {
            if (!canCancel) return;
            if (this.mode === 'live') {
                this.callbacks.OnQueueControlAction?.('Cancel');
                return;
            }
            this.state = {
                ...this.state,
                Queue: { ...q, RunStatus: 'Cancelled', ControlGeneration: q.ControlGeneration + 1 },
            };
            this.callbacks.OnQueueControlAction?.('Cancel');
            this.Render();
        });
        actions.appendChild(cancelBtn);
        header.appendChild(actions);
        wrap.appendChild(header);

        // 4 KPI Cards (measured values only on live surfaces)
        const pct = q.TotalCount > 0 ? ((q.ProcessedCount / q.TotalCount) * 100).toFixed(1) : '0.0';
        const skipPct = q.ProcessedCount > 0 ? ((q.UnchangedSkippedCount / q.ProcessedCount) * 100).toFixed(1) : '0.0';
        const kpis = el('div', 'mj-rd-kpi-grid');
        const savingsSub =
            q.EstimatedSavingsLabel !== undefined
                ? (q.EstimatedSavingsLabel ?? 'Unchanged records skipped before synthesis')
                : `Saved ~$${q.EstimatedSavingsUSD.toFixed(2)} in synthesis LLM spend`;
        const workerVal = q.WorkerMetricLabel ?? `${q.ActiveWorkerCount} Workers`;
        const healthSub = q.HealthSubLabel ?? `${q.RetriedCount} errors · ${q.ReviewHoldCount} review holds`;
        const kpiDefs: Array<[string, string, string]> = [
            ['Run Progress', `${q.ProcessedCount.toLocaleString()} / ${q.TotalCount.toLocaleString()}`, q.SlotHistogram.length > 0 ? `${pct}% complete · ${q.DailySlotAverage} avg/slot` : `${pct}% complete`],
            ['SourceHash Unchanged Skips', `${q.UnchangedSkippedCount.toLocaleString()} (${skipPct}%)`, savingsSub],
            [`Run Cost Ledger (Cap: $${q.CostCapUSD.toFixed(2)})`, `$${q.SettledCostUSD.toFixed(2)}`, `Reserved: $${q.ReservedCostUSD.toFixed(2)} · Hard admission stop active`],
            ['Concurrency & Errors', workerVal, healthSub],
        ];
        for (const [label, val, sub] of kpiDefs) {
            const card = el('div', 'mj-rd-kpi-card');
            card.appendChild(el('div', 'mj-rd-kpi-label', label));
            card.appendChild(el('div', 'mj-rd-kpi-value', val));
            card.appendChild(el('div', 'mj-rd-kpi-sub', sub));
            kpis.appendChild(card);
        }
        wrap.appendChild(kpis);

        // Two-Column Spread Histogram + Multi-Group Policies
        const twoCol = el('div', 'mj-rd-two-col');

        const histCard = el('section', 'mj-rd-card');
        const hh = el('div', 'mj-rd-card-header');
        const unitLabel = q.RecordUnitLabel ?? 'records';
        const periodTotal = q.PeriodTotalCount ?? q.TotalCount;
        const histTitle = q.SlotHistogramUnavailableReason
            ? 'Evenly Spread Slot Distribution (unavailable)'
            : `Evenly Spread Slot Distribution (${periodTotal.toLocaleString()} ${unitLabel})`;
        hh.appendChild(el('h3', 'mj-rd-card-title', histTitle));
        hh.appendChild(el('span', 'mj-rd-badge mj-rd-badge-info', 'Deterministic Hash · List-Edit Stable'));
        histCard.appendChild(hh);

        const hb = el('div', 'mj-rd-card-body');
        if (q.SlotHistogramUnavailableReason) {
            hb.appendChild(
                el(
                    'p',
                    'mj-rd-histogram-error',
                    `Schedule slot histogram unavailable: ${q.SlotHistogramUnavailableReason}`,
                ),
            );
        } else if (q.SlotHistogram.length === 0) {
            hb.appendChild(
                el(
                    'p',
                    undefined,
                    `No evenly-spread schedule slot states are materialized for this process (${q.ScheduleLabel}). Spread slot histograms populate automatically for evenly-spread schedules once slots execute.`,
                ),
            );
        } else {
            const clampedActive = Math.min(Math.max(0, q.ActiveSlotIndex), q.SlotHistogram.length - 1);
            const activeCount = q.SlotHistogram[clampedActive] ?? 0;
            hb.appendChild(el('p', undefined, `Each record receives a stable slot via offset = (u × D) div 2⁶⁴. Adding or removing list members never shifts existing records. Slot ${clampedActive + 1} (green) is the active slice (${activeCount} ${unitLabel}).`));

            const histWrap = el('div', 'mj-rd-hist-wrap');
            histWrap.setAttribute('role', 'img');
            histWrap.setAttribute('aria-label', `${q.SlotHistogram.length}-slot spread schedule histogram averaging ${q.DailySlotAverage} ${unitLabel} per slot`);
            const maxBucket = Math.max(1, ...q.SlotHistogram);
            q.SlotHistogram.forEach((count, idx) => {
                const bar = el('div', idx === clampedActive ? 'mj-rd-hist-bar is-today' : 'mj-rd-hist-bar');
                bar.style.height = `${Math.max(10, Math.round((count / maxBucket) * 100))}%`;
                bar.title = `Slot ${idx + 1}: ${count} ${unitLabel}`;
                histWrap.appendChild(bar);
            });
            hb.appendChild(histWrap);

            const midIdx = Math.floor((q.SlotHistogram.length - 1) / 2);
            const axis = el('div', 'mj-rd-hist-axis');
            axis.appendChild(el('span', undefined, `Slot 1 (${q.SlotHistogram[0] ?? 0})`));
            if (q.SlotHistogram.length > 2) {
                axis.appendChild(el('span', undefined, `Slot ${midIdx + 1} (${q.SlotHistogram[midIdx] ?? 0})`));
            }
            axis.appendChild(el('span', 'mj-rd-hist-today-label', `Slot ${clampedActive + 1} · Active (${activeCount})`));
            axis.appendChild(el('span', undefined, `Slot ${q.SlotHistogram.length} (${q.SlotHistogram[q.SlotHistogram.length - 1] ?? 0})`));
            hb.appendChild(axis);
        }
        histCard.appendChild(hb);
        twoCol.appendChild(histCard);

        const polCard = el('section', 'mj-rd-card');
        const ph = el('div', 'mj-rd-card-header');
        ph.appendChild(el('h3', 'mj-rd-card-title', 'Multi-Group Schedule Policies (Core Scheduler)'));
        ph.appendChild(el('span', 'mj-rd-badge mj-rd-badge-neutral', 'Shared by Digests & Large Workloads'));
        polCard.appendChild(ph);

        const pb = el('div', 'mj-rd-card-body');
        const tw = el('div', 'mj-rd-table-wrap');
        const tbl = el('table', 'mj-rd-table');
        const th = el('thead');
        const thr = el('tr');
        for (const col of ['Segment / List', 'Cadence', 'Spread Mode', 'Cost Cap']) {
            thr.appendChild(el('th', undefined, col));
        }
        th.appendChild(thr);
        tbl.appendChild(th);

        const tb = el('tbody');
        for (const row of q.SchedulePolicies) {
            const tr = el('tr');
            const tdSeg = el('td');
            tdSeg.appendChild(el('strong', undefined, row.SegmentName));
            tdSeg.appendChild(el('br'));
            tdSeg.appendChild(el('span', 'mj-rd-mono', row.RecordCountLabel));
            tr.appendChild(tdSeg);
            tr.appendChild(el('td', undefined, row.CadenceLabel));
            const tdMode = el('td');
            tdMode.appendChild(el('span', `mj-rd-badge mj-rd-badge-${row.SpreadBadgeTone}`, row.SpreadModeLabel));
            tr.appendChild(tdMode);
            tr.appendChild(el('td', 'mj-rd-mono', row.CostCapLabel));
            tb.appendChild(tr);
        }
        tbl.appendChild(tb);
        tw.appendChild(tbl);
        pb.appendChild(tw);
        polCard.appendChild(pb);
        twoCol.appendChild(polCard);

        wrap.appendChild(twoCol);
        return wrap;
    }
}
