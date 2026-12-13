/**
 * @module @memberjunction/teams-app-manifest
 * @description Makes the Teams and Slack icons of an agent: its logo, else its Font Awesome icon, else the MJ icons.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LogWarning, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DEFAULT_ICON_ACCENT, IsHexColor, MessagingAppEngine, SLACK_APP_ICON_SIZE } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseSingleton, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { COLOR_ICON_SIZE, DefaultTeamsIconPaths, OUTLINE_ICON_SIZE } from './app-package.js';
import { ReadAgentLogo, type LogoImage, type LogoReadOptions } from './agent-logo.js';
import { ReadFontAwesomeSvg } from './font-awesome-icon.js';
import { HasTransparentPixel, HasVisiblePixel, RenderPng, type RenderedIcon } from './icon-render.js';

/** Where an agent icon comes from. */
export type AgentIconSource = 'Logo' | 'FontAwesome' | 'MJ';

/** The agent values an icon is made from. */
export interface AgentIconRequest {
    AgentID: string;
    AgentName: string;
    LogoURL: string | null;
    IconClass: string | null;
    /** `#RRGGBB`, the publisher accent color. Other values use `DEFAULT_ICON_ACCENT`. */
    AccentColor: string | null;
}

/** The color icon (192×192), the outline icon (32×32) and their source. */
export interface AgentIcons {
    Color: Uint8Array;
    Outline: Uint8Array;
    Source: AgentIconSource;
}

/** One color icon of an agent, at one size, and its source. */
export interface AgentColorIcon {
    Png: Uint8Array;
    Source: AgentIconSource;
}

/** The cache slot of the Teams icon set. Color icons use their size as the slot. */
const ICON_SET_SLOT = 'set';

/** The cache key has 16 hex characters (64 bits), enough to tell icon versions apart in a URL. */
const CACHE_KEY_LENGTH = 16;

/** The Font Awesome glyph is 112 px in the 192 px color icon, inside Teams's 96-120 px symbol area. */
const COLOR_GLYPH_SIZE = 112;

/** The outline glyph keeps a 2 px margin in the 32 px outline icon, so Teams does not cut its edges. */
const OUTLINE_MARGIN = 2;

/** A degraded icon is kept 5 minutes: a dead logo host is not asked on every icon request, and a wrong icon does not live long. */
export const DEGRADED_ICON_TTL_MS = 5 * 60 * 1000;

/** The source order of the icon rule, best first. */
const SOURCE_RANK: Readonly<Record<AgentIconSource, number>> = { Logo: 0, FontAwesome: 1, MJ: 2 };

interface Glyph {
    ViewBox: string;
    Body: string;
}

/** A short hash of the values that change the icon. */
export function AgentIconCacheKey(request: Pick<AgentIconRequest, 'LogoURL' | 'IconClass' | 'AccentColor'>): string {
    const values = JSON.stringify([request.LogoURL ?? '', request.IconClass ?? '', accentOf(request.AccentColor)]);
    return createHash('sha256').update(values).digest('hex').slice(0, CACHE_KEY_LENGTH);
}

/** Makes the icons of an agent. Never throws: a problem logs a warning and uses the next source. */
export async function MakeAgentIcons(request: AgentIconRequest, options: LogoReadOptions = {}): Promise<AgentIcons> {
    try {
        return (await iconsFromLogo(request, options)) ?? (await iconsFromFontAwesome(request)) ?? (await DefaultAgentIcons());
    } catch (error) {
        LogWarning(`Agent icon for ${request.AgentName}: ${error instanceof Error ? error.message : String(error)}. Using the MJ icons.`);
        return DefaultAgentIcons();
    }
}

/**
 * The icons of an agent, made again when {@link AgentIconCacheKey} changes. Icons from a lower source
 * than the request asks for (for example, the logo download failed) are made again after 5 minutes.
 */
export function GetAgentIcons(request: AgentIconRequest, options: LogoReadOptions = {}): Promise<AgentIcons> {
    return AgentIconCache.Instance.Icons.Get(request, ICON_SET_SLOT, () => MakeAgentIcons(request, options));
}

