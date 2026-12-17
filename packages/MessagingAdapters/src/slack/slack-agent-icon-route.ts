/**
 * The public Slack agent icon route: `GET {RootPath}/agent-icons/<agentID>.png?v=<key>`. Slack downloads
 * `icon_url` images with no login, so the route is public. It serves only active agents.
 */
import type { Request, RequestHandler, Response } from 'express';
import {
    AgentIconCacheKey,
    DEGRADED_ICON_TTL_MS,
    IsDegradedAgentIcon,
    type AgentIconRequest,
    type AgentIcons,
} from '@memberjunction/teams-app-manifest';

/** The agent values an icon needs. */
export interface AgentIconAgent {
    ID: string;
    Name: string;
    LogoURL: string | null;
    IconClass: string | null;
}

/** What the route handler reads. */
export interface AgentIconRouteDeps {
    /** The active agent with this ID, or null. */
    FindActiveAgent: (agentID: string) => AgentIconAgent | null;
    AccentColor: () => string | null;
    GetIcons: (request: AgentIconRequest) => Promise<AgentIcons>;
}

/** Slack and browsers keep an icon for one day. A changed icon gets a new `v`, so it shows at once. */
export const AGENT_ICON_MAX_AGE_SECONDS = 86_400;

/** A degraded icon (from a lower source than the agent asks for) is kept only as long as the server keeps it. */
export const DEGRADED_AGENT_ICON_MAX_AGE_SECONDS = Math.floor(DEGRADED_ICON_TTL_MS / 1000);

/** The route segment under the Slack extension's RootPath. */
export const AGENT_ICON_ROUTE_SEGMENT = '/agent-icons';

const ICON_FILE = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.png$/;

/** The icon request of an agent. */
export function AgentIconRequestFor(agent: AgentIconAgent, accentColor: string | null): AgentIconRequest {
    return { AgentID: agent.ID, AgentName: agent.Name, LogoURL: agent.LogoURL, IconClass: agent.IconClass, AccentColor: accentColor };
}

/** The public icon URL of an agent. `v` changes when the icon changes. */
export function AgentIconURL(baseURL: string, agent: AgentIconAgent, accentColor: string | null): string {
    return `${baseURL}/${agent.ID}.png?v=${AgentIconCacheKey(AgentIconRequestFor(agent, accentColor))}`;
}

function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
        end--;
    }
    return value.slice(0, end);
}

/**
 * The public URL of the icon route, or null when MJAPI's public URL does not use https (Slack needs https).
 * `rootPath` is the mounted path, which already holds `apiRootPath`; `publicUrl` also holds it.
 */
export function AgentIconBaseURL(publicUrl: string | undefined, apiRootPath: string | undefined, rootPath: string): string | null {
    if (!publicUrl?.startsWith('https://')) {
        return null;
    }
    const prefix = trimTrailingSlashes(apiRootPath ?? '');
    const relative = prefix && rootPath.startsWith(prefix) ? rootPath.slice(prefix.length) : rootPath;
    return `${trimTrailingSlashes(publicUrl)}${relative}${AGENT_ICON_ROUTE_SEGMENT}`;
}

/** Serves the 192×192 color icon of an active agent, else 404. A degraded icon gets a short max-age. */
export function CreateAgentIconHandler(deps: AgentIconRouteDeps): RequestHandler {
    return async (req: Request, res: Response): Promise<void> => {
        const match = ICON_FILE.exec(String(req.params.file ?? ''));
        const agent = match ? deps.FindActiveAgent(match[1]) : null;
        if (!agent) {
            res.status(404).end();
            return;
        }
        const request = AgentIconRequestFor(agent, deps.AccentColor());
        const icons = await deps.GetIcons(request);
        const maxAge = IsDegradedAgentIcon(request, icons.Source) ? DEGRADED_AGENT_ICON_MAX_AGE_SECONDS : AGENT_ICON_MAX_AGE_SECONDS;
        res.status(200)
            .set({ 'Content-Type': 'image/png', 'Cache-Control': `public, max-age=${maxAge}` })
            .send(Buffer.from(icons.Color));
    };
}
