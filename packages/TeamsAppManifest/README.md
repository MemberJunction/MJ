# @memberjunction/teams-app-manifest

Builds the Microsoft Teams app manifest (schema v1.30) and the app package zip for the MemberJunction Teams bot. The package has no runtime dependencies.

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
