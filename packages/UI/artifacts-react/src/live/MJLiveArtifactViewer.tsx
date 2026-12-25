/**
 * L3R Live MemberJunction Artifact Viewer (`<MJLiveArtifactViewer />`).
 *
 * Connects `@memberjunction/artifacts-runtime` (`MJArtifactSessionController` + `HydrateArtifactEmbedSlot`)
 * to L1R `<MJDocViewer />`, `<MJSheetViewer />`, `<MJSlideDeckViewer />`, `<MJWhiteboard />`,
 * `<MJArtifactDiffViewer />`, sandboxed HTML iframe preview, and `@memberjunction/display-react`
 * `<DataGrid />` so any live MJAPI Doc, Sheet, Slide Deck, HTML artifact, or Whiteboard renders
 * natively in React with live `:::mj-block` View/Query hydration, Version switcher, Version Diff,
 * and Brand Kit theming!
 */

import {
    useCallback,
    useEffect,
    useState,
    useSyncExternalStore,
    type CSSProperties,
} from 'react';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    SanitizeMediaUrl,
    type ArtifactBrandKitTokens,
    type ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import {
    BuildSandboxedHtmlDocument,
    SanitizeHtmlForSandboxedFrame,
} from '@memberjunction/artifacts-core/dom';
import {
    ComputeEmbedCacheKey,
    MJArtifactSessionController,
    type ArtifactSessionSnapshot,
    type HydratedEmbedResult,
} from '@memberjunction/artifacts-runtime';
import { DataGrid } from '@memberjunction/display-react';
import { MJArtifactDiffViewer } from '../components/MJArtifactDiffViewer.js';
import { MJDocViewer } from '../components/MJDocViewer.js';
import { MJSheetViewer } from '../components/MJSheetViewer.js';
import { MJSlideDeckViewer } from '../components/MJSlideDeckViewer.js';
import { MJWhiteboard } from '../components/MJWhiteboard.js';

export interface MJLiveArtifactViewerProps {
    Provider: IMetadataProvider;
    ArtifactID: string;
    VersionNumber?: number;
    ContextUser?: UserInfo;
    BrandKitOverride?: ArtifactBrandKitTokens | null;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    OnEmbedOpenRequested?: (request: ArtifactEmbedSlotRequest) => void;
}

const IDLE_SNAPSHOT: ArtifactSessionSnapshot = {
    Status: 'loading',
    Loaded: null,
    ActiveVersion: null,
    CompareVersion: null,
    DiffMode: false,
    BrandKitOverride: null,
    ErrorMessage: null,
    HydratedEmbeds: new Map(),
};

const NOOP_UNSUB = () => undefined;

interface LiveEmbedHostProps {
    Session: MJArtifactSessionController;
    Request: ArtifactEmbedSlotRequest;
    CachedResult?: HydratedEmbedResult;
}

