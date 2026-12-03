# @memberjunction/ng-messaging-bots

Angular components that set up Microsoft Teams bots for MemberJunction agents.

- `<mj-messaging-bot-dialog>`: adds or edits a bot. It checks the Azure login, shows the messaging endpoint URL and downloads the Teams app package.
- `<mj-messaging-bot-list>`: lists the bots and edits the Teams publisher details.
- `<mj-publish-to-teams-button>`: opens the dialog for one agent, or downloads its app package when the agent already has a bot.

The components call the `MessagingBots.*` remote operations of MJAPI. They need the `TeamsMessagingExtension` entry in the MJAPI `mj.config.cjs`.
