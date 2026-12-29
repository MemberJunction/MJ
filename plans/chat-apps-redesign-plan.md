# Chat Apps Redesign and Agent Icons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teams packages and Slack messages show each agent's MJ icon, and the Explorer Chat Apps tab gets the approved redesign: live bot state, a slide-in publish panel, an edit panel and a publisher dialog.

**Architecture:** A new icon function in `@memberjunction/teams-app-manifest` draws a 192×192 color PNG and a 32×32 outline PNG from the agent's `LogoURL` or Font Awesome `IconClass` (with `@resvg/resvg-js`), else uses the MJ icons. The package step, a new `MessagingBots.GetIcon` operation and a public Slack icon route use it. `MessagingBots.GetSetupInfo` adds `BotStates` read from the Teams extension health check. The Angular package `ng-messaging-bots` gets plain logic files with unit tests and new standalone components that replace the old dialog.

**Tech Stack:** TypeScript, Node 22 ESM, vitest, Express 5, Angular 21 standalone components, `@resvg/resvg-js` 2.6, `@fortawesome/fontawesome-free` 6.7.2, MJ remote operations and CodeGen.

**Spec:** `plans/teams-agent-bots.md` (sections Status, Remote operations, Explorer, Package generator and CLI, Bot icons, Errors, Tests).

**Mockup (approved look):** `.superpowers/sdd/chat-apps-redesign-plan/mockup/` — `Main.dc.html` (list), `Publish1-4.dc.html` (publish steps), `Edit.dc.html`, `Publisher.dc.html`. Copy the layout and texts. Do not copy hex colors into CSS; map them to design tokens.

## Global Constraints

- Worktree `~/workplace/MJ-teams-bots`, branch `CB-teams-agent-bots`. Work and commit only there. Never touch the `MJ-teams` or `MJ-teams-channel` worktrees, their databases or their servers.
- Database: only `MJ_6_3_CLEAN_teams_bots` in the private Docker container `mj-teams-bots-sql` (the worktree `.env` points at it). Never print a password, secret, token or tenant ID.
- Do not start, stop or restart MJAPI (port 4001) or Explorer (port 4200). Never stop anything on port 4000. The controller asks the user before any server action.
- pnpm only. Add dependencies to the package's `package.json`, then run `pnpm install` at the repo root.
- No `any`, no `as any`, no lazy `unknown`. `unknown` is allowed only for data from outside (parsed JSON, health details) behind type guards. No `.Get()` / `.Set()`.
- Compare UUIDs with `UUIDsEqual` / `UUIDSet` / `UUIDMap` from `@memberjunction/global`.
- Naming: public members, exported functions and exported interface members are PascalCase; `private` members are camelCase.
- Every module-level `MAX_*` / `MIN_*` / `DEFAULT_*` numeric const and every `static readonly` numeric needs a comment that says why the value exists.
- Dynamic `import()` only for `@resvg/resvg-js`, behind one memoized promise, with a comment that gives the reason (native binary that can be missing on a platform).
- Comments: short, say what the code does now. No notes about what changed or why it changed.
- Generic Angular packages never import `@angular/router` or an Explorer package. Components use `this.ProviderToUse` for operations, engines and entity objects.
- CSS uses design tokens (`var(--mj-...)`), never hex. Read `.claude/rules/design-tokens.md` before writing CSS. Run `npm run check:ui` on changed CSS.
- Dialog and panel footers: the confirm button is on the left, Cancel on the right.
- Tests: write the test first, run it, see it fail for the expected reason, then write the code. A task that only removes code removes the tests of that code and adds none.
- Never stage: `mj.config.cjs`, `.env`, Explorer environment files, `metadata/sql_logging/**`, `sync` blocks that `mj sync push` writes back into `metadata/**/*.json`, generated host folders. Stage files explicitly; never `git add -A` or `git add .`.
- Commit messages end with exactly one trailer line: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No session links.
- Icon values (spec): color icon 192×192 PNG, outline icon 32×32 PNG white on transparent, default accent `#0076B6`, logo download `https://` only (also after redirects), at most 5 seconds and 2 MB, types `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/svg+xml`. Icon sources: `Logo`, `FontAwesome`, `MJ`.

## File Structure

**`packages/TeamsAppManifest/src/`**
- `font-awesome-icon.ts` (new) — parses an `IconClass` and reads the Font Awesome Free SVG, aliases included.
- `agent-logo.ts` (new) — reads a logo from a data URL or an `https://` URL with the limits.
- `icon-render.ts` (new) — loads resvg once and draws the PNGs.
- `agent-icons.ts` (new) — the icon rule, the cache key, the per-agent cache, `LoadAgentIcons`, `DefaultAgentIcons`.
- `messaging-bot-package.ts` (change) — uses the agent icons.
- `index.ts` (change) — exports the new modules.

**`packages/MJServer/src/`**
- `operations/messaging-bot-operation-helpers.ts` — `ReadBotStates`.
- `operations/messaging-bot-server-context.ts` — optional `GetTeamsHealth`.
- `operations/MessagingBotOperations.ts` — `BotStates` in `GetSetupInfo`, new `GetIcon` operation.
- `index.ts` — wires `GetTeamsHealth`.

**`packages/MessagingAdapters/src/slack/`**
- `slack-agent-icon-route.ts` (new) — icon URL, base URL and the route handler.
- `SlackAdapter.ts` — sends the route URL as `icon_url`.
- `SlackMessagingExtension.ts` — mounts the route and sets the base URL.

**`packages/Angular/Generic/messaging-bots/src/lib/`**
- `bot-row-view.ts` (new), `publish-steps.ts` (new), `agent-icon-view.ts` (new), `publisher-form.ts` (new), `bot-actions.ts` (new) — logic, each with a `.test.ts`.
- `messaging-bot-icon.component.ts`, `teams-publisher-dialog.component.ts`, `messaging-bot-publish-panel.component.ts`, `messaging-bot-edit-panel.component.ts` (new).
- `messaging-bot-list.component.ts` (rewrite), `publish-to-teams-button.component.ts` (change), `messaging-bot-dialog.component.ts` (delete), `messaging-bot-form.ts` (change).

**Metadata:** `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`, `metadata/remote-operations/types/messaging-bots.types.ts`, `metadata/remote-operations/.messaging-bot-operations.json`, `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json`.

---

### Task 1: Contract changes and CodeGen

Removes the saved icon field, adds `BotStates` and the `GetIcon` operation to the metadata, and regenerates the types.

**Files:**
- Modify: `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`
- Modify: `metadata/remote-operations/types/messaging-bots.types.ts`
- Modify: `metadata/remote-operations/.messaging-bot-operations.json`
- Regenerate: `packages/MJCoreEntities/src/generated/entities/__mj.ts`, `packages/MJCoreEntities/src/generated/remote_operations.ts`
- Modify: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-input.ts` and `packages/MJCoreEntities/src/__tests__/messaging-bot-input.test.ts`
- Modify: `packages/TeamsAppManifest/src/messaging-bot-package.ts`
- Modify: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.ts`, `messaging-bot-form.test.ts`, `messaging-bot-dialog.component.ts`
- Modify: `plans/teams-agent-bots.md` (one line)

**Interfaces:**
- Produces (generated in `@memberjunction/core-entities`):
  - `MessagingBotsBotState { Path: string | null; State: 'Running' | 'Disabled' | 'Failed'; Reason?: string | null }`
  - `MessagingBotsGetSetupInfoOutput.BotStates: MessagingBotsBotState[]`
  - `MessagingBotsGetIconInput { AgentID?: string | null }`, `MessagingBotsGetIconOutput { PngBase64: string; Source: 'Logo' | 'FontAwesome' | 'MJ' }`
  - class `MessagingBotsGetIconOperation` (key `MessagingBots.GetIcon`)
  - `MessagingBotAppSettings` without `ColorIconPngBase64`

This task removes code only, so it adds no tests. Note this in the report.

- [ ] **Step 1: Remove the icon field from the JSON type**

In `IMessagingBotAppSettings.ts`, delete the `ColorIconPngBase64` member and its comment. In `messaging-bots.types.ts`, delete `ColorIconPngBase64` and its comment from `MessagingBotsAppSettings`.

- [ ] **Step 2: Add the new types**

In `messaging-bots.types.ts`, add after `MessagingBotsPublisherDetails`:

```typescript
/** The live state of one Teams bot in the server that answers. */
export interface MessagingBotsBotState {
  /** Null for the main bot. */
  Path: string | null;
  State: 'Running' | 'Disabled' | 'Failed';
  /** Why the bot is not running. */
  Reason?: string | null;
}
```

Add to `MessagingBotsGetSetupInfoOutput`, after `MissingPublisherFields`:

```typescript
  /** The live state of each bot. Empty when Teams is off or its state cannot be read. */
  BotStates: MessagingBotsBotState[];
```

Add at the end of the file:

```typescript
/** Input of `MessagingBots.GetIcon`. */
export interface MessagingBotsGetIconInput {
  /** Empty gives the MJ icon. */
  AgentID?: string | null;
}

/** Output of `MessagingBots.GetIcon`: the 192×192 color icon that Teams and Slack get. */
export interface MessagingBotsGetIconOutput {
  PngBase64: string;
  /** Where the icon comes from: the agent's logo, its Font Awesome icon, or the MJ icon. */
  Source: 'Logo' | 'FontAwesome' | 'MJ';
}
```

- [ ] **Step 3: Declare the operation**

Run `uuidgen` once. Append this record to the array in `.messaging-bot-operations.json`, with the new UUID as `primaryKey.ID`:

```json
{
  "fields": {
    "Name": "Get Messaging Bot Icon",
    "OperationKey": "MessagingBots.GetIcon",
    "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
    "Description": "Returns the 192x192 color icon that Teams and Slack get for an agent, and its source (Logo, FontAwesome or MJ). An empty AgentID gives the MJ icon. Needs read permission on MJ: Messaging Bots. Implemented by MessagingBotsGetIconServerOperation in @memberjunction/server.",
    "InputTypeName": "MessagingBotsGetIconInput",
    "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
    "InputTypeIsArray": false,
    "OutputTypeName": "MessagingBotsGetIconOutput",
    "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
    "OutputTypeIsArray": false,
    "ExecutionMode": "Sync",
    "RequiredScope": null,
    "RequiresSystemUser": false,
    "GenerationType": "Manual",
    "CodeApprovalStatus": "Approved",
    "Status": "Active"
  },
  "primaryKey": { "ID": "<new uuid>" }
}
```

- [ ] **Step 4: Push metadata and regenerate**

Confirm `.env` has `DB_DATABASE=MJ_6_3_CLEAN_teams_bots` (print only that line). Then from the repo root:

```bash
pnpm mj sync push --dir=metadata --include="entities" 2>&1 | tail -5
pnpm mj sync push --dir=metadata --include="remote-operations" 2>&1 | tail -5
pnpm mj codegen --skipdb 2>&1 | tail -5
```

If `--include` is not a valid flag, run `pnpm mj sync push --dir=metadata` once. Then:
- `git diff --stat -- metadata` — restore every `sync` block that the push wrote back into a JSON file: remove those lines with targeted edits (the new record may get a `sync` block; remove it too). Never run `git checkout --` or `git restore`.
- `git status --short metadata/sql_logging` — leave those files unstaged.
- `git diff -- packages/MJCoreEntities/src/generated/` — expect only: `ColorIconPngBase64` gone from `MessagingBotAppSettings`; `MessagingBotsBotState`, `BotStates`, the `GetIcon` types and `MessagingBotsGetIconOperation` added. If other generated code changed, stop and report it.

- [ ] **Step 5: Remove the icon check from core-entities**

In `messaging-bot-input.ts`, delete the `ColorIconPngBase64` check (around line 147) and the `isColorIcon` helper if nothing else uses it. Keep `ReadPngImageSize` and `Base64ToBytes` exported (other code may use them; check with `git grep`). In `messaging-bot-input.test.ts`, delete the three `ColorIconPngBase64` assertions (around lines 81-83) and their `it` block if it becomes empty.

- [ ] **Step 6: Remove the saved icon from the package step**

In `packages/TeamsAppManifest/src/messaging-bot-package.ts`:
- change `const colorIcon = input.Overrides.ColorIcon ?? uploadedIcon(settings.ColorIconPngBase64) ?? input.DefaultIcons.Color;` to `const colorIcon = input.Overrides.ColorIcon ?? input.DefaultIcons.Color;`
- delete `uploadedIcon` and the `Base64ToBytes` import if unused.
- In its test file, change any test that expects the uploaded icon so it expects the default icon, or delete that test if it only tested the uploaded icon.

- [ ] **Step 7: Remove the icon from the Angular form and dialog**

In `messaging-bot-form.ts`: delete `ColorIconPngBase64` from `MessagingBotFormValues`, `NewBotForm`, `EditBotForm` and `ToSaveInput`; delete `IconFromLogoURL`, `PNG_DATA_URL_PREFIX`, `'AppSettings.ColorIconPngBase64'` in `DIALOG_FIELD_NAMES`, `LogoURL` from `FormAgent`, and unused imports (`Base64ToBytes`, `ReadPngImageSize`, `TEAMS_COLOR_ICON_SIZE`). In `messaging-bot-form.test.ts`, delete the `IconFromLogoURL` describe block and its import. In `messaging-bot-dialog.component.ts`, delete the icon preview, the upload input and its handler. (Task 11 deletes this dialog; it must compile until then.)

- [ ] **Step 8: Update the spec line**

In `plans/teams-agent-bots.md`, in the `MessagingBots.GetIcon` row, change the input cell from `` `AgentID` `` to `` `AgentID` (empty = the MJ icon) ``.

- [ ] **Step 9: Build and test**

```bash
cd packages/MJCoreEntities && pnpm run build && pnpm test 2>&1 | tail -5
cd ../TeamsAppManifest && pnpm run build && pnpm test 2>&1 | tail -5
cd ../Angular/Generic/messaging-bots && pnpm run build && pnpm test 2>&1 | tail -5
cd ../../../MJServer && pnpm run build 2>&1 | tail -3
cd ../MessagingAdapters && pnpm run build 2>&1 | tail -3
```

Check each exit code. All pass.

- [ ] **Step 10: Commit**

```bash
git add metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts metadata/remote-operations/types/messaging-bots.types.ts metadata/remote-operations/.messaging-bot-operations.json packages/MJCoreEntities/src/generated/entities/__mj.ts packages/MJCoreEntities/src/generated/remote_operations.ts packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-input.ts packages/MJCoreEntities/src/__tests__/messaging-bot-input.test.ts packages/TeamsAppManifest/src/messaging-bot-package.ts packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.test.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-dialog.component.ts plans/teams-agent-bots.md
git commit -m "feat(teams-bots): remove the saved bot icon, add bot states and the GetIcon operation contract"
```

