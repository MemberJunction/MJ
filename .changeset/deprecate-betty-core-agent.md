---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/ai-betty": minor
"@memberjunction/ai-betty-bot": minor
---

Disable the hardcoded core `Betty` agent (including `ExposeAsAction: false`) and `Betty` action in MJ metadata (preserving their stable UUIDs so existing run history and foreign keys remain intact), refuse inactive agents up front in `Execute Agent` (`AGENT_NOT_ACTIVE`), decouple `Knowledge Base Research Agent` onto `Scoped Search`, and mark `@memberjunction/ai-betty`, `@memberjunction/ai-betty-bot`, and `BettyAction` as `@deprecated` for removal in MemberJunction 7.x.

**Upgrade note:** Installations that use Betty should install the standalone Betty Local Open App (`mj app install https://github.com/BlueCypress/betty-open-app`) when upgrading.
