import { useLocalSearchParams } from 'expo-router';
import type { ArtifactSource } from '@/data/services/artifacts';
import { MobileArtifactViewer } from '@/artifacts/MobileArtifactViewer';
import { NavigateBackOrFallback } from '@/navigation/chrome-layout';

/**
 * Single-artifact detail screen (`/artifact/[id]`).
 *
 * Delegates to {@link MobileArtifactViewer} so deep links, Artifacts tab rows,
 * conversation dock rows, and in-chat sheet modals share the exact same viewer
 * (version switcher, User View live rendering + Open in Data Explorer, rich Markdown,
 * syntax-highlighted JSON/Code/SQL with Copy, sandboxed HTML/SVG WebView, Chart, and
 * Interactive Components).
 */
export default function ArtifactDetailScreen() {
    const { id, source, versionId } = useLocalSearchParams<{
        id: string;
        source?: string;
        versionId?: string;
    }>();
    const artifactSource: ArtifactSource | undefined =
        source === 'artifact' || source === 'conversation-artifact' ? source : undefined;

    return (
        <MobileArtifactViewer
            ArtifactID={id}
            Source={artifactSource}
            VersionID={versionId ?? null}
            OnClose={() => NavigateBackOrFallback()}
            CloseStyle="back"
            ShowBottomBar
            BottomBarBackLabel={artifactSource === 'artifact' ? 'Back to artifacts' : 'Back to conversation'}
        />
    );
}