/**
 * The color icon of an agent at `size` × `size`, for example the 512 px Slack app icon. It uses the same
 * source rule and cache rule as {@link GetAgentIcons}. Never throws.
 */
export function GetAgentColorIcon(request: AgentIconRequest, size: number, options: LogoReadOptions = {}): Promise<AgentColorIcon> {
    return AgentIconCache.Instance.ColorIcons.Get(request, String(size), () => MakeAgentColorIcon(request, size, options));
}

/** Makes the color icon of an agent at `size` × `size`. Never throws: a problem logs a warning and uses the next source. */
export async function MakeAgentColorIcon(request: AgentIconRequest, size: number, options: LogoReadOptions = {}): Promise<AgentColorIcon> {
    try {
        return (await colorIconFromLogo(request, size, options))
            ?? (await colorIconFromFontAwesome(request, size))
            ?? (await defaultColorIcon(size));
    } catch (error) {
        LogWarning(`Agent icon for ${request.AgentName}: ${error instanceof Error ? error.message : String(error)}. Using the MJ icon.`);
        return defaultColorIcon(size);
    }
}

/** The MJ icons. */
export async function DefaultAgentIcons(): Promise<AgentIcons> {
    const paths = DefaultTeamsIconPaths();
    const [color, outline] = await Promise.all([readFile(paths.Color), readFile(paths.Outline)]);
    return { Color: new Uint8Array(color), Outline: new Uint8Array(outline), Source: 'MJ' };
}

/** The icon request of an agent, with the App listing accent color, read as `contextUser`. Null when the agent is not found. */
export async function LoadAgentIconRequest(agentID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<AgentIconRequest | null> {
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    await MessagingAppEngine.Instance.Config(false, contextUser, provider);
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID));
    if (!agent) {
        return null;
    }
    return {
        AgentID: agent.ID,
        AgentName: agent.Name ?? 'Agent',
        LogoURL: agent.LogoURL ?? null,
        IconClass: agent.IconClass ?? null,
        AccentColor: MessagingAppEngine.Instance.TeamsPublisherDetails?.AccentColor ?? null,
    };
}

