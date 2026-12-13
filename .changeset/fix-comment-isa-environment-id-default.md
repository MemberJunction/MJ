---
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/graphql-dataprovider": patch
---

Fix IS-A child create failing with `Validation failed for parameter 'p$7'. Invalid GUID` (`SET @EnvironmentID = ''`) when creating anchored comments or field suggestions before Chat has initialized `_lastEnvironmentId`:
- `GraphQLDataProvider.Save()` now resolves inherited `DefaultValue` across the IS-A parent chain, extracts literal UUID defaults cleanly, omits NOT NULL `uniqueidentifier` fields with no literal UUID default instead of fabricating `''`, and preserves pre-save `wasSaved` state on `ISAParent` snapshots so whole-chain IS-A creates do not spuriously send the client-minted PK as a promotion.
- `ConversationEngine.CreateAnchoredConversation()`, `CreateFieldSuggestion()`, and `CreateConversation()` fall back to `DEFAULT_ENVIRONMENT_ID` (`MJEnvironmentEntityExtended.DefaultEnvironmentID`) when `environmentId` and `_lastEnvironmentId` are empty or null.
- `EntityField.Validate()` rejects empty/whitespace strings on `uniqueidentifier` fields cleanly, and `BaseEntity.AttachToParent()` suppresses spurious `Error in BaseEntity.Load(...)` logs during missing-parent existence probes.