---

### Task 2: Font Awesome icon lookup

**Files:**
- Modify: `packages/TeamsAppManifest/package.json` (dependencies), `pnpm-lock.yaml` (by `pnpm install`)
- Create: `packages/TeamsAppManifest/src/font-awesome-icon.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/font-awesome-icon.test.ts`

**Interfaces:**
- Produces:
  - `type FontAwesomeStyle = 'solid' | 'regular' | 'brands'`
  - `interface FontAwesomeClassParts { Style: FontAwesomeStyle; Names: string[] }`
  - `ParseFontAwesomeClass(iconClass: string | null | undefined): FontAwesomeClassParts | null`
  - `ReadFontAwesomeSvg(iconClass: string | null | undefined): Promise<string | null>` — the SVG text of the first name that resolves, else null.

- [ ] **Step 1: Add the dependencies**

In `packages/TeamsAppManifest/package.json` `dependencies`, add `"@fortawesome/fontawesome-free": "6.7.2"` and `"@resvg/resvg-js": "^2.6.2"`. Run `pnpm install` at the repo root. Check that `packages/TeamsAppManifest/node_modules/@resvg/resvg-js` and `.../@fortawesome/fontawesome-free/svgs/solid/hammer.svg` exist.

- [ ] **Step 2: Write the failing tests**

```typescript
import { describe, expect, it } from 'vitest';
import { ParseFontAwesomeClass, ReadFontAwesomeSvg } from '../font-awesome-icon.js';

describe('ParseFontAwesomeClass', () => {
    it('reads the style and the name', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-hammer')).toEqual({ Style: 'solid', Names: ['hammer'] });
        expect(ParseFontAwesomeClass('fa-regular fa-comment')).toEqual({ Style: 'regular', Names: ['comment'] });
        expect(ParseFontAwesomeClass('fab fa-github')).toEqual({ Style: 'brands', Names: ['github'] });
    });

    it('uses solid when no style is given or the style is Pro-only', () => {
        expect(ParseFontAwesomeClass('fa-database')).toEqual({ Style: 'solid', Names: ['database'] });
        expect(ParseFontAwesomeClass('fa-light fa-brain')).toEqual({ Style: 'solid', Names: ['brain'] });
        expect(ParseFontAwesomeClass('fa-duotone fa-brain')).toEqual({ Style: 'solid', Names: ['brain'] });
    });

    it('ignores size and animation words', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-fw fa-lg fa-spin fa-gear')).toEqual({ Style: 'solid', Names: ['gear'] });
    });

    it('returns null for a custom class or an empty value', () => {
        expect(ParseFontAwesomeClass('mj-icon-betty')).toBeNull();
        expect(ParseFontAwesomeClass('')).toBeNull();
        expect(ParseFontAwesomeClass(null)).toBeNull();
    });

    it('refuses names that are not plain icon names', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-../../etc')).toBeNull();
    });
});

describe('ReadFontAwesomeSvg', () => {
    it('reads the SVG of a solid icon', async () => {
        const svg = await ReadFontAwesomeSvg('fa-solid fa-hammer');
        expect(svg).toContain('<svg');
        expect(svg).toContain('viewBox=');
    });

    it('reads an older name through its alias', async () => {
        const search = await ReadFontAwesomeSvg('fa-solid fa-search');
        const glass = await ReadFontAwesomeSvg('fa-solid fa-magnifying-glass');
        expect(search).not.toBeNull();
        expect(search).toBe(glass);
    });

    it('uses the solid icon when the regular style has no such icon', async () => {
        expect(await ReadFontAwesomeSvg('fa-regular fa-hammer')).toBe(await ReadFontAwesomeSvg('fa-solid fa-hammer'));
    });

    it('returns null for an unknown name', async () => {
        expect(await ReadFontAwesomeSvg('fa-solid fa-no-such-icon-xyz')).toBeNull();
    });
});
```

- [ ] **Step 3: Run the tests and see them fail**

Run: `cd packages/TeamsAppManifest && pnpm vitest run src/__tests__/font-awesome-icon.test.ts`
Expected: FAIL, cannot resolve `../font-awesome-icon.js`.

- [ ] **Step 4: Write the module**

```typescript
/**
 * @module @memberjunction/teams-app-manifest
 * @description Finds the Font Awesome Free 6 icon that an agent's `IconClass` names and reads its SVG.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** A Font Awesome Free style folder. */
export type FontAwesomeStyle = 'solid' | 'regular' | 'brands';

/** The style and the candidate icon names of an `IconClass`. */
export interface FontAwesomeClassParts {
    Style: FontAwesomeStyle;
    Names: string[];
}

const STYLE_WORDS: Readonly<Record<string, FontAwesomeStyle>> = {
    'fa-solid': 'solid', fas: 'solid',
    'fa-regular': 'regular', far: 'regular',
    'fa-brands': 'brands', fab: 'brands',
};

/** Pro styles. Free has no such files, so they use the solid icon. */
const PRO_STYLE_WORDS = new Set(['fa-light', 'fal', 'fa-thin', 'fat', 'fa-duotone', 'fad', 'fa-sharp', 'fass', 'fasr', 'fasl', 'fast', 'fa-sharp-duotone']);

/** Size, layout and animation words. They name no icon. */
const MODIFIER_WORD = /^fa-(fw|xs|sm|lg|xl|2xs|2xl|\d+x|spin|spin-pulse|spin-reverse|pulse|beat|beat-fade|bounce|fade|flip|shake|border|inverse|li|ul|stack|stack-1x|stack-2x|pull-left|pull-right|flip-horizontal|flip-vertical|flip-both|rotate-90|rotate-180|rotate-270|rotate-by|width-auto|classic)$/;

const ICON_NAME_WORD = /^fa-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

interface FontAwesomeFamilyEntry {
    aliases?: { names?: string[] };
}

let aliasMap: Promise<Map<string, string>> | null = null;

/** Reads the style and the candidate names of a Font Awesome class. Null when it names no icon. */
export function ParseFontAwesomeClass(iconClass: string | null | undefined): FontAwesomeClassParts | null {
    const words = (iconClass ?? '').trim().split(/\s+/).filter((word) => word.length > 0);
    let style: FontAwesomeStyle = 'solid';
    const names: string[] = [];
    for (const word of words) {
        if (STYLE_WORDS[word]) {
            style = STYLE_WORDS[word];
        } else if (!PRO_STYLE_WORDS.has(word) && !MODIFIER_WORD.test(word)) {
            const match = ICON_NAME_WORD.exec(word);
            if (match) {
                names.push(match[1]);
            }
        }
    }
    return names.length > 0 ? { Style: style, Names: names } : null;
}

/** The SVG text of the first name in the class that exists, in its style or else in solid. Null when none exists. */
export async function ReadFontAwesomeSvg(iconClass: string | null | undefined): Promise<string | null> {
    const parts = ParseFontAwesomeClass(iconClass);
    if (!parts) {
        return null;
    }
    const aliases = await loadAliasMap();
    for (const name of parts.Names) {
        const canonical = aliases.get(name) ?? name;
        const svg = (await readSvg(parts.Style, canonical)) ?? (parts.Style === 'solid' ? null : await readSvg('solid', canonical));
        if (svg) {
            return svg;
        }
    }
    return null;
}

function fontAwesomeRoot(): string {
    return dirname(createRequire(import.meta.url).resolve('@fortawesome/fontawesome-free/package.json'));
}

async function readSvg(style: FontAwesomeStyle, name: string): Promise<string | null> {
    try {
        return await readFile(join(fontAwesomeRoot(), 'svgs', style, `${name}.svg`), 'utf8');
    } catch {
        return null;
    }
}

/** Old name → current name, read once from the package metadata. */
function loadAliasMap(): Promise<Map<string, string>> {
    aliasMap ??= readFile(join(fontAwesomeRoot(), 'metadata', 'icon-families.json'), 'utf8').then((text) => {
        const families: Record<string, FontAwesomeFamilyEntry> = JSON.parse(text);
        const map = new Map<string, string>();
        for (const [name, entry] of Object.entries(families)) {
            for (const alias of entry.aliases?.names ?? []) {
                map.set(alias, name);
            }
        }
        return map;
    });
    return aliasMap;
}
```

- [ ] **Step 5: Run the tests and see them pass**

Run: `pnpm vitest run src/__tests__/font-awesome-icon.test.ts`. Expected: PASS. If `fa-regular fa-hammer` exists in regular, change that test to an icon that has no regular file (check `ls .../svgs/regular`).

- [ ] **Step 6: Export and commit**

Add `export * from './font-awesome-icon.js';` to `src/index.ts`. Run `pnpm run build`.

```bash
git add packages/TeamsAppManifest/package.json pnpm-lock.yaml packages/TeamsAppManifest/src/font-awesome-icon.ts packages/TeamsAppManifest/src/__tests__/font-awesome-icon.test.ts packages/TeamsAppManifest/src/index.ts
git commit -m "feat(teams-app-manifest): find the Font Awesome icon of an agent's icon class"
```

---

### Task 3: Agent logo reading

**Files:**
- Create: `packages/TeamsAppManifest/src/agent-logo.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/agent-logo.test.ts`

**Interfaces:**
- Produces:
  - `LOGO_TYPES` (`readonly ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']`), `type LogoType`
  - `interface LogoImage { Type: LogoType; Bytes: Uint8Array }`
  - `type LogoResult = { Ok: true; Logo: LogoImage } | { Ok: false; Reason: string }`
  - `interface LogoReadOptions { FetchFn?: typeof fetch; TimeoutMs?: number }`
  - `ReadAgentLogo(logoURL: string, options?: LogoReadOptions): Promise<LogoResult>`
  - `LOGO_TIMEOUT_MS = 5_000`, `MAX_LOGO_BYTES = 2 * 1024 * 1024`

- [ ] **Step 1: Write the failing tests**

```typescript
import { describe, expect, it, vi } from 'vitest';
import { MAX_LOGO_BYTES, ReadAgentLogo } from '../agent-logo.js';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function fakeFetch(response: Response): typeof fetch {
    return vi.fn(async () => response);
}

function withURL(response: Response, url: string): Response {
    Object.defineProperty(response, 'url', { value: url });
    return response;
}

describe('ReadAgentLogo', () => {
    it('reads a base64 data URL', async () => {
        const result = await ReadAgentLogo(`data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`);
        expect(result).toEqual({ Ok: true, Logo: { Type: 'image/png', Bytes: PNG_BYTES } });
    });

    it('reads an SVG data URL that is not base64', async () => {
        const result = await ReadAgentLogo(`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`);
        expect(result.Ok && new TextDecoder().decode(result.Logo.Bytes)).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>');
    });

    it('refuses a data URL of another type', async () => {
        const result = await ReadAgentLogo('data:text/html;base64,PGI+');
        expect(result.Ok).toBe(false);
    });

    it('downloads an https logo', async () => {
        const fetchFn = fakeFetch(new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }));
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn });
        expect(result).toEqual({ Ok: true, Logo: { Type: 'image/png', Bytes: PNG_BYTES } });
    });

    it('refuses an http URL without a request', async () => {
        const fetchFn = vi.fn();
        const result = await ReadAgentLogo('http://cdn.example.org/sage.png', { FetchFn: fetchFn });
        expect(result.Ok).toBe(false);
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('refuses a redirect to http', async () => {
        const response = withURL(new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }), 'http://cdn.example.org/sage.png');
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fakeFetch(response) });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('https') });
    });

    it('refuses a wrong content type', async () => {
        const result = await ReadAgentLogo('https://cdn.example.org/page', { FetchFn: fakeFetch(new Response('<html>', { headers: { 'content-type': 'text/html' } })) });
        expect(result.Ok).toBe(false);
    });

    it('refuses a logo larger than the limit', async () => {
        const big = new Uint8Array(MAX_LOGO_BYTES + 1);
        const result = await ReadAgentLogo('https://cdn.example.org/big.png', { FetchFn: fakeFetch(new Response(big, { headers: { 'content-type': 'image/png' } })) });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('2 MB') });
    });

    it('stops a slow download', async () => {
        const fetchFn = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }));
        const result = await ReadAgentLogo('https://cdn.example.org/slow.png', { FetchFn: fetchFn as typeof fetch, TimeoutMs: 10 });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('seconds') });
    });
});
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm vitest run src/__tests__/agent-logo.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Write the module**

```typescript
/**
 * @module @memberjunction/teams-app-manifest
 * @description Reads an agent logo from a data URL or an https URL, with a time and size limit.
 */

/** The image types an agent logo can have. */
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

/** A logo that was read. */
export interface LogoImage {
    Type: LogoType;
    Bytes: Uint8Array;
}

/** A logo, or why it could not be read. */
export type LogoResult = { Ok: true; Logo: LogoImage } | { Ok: false; Reason: string };

/** Options of {@link ReadAgentLogo}. Tests pass a fake fetch and a short timeout. */
export interface LogoReadOptions {
    FetchFn?: typeof fetch;
    TimeoutMs?: number;
}

/** A logo download stops after 5 seconds, so a slow host cannot hold up a package build or an icon request. */
export const LOGO_TIMEOUT_MS = 5_000;

/** A logo is at most 2 MB. An icon is 192×192, so a larger file is not a logo. */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

const DATA_URL = /^data:([^;,]+)((?:;[^;,]*)*?)(;base64)?,(.*)$/s;

/** Reads a logo. Only data URLs and https URLs are read; a redirect must stay on https. */
export async function ReadAgentLogo(logoURL: string, options: LogoReadOptions = {}): Promise<LogoResult> {
    const url = logoURL.trim();
    if (url.startsWith('data:')) {
        return readDataURL(url);
    }
    if (!url.startsWith('https://')) {
        return { Ok: false, Reason: 'The logo URL must start with https:// or data:.' };
    }
    return downloadLogo(url, options);
}

function readDataURL(url: string): LogoResult {
    const match = DATA_URL.exec(url);
    const type = match?.[1].toLowerCase() ?? '';
    if (!match || !isLogoType(type)) {
        return { Ok: false, Reason: 'The logo data URL is not a PNG, JPEG, GIF, WebP or SVG image.' };
    }
    const bytes = match[3] ? new Uint8Array(Buffer.from(match[4], 'base64')) : new TextEncoder().encode(decodeURIComponent(match[4]));
    return bytes.length > MAX_LOGO_BYTES ? tooLarge() : { Ok: true, Logo: { Type: type, Bytes: bytes } };
}

