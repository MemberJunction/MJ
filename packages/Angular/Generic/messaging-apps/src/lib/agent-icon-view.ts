import { DEFAULT_ICON_ACCENT, IsHexColor, ParseFontAwesomeClass, type MessagingAppsPlatform } from '@memberjunction/core-entities';
import { PLATFORM_TEXTS } from './platform-texts';

/** How to show an agent icon: its logo, its Font Awesome icon on the accent color, or the MJ icon. */
export type AgentIconView =
    | { Kind: 'Image'; Src: string }
    | { Kind: 'FontAwesome'; IconClass: string; Background: string }
    | { Kind: 'MJ'; Background: string };

/** Where the displayed icon comes from. */
export type IconSourceName = 'Logo' | 'FontAwesome' | 'MJ';

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i;

function isUsableLogo(logoURL: string | null): logoURL is string {
    return !!logoURL && (logoURL.startsWith('https://') || IMAGE_DATA_URL.test(logoURL));
}

/** The icon view of an agent. Uses the same order as the Teams package: logo, Font Awesome, MJ. */
export function AgentIconViewFor(
    agent: { LogoURL: string | null; IconClass: string | null } | null,
    accentColor: string | null | undefined,
): AgentIconView {
    const background = accentColor && IsHexColor(accentColor) ? accentColor.trim() : DEFAULT_ICON_ACCENT;
    if (agent && isUsableLogo(agent.LogoURL)) {
        return { Kind: 'Image', Src: agent.LogoURL };
    }
    const parts = ParseFontAwesomeClass(agent?.IconClass);
    if (parts) {
        return { Kind: 'FontAwesome', IconClass: `fa-${parts.Style} fa-${parts.Names[0]}`, Background: background };
    }
    return { Kind: 'MJ', Background: background };
}

/** Derives the icon source name from a resolved `AgentIconView`. */
export function IconSourceFor(view: AgentIconView): IconSourceName {
    switch (view.Kind) {
        case 'Image':
            return 'Logo';
        case 'FontAwesome':
            return 'FontAwesome';
        default:
            return 'MJ';
    }
}

const CHANGE_ICON_TEXT = "To change it, change the agent's logo or icon, then download the package again.";

/** The text under the icon that names its source and how to change it. */
export function IconSourceText(source: IconSourceName, isAllAgents: boolean): string {
    if (isAllAgents) {
        return 'The All agents app uses the MJ icon.';
    }
    switch (source) {
        case 'Logo':
            return `From the agent's logo. ${CHANGE_ICON_TEXT}`;
        case 'FontAwesome':
            return `From the agent's Font Awesome icon. ${CHANGE_ICON_TEXT}`;
        default:
            return `The MJ icon, because the agent has no logo or Font Awesome icon. ${CHANGE_ICON_TEXT}`;
    }
}

/** The text under the app icon in the edit panel. */
export function AppIconText(platform: MessagingAppsPlatform, source: IconSourceName, isAllAgents: boolean): string {
    const uploadText = PLATFORM_TEXTS[platform].IconUploadText;
    if (uploadText) {
        return uploadText;
    }
    return IconSourceText(source, isAllAgents);
}
