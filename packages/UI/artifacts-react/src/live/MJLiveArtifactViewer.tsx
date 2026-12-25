/**
 * L3R Live MemberJunction Artifact Viewer (`<MJLiveArtifactViewer />`).
 *
 * Connects `@memberjunction/artifacts-runtime` (`MJArtifactSessionController` + `HydrateArtifactEmbedSlot`)
 * to L1R `<MJDocViewer />`, `<MJSheetViewer />`, `<MJSlideDeckViewer />`, `<MJWhiteboard />`,
 * `<MJArtifactDiffViewer />`, and `@memberjunction/display-react` `<DataGrid />` so any live
 * MJAPI Doc, Sheet, Slide Deck, or Whiteboard renders natively in React with live `:::mj-block`
 * View/Query hydration, Version switcher, Version Diff, and Brand Kit theming!
 */

import {
    useCallback,
    useEffect,
    useMemo,
    useSyncExternalStore,
    type CSSProperties,
} from 'react';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    ArtifactBrandKitTokens,
    ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import {
    MJArtifactSessionController,
    type HydratedEmbedResult,
} from '@memberjunction/artifacts-runtime';
import { DataGrid } from '@memberjunction/display-react';
import { MJArtifactDiffViewer } from '../components/MJArtifactDiffViewer.js';
import { MJDocViewer } from '../components/MJDocViewer.js';
import { MJHtmlEditor } from '../components/MJHtmlEditor.js';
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

    if (Request.Mode === 'Frozen' && Request.FrozenSnapshot?.Rows && Request.FrozenSnapshot.Rows.length > 0) {
        return (
            <div className="mj-live-embed-grid">
                <p className="mj-art-embed-meta">
                    Frozen snapshot ({Request.FrozenSnapshot.Rows.length} rows)
                </p>
            </div>
        );
    }

    if (!CachedResult) {
        return <div className="mj-art-embed-placeholder">Hydrating live MJ {Request.Kind}…</div>;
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
 * version diff, Brand Kit theme resolution, and live `:::mj-block` hydration.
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

    const session = useMemo(
        () => new MJArtifactSessionController(Provider, ContextUser),
        [Provider, ContextUser],
    );

    useEffect(() => {
        void session.LoadArtifact(ArtifactID, VersionNumber);
        return () => {
            session.Destroy();
        };
    }, [session, ArtifactID, VersionNumber]);

    useEffect(() => {
        session.SetBrandKitOverride(BrandKitOverride ?? null);
    }, [session, BrandKitOverride]);

    const snapshot = useSyncExternalStore(
        useCallback((listener) => session.Subscribe(listener), [session]),
        () => session.GetSnapshot(),
        () => session.GetSnapshot(),
    );

    const renderEmbedSlot = useCallback(
        (request: ArtifactEmbedSlotRequest) => (
            <LiveEmbedSlotHost
                Session={session}
                Request={request}
                CachedResult={snapshot.HydratedEmbeds.get(request.BlockID)}
            />
        ),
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
            {snapshot.Status === 'loading' ? (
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
                            {snapshot.Loaded.Versions.length > 0 ? (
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

                            {snapshot.Loaded.Versions.length > 1 ? (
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
                                AriaLabel={snapshot.Loaded.Artifact.Name}
                            />
                        ) : snapshot.Loaded.Artifact.Modality === 'html' ? (
                            <MJHtmlEditor
                                Html={snapshot.ActiveVersion.Content}
                                ReadOnly
                                AriaLabel={snapshot.Loaded.Artifact.Name}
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
