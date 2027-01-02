/**
 * Data hooks for the conversation experience. Each hook wraps a service in
 * `@/data/services/{conversations,artifacts}` (which run RunView/RunQuery over
 * the MJ Conversation and Artifact entities) and exposes a small
 * `{ data, loading, error }` state object. Every hook is gated on the MJ
 * provider's `status === 'ready'`; before that it returns `null`/idle so
 * screens can fall back to mock/placeholder content.
 */
import { useCallback, useEffect, useState } from 'react';
import { useMJ } from '@/providers/mj-provider';
import { LoadConversations, LoadConversation, type ConversationListItem, type ConversationDetailLoad } from '@/data/services/conversations';
import { LoadArtifact, LoadConversationArtifacts, type ArtifactSource, type LoadedArtifact, type ArtifactSummary } from '@/data/services/artifacts';

/** Returned state shape for {@link useConversations} (the list screen). */
export type UseConversationsState = {
    Conversations: ConversationListItem[] | null;
    Loading: boolean;
    Error: Error | null;
    Refresh: () => Promise<void>;
};

/**
 * Hook for the conversation list screen.
 *
 * Behavior:
 * - When the MJ provider is `ready`, fetches real conversations via
 *   `LoadConversations` (RunView over the Conversations entity).
 * - In any other provider state, `conversations` stays `null` so the caller
 *   can fall back to mocks — keeps the design visible before a JWT is set.
 *
 * Side effects: reads from the conversations service; auto-loads on mount and
 * whenever the provider status flips to `ready`.
 *
 * @returns {@link UseConversationsState} — the list (or `null`), `loading`,
 *   `error`, and a `refresh` handler that re-runs the fetch.
 */
export function UseConversations(): UseConversationsState {
    const { status } = useMJ();
    const [conversations, setConversations] = useState<ConversationListItem[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    const refresh = useCallback(async () => {
        if (status !== 'ready') return;
        setLoading(true);
        setError(null);
        try {
            const list = await LoadConversations();
            setConversations(list);
        } catch (e) {
            setError(e instanceof Error ? e : new Error(String(e)));
        } finally {
            setLoading(false);
        }
    }, [status]);

    useEffect(() => { void refresh(); }, [refresh]);

    return { Conversations: conversations, Loading: loading, Error: error, Refresh: refresh };
}

/** @deprecated Use {@link UseConversations}. */
export function useConversations(): UseConversationsState {
    return UseConversations();
}

/** Returned state shape for {@link useConversation} (a single thread). */
export type UseConversationState = {
    Data: ConversationDetailLoad | null;
    Loading: boolean;
    Error: Error | null;
    Refresh: () => Promise<void>;
};

/**
 * Hook for a single conversation thread plus its associated artifacts.
 * Loads via `LoadConversation` (RunView over messages/details for the given
 * conversation) once the provider is `ready` and an id is supplied.
 *
 * @param conversationId The conversation to load; when `undefined` the hook
 *   stays idle and `data` remains `null`.
 * @returns {@link UseConversationState} — the loaded detail bundle (or `null`),
 *   `loading`, `error`, and a `refresh` handler.
 */
export function UseConversation(conversationId: string | undefined): UseConversationState {
    const { status } = useMJ();
    const [data, setData] = useState<ConversationDetailLoad | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    const refresh = useCallback(async () => {
        if (status !== 'ready' || !conversationId) return;
        setLoading(true);
        setError(null);
        try {
            const result = await LoadConversation(conversationId);
            setData(result);
        } catch (e) {
            setError(e instanceof Error ? e : new Error(String(e)));
        } finally {
            setLoading(false);
        }
    }, [status, conversationId]);

    useEffect(() => { void refresh(); }, [refresh]);

    return { Data: data, Loading: loading, Error: error, Refresh: refresh };
}

/** @deprecated Use {@link UseConversation}. */
export function useConversation(conversationId: string | undefined): UseConversationState {
    return UseConversation(conversationId);
}

/**
 * Loads a single artifact (its latest version content + classification) via
 * `LoadArtifact`. Uses a cancellation flag so a late-resolving fetch can't set
 * state after the id changes or the component unmounts.
 *
 * @param artifactId The artifact to load; `undefined` keeps the hook idle.
 * @returns `{ artifact, loading, error }` — the loaded artifact (or `null`),
 *   in-flight flag, and last error. No manual refresh handler (re-fetches when
 *   `artifactId` or provider status changes).
 */
export function UseArtifact(
    artifactId: string | undefined,
    source?: ArtifactSource,
    versionId?: string | null,
) {
    const { status } = useMJ();
    const [artifact, setArtifact] = useState<LoadedArtifact | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);
    const [reloadTick, setReloadTick] = useState(0);

    const refresh = useCallback(() => {
        setReloadTick((t) => t + 1);
    }, []);

    useEffect(() => {
        if (status !== 'ready' || !artifactId) {
            setArtifact(null);
            setLoading(false);
            return;
        }
        let cancelled = false;
        setArtifact(null);
        setLoading(true);
        setError(null);
        (async () => {
            try {
                const a = await LoadArtifact(artifactId, undefined, source, versionId);
                if (!cancelled) setArtifact(a);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [status, artifactId, source, versionId, reloadTick]);

    return { artifact, loading, error, refresh };
}

/** @deprecated Use {@link UseArtifact}. */
export function useArtifact(
    artifactId: string | undefined,
    source?: ArtifactSource,
    versionId?: string | null,
) {
    return UseArtifact(artifactId, source, versionId);
}

/**
 * Loads the artifact summaries for a conversation (the artifact dock view):
 * category, preview snippet, and best-effort agent attribution, via
 * `LoadConversationArtifacts`. Guarded by a cancellation flag.
 *
 * @param conversationId The conversation whose artifacts to summarize;
 *   `undefined` keeps the hook idle.
 * @returns `{ artifacts, loading, error }` — the {@link ArtifactSummary}[]
 *   (or `null`), in-flight flag, and last error.
 */
export function UseConversationArtifacts(conversationId: string | undefined) {
    const { status } = useMJ();
    const [artifacts, setArtifacts] = useState<ArtifactSummary[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        if (status !== 'ready' || !conversationId) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        (async () => {
            try {
                const list = await LoadConversationArtifacts(conversationId);
                if (!cancelled) setArtifacts(list);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [status, conversationId]);

    return { artifacts, loading, error };
}

/** @deprecated Use {@link UseConversationArtifacts}. */
export function useConversationArtifacts(conversationId: string | undefined) {
    return UseConversationArtifacts(conversationId);
}
