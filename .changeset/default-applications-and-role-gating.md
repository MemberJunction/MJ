---
"@memberjunction/core": minor
---

Standardize MJ Core default applications, `DefaultSequence` ordering, and `MJ: Application Roles` gating across all 35 active core applications:

- **Tier 1 (`DefaultForNewUser: true`, accessible to `UI`, `Developer`, `Integration`)**: `Home` (-1), `Chat` (10), `Library` (20), `Notetaker` (30), `My Agents` (40), `My Connected Accounts` (50), `Data Explorer` (60).
- **Tier 2 (`DefaultForNewUser: false`, accessible to `UI`, `Developer`, `Integration`)**: `Dashboards` (70), `Lists` (80), `File Browser` (200), `Meet` (210), `Realtime Recordings` (220), `Routines` (230), `Knowledge Hub` (240), `Predictive Studio` (250), `Video Studio` (260).
- **Tier 3 (`DefaultForNewUser: false`, restricted to `Developer` and `Integration` with `CanAdmin: true`)**: `Admin` (900), `Permissions` (910), `AI` (920), `Agent Feedback` (930), `Actions` (940), `Workflows` (950), `Scheduling` (960), `Integrations` (970), `Credentials` (980), `Communication` (990), `Testing` (1000), `Rubrics` (1010), `Bulk Operations` (1020), `Component Studio` (1030), `Theme Studio` (1040), `Login Studio` (1050), `Version History` (1060), `Archiving` (1070), `Work Queue` (1080).