function LiveEmbedSlotHost(props: LiveEmbedHostProps) {
    const { Session, Request, CachedResult } = props;

    useEffect(() => {
        if (!CachedResult && Request.Mode !== 'Frozen') {
            void Session.HydrateEmbed(Request);
        }
    }, [Session, Request, CachedResult]);

    // Frozen embeds render immediately from FrozenSnapshot (never stuck on "Hydrating...", M26)
    if (Request.Mode === 'Frozen') {
        const snap = Request.FrozenSnapshot;
        const safeImg = SanitizeMediaUrl(snap?.ImageDataUri);
        if (safeImg) {
            return (
                <div className="mj-live-embed-grid">
                    <img src={safeImg} alt={Request.Title || 'Frozen visual snapshot'} className="mj-art-embed-image" />
                </div>
            );
        }
        const rows = snap?.Rows ?? [];
        if (rows.length > 0) {
            const cols =
                snap?.Columns && snap.Columns.length > 0
                    ? snap.Columns
                    : Object.keys(rows[0]).map((k) => ({ Name: k, DisplayName: k }));
            return (
                <div className="mj-live-embed-grid">
                    <div className="mj-art-table-scroll">
                        <table className="mj-art-embed-table">
                            <thead>
                                <tr>
                                    {cols.map((c) => (
                                        <th key={c.Name} scope="col">{c.DisplayName || c.Name}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row, idx) => (
                                    <tr key={idx}>
                                        {cols.map((c) => {
                                            const val = row[c.Name];
                                            return (
                                                <td key={c.Name}>
                                                    {val === null || val === undefined
                                                        ? ''
                                                        : typeof val === 'object'
                                                          ? JSON.stringify(val)
                                                          : String(val)}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            );
        }
        return (
            <div className="mj-art-embed-empty" role="status">
                {snap?.SummaryText || 'Frozen snapshot (0 rows)'}
            </div>
        );
    }

    if (!CachedResult) {
        return (
            <div className="mj-art-embed-placeholder" role="status" aria-live="polite">
                Hydrating live MJ {Request.Kind}…
            </div>
        );
    }

    if (CachedResult.Kind === 'error') {
        return (
            <div className="mj-live-artifact-status mj-live-artifact-status--error" role="alert">
                {CachedResult.ErrorMessage}
            </div>
        );
    }

    if (CachedResult.Kind === 'artifact') {
        const child = CachedResult.Artifact;
        const childContent = child.ActiveVersion?.Content ?? '';
        if (child.Artifact.Modality === 'whiteboard') {
            return <MJWhiteboard InitialJson={childContent} ReadOnly AriaLabel={child.Artifact.Name} />;
        }
        if (child.Artifact.Modality === 'sheet') {
            return <MJSheetViewer Content={childContent} Title={child.Artifact.Name} ReadOnly />;
        }
        if (child.Artifact.Modality === 'slide-deck') {
            return (
                <MJSlideDeckViewer
                    Content={childContent}
                    Title={child.Artifact.Name}
                    BrandKit={child.BrandKit}
                    ShowFilmstrip={false}
                />
            );
        }
        return <MJDocViewer Markdown={childContent} Title={child.Artifact.Name} ShowOutline={false} />;
    }

    return (
        <div className="mj-live-embed-grid" data-mj-ui-layer="L3R" data-mj-ui-name="LiveEmbedDataGrid">
            <DataGrid
                Data={CachedResult.Rows}
                Schema={CachedResult.Schema}
                AriaLabel={CachedResult.Title}
            />
        </div>
    );
}

/**
 * L3R React surface rendering any live `MJ: Artifacts` record from MJAPI with version history,
 * version diff, Brand Kit theme resolution, sandboxed HTML preview, and live `:::mj-block` hydration.
 */
export function MJLiveArtifactViewer(props: MJLiveArtifactViewerProps) {
    const {
        Provider,
        ArtifactID,
        VersionNumber,
        ContextUser,
        BrandKitOverride,
        ClassName,
        Style,
        TestId,
        OnEmbedOpenRequested,
    } = props;

    // Session lifecycle strictly scoped to [Provider, ContextUser] so React StrictMode remounts
    // and ArtifactID/VersionNumber switches never touch a permanently destroyed session (C1).
    const [session, setSession] = useState<MJArtifactSessionController | null>(null);

    useEffect(() => {
        const controller = new MJArtifactSessionController(Provider, ContextUser);
        setSession(controller);
        return () => {
            controller.Destroy();
        };
    }, [Provider, ContextUser]);

    useEffect(() => {
        if (!session) return;
        void session.LoadArtifact(ArtifactID, VersionNumber);
    }, [session, ArtifactID, VersionNumber]);

    useEffect(() => {
        if (!session) return;
        session.SetBrandKitOverride(BrandKitOverride ?? null);
    }, [session, BrandKitOverride]);

    const subscribe = useCallback(
        (listener: () => void) => (session ? session.Subscribe(listener) : NOOP_UNSUB),
        [session],
    );
    const getSnapshot = useCallback(
        () => (session ? session.GetSnapshot() : IDLE_SNAPSHOT),
        [session],
    );

    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    const renderEmbedSlot = useCallback(
        (request: ArtifactEmbedSlotRequest) => {
            if (!session) {
                return (
                    <div className="mj-art-embed-placeholder" role="status">
                        Initializing live MJ {request.Kind}…
                    </div>
                );
            }
            const cacheKey = ComputeEmbedCacheKey(request);
            return (
                <LiveEmbedSlotHost
                    Session={session}
                    Request={request}
                    CachedResult={snapshot.HydratedEmbeds.get(cacheKey)}
                />
            );
        },
        [session, snapshot.HydratedEmbeds],
    );

    const effectiveBrandKit = snapshot.BrandKitOverride ?? snapshot.Loaded?.BrandKit ?? null;

    return (
        <div
            data-mj-ui-layer="L3R"
            data-mj-ui-name="MJLiveArtifactViewer"
            data-testid={TestId ?? 'mj-live-artifact-viewer'}
            className={ClassName ? `mj-live-artifact ${ClassName}` : 'mj-live-artifact'}
            style={Style}
        >
            {snapshot.Status === 'idle' || snapshot.Status === 'loading' ? (
                <div className="mj-live-artifact-status" role="status" aria-live="polite">
                    Loading live MJ Artifact…
                </div>
            ) : snapshot.Status === 'error' ? (
                <div className="mj-live-artifact-status mj-live-artifact-status--error" role="alert">
                    {snapshot.ErrorMessage ?? 'Failed to load artifact.'}
                </div>
            ) : snapshot.Loaded && snapshot.ActiveVersion ? (
                <>
                    <div className="mj-live-artifact-bar">
                        <div className="mj-live-artifact-meta">
                            <h2 className="mj-live-artifact-title">{snapshot.Loaded.Artifact.Name}</h2>
                            <span className="mj-art-badge">{snapshot.Loaded.Artifact.TypeName}</span>
                            {effectiveBrandKit?.BrandName ? (
                                <span className="mj-art-badge mj-art-badge--brand">
                                    Brand: {effectiveBrandKit.BrandName}
                                </span>
                            ) : null}
                        </div>

                        <div className="mj-live-artifact-controls">
                            {snapshot.Loaded.Versions.length > 0 && session ? (
                                <label>
                                    <span className="mj-art-sheet-meta">Version </span>
                                    <select
                                        className="mj-live-artifact-select"
                                        aria-label="Artifact version"
                                        value={snapshot.ActiveVersion.VersionNumber}
                                        onChange={(e) => session.SelectVersion(Number(e.target.value))}
                                    >
                                        {snapshot.Loaded.Versions.map((v) => (
                                            <option key={v.ID} value={v.VersionNumber}>
                                                v{v.VersionNumber}{v.Name ? ` · ${v.Name}` : ''}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            ) : null}

                            {snapshot.Loaded.Versions.length > 1 && session ? (
                                <button
                                    type="button"
                                    className={`mj-art-btn mj-art-btn--sm${snapshot.DiffMode ? ' mj-art-btn--primary' : ''}`}
                                    aria-pressed={snapshot.DiffMode}
                                    onClick={() => session.SetDiffMode(!snapshot.DiffMode)}
                                >
                                    {snapshot.DiffMode ? 'Exit Diff' : 'Compare Versions'}
                                </button>
                            ) : null}
                        </div>
                    </div>

                    <div className="mj-live-artifact-stage">
                        {snapshot.DiffMode && snapshot.CompareVersion ? (
                            <MJArtifactDiffViewer
                                BaseContent={snapshot.CompareVersion.Content}
                                TargetContent={snapshot.ActiveVersion.Content}
                                BaseLabel={`v${snapshot.CompareVersion.VersionNumber}`}
                                TargetLabel={`v${snapshot.ActiveVersion.VersionNumber}`}
                                DomainKind={
                                    snapshot.Loaded.Artifact.Modality === 'sheet'
                                        ? 'sheet'
                                        : snapshot.Loaded.Artifact.Modality === 'slide-deck'
                                          ? 'slide-deck'
                                          : 'doc'
                                }
                            />
                        ) : snapshot.Loaded.Artifact.Modality === 'slide-deck' ? (
                            <MJSlideDeckViewer
                                Content={snapshot.ActiveVersion.Content}
                                Title={snapshot.Loaded.Artifact.Name}
                                BrandKit={effectiveBrandKit}
                                RenderEmbedSlot={renderEmbedSlot}
                                OnEmbedOpenRequested={(ev) => OnEmbedOpenRequested?.(ev.Request)}
                            />
                        ) : snapshot.Loaded.Artifact.Modality === 'sheet' ? (
                            <MJSheetViewer
                                Content={snapshot.ActiveVersion.Content}
                                Title={snapshot.Loaded.Artifact.Name}
                                RenderEmbedSlot={renderEmbedSlot}
                                OnEmbedOpenRequested={(ev) => OnEmbedOpenRequested?.(ev.Request)}
                            />
                        ) : snapshot.Loaded.Artifact.Modality === 'whiteboard' ? (
                            <MJWhiteboard
                                InitialJson={snapshot.ActiveVersion.Content}
                                ReadOnly
                                AriaLabel={snapshot.Loaded.Artifact.Name}
                            />
                        ) : snapshot.Loaded.Artifact.Modality === 'html' ? (
                            <iframe
                                className="mj-live-html-sandbox"
                                title={snapshot.Loaded.Artifact.Name}
                                sandbox=""
                                srcDoc={BuildSandboxedHtmlDocument({
                                    Title: snapshot.Loaded.Artifact.Name,
                                    BodyHtml: SanitizeHtmlForSandboxedFrame(snapshot.ActiveVersion.Content),
                                })}
                            />
                        ) : (
                            <MJDocViewer
                                Markdown={snapshot.ActiveVersion.Content}
                                Title={snapshot.Loaded.Artifact.Name}
                                BrandKit={effectiveBrandKit}
                                RenderEmbedSlot={renderEmbedSlot}
                                OnEmbedOpenRequested={(ev) => OnEmbedOpenRequested?.(ev.Request)}
                            />
                        )}
                    </div>
                </>
            ) : null}
        </div>
    );
}
