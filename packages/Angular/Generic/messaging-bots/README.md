# @memberjunction/ng-messaging-bots

Angular components that publish MemberJunction agents to Microsoft Teams.

## Components

- `<mj-messaging-bot-list [Provider]>`: the Chat Apps page. It shows the Teams setup (on or off, the running and failed bots, the messaging endpoint base URL, and the publisher details), the bots with their live state, and the agents that have no Teams app yet. Each bot row has a menu: Edit, Copy endpoint URL, Download app package, Disable or Enable, and Delete. A failed bot shows its reason and a **Fix login** button.
- `<mj-publish-to-teams-button [AgentID] [Provider]>`: the button on the AI Agent form. For an agent with no bot, **Publish to Teams** opens the publish panel. For an agent with a bot, it shows "In Teams" and **Manage Teams app**, which opens the edit panel.
- `<mj-messaging-bot-publish-panel [Visible] [AgentID] [SetupInfo] [MJIconSrc]>`: a slide-in panel with 4 steps: choose the agent (or the main bot), connect the Azure Bot, set the Teams app texts, then download and install the app package. With `AgentID` it starts at step 2. Emits `Published` with the new bot ID, and `Closed`.
- `<mj-messaging-bot-edit-panel [Visible] [BotID] [OpenSecret] [SetupInfo] [MJIconSrc]>`: a slide-in panel that edits one bot: its Azure login, its Teams app texts and scopes, and the export files switch. It also downloads the app package, disables or enables the bot, and deletes it. With `OpenSecret` it opens with the client secret field open. Emits `Changed` and `Closed`.
- `<mj-teams-publisher-dialog [Visible]>`: edits the publisher details that every Teams app package uses (publisher name, website, privacy and terms URLs, default tenant, icon color). Emits `Saved` and `Closed`.
- `<mj-messaging-bot-icon [View] [Size] [MJIconSrc]>`: shows an agent icon: its logo, its Font Awesome icon on the icon color, or the MJ icon.

The panels use these child components: `mj-messaging-bot-agent-picker`, `mj-messaging-bot-connect-step`, `mj-messaging-bot-app-fields`, `mj-messaging-bot-install-step` and `mj-messaging-bot-connection`.

## Logic files

The pure logic has unit tests: `bot-row-view.ts` (bot rows and live state), `chat-apps-view.ts` (page texts), `agent-icon-view.ts`, `publish-steps.ts`, `publisher-form.ts`, `bot-panel-view.ts`, `messaging-bot-form.ts` and `bot-actions.ts` (status change and app package download).

## Requirements

The components call the `MessagingBots.*` remote operations of MJAPI. They need the `TeamsMessagingExtension` entry in the MJAPI `mj.config.cjs`.