async function downloadLogo(url: string, options: LogoReadOptions): Promise<LogoResult> {
    const timeoutMs = options.TimeoutMs ?? LOGO_TIMEOUT_MS;
    try {
        const response = await (options.FetchFn ?? fetch)(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
        return await readResponse(url, response);
    } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            return { Ok: false, Reason: `The logo download took more than ${timeoutMs / 1000} seconds.` };
        }
        return { Ok: false, Reason: `The logo download failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}

async function readResponse(requestURL: string, response: Response): Promise<LogoResult> {
    if (!new URL(response.url || requestURL).protocol.startsWith('https')) {
        return { Ok: false, Reason: 'The logo URL redirected to a URL that does not use https.' };
    }
    if (!response.ok) {
        return { Ok: false, Reason: `The logo host answered ${response.status}.` };
    }
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!isLogoType(type)) {
        return { Ok: false, Reason: `The logo is not a PNG, JPEG, GIF, WebP or SVG image (content type "${type}").` };
    }
    const bytes = await readLimited(response);
    return bytes ? { Ok: true, Logo: { Type: type, Bytes: bytes } } : tooLarge();
}

/** Reads the body, and stops at the size limit. Null when the body is too large. */
async function readLimited(response: Response): Promise<Uint8Array | null> {
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > MAX_LOGO_BYTES || !response.body) {
        return declared > MAX_LOGO_BYTES ? null : new Uint8Array(0);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
        total += next.value.length;
        if (total > MAX_LOGO_BYTES) {
            await reader.cancel();
            return null;
        }
        chunks.push(next.value);
    }
    return new Uint8Array(Buffer.concat(chunks));
}

function isLogoType(type: string): type is LogoType {
    return (LOGO_TYPES as readonly string[]).includes(type);
}

function tooLarge(): LogoResult {
    return { Ok: false, Reason: 'The logo is larger than 2 MB.' };
}
```

- [ ] **Step 4: Run and see them pass**

Run: `pnpm vitest run src/__tests__/agent-logo.test.ts`. Expected: PASS.

- [ ] **Step 5: Export and commit**

Add `export * from './agent-logo.js';` to `src/index.ts`. Run `pnpm run build`.

```bash
git add packages/TeamsAppManifest/src/agent-logo.ts packages/TeamsAppManifest/src/__tests__/agent-logo.test.ts packages/TeamsAppManifest/src/index.ts
git commit -m "feat(teams-app-manifest): read agent logos with time, size and https limits"
```

---

### Task 4: Icon drawing, the icon rule and the cache

**Files:**
- Create: `packages/TeamsAppManifest/src/icon-render.ts`, `packages/TeamsAppManifest/src/agent-icons.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/agent-icons.test.ts`

**Interfaces:**
- Consumes: `ReadFontAwesomeSvg` (Task 2), `ReadAgentLogo`, `LogoImage`, `LogoReadOptions` (Task 3), `DefaultTeamsIconPaths`, `COLOR_ICON_SIZE`, `OUTLINE_ICON_SIZE` (`app-package.ts`).
- Produces (`agent-icons.ts`):
  - `type AgentIconSource = 'Logo' | 'FontAwesome' | 'MJ'`
  - `interface AgentIconRequest { AgentID: string; AgentName: string; LogoURL: string | null; IconClass: string | null; AccentColor: string | null }`
  - `interface AgentIcons { Color: Uint8Array; Outline: Uint8Array; Source: AgentIconSource }`
  - `DEFAULT_ICON_ACCENT = '#0076B6'`
  - `AgentIconCacheKey(request: Pick<AgentIconRequest, 'LogoURL' | 'IconClass' | 'AccentColor'>): string` — 16 hex characters.
  - `MakeAgentIcons(request: AgentIconRequest, options?: LogoReadOptions): Promise<AgentIcons>` — never throws.
  - `GetAgentIcons(request: AgentIconRequest, options?: LogoReadOptions): Promise<AgentIcons>` — cached per agent by key.
  - `DefaultAgentIcons(): Promise<AgentIcons>` — the MJ icons, `Source: 'MJ'`.
  - `LoadAgentIcons(agentID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<AgentIcons | null>` — null when the agent is not found.
- Produces (`icon-render.ts`): `LoadResvg()`, `RenderPng(svg: string, size: number): Promise<RenderedIcon | null>`, `interface RenderedIcon { Png: Uint8Array; Pixels: Uint8Array; Width: number; Height: number }`, `HasTransparentPixel(pixels: Uint8Array, width: number, height: number): boolean`.

- [ ] **Step 1: Write the failing tests**

```typescript
import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { DefaultTeamsIconPaths, ReadPngSize } from '../app-package.js';
import { AgentIconCacheKey, DefaultAgentIcons, GetAgentIcons, MakeAgentIcons, type AgentIconRequest } from '../agent-icons.js';
import { RenderPng } from '../icon-render.js';

const CIRCLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#C0392B"/></svg>';
const SQUARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#C0392B"/></svg>';

function svgDataURL(svg: string): string {
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function request(overrides: Partial<AgentIconRequest> = {}): AgentIconRequest {
    return { AgentID: 'AAAAAAAA-0000-0000-0000-000000000001', AgentName: 'Sage', LogoURL: null, IconClass: null, AccentColor: null, ...overrides };
}

/** The RGBA pixels of a PNG, drawn again at its own size. */
async function pixelsOf(png: Uint8Array, size: number): Promise<Uint8Array> {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image href="data:image/png;base64,${Buffer.from(png).toString('base64')}" width="${size}" height="${size}"/></svg>`;
    const rendered = await RenderPng(svg, size);
    if (!rendered) throw new Error('resvg did not load');
    return rendered.Pixels;
}

function onlyWhiteOrClear(pixels: Uint8Array): boolean {
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 0 && (pixels[i] < 250 || pixels[i + 1] < 250 || pixels[i + 2] < 250)) return false;
    }
    return true;
}

async function mjIcons(): Promise<{ Color: Uint8Array; Outline: Uint8Array }> {
    const paths = DefaultTeamsIconPaths();
    return { Color: new Uint8Array(await readFile(paths.Color)), Outline: new Uint8Array(await readFile(paths.Outline)) };
}

describe('MakeAgentIcons', () => {
    it('uses the logo before the Font Awesome icon', async () => {
        const icons = await MakeAgentIcons(request({ LogoURL: svgDataURL(CIRCLE_SVG), IconClass: 'fa-solid fa-hammer' }));
        expect(icons.Source).toBe('Logo');
        expect(ReadPngSize(icons.Color)).toEqual({ Width: 192, Height: 192 });
        expect(ReadPngSize(icons.Outline)).toEqual({ Width: 32, Height: 32 });
        expect(onlyWhiteOrClear(await pixelsOf(icons.Outline, 32))).toBe(true);
    });

    it('gives a logo with no transparent pixel the MJ outline icon', async () => {
        const icons = await MakeAgentIcons(request({ LogoURL: svgDataURL(SQUARE_SVG) }));
        expect(icons.Source).toBe('Logo');
        expect(Buffer.from(icons.Outline).equals(Buffer.from((await mjIcons()).Outline))).toBe(true);
    });

    it('uses the Font Awesome icon when there is no logo', async () => {
        const icons = await MakeAgentIcons(request({ IconClass: 'fa-solid fa-hammer', AccentColor: '#6D28D9' }));
        expect(icons.Source).toBe('FontAwesome');
        expect(ReadPngSize(icons.Color)).toEqual({ Width: 192, Height: 192 });
        const color = await pixelsOf(icons.Color, 192);
        expect([color[0], color[1], color[2], color[3]]).toEqual([0x6d, 0x28, 0xd9, 255]);
        expect(onlyWhiteOrClear(await pixelsOf(icons.Outline, 32))).toBe(true);
    });

    it('uses the next source when the logo cannot be read', async () => {
        const icons = await MakeAgentIcons(request({ LogoURL: 'http://example.org/logo.png', IconClass: 'fa-solid fa-hammer' }));
        expect(icons.Source).toBe('FontAwesome');
    });

    it('uses the MJ icons for a custom class', async () => {
        const icons = await MakeAgentIcons(request({ IconClass: 'mj-icon-betty' }));
        const mj = await mjIcons();
        expect(icons.Source).toBe('MJ');
        expect(Buffer.from(icons.Color).equals(Buffer.from(mj.Color))).toBe(true);
    });
});

describe('AgentIconCacheKey', () => {
    it('changes when the logo, the class or the accent color changes', () => {
        const base = AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: null });
        expect(base).toMatch(/^[0-9a-f]{16}$/);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: '#0076B6' })).toBe(base);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-gear', AccentColor: null })).not.toBe(base);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: '#6D28D9' })).not.toBe(base);
        expect(AgentIconCacheKey({ LogoURL: 'https://x.org/a.png', IconClass: 'fa-solid fa-hammer', AccentColor: null })).not.toBe(base);
    });
});

describe('GetAgentIcons', () => {
    it('downloads an https logo once while the key stays the same', async () => {
        const png = (await mjIcons()).Color;
        const fetchFn = vi.fn(async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
        const agent = request({ AgentID: 'AAAAAAAA-0000-0000-0000-0000000000AA', LogoURL: 'https://cdn.example.org/a.png' });
        await GetAgentIcons(agent, { FetchFn: fetchFn });
        await GetAgentIcons(agent, { FetchFn: fetchFn });
        expect(fetchFn).toHaveBeenCalledTimes(1);
        await GetAgentIcons({ ...agent, LogoURL: 'https://cdn.example.org/b.png' }, { FetchFn: fetchFn });
        expect(fetchFn).toHaveBeenCalledTimes(2);
    });
});

describe('DefaultAgentIcons', () => {
    it('returns the MJ icons', async () => {
        const icons = await DefaultAgentIcons();
        expect(icons.Source).toBe('MJ');
        expect(Buffer.from(icons.Outline).equals(Buffer.from((await mjIcons()).Outline))).toBe(true);
    });
});
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm vitest run src/__tests__/agent-icons.test.ts`. Expected: FAIL, modules not found.

- [ ] **Step 3: Write `icon-render.ts`**

```typescript
/**
 * @module @memberjunction/teams-app-manifest
 * @description Draws SVG to PNG with @resvg/resvg-js, loaded once.
 */

import { LogWarning } from '@memberjunction/core';

type ResvgModule = typeof import('@resvg/resvg-js');

/** A drawn PNG with its RGBA pixels. */
export interface RenderedIcon {
    Png: Uint8Array;
    Pixels: Uint8Array;
    Width: number;
    Height: number;
}

/** A pixel with alpha at or above this value counts as opaque. Edges of a scaled image are a little below 255. */
const OPAQUE_ALPHA = 250;

let resvgModule: Promise<ResvgModule | null> | null = null;

/**
 * Loads @resvg/resvg-js once. It is a native binary that can be missing on a platform, and a static
 * import would then stop MJAPI and the CLI at start. Null when it cannot load: bots then use the MJ icons.
 */
export function LoadResvg(): Promise<ResvgModule | null> {
    resvgModule ??= import('@resvg/resvg-js').then(
        (module) => module,
        (error: unknown) => {
            LogWarning(`Agent icons are off, because @resvg/resvg-js could not load: ${error instanceof Error ? error.message : String(error)}. Bots use the MJ icons.`);
            return null;
        },
    );
    return resvgModule;
}

/** Draws an SVG at `size` × `size` on a transparent background. Null when resvg is not available. */
export async function RenderPng(svg: string, size: number): Promise<RenderedIcon | null> {
    const resvg = await LoadResvg();
    if (!resvg) {
        return null;
    }
    const image = new resvg.Resvg(svg, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } }).render();
    return { Png: new Uint8Array(image.asPng()), Pixels: new Uint8Array(image.pixels), Width: image.width, Height: image.height };
}

/**
 * True when the drawn image has a pixel that is not opaque inside the box of its visible pixels, one pixel
 * in from each edge. A logo that fills its box (a photo, a square) has none, so its shape is not an outline.
 */
export function HasTransparentPixel(pixels: Uint8Array, width: number, height: number): boolean {
    const box = visibleBox(pixels, width, height);
    if (!box) {
        return false;
    }
    for (let y = box.Top + 1; y < box.Bottom; y++) {
        for (let x = box.Left + 1; x < box.Right; x++) {
            if (pixels[(y * width + x) * 4 + 3] < OPAQUE_ALPHA) {
                return true;
            }
        }
    }
    return false;
}

function visibleBox(pixels: Uint8Array, width: number, height: number): { Left: number; Top: number; Right: number; Bottom: number } | null {
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (pixels[(y * width + x) * 4 + 3] > 0) {
                left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
            }
        }
    }
    return right < 0 ? null : { Left: left, Top: top, Right: right, Bottom: bottom };
}
```

- [ ] **Step 4: Write `agent-icons.ts`**

```typescript
/**
 * @module @memberjunction/teams-app-manifest
 * @description Makes the Teams and Slack icons of an agent: its logo, else its Font Awesome icon, else the MJ icons.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LogWarning, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MessagingBotEngine } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseSingleton, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { COLOR_ICON_SIZE, DefaultTeamsIconPaths, OUTLINE_ICON_SIZE } from './app-package.js';
import { ReadAgentLogo, type LogoImage, type LogoReadOptions } from './agent-logo.js';
import { ReadFontAwesomeSvg } from './font-awesome-icon.js';
import { HasTransparentPixel, RenderPng } from './icon-render.js';

/** Where an agent icon comes from. */
export type AgentIconSource = 'Logo' | 'FontAwesome' | 'MJ';

/** The agent values an icon is made from. */
export interface AgentIconRequest {
    AgentID: string;
    AgentName: string;
    LogoURL: string | null;
    IconClass: string | null;
    /** `#RRGGBB`, the publisher accent color. Other values use {@link DEFAULT_ICON_ACCENT}. */
    AccentColor: string | null;
}

/** The color icon (192×192), the outline icon (32×32) and their source. */
export interface AgentIcons {
    Color: Uint8Array;
    Outline: Uint8Array;
    Source: AgentIconSource;
}

/** The background of a Font Awesome color icon when the publisher has no accent color: MJ blue. */
export const DEFAULT_ICON_ACCENT = '#0076B6';

/** The cache key has 16 hex characters (64 bits), enough to tell icon versions apart in a URL. */
const CACHE_KEY_LENGTH = 16;

/** The Font Awesome glyph is 112 px in the 192 px color icon, inside Teams's 96-120 px symbol area. */
const COLOR_GLYPH_SIZE = 112;

