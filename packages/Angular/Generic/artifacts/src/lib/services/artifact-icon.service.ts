import { Injectable } from '@angular/core';
import { IMetadataProvider } from '@memberjunction/core';
import { ArtifactMetadataEngine } from '@memberjunction/core-entities';
import { MJConversationArtifactEntity, MJArtifactEntity } from '@memberjunction/core-entities';

/**
 * Service for determining which icon to display for artifacts.
 * Implements a three-tier fallback strategy:
 * 1. Plugin-provided icon (from artifact viewer plugin metadata)
 * 2. Database metadata icon (from ArtifactType.Icon field)
 * 3. Hardcoded type-based mapping (legacy fallback)
 */
@Injectable({
    providedIn: 'root'
})
export class ArtifactIconService {
    /**
     * Gets the appropriate Font Awesome icon class for an artifact.
     * @param artifact The artifact to get an icon for (MJConversationArtifactEntity or MJArtifactEntity)
     * @param pluginIcon Optional icon provided by a viewer plugin (highest priority)
     * @param provider Optional scoped metadata provider
     * @returns Font Awesome icon class (e.g., 'fa-file-code', 'fa-chart-line')
     */
    public GetArtifactIcon(
        artifact: MJConversationArtifactEntity | MJArtifactEntity,
        pluginIcon?: string,
        provider?: IMetadataProvider | null,
    ): string {
        if (!artifact) {
            return 'fa-file';
        }

        // Priority 1: Plugin-provided icon
        if (pluginIcon) {
            return pluginIcon;
        }

        // Priority 2: Database metadata icon
        const metadataIcon = this.getMetadataIcon(artifact, provider);
        if (metadataIcon) {
            return metadataIcon;
        }

        // Priority 3: Hardcoded type-based fallback
        return this.getHardcodedIcon(artifact);
    }

    /** @deprecated Use {@link GetArtifactIcon}. */
    public getArtifactIcon(
        artifact: MJConversationArtifactEntity | MJArtifactEntity,
        pluginIcon?: string,
        provider?: IMetadataProvider | null,
    ): string {
        return this.GetArtifactIcon(artifact, pluginIcon, provider);
    }

    /**
     * Maps Font Awesome Pro-only or non-existent icon names that may be stored
     * in older `MJ: Artifact Types` database rows to Font Awesome 6 Free equivalents.
     */
    private static readonly NON_FREE_ICON_FALLBACKS: Readonly<Record<string, string>> = {
        'fa-brackets-curly': 'fa-solid fa-file-code',
        'fa-chart-mixed': 'fa-solid fa-chart-line',
        'fa-file-spreadsheet': 'fa-solid fa-file-excel',
        'fa-ts': 'fa-solid fa-file-code',
    };

    private static readonly FA_STYLE_PREFIXES = new Set<string>([
        'fa-solid',
        'fas',
        'fa-regular',
        'far',
        'fa-brands',
        'fab',
        'fa-light',
        'fal',
        'fa-thin',
        'fat',
        'fa-duotone',
        'fad',
        'fa-sharp',
    ]);

    /**
     * Attempts to retrieve icon from artifact type metadata.
     */
    private getMetadataIcon(
        artifact: MJConversationArtifactEntity | MJArtifactEntity,
        provider?: IMetadataProvider | null,
    ): string | null {
        try {
            // MJConversationArtifactEntity has ArtifactType field, MJArtifactEntity has Type field
            const typeName = 'ArtifactType' in artifact ? artifact.ArtifactType : artifact.Type;
            const engine = provider
                ? (ArtifactMetadataEngine.GetProviderInstance(provider, ArtifactMetadataEngine) as ArtifactMetadataEngine)
                : ArtifactMetadataEngine.Instance;
            const artifactType = engine.FindArtifactType(typeName ?? '');
            if (artifactType?.Icon) {
                return this.NormalizeMetadataIcon(artifactType.Icon);
            }
        } catch (error) {
            console.warn('Failed to load artifact type metadata for icon:', error);
        }
        return null;
    }

    /**
     * Replaces known Font Awesome Pro-only / invalid icon tokens with Font Awesome Free icons
     * so artifacts always display a visible glyph even before metadata is re-synced to the DB.
     */
    public NormalizeMetadataIcon(icon: string): string {
        let resolved = icon.trim();
        for (const [nonFreeToken, replacement] of Object.entries(ArtifactIconService.NON_FREE_ICON_FALLBACKS)) {
            if (resolved === nonFreeToken || resolved.split(/\s+/).includes(nonFreeToken)) {
                resolved = replacement;
                break;
            }
        }
        const tokens = resolved.split(/\s+/).filter(Boolean);
        const hasStylePrefix = tokens.some((t) => ArtifactIconService.FA_STYLE_PREFIXES.has(t));
        if (tokens.length > 0 && !hasStylePrefix && tokens.some((t) => t.startsWith('fa-'))) {
            return `fa-solid ${resolved}`;
        }
        return resolved;
    }

    /**
     * Legacy hardcoded icon mapping based on artifact type and name.
     * This provides backward compatibility for artifacts without metadata icons.
     */
    private getHardcodedIcon(artifact: MJConversationArtifactEntity | MJArtifactEntity): string {
        const name = artifact.Name?.toLowerCase() || '';
        // MJConversationArtifactEntity has ArtifactType field, MJArtifactEntity has Type field
        const typeName = 'ArtifactType' in artifact ? artifact.ArtifactType : artifact.Type;
        const type = typeName?.toLowerCase() || '';

        // Media Production & File artifacts
        if (type === 'image production') {
            return 'fa-solid fa-wand-magic-sparkles';
        }
        if (type === 'video production') {
            return 'fa-solid fa-clapperboard';
        }
        if (type === 'audio production') {
            return 'fa-solid fa-microphone-lines';
        }
        if (type === 'media') {
            return 'fa-solid fa-photo-film';
        }
        if (type === 'image') {
            return 'fa-solid fa-image';
        }
        if (type === 'video') {
            return 'fa-solid fa-video';
        }
        if (type === 'audio') {
            return 'fa-solid fa-volume-high';
        }

        // Code or JSON artifacts
        if (type.includes('code') || type === 'json') {
            return 'fa-file-code';
        }

        // Report artifacts
        if (type.includes('report')) {
            return 'fa-chart-line';
        }

        // Dashboard artifacts
        if (type.includes('dashboard')) {
            return 'fa-chart-bar';
        }

        // Document artifacts
        if (type.includes('document') || name.endsWith('.md')) {
            return 'fa-file-lines';
        }

        // Specific file extensions
        if (name.endsWith('.json')) {
            return 'fa-file-code';
        }

        if (name.endsWith('.html')) {
            return 'fa-file-code';
        }

        // Default fallback
        return 'fa-file';
    }
}
