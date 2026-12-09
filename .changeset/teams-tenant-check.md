---
"@memberjunction/messaging-adapters": patch
---

Teams: the bot now accepts Teams activities only from its own Microsoft Entra tenant (`MicrosoftAppTenantId`) and the tenants in the new `AllowedTenantIDs` setting. Activities from any other tenant, or with no tenant, are refused before they are handled, and with no tenant configured all Teams activities are refused. The sender email is used to find the MJ user only for a Teams activity from an allowed tenant, so other channels, such as Web Chat and Direct Line, no longer supply a sender email.
