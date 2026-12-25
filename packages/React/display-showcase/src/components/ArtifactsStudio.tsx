/**
 * L5R Docs / Sheets / Slides / Whiteboard / HTML Editor / Diff Studio inside
 * `@memberjunction/react-display-showcase`.
 *
 * Lets developers browse & open live `MJ: Artifacts` directly from a connected MJAPI server
 * (via `@memberjunction/artifacts-runtime` + `<MJLiveArtifactViewer />`) OR interactively
 * exercise all six L1R `@memberjunction/artifacts-react` surfaces offline/instantly!
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
    ListLiveArtifacts,
    type ArtifactRenderModality,
    type LiveArtifactSummary,
} from '@memberjunction/artifacts-runtime';
import {
    MJArtifactDiffViewer,
    MJDocViewer,
    MJHtmlEditor,
    MJSheetViewer,
    MJSlideDeckViewer,
    MJWhiteboard,
    type MJWhiteboardHandle,
} from '@memberjunction/artifacts-react';
import { MJLiveArtifactViewer } from '@memberjunction/artifacts-react/live';
import {
    ICF_SHOWCASE_BRAND_KIT,
    SAMPLE_DIFF_BASE,
    SAMPLE_DIFF_TARGET,
    SAMPLE_HTML_EDITOR_CONTENT,
    SAMPLE_ICF_RESEARCH_DOC,
    SAMPLE_ICF_SLIDE_DECK,
    SAMPLE_ICF_WORKBOOK,
} from '../lib/artifacts-presets.js';

export type StudioPresetKind = 'doc' | 'slide-deck' | 'sheet' | 'whiteboard' | 'html-editor' | 'diff';

export interface ArtifactsStudioProps {
    Provider: GraphQLDataProvider | null;
    IsConnected: boolean;
}

const PRESET_ITEMS: ReadonlyArray<{ Key: StudioPresetKind; Label: string; Layer: string }> = [
    { Key: 'doc', Label: 'ICF Research Doc', Layer: 'L1R · MJDocViewer' },
    { Key: 'slide-deck', Label: 'ICF Executive Deck', Layer: 'L1R · MJSlideDeckViewer' },
    { Key: 'sheet', Label: 'ICF Financial Model', Layer: 'L1R · MJSheetViewer' },
    { Key: 'whiteboard', Label: 'Architecture Whiteboard', Layer: 'L1R · MJWhiteboard' },
    { Key: 'html-editor', Label: 'Rich HTML Editor', Layer: 'L1R · MJHtmlEditor' },
    { Key: 'diff', Label: 'Version Diff Compare', Layer: 'L1R · MJArtifactDiffViewer' },
];

const INITIAL_WHITEBOARD_SEED = JSON.stringify({
    version: 2,
    activePageId: 'page-1',
    pages: [
        {
            id: 'page-1',
            name: 'L0→L5 Push-Down',
            items: [
                {
                    ID: 'shape-l0',
                    Kind: 'shape',
                    Shape: 'rect',
                    X: 60,
                    Y: 70,
                    W: 210,
                    H: 88,
                    Label: 'L0 Pure TS Core',
                    Sub: 'Zero Angular · Zero React',
                    Author: 'agent',
                    Z: 1,
                },
                {
                    ID: 'shape-l1',
                    Kind: 'shape',
                    Shape: 'rect',
                    X: 340,
                    Y: 70,
                    W: 210,
                    H: 88,
                    Label: 'L1 Vanilla DOM',
                    Sub: 'Docs · Sheets · Slides · WB',
                    Author: 'agent',
                    Z: 2,
                },
                {
                    ID: 'sticky-react',
                    Kind: 'sticky',
                    X: 620,
                    Y: 64,
                    W: 200,
                    Text: 'React 19 L1R / L3R\nLive MJAPI Artifacts!',
                    Tint: 'amber',
                    Author: 'user',
                    Z: 3,
                },
                {
                    ID: 'conn-1',
                    Kind: 'connector',
                    FromItemID: 'shape-l0',
                    ToItemID: 'shape-l1',
                    Author: 'agent',
                    Z: 4,
                },
                {
                    ID: 'conn-2',
                    Kind: 'connector',
                    FromItemID: 'shape-l1',
                    ToItemID: 'sticky-react',
                    Author: 'agent',
                    Z: 5,
                },
            ],
        },
    ],
});

/** Interactive Wave 4A Studio proving Docs, Sheets, Slides, HTML Editor & Whiteboard in React. */
export function ArtifactsStudio(props: ArtifactsStudioProps) {
    const { Provider, IsConnected } = props;

    const [activePreset, setActivePreset] = useState<StudioPresetKind>('doc');
    const [selectedLiveArtifactId, setSelectedLiveArtifactId] = useState<string | null>(null);
    const [liveArtifacts, setLiveArtifacts] = useState<LiveArtifactSummary[]>([]);
    const [liveLoading, setLiveLoading] = useState(false);
    const [liveError, setLiveError] = useState<string | null>(null);
    const [searchText, setSearchText] = useState('');
    const [modalityFilter, setModalityFilter] = useState<ArtifactRenderModality | 'all'>('all');
    const [editorHtml, setEditorHtml] = useState(SAMPLE_HTML_EDITOR_CONTENT);
    const [agentNoteCount, setAgentNoteCount] = useState(0);

    const whiteboardRef = useRef<MJWhiteboardHandle | null>(null);
    const catalogEpochRef = useRef(0);

    const loadLiveCatalog = useCallback(async (queryText: string, filterModality: ArtifactRenderModality | 'all') => {
        const epoch = ++catalogEpochRef.current;
        if (!Provider || !IsConnected) {
            setLiveArtifacts([]);
            setLiveLoading(false);
            return;
        }
        setLiveLoading(true);
        setLiveError(null);
        try {
            const list = await ListLiveArtifacts(Provider, {
                SearchText: queryText,
                ModalityFilter: filterModality,
                MaxRows: 100,
            });
            if (epoch !== catalogEpochRef.current) {
                return;
            }
            setLiveArtifacts(list);
        } catch (error) {
            if (epoch !== catalogEpochRef.current) {
                return;
            }
            setLiveError(error instanceof Error ? error.message : String(error));
            setLiveArtifacts([]);
        } finally {
            if (epoch === catalogEpochRef.current) {
                setLiveLoading(false);
            }
        }
    }, [Provider, IsConnected]);

    // Debounce search text changes (250ms) and discard stale out-of-order responses via epoch guard (M27)
    useEffect(() => {
        const delayMs = searchText.trim().length > 0 ? 250 : 0;
        const timer = window.setTimeout(() => {
            void loadLiveCatalog(searchText, modalityFilter);
        }, delayMs);
        return () => {
            window.clearTimeout(timer);
        };
    }, [loadLiveCatalog, searchText, modalityFilter]);

    const filteredLive = useMemo(() => {
        const q = searchText.trim().toLowerCase();
        if (!q) return liveArtifacts;
        return liveArtifacts.filter(
            (item) =>
                item.Name.toLowerCase().includes(q) ||
                item.TypeName.toLowerCase().includes(q) ||
                item.Description.toLowerCase().includes(q),
        );
    }, [liveArtifacts, searchText]);

    const handleAddAgentSticky = () => {
        const nextNum = agentNoteCount + 1;
        setAgentNoteCount(nextNum);
        whiteboardRef.current?.ApplyAgentTool('Whiteboard_AddNote', {
            text: `AI Co-Author Insight #${nextNum}\nAdded via L0 ApplyWhiteboardAgentTool()`,
            x: 110 + (nextNum % 4) * 190,
            y: 220 + Math.floor((nextNum - 1) / 4) * 110,
        });
    };

    return (
        <div
            className="showcase-workspace showcase-artifacts-studio"
            data-mj-ui-layer="L5R"
            data-mj-ui-name="ArtifactsStudio"
            data-testid="artifacts-studio"
        >
            <aside className="showcase-sidebar" aria-label="Artifacts browser and presets">
                <div className="showcase-sidebar-header">
                    <span className="showcase-label">Interactive L1R Presets</span>
                    <div className="showcase-preset-list" role="group" aria-label="Interactive artifact presets">
                        {PRESET_ITEMS.map((item) => {
                            const selected = selectedLiveArtifactId === null && activePreset === item.Key;
                            return (
                                <button
                                    key={item.Key}
                                    type="button"
                                    className="showcase-source-item"
                                    aria-pressed={selected}
                                    data-testid={`studio-preset-${item.Key}`}
                                    onClick={() => {
                                        setSelectedLiveArtifactId(null);
                                        setActivePreset(item.Key);
                                    }}
                                >
                                    <span className="showcase-source-item-title">{item.Label}</span>
                                    <span className="showcase-source-item-meta">{item.Layer}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="showcase-sidebar-header">
                    <div className="showcase-prop-row">
                        <span className="showcase-label">Live MJAPI Artifacts ({filteredLive.length})</span>
                        {IsConnected ? (
                            <button
                                type="button"
                                className="showcase-btn showcase-btn-sm"
                                onClick={() => void loadLiveCatalog(searchText, modalityFilter)}
                                disabled={liveLoading}
                            >
                                Refresh
                            </button>
                        ) : null}
                    </div>
                    <input
                        className="showcase-input"
                        type="search"
                        value={searchText}
                        onChange={(e) => setSearchText(e.target.value)}
                        placeholder="Search live artifacts (e.g. ICF)..."
                        aria-label="Search live MJAPI artifacts"
                        data-testid="artifacts-search-input"
                    />
                    <select
                        className="showcase-select"
                        aria-label="Filter artifact modality"
                        value={modalityFilter}
                        onChange={(e) => setModalityFilter(e.target.value as ArtifactRenderModality | 'all')}
                    >
                        <option value="all">All Types</option>
                        <option value="doc">Docs</option>
                        <option value="slide-deck">Slide Decks</option>
                        <option value="sheet">Spreadsheets</option>
                        <option value="whiteboard">Whiteboards</option>
                    </select>
                </div>

                <div className="showcase-source-list" data-testid="live-artifacts-list">
                    {!IsConnected ? (
                        <p className="showcase-prop-desc">
                            Connect to MJAPI above to load live Docs, Slide Decks, Sheets, and Whiteboards from your database.
                        </p>
                    ) : liveLoading ? (
                        <p className="showcase-prop-desc">Loading live MJ: Artifacts…</p>
                    ) : liveError ? (
                        <p className="showcase-prop-desc">{liveError}</p>
                    ) : filteredLive.length === 0 ? (
                        <p className="showcase-prop-desc">No matching artifacts found in MJAPI.</p>
                    ) : (
                        filteredLive.map((artifact) => {
                            const selected = selectedLiveArtifactId === artifact.ID;
                            return (
                                <button
                                    key={artifact.ID}
                                    type="button"
                                    className="showcase-source-item"
                                    aria-pressed={selected}
                                    data-testid={`live-artifact-${artifact.ID}`}
                                    onClick={() => setSelectedLiveArtifactId(artifact.ID)}
                                >
                                    <span className="showcase-source-item-title">{artifact.Name}</span>
                                    <span className="showcase-source-item-meta">
                                        {artifact.TypeName} · {artifact.Modality}
                                    </span>
                                </button>
                            );
                        })
                    )}
                </div>
            </aside>

            <main id="showcase-main" className="showcase-main showcase-artifacts-main">
                <div className="showcase-stage showcase-artifacts-stage">
                    {selectedLiveArtifactId && Provider ? (
                        <MJLiveArtifactViewer
                            Provider={Provider}
                            ArtifactID={selectedLiveArtifactId}
                        />
                    ) : activePreset === 'doc' ? (
                        <MJDocViewer
                            Title="ICF Digital Modernization & AI Research Brief"
                            Markdown={SAMPLE_ICF_RESEARCH_DOC}
                            BrandKit={ICF_SHOWCASE_BRAND_KIT}
                        />
                    ) : activePreset === 'slide-deck' ? (
                        <MJSlideDeckViewer
                            Title={SAMPLE_ICF_SLIDE_DECK.Title}
                            Content={SAMPLE_ICF_SLIDE_DECK}
                            BrandKit={ICF_SHOWCASE_BRAND_KIT}
                        />
                    ) : activePreset === 'sheet' ? (
                        <MJSheetViewer
                            Title={SAMPLE_ICF_WORKBOOK.Title}
                            Content={SAMPLE_ICF_WORKBOOK}
                        />
                    ) : activePreset === 'whiteboard' ? (
                        <div className="showcase-wb-wrap">
                            <div className="showcase-stage-summary">
                                <span>
                                    <strong>Dual-Authorship Whiteboard:</strong> Draw directly or invoke programmatic AI tools via L0 <code>WhiteboardState</code>.
                                </span>
                                <button
                                    type="button"
                                    className="showcase-btn showcase-btn-sm"
                                    data-variant="primary"
                                    data-testid="studio-wb-add-agent-note"
                                    onClick={handleAddAgentSticky}
                                >
                                    + AI Agent Sticky
                                </button>
                            </div>
                            <MJWhiteboard
                                ref={whiteboardRef}
                                InitialJson={INITIAL_WHITEBOARD_SEED}
                                AriaLabel="MemberJunction L0-L5 Architecture Whiteboard"
                            />
                        </div>
                    ) : activePreset === 'html-editor' ? (
                        <div className="showcase-he-wrap">
                            <MJHtmlEditor
                                Html={editorHtml}
                                Placeholder="Write rich HTML content…"
                                AriaLabel="Wave 4A React HTML Editor"
                                MinHeight="14rem"
                                OnContentChange={(ev) => setEditorHtml(ev.Html)}
                            />
                            <details className="showcase-he-preview">
                                <summary>Serialized Clean HTML Output ({editorHtml.length} chars)</summary>
                                <pre>{editorHtml}</pre>
                            </details>
                        </div>
                    ) : (
                        <MJArtifactDiffViewer
                            BaseContent={SAMPLE_DIFF_BASE}
                            TargetContent={SAMPLE_DIFF_TARGET}
                            BaseLabel="v1 (Pre-Wave 4A)"
                            TargetLabel="v2 (L0→L5 Push-Down)"
                            DomainKind="doc"
                            ViewMode="split"
                        />
                    )}
                </div>
            </main>
        </div>
    );
}