/** The icons of an agent, read as `contextUser`. Null when the agent is not found. */
export async function LoadAgentIcons(agentID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<AgentIcons | null> {
    const request = await LoadAgentIconRequest(agentID, contextUser, provider);
    return request ? GetAgentIcons(request) : null;
}

/** True when `source` is below the best source the request can give, for example the logo could not be read. */
export function IsDegradedAgentIcon(request: Pick<AgentIconRequest, 'LogoURL' | 'IconClass'>, source: AgentIconSource): boolean {
    return SOURCE_RANK[source] > SOURCE_RANK[bestSource(request)];
}

/** One cache entry for each agent and slot. A slot is the icon set, or the color icon at one size. */
class AgentIconCache extends BaseSingleton<AgentIconCache> {
    protected constructor() {
        super();
    }

    public static get Instance(): AgentIconCache {
        return super.getInstance<AgentIconCache>();
    }

    public readonly Icons = new IconCacheMap<AgentIcons>();
    public readonly ColorIcons = new IconCacheMap<AgentColorIcon>();
}

/** Cached icon Promises, one for each agent and slot. */
class IconCacheMap<TIcon extends { Source: AgentIconSource }> {
    private readonly entries = new UUIDMap<Map<string, IconCacheEntry<TIcon>>>();

    public Get(request: AgentIconRequest, slot: string, make: () => Promise<TIcon>): Promise<TIcon> {
        const key = AgentIconCacheKey(request);
        const slots = this.slotsOf(request.AgentID);
        const entry = slots.get(slot);
        if (entry?.Key === key && !isExpired(entry)) {
            return entry.Icons;
        }
        const newEntry: IconCacheEntry<TIcon> = { Key: key, Icons: make(), MadeAt: Date.now(), Degraded: false };
        void newEntry.Icons.then(
            (icons) => { newEntry.Degraded = IsDegradedAgentIcon(request, icons.Source); },
            () => { newEntry.Degraded = true; },
        );
        slots.set(slot, newEntry);
        return newEntry.Icons;
    }

    private slotsOf(agentID: string): Map<string, IconCacheEntry<TIcon>> {
        let slots = this.entries.Get(agentID);
        if (!slots) {
            slots = new Map();
            this.entries.Set(agentID, slots);
        }
        return slots;
    }
}

/** A cached icon Promise, when it was made, and whether its result came from a lower source than asked for. */
interface IconCacheEntry<TIcon> {
    Key: string;
    Icons: Promise<TIcon>;
    MadeAt: number;
    Degraded: boolean;
}

function isExpired(entry: IconCacheEntry<unknown>): boolean {
    return entry.Degraded && Date.now() - entry.MadeAt >= DEGRADED_ICON_TTL_MS;
}

/** The best source the request can give: the logo, else the icon class, else the MJ icons. */
function bestSource(request: Pick<AgentIconRequest, 'LogoURL' | 'IconClass'>): AgentIconSource {
    if (request.LogoURL?.trim()) {
        return 'Logo';
    }
    return request.IconClass?.trim() ? 'FontAwesome' : 'MJ';
}

/** The agent's logo, or null when it has none or it cannot be read (this logs a warning). */
async function readLogo(request: AgentIconRequest, options: LogoReadOptions): Promise<LogoImage | null> {
    if (!request.LogoURL?.trim()) {
        return null;
    }
    const result = await ReadAgentLogo(request.LogoURL, options);
    if (result.Ok === false) {
        LogWarning(`Agent icon for ${request.AgentName}: ${result.Reason} Using the next icon source.`);
        return null;
    }
    return result.Logo;
}

/** The logo drawn as the color icon at `size`. Null when it cannot be drawn (a logo that draws no pixel logs a warning). */
async function renderLogoColor(request: AgentIconRequest, logo: LogoImage, size: number): Promise<RenderedIcon | null> {
    const color = await RenderPng(logoSvg(logo, size, 0, false), size);
    if (!color) {
        return null;
    }
    if (!HasVisiblePixel(color.Pixels, color.Width, color.Height)) {
        LogWarning(`Agent icon for ${request.AgentName}: the logo could not be drawn. Using the next icon source.`);
        return null;
    }
    return color;
}

/** The Font Awesome glyph drawn on the accent color as the color icon at `size`, with the margin of the 192 px icon scaled to `size`. */
function renderGlyphColor(request: AgentIconRequest, glyph: Glyph, size: number): Promise<RenderedIcon | null> {
    const margin = (size * (COLOR_ICON_SIZE - COLOR_GLYPH_SIZE)) / COLOR_ICON_SIZE / 2;
    return RenderPng(glyphSvg(glyph, size, margin, accentOf(request.AccentColor)), size);
}

/** The agent's Font Awesome glyph, or null when it has no known icon class. */
async function readGlyph(request: AgentIconRequest): Promise<Glyph | null> {
    const svg = await ReadFontAwesomeSvg(request.IconClass);
    return svg ? parseGlyph(svg) : null;
}

async function iconsFromLogo(request: AgentIconRequest, options: LogoReadOptions): Promise<AgentIcons | null> {
    const logo = await readLogo(request, options);
    const color = logo ? await renderLogoColor(request, logo, COLOR_ICON_SIZE) : null;
    if (!logo || !color) {
        return null;
    }
    const outline = HasTransparentPixel(color.Pixels, color.Width, color.Height)
        ? (await RenderPng(logoSvg(logo, OUTLINE_ICON_SIZE, OUTLINE_MARGIN, true), OUTLINE_ICON_SIZE))?.Png
        : (await DefaultAgentIcons()).Outline;
    return outline ? { Color: color.Png, Outline: outline, Source: 'Logo' } : null;
}

async function iconsFromFontAwesome(request: AgentIconRequest): Promise<AgentIcons | null> {
    const glyph = await readGlyph(request);
    if (!glyph) {
        return null;
    }
    const color = await renderGlyphColor(request, glyph, COLOR_ICON_SIZE);
    const outline = await RenderPng(glyphSvg(glyph, OUTLINE_ICON_SIZE, OUTLINE_MARGIN, null), OUTLINE_ICON_SIZE);
    return color && outline ? { Color: color.Png, Outline: outline.Png, Source: 'FontAwesome' } : null;
}

async function colorIconFromLogo(request: AgentIconRequest, size: number, options: LogoReadOptions): Promise<AgentColorIcon | null> {
    const logo = await readLogo(request, options);
    const color = logo ? await renderLogoColor(request, logo, size) : null;
    return color ? { Png: color.Png, Source: 'Logo' } : null;
}

async function colorIconFromFontAwesome(request: AgentIconRequest, size: number): Promise<AgentColorIcon | null> {
    const glyph = await readGlyph(request);
    const color = glyph ? await renderGlyphColor(request, glyph, size) : null;
    return color ? { Png: color.Png, Source: 'FontAwesome' } : null;
}

/**
 * The MJ color icon drawn at `size`. The 192 px file itself when resvg is not available; for another
 * size this logs a warning, because Slack needs a 512 px icon.
 */
async function defaultColorIcon(size: number): Promise<AgentColorIcon> {
    const file = new Uint8Array(await readFile(DefaultTeamsIconPaths().Color));
    const logo: LogoImage = { Bytes: file, Type: 'image/png' };
    const color = await RenderPng(logoSvg(logo, size, 0, false), size);
    if (!color && size !== COLOR_ICON_SIZE) {
        LogWarning(`Agent icon: the icon renderer is not available, so the MJ icon is ${COLOR_ICON_SIZE} px, not ${size} px. Slack needs a ${SLACK_APP_ICON_SIZE} px icon.`);
    }
    return { Png: color?.Png ?? file, Source: 'MJ' };
}

/** An SVG that shows the logo fitted into the square. `white` draws only its shape, in white. */
function logoSvg(logo: LogoImage, size: number, margin: number, white: boolean): string {
    const href = `data:${logo.Type};base64,${Buffer.from(logo.Bytes).toString('base64')}`;
    const inner = size - margin * 2;
    const filter = white
        ? '<defs><filter id="white" color-interpolation-filters="sRGB"><feFlood flood-color="#FFFFFF"/><feComposite in2="SourceAlpha" operator="in"/></filter></defs>'
        : '';
    const filterRef = white ? ' filter="url(#white)"' : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${filter}`
        + `<image href="${href}" x="${margin}" y="${margin}" width="${inner}" height="${inner}" preserveAspectRatio="xMidYMid meet"${filterRef}/></svg>`;
}

/** An SVG with the glyph in white, centered, on `background` (or transparent when null). */
function glyphSvg(glyph: Glyph, size: number, margin: number, background: string | null): string {
    const inner = size - margin * 2;
    const backgroundRect = background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${backgroundRect}`
        + `<svg x="${margin}" y="${margin}" width="${inner}" height="${inner}" viewBox="${glyph.ViewBox}" preserveAspectRatio="xMidYMid meet">`
        + `<g fill="#FFFFFF">${glyph.Body}</g></svg></svg>`;
}

/** Removes all HTML comments in linear time without regex backtracking or incomplete re-formation. */
function stripHtmlComments(text: string): string {
    let result = text;
    let open = result.indexOf('<!--');
    while (open !== -1) {
        const close = result.indexOf('-->', open + 4);
        if (close === -1) {
            result = result.slice(0, open);
            break;
        }
        result = result.slice(0, open) + result.slice(close + 3);
        open = result.indexOf('<!--');
    }
    return result;
}

/** The viewBox and the inner elements of a Font Awesome SVG file. */
function parseGlyph(svg: string): Glyph {
    const clean = stripHtmlComments(svg);
    const viewBox = /viewBox="([^"]+)"/.exec(clean)?.[1] ?? '0 0 512 512';
    const start = clean.indexOf('>', clean.indexOf('<svg')) + 1;
    const end = clean.lastIndexOf('</svg>');
    return { ViewBox: viewBox, Body: clean.slice(start, end) };
}

/** The upper-case `#RRGGBB` accent color, or `DEFAULT_ICON_ACCENT` when the value is not one. */
function accentOf(color: string | null | undefined): string {
    const value = color?.trim() ?? '';
    return IsHexColor(value) ? value.toUpperCase() : DEFAULT_ICON_ACCENT;
}