/** The outline glyph keeps a 2 px margin in the 32 px outline icon, so Teams does not cut its edges. */
const OUTLINE_MARGIN = 2;

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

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

/** The icons of an agent, made again only when {@link AgentIconCacheKey} changes. */
export function GetAgentIcons(request: AgentIconRequest, options: LogoReadOptions = {}): Promise<AgentIcons> {
    return AgentIconCache.Instance.Get(request, () => MakeAgentIcons(request, options));
}

/** The MJ icons. */
export async function DefaultAgentIcons(): Promise<AgentIcons> {
    const paths = DefaultTeamsIconPaths();
    const [color, outline] = await Promise.all([readFile(paths.Color), readFile(paths.Outline)]);
    return { Color: new Uint8Array(color), Outline: new Uint8Array(outline), Source: 'MJ' };
}

/** The icons of an agent, read as `contextUser`. Null when the agent is not found. */
export async function LoadAgentIcons(agentID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<AgentIcons | null> {
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    await MessagingBotEngine.Instance.Config(false, contextUser, provider);
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID));
    if (!agent) {
        return null;
    }
    return GetAgentIcons({
        AgentID: agent.ID,
        AgentName: agent.Name ?? 'Agent',
        LogoURL: agent.LogoURL ?? null,
        IconClass: agent.IconClass ?? null,
        AccentColor: MessagingBotEngine.Instance.TeamsPublisherDetails?.AccentColor ?? null,
    });
}

/** One cache entry for each agent. */
class AgentIconCache extends BaseSingleton<AgentIconCache> {
    protected constructor() {
        super();
    }

    public static get Instance(): AgentIconCache {
        return super.getInstance<AgentIconCache>();
    }

    private readonly entries = new UUIDMap<{ Key: string; Icons: Promise<AgentIcons> }>();

    public Get(request: AgentIconRequest, make: () => Promise<AgentIcons>): Promise<AgentIcons> {
        const key = AgentIconCacheKey(request);
        const entry = this.entries.Get(request.AgentID);
        if (entry?.Key === key) {
            return entry.Icons;
        }
        const icons = make();
        this.entries.Set(request.AgentID, { Key: key, Icons: icons });
        return icons;
    }
}

async function iconsFromLogo(request: AgentIconRequest, options: LogoReadOptions): Promise<AgentIcons | null> {
    if (!request.LogoURL?.trim()) {
        return null;
    }
    const result = await ReadAgentLogo(request.LogoURL, options);
    if (!result.Ok) {
        LogWarning(`Agent icon for ${request.AgentName}: ${result.Reason} Using the next icon source.`);
        return null;
    }
    const color = await RenderPng(logoSvg(result.Logo, COLOR_ICON_SIZE, 0, false), COLOR_ICON_SIZE);
    if (!color) {
        return null;
    }
    const outline = HasTransparentPixel(color.Pixels, color.Width, color.Height)
        ? (await RenderPng(logoSvg(result.Logo, OUTLINE_ICON_SIZE, OUTLINE_MARGIN, true), OUTLINE_ICON_SIZE))?.Png
        : (await DefaultAgentIcons()).Outline;
    return outline ? { Color: color.Png, Outline: outline, Source: 'Logo' } : null;
}

async function iconsFromFontAwesome(request: AgentIconRequest): Promise<AgentIcons | null> {
    const svg = await ReadFontAwesomeSvg(request.IconClass);
    if (!svg) {
        return null;
    }
    const glyph = parseGlyph(svg);
    const colorMargin = (COLOR_ICON_SIZE - COLOR_GLYPH_SIZE) / 2;
    const color = await RenderPng(glyphSvg(glyph, COLOR_ICON_SIZE, colorMargin, accentOf(request.AccentColor)), COLOR_ICON_SIZE);
    const outline = await RenderPng(glyphSvg(glyph, OUTLINE_ICON_SIZE, OUTLINE_MARGIN, null), OUTLINE_ICON_SIZE);
    return color && outline ? { Color: color.Png, Outline: outline.Png, Source: 'FontAwesome' } : null;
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
function glyphSvg(glyph: { ViewBox: string; Body: string }, size: number, margin: number, background: string | null): string {
    const inner = size - margin * 2;
    const backgroundRect = background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${backgroundRect}`
        + `<svg x="${margin}" y="${margin}" width="${inner}" height="${inner}" viewBox="${glyph.ViewBox}" preserveAspectRatio="xMidYMid meet">`
        + `<g fill="#FFFFFF">${glyph.Body}</g></svg></svg>`;
}

/** The viewBox and the inner elements of a Font Awesome SVG file. */
function parseGlyph(svg: string): { ViewBox: string; Body: string } {
    const clean = svg.replace(/<!--[\s\S]*?-->/g, '');
    const viewBox = /viewBox="([^"]+)"/.exec(clean)?.[1] ?? '0 0 512 512';
    const start = clean.indexOf('>', clean.indexOf('<svg')) + 1;
    const end = clean.lastIndexOf('</svg>');
    return { ViewBox: viewBox, Body: clean.slice(start, end) };
}

function accentOf(color: string | null | undefined): string {
    const value = color?.trim() ?? '';
    return HEX_COLOR.test(value) ? value.toUpperCase() : DEFAULT_ICON_ACCENT;
}
```

Note: `accentOf` upper-cases the color so `#0076b6` and `#0076B6` give the same key.

- [ ] **Step 5: Run and see them pass**

Run: `pnpm vitest run src/__tests__/agent-icons.test.ts`. Expected: PASS. If the outline filter gives non-white pixels, check that resvg applies `feFlood` + `feComposite`; if it does not, draw the outline in white with an SVG `<mask>` that uses the logo as a luminance-free alpha mask (`mask-type="alpha"`) and keep the test.

- [ ] **Step 6: Run the whole package suite, export and commit**

Add `export * from './icon-render.js';` and `export * from './agent-icons.js';` to `src/index.ts`. Run `pnpm run build && pnpm test`.

```bash
git add packages/TeamsAppManifest/src/icon-render.ts packages/TeamsAppManifest/src/agent-icons.ts packages/TeamsAppManifest/src/__tests__/agent-icons.test.ts packages/TeamsAppManifest/src/index.ts
git commit -m "feat(teams-app-manifest): make agent icons from the logo or the Font Awesome icon"
```

---

### Task 5: Agent icons in the app package

**Files:**
- Modify: `packages/TeamsAppManifest/src/messaging-bot-package.ts`
- Modify: `packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts`
- Modify: `packages/MJCLI/src/commands/teams/manifest.ts` (flag texts)

**Interfaces:**
- Consumes: `LoadAgentIcons`, `AgentIcons` (Task 4).
- Produces: `MessagingBotPackageInput.AgentIcons: { Color: Uint8Array; Outline: Uint8Array } | null`. Order: `Overrides` icon, else `AgentIcons`, else `DefaultIcons`.

- [ ] **Step 1: Write the failing tests**

In `messaging-bot-package.test.ts`, add `AgentIcons: null,` to the `input()` defaults and add:

```typescript
it('puts the agent icons in the package', () => {
    const agentIcons = { Color: png(192), Outline: png(32) };
    agentIcons.Color[32] = 7;
    const content = BuildMessagingBotPackageContent(input({ AgentIcons: agentIcons }));
    expect(content.ColorIcon).toBe(agentIcons.Color);
    expect(content.OutlineIcon).toBe(agentIcons.Outline);
});

it('lets the CLI icons win over the agent icons', () => {
    const cliColor = png(192);
    const content = BuildMessagingBotPackageContent(input({ AgentIcons: { Color: png(192), Outline: png(32) }, Overrides: { ColorIcon: cliColor } }));
    expect(content.ColorIcon).toBe(cliColor);
});
```

In the `BuildMessagingBotAppPackage` tests, mock `../agent-icons.js` `LoadAgentIcons` (`vi.mock('../agent-icons.js', () => ({ LoadAgentIcons: vi.fn(async () => ({ Color: png192, Outline: png32, Source: 'FontAwesome' })) }))`, with the PNGs made in `vi.hoisted`) and add a test that an agent bot's zip build calls `LoadAgentIcons` with the bot's agent ID and that `content.ColorIcon` is the mocked color icon; and that the main bot does not call it.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm vitest run src/__tests__/messaging-bot-package.test.ts`. Expected: FAIL (`AgentIcons` not used; `LoadAgentIcons` not called).

- [ ] **Step 3: Change the package step**

In `MessagingBotPackageInput`, add:

```typescript
    /** The agent's icons. Null for the main bot. */
    AgentIcons: { Color: Uint8Array; Outline: Uint8Array } | null;
```

In `BuildMessagingBotPackageContent`:

```typescript
    const colorIcon = input.Overrides.ColorIcon ?? input.AgentIcons?.Color ?? input.DefaultIcons.Color;
    const outlineIcon = input.Overrides.OutlineIcon ?? input.AgentIcons?.Outline ?? input.DefaultIcons.Outline;
```

In `BuildMessagingBotAppPackage`, before building, add `const agentIcons = bot.AgentID ? await LoadAgentIcons(bot.AgentID, contextUser, provider) : null;` and pass `AgentIcons: agentIcons`. Import `LoadAgentIcons` from `./agent-icons.js`. Update the JSDoc of `BuildMessagingBotPackageContent` to say: icons are the override, else the agent icons, else the MJ icons.

- [ ] **Step 4: Change the CLI flag texts**

In `packages/MJCLI/src/commands/teams/manifest.ts`:
- `'color-icon'`: `"Path of a 192x192 color PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon"`
- `'outline-icon'`: `"Path of a 32x32 white-on-transparent PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon"`

Find any other caller of `BuildMessagingBotPackageContent` (`git grep -n BuildMessagingBotPackageContent -- packages`) and pass `AgentIcons: null` where it builds without records (the CLI flags-only mode). Search `packages/MJCLI` docs/README for the old flag text and update it.

- [ ] **Step 5: Run and see them pass; build**

```bash
cd packages/TeamsAppManifest && pnpm test && pnpm run build
cd ../MJCLI && pnpm run build && pnpm test 2>&1 | tail -5
```

- [ ] **Step 6: Commit**

```bash
git add packages/TeamsAppManifest/src/messaging-bot-package.ts packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts packages/MJCLI/src/commands/teams/manifest.ts
git commit -m "feat(teams-app-manifest): put the agent icons in agent bot app packages"
```

(Add any MJCLI doc file you changed to `git add`.)

---

### Task 6: Server: bot states and the GetIcon operation

**Files:**
- Modify: `packages/MJServer/src/operations/messaging-bot-operation-helpers.ts`
- Modify: `packages/MJServer/src/operations/messaging-bot-server-context.ts`
- Modify: `packages/MJServer/src/operations/MessagingBotOperations.ts`
- Modify: `packages/MJServer/src/index.ts`
- Test: `packages/MJServer/src/__tests__/MessagingBotOperations.test.ts`, `packages/MJServer/src/__tests__/messaging-bot-operation-helpers.test.ts`

**Interfaces:**
- Consumes: `MessagingBotsBotState`, `MessagingBotsGetIconOperation` and its types (Task 1); `LoadAgentIcons`, `DefaultAgentIcons` (Task 4).
- Produces:
  - `ReadBotStates(details: Record<string, unknown> | undefined): MessagingBotsBotState[]`
  - `interface TeamsHealth { Details?: Record<string, unknown> }`; `MessagingBotServerSettings.GetTeamsHealth?: () => Promise<TeamsHealth | null>`; `MessagingBotServerContext.GetTeamsHealth(): Promise<TeamsHealth | null>`
  - `MESSAGING_BOTS_GET_ICON_KEY = 'MessagingBots.GetIcon'`, class `MessagingBotsGetIconServerOperation`

- [ ] **Step 1: Write the failing tests**

In `messaging-bot-operation-helpers.test.ts`:

```typescript
describe('ReadBotStates', () => {
    it('reads the bots of the Teams health details', () => {
        expect(ReadBotStates({ bots: [
            { Name: 'MJ Bot', Path: null, State: 'Running' },
            { Name: 'Sage', Path: 'sage', State: 'Failed', Reason: 'The login failed.' },
        ] })).toEqual([
            { Path: null, State: 'Running', Reason: null },
            { Path: 'sage', State: 'Failed', Reason: 'The login failed.' },
        ]);
    });

    it('skips items with a wrong shape and returns an empty list for bad details', () => {
        expect(ReadBotStates({ bots: [{ Path: 3, State: 'Running' }, { Path: 'x', State: 'Sleeping' }, 'text'] })).toEqual([]);
        expect(ReadBotStates({ bots: 'none' })).toEqual([]);
        expect(ReadBotStates(undefined)).toEqual([]);
    });
});
```

In `MessagingBotOperations.test.ts`:
- Extend the `@memberjunction/teams-app-manifest` mock with `LoadAgentIcons: vi.fn(async (agentID: string) => (agentID === SAGE_ID ? { Color: new Uint8Array([1, 2, 3]), Outline: new Uint8Array([4]), Source: 'FontAwesome' } : null))` and `DefaultAgentIcons: vi.fn(async () => ({ Color: new Uint8Array([9]), Outline: new Uint8Array([8]), Source: 'MJ' }))`.
- Add a `health` value to the hoisted `state` (`health: null as { Details?: Record<string, unknown> } | null`), reset it in `beforeEach`, and add `GetTeamsHealth: async () => state.health` to the `Configure` call.
- Change the first `GetSetupInfo` test's expected output to include `BotStates: []`.
- Add:

```typescript
it('returns the live bot states from the Teams health check', async () => {
    state.health = { Details: { bots: [{ Name: 'Sage', Path: 'sage', State: 'Failed', Reason: 'The login failed.' }] } };
    const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
    expect(result.Output?.BotStates).toEqual([{ Path: 'sage', State: 'Failed', Reason: 'The login failed.' }]);
});

it('returns no bot states when the health check fails', async () => {
    MessagingBotServerContext.Instance.Configure({
        GetTeamsExtension: () => FindTeamsExtension(state.extensions, {}),
        EndpointURL: (subpath) => `https://api.example.org/api${subpath}`,
        GetTeamsHealth: async () => { throw new Error('down'); },
    });
    const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
    expect(result.Output?.BotStates).toEqual([]);
});
```

(Restore the normal `Configure` in `beforeEach` so the second test does not leak.)

```typescript
describe('MessagingBots.GetIcon', () => {
    it('returns the agent color icon and its source', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: SAGE_ID }, context(READ_ONLY));
        expect(result.Output).toEqual({ PngBase64: Buffer.from([1, 2, 3]).toString('base64'), Source: 'FontAwesome' });
    });

    it('returns the MJ icon when no agent is given', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({}, context(READ_ONLY));
        expect(result.Output).toEqual({ PngBase64: Buffer.from([9]).toString('base64'), Source: 'MJ' });
    });

    it('refuses an unknown agent', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: OTHER_APP_ID }, context(READ_ONLY));
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('The agent was not found.');
    });

    it('refuses a caller without read permission', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: SAGE_ID }, context({ ...READ_ONLY, CanRead: false }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});
