/**
 * StrictMode-safe React portal collector for L1 Vanilla DOM embed slot containers.
 * Mirrors `@memberjunction/display-react`'s isolated `portalHost` mount strategy so
 * L1 imperative `textContent = ''` clears never trigger React unmount `NotFoundError`.
 */

import {
    createElement,
    Fragment,
    useCallback,
    useRef,
    useState,
    type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { ArtifactEmbedSlotRequest } from '@memberjunction/artifacts-core';
import type { ArtifactEmbedDomRenderer } from '@memberjunction/artifacts-core/dom';

export interface ArtifactPortalEntry {
    readonly Id: string;
    readonly Container: HTMLElement;
    readonly Element: ReactNode;
}

export type ReactEmbedSlotRenderer = (request: ArtifactEmbedSlotRequest) => ReactNode;

export function UseArtifactEmbedPortals(renderSlot?: ReactEmbedSlotRenderer): {
    DomRenderer: ArtifactEmbedDomRenderer | undefined;
    Portals: ReactNode;
    ClearPortals: () => void;
} {
    const renderRef = useRef<ReactEmbedSlotRenderer | undefined>(renderSlot);
    renderRef.current = renderSlot;

    const [entries, setEntries] = useState<readonly ArtifactPortalEntry[]>([]);
    const counterRef = useRef(0);

    const clearPortals = useCallback(() => {
        setEntries([]);
    }, []);

    const domRenderer = useCallback<ArtifactEmbedDomRenderer>((container, request) => {
        const fn = renderRef.current;
        if (!fn) {
            return;
        }
        const id = `mj-art-portal-${++counterRef.current}`;
        const doc = container.ownerDocument;
        const portalHost = doc.createElement('div');
        portalHost.className = 'mj-react-portal-mount';
        portalHost.style.display = 'contents';
        container.textContent = '';
        container.appendChild(portalHost);

        const element = fn(request);
        setEntries((prev) => [
            ...prev.filter((e) => e.Container.isConnected && e.Container.parentElement !== container),
            { Id: id, Container: portalHost, Element: element },
        ]);

        return () => {
            setEntries((prev) => prev.filter((e) => e.Id !== id));
        };
    }, []);

    const portals =
        entries.length > 0
            ? createElement(
                Fragment,
                null,
                ...entries.map((entry) =>
                    entry.Container.isConnected ? createPortal(entry.Element, entry.Container, entry.Id) : null,
                ),
            )
            : null;

    return {
        DomRenderer: renderSlot ? domRenderer : undefined,
        Portals: portals,
        ClearPortals: clearPortals,
    };
}
