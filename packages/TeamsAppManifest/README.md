# @memberjunction/teams-app-manifest

Builds the Microsoft Teams app manifest (schema v1.30), the app package zip for the MemberJunction Teams bots, and the agent icons for Teams app packages and Slack messages.

Most people use it through the CLI:

```bash
mj teams manifest --app-version 1.0.0 --developer-name "Example Org" \
  --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms
```

## What the manifest contains

- One bot with the `personal` and `team` scopes by default (`groupChat` is also available). `supportsChannelFeatures: "tier1"` is set only when the `team` scope is used.
- A command menu for @mentions: `agents` (lists the agents the user may run) and `new` (starts a new conversation), then one command per agent, sorted by title. The title is `AgentCommandName(agent name)`, for example `Query Builder` gives `query-builder`. The description is the first sentence of the agent description, at most 100 characters, or `Ask <Agent Name>`.
- The `File.ReadWriteSelected.User` permission only when `RequestFileUploadPermission` is set. Teams refuses an app package with this permission before 15 January 2027.

Teams allows 3 command lists of 12 commands, so a manifest holds at most 34 agents. The builder fails, and never drops agents, when there are more, when two agents give the same title, when a title is empty, or when a title is `agents` or `new`.

## API

```typescript
import { readFileSync, writeFileSync } from 'node:fs';
import {
    BuildTeamsAppManifest,
    BuildTeamsAppPackage,
    DefaultTeamsIconPaths,
    TeamsAppPackageFileName,
} from '@memberjunction/teams-app-manifest';

const manifest = BuildTeamsAppManifest({
    AppVersion: '1.0.0',
    BotAppId: '<Azure Bot app ID>',
    ShortName: 'MemberJunction',
    FullName: 'MemberJunction Bot',
    ShortDescription: 'MemberJunction agents in Teams.',
    FullDescription: 'Chat with MemberJunction agents in Microsoft Teams.',
    DeveloperName: 'Example Org',
    WebsiteUrl: 'https://example.org',
    PrivacyUrl: 'https://example.org/privacy',
    TermsOfUseUrl: 'https://example.org/terms',
    Agents: [{ Name: 'Sage', Description: 'Helps you find your way around MJ.' }],
});

const icons = DefaultTeamsIconPaths();
const zip = BuildTeamsAppPackage({
    Manifest: manifest,
    ColorIcon: readFileSync(icons.Color),
    OutlineIcon: readFileSync(icons.Outline),
});
writeFileSync(TeamsAppPackageFileName(manifest), zip);
```

| Export | Purpose |
|---|---|
| `AgentCommandName(name)` | The chat command for an agent. The Teams bot uses the same rule to route commands. |
| `BuildTeamsAppManifest(options)` | The manifest object. Throws on options that break a schema or command rule. |
| `BuildAgentCommands(agents)` | The command list (`agents`, `new`, then the agents). |
| `BuildTeamsAppPackage(input)` | The app package zip with `manifest.json`, `color.png` and `outline.png` at its root. Checks that the icons are 192x192 and 32x32 PNGs. |
| `TeamsAppPackageFileName(manifest)` | `<short-name>-<version>.zip`, for example `mj-bot-dev-1.3.1.zip`. |
| `DefaultTeamsIconPaths()` | The MemberJunction icons shipped in `assets/`. |
| `CreateZipArchive(entries)`, `Crc32(data)` | The small zip writer the package uses (stored entries, no compression). |

## Agent icons

An agent bot gets the first icon source that exists:

1. The `mj teams manifest` flags `--color-icon` and `--outline-icon`.
2. The agent's `LogoURL` (an `https://` URL or a `data:` image URL).
3. The agent's `IconClass`, when it names a Font Awesome Free icon. The icon is drawn in white on the publisher accent color (default `#0076B6`).
4. The MJ icons.

The main bot uses the MJ icons, unless the CLI flags are given. When a source fails (for example, the logo cannot be downloaded), the next source is used and a warning is logged.

| Export | Purpose |
|---|---|
| `GetAgentIcons(request, options?)` | The color icon (192x192), the outline icon (32x32) and their `Source` (`Logo`, `FontAwesome` or `MJ`). Cached for each agent. Never throws. |
| `LoadAgentIcons(agentID, contextUser, provider)` | Reads the agent and the accent color, then calls `GetAgentIcons`. Null when the agent is not found. |
| `MakeAgentIcons(request, options?)` | Makes the icons with no cache. |
| `DefaultAgentIcons()` | The MJ icons. |
| `AgentIconCacheKey(request)` | A 16-character hash of `LogoURL`, `IconClass` and the accent color. The Slack icon URL uses it as `v`. |
| `IsDegradedAgentIcon(request, source)` | True when the icon comes from a lower source than the request can give. |
| `DEGRADED_ICON_TTL_MS` | How long a degraded icon is kept before it is made again (5 minutes). |

`BuildMessagingBotPackageContent` takes an `AgentIcons` input (`{ Color, Outline }`, null for the main bot). The package uses the CLI icons, else `AgentIcons`, else the MJ icons.

Dependencies:

- `@resvg/resvg-js` draws the PNGs. It is a native dependency with prebuilt binaries for each platform. If it cannot load, the package logs one warning and uses the MJ icons.
- `@fortawesome/fontawesome-free` supplies the Font Awesome icon SVGs.