```

Check how a thrown error appears in `ExecuteServer` results in the existing tests (for example the `BuildAppPackage` error test) and match that field (`ErrorMessage`) in the "unknown agent" test.

- [ ] **Step 2: Run and see them fail**

Run: `cd packages/MJServer && pnpm vitest run src/__tests__/MessagingBotOperations.test.ts src/__tests__/messaging-bot-operation-helpers.test.ts`. Expected: FAIL (missing exports, missing `BotStates`).

- [ ] **Step 3: Write `ReadBotStates`**

In `messaging-bot-operation-helpers.ts` (import the type `MessagingBotsBotState` from `@memberjunction/core-entities`):

```typescript
const BOT_STATE_VALUES: ReadonlySet<string> = new Set(['Running', 'Disabled', 'Failed']);

/** The bot states in the Teams extension health details (`Details.bots`). Items with a wrong shape are skipped. */
export function ReadBotStates(details: Record<string, unknown> | undefined): MessagingBotsBotState[] {
    const bots = details?.bots;
    return Array.isArray(bots) ? bots.flatMap((item: unknown) => toBotState(item)) : [];
}

function toBotState(item: unknown): MessagingBotsBotState[] {
    if (typeof item !== 'object' || item === null) {
        return [];
    }
    const { Path: path, State: state, Reason: reason } = item as Record<string, unknown>;
    if (!(path === null || typeof path === 'string') || !isBotStateValue(state)) {
        return [];
    }
    return [{ Path: path, State: state, Reason: typeof reason === 'string' ? reason : null }];
}

function isBotStateValue(value: unknown): value is MessagingBotsBotState['State'] {
    return typeof value === 'string' && BOT_STATE_VALUES.has(value);
}
```

- [ ] **Step 4: Add `GetTeamsHealth` to the server context**

In `messaging-bot-server-context.ts`:

```typescript
/** The part of an extension health result that the operations read. */
export interface TeamsHealth {
    Details?: Record<string, unknown>;
}
```

Add to `MessagingBotServerSettings`:

```typescript
    /** The health check of the running Teams extension, or null when it is not running. */
    GetTeamsHealth?: () => Promise<TeamsHealth | null>;
```

Add the method:

```typescript
    /** The health check of the running Teams extension, or null. */
    public async GetTeamsHealth(): Promise<TeamsHealth | null> {
        return this.settings.GetTeamsHealth ? this.settings.GetTeamsHealth() : null;
    }
```

- [ ] **Step 5: Change `GetSetupInfo` and add `GetIcon`**

In `MessagingBotOperations.ts`:
- Add `BotStates: teams ? await readBotStates() : [],` to the `GetSetupInfo` output.
- Add:

```typescript
export const MESSAGING_BOTS_GET_ICON_KEY = 'MessagingBots.GetIcon';

