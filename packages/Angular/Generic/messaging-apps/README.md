# @memberjunction/ng-messaging-apps

Angular components that put MemberJunction agents in Microsoft Teams and Slack. The **Agent Relay** app in MJ Explorer shows them on its **Microsoft Teams** and **Slack** pages. Each app is one record in `MJ: Messaging Apps`, with assigned agents in `MJ: Messaging App Agents`.

Every component takes a `Platform` input (`'Microsoft Teams'` or `'Slack'`, default `'Microsoft Teams'`). It selects the texts, the steps and the fields. The texts of each platform are in `platform-texts.ts`.

## Components

- `<mj-messaging-app-list [Platform] [Provider]>`: the platform page. It shows the setup (on or off, the running and failed apps, the endpoint base URL and, for Teams, whether the App listing is complete), the apps with their live state (Running, Off or Failed), and the agents that have no app on the platform yet. Row menus:
  - Teams: Edit, Copy endpoint URL, Download Teams app, Turn off or Turn on, Remove from Teams.
  - Slack: Edit, Copy request URL, Open in Slack, Turn off or Turn on, Remove from Slack.

  A failed app shows its reason and a **Fix login** button.
- `<mj-publish-agent-app-button [Platform] [AgentID] [Provider]>`: the button on the AI Agent form. For an agent with no app on the platform, **Add to Teams** (or **Add to Slack**) opens the add panel. For an agent with an app, it shows "In Teams" (or "In Slack") and opens the edit panel.
- `<mj-messaging-app-publish-panel [Platform] [Visible] [AgentID] [StatusInfo] [MJIconSrc]>`: the add panel, a slide-in panel with 4 steps. With `AgentID` it starts at step 2. Emits `Published` with the new app ID, and `Closed`.
  - Teams: Agent (or **All agents (MJ)**), Connect (the Azure Bot login), Teams app (texts and scopes, **Save and start**), Install (**Download Teams app**).
  - Slack: Agent (or **All agents (MJ)**), Slack app (texts, Request URL or Socket Mode, **Create in Slack**, **Copy manifest**), Connect (App ID, Signing Secret, Bot User OAuth Token and, with Socket Mode, the app-level token; **Save and start**), Done (live state and **Open in Slack**).
- `<mj-messaging-app-edit-panel [Platform] [Visible] [AppID] [OpenSecret] [StatusInfo] [MJIconSrc]>`: a slide-in panel that edits one app: its login, its texts and the export files switch. Each saved secret shows "Saved" with **Replace**. Teams: **Download Teams app**. Slack: **Copy manifest** and **Open in Slack**. It also turns the app off or on and removes it via standard entity `Delete()`. With `OpenSecret` it opens with the secret field open. Emits `Changed` and `Closed`.
- `<mj-teams-publisher-dialog [Visible]>`: the App listing dialog. It edits the publisher details that every Teams app uses (Developer name, website, privacy and terms URLs, default tenant, icon color). Emits `Saved` and `Closed`.
- `<mj-messaging-app-icon [View] [Size] [MJIconSrc]>`: renders an agent icon natively in Angular: its logo, its Font Awesome icon on the accent color, or the MJ icon.

The panels use these child components: `mj-messaging-app-agent-picker`, `mj-messaging-app-connect-step`, `mj-messaging-app-slack-app-step`, `mj-messaging-app-fields`, `mj-messaging-app-install-step` and `mj-messaging-app-connection`.

## Logic files

The pure logic has unit tests: `app-row-view.ts` (app rows, menus and live state), `chat-apps-view.ts` (page texts), `platform-texts.ts`, `agent-icon-view.ts`, `publish-steps.ts`, `publisher-form.ts`, `app-panel-view.ts`, `messaging-app-form.ts`, `connection-fields.ts` (the secret fields that **Fix login** and a new App ID open), `slack-manifest-loader.ts` (gets the Slack manifest before the click, so **Create in Slack** is a link and **Copy manifest** copies at once) and `app-actions.ts` (status change, entity delete, Teams app download and Slack manifest fetch). `ui-words.test.ts` checks that no text that users see says "bot" or "publish". Only the product terms "Azure Bot", "Bot User OAuth Token" and "Bot Framework" may show.

## Requirements

The components call the 4 `MessagingApps.*` remote operations of MJAPI (`GetStatus`, `VerifyCredentials`, `Save`, `BuildManifest`) and use `MessagingAppEngine` plus standard `MJMessagingAppEntityExtended.Delete()`. The Teams page needs the `TeamsMessagingExtension` entry in the MJAPI `mj.config.cjs`, and the Slack page needs the `SlackMessagingExtension` entry. The app logins are stored in MJ Credentials, so MJ field-level encryption needs an encryption key.