/** The live bot states, or an empty list when the health check cannot be read. */
async function readBotStates(): Promise<MessagingBotsBotState[]> {
  try {
    return ReadBotStates((await MessagingBotServerContext.Instance.GetTeamsHealth())?.Details);
  } catch (error) {
    LogError(`MessagingBots.GetSetupInfo: could not read the Teams bot states: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** Returns the color icon that Teams and Slack get for an agent, or the MJ icon. Needs read permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_GET_ICON_KEY)
export class MessagingBotsGetIconServerOperation extends MessagingBotsGetIconOperation {
  protected override async Authorize(_input: MessagingBotsGetIconInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'read');
  }

  protected override async InternalExecute(input: MessagingBotsGetIconInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsGetIconOutput> {
    const icons = input.AgentID ? await LoadAgentIcons(input.AgentID, user, provider) : await DefaultAgentIcons();
    if (!icons) {
      throw new Error('The agent was not found.');
    }
    return { PngBase64: Buffer.from(icons.Color).toString('base64'), Source: icons.Source };
  }
}
```

Import `LogError` from `@memberjunction/core`, `LoadAgentIcons` and `DefaultAgentIcons` from `@memberjunction/teams-app-manifest`, `ReadBotStates` from the helpers, and `MessagingBotsGetIconOperation`, `type MessagingBotsBotState`, `type MessagingBotsGetIconInput`, `type MessagingBotsGetIconOutput` from `@memberjunction/core-entities`.

- [ ] **Step 6: Wire the health check in `index.ts`**

In the `MessagingBotServerContext.Instance.Configure({...})` call, add:

```typescript
  GetTeamsHealth: async () => {
    const teams = GetServerExtensionLoader()?.Extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    return teams ? teams.Instance.HealthCheck() : null;
  },
```

Import `TEAMS_EXTENSION_DRIVER_CLASS` from `./operations/messaging-bot-operation-helpers.js` next to `FindTeamsExtension`.

- [ ] **Step 7: Run tests and build**

```bash
cd packages/MJServer && pnpm vitest run src/__tests__/MessagingBotOperations.test.ts src/__tests__/messaging-bot-operation-helpers.test.ts && pnpm run build && pnpm test 2>&1 | tail -5
```

- [ ] **Step 8: Commit**

```bash
git add packages/MJServer/src/operations/messaging-bot-operation-helpers.ts packages/MJServer/src/operations/messaging-bot-server-context.ts packages/MJServer/src/operations/MessagingBotOperations.ts packages/MJServer/src/index.ts packages/MJServer/src/__tests__/MessagingBotOperations.test.ts packages/MJServer/src/__tests__/messaging-bot-operation-helpers.test.ts
git commit -m "feat(server): return live Teams bot states and agent icons from the MessagingBots operations"
```

---

### Task 7: Slack agent icons

**Files:**
- Create: `packages/MessagingAdapters/src/slack/slack-agent-icon-route.ts`
- Modify: `packages/MessagingAdapters/src/slack/SlackAdapter.ts`, `packages/MessagingAdapters/src/slack/SlackMessagingExtension.ts`, `packages/MessagingAdapters/src/index.ts` (export the new module if the package exports its slack modules)
- Test: `packages/MessagingAdapters/src/__tests__/slack-agent-icon-route.test.ts`, `packages/MessagingAdapters/src/__tests__/SlackAdapter.test.ts`

**Interfaces:**
- Consumes: `AgentIconCacheKey`, `GetAgentIcons`, `AgentIconRequest`, `AgentIcons` (Task 4).
- Produces:
  - `interface AgentIconAgent { ID: string; Name: string; LogoURL: string | null; IconClass: string | null }`
  - `interface AgentIconRouteDeps { FindActiveAgent: (agentID: string) => AgentIconAgent | null; AccentColor: () => string | null; GetIcons: (request: AgentIconRequest) => Promise<AgentIcons> }`
  - `AgentIconRequestFor(agent: AgentIconAgent, accentColor: string | null): AgentIconRequest`
  - `AgentIconURL(baseURL: string, agent: AgentIconAgent, accentColor: string | null): string`
  - `AgentIconBaseURL(publicUrl: string | undefined, apiRootPath: string | undefined, rootPath: string): string | null`
  - `CreateAgentIconHandler(deps: AgentIconRouteDeps): RequestHandler`
  - `AGENT_ICON_MAX_AGE_SECONDS = 86_400`
  - `SlackAdapter.UseAgentIconRoute(baseURL: string | null): Promise<void>`, `SlackAdapter.IconAccentColor(): string | null`

- [ ] **Step 1: Write the failing route tests**

Read `src/__tests__/slack-routes.test.ts` and use the same way to call an Express handler (fake `req`/`res` or a real app). Tests:

```typescript
import { describe, expect, it, vi } from 'vitest';
import { AgentIconBaseURL, AgentIconURL, CreateAgentIconHandler, type AgentIconAgent } from '../slack/slack-agent-icon-route.js';

const SAGE: AgentIconAgent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', LogoURL: null, IconClass: 'fa-solid fa-brain' };

describe('AgentIconBaseURL', () => {
    it('builds the icon route URL under the public URL', () => {
        expect(AgentIconBaseURL('https://mj.example.org/api', '/api', '/api/webhook/slack')).toBe('https://mj.example.org/api/webhook/slack/agent-icons');
        expect(AgentIconBaseURL('https://mj.example.org/', '', '/webhook/slack')).toBe('https://mj.example.org/webhook/slack/agent-icons');
    });

    it('returns null when the public URL is not https', () => {
        expect(AgentIconBaseURL('http://localhost:4001', '', '/webhook/slack')).toBeNull();
        expect(AgentIconBaseURL(undefined, '', '/webhook/slack')).toBeNull();
    });
});

describe('AgentIconURL', () => {
    it('adds the agent ID and the cache key', () => {
        expect(AgentIconURL('https://mj.example.org/webhook/slack/agent-icons', SAGE, null))
            .toMatch(/^https:\/\/mj\.example\.org\/webhook\/slack\/agent-icons\/AAAAAAAA-0000-0000-0000-000000000001\.png\?v=[0-9a-f]{16}$/);
    });
});

describe('CreateAgentIconHandler', () => {
    // deps: FindActiveAgent returns SAGE for its ID (UUIDsEqual), else null; GetIcons returns Color [1,2,3]
    it('returns the color PNG with a cache header for an active agent', async () => { /* GET /<SAGE.ID>.png → 200, image/png, public, max-age=86400, body bytes 1,2,3 */ });
    it('returns 404 for an unknown or inactive agent', async () => { /* FindActiveAgent → null → 404 */ });
    it('returns 404 for a file name that is not <uuid>.png', async () => { /* "abc.png", "<uuid>.jpg" → 404, GetIcons not called */ });
});
```

Write the three handler tests in full in the style of `slack-routes.test.ts`.

- [ ] **Step 2: Write the failing adapter test**

In `SlackAdapter.test.ts`, find how an existing test checks the `username` / `icon_url` sent to Slack, and add:
- after `await adapter.UseAgentIconRoute('https://mj.example.org/webhook/slack/agent-icons')`, a reply for an agent sends `icon_url` that matches `^https://mj\.example\.org/webhook/slack/agent-icons/<agent ID>\.png\?v=[0-9a-f]{16}$`;
- with `UseAgentIconRoute(null)` and an agent `LogoURL` `https://cdn.example.org/sage.png`, `icon_url` is that logo;
- with `UseAgentIconRoute(null)` and `LogoURL` `http://cdn.example.org/sage.png`, there is no `icon_url`.

Mock `MessagingBotEngine.Instance` (`Config`, `TeamsPublisherDetails`) the same way other MessagingAdapters tests mock core-entities engines.

- [ ] **Step 3: Run and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/slack-agent-icon-route.test.ts src/__tests__/SlackAdapter.test.ts`. Expected: FAIL.

- [ ] **Step 4: Write `slack-agent-icon-route.ts`**

```typescript
/**
 * The public Slack agent icon route: `GET {RootPath}/agent-icons/<agentID>.png?v=<key>`. Slack downloads
 * `icon_url` images with no login, so the route is public. It serves only active agents.
 */
import type { Request, RequestHandler, Response } from 'express';
import { AgentIconCacheKey, type AgentIconRequest, type AgentIcons } from '@memberjunction/teams-app-manifest';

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

/**
 * The public URL of the icon route, or null when MJAPI's public URL does not use https (Slack needs https).
 * `rootPath` is the mounted path, which already holds `apiRootPath`; `publicUrl` also holds it.
 */
export function AgentIconBaseURL(publicUrl: string | undefined, apiRootPath: string | undefined, rootPath: string): string | null {
    if (!publicUrl?.startsWith('https://')) {
        return null;
    }
    const prefix = (apiRootPath ?? '').replace(/\/+$/, '');
    const relative = prefix && rootPath.startsWith(prefix) ? rootPath.slice(prefix.length) : rootPath;
    return `${publicUrl.replace(/\/+$/, '')}${relative}${AGENT_ICON_ROUTE_SEGMENT}`;
}

/** Serves the 192×192 color icon of an active agent, else 404. */
export function CreateAgentIconHandler(deps: AgentIconRouteDeps): RequestHandler {
    return async (req: Request, res: Response): Promise<void> => {
        const match = ICON_FILE.exec(String(req.params.file ?? ''));
        const agent = match ? deps.FindActiveAgent(match[1]) : null;
        if (!agent) {
            res.status(404).end();
            return;
        }
        const icons = await deps.GetIcons(AgentIconRequestFor(agent, deps.AccentColor()));
        res.status(200)
            .set({ 'Content-Type': 'image/png', 'Cache-Control': `public, max-age=${AGENT_ICON_MAX_AGE_SECONDS}` })
            .send(Buffer.from(icons.Color));
    };
}
```

- [ ] **Step 5: Change the Slack adapter**

In `SlackAdapter.ts`:

```typescript
    /** The public URL of the agent icon route, or null to send the agent's https logo. */
    private agentIconBaseURL: string | null = null;

    /**
     * Sends agent icons from MJAPI's icon route (`baseURL`), or the agent's https logo when null.
     * Loads the publisher details for the icon color.
     */
    public async UseAgentIconRoute(baseURL: string | null): Promise<void> {
        if (baseURL) {
            try {
                await MessagingBotEngine.Instance.Config(false, this.fallbackContextUser ?? undefined);
            } catch (error) {
                LogWarning(`Slack: agent icons use the default color, because the Teams publisher details could not load: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        this.agentIconBaseURL = baseURL;
    }

    /** The publisher accent color, or null. */
    public IconAccentColor(): string | null {
        try {
            return MessagingBotEngine.Instance.TeamsPublisherDetails?.AccentColor ?? null;
        } catch {
            return null;
        }
    }

    protected override buildAgentIdentity(agent: MJAIAgentEntityExtended): AgentIdentity {
        if (!this.agentIconBaseURL) {
            return super.buildAgentIdentity(agent);
        }
        const iconAgent = { ID: agent.ID, Name: agent.Name ?? 'Agent', LogoURL: agent.LogoURL ?? null, IconClass: agent.IconClass ?? null };
        return { Name: iconAgent.Name, IconURL: AgentIconURL(this.agentIconBaseURL, iconAgent, this.IconAccentColor()) };
    }
```

Change `buildSlackIdentityParams(agent)` to `return this.buildSlackIdentityParamsFromIdentity(this.buildAgentIdentity(agent));`. Keep `buildIdentityParams` (it keeps the https-only rule). Import `MessagingBotEngine` from `@memberjunction/core-entities`, `LogWarning` from `@memberjunction/core`, `AgentIconURL` from `./slack-agent-icon-route.js`, and the `AgentIdentity` type if not imported.

- [ ] **Step 6: Mount the route and set the base URL in the extension**

In `SlackMessagingExtension.ts` `initializeHttpMode`, before `app.use(config.RootPath, router);`:

```typescript
        // Public agent icon route: Slack downloads icon_url images with no login.
        const iconRouter = Router();
        if (limiter.length > 0) {
            iconRouter.use(...limiter);
        }
        iconRouter.get('/:file', CreateAgentIconHandler(this.agentIconDeps()));
        app.use(config.RootPath + AGENT_ICON_ROUTE_SEGMENT, iconRouter);
```

Add `` `GET ${config.RootPath}${AGENT_ICON_ROUTE_SEGMENT}/:agentID.png` `` to `registeredRoutes`. Add:

```typescript
    /** Sends agent icons from the icon route when MJAPI's public URL uses https (HTTP mode only). */
    async OnAllExtensionsMounted(context: ServerExtensionInitContext): Promise<void> {
        if (this.connectionMode !== 'http' || !this.adapter) {
            return;
        }
        await this.adapter.UseAgentIconRoute(AgentIconBaseURL(context.publicUrl, context.apiRootPath, context.config.RootPath));
    }

    private agentIconDeps(): AgentIconRouteDeps {
        return {
            FindActiveAgent: (agentID) => {
                const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID) && candidate.Status === 'Active');
                return agent ? { ID: agent.ID, Name: agent.Name ?? 'Agent', LogoURL: agent.LogoURL ?? null, IconClass: agent.IconClass ?? null } : null;
            },
            AccentColor: () => this.adapter?.IconAccentColor() ?? null,
            GetIcons: (request) => GetAgentIcons(request),
        };
    }
```

Import `ServerExtensionInitContext` from `@memberjunction/server-extensions-core`, `AIEngineBase` from `@memberjunction/ai-engine-base`, `UUIDsEqual` from `@memberjunction/global`, `GetAgentIcons` from `@memberjunction/teams-app-manifest`, and the route helpers. Add a test in `SlackMessagingExtension.test.ts`: in HTTP mode, `Initialize` registers the `GET .../agent-icons/:agentID.png` route (in `RegisteredRoutes`), and `OnAllExtensionsMounted` with an https `publicUrl` calls `UseAgentIconRoute` with `https://.../webhook/slack/agent-icons` (write it first and see it fail before Step 6).

- [ ] **Step 7: Run tests and build**

```bash
cd packages/MessagingAdapters && pnpm test 2>&1 | tail -5 && pnpm run build
```

Run `pnpm run check:guards` at the repo root; if it flags `res.send(Buffer.from(icons.Color))`, add `// fls-guard: a PNG made from the agent icon, no entity field values` on a comment-only line directly above.

- [ ] **Step 8: Commit**

```bash
git add packages/MessagingAdapters/src/slack/slack-agent-icon-route.ts packages/MessagingAdapters/src/slack/SlackAdapter.ts packages/MessagingAdapters/src/slack/SlackMessagingExtension.ts packages/MessagingAdapters/src/__tests__/slack-agent-icon-route.test.ts packages/MessagingAdapters/src/__tests__/SlackAdapter.test.ts packages/MessagingAdapters/src/__tests__/SlackMessagingExtension.test.ts
git commit -m "feat(messaging-adapters): serve agent icons to Slack from a public icon route"
```

(Add `src/index.ts` if you exported the module.)

---

### Task 8: Angular logic for rows, steps, icons, publisher form and bot actions

**Files (all in `packages/Angular/Generic/messaging-bots/src/lib/`):**
- Create: `bot-row-view.ts`, `bot-row-view.test.ts`, `publish-steps.ts`, `publish-steps.test.ts`, `agent-icon-view.ts`, `agent-icon-view.test.ts`, `publisher-form.ts`, `publisher-form.test.ts`
- Modify: `messaging-bot-form.ts`, `messaging-bot-form.test.ts` (add `ChangedFieldCount`)
- Modify: `src/public-api.ts`

**Interfaces (Produces):**

`bot-row-view.ts`:
```typescript
export type BotRowState = 'Running' | 'Failed' | 'Disabled' | 'Active';
export type BotMenuAction = 'Edit' | 'CopyEndpoint' | 'Download' | 'ToggleStatus' | 'Delete';
export interface BotRowInput { ID: string; Name: string; AgentID: string | null; Path: string | null; Status: MJMessagingBotEntity['Status']; AppVersion: string; SendsFiles: boolean }
export interface BotRowContext { EndpointBaseURL: string | null; States: readonly MessagingBotsBotState[]; AgentName: (agentID: string) => string; CanUpdate: boolean; CanDelete: boolean }
export interface BotRowView { ID: string; Name: string; AgentID: string | null; AgentLabel: string; IsMain: boolean; State: BotRowState; Reason: string | null; EndpointURL: string | null; AppVersion: string; SendsFiles: boolean; MenuActions: BotMenuAction[]; ToggleLabel: 'Disable' | 'Enable'; ShowFixLogin: boolean }
export const MAIN_BOT_AGENT_LABEL = 'All agents (main bot)';
export function EndpointFor(baseURL: string | null, path: string | null): string | null;
export function LiveState(bot: Pick<BotRowInput, 'Path' | 'Status'>, states: readonly MessagingBotsBotState[]): { State: BotRowState; Reason: string | null };
export function BuildBotRows(bots: readonly BotRowInput[], context: BotRowContext): BotRowView[];
export function SetupCounts(rows: readonly BotRowView[]): { Running: number; NeedAttention: number };
```

`publish-steps.ts`:
```typescript
export type PublishStep = 1 | 2 | 3 | 4;
export type PublishChoice = { Kind: 'Main' } | { Kind: 'Agent'; AgentID: string };
export function FirstPublishStep(agentID: string | null | undefined): PublishStep;   // agent given → 2, else 1
export function CanContinue(step: PublishStep, choice: PublishChoice | null, values: MessagingBotFormValues | null): boolean;
export function StepForField(field: string): PublishStep;   // AppID, TenantID, ClientSecret, Name → 2; else 3
```

`agent-icon-view.ts`:
```typescript
export const DEFAULT_ICON_ACCENT = '#0076B6';
export type AgentIconView = { Kind: 'Image'; Src: string } | { Kind: 'FontAwesome'; IconClass: string; Background: string } | { Kind: 'MJ'; Background: string };
export function AgentIconViewFor(agent: { LogoURL: string | null; IconClass: string | null } | null, accentColor: string | null | undefined): AgentIconView;
export type IconSourceName = MessagingBotsGetIconOutput['Source'];
export function IconSourceText(source: IconSourceName, isMainBot: boolean): string;
```

`publisher-form.ts`:
```typescript
export interface PublisherFormValues { PublisherName: string; WebsiteURL: string; PrivacyURL: string; TermsURL: string; DefaultTenantID: string; AccentColor: string }
export interface PublisherFieldError { Field: keyof PublisherFormValues; Message: string }
export const PUBLISHER_NAME_MAX_LENGTH = 32;
export const ICON_COLOR_CHOICES: readonly { Label: string; Value: string }[];
export function PublisherFormFrom(details: ITeamsPublisherDetails | null): PublisherFormValues;
export function CheckPublisherForm(values: PublisherFormValues): PublisherFieldError[];
export function ToPublisherDetails(values: PublisherFormValues): ITeamsPublisherDetails;
```

`messaging-bot-form.ts` (add):
```typescript
export function ChangedFieldCount(initial: MessagingBotFormValues, current: MessagingBotFormValues): number;
```

- [ ] **Step 1: Write the failing tests**

`bot-row-view.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { BuildBotRows, EndpointFor, LiveState, MAIN_BOT_AGENT_LABEL, SetupCounts, type BotRowContext, type BotRowInput } from './bot-row-view';

const SAGE_AGENT = 'AAAAAAAA-0000-0000-0000-000000000001';

function bot(overrides: Partial<BotRowInput> = {}): BotRowInput {
    return { ID: 'B1', Name: 'Sage', AgentID: SAGE_AGENT, Path: 'sage', Status: 'Active', AppVersion: '1.0.3', SendsFiles: false, ...overrides };
}

function context(overrides: Partial<BotRowContext> = {}): BotRowContext {
    return { EndpointBaseURL: 'https://api.example.org/webhook/teams', States: [], AgentName: () => 'Sage', CanUpdate: true, CanDelete: true, ...overrides };
}

describe('LiveState', () => {
    it('uses the server state of the bot path', () => {
        expect(LiveState(bot(), [{ Path: 'sage', State: 'Running' }])).toEqual({ State: 'Running', Reason: null });
        expect(LiveState(bot(), [{ Path: 'sage', State: 'Failed', Reason: 'The login failed.' }])).toEqual({ State: 'Failed', Reason: 'The login failed.' });
    });

    it('matches the main bot by a null path', () => {
        expect(LiveState(bot({ AgentID: null, Path: null }), [{ Path: 'sage', State: 'Failed' }, { Path: null, State: 'Running' }]).State).toBe('Running');
    });

    it('shows a disabled record as disabled, whatever the server says', () => {
        expect(LiveState(bot({ Status: 'Disabled' }), [{ Path: 'sage', State: 'Running' }]).State).toBe('Disabled');
    });

    it('shows Active when the server gave no state', () => {
        expect(LiveState(bot(), [])).toEqual({ State: 'Active', Reason: null });
    });
});

describe('BuildBotRows', () => {
    it('puts the main bot first, then sorts by name', () => {
        const rows = BuildBotRows([bot({ ID: 'B2', Name: 'Zed' }), bot({ ID: 'M', Name: 'MJ Bot', AgentID: null, Path: null }), bot({ ID: 'B1', Name: 'Ada' })], context());
        expect(rows.map((row) => row.ID)).toEqual(['M', 'B1', 'B2']);
        expect(rows[0].AgentLabel).toBe(MAIN_BOT_AGENT_LABEL);
        expect(rows[0].IsMain).toBe(true);
    });

    it('shows Fix login and all actions for a failed bot of a user who can change bots', () => {
        const [row] = BuildBotRows([bot()], context({ States: [{ Path: 'sage', State: 'Failed', Reason: 'Bad secret' }] }));
        expect(row.ShowFixLogin).toBe(true);
        expect(row.Reason).toBe('Bad secret');
        expect(row.MenuActions).toEqual(['Edit', 'CopyEndpoint', 'Download', 'ToggleStatus', 'Delete']);
        expect(row.ToggleLabel).toBe('Disable');
        expect(row.EndpointURL).toBe('https://api.example.org/webhook/teams/sage');
    });

    it('gives a read-only user only Copy endpoint URL and no Fix login', () => {
        const [row] = BuildBotRows([bot()], context({ CanUpdate: false, CanDelete: false, States: [{ Path: 'sage', State: 'Failed' }] }));
        expect(row.MenuActions).toEqual(['CopyEndpoint']);
        expect(row.ShowFixLogin).toBe(false);
    });

    it('offers Enable for a disabled bot, and no Copy when Teams is off', () => {
        const [row] = BuildBotRows([bot({ Status: 'Disabled' })], context({ EndpointBaseURL: null }));
        expect(row.ToggleLabel).toBe('Enable');
        expect(row.EndpointURL).toBeNull();
        expect(row.MenuActions).not.toContain('CopyEndpoint');
    });
});

describe('EndpointFor', () => {
    it('adds the path to the base URL', () => {
        expect(EndpointFor('https://a.org/webhook/teams/', 'sage')).toBe('https://a.org/webhook/teams/sage');
        expect(EndpointFor('https://a.org/webhook/teams', null)).toBe('https://a.org/webhook/teams');
        expect(EndpointFor(null, 'sage')).toBeNull();
    });
});

describe('SetupCounts', () => {
    it('counts running bots and failed bots', () => {
        const rows = BuildBotRows([bot({ ID: 'A', Path: 'a' }), bot({ ID: 'B', Path: 'b' }), bot({ ID: 'C', Path: 'c', Status: 'Disabled' })],
            context({ States: [{ Path: 'a', State: 'Running' }, { Path: 'b', State: 'Failed' }] }));
        expect(SetupCounts(rows)).toEqual({ Running: 1, NeedAttention: 1 });
    });
});
```

`publish-steps.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { NewBotForm } from './messaging-bot-form';
import { CanContinue, FirstPublishStep, StepForField } from './publish-steps';

const agent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Helps.' };

describe('FirstPublishStep', () => {
    it('starts at step 2 when an agent is given', () => {
        expect(FirstPublishStep(agent.ID)).toBe(2);
        expect(FirstPublishStep(null)).toBe(1);
    });
});

describe('CanContinue', () => {
    it('needs a choice on step 1', () => {
        expect(CanContinue(1, null, null)).toBe(false);
        expect(CanContinue(1, { Kind: 'Main' }, null)).toBe(true);
    });

    it('needs the App ID, tenant and secret on step 2', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, values)).toBe(false);
        const filled = { ...values, AppID: 'x', TenantID: 'y', ClientSecret: 'z' };
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, filled)).toBe(true);
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, { ...filled, ClientSecret: '  ' })).toBe(false);
    });

    it('needs at least one place to use the app on step 3', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue(3, { Kind: 'Agent', AgentID: agent.ID }, values)).toBe(true);
        expect(CanContinue(3, { Kind: 'Agent', AgentID: agent.ID }, { ...values, Scopes: [] })).toBe(false);
    });
});

describe('StepForField', () => {
    it('sends login fields to step 2 and app fields to step 3', () => {
        expect(StepForField('ClientSecret')).toBe(2);
        expect(StepForField('AppID')).toBe(2);
        expect(StepForField('AppSettings.ShortName')).toBe(3);
        expect(StepForField('AgentID')).toBe(3);
    });
});
```

`agent-icon-view.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { AgentIconViewFor, DEFAULT_ICON_ACCENT, IconSourceText } from './agent-icon-view';

describe('AgentIconViewFor', () => {
    it('uses an https or image data URL logo first', () => {
        expect(AgentIconViewFor({ LogoURL: 'https://cdn.example.org/a.png', IconClass: 'fa-solid fa-brain' }, null)).toEqual({ Kind: 'Image', Src: 'https://cdn.example.org/a.png' });
        expect(AgentIconViewFor({ LogoURL: 'data:image/png;base64,AAAA', IconClass: null }, null).Kind).toBe('Image');
    });

    it('ignores an http logo and uses the Font Awesome icon on the accent color', () => {
        expect(AgentIconViewFor({ LogoURL: 'http://x.org/a.png', IconClass: 'fa-light fa-brain fa-fw' }, '#6D28D9'))
            .toEqual({ Kind: 'FontAwesome', IconClass: 'fa-solid fa-brain', Background: '#6D28D9' });
        expect(AgentIconViewFor({ LogoURL: null, IconClass: 'fab fa-github' }, null))
            .toEqual({ Kind: 'FontAwesome', IconClass: 'fa-brands fa-github', Background: DEFAULT_ICON_ACCENT });
    });

    it('uses the MJ icon for a custom class, no agent, or a bad accent color', () => {
        expect(AgentIconViewFor({ LogoURL: null, IconClass: 'mj-icon-betty' }, 'blue')).toEqual({ Kind: 'MJ', Background: DEFAULT_ICON_ACCENT });
        expect(AgentIconViewFor(null, null).Kind).toBe('MJ');
    });
});

describe('IconSourceText', () => {
    it('names the source and how to change the icon', () => {
        expect(IconSourceText('FontAwesome', false)).toBe("From the agent's Font Awesome icon. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('Logo', false)).toBe("From the agent's logo. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('MJ', false)).toBe("The MJ icon, because the agent has no logo or Font Awesome icon. To change it, change the agent's logo or icon, then download the package again.");
        expect(IconSourceText('MJ', true)).toBe('The main bot uses the MJ icon.');
    });
});
```

`publisher-form.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { CheckPublisherForm, PublisherFormFrom, ToPublisherDetails, type PublisherFormValues } from './publisher-form';

function values(overrides: Partial<PublisherFormValues> = {}): PublisherFormValues {
    return { PublisherName: 'Example Association', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms', DefaultTenantID: '', AccentColor: '', ...overrides };
}

const fields = (v: PublisherFormValues) => CheckPublisherForm(v).map((error) => error.Field);

describe('CheckPublisherForm', () => {
    it('accepts complete values', () => {
        expect(CheckPublisherForm(values())).toEqual([]);
    });

    it('needs a publisher name of at most 32 characters', () => {
        expect(fields(values({ PublisherName: ' ' }))).toEqual(['PublisherName']);
        expect(fields(values({ PublisherName: 'x'.repeat(33) }))).toEqual(['PublisherName']);
    });

    it('needs full https URLs', () => {
        expect(CheckPublisherForm(values({ TermsURL: 'example.org/terms' }))).toEqual([{ Field: 'TermsURL', Message: 'Enter a full URL that starts with https://' }]);
        expect(fields(values({ WebsiteURL: 'http://example.org' }))).toEqual(['WebsiteURL']);
    });

    it('checks the optional tenant and color only when given', () => {
        expect(fields(values({ DefaultTenantID: 'not-a-guid' }))).toEqual(['DefaultTenantID']);
        expect(fields(values({ DefaultTenantID: 'b7d1c0e2-44a8-4f0b-9c61-2e7a5d3f8a10' }))).toEqual([]);
        expect(fields(values({ AccentColor: 'blue' }))).toEqual(['AccentColor']);
        expect(fields(values({ AccentColor: '#0076b6' }))).toEqual([]);
    });
});

describe('ToPublisherDetails', () => {
    it('trims values and stores empty optional values as null', () => {
        expect(ToPublisherDetails(values({ PublisherName: ' Example ', AccentColor: ' ' }))).toEqual({
            PublisherName: 'Example', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms', DefaultTenantID: null, AccentColor: null,
        });
    });

    it('round-trips saved details through the form values', () => {
        expect(PublisherFormFrom(null)).toEqual(values({ PublisherName: '', WebsiteURL: '', PrivacyURL: '', TermsURL: '' }));
    });
});
```

In `messaging-bot-form.test.ts`, add:

```typescript
describe('ChangedFieldCount', () => {
    it('counts the changed fields, and a typed secret or tenant as a change', () => {
        const initial = EditBotForm({ ID: 'B1', AgentID: null, Name: 'MJ Bot', AppID: 'A', AppSettingsObject: { ShortName: 'MJ' } });
        expect(ChangedFieldCount(initial, initial)).toBe(0);
        expect(ChangedFieldCount(initial, { ...initial, ShortName: 'MJ 2', ClientSecret: 's' })).toBe(2);
        expect(ChangedFieldCount(initial, { ...initial, Scopes: ['personal'] })).toBe(1);
        expect(ChangedFieldCount(initial, { ...initial, SendArtifactFiles: true })).toBe(1);
    });
});
```

- [ ] **Step 2: Run and see them fail**

Run: `cd packages/Angular/Generic/messaging-bots && pnpm test`. Expected: FAIL (modules and `ChangedFieldCount` missing).

- [ ] **Step 3: Write the modules**

Rules for the code (the tests fix the exact results):
- `LiveState`: a `Disabled` record → `Disabled`. Else the first state whose path equals the bot path (both null, or equal strings ignoring case) → its state and `Reason ?? null`. Else `Active`.
- `BuildBotRows`: sort with the main bot (no `AgentID`) first, then by `Name` with `localeCompare`. `AgentLabel` is `MAIN_BOT_AGENT_LABEL` for the main bot, else `context.AgentName(bot.AgentID)`. Menu: `Edit` if `CanUpdate`; `CopyEndpoint` if `EndpointURL`; `Download` and `ToggleStatus` if `CanUpdate`; `Delete` if `CanDelete`. `ToggleLabel` is `Enable` for a disabled record, else `Disable`. `ShowFixLogin` is `State === 'Failed' && CanUpdate`.
- `SetupCounts`: `Running` counts `Running` rows; `NeedAttention` counts `Failed` rows.
- `CanContinue`: step 1 → `choice !== null`; step 2 → `AppID`, `TenantID` and `ClientSecret` are not blank; step 3 → `Scopes.length > 0`; step 4 → false.
- `StepForField`: `Name`, `AppID`, `TenantID`, `ClientSecret` → 2; else 3.
- `AgentIconViewFor`: logo when it starts with `https://` or matches `^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]` (case-insensitive). Font Awesome: parse the class like Task 2 (style words `fa-solid`/`fas`, `fa-regular`/`far`, `fa-brands`/`fab`; Pro styles and no style → solid; skip size and animation words; the first `fa-<name>` word is the name) and return `IconClass: 'fa-<style> fa-<name>'`. The browser shows older names because the Font Awesome CSS has them. Background is the accent color when it matches `^#[0-9A-Fa-f]{6}$`, else `DEFAULT_ICON_ACCENT`. Copy the style and modifier word lists from Task 2's module into this file (the Angular package cannot import the Node package); add a comment that they must match `font-awesome-icon.ts` in `@memberjunction/teams-app-manifest`.
- `IconSourceText`: exact strings from the test.
- `PublisherFormFrom(null)` gives empty strings; with details, copies them (null → '').
- `CheckPublisherForm` messages: name empty → `Enter the publisher name.`; too long → `Use at most 32 characters.`; URL → `Enter a full URL that starts with https://` (must start with `https://` and parse with `new URL`); tenant → `Enter a tenant GUID or botframework.com, or leave it empty.` (use `IsValidBotTenant` from core-entities); color → `Enter a color as #RRGGBB.`
- `ICON_COLOR_CHOICES`: Blue `#0076B6`, Violet `#6D28D9`, Teal `#0F766E`, Amber `#B45309`, Slate `#334155` (the mockup colors; they are Teams icon colors, not page colors).
- `PUBLISHER_NAME_MAX_LENGTH = 32` with the comment `Teams limits developer.name to 32 characters.`
- `ChangedFieldCount`: count `AppID`, `ShortName`, `ShortDescription`, `FullDescription` (trimmed compare), `Scopes` (same set), `SendArtifactFiles`; plus one each for a non-blank `TenantID` and a non-blank `ClientSecret`.

Export all new modules from `src/public-api.ts`.

- [ ] **Step 4: Run and see them pass; build**

Run: `pnpm test && pnpm run build`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/Angular/Generic/messaging-bots/src/lib/bot-row-view.ts packages/Angular/Generic/messaging-bots/src/lib/bot-row-view.test.ts packages/Angular/Generic/messaging-bots/src/lib/publish-steps.ts packages/Angular/Generic/messaging-bots/src/lib/publish-steps.test.ts packages/Angular/Generic/messaging-bots/src/lib/agent-icon-view.ts packages/Angular/Generic/messaging-bots/src/lib/agent-icon-view.test.ts packages/Angular/Generic/messaging-bots/src/lib/publisher-form.ts packages/Angular/Generic/messaging-bots/src/lib/publisher-form.test.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.test.ts packages/Angular/Generic/messaging-bots/src/public-api.ts
git commit -m "feat(messaging-bots): add the row, step, icon and publisher form logic of the Chat Apps redesign"
```

---

### Task 9: Icon component, publisher dialog and bot actions

**Files (in `packages/Angular/Generic/messaging-bots/src/lib/`):**
- Create: `messaging-bot-icon.component.ts`, `teams-publisher-dialog.component.ts`, `bot-actions.ts`, `bot-actions.test.ts`
- Modify: `src/public-api.ts`

**Interfaces:**
- Consumes: `AgentIconView` (Task 8), `PublisherFormValues`, `CheckPublisherForm`, `PublisherFormFrom`, `ToPublisherDetails`, `ICON_COLOR_CHOICES` (Task 8).
- Produces:
  - `<mj-messaging-bot-icon [View]="AgentIconView" [Size]="40" [MJIconSrc]="string | null">` (class `MessagingBotIconComponent`). MJ kind shows `MJIconSrc` as an image when given, else the text "MJ" on the background.
  - `<mj-teams-publisher-dialog [Provider] [Visible] (Saved) (Closed)>` (class `TeamsPublisherDialogComponent`).
  - `bot-actions.ts`:
    ```typescript
    export async function SetBotStatus(provider: IMetadataProvider, botID: string, status: MJMessagingBotEntity['Status']): Promise<string | null>; // null = saved, else the error message
    export async function DownloadBotPackage(provider: IMetadataProvider, botID: string): Promise<string | null>; // null = downloaded, else the error message
    ```

- [ ] **Step 1: Write the failing `bot-actions` test**

Test `SetBotStatus` with a fake provider whose `GetEntityObject` returns a fake record (`Load` → true/false, `Save` → true/false, `LatestResult.CompleteMessage`): it sets `Status` and saves; a missing bot returns `The bot was not found.`; a failed save returns the `CompleteMessage`. Test `DownloadBotPackage` by mocking `MessagingBotsBuildAppPackageOperation.prototype.Execute` and `./download-base64-file` `DownloadBase64File`: success downloads and returns null; failure returns `ErrorMessage ?? 'The app package could not be built.'`. Run `pnpm test` and see it fail.

- [ ] **Step 2: Write `bot-actions.ts`**

Move the body of `ToggleStatus` and `DownloadPackage` from `messaging-bot-list.component.ts` into these two functions (entity name `MESSAGING_BOTS_ENTITY`, `provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, provider.CurrentUser)`, `new MessagingBotsBuildAppPackageOperation().Execute({ BotID }, { provider })`, `DownloadBase64File`). Run the tests and see them pass.

- [ ] **Step 3: Write `MessagingBotIconComponent`**

Standalone, `ChangeDetectionStrategy.OnPush`. Template:

```html
@switch (View.Kind) {
  @case ('Image') { <img class="mbi" [src]="$any(View).Src" alt="" [style.width.px]="Size" [style.height.px]="Size" /> }
  @case ('FontAwesome') {
    <span class="mbi mbi-glyph" [style.background]="$any(View).Background" [style.width.px]="Size" [style.height.px]="Size" aria-hidden="true">
      <i [class]="$any(View).IconClass" [style.font-size.px]="Size * 0.5"></i>
    </span>
  }
  @default {
    @if (MJIconSrc) { <img class="mbi" [src]="MJIconSrc" alt="" [style.width.px]="Size" [style.height.px]="Size" /> }
    @else { <span class="mbi mbi-glyph" [style.background]="$any(View).Background" [style.width.px]="Size" [style.height.px]="Size">MJ</span> }
  }
}
```

Do not use `$any` — instead add three getters (`ImageSrc`, `GlyphClass`, `Background`) that narrow `View` and return `string | null`, and use them in the template. CSS: rounded corners (`border-radius: var(--mj-radius-md)` or the closest token), white glyph color token, `object-fit: contain`.

- [ ] **Step 4: Write `TeamsPublisherDialogComponent`**

Standalone, OnPush, extends `BaseAngularComponent` (for `Provider` / `ProviderToUse`). Uses `mj-dialog` (read `ui-components/src/lib/dialog` for its inputs and slots) and `FormsModule`. Layout and texts: `Publisher.dc.html`:
- intro text; Publisher name with a count `n / 32`; Website URL, Privacy URL, Terms of use URL, Default tenant ID (2-column grid; one column below 560 px); Icon background color: 5 color buttons from `ICON_COLOR_CHOICES` (`aria-pressed`, `aria-label="<Label> <Value>"`), a `#RRGGBB` field, and an icon preview (`mj-messaging-bot-icon` with a `FontAwesome` view of `fa-solid fa-robot` on the chosen color).
- On open (`Visible` becomes true): `await botEngine.Config(false, undefined, provider)`, then `Values = PublisherFormFrom(botEngine.TeamsPublisherDetails)`.
- `Errors = CheckPublisherForm(Values)` after each input; each field shows its error under it (`aria-invalid`, `aria-describedby`).
- Footer: **Save** (left, primary, disabled while there are errors or while saving), **Cancel** (right), and on the right side "Fix N field(s) to save" when there are errors.
- Save: `await botEngine.SaveTeamsPublisherDetails(ToPublisherDetails(Values), provider.CurrentUser)`; on true emit `Saved` and close; on false show "The save failed." in the footer.
- `botEngine` = `MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine` (same as the list component today).

- [ ] **Step 5: Export, build, check CSS, commit**

Export both components and `bot-actions` from `public-api.ts`. Run `pnpm run build && pnpm test`, then `npm run check:ui` at the repo root.

```bash
git add packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-icon.component.ts packages/Angular/Generic/messaging-bots/src/lib/teams-publisher-dialog.component.ts packages/Angular/Generic/messaging-bots/src/lib/bot-actions.ts packages/Angular/Generic/messaging-bots/src/lib/bot-actions.test.ts packages/Angular/Generic/messaging-bots/src/public-api.ts
git commit -m "feat(messaging-bots): add the bot icon, the publisher dialog and shared bot actions"
```

---

### Task 10: Publish panel and edit panel

**Files (in `packages/Angular/Generic/messaging-bots/src/lib/`):**
- Create: `messaging-bot-publish-panel.component.ts`, `messaging-bot-edit-panel.component.ts`
- Modify: `src/public-api.ts`

**Interfaces:**
- Consumes: everything from Tasks 8 and 9; `NewBotForm`, `EditBotForm`, `ToSaveInput`, `CheckBotForm`, `EndpointPreview`, `ErrorFor`, `UnplacedErrors`, `ChangedFieldCount` (`messaging-bot-form.ts`); operations `MessagingBotsGetSetupInfoOperation`, `MessagingBotsCheckLoginOperation`, `MessagingBotsSaveOperation`, `MessagingBotsGetIconOperation`, `MessagingBotsDeleteOperation`; `MJConfirmService`, `MjSlidePanelComponent`, `MJButtonDirective` from `@memberjunction/ng-ui-components`.
- Produces:
  - `<mj-messaging-bot-publish-panel [Provider] [Visible] [AgentID] [SetupInfo] [MJIconSrc] (Published)="botID" (Closed)>` (class `MessagingBotPublishPanelComponent`)
  - `<mj-messaging-bot-edit-panel [Provider] [Visible] [BotID] [SetupInfo] [OpenSecret] [MJIconSrc] (Changed) (Closed)>` (class `MessagingBotEditPanelComponent`)

Both are standalone, OnPush, extend `BaseAngularComponent`, wrap their content in `<mj-slide-panel Mode="slide" [Visible]="Visible" [WidthPx]="600" [Title]="..." (Closed)="Close()">`, and use the CheckLogin / Save code that `messaging-bot-dialog.component.ts` has today (read it first and move its logic; Task 11 deletes the dialog). When `SetupInfo` is null they load it with `MessagingBotsGetSetupInfoOperation`. Use `this.ProviderToUse` for every operation.

- [ ] **Step 1: Write the publish panel**

Layout and texts: `Publish1.dc.html` to `Publish4.dc.html`. Behavior:
- On open: `Step = FirstPublishStep(AgentID)`; with `AgentID` set, `Choice = { Kind: 'Agent', AgentID }` and `Values = NewBotForm(agent, SetupInfo.PublisherDetails?.DefaultTenantID)`.
- Header: title "Publish an agent to Teams", a 4-part stepper (`<ol>`, `aria-current="step"` on the current step; done steps use the success token, the current step the brand token).
- **Step 1:** a search field (filters by name, case-insensitive) and a radio list of active agents that `AIAgentPermissionHelper.IsDirectlyDiscoverable` allows, each with its `mj-messaging-bot-icon` and first description sentence. An agent that already has a Teams bot is disabled and tagged "In Teams". When there is no main bot, **Main bot (all agents)** is first. **Continue** (`CanContinue(1, ...)`) sets `Values` for the choice and goes to step 2.
- **Step 2:** the Azure steps from `Publish2.dc.html` (with the endpoint from `EndpointPreview` and a Copy button that uses `navigator.clipboard.writeText`, and a link to `https://portal.azure.com/#create/Microsoft.AzureBot` with `target="_blank" rel="noopener"`); fields Microsoft App ID, Tenant ID, Client secret (`type="password"`, `autocomplete="off"`); **Check login** calls `MessagingBotsCheckLoginOperation` with the three values and shows success or Microsoft's message. **Continue** uses `CanContinue(2, ...)`.
- **Step 3:** the preview tile (icon from `MessagingBotsGetIconOperation({ AgentID })`, shown as `data:image/png;base64,<PngBase64>`; the main bot uses `MJIconSrc`), publisher name and short description; Short name, Short description, Full description with counts (`TEAMS_APP_TEXT_LIMITS`); scope check buttons "1:1 chats" (`personal`) and "Team channels" (`team`); the **Send export files** switch (`role="switch"`, `aria-checked`). If `SetupInfo.MissingPublisherFields` is not empty, a warning with a button that opens `<mj-teams-publisher-dialog>` (embedded in the panel); after `Saved`, load the setup info again. **Save and start the bot**: run `CheckBotForm(Values, bots)`; when it has errors, go to `StepForField(firstError.Field)`; else call `MessagingBotsSaveOperation` with `ToSaveInput(Values)`. On `Success: false`, put errors at their fields, go to `StepForField` of the first error, and show `UnplacedErrors` at the top of the panel. On success: keep `BotID`, `Path`, `EndpointURL`, emit `Published`, load the setup info again, go to step 4.
- **Step 4:** "<name> is running" (or the live state from `LiveState` of the new bot, with its reason when not running), the endpoint path, the package card with **Download** (`DownloadBotPackage`), the 3 upload steps, the info note. Footer: **Done** (closes) and **Publish another agent** (back to step 1, cleared values).
- Footer on steps 1-3: primary action on the left, **Back** (steps 2-3) on the right of it, "Step n of 4" at the far right.
- `CanClose` of the slide panel returns false while a save runs.

- [ ] **Step 2: Write the edit panel**

Layout and texts: `Edit.dc.html`. Behavior:
- On open: load the bot from `botEngine.Bots` by `UUIDsEqual(bot.ID, BotID)`; `Initial = EditBotForm(bot)`; `Values = structuredClone(Initial)`. If `OpenSecret`, open the secret field and focus it.
- Header: `mj-messaging-bot-icon`, name, state chip (`LiveState(bot, SetupInfo.BotStates)`), "Agent: <name> · app version <AppVersion>", **Download app package** (`DownloadBotPackage`), **Disable** / **Enable** (`SetBotStatus`, then emit `Changed`).
- **Connection:** endpoint (`EndpointFor`) with Copy; App ID with **Change** (opens the App ID field and the secret field together); Tenant ID "Saved" with **Replace** (opens the field); Client secret "Saved" with **Replace** (opens the field); **Check login** (`MessagingBotsCheckLoginOperation` with `BotID` and any typed values).
- **Teams app:** the Icon row: icon from `MessagingBotsGetIconOperation({ AgentID: bot.AgentID })` and `IconSourceText(output.Source, !bot.AgentID)`; Short name, Short description, Full description with counts; a "Changed" mark on each field that differs from `Initial`; the scope buttons; a note: "Teams shows these texts and the icon from the app package. After you save, download the package again and upload it to Teams."
- **Send export files** switch with the text from the mockup.
- **Delete this bot:** text "Removes the bot and its login from MJ. The Azure Bot and the Teams app stay. Remove them there." and **Delete…**, which calls `MJConfirmService.ConfirmDelete({ title: 'Delete <name>?', message: 'Delete the bot <name> and its login?', detail: 'The Azure Bot and the Teams app stay. You cannot undo this.' })`, then `MessagingBotsDeleteOperation`; show `DeleteResultMessage` on failure; on success emit `Changed` and close.
- Footer: **Save changes** (left, primary, disabled when `ChangedFieldCount(Initial, Values) === 0` or while saving), **Cancel** (right), and "<n> unsaved change(s)" at the far right. Save runs `CheckBotForm` then `MessagingBotsSaveOperation(ToSaveInput(Values))`, puts errors at fields and `UnplacedErrors` at the top; on success emit `Changed`, reload the bot and reset `Initial`.
- `CanClose` returns false while a save runs.

- [ ] **Step 3: Build, check CSS, commit**

Export both panels from `public-api.ts`. Run `pnpm run build && pnpm test` and `npm run check:ui`.

```bash
git add packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-publish-panel.component.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-edit-panel.component.ts packages/Angular/Generic/messaging-bots/src/public-api.ts
git commit -m "feat(messaging-bots): add the publish panel and the edit panel"
```

---

### Task 11: New Chat Apps page, agent form button, old dialog removed

**Files:**
- Rewrite: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-list.component.ts`
- Modify: `packages/Angular/Generic/messaging-bots/src/lib/publish-to-teams-button.component.ts`
- Delete: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-dialog.component.ts`
- Modify: `packages/Angular/Generic/messaging-bots/src/public-api.ts`, `packages/Angular/Generic/messaging-bots/README.md`
- Check: `packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts`, `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html`

**Interfaces:**
- Consumes: Tasks 8-10.
- Produces: the same selectors and inputs as today: `<mj-messaging-bot-list [Provider]>` and `<mj-publish-to-teams-button [AgentID] [Provider]>`, so the Explorer hosts need no change.

- [ ] **Step 1: Rewrite the list**

Layout and texts: `Main.dc.html`. Keep the data loading of today's component (bot engine `Bots$`, `AIEngineBase` agents, `loadSetupInfo`). Add:
- `MJIconSrc`: load once with `MessagingBotsGetIconOperation({})` → `data:image/png;base64,...`; null on failure.
- `Rows = BuildBotRows(...)` from the Teams bots (map `SendsFiles` from `AppSettingsObject?.SendArtifactFiles === true`), `SetupInfo.BotStates`, and the user's `CanUpdate` / `CanDelete` on `MESSAGING_BOTS_ENTITY`. Rebuild rows when the bots, the setup info or the agents change.
- **Toolbar:** "Publish an agent" button (opens the publish panel at step 1) when the user can create.
- **Setup strip:** Teams on/off with `SetupCounts` ("2 running · 1 needs attention"); endpoint base URL with Copy; publisher details complete, or "Publisher details are missing" with **Set them**.
- **Bots section:** header "Bots" with a refresh button (`aria-label="Refresh bot states"`) that loads the setup info again. One row per `BotRowView`: icon, name, agent label, state chip (Running = success, Failed = error, Disabled = muted, Active = info tokens), endpoint path with Copy, "Export files" tag when `SendsFiles`, `v<AppVersion>`, and a "…" button (`aria-label="Actions for <name>"`) with `[mjMenuTriggerFor]` and an `mj-menu` of `MenuActions` (Edit, Copy endpoint URL, Download app package, Disable/Enable, divider, Delete…). A failed row shows its reason under it with **Fix login** (opens the edit panel with `OpenSecret`). No bots: `mj-empty-state` with **Publish a bot**.
- **Aside:** Publisher details card (saved values, **Edit** opens the publisher dialog); "Ready to publish" card: the first 3 `AgentsWithoutBot` with their icon and **Publish** (opens the publish panel at step 2 with that agent), and "Show all agents" / "Show fewer".
- Delete from the menu uses `MJConfirmService.ConfirmDelete` (same texts as the edit panel), then `MessagingBotsDeleteOperation` and `DeleteResultMessage`.
- After any save, enable, disable, delete or publish: `botEngine.Config(true, ...)` and load the setup info again.
- Messages show in an `mj-alert` (or the package's existing message style) at the top; never `alert()`.
- Layout: 2 columns (bots, aside) at 1100 px and wider; one column below.

- [ ] **Step 2: Change the agent form button**

In `publish-to-teams-button.component.ts`: replace the dialog with the panels. No bot and `CanCreate` → **Publish to Teams** opens `<mj-messaging-bot-publish-panel [AgentID]="AgentID">`. A bot and `CanUpdate` → "In Teams" chip and **Manage Teams app**, which opens `<mj-messaging-bot-edit-panel [BotID]="Bot.ID">`. On `Published` / `Changed`, call `Refresh()`.

- [ ] **Step 3: Delete the old dialog**

Delete `messaging-bot-dialog.component.ts` and its export in `public-api.ts`. Remove `DIALOG_FIELD_NAMES` naming if needed: rename to `FORM_FIELD_NAMES` only if every user is in this package (`git grep -n DIALOG_FIELD_NAMES`). Update `README.md` of the package to list the new components and what each does (current snapshot, no history).

- [ ] **Step 4: Build everything that uses the package**

```bash
cd packages/Angular/Generic/messaging-bots && pnpm run build && pnpm test
cd ../../Explorer/dashboards && pnpm run build 2>&1 | tail -3
cd ../core-entity-forms && pnpm run build 2>&1 | tail -3
```

Run `npm run check:ui` and `pnpm run check:naming` at the repo root.

- [ ] **Step 5: Commit**

```bash
git add packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-list.component.ts packages/Angular/Generic/messaging-bots/src/lib/publish-to-teams-button.component.ts packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-dialog.component.ts packages/Angular/Generic/messaging-bots/src/public-api.ts packages/Angular/Generic/messaging-bots/README.md
git commit -m "feat(messaging-bots): new Chat Apps page with live state, slide-in publish and edit panels"
```

(`git add` of the deleted dialog file stages the delete.)

---

### Task 12: Regression test text, changeset, gates

**Files:**
- Modify: `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json`
- Modify: `.changeset/teams-agent-bots.md`

- [ ] **Step 1: Update T156**

Read the test. Change only the goal and criteria texts inside the escaped `InputDefinition` / `ExpectedOutcomes` strings (and `Configuration` if it repeats them) so they describe the new flow: open Communication > Chat Apps; select **Publish an agent**; in the panel choose an agent and select **Continue**; see the endpoint URL in step 2. Criteria: the panel shows the 4 steps; step 2 shows an endpoint URL that ends with the agent's path; no error messages, blank screens or crash pages. Keep the test ID, name and suite member. Run `pnpm run check:regression-suite`.

- [ ] **Step 2: Update the changeset**

In `.changeset/teams-agent-bots.md`, keep the bump level (`minor`) and make sure every changed package is listed: `@memberjunction/core-entities`, `@memberjunction/teams-app-manifest`, `@memberjunction/messaging-adapters`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/ng-messaging-bots`. Add short lines: agent icons for Teams packages and Slack; Chat Apps page with live state, publish and edit panels and a publisher dialog; `MessagingBots.GetIcon`. Run `npm run check:changeset`.

- [ ] **Step 3: Run the gates and all unit tests**

```bash
pnpm run check:guards
pnpm run check:standards
npm run check:ui
npm run check:esm
for p in MJCoreEntities TeamsAppManifest MessagingAdapters MJServer MJCLI Angular/Generic/messaging-bots; do (cd packages/$p && echo "== $p" && pnpm test 2>&1 | tail -4); done
```

Report pass/fail/skip counts for each. Fix failures caused by this work.

- [ ] **Step 4: Commit**

```bash
git add metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json .changeset/teams-agent-bots.md
git commit -m "test(regression): T156 follows the Chat Apps publish panel; changeset for agent icons and the redesign"
```

- [ ] **Step 5: Stop for the user**

Do not restart servers. Report to the controller: MJAPI (4001) and Explorer (4200) must restart, because the `MessagingBots` operation fingerprints changed and MJServer, MessagingAdapters and teams-app-manifest were rebuilt. After the restart: the deterministic integration tier and the live checks (Teams app icon after a new package upload; Chat Apps page states; Slack icon if a Slack app is set up).
