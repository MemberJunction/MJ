# @memberjunction/core-entities-server

## 5.51.12

### Patch Changes

- e32362c: Security fix in encrypted field handling. `MJ: Credentials.Values` and the other core secret fields (`IsProtectedEncryptedField` in `@memberjunction/core`) are now used only by server-side code, which still reads them decrypted; API callers and sandboxed Runtime actions get the placeholder `[!ENCRYPTED$]`, whatever the field's settings say. Cache-invalidation broadcasts and CloudEvents leave out the row of any entity with an encrypted field the API may not decrypt; CloudEvents carry only its key instead. Changing a field's encryption settings on `MJ: Entity Fields` is now Owner-only. The credential form shows that values are stored and replaces them only when asked. An API client that read `MJ: Credentials.Values` has to move that read to the server.
- a03f691: Security hardening for the 5.x line: hardens template compiling, action authorization, transport boundaries, error and credential redaction, GraphQL and payload limits, runtime policies, and sign-in email checks on MJServer and the MCP server.

  Upgrade notes:
  - **New setting: require a verified email to sign in.** `userHandling.requireVerifiedEmail` (default off, as on next) makes external sign-ins to MJServer and the MCP server (bearer tokens and the OAuth proxy) carry a verified email claim (`email_verified` or Entra ID `xms_edov`). Before turning it on, check your sign-in provider: Microsoft Entra ID tokens include neither claim unless the tenant is configured to send `xms_edov`. List such a provider by name (for example `'azure'`) or issuer URL in `userHandling.verifiedEmailOptionalProviders` to keep it working. A claim that says the address is not verified is always refused, whatever the setting.
  - **Listed providers sign in with the address their provider reads.** On MJServer, a provider in `verifiedEmailOptionalProviders` whose token has no verification claim is admitted through the address its provider class reads; for Entra ID (`msal`) that is `email`, or `preferred_username` when `email` is missing. The MCP server (bearer tokens and the OAuth proxy) still needs the `email` claim for listed providers. A claim that says the address is not verified is always refused, and a per-provider `requireVerifiedEmail: true` still needs a verified `email` claim.
  - **Verification claims must be readable.** An `email_verified` or `xms_edov` claim that is not a recognised true or false value (for example `0` or `'nope'`) counts as not verified. A `null` or blank claim counts as missing.
  - **Templates render as the calling user.** `{% template %}` and `{% AIPrompt %}` tags need a render user. Prompt runs, message sends, template runs and the other server callers now pass the user they already have. Custom code that calls `RenderTemplate` or `RenderTemplateSimple` should pass `ContextUser`.
  - **Error messages are generic.** GraphQL and REST clients get a fixed message and code for server failures. Validation refusals keep their text. Clients that parsed raw error text need to read the code instead.
  - **New default limits.** Views and queries that clients request through GraphQL, REST, MCP and A2A return at most 10,000 rows unless `limits.resourceGuards` raises the limit. An entity's own `UserViewMaxRows` always applies, even above that limit. Ad-hoc SQL keeps the limit wherever it runs. Server code that reads outside a client request, engine cache loads and Predictive Studio training and scoring reads still read their full record sets. A cache refresh whose changes exceed the limit reloads the full view. Batch item and byte limits, a vector batch size cap, and GraphQL depth and alias limits also apply.
  - **Daily usage caps.** The defaults are 100 message recipients per user per day and $10 of direct model spend per day. Set them in the `usage` config. `RequireRedis` defaults to false. Before each model call the server holds an estimate based on the prompt's size and the model's price, then settles to the real cost. Prompts and embeddings run as the system user are not held. `{% AIPrompt %}` template tags count toward the same caps. A refusal names the cap that was reached.
  - **Send Single Message has a default cap when no server is running.** CLI and other standalone hosts get the same 100 recipients per day. Non-email channels (for example SMS or chat IDs) accept their own recipient formats.
  - **Template content saves check permissions.** Saving template content needs write permission on the template content entity through a role other than the shipped `UI` role (Owners always pass).
  - **Inactive actions are refused**, including on entity-action and scheduled paths. An action also stops when its filters decline it. Actions an agent calls from inside another action, and actions added to an agent for one run, are checked against the calling agent's grants; an explicit revocation on the agent still wins. Code run through a runtime action bridge runs its listed actions as part of the outer action only when that action is a stored, active, approved runtime action; other callers (such as Execute Code) have each invoked action checked on its own.
  - **Scheduled jobs run as their owner.** The owner must be an active user with access to the job's action. At startup, active jobs with no owner are assigned to the System user, even when polling starts under a custom system user; jobs that stay without an owner are logged. An Owner who activates a job with no owner becomes its owner. "Execute Scheduled Job Now" needs the job's owner or an Owner.
  - **API keys.** Owners can revoke the key of a deactivated user; reassigning or reactivating a key still needs an active user. In the API key dialog, non-Owners enter the exact name of one entity they can read; the key is limited to it.
  - **Owner-only config writes.** Only Owners can change artifact types, MCP servers, entity action params, action filters, authorizations and similar config entities.
  - **Multi-tenancy with header context** returns 400 for requests that have no valid tenant header, except for the system user. Mapped tenant columns must be real fields. Entities that are not tenant-scoped can be saved and deleted without a tenant context.
  - **CodeGen defaults** no longer give the UI role read access on new entities.

- Updated dependencies [e32362c]
- Updated dependencies [a03f691]
  - @memberjunction/core@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/ai-vector-dupe@5.51.12
  - @memberjunction/generic-database-provider@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/scheduling-engine@5.51.12
  - @memberjunction/ai-engine-base@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/aiengine@5.51.12
  - @memberjunction/tag-engine@5.51.12
  - @memberjunction/ai-vectordb@5.51.12
  - @memberjunction/ai-vectors-memory@5.51.12
  - @memberjunction/doc-utils@5.51.12
  - @memberjunction/integration-engine@5.51.12
  - @memberjunction/integration-pk-classifier@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/ai@5.51.12
  - @memberjunction/ai-provider-bundle@5.51.12
  - @memberjunction/predictive-studio-core@5.51.12
  - @memberjunction/sql-converter@5.51.12
  - @memberjunction/sql-dialect@5.51.12
  - @memberjunction/sql-parser@5.51.12

## 5.51.11

### Patch Changes

- ed2d04d: Security fix in conversation access.
- 9a0b558: Security fix in conversation saves.
- 30b52d9: Security fix in conversation saves.
- f63e5ca: Security fix in change history reads. Filters and sorts on the change payload columns of `MJ: Record Changes` are refused for non-system callers; filter on Entity, EntityID, RecordID, Type or ChangedAt.
- fa1dad3: Security fix in conversation access (counts). Conversation counts and pages are scoped in SQL to the conversations the caller can read, so `count_only` results and `TotalRowCount` count those rows and a grid can page through every one of them. A conversation count that was not scoped reports zero. Reads are not served from the server cache, and RunView aggregates are refused for every user but the system user.
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [03d98dd]
- Updated dependencies [f63e5ca]
- Updated dependencies [fa1dad3]
- Updated dependencies [816dc6b]
- Updated dependencies [5ec5c82]
- Updated dependencies [5ec5c82]
- Updated dependencies [bad64c0]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/actions-base@5.51.11
  - @memberjunction/generic-database-provider@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/tag-engine@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/sql-parser@5.51.11
  - @memberjunction/sql-dialect@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/scheduling-engine@5.51.11
  - @memberjunction/ai-engine-base@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/aiengine@5.51.11
  - @memberjunction/ai-vectordb@5.51.11
  - @memberjunction/ai-vector-dupe@5.51.11
  - @memberjunction/ai-vectors-memory@5.51.11
  - @memberjunction/doc-utils@5.51.11
  - @memberjunction/integration-engine@5.51.11
  - @memberjunction/integration-pk-classifier@5.51.11
  - @memberjunction/ai@5.51.11
  - @memberjunction/sql-converter@5.51.11
  - @memberjunction/ai-provider-bundle@5.51.11
  - @memberjunction/predictive-studio-core@5.51.11

## 5.51.10

### Patch Changes

- 1b04a9d: Security fix in file storage access (backport of #5175).
- 0eb8b26: Security fix in owner checks for user routines and resource permissions (#6782).
- 86f0ebe: Security fix in magic link user record access.
- 3610088: Only an Owner may now create, change or delete the records that define access: Entity Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles. On MJ: Users, no save or delete may leave the platform without an active Owner other than the system user, and only an Owner may change the EmployeeID, LinkedRecordType, LinkedEntityID and LinkedEntityRecordID links on a user record. Metadata sync and CodeGen run as the system user and are unaffected. Deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.
- 707a010: Security fix in Magic Link Baseline row filters (backport #7607).
- 00d8e94: Security fix in conversation message checks.
  - Conversation messages (`MJ: Conversation Details`) saved or deleted on the server now go through the conversation's permission check, the same as on 6.x: the user must own the conversation or hold an `Edit` or `Owner` resource permission on it, and only the owner may set `UserRating` or `UserFeedback`. Saves with no user context are unchanged.
  - A refused save or delete now records the reason in `LatestResult`.
  - When the user cannot read the conversation, the check looks it up as the system user and refuses the write if it exists.
  - Web-widget guest chats write the conversation and the agent's reply as the guest, while the run's own records stay with the system user. `AgentRunner.RunAgentInConversation` takes an optional `ConversationWriter` for this, and `UserPayload.ElevatedFrom` names the guest.
  - Realtime sessions write the hidden artifact anchor message as the caller.
  - A saved message cannot be moved to another conversation, and its `ID`, `ConversationID`, `UserRating` and `UserFeedback` cannot take their values from a transaction variable.
  - The server registers the system user lookup on every database platform, so the conversation lookup also works on PostgreSQL.

  Upgrade note: code that saves a conversation message as a different user from the conversation's owner now needs that user to hold an `Edit` or `Owner` permission on the conversation. This includes answering an agent request that was reassigned to another user. Code that changes `ConversationID` on an existing message, or sets one of the fields above from a transaction variable, is now refused.

- Updated dependencies [1b04a9d]
- Updated dependencies [0eb8b26]
- Updated dependencies [2a5b6f5]
- Updated dependencies [686baa5]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [00d8e94]
- Updated dependencies [b49986a]
- Updated dependencies [9fdb8f0]
- Updated dependencies [1567335]
- Updated dependencies [e1f383d]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/aiengine@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/doc-utils@5.51.10
  - @memberjunction/generic-database-provider@5.51.10
  - @memberjunction/ai-engine-base@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/tag-engine@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/ai-vectordb@5.51.10
  - @memberjunction/ai-vector-dupe@5.51.10
  - @memberjunction/ai-vectors-memory@5.51.10
  - @memberjunction/integration-engine@5.51.10
  - @memberjunction/integration-pk-classifier@5.51.10
  - @memberjunction/scheduling-engine@5.51.10
  - @memberjunction/ai-provider-bundle@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/predictive-studio-core@5.51.10
  - @memberjunction/global@5.51.10
  - @memberjunction/sql-converter@5.51.10
  - @memberjunction/sql-dialect@5.51.10
  - @memberjunction/sql-parser@5.51.10

## 5.51.9

### Patch Changes

- 64eabbf: Security fix in realtime agent sessions for anonymous visitors (backport of #5997).
- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/ai-engine-base@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/aiengine@5.51.9
  - @memberjunction/tag-engine@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/ai-vectordb@5.51.9
  - @memberjunction/ai-vector-dupe@5.51.9
  - @memberjunction/ai-vectors-memory@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/doc-utils@5.51.9
  - @memberjunction/generic-database-provider@5.51.9
  - @memberjunction/integration-engine@5.51.9
  - @memberjunction/integration-pk-classifier@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/scheduling-engine@5.51.9
  - @memberjunction/ai-provider-bundle@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/predictive-studio-core@5.51.9
  - @memberjunction/global@5.51.9
  - @memberjunction/sql-converter@5.51.9
  - @memberjunction/sql-dialect@5.51.9
  - @memberjunction/sql-parser@5.51.9

## 5.51.8

### Patch Changes

- f125894: Security fix in transaction groups (backport of #7272).
- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/ai-engine-base@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/aiengine@5.51.8
  - @memberjunction/tag-engine@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/ai-vectordb@5.51.8
  - @memberjunction/ai-vector-dupe@5.51.8
  - @memberjunction/ai-vectors-memory@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/doc-utils@5.51.8
  - @memberjunction/generic-database-provider@5.51.8
  - @memberjunction/integration-engine@5.51.8
  - @memberjunction/integration-pk-classifier@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/scheduling-engine@5.51.8
  - @memberjunction/ai-provider-bundle@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/predictive-studio-core@5.51.8
  - @memberjunction/global@5.51.8
  - @memberjunction/sql-converter@5.51.8
  - @memberjunction/sql-dialect@5.51.8
  - @memberjunction/sql-parser@5.51.8

## 5.51.7

### Patch Changes

- b868da8: Security fix in Widget Guest row-level security (backport of #3885 and #6165). Ships metadata migrations; run `mj migrate` after upgrading.
- Updated dependencies [323f5bf]
- Updated dependencies [1065e96]
  - @memberjunction/generic-database-provider@5.51.7
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-engine-base@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/aiengine@5.51.7
  - @memberjunction/tag-engine@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/ai-vectordb@5.51.7
  - @memberjunction/ai-vector-dupe@5.51.7
  - @memberjunction/ai-vectors-memory@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/doc-utils@5.51.7
  - @memberjunction/integration-engine@5.51.7
  - @memberjunction/integration-pk-classifier@5.51.7
  - @memberjunction/scheduling-engine@5.51.7
  - @memberjunction/ai-provider-bundle@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/predictive-studio-core@5.51.7
  - @memberjunction/global@5.51.7
  - @memberjunction/sql-converter@5.51.7
  - @memberjunction/sql-dialect@5.51.7
  - @memberjunction/sql-parser@5.51.7

## 5.51.6

### Patch Changes

- Updated dependencies [14adf22]
- Updated dependencies [8dcd058]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [fade0f4]
- Updated dependencies [dc33c7f]
- Updated dependencies [fade0f4]
  - @memberjunction/sql-parser@5.51.6
  - @memberjunction/global@5.51.6
  - @memberjunction/integration-engine@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/generic-database-provider@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/ai-engine-base@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/aiengine@5.51.6
  - @memberjunction/tag-engine@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/ai-vectordb@5.51.6
  - @memberjunction/ai-vector-dupe@5.51.6
  - @memberjunction/ai-vectors-memory@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/doc-utils@5.51.6
  - @memberjunction/integration-pk-classifier@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/scheduling-engine@5.51.6
  - @memberjunction/ai-provider-bundle@5.51.6
  - @memberjunction/predictive-studio-core@5.51.6
  - @memberjunction/sql-converter@5.51.6
  - @memberjunction/sql-dialect@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [1db5794]
- Updated dependencies [5115043]
  - @memberjunction/core@5.51.5
  - @memberjunction/generic-database-provider@5.51.5
  - @memberjunction/ai-engine-base@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/aiengine@5.51.5
  - @memberjunction/tag-engine@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/ai-vectordb@5.51.5
  - @memberjunction/ai-vector-dupe@5.51.5
  - @memberjunction/ai-vectors-memory@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/doc-utils@5.51.5
  - @memberjunction/integration-engine@5.51.5
  - @memberjunction/integration-pk-classifier@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/scheduling-engine@5.51.5
  - @memberjunction/ai-provider-bundle@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/predictive-studio-core@5.51.5
  - @memberjunction/global@5.51.5
  - @memberjunction/sql-converter@5.51.5
  - @memberjunction/sql-dialect@5.51.5
  - @memberjunction/sql-parser@5.51.5

## 5.51.4

### Patch Changes

- 7ed8f3d: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

  Issue #4260 closed the `User.Type` route to elevated capability. Role assignment is the platform's other authority mechanism and was unguarded: no server-side entity subclass existed for either entity, so `ClassFactory` resolved the generated classes, whose `Validate()` knows nothing about who is calling. On a baseline seed — and verified against a live database — the `Developer` and `Integration` roles hold unfiltered `CanCreate`/`CanUpdate`/`CanDelete` on both entities. Reproduced end to end on the real stack before the fix: a caller whose `Type` is `'User'`, holding only `Developer` and `UI`, inserted a row granting itself `Integration` (`Validate()` passed, `Save()` returned `true`), and separately created a brand-new role.

  **`MJUserRoleEntityServer`** — a non-Owner may only grant, move or revoke a role they themselves hold. That subset rule is a ceiling: whatever a non-Owner does through this entity, the authority they hand out is authority they already had, so no sequence of calls lets a caller exceed their own grant. Delegated administration, IdP/group sync and onboarding automation — the legitimate non-Owner uses `User.Type` does not have — all keep working. On an update the pre-save `RoleID` is checked as well as the new one, so an assignment cannot be repointed to strip someone of a role the caller does not hold. `UserID` is deliberately not frozen: moving a grant between users stays inside the same ceiling. One consequence of that is chosen knowingly rather than incidental — because revocation shares the granting ceiling, a non-Owner may repoint or delete **any** user's assignment of a role the caller also holds, including an Owner's. That is not escalation: Owner authority lives in `User.Type`, which #4260 froze, and not in a role. It does let one non-Owner strip peers of a role they share, which is deprivation rather than elevation — reversible by an Owner and recorded in Record Changes. Narrowing revocation to the caller's own row would close it only by breaking delegated administration, the legitimate non-Owner use this rule exists to preserve.

  **`MJRoleEntityServer`** — a non-Owner may not create, change or delete a role. Every field on this entity is authority-bearing: `Name` is what user/role synchronization matches on, `DirectoryID` maps an external directory group to the role, and `SQLName` decides which database role CodeGen grants object rights to.

  Both guards override `Save()` and `Delete()` alongside `Validate()`, so the rules hold on every write path — GraphQL resolvers, Remote Operations, the Create/Update/Delete Record actions, metadata sync, one-off scripts — and cannot be switched off by the `ReplayOnly` save option, which skips `Validate()` while still performing the write. Both are pure: they read only the record's own field state and the caller's already-cached roles, so they cost nothing per save and are unit-testable without a database.

  **Upgrade notes.**
  - **Explorer's role-management screen stops working for non-Owner administrators.** It has no Owner gate of its own today, so a Developer-role non-Owner reaches it in practice; creating, renaming and deleting roles from it are now refused with a message naming the rule. This is the same trade-off #4260 accepted for the user-management screen.
  - **Explorer's bulk role assignment now checks each `Save()` return.** `executeBulkRoleAssign` enrols each row in a transaction group, where `Save()` reports only _enrolment_ — the provider queues the item locally and returns `true` without a round trip. A row refused **client-side** (a `CheckPermissions` denial or a field-rule failure) does return `false` and is never enrolled; that return was ignored, so an all-refused batch left the group empty, and an empty group's `Submit()` returns `true` for having nothing to do — the screen reported success having assigned nothing. It now collects each such refusal with the user it applies to and surfaces them.

    To be precise about what this does **not** cover: the role-elevation guard added here is server-side only (`@memberjunction/core-entities-server` is not a browser dependency), so it refuses during `Submit()`, not during `Save()` — and that refusal currently reaches the user nowhere at all. `ExecuteTransactionGroup` on the server discards its own `Save()`/`Delete()` return values, so a refused row never enrols in the server's group either; an all-refused batch submits an empty group, whose `Submit()` returns `true` for having nothing to do, and the screen closes with no message. Verified end to end against a live server: a non-Owner assigning a role they do not hold is correctly **refused** — no row is written, the guard works — but is **reported as success**. This is a pre-existing gap in that resolver (it predates this PR and equally affects `MJ: Users` via issue #4260), tracked as issue #4309 and deliberately not closed here.

  - **`AssignUserRolesAction` now fails the whole batch when the caller does not hold the role.** The core action (`CoreActions/src/custom/user-management/assign-user-roles.action.ts`) builds its `MJ: User Roles` object with `params.ContextUser` and assigns atomically, so a refused `Save()` rolls the transaction back and the action returns `Success: false` with `ResultCode: 'FAILED'` carrying the guard's message. Nothing is partially assigned and nothing is swallowed — unlike the transaction-group paths above, this one already reports its refusal. The "onboarding automation" the subset rule preserves is therefore preserved exactly where the automation's context user holds the role being granted: an automation running as a non-Owner that grants roles its own context user does not hold must be given those roles, or an Owner context user.
  - **`SyncRoles` / `SyncUsers` / `SyncRolesAndUsers` are unaffected on a default install** — all three carry `@RequireSystemUser()`, and `getSystemUser()` resolves the seeded `Type='Owner'` system user. A deployment whose system user is **not** an Owner will see those sync paths fail closed at the save, loudly rather than silently, for the same reason #4260 documented.
  - **Not closed by this change:** `MJ: Entity Permissions` carries the same unfiltered `Developer`/`Integration` grant, so a holder of either role can still widen a role's permissions directly. That is an independent route with its own decision to make about the invariant, so it is deliberately out of scope here rather than fixed in passing; this changeset does not claim to close it.

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction).

- d59ca3f: Data Context Items of type `sql` no longer run caller-written SQL unchecked (security C7).
  - **`GetDataContextData` / `GetDataContextItemData`.** A data context's SQL items now run only for its owner or an administrator (Owner-type user), never for a scope-limited (magic-link) session, and only on the read-only provider. The read-write pool is never used for them. Before it runs, each item's SQL must pass the checks `ExecuteAdhocQuery` applies: a single read statement (`RenderPipeline` with `RequireReadStatement`) whose every table is an entity base view the caller may read in full. Both queries reject an ID that is not a UUID, and items now load for the calling user.
  - **Per-item results.** A SQL item that may not run is refused on its own. `GetDataContextData` still loads the other items and returns one entry per item, in item order, in `Results` (the data, or null) and `ErrorMessages` (null, or the reason). `Success` is true, and `ErrorMessages` null, only when every item loaded, so a client that treats `Success: false` as an error still sees one.
  - **`DataContextItemServer.LoadFromSQL`** runs the item's SQL through the data source's `RunQuery({ SQL })` ad-hoc path for the context user. It refuses a raw connection pool, a missing context user, and an item with no SQL. `mssql` is no longer used.
  - **`MJ: Data Context Items`.** A new server entity class, `MJDataContextItemEntityServer`, lets only an Owner-type user save an item that is a SQL item or holds SQL text: create it, change any of its fields, or move it. It reads the item's values, not which fields changed. It applies the same rule to `ReplayOnly` saves, which skip `Validate()`.
  - **`UpdateMJDataContextItem` always loads the stored row.** `ResolverBase.UpdateRecord` now always loads the stored row for `MJ: Data Context Items`, as it already does for entities that track record changes. Client-supplied `OldValues___` can no longer decide the item's starting state, so a client cannot hide a SQL item by repeating its new values as old ones or by leaving `Type` and `SQL` out.

  Upgrade note:
  - Deployments without a read-only database login (`dbReadOnlyUsername` / `dbReadOnlyPassword`) can no longer run SQL data context items. The other items of a data context still load.
  - Existing SQL items are refused when a non-owner loads them, when their SQL is not a single read over entity base views, or when the ad-hoc path's keyword check refuses it (for example a `REPLACE(` call, which `ExecuteAdhocQuery` already refuses). `GetDataContextItemData` also no longer returns a refused SQL item's cached data.
  - Users who are not Owner-type can no longer edit any field of a SQL item, including its cached data. They can still delete it, or turn it into another type by removing its SQL.

- 714400d: Security: client SQL fragments reach RunView only through the base-view clause screen. The screen moves from MJServer's `ResolverBase` into `@memberjunction/generic-database-provider` as `ClientClauseScreen`, and the provider exposes it as `ScreenClientClause`. It now also guards `RunViewsWithCacheCheck` (which also gets the `view:batch` API-key scope check), every ad-hoc list source by default (client-supplied, from the list and audience actions, or rebuilt from a stored list snapshot), the REST view routes (which also refuse a `ViewEntity` that was not loaded as an entity), and a saved view's stored WhereClause and sort (on save, and again when the view runs). The screen refuses a subquery over an entity the acting user reads under a row filter (role row-level security), the queried entity included, because a subquery reads the base view without it; the ad-hoc SQL screen uses the same rule. Both screens read table references from a walk of the whole parse tree (subqueries in CASE branches, HAVING and window clauses included, and every FROM item even when an alias repeats), refuse SQL whose SELECT keywords the walk does not account for, refuse a table function in FROM unless it is an unqualified built-in that reads only its arguments, and skip only the parse wrapper's own FROM item. `SQLParser.IdentifierAliases` exposes the names a fallback parse renamed, so bracket-quoted CTE names still resolve. The fallback takes those names from a prefix the SQL does not contain and keeps each one a separate token, so every name in that map is one the parser renamed. `SQLParser.IsIdentifierAliasName` reports that name form, and both screens refuse client SQL that uses it. The ad-hoc SQL screen exempts a FROM item as a CTE reference only when it is unqualified (`dbo` counts as a schema), is in the scope of a WITH that declares the name (its own SELECT or an enclosing one; a CTE body sees the CTEs before it, itself on SQL Server, and every CTE of a PostgreSQL WITH RECURSIVE list), and matches by the dialect's identifier rules (case-insensitive on SQL Server; on PostgreSQL unquoted names fold to lower case and quoted names match exactly). The parse-tree walk takes time linear in the size of the parse tree, and the fallback renaming and the forbidden-function check take time linear in the size of the SQL. A schema-qualified table reference, `dbo` included, resolves only to an entity in that schema. Client clauses may no longer call the functions the dialect forbids in caller SQL (`CallerSQLForbiddenFunctions`), and that shared list now also covers `pg_sleep*` on PostgreSQL and `OPENXML` on SQL Server. Only an Owner-type user may create or change a view with `CustomWhereClause` enabled; such a view's WhereClause is the one stored clause the screen leaves out. On PostgreSQL the screen reads `[Name]` bracket identifiers as the PostgreSQL provider does. Every RunView caller also gets a bracket- and `E''`-aware check that refuses statement separators and comments in filter, sort and search fragments, and a view ID is spliced into SQL only when it is a GUID. A stacked statement hidden from the keyword denylist by a quote inside a bracket identifier no longer reaches the database on these paths.
- f324af2: Saved queries, ad-hoc SQL and composed queries now render and run correctly on SQL Server and PostgreSQL in the shapes that previously failed or returned the wrong rows.
  - **Row caps and paging.** A query's own `TOP` / `LIMIT` / `OFFSET … FETCH` is kept: when the caller also passes `MaxRows`, the smaller wins and `TotalRowCount` follows. CTEs, `WITH RECURSIVE`, query hints, `SELECT DISTINCT`, set operations, `TOP PERCENT` / `WITH TIES` and SQL the parser cannot read are paged and capped by editing the statement in place, or as a derived table, instead of being rewritten from the syntax tree. Ad-hoc SQL with `MaxRows` is paged in the database instead of fetching every row. A requested cap that cannot be applied is logged; paging a `FOR JSON` / `FOR XML` query fails with an error that says so.
  - **Composition.** A dependency's trailing `;`, SQL Server `OPTION (…)` hints, template tags (`{% if %}` and similar) and doubled quotes in static values now compose correctly. The real composition token is resolved, not a copy in a comment or string literal. Composing into an outer `WITH` / `WITH RECURSIVE` produces one valid clause, and a dependency CTE that shares a name with one of the outer query's CTEs is renamed instead of declared twice. A query that references the same dependency twice saves one dependency row.
  - **PostgreSQL.** Pools get the `statement_timeout` and `idle_in_transaction_session_timeout` that match SQL Server's request timeout. Caller-supplied SQL runs in a rolled-back read-only transaction, and the read-only provider gets its own pool on the read-only login. Column references are read as names, and comment stripping no longer breaks dollar-quoted and `E''` strings.
  - **Caller-supplied SQL** must be a single read query. Ad-hoc SQL over GraphQL (`ExecuteAdhocQuery`) now runs through the read-only provider's own ad-hoc path, so it works on PostgreSQL too and pages the same way everywhere. `RunQueryParams.TimeoutSeconds` (ad-hoc SQL) and `ExecuteSQLOptions.timeoutMs` set a per-call limit that the database enforces: the request is cancelled on SQL Server, and `statement_timeout` applies on PostgreSQL. That limit can shorten the server's own limit but never lengthen it.
  - **What caller-supplied SQL may call.** Ad-hoc SQL, `TestQuerySQL` and query specs are refused when they call a function that runs SQL given as a string, or reads files or other databases (on PostgreSQL `query_to_xml` and its family, `ts_stat` and `ts_rewrite`, `dblink`, the server-file and large-object functions, and server-administration functions; on SQL Server `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE` and the trace and audit file readers). The list is the new `SQLDialect.CallerSQLForbiddenFunctions`. On PostgreSQL, advisory locks taken by such SQL are released before its connection returns to the pool, and MJAPI warns at startup when the read-only login can read base tables or server files.
  - **Dialects.** The rendering pipeline reads `SQLDialect` members (`SelectListPagingOrderBy`, `PagingRequiresOrderBy`, `QueryHintKeyword`, `SupportsEscapeStringLiterals`, `SupportsDollarQuotedStrings`, `StringLiteralPrefix`, `EscapeLikePattern`, `BooleanParameterValue`) instead of checking the platform name, so a new dialect declares its behaviour in one class.
  - **Text filters.** `sqlString` / `sqlIn` keep non-ASCII text on SQL Server, and the LIKE filters escape `[` (SQL Server) and `\` (PostgreSQL). SQL Server bracket-quoted identifiers escape `]`.
  - `RunQueryParams.MaxRows` documents that there is no default row limit, and that `MaxRows` limits the rows returned, not the work the database does.

- 5f9df91: Security: a non-Owner can no longer create, delete, or change privileged fields on `MJ: Users` rows (#4260)

  `MJ: Users` now has a server-side entity subclass enforcing, for any caller whose `Type` is not `'Owner'`:
  - **Create is refused outright.** The two config-driven creators of a `MJ: Users` row (JWT auto-provisioning, magic-link provisioning) resolve their creating user against the deployment's `contextUserForNewUserCreation` / `contextUserForProvisioning` setting, which — under the shipped default — names the seeded Owner-type system user. This closes a bypass where a non-Owner could instead create a row with a chosen `Name` (which has no unique index) matching that configured string, and win the "lowest ID" tiebreak `resolvePrincipalFrom` uses to pick which user the server provisions as.
  - **`Type` may not be changed** on an existing row — it is the column every Owner check in the platform reads, so writing it was equivalent to granting yourself superuser.
  - **Only the caller's own row may be modified**, compared against the pre-save `ID` so that rewriting `ID` cannot bypass it. If the pre-save identity cannot be established at all, the save is now refused rather than silently allowed.
  - **`Name` may not be changed** on an existing row — the same `resolvePrincipalFrom` matching described above runs on update too, so renaming yourself is an equally valid path to the same redirection.
  - **Delete is refused outright.** MJ deactivates users via `IsActive`; it does not delete them, and an unguarded delete let a non-Owner remove any account, Owners included.

  Owner-type callers — admins, and the seeded system user that auto-provisioning and magic-link provisioning run as under the shipped default — are exempt from all of the above, so user administration and JWT/magic-link provisioning are unaffected for a default install. `FirstName`, `LastName`, `Title` and `Email` remain freely editable by their owner.

  **Upgrade note — read before upgrading if you have customized user provisioning or administer users through a non-Owner role:**
  - **The broadest change: a non-Owner can no longer modify any OTHER user's row at all**, not merely the `Type` and `Name` fields (both of which are themselves _new_ restrictions in this same changeset, not pre-existing ones — see above). Every field on a row that is not the caller's own is now refused for a non-Owner caller. Concretely, this breaks Explorer's user-management screen for any role but Owner: `user-management.component.ts` has no Owner-only gate of its own, so a `Developer`-role admin who already reaches it today edits other users via `user-dialog.component.ts:181` and deactivates them via `toggleUserStatus` (`user-management.component.ts:570`) — after this change, **every one of those saves is refused** for a non-Owner. That is the screen's primary function.
  - If your `contextUserForNewUserCreation` or `contextUserForProvisioning` setting names a **non-Owner** user's `Name` or `Email` (the resolution ladder matches those two rungs without checking `Type`; only its System-by-ID and lowest-ID-Owner rungs guarantee an Owner), JWT auto-provisioning and magic-link provisioning will now **fail closed** at save time instead of silently creating rows as that non-Owner. Point the setting at an Owner-type user before upgrading.
  - **Deployments that grant non-Owner roles (e.g. `Developer`, `Integration`) update/create/delete access on `MJ: Users` should treat all of the above — create, delete, editing another user's row, and the `Type`/`Name` restrictions — as new behavior for that role**, not as pre-existing restrictions this release only tightens.

  This closes the capability half of #4260. The reachability half was fixed separately by narrowing the shipped `newUserRoles` default to `['UI']`. The guard is the durable fix of the two: it holds for any role a deployment grants, including custom ones, on every write path, whereas the config default only governs who gets the seeded roles. Enforcement is in `Validate()` plus `Save()` and `Delete()` overrides — the overrides matter because `BaseEntity.Save()` skips `Validate()` entirely for a `ReplayOnly` save without suppressing the write, so a validation-only guard would have been switchable off by a save option.

- Updated dependencies [4349a70]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [bba4ddc]
- Updated dependencies [ecb32fd]
- Updated dependencies [f666326]
- Updated dependencies [59e42d5]
- Updated dependencies [3e25fab]
- Updated dependencies [7ea6fe6]
- Updated dependencies [a907eae]
- Updated dependencies [6901aaa]
- Updated dependencies [c3ab75e]
- Updated dependencies [75e94d7]
- Updated dependencies [612f08e]
- Updated dependencies [05a3b17]
- Updated dependencies [6140c8f]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [714400d]
- Updated dependencies [adf661f]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/ai-vector-dupe@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/sql-dialect@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/generic-database-provider@5.51.4
  - @memberjunction/sql-parser@5.51.4
  - @memberjunction/scheduling-engine@5.51.4
  - @memberjunction/ai-engine-base@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/aiengine@5.51.4
  - @memberjunction/tag-engine@5.51.4
  - @memberjunction/ai-vectordb@5.51.4
  - @memberjunction/ai-vectors-memory@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/doc-utils@5.51.4
  - @memberjunction/integration-engine@5.51.4
  - @memberjunction/integration-pk-classifier@5.51.4
  - @memberjunction/ai-provider-bundle@5.51.4
  - @memberjunction/sql-converter@5.51.4
  - @memberjunction/ai@5.51.4
  - @memberjunction/predictive-studio-core@5.51.4

## 5.51.3

### Patch Changes

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [896268b]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/generic-database-provider@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/ai-engine-base@5.51.3
  - @memberjunction/aiengine@5.51.3
  - @memberjunction/tag-engine@5.51.3
  - @memberjunction/ai-vectordb@5.51.3
  - @memberjunction/ai-vector-dupe@5.51.3
  - @memberjunction/ai-vectors-memory@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/doc-utils@5.51.3
  - @memberjunction/integration-engine@5.51.3
  - @memberjunction/integration-pk-classifier@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/scheduling-engine@5.51.3
  - @memberjunction/ai@5.51.3
  - @memberjunction/ai-provider-bundle@5.51.3
  - @memberjunction/predictive-studio-core@5.51.3
  - @memberjunction/sql-converter@5.51.3
  - @memberjunction/sql-dialect@5.51.3
  - @memberjunction/sql-parser@5.51.3

## 5.51.2

### Patch Changes

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/aiengine@5.51.2
  - @memberjunction/scheduling-engine@5.51.2
  - @memberjunction/ai-engine-base@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/tag-engine@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/ai-vectordb@5.51.2
  - @memberjunction/ai-vector-dupe@5.51.2
  - @memberjunction/ai-vectors-memory@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/doc-utils@5.51.2
  - @memberjunction/generic-database-provider@5.51.2
  - @memberjunction/integration-engine@5.51.2
  - @memberjunction/integration-pk-classifier@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/ai-provider-bundle@5.51.2
  - @memberjunction/predictive-studio-core@5.51.2
  - @memberjunction/sql-converter@5.51.2
  - @memberjunction/sql-dialect@5.51.2
  - @memberjunction/sql-parser@5.51.2

## 5.51.1

### Patch Changes

- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/generic-database-provider@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/scheduling-engine@5.51.1
  - @memberjunction/ai-engine-base@5.51.1
  - @memberjunction/ai@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/aiengine@5.51.1
  - @memberjunction/tag-engine@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/ai-vectordb@5.51.1
  - @memberjunction/ai-vector-dupe@5.51.1
  - @memberjunction/ai-vectors-memory@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/doc-utils@5.51.1
  - @memberjunction/integration-engine@5.51.1
  - @memberjunction/integration-pk-classifier@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/ai-provider-bundle@5.51.1
  - @memberjunction/predictive-studio-core@5.51.1
  - @memberjunction/sql-converter@5.51.1
  - @memberjunction/sql-dialect@5.51.1
  - @memberjunction/sql-parser@5.51.1

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/scheduling-engine@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/tag-engine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-vectordb@5.51.0
  - @memberjunction/ai-vector-dupe@5.51.0
  - @memberjunction/ai-vectors-memory@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/doc-utils@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/integration-pk-classifier@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/predictive-studio-core@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-converter@5.51.0
  - @memberjunction/sql-dialect@5.51.0
  - @memberjunction/sql-parser@5.51.0

## 5.50.0

### Patch Changes

- 0ba33b3: Client-issue batch fixes. Exports (Query viewer, Data Explorer, and User Views) now cover the FULL result set — capped at 100k with an over-cap warning — instead of just the on-screen page, and the Data Explorer toolbar Export button opens a unified Excel/CSV/JSON dialog for every view type (Grid/Cards/Map/Timeline). UI-role users can now create and manage Lists, with owner-scoped delete (or Developer/Integration) enforced server-side on BOTH Lists and List Details — a List Detail's authorization is scoped through its parent List's owner, so a user can't delete membership rows of lists they don't own. Also: grid quick-filter matches hidden columns, primary-key integer columns render without thousands separators, the Queries search-box icon/placeholder overlap is fixed, and the streaming thinking-tag stripper no longer leaks partial `<think>`/`</think>` tags split across chunks — and now flushes a genuine trailing tag-prefix (e.g. a response ending in `<`) at end of stream instead of dropping it.
- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [ae992d2]
- Updated dependencies [f749574]
- Updated dependencies [deb02b4]
- Updated dependencies [45d762d]
- Updated dependencies [764d6f6]
- Updated dependencies [aa491dc]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/sql-converter@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/predictive-studio-core@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/tag-engine@5.50.0
  - @memberjunction/ai-vector-dupe@5.50.0
  - @memberjunction/doc-utils@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/integration-pk-classifier@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/scheduling-engine@5.50.0
  - @memberjunction/ai-vectordb@5.50.0
  - @memberjunction/ai-vectors-memory@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0
  - @memberjunction/sql-parser@5.50.0

## 5.49.0

### Patch Changes

- c5e4b9e: Agent conversation compaction: durable cross-turn summaries stored on the conversation (Sequence + SummaryPromptRunID, budget knobs on AIAgentType/AIAgent, Compaction run steps), conversation-history retrieval tools (getMessageBySequence, getMessagesByRange, searchConversation, summarizeRange), edit handling with OriginalMessageChanged flagging and a wired chat edit affordance, plus hardening fixes: failed message expansions now surface a reason to the model (breaks an unbounded retry loop), json5 ESM import fix restores the local JSON-repair tier, and SQLConverter no longer truncates PG column comments at escaped apostrophes.
- 6c910ef: Dialect-aware query extraction with QuerySQL-triggered re-extraction, PG double-quoted identifier unwrapping in SQL parser, lazy-load QueryEngine in MJQuerySQLEntityServer, and suppress full_access scope probe from API key usage logs
- b52ffa8: Fix four silent-failure bugs found while triaging the open issue backlog. Each one looked correct from the outside while doing nothing, or doing the wrong thing, at runtime. No schema changes.

  **`BaseLLM` silently truncated streamed responses (`@memberjunction/ai`).** The streaming chunk loop caught any mid-stream error, logged it, and then finalized the response as a **success**. A dropped connection, a provider fault, or an abort part-way through a stream produced truncated content that the caller was told was complete — under every provider, for every streaming consumer. Genuine failures now surface as failures; cancellation is still routed to the driver's `finalizeStreamingResponse`, since providers differ on whether an abort throws there or simply ends iteration.

  **No LLM driver honored `ChatParams.cancellationToken`** (13 provider packages). The field existed on `ChatParams` and zero drivers read it, so an aborted or timed-out request abandoned the promise while the socket kept streaming and pinning buffers. Now forwarded to the SDK across all 19 drivers — 13 fixed directly, the remaining 6 inheriting from `OpenAILLM` / `GeminiLLM` — on both the streaming and non-streaming paths. The mechanism differs per provider and was verified rather than assumed — Bedrock takes `abortSignal` (not `signal`); Ollama has no per-request hook at all, so the signal is threaded through a custom `fetch`; and `Inception` overrides both chat paths without calling `super`, so it does not inherit the fix from `OpenAILLM` despite appearing to. An abort is reported `Fatal` / `canFailover: false`, because `ErrorAnalyzer` otherwise classifies it as retriable — meaning a request the user just cancelled would have been retried.

  **Prompt execution could not be bounded (`@memberjunction/ai-prompts`, `@memberjunction/ai-core-plus`).** On the single-model path the model call was awaited with no bound unless the caller hand-supplied an `AbortSignal`, so a hung provider connection never resolved. Adds a per-request `AIPromptParams.timeoutMS` and a typed `AIPromptTimeoutError` that `ErrorAnalyzer` classifies as retriable, so a timeout now flows into the existing retry/failover machinery instead of hanging. The timeout and any caller-supplied token compose — neither is discarded. Enforcement lives in `executeModel`, the one method the parallel coordinator also inherits, so the single-model and parallel paths cannot diverge. (Issue #3064 was filed as "`AIPromptRunner` does not enforce `AIPrompt.TimeoutMS`", but that column does not exist — the bound could not be expressed at all. A prompt-level column is tracked separately in #3133.)

  **A malformed deny-list silently disarmed the Predictive Studio leakage guard** (`@memberjunction/predictive-studio*`, `@memberjunction/core-entities-server`, `@memberjunction/ng-dashboards`). Pasting a bracketed list into the pipeline editor produced `DenyFields: ["[CheckInTime", …, "Status]"]`; the deny-set then matched nothing, so the most dangerous leak columns trained completely unguarded and the save was accepted. The editor no longer manufactures the bad input, a new `MJMLTrainingPipelineEntityServer.ValidateAsync` rejects it at save, and the dominance threshold is clamped at enforcement time so rows written before this validation existed cannot disable the guard. Also unifies `DEFAULT_DOMINANCE_THRESHOLD`, which was defined twice with different values (`0.85` vs `0.6`) — agent-authored pipelines had been held to a materially laxer guard than hand-authored ones.

  **Dead CSS shipped to production (`@memberjunction/ng-dashboards`, `@memberjunction/ng-conversations`).** These packages build with bare `ngc` — no Sass step — so `styleUrls` content is embedded verbatim. Native CSS nesting makes `&:hover` accidentally work, but it cannot do string concatenation, so every `&__elem` / `&--modifier` rule was silently dropped. Three components were affected. **This resurrects styling that has never rendered**: the realtime media-surface tab bar had no active-tab indicator, and evidence playback had no active-turn highlight and no played-progress color on its waveform. A new `check:ui-ngc-scss` CI gate prevents the trap re-arming.

  Also fixes `@memberjunction/ai-azure`, whose unit tests had never actually run — the package had test files and a vitest config but no `test` script.

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [88d707b]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [7d6e8fb]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/sql-converter@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/scheduling-engine@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/sql-parser@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/predictive-studio-core@5.49.0
  - @memberjunction/ai-vectordb@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/tag-engine@5.49.0
  - @memberjunction/ai-vector-dupe@5.49.0
  - @memberjunction/ai-vectors-memory@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/doc-utils@5.49.0
  - @memberjunction/integration-pk-classifier@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [c20723a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/tag-engine@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-vectordb@5.48.0
  - @memberjunction/ai-vector-dupe@5.48.0
  - @memberjunction/ai-vectors-memory@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/doc-utils@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/integration-pk-classifier@5.48.0
  - @memberjunction/scheduling-engine@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-converter@5.48.0
  - @memberjunction/sql-dialect@5.48.0
  - @memberjunction/sql-parser@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/sql-converter@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/tag-engine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-vectordb@5.47.0
  - @memberjunction/ai-vector-dupe@5.47.0
  - @memberjunction/ai-vectors-memory@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/doc-utils@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/integration-pk-classifier@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/scheduling-engine@5.47.0
  - @memberjunction/sql-parser@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/tag-engine@5.46.0
  - @memberjunction/ai-vectordb@5.46.0
  - @memberjunction/ai-vector-dupe@5.46.0
  - @memberjunction/ai-vectors-memory@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/doc-utils@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/integration-pk-classifier@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/scheduling-engine@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-converter@5.46.0
  - @memberjunction/sql-dialect@5.46.0
  - @memberjunction/sql-parser@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/tag-engine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-vector-dupe@5.45.1
  - @memberjunction/scheduling-engine@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/ai-vectordb@5.45.1
  - @memberjunction/ai-vectors-memory@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/doc-utils@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/integration-pk-classifier@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/sql-converter@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/sql-parser@5.45.1

## 5.45.0

### Minor Changes

- 19ec4b0: Phase 2 of the core AI Skill library: seven new skills (Document Builder, Communications, Data Import & Transform, File Management, Scheduling & Automation, Lists & Audiences, Code & Computation) with externalized instruction templates and bundled actions/sub-agents; the SkillSmith meta-agent (interviews, discovers bundle members, drafts guardrailed instructions, persists skills as Pending for review); and MJAISkillEntityServer, which defaults AISkill.CreatedByUserID to the context user so programmatic creation paths (Create Record action, scripts) work without knowing the acting user's ID.
- c1f2d3d: User Routines (P1.5): user-owned scheduled/monitoring routines that run an Agent, Action, or Prompt on a cron schedule. New UserRoutine/UserRoutineRecipient/UserRoutineRun schema; UserRoutineDispatcherDriver scheduled-job driver (1-minute sweep, claim-before-run, bounded concurrency, per-routine isolation, runs as the owner, Template-driven notifications with OnChange result-hash detection, RequestedSkillIDs pre-arming for Agent targets); pure UserRoutineProcessor schedule/notify primitives shared with MJUserRoutineEntityServer (NextRunAt on save, cron validation) and MJUserRoutineRecipientEntityServer (User-xor-Email); lazy non-startup UserRoutineEngine; new @memberjunction/ng-user-routines widget set (list/editor/history + command-center composite + slide-in, cancelable Before/After events, Agent-only creation with categorical ng-trees picker); conversations bottom-sidebar Routines section gated by ShowRoutines input AND entity-Read permission (hosted in both the generic workspace sidebar and Explorer's Chat wrapper); Routines Explorer app; pure cron preset/describe helpers now in @memberjunction/global (CronUtils); mj-tree gains a DefaultExpansion input ('first-level' | 'all' | 'none'); BaseScheduledJob gains IsHighFrequencyByDesign so by-design pollers (the routine dispatcher) opt out of the high-frequency cron warning; Agent-target routines run inside a dedicated per-routine Conversation (Application-scoped via the Routines app so it stays out of the default chat list; RunAgentInConversation writes proper user/assistant turns; standalone fallback when the app is absent); UserRoutine.ConversationID schema + open-conversation and open-execution-record event chains through the conversations hosts; server-side cascade delete (recipients + run bookkeeping) so routines that have run delete cleanly; agent picker is a compact mj-tree-dropdown (DefaultExpansion pass-through added); mj-slide-panel settles to transform:none when open so position:fixed descendants (dropdown panels) keep true viewport coordinates; time-relative sidebar/card/history text is snapshot-based (NG0100 fix); 16-test live integration suite + live Playwright E2E; Explorer notifications page rebuilt (day-grouped cards, sanitized HTML + Markdown message rendering with expand/collapse previews, snapshot relative times, removal of a test harness that created junk Conversations on Mark-All-Read) and the seeded routine notification template gains a compact Markdown Text body that the dispatcher now prefers for in-app delivery (the HTML document stays for email); new @memberjunction/ng-composer package extracts the conversations message composer (mention editor + dropdown + message input box) so the routine editor's InitialMessage field uses the mention editor without an ng-conversations dependency cycle — and the composer's mention/command triggers are PLUGGABLE: a generic ComposerTriggerProvider contract (TriggerChar/Key/Priority/GetSuggestions, generic MentionSuggestion with provider-supplied presets) with two supply modes (explicit [TriggerProviders] list, or ClassFactory discovery via @RegisterClass(ComposerTriggerProvider,'<key>') filtered by [ExcludedTriggerKeys]), leaving ng-composer with ZERO AI knowledge; the AI plugins moved to ng-conversations (composer-plugins: 'agent-mentions' '@' agents+users w/ configuration presets, 'record-mentions' '#' entities+queries, 'skill-commands' '/' skills — tree-shake-guarded by LoadComposerPlugins(); MentionAutocompleteService moved back to ng-conversations as a BaseSingleton engine shared by plugins and components) plus a new mj-ai-composer wrapped component that proxies the full mj-message-input-box surface with the AI triggers built in and familiar EnableAgentMentions/EnableEntityMentions/EnableSkillCommands convenience flags (the chat composer now uses it); the routine editor uses discovery mode with agent-mentions excluded.

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [f99cbc1]
- Updated dependencies [11d5b4e]
- Updated dependencies [fbee64c]
- Updated dependencies [81a8aa2]
- Updated dependencies [82ca89b]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
- Updated dependencies [d461df0]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/scheduling-engine@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/tag-engine@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-vectordb@5.45.0
  - @memberjunction/ai-vector-dupe@5.45.0
  - @memberjunction/ai-vectors-memory@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/doc-utils@5.45.0
  - @memberjunction/integration-pk-classifier@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0
  - @memberjunction/sql-converter@5.45.0
  - @memberjunction/sql-dialect@5.45.0
  - @memberjunction/sql-parser@5.45.0

## 5.44.0

### Minor Changes

- 1367fbb: AI Skill permissions (full agent parity) + `/skill` composer invocation. Skills now use the same dedicated-table, **open-by-default** permission model as AI Agents via `MJ: AI Skill Permissions`: a cached runtime helper (`AISkillPermissionHelper`, open-by-default) and a unified-engine provider (`AISkillPermissionProvider`, closed-by-default / Sharing Center), grantee-exclusivity enforced by `MJAISkillPermissionEntityServer`, and a `GetSkillsForAgent(agent, user?)` filter so the model's skill catalog is intersected with the acting user's Run permission. The old `AI Skills` Resource-Type sharing is retired in favor of a skill-scoped permissions grid (`SkillPermissionsPanel`/`Dialog`/`Service`), with the `Can Share Skills` authorization repointed to it. End users invoke a skill for a message by typing `/skill-name` in the conversation composer (mirrors `@agent`/`#entity`; picker filtered by permission, chips use `AISkill.IconClass`/`Color`); selected IDs thread through the client → resolver → runtime chain as `ExecuteAgentParams.requestedSkillIDs` (both the `RunAIAgent` and `RunAIAgentFromConversationDetail` mutations), and `BaseAgent.preActivateRequestedSkills` activates them at run start only if they survive the guard (agent-accepted ∩ user-permitted). Requires the companion Agent Skills migration + CodeGen.

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/ai-vectordb@5.44.0
  - @memberjunction/ai-vector-dupe@5.44.0
  - @memberjunction/ai-vectors-memory@5.44.0
  - @memberjunction/tag-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/skip-types@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/doc-utils@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/integration-pk-classifier@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0
  - @memberjunction/sql-converter@5.44.0
  - @memberjunction/sql-dialect@5.44.0
  - @memberjunction/sql-parser@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/tag-engine@5.43.0
  - @memberjunction/ai-vectordb@5.43.0
  - @memberjunction/ai-vector-dupe@5.43.0
  - @memberjunction/ai-vectors-memory@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/doc-utils@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/integration-pk-classifier@5.43.0
  - @memberjunction/skip-types@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0
  - @memberjunction/sql-converter@5.43.0
  - @memberjunction/sql-parser@5.43.0

## 5.42.0

### Minor Changes

- 0fa3cbc: Record Set Processing & Record Processes, plus the Remote Operations primitive.

  **Remote Operations** (`@memberjunction/core`, `@memberjunction/global`, `@memberjunction/graphql-dataprovider`, `@memberjunction/server`) — a typed, provider-routed capability the browser and server both invoke through one call site, the peer of `BaseEntity` (CRUD) and `RunView` (set reads):
  - `BaseRemotableOperation<TInput,TOutput>` with `OperationKey` / `RequiredScope` / `RequiresSystemUser` / `ExecutionMode`; `Execute()` routes per-provider, `ExecuteServer()` runs in-process and never throws on logical failure.
  - `IRemoteOperationProvider.RouteOperation` on `ProviderBase` (the documented power tool), in-process dispatch in `DatabaseProviderBase`, GraphQL marshalling in `GraphQLDataProvider`, and the single generic `ExecuteRemoteOperation` resolver that composes the existing API-key-scope + user-permission auth chain.
  - Genericized value-mapping resolver in `@memberjunction/global` (`getValueAtPath` / `resolveMappingRef` / `resolveValueMapping`) — one canonical mapping engine over pluggable named sources.

  **Record Set Processing substrate** (`@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`) — a hardened iterate-a-record-set-and-do-work engine with three pluggable seams (source / processor / run-tracker): batching, bounded concurrency, rate limiting, circuit breaker, checkpoint/resume, and pause/cancel. Ships Array/View/List/Filter/Keyset sources; Action / Agent / Infer record processors; a uniform `WriteBackProcessor` that applies an `OutputMapping` (fields / child record) to any work type; the `RecordProcessExecutor` facade (Scope→source, Work→processor); and the `RecordProcess.RunNow` / `GetRunStatus` / `Pause` / `Resume` / `Cancel` control operations.

  **Record Processes facade** (`@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/scheduling-engine`, `@memberjunction/actions`) — the `MJ: Record Processes` definition (Work × Scope × Trigger) plus generic `MJ: Process Runs` / `Process Run Details` tracking and the `MJ: Remote Operations` registry. `MJRecordProcessEntityServer` reconciles the owned recurrence Scheduled Job on save; `RecordProcessScheduledJobDriver` runs a process on its cron schedule and links each `ProcessRun` back to its `ScheduledJobRun`; the Entity Action `GetRecordList` View/List fan-out backs scoped iteration.

### Patch Changes

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [6ac8ca4]
- Updated dependencies [6520bea]
- Updated dependencies [5ebf0e9]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [8f7260b]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
- Updated dependencies [eea5b15]
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/ai-vectordb@5.42.0
  - @memberjunction/ai-vectors-memory@5.42.0
  - @memberjunction/ai-vector-dupe@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/sql-converter@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/tag-engine@5.42.0
  - @memberjunction/skip-types@5.42.0
  - @memberjunction/doc-utils@5.42.0
  - @memberjunction/integration-pk-classifier@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0
  - @memberjunction/sql-dialect@5.42.0
  - @memberjunction/sql-parser@5.42.0

## 5.41.0

### Minor Changes

- 8fd6f59: Realtime Bridges (Phase 0+1): new media-transport layer that connects the one realtime agent engine to external endpoints — meetings (Zoom/Teams/Slack/Meet/Webex/Discord) and telephony (Twilio/Vonage/RingCentral/VOIP). Adds the v5.42 schema (5 entities: AIBridgeProvider with a strongly-typed SupportedFeatures JSON column, AIBridgeAgentIdentity, AIBridgeProviderChannel, AIAgentSessionBridge, AIAgentSessionBridgeParticipant — the bridge is an attachment to the existing AIAgentSession, not a new session). New packages @memberjunction/ai-bridge-base (BaseRealtimeBridge media driver with capability gating, AIBridgeEngineBase cache, pure passive/active/hybrid TurnTakingPolicy) and @memberjunction/ai-bridge-server (AIBridgeEngine completing the deferred server-bridged transport seam — bridge media ↔ IRealtimeSession.SendInput/OnOutput — plus a LoopbackBridge, host affinity and janitor). Five server-side EntityServer validation invariants. Nothing is audio-specific (typed directional audio/video/screen tracks).
- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).
- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- 1e81848: Thread the request-scoped IMetadataProvider through the duplicate-detection stack instead of falling back to the process-global provider. VectorBase now accepts a provider in its constructor and its Provider setter rebinds the internal RunView; the Metadata getter returns the provider-aware IMetadataProvider. EntityVectorSyncer forwards the provider through its constructor, DuplicateRecordDetector passes its provider to the syncer it spawns, and MJDuplicateRunEntityServer passes this.ProviderToUse into the detector and its RunView. The run-dupe-detection CLI harness uses the provider returned by setupSQLServerClient directly. Note: VectorBase.Metadata's declared type changed from the concrete Metadata wrapper to IMetadataProvider.
- 659ee5b: Realtime co-agent pairing & type configuration. New `MJ: AI Agent Paired Agents` junction (opt-in: a co-agent with zero rows stays universal — today's zero-config default unchanged; rows restrict + prebuild its target list with an IsDefault preselection), `AIAgent.TypeConfiguration` (agent-type-specific JSON: realtime model preference, per-provider voice, tone/speaking style, override policy, narration pacing), and `AIAgentType.ConfigSchema`/`DefaultConfiguration` (the type publishes a JSON Schema + type-level defaults; effective config = type defaults <- agent config <- runtime overrides, deep-merged per key, server-authoritative). Runtime overrides ride a new `configOverridesJson` session-start argument gated by the seeded `Realtime: Advanced Session Controls` authorization (Developer-mapped) — enforced server-side, disclosed client-side (unauthorized users silently get defaults). ValidateAsync server subclasses enforce ConfigSchema conformance, Realtime-type co-agents, and at-most-one-default-per-co-agent. Conversations UX: co-agent picker for everyone with more than one permitted co-agent (persisted via UserInfoEngine), pairing-constrained target selection, authorization-gated model/config override pickers.
- cc604aa: Agent in-flight memory writes: agents can commit durable cross-run memories mid-run via the memoryWrites loop-response field, gated by AIAgent.AllowMemoryWrite (ON by default — opt out per agent). Writes land as immediately-injectable Provisional agent notes (new Status value, with AuthorType provenance) under framework-enforced guards (descriptive types only, scope clamp, exact-restatement dedupe with same-run supersede, per-run cap, TTL), inject with recency-wins precedence and per-note recorded dates, and are hardened or pruned by a new Memory Manager pass each cycle. Cross-run dedupe requires exact normalized restatement so corrections are never silently absorbed into a stale note; the loop-agent prompt instructs agents not to claim a memory was saved before its result message arrives.
- Updated dependencies [8fd6f59]
- Updated dependencies [d38ecbb]
- Updated dependencies [1e81848]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/ai-vector-dupe@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/tag-engine@5.41.0
  - @memberjunction/ai-vectordb@5.41.0
  - @memberjunction/ai-vectors-memory@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/doc-utils@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/integration-pk-classifier@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/skip-types@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-converter@5.41.0
  - @memberjunction/sql-dialect@5.41.0
  - @memberjunction/sql-parser@5.41.0

## 5.40.2

### Patch Changes

- da2ee38: Fix duplicate detection defects: drop stale "ghost" vector matches to deleted/re-seeded records (the apparent record-matching-itself), guard against recursive re-triggering that exploded detail rows, skip auto-merge for merge-disallowed entities instead of failing the run, and sort the Record Duplicates UI groups and per-card matches by match probability descending.
- Updated dependencies [da2ee38]
  - @memberjunction/ai-vector-dupe@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/tag-engine@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/ai-vectordb@5.40.2
  - @memberjunction/ai-vectors-memory@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/doc-utils@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/integration-pk-classifier@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/sql-converter@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/sql-parser@5.40.2
  - @memberjunction/skip-types@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/tag-engine@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/ai-vectordb@5.40.1
  - @memberjunction/ai-vector-dupe@5.40.1
  - @memberjunction/ai-vectors-memory@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/doc-utils@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/integration-pk-classifier@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/skip-types@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-converter@5.40.1
  - @memberjunction/sql-dialect@5.40.1
  - @memberjunction/sql-parser@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [9233802]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/tag-engine@5.40.0
  - @memberjunction/sql-converter@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/ai-vectordb@5.40.0
  - @memberjunction/ai-vector-dupe@5.40.0
  - @memberjunction/ai-vectors-memory@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/doc-utils@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/integration-pk-classifier@5.40.0
  - @memberjunction/skip-types@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/sql-parser@5.40.0

## 5.39.0

### Minor Changes

- 1b0f355: Loop agent prompt improvements for cache optimization. Capture cache-read and cache-write token counts from every LLM provider that reports them (Anthropic, OpenAI, Gemini, Groq, Cerebras, Fireworks, Azure, Bedrock) and surface them on AI Prompt Runs and Agent Runs. Adds `CacheReadTokens`/`CacheWriteTokens` columns to `AIPromptRun` (migration included — run CodeGen after applying), normalizes cache-token accounting in `baseModel` so usage totals are consistent across providers, and enables Gemini implicit/explicit cache reporting. The Prompt Run form and Agent Run analytics now display cache hit/write token breakdown
- 34fe6d1: Capture and surface AI prompt-cache cost across providers — OpenRouter provider-reported cost passthrough; per-model cache read/write pricing on AI Model Costs with cache-aware cost calculation; cache-token rollups on AI Prompt Runs and Agent Runs; and cache hit-rate + dollar-savings analytics across the AI dashboards (Cost & Budget, Model Performance, Prompt Runs, Usage Patterns, Executive Summary) and the prompt-run / agent-run detail views. Includes a migration adding cache columns — run CodeGen after applying.

### Patch Changes

- db4addf: feat(integration): Integration Framework Expansion — schema + metadata-driven CRUD base class, generated layer, cross-dialect hardening, and field-mapping cache

  End-to-end increment expanding the integration framework: new per-operation write metadata on the schema, a generic metadata-driven CRUD base class, the regenerated entity/GraphQL/form layers that expose it, plus the cross-dialect (PostgreSQL + SQL Server) bug fixes and a field-mapping performance cache found while proving it live.

  **Schema (v5.39.x migration)**
  - `IntegrationObject`: explicit per-operation write columns — `CreateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `UpdateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `DeleteAPIPath`/`DeleteIDLocation`. The legacy `WriteAPIPath`/`WriteMethod` are kept one release as deprecated aliases.
  - `IntegrationObject`: `IncrementalWatermarkField` — vendor cursor/timestamp field name driving the incremental sync filter.
  - `IntegrationObject` + `IntegrationObjectField`: `MetadataSource` enum `{Declared, Discovered, Custom}` — provenance for merge precedence in `IntegrationSchemaSync`.

  All schema changes are additive (new nullable fields + a new enum field) — no existing field is removed, renamed, or narrowed — so the bumps are **minor**.

  **Engine / base class (`@memberjunction/integration-engine`)**
  - `ExternalFieldSchema`: add `IsPrimaryKey` (distinct from `IsUniqueKey`). Fixes an `IntrospectSchema` bug where `IsPrimaryKey` was incorrectly mapped from `IsUniqueKey` — an object can have multiple unique fields but only one primary key.
  - `BaseRESTIntegrationConnector`: new `TransformRecord` hook — optional per-record customization seam between `NormalizeResponse` and `ToExternalRecord` (default identity); override for vendor-specific record-level shape changes.
  - `BaseRESTIntegrationConnector`: generic metadata-driven CRUD — `CreateRecord`/`UpdateRecord`/`DeleteRecord`/`GetRecord` read the per-operation columns and execute generically. Concrete connectors override only when an API is genuinely idiosyncratic. Replaces the hand-rolled write logic previously duplicated across every concrete connector.
  - `FieldMappingEngine`: cache compiled `custom`-transform expressions instead of recompiling `new Function` once per field per record. A batch of N records sharing an expression compiles it once and executes the cached function N times, dropping per-record cost from `O(compile + execute)` to `O(execute)`. The cache stores a typed `CompiledExpression = (value, fields) => unknown` (no weak typing), caches compile failures too (a malformed expression is compiled once and the resulting `Error` re-thrown from cache per record, leaving `OnError` `Fail`/`Null`/`Skip` semantics unchanged), and is bounded by `MJLruCache` (1000-entry default) since the owning `IntegrationEngine` is a process-lifetime singleton.

  **Generated layer (CodeGen for the v5.39.x migration)**
  - `@memberjunction/core-entities` — `IntegrationObjectEntity` / `IntegrationObjectFieldEntity` gain strongly-typed accessors for the per-operation write columns, `IncrementalWatermarkField`, and the `MetadataSource` enum (`'Declared' | 'Discovered' | 'Custom'`).
  - `@memberjunction/server` — regenerated resolvers / GraphQL types expose the new fields.
  - `@memberjunction/ng-core-entity-forms` — regenerated `MJ: Integration Objects` / `MJ: Integration Object Fields` forms render the new fields.

  **Cross-dialect hardening (PostgreSQL + SQL Server)**

  Bugs found and fixed while proving the framework end-to-end on both dialects with live generated actions:
  - `@memberjunction/codegen-lib` — PostgreSQL CRUD generation emitted the primary-key column twice for composite-PK entities, so association/junction tables never synced on PG; `PostgreSQLCodeGenProvider` now treats a multi-column PK as strategy-handled. Soft-PK/FK application uses dialect-aware identifier quoting and boolean literals (`this.dialect.QuoteIdentifier` / `BooleanLiteral`) so the pass runs correctly on PostgreSQL.
  - `@memberjunction/server` — wired the PostgreSQL branch of the in-process CodeGen runner (`RuntimeSchemaManager.SetCodeGenRunner`) that previously existed only for SQL Server, so runtime schema sync no longer falls back to a hang-prone child process on PG. `IntegrationDiscoveryResolver` entity/field-map creation is now create-or-reuse (idempotent on re-apply), and its idempotency + operational list reads use `BypassCache` so create-vs-update decisions read committed state.
  - `@memberjunction/integration-engine` — `MatchEngine.FindRecordMapEntry` and the bulk record-map load now read committed state (`BypassCache`), fixing duplicate-create after a direct-DB change; watermark save/load is idempotent to avoid a transaction-abort on retry. `LoadRunConfiguration` and every remaining operational decision-read — the upsert-by-identity record-map lookup, field-maps, the full-vs-incremental gate, write-back external-id lookup, orphan-sweep, and orphaned-run resume — now also `BypassCache`. This closes a Postgres-only gap where a freshly-toggled entity-map `Configuration` (e.g. enabling partition/Merkle reconcile) was read stale → the ChangeToken rollup was silently never written on PG, and removes the broader read-stale-then-decide bug class so the read-your-own-writes pipeline always decides from committed state on both dialects.
  - `@memberjunction/core-actions` — the generated integration-action executor used stale entity names (`'Integrations'`, `'Company Integrations'`); corrected to `'MJ: Integrations'` / `'MJ: Company Integrations'` so `List`/`Get` invoke successfully.
  - `@memberjunction/core-entities-server` — declares its previously-undeclared `@memberjunction/integration-pk-classifier` dependency (used by the server-side LLM PK-detection callback), fixing the missing-dependency check; covers the integration server-entity behavior (`MJCompanyIntegrationEntityServer`, `IntegrationLLMPKCallback`).
  - Multi-provider safety — the post-pipeline metadata `Refresh()` calls in `IntegrationDiscoveryResolver` and `MJCompanyIntegrationEntityServer` now refresh the request's own provider (`provider ?? new Metadata()`) instead of the global default, satisfying the `MultiProviderCompliance` gate and refreshing the correct cache under a non-default provider.
  - Dialect layer (`@memberjunction/sql-dialect`) — statement splitting for runtime schema migrations is now a dialect concern: `SplitStatements` (naive `;`-split on the base, dollar-quote-aware override on PostgreSQL so `DO $$…$$` blocks stay intact) instead of living in the schema-engine runtime.

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [a1e2776]
- Updated dependencies [eaee99f]
- Updated dependencies [2d1b4e1]
- Updated dependencies [3c53858]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [8c39dd9]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/ai-vectordb@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/tag-engine@5.39.0
  - @memberjunction/ai-vector-dupe@5.39.0
  - @memberjunction/ai-vectors-memory@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/doc-utils@5.39.0
  - @memberjunction/integration-pk-classifier@5.39.0
  - @memberjunction/skip-types@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/sql-converter@5.39.0
  - @memberjunction/sql-dialect@5.39.0
  - @memberjunction/sql-parser@5.39.0

## 5.38.0

### Patch Changes

- 3d739a3: refactor(sql-parser): instance-based parser with dialect adapters, parse-preprocessing, instance-based count SQL, and a render-pipeline write-statement guard
  - **`SQLParser` is now instance-based** (`new SQLParser(sql, dialect)`). AST inspection/mutation (`IsValid`, `StatementKind`, `HasWriteStatement`, `OuterCap`, `SetOuterCap`, `ClearOuterCap`, `ClearOrderBy`, `ToSQL`) and extraction (`ExtractCTEs`, `ExtractTableRefs`, `ExtractColumnRefs`, `ExtractSelectColumns`) are instance members; pure string/token utilities (`ParseSQL`, `SqlifyAST`, `StripComments`, `Tokenize`, `Analyze`, `HasUnwrappableTrailingClause`, `HasStackedStatements`, the MJ-template helpers, …) remain static.
  - **Dialect-neutral row caps via an internal `ASTDialectAdapter`** (keyed by `ParserDialect`). The exported `SQLOuterCap` (with its `kind: 'top' | 'limit'`) is replaced by `RowCapInfo` with an explicit `form: 'numeric' | 'percent' | 'opaque'` discriminant. The `isSQLServerDialect()` quote-probe and the `dialect.PlatformKey === 'sqlserver'` branch in the row-cap path are gone (`outerWrap` now uses `dialect.LimitClause()`).
  - **Parse-preprocessing fallback** in the constructor: on a direct-parse failure it aliases bracket-quoted identifiers with parser-defeating characters (`[Active People]`, `[my-cte]`) and splits a trailing `OPTION (...)` clause, then restores both on `ToSQL`. This lets Skip-style CTE queries and `OPTION` queries reach the precise AST row-cap path (`TOP N` / `LIMIT N`) instead of the OFFSET/FETCH or outer-wrap fallback.
  - **Instance-based count SQL**: `QueryPagingEngine`'s count builder is unified onto the instance API (`ExtractCTEs` + `ClearOuterCap` + `ClearOrderBy` + `ToSQL`), removing the last `as unknown as Record<string, unknown>` cast and raw AST field pokes from the engine. The count now strips the outer cap on **both** dialects, so a paged query's `COUNT(*)` reflects the full set — fixing a PostgreSQL inconsistency where an explicit `LIMIT` previously yielded a capped count (SQL Server already stripped `TOP`).
  - **Render-pipeline safety guard** (`RenderPipeline.Run`): a rendered query must be a single read statement, enforced by two complementary checks. (1) `SQLParser.HasWriteStatement` (AST) rejects a write _type_ anywhere — DML (INSERT/UPDATE/DELETE/MERGE/REPLACE), DDL (DROP/CREATE/ALTER/TRUNCATE/RENAME), or EXEC/CALL/GRANT/REVOKE/USE — catching single writes and parseable stacked writes (`SELECT 1; DROP TABLE x`). (2) `SQLParser.HasStackedStatements` (token scan) rejects any internal statement-separating `;`, catching stacked payloads that don't parse (`SELECT 1; EXEC xp_cmdshell '…'`, `SELECT 1; WAITFOR DELAY '…'`) — the class an AST scan misses because the whole string fails to parse. Both are precise: the `REPLACE()` string function and parenthesized SELECTs pass, and a single trailing `;` is fine; only genuine multi-statement inputs (including `SET` / `DECLARE` prefixes) are rejected. (The broad dangerous-keyword scan stays on the ad-hoc execution path, where input is untrusted free text.)
  - **`SQLExpressionValidator`**: `FOR` is now allowed in `full_query` context so `FOR JSON` / `FOR XML` queries aren't wrongly rejected (`FOR UPDATE` remains blocked via the independent `UPDATE` keyword).

  No behavior change for already-valid read queries; preprocessing only widens AST coverage, the count fix only affects paged queries that carried an explicit cap, and the guard only rejects writes/stacked statements. All consumers (`queryPagingEngine`, `queryCompositionEngine`, `query-extraction`, `manage-metadata`, `structuralParser`) migrated to the instance API.

- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/sql-parser@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/skip-types@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/tag-engine@5.38.0
  - @memberjunction/ai-vector-dupe@5.38.0
  - @memberjunction/ai-vectordb@5.38.0
  - @memberjunction/ai-vectors-memory@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/doc-utils@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/sql-converter@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [22b775f]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/sql-parser@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/skip-types@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/tag-engine@5.37.0
  - @memberjunction/ai-vectordb@5.37.0
  - @memberjunction/ai-vector-dupe@5.37.0
  - @memberjunction/ai-vectors-memory@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/doc-utils@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-converter@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/tag-engine@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/ai-vector-dupe@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/doc-utils@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/ai-vectordb@5.36.0
  - @memberjunction/ai-vectors-memory@5.36.0
  - @memberjunction/skip-types@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-converter@5.36.0
  - @memberjunction/sql-dialect@5.36.0
  - @memberjunction/sql-parser@5.36.0

## 5.35.0

### Patch Changes

- 32c4a02: Unify artifact and attachment delivery paths for AI agents. Seperate artifact storage from rendering. Every attachement now creates paired Artifact + ArtifactVersion and routing functions exist to replace hardcoded MIME allowlist. Unregistered file types are rejected at upload time unless the agent opts into AcceptUnregisteredFiles. Adds wildecard MIME resolver. `mj artifacts reclassify` for legacy rows
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/tag-engine@5.35.0
  - @memberjunction/ai-vectordb@5.35.0
  - @memberjunction/ai-vector-dupe@5.35.0
  - @memberjunction/ai-vectors-memory@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/doc-utils@5.35.0
  - @memberjunction/skip-types@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/sql-converter@5.35.0
  - @memberjunction/sql-dialect@5.35.0
  - @memberjunction/sql-parser@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/tag-engine@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/ai-vectordb@5.34.1
  - @memberjunction/ai-vector-dupe@5.34.1
  - @memberjunction/ai-vectors-memory@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/doc-utils@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/skip-types@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-converter@5.34.1
  - @memberjunction/sql-dialect@5.34.1
  - @memberjunction/sql-parser@5.34.1

## 5.34.0

### Patch Changes

- 4b8d9ed: Fix deterministic QueryField extraction for explicit SELECT columns — previously relied solely on LLM fallback which silently failed, leaving queries with 0 fields. Also prevents destructive deletion of existing fields when extraction returns null.
- e999e0d: Add cross-server cache invalidation via shared storage provider, fix "No Applications Available" after browser refresh, use cacheSettings.verboseLogging for Redis provider, add ParameterHints to override LLM-generated sampleValues, and thread forceRefresh as BypassCache through BaseEngine config loading
- ae5cfbd: Search Scopes & RAG+ — multi-phase ship

  A bundled feature release across the search pipeline (Phases 2A–6 of
  the Search Scopes & RAG+ initiative). Highlights:

  **SearchEngine pipeline**
  - New `SimpleVectorDatabase` in-process driver — points
    `VectorDBBase` at any entity column with an `EmbeddingVector`
    field. Suitable for dev / agent-memory / small-medium corpora.
    Constructor accepts an empty/missing API key (in-process driver
    has no remote auth target).
  - `VectorDBBase.QueryIndex(params, contextUser?)` — `contextUser`
    is now a proper second parameter instead of being smuggled
    through `filter.__contextUser`. Pinecone/Qdrant/pgvector ignore
    it (they auth via API key); in-process drivers use it for
    RunView's server-side RLS guard. Method-level pattern matches
    MJ's `RunView(params, contextUser)` and `GetEntityObject(name,
contextUser)` conventions.
  - `SearchFusion` — multi-provider score evidence is now preserved
    through RRF. Previously the second provider's `ScoreBreakdown`
    contribution was silently dropped when the same RecordID
    appeared in two provider lists, causing the merged item to
    rank below single-provider hits. Records that match in
    Vector + Entity now carry both contributions and rank
    correctly.
  - Defensive sanitation in `Fuse()` — items with non-finite Score
    (NaN, Infinity), empty/non-string RecordID, or null payloads are
    filtered before fusion. Closes a class of failure modes from
    misbehaving 3rd-party providers.
  - Tier-1 input edge cases hardened — null/undefined/non-string
    Query no longer TypeErrors, surfaces a clean Failure result.
    `EntitySearchProvider` now strips SQL LIKE wildcards (`%`, `_`,
    `[`, `]`) from user input — `Query="%"` no longer matches every
    row through the LIKE-injection vector.
  - Streaming search — `SearchEngine.streamSearch()` v2 emits
    provider events as soon as each provider promise settles
    (concurrent emission), not in registration order.

  **Permission gate (Phase 2A)**
  - `SearchScopePermissionResolver` enforces a 6-step decision tree:
    AgentNone → AgentAssignedNotListed → DirectGrant → RoleGrant →
    AgentUnscopedAll → NoGrant.
  - `AIAgent.SearchScopeAccess` enum (`'None' | 'All' | 'Assigned'`)
    controls agent-side fallback when no per-user/per-role grant
    applies. `BypassCache` propagates through the dedup-linger cache
    so freshly-revoked grants take effect immediately.
  - New tests + agent scenarios cover all 13 permission-matrix cells
    (PM-01..PM-13).

  **Reranker catalog (Phase 2D)**
  - 4 reranker drivers — Cohere, Voyage, OpenAI judge, BGE local —
    all with `@RegisterClass(BaseReRanker, ...)`. Per-search
    `RerankerBudgetGuard` caps API spend; `EstimateCostCents` and
    `CostReporter` per driver. Graceful degradation when the
    upstream SDK rejects/times out/returns malformed responses.

  **Observability (Phase 3)**
  - `MJSearchExecutionLog` — every `Search()` invocation writes one
    row with Status / ResultCount / TotalDurationMs / RerankerCostCents
    / ProvidersJSON (per-source hit counts) / AIAgentID attribution.
    Forbidden gate decisions log `Status='Forbidden'` rows.
  - Knowledge Hub Config dashboard subtab visualizes the log:
    hit-rate, p50/p95 latency, top failure reasons, top users, total
    reranker cost.

  **External providers (Phase 5)**
  - 4 search providers — Elasticsearch, Typesense, Azure AI Search,
    OpenSearch — all with `@RegisterClass(BaseSearchProvider, ...)`.
  - New `AvailableSearchProviders` GraphQL query exposes the
    `BaseSearchProvider.GetAvailableProviders()` runtime catalog to
    the SearchScope form's provider dropdown (P5.5).

  **Angular / UI**
  - Custom `MJSearchScopeFormComponentExtended` (P2D.7 / P4) — fusion
    weights sliders, reranker dropdown, live-preview panel, A/B
    Kendall-tau similarity, CSV export of last 500 invocations.
  - Custom `MJSearchScopeProviderFormComponentExtended` (P5.5) —
    provider dropdown sourced from `MJ: Search Providers` rows,
    annotated with whether each provider's DriverClass is currently
    registered with the server's ClassFactory.
  - Streaming search consumer in `SearchService.StreamSearch()` —
    Angular Observable surface for the `StreamScopedSearch`
    mutation + `SearchStreamEvents` subscription.

  **Migration**
  - `V202605081416__v5.34.x__Search_Scopes_And_RAG_Plus.sql` —
    consolidated. Contains six DDL sections (Phase 1 baseline,
    `SearchScopePermission`, `SearchScope.RerankerBudgetCents`,
    `SearchExecutionLog`, `SearchScopeTestQuery`, unique-constraint
    fix) followed by five CodeGen runs that regenerate the entity
    metadata, sprocs, views, and permission grants for all of the
    above.

  **Test suite**
  - 17 end-to-end agent scenarios (s01–s17) under `agent-scenarios/`,
    driving real LLM tool-calls (Sage agent) against the SearchEngine
    - multi-provider RRF + reranker pipeline. 95 assertions; all PASS.
  - `@memberjunction/search-engine` vitest: 237 unit tests across 21
    files, all PASS. Covers fusion, providers (real + external),
    rerankers, scope template renderer, parent-ID metadata,
    streaming, permission resolver, edge cases, mid-flight failures.

  **Documentation**
  - `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` — comprehensive guide
    covering scope creation, agent integration, permission resolution,
    multi-scope fusion, reranker catalog, observability, external
    providers, how-to templates for adding a new provider /
    reranker / artifact tool library / vector index over an
    embedded entity column. Documents the embedding-regeneration
    contract for ops.

  See `RAG_plan.md` for the full multi-phase plan and `plans/
search-scopes-rag-plus/what-we-built.md` for the customer-facing
  summary.

- 72cb92e: Optimize component loading pipeline: remove 163 MB MJ: Components bulk load from ComponentMetadataEngine, add ComponentMetadataEngineServer for server-only use, add generic cache API to LocalCacheManager with server-side registry caching (page refresh component load reduced from 12-20s to ~70ms), add hash-based 304 support for registry fetches, remove proprietary spec caching to client database, and optimize Component Studio to load lightweight summaries on demand.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/tag-engine@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/ai-vectordb@5.34.0
  - @memberjunction/ai-vector-dupe@5.34.0
  - @memberjunction/ai-vectors-memory@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/doc-utils@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/sql-converter@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sql-parser@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/skip-types@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- 5cc5326: PostgreSQL end-to-end support — first MJ release where a fresh PG database can be migrated, codegen'd against, signed into, and synced from `mj sync push` without manual intervention. Plus a structural cleanup pass over how the stack handles the database-platform vocabulary and dialect-aware SQL.

  ### PG fresh-install path
  - **`@memberjunction/postgresql-dataprovider`** — replaces the `Nested transactions are not yet supported` throw with full SAVEPOINT-based nesting (mirrors SQL Server's depth/savepoint model). Adds the missing `ValidateDeleteResult` override that the Phase-2 Save/Delete refactor introduced for SS but skipped for PG, so `BaseEntity.Delete()` correctly recognizes successful deletes on PG. RDS-compatible startup wrapper (no `pg_catalog` writes, rejected by managed PG). Per-connection transaction mutex prevents interleaved BEGIN on shared connections during `mj sync` fan-out.
  - **`@memberjunction/sql-converter`** — new `ConditionalDDLRule` handlers for SS-only patterns that previously survived into PG output untranslated: `IF NOT EXISTS (sys.schemas …) EXEC('CREATE SCHEMA [X]')` → `CREATE SCHEMA IF NOT EXISTS "X"`, and `sp_addextendedproperty` schema descriptions → `COMMENT ON SCHEMA "X" IS '...'`. Function-output now emits a `DROP FUNCTION IF EXISTS` guard before recreate so re-runs don't trip "function … is not unique." `ADD COLUMN IF NOT EXISTS` for idempotent column-add migrations. `bit`-parameter body coercion + tagged dollar-quoting on `DO` blocks containing nested `$$`.
  - **`@memberjunction/codegen-lib`** — PG `CodeGenProvider` emits `spCreate*` / `spUpdate*` / `spDelete*` matching the SS-ported baseline (was `fn_create_<snake>`). `pgDialect.ParameterRef` produces `p_<flat lowercase>` matching baseline + runtime `buildCRUDParams`. Without these, every `Save()` against PG failed with `function does not exist`. Pre-pass in `spUpdateExistingEntityFieldsFromSchema` reseats stale negative `Sequence` values from prior interrupted runs at the tail of each entity's positive range, eliminating `UQ_EntityField_EntityID_Sequence` collisions on re-runs. PG-output statement termination — `;` after `INSERT`, `ALTER`, etc. so generated `CodeGen_Run_*.pg.sql` replays cleanly.
  - **`@memberjunction/cli`** (`mj migrate`) — fresh-PG-install blockers: now reads `DB_PLATFORM` from env to select dialect (was config-only); auto-defaults `dbPort` to 5432/1433 based on inferred platform; defaults `BaselineVersion` to `'1'` (Skyway sentinel meaning "auto-select highest-versioned `B__` baseline file"). Without these, `mj migrate` against a PG `.env` silently constructed a `SqlServerProvider`.

  ### Single source of truth for database-platform vocabulary

  Addresses code-review feedback that the stack had three parallel definitions of the same concept and a normalizer in the middle "translating" between them.
  - **`@memberjunction/global`** — new canonical `DatabasePlatform` type (`'sqlserver' | 'postgresql'`) and `resolveDbPlatformFromEnv()` helper that reads from `DB_PLATFORM`. STRICT — only the canonical pair is recognized; legacy aliases (`mssql`, `postgres`, `pg`) are no longer honored, and unrecognized non-empty values **throw** rather than silently falling back to `'sqlserver'`. The earlier dev-only `DB_TYPE` env var is no longer consulted.
  - **`@memberjunction/core`** and **`@memberjunction/sql-dialect`** — both packages re-export `DatabasePlatform` from global instead of defining their own copies.
  - **`@memberjunction/codegen-lib`** — config schema drops `dbType` entirely. `dbPlatform` is the only field. The `dbType()` exported helper is renamed to `dbPlatform()`. `normalizeDbPlatformAndType()` and its tests are deleted.
  - **`@memberjunction/cli`** and **`@memberjunction/server`** — drop their local `resolveDbPlatformFromEnv` copies in favor of the global helper. MJServer's `getDbType()` is now a 1-line wrapper.

  ### SQLDialect as the single source of truth for SQL type ↔ category mapping

  Replaces 5+ hand-coded SQL type-name lists scattered across the codebase ("when you see this pattern repeat, alarm bells").
  - **`@memberjunction/sql-dialect`** — each dialect now exposes 11 typed getters listing the SQL type names IT uses for each conceptual category: `BooleanTypeNames`, `StringTypeNames`, `DateTypeNames`, `IntegerTypeNames`, `FloatTypeNames`, `UuidTypeNames`, `BinaryTypeNames`, `JsonTypeNames`, `CurrencyTypeNames`, `IntervalTypeNames`, `NetworkTypeNames`. New `typeClassification.ts` module unions both dialects into cross-platform predicates (`IsBooleanSQLType`, `IsStringSQLType`, …, plus `IsNumericSQLType` aggregate). New `LowerCase(expr)` method on the base dialect (default `LOWER(${expr})`, ANSI-portable) replaces hardcoded `LOWER(...)` strings in callers. New `BooleanParameterType()` returns `'bit'` on SS, `'boolean'` on PG — used by codegen to emit dialect-correct tolerant-SP `_Clear` parameter declarations. Adding a future dialect = implementing the getters; no other site changes.
  - **`@memberjunction/core`** — `DatabaseProviderBase` gains a `Dialect: SQLDialect` getter, lazily resolved from `PlatformKey`. Server-side code can now write `provider.Dialect.BooleanLiteral(true)` etc. without independently importing `GetDialect`. `util.ts` `TypeScriptTypeFromSQLType` and `FormatValueInternal` rewritten over the predicates — ~70 lines of hardcoded switches collapse to ~25 lines of dispatches. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/codegen-lib`** — `getTypeGraphQLFieldString` 50-line switch replaced with predicate dispatch. `createNewUser.ts` boolean filter that previously avoided dialect-specific SQL via client-side `.filter()` post-pass now uses `dialect.BooleanLiteral(true)` and filters server-side.
  - **`@memberjunction/metadata-sync`** — `sync-engine.ts` lookup-filter type detection uses `IsUuidSQLType` / `IsDateSQLType` instead of a hand-maintained `!== 'uuid' && !== 'datetime' && …` chain. `LOWER()` wrapping goes through `dialect.LowerCase()`. `PushService.ts:isTextLikeColumn` is now a one-liner over `IsStringSQLType`. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/server`** — `auth/newUsers.ts` and `resolvers/IntegrationDiscoveryResolver.ts` boolean filters that previously loaded all rows + filtered client-side now run server-side via `provider.Dialect.BooleanLiteral(true)`.
  - **`@memberjunction/core-entities-server`** — `MJApplicationEntityServer.server.ts` IsActive filter on Users moved server-side via `provider.Dialect.BooleanLiteral(true)`. `MJTemplateContentEntityServer.server.ts` AI enrichment now wrapped in a SAVEPOINT so failures don't poison the outer Save tx (PG's whole-tx-aborts-on-stmt-error policy made this fatal where SS treated it as a per-stmt skip).

  ### Cross-dialect runtime fixes
  - **`@memberjunction/sql-dialect`** — `pgDialect.ParameterRef` flat-lowercase contract; PG type → GraphQL `String` mapping for `character`, `varchar`, `citext`. `sqlDialect.ts` runtime SQL emission: `INTEGER`, `DOUBLE`, `PRECISION`, `BYTEA`, `OID`, `REGCLASS`, `REGPROC`, `NAME` added to `autoQuoteIdentifiers` keyword set so casts in hand-written SQL (`CAST(x AS INTEGER)`) stop being quoted as user-defined types. New `coerceBooleanLiteralsInSQL` pass rewrites SS bit literals (`Bool = 1` / `= 0` / `!= 1` / `<> 0`) to `TRUE`/`FALSE` for fields whose `TSType` is Boolean — fixes `operator does not exist: boolean = integer` for `ExtraFilter` clauses across engines, agents, and dashboards.
  - **`@memberjunction/codegen-lib`** — `applyPermissions` inner catch was binding `e` and shadowing the outer `EntityInfo` loop variable, producing `Error executing permissions file ... for entity undefined` log lines. Renamed to `sqlError` with `instanceof Error` typed message extraction.
  - **`@memberjunction/metadata-sync`** — `mj sync push` tolerates UUID case mismatches (PG returns lowercase, SS returns uppercase) on lookup resolution. `@file:` JSON references serialize to `jsonb` correctly on PG (was double-stringifying via the SS path).
  - **`@memberjunction/core`** (`baseEntity.ts`) — string default values now strip PG's typed-literal wrapper (`'Single'::character varying` → `Single`) before assignment so `MaxLength` validation doesn't fail on the wrapper length.
  - **`@memberjunction/core`** (`entityInfo.ts`) — multi-`IsNameField` resolution rule: when more than one field is marked, prefer the one literally named `Name`. Without this rule the pick depended on insertion order (PG returns DisplayName first, SS returns Name first), producing wrong codegen view aliases on PG.

  ### Breaking changes (for direct config consumers)
  - Any user `mj.config.cjs` with `dbType: 'mssql'` or `dbType: 'postgresql'` must rename to `dbPlatform: 'sqlserver'` or `dbPlatform: 'postgresql'`. The `dbType` field is removed.
  - Any user `.env` with `DB_TYPE=...` must rename it to `DB_PLATFORM=...`. The legacy `DB_TYPE` env var is no longer consulted at all (no fallback). `DB_PLATFORM` accepts only `sqlserver` or `postgresql` (case-insensitive); legacy aliases (`mssql`, `postgres`, `pg`) and any other non-empty value throw a clear "Invalid DB_PLATFORM value" error at startup rather than silently routing the wrong provider.
  - Both `dbType`/`DB_TYPE` were dev-only additions during PG support development (Feb 2026, first appeared in v5.30.0). They were never documented as customer-facing and never exposed a stable contract.

  ### Validation
  - 2,536 unit tests passing across the 8 affected packages (`@memberjunction/global` 381, `@memberjunction/core` 1099, `@memberjunction/sql-dialect` 213, `@memberjunction/codegen-lib` 435, `@memberjunction/metadata-sync` 220, `@memberjunction/server` 188), 0 failed.
  - Fresh-DB PostgreSQL replay clean: `DROP SCHEMA __mj CASCADE` → `mj migrate` applies 127/127 migrations, produces 316 `spCreate*` + 319 `spUpdate*` functions, with 0 `EntityField` rows in the staging-band Sequence range.

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [f94ebd6]
- Updated dependencies [7add405]
- Updated dependencies [b0329f6]
- Updated dependencies [7716c98]
- Updated dependencies [fad046c]
  - @memberjunction/core@5.33.0
  - @memberjunction/generic-database-provider@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/sql-converter@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/tag-engine@5.33.0
  - @memberjunction/ai-vectordb@5.33.0
  - @memberjunction/ai-vector-dupe@5.33.0
  - @memberjunction/ai-vectors-memory@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/doc-utils@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/skip-types@5.33.0
  - @memberjunction/sql-parser@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/tag-engine@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/ai-vectordb@5.32.0
  - @memberjunction/ai-vector-dupe@5.32.0
  - @memberjunction/ai-vectors-memory@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/doc-utils@5.32.0
  - @memberjunction/generic-database-provider@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/skip-types@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-converter@5.32.0
  - @memberjunction/sql-dialect@5.32.0
  - @memberjunction/sql-parser@5.32.0

## 5.31.0

### Minor Changes

- fc8b9b8: Autotagger scope & governance — per-tenant tag scoping, per-tag governance, persisted embeddings, suggestion queue, Tag Health, and a unified Tag Governance dashboard with full UI.

  **Schema (one additive migration `V202605010846`)** — 9 new columns on `__mj.Tag` (governance + persisted embedding cache), three new tables (`__mj.TagScope` polymorphic M2M, `__mj.TagSynonym`, `__mj.TagSuggestion` review queue). Existing rows default to `IsGlobal=1` so behavior is unchanged out of the box. `IContentSourceConfiguration` JSON type extended with five net-new optional knobs (`SuggestThreshold`, `MaxNewTagsPerRun`, `MaxNewTagsPerItem`, `MaxTokensPerRun`, `MaxCostPerRun`) — CodeGen emits the typed accessor.

  **Engine (`tag-engine` / `tag-engine-base` / `core-entities-server`)** — `MJTagEntityServer` + new `MJTagScopeEntityServer` enforce the `IsGlobal ⊕ TagScope` invariant via `ValidateAsync` (no DB triggers); persisted-embedding `Save()` hook + cold-start hydrate path replace the every-startup recompute. `TagEngineBase` eagerly loads scope + synonyms in `Config()` and exposes `GetVisibleTags / GetTagBySynonym / GetTagByName(name, ctx) / GetTaxonomyTree(rootID, ctx)`. New `TagScopeFilterBuilder` (`BaseSingleton`) produces SQL fragments + in-memory predicates + child-scope subset validator. `TagEngine.ResolveTag` widened with a `'hybrid'` mode and a `ResolveTagOptions` parameter — new 4+1-tier pipeline (synonym → exact → fuzzy → semantic with tiered confidence routing → governance-gated `handleNoMatch`). `SuggestThreshold` band routes to the suggestion queue; `createAndEmbedTag` snapshots parent scope onto new children when parent is non-global. `TagGovernanceEngine` adds `ValidateAutoGrow / EnqueueSuggestion / PromoteSuggestion / RejectSuggestion`; `MergeTags` carries source synonyms (`Source='Merged'`). New `TagHealthJob` with three idempotent emitters (merge / low-usage / wide-node), gated by `MJ_AUTOTAG_RUN_TAG_HEALTH=1` env or invokable on demand. New `TagEngine.RebuildTagEmbeddings(contextUser)` utility for post-model-change rebuilds.

  **Autotag pipeline (`content-autotagging`)** — `ScopeContextResolver` derives per-source scope from `TagRootID`, `RunBudget` enforces per-run + per-item caps, new `OnAfterBatch` hook on `AutotagBaseEngine` gracefully pauses runs via the existing `CancellationRequested` machinery. `BridgeContentItemTagToTaxonomy` threads `scopeContext`, `SuggestThreshold`, source traceability, and an `onTagCreated` callback into `ResolveTag`. Per-item budget exhaustion collapses the effective mode to `hybrid` so further new tags route to suggestions instead of being auto-created.

  **Server (`server` / `graphql-dataprovider`)** — new `TagGovernanceResolver` exposes `PromoteTagSuggestion` / `RejectTagSuggestion` / `RebuildTagEmbeddings` / `RunTagHealth` mutations so suggestion dispositions run transactionally on the server. Matching `GraphQLAIClient` methods + result interfaces.

  **UI (`ng-dashboards` / `ng-core-entity-forms`)** — new `TagGovernanceResourceComponent` (registered as `'TagGovernance'`) — single dashboard with **left-nav** (top nav stays with the MJExplorer shell). Three sections built to the picked mockup options: Taxonomy (Option A — tree + governance/scope/synonyms detail-form, scope dialog with parent-subset validation), Suggestions (Option C — table + drawer with bulk actions and "if approved" preview), Tag Health (Option A — three summary cards + threshold tuning + run history + Rebuild stale embeddings). `MJContentSourceFormComponentExtended` gains a "Tag Pipeline Configuration" panel (Option B dense form) with mode picker cards, threshold sliders that auto-keep `SuggestThreshold < MatchThreshold`, scope+root, and budget fields — the existing JSON code editor stays available collapsed below as the advanced override. Multi-provider safe + UUID-compliant throughout.

  **Tests** — 271 tests across the impacted packages, all green. New: 12 `TagScopeFilterBuilder`, 8 `ValidateAutoGrow`, 4 `TagHealthJob`, 7 `RunBudget`, 8 `ScopeContextResolver`, 18 `TagGovernanceResolver`, 18 `TagGovernance` dashboard, 23 `ContentSource` form (vitest newly enabled in `ng-core-entity-forms`).

  **Documentation** — `guides/TAXONOMY_TAGGING_GUIDE.md` (~730 lines, 7 Mermaid diagrams) covers the entity model, autotag pipeline, 4+1-tier resolver, taxonomy modes, governance gates, scope inheritance, suggestion lifecycle, worked implementation guides, seeding patterns, and ops guidance. `guides/BASE_ENTITY_SERVER_PATTERNS.md` captures the persisted-embedding + `ValidateAsync` invariant + FK-cleanup-before-delete patterns this PR introduces so future agents lift the recipe rather than re-discover it. `mockups/knowledge-hub-classify-redesign/` ships 12 polished HTML mockups (3 options each across the 3 high-priority surfaces) that drove the UX direction.

  Migration ordering: apply the SQL migration → run CodeGen → `mj sync push` for the JSON-type interface → build. The migration is additive and idempotent against `IsGlobal=1` defaults; existing customers see no behavior change until they opt in by setting per-tag governance flags or moving sources off the default `auto-grow` mode.

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- 18be074: Fix boundary wildcard stripping in sqlLike filters, fix QueryProcessor default value handling for array-typed parameters, add Chart.js canvas container and no-unwrap-utility-libs lint rules to react-test-harness, and fix SimpleChart label leak through onDataPointClick
- 6779c1e: Lazy field hydration in BaseEntity + smarter engine startup (~30x warm-load speedup, ~14s to ~470ms). Defers per-row Field construction until something mutates or walks Fields, removes a speculative per-view fast-start path, adds a `deferred` flag to `@RegisterForStartup` and an `EnsureLoaded()` shortcut on `BaseEngine` / `AIEngine`. DeveloperModeService and WorkspaceStateManager swapped weak `Get`/`Set` calls for typed accessors. EnsureLoaded calls added at AI engine consumption sites.
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/tag-engine@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/ai-vectordb@5.31.0
  - @memberjunction/ai-vector-dupe@5.31.0
  - @memberjunction/ai-vectors-memory@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/doc-utils@5.31.0
  - @memberjunction/generic-database-provider@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/sql-converter@5.31.0
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sql-parser@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/skip-types@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/tag-engine@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/ai-vectordb@5.30.1
- @memberjunction/ai-vector-dupe@5.30.1
- @memberjunction/ai-vectors-memory@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/doc-utils@5.30.1
- @memberjunction/generic-database-provider@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/sql-converter@5.30.1
- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sql-parser@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/skip-types@5.30.1

## 5.30.0

### Minor Changes

- c2c5892: Activate Memory Manager consolidation pipeline with drift prevention, entity-attribute contradiction detection, Ebbinghaus decay-based archival, protection tiers, and composite importance scoring. Adds the `AIAgentNote` consolidation schema (`ConsolidatedIntoNoteID`, `ConsolidationCount`, `DerivedFromNoteIDs`, `ProtectionTier`, `ImportanceScore`) and enforces the vector-store Status invariant write-side in `MJAIAgentNoteEntityServer.Save()` / `.Delete()` so revoked notes are removed from retrieval without an MJAPI restart. Expands Memory Manager observability with per-phase run-step payloads: `scoreDistribution`, `entityTriplesExtracted`, `decayScoreDistribution`, `protectedPreserved`, `ephemeralAccelerated`, consolidation `triggerType` (forced/time/event/count), a new `Verify Consolidation Output` phase-level run step, and per-cluster `Process Consolidation Cluster` child steps. Adds 95th-percentile uniqueness outlier auto-protection in importance scoring. Deprecates the Memory Cleanup Agent in favor of the unified Memory Manager pipeline.

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/tag-engine@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/ai-vector-dupe@5.30.0
  - @memberjunction/generic-database-provider@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/doc-utils@5.30.0
  - @memberjunction/ai-vectordb@5.30.0
  - @memberjunction/ai-vectors-memory@5.30.0
  - @memberjunction/skip-types@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-converter@5.30.0
  - @memberjunction/sql-dialect@5.30.0
  - @memberjunction/sql-parser@5.30.0

## 5.29.0

### Patch Changes

- e02e24e: Query rendering pipeline redesign: fix Bug D (Nunjucks expression inside SQL string literal breaks ORDER BY detection), consolidate duplicated ORDER BY logic into shared analyzer, add RenderPipeline entry point with diagnostic tracing, introduce structural parser and symbol table for composition IR, and integrate SQL dialect objects throughout the parser removing all hardcoded dialect switch statements. SQL comments are now stripped before template evaluation instead of escaped. Production callers (RunQuery, TestQuerySQL) delegate to RenderPipeline. 65+ new tests including recursive CTEs, PostgreSQL dialect variants, and comment-stripping coverage.

  Query dashboard and form UI improvements: replace flat category dropdowns with hierarchical tree dropdowns, default new query category to active folder context, add per-folder create buttons, expose Reusable/CacheEnabled/AuditQueryRuns fields in entity form Details panel, add saving indicator with spinner overlay, fix sub-entity delete by reloading fresh entity copies, and fix tree dropdown not showing pre-selected text for branch-only configurations. Fix extraction pipeline not cleaning up stale Query Fields and Query Entities when extraction produces no results, with 9 regression tests.

- 98bad3a: Auto-populate ContentSizeBytes on artifact version saves; redesign non-image attachement tiles with type badge and restore click-to-open/download behavior
- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/sql-parser@5.29.0
  - @memberjunction/generic-database-provider@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/tag-engine@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/ai-vectordb@5.29.0
  - @memberjunction/ai-vector-dupe@5.29.0
  - @memberjunction/ai-vectors-memory@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/doc-utils@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/skip-types@5.29.0
  - @memberjunction/sql-converter@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/tag-engine@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/ai-vectordb@5.28.0
  - @memberjunction/ai-vector-dupe@5.28.0
  - @memberjunction/ai-vectors-memory@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/doc-utils@5.28.0
  - @memberjunction/generic-database-provider@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/skip-types@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-converter@5.28.0
  - @memberjunction/sql-parser@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/tag-engine@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/ai-vectordb@5.27.1
  - @memberjunction/ai-vector-dupe@5.27.1
  - @memberjunction/ai-vectors-memory@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/doc-utils@5.27.1
  - @memberjunction/generic-database-provider@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/skip-types@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1
  - @memberjunction/sql-converter@5.27.1
  - @memberjunction/sql-parser@5.27.1

## 5.27.0

### Patch Changes

- 4357090: Repair three query composition pipeline regressions surfaced by Skip-Brain, clear test feedback dialog state when switching conversations, strip tag IDs from taxonomy context injected into LLM prompts, exclude in-progress runs from last-run-date lookups, and replace direct UUID equality checks with `UUIDsEqual()` in the AI analytics dashboards to comply with the cross-platform UUID compliance test.
- Updated dependencies [4357090]
  - @memberjunction/generic-database-provider@5.27.0
  - @memberjunction/sql-parser@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/tag-engine@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/ai-vectordb@5.27.0
  - @memberjunction/ai-vector-dupe@5.27.0
  - @memberjunction/ai-vectors-memory@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/doc-utils@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/sql-converter@5.27.0
  - @memberjunction/skip-types@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/skip-types@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/tag-engine@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/ai-vector-dupe@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/doc-utils@5.26.0
  - @memberjunction/generic-database-provider@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/ai-vectordb@5.26.0
  - @memberjunction/ai-vectors-memory@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-converter@5.26.0
  - @memberjunction/sql-parser@5.26.0

## 5.25.0

### Patch Changes

- fc8cd52: Autotagging pipeline with run tracking, retry, and tag merge/delete; taxonomy server-side SQL aggregates; vector sync credential engine integration; search resolver and organic key support; unit test fixes across geo-core, ai-vector-sync, MJServer, and UUID compliance.
- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/generic-database-provider@5.25.0
  - @memberjunction/skip-types@5.25.0
  - @memberjunction/sql-parser@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/tag-engine@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/ai-vectordb@5.25.0
  - @memberjunction/ai-vector-dupe@5.25.0
  - @memberjunction/ai-vectors-memory@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/doc-utils@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-converter@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/tag-engine@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/ai-vectordb@5.24.0
  - @memberjunction/ai-vector-dupe@5.24.0
  - @memberjunction/ai-vectors-memory@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/skip-types@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/doc-utils@5.24.0
  - @memberjunction/generic-database-provider@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-converter@5.24.0
  - @memberjunction/sql-parser@5.24.0

## 5.23.0

### Patch Changes

- 247df16: Fix server-side RunView cache write asymmetry that caused repeated DB queries during metadata sync, add deterministic Nunjucks template parameter extraction via AST, support comma-delimited multi-value fields in validation, and redesign QueryPagingEngine to append paging directly instead of wrapping in CTEs (fixing ORDER BY on non-projected columns and apostrophe-in-comments bugs).
- 1d1e02e: Knowledge Hub Phase 2: autotagging pipeline, duplicate detection dashboards, and client tool invocation system.

  Autotagging: Run Pipeline button with real-time progress, direct vectorization of content items (bypasses entity documents), pipeline stage visualization, Gemini 3 Flash tagging.

  Duplicate Detection: Run Detection button with entity document picker, progress via PubSub, Kanban approve/reject with persistence.

  Client Tools: New 'ClientTools' step type in BaseAgent enabling browser-side tool invocation (navigation, UI display, tab switching) during agent execution. Includes ClientToolRequestManager server singleton, GraphQL subscription transport, runtime tool decoration, three-level timeout, loop agent integration, and 646-line documentation guide.

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/generic-database-provider@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/ai-vectordb@5.23.0
  - @memberjunction/ai-vector-dupe@5.23.0
  - @memberjunction/ai-vectors-memory@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/doc-utils@5.23.0
  - @memberjunction/skip-types@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0
  - @memberjunction/sql-converter@5.23.0
  - @memberjunction/sql-parser@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/sql-parser@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/ai-vectordb@5.22.0
  - @memberjunction/ai-vector-dupe@5.22.0
  - @memberjunction/ai-vectors-memory@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/skip-types@5.22.0
  - @memberjunction/generic-database-provider@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/doc-utils@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/sql-converter@5.22.0

## 5.21.0

### Patch Changes

- c7dfb20: no migration/metadata changes (yet)
- Updated dependencies [c7dfb20]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/ai-vector-dupe@5.21.0
  - @memberjunction/ai-vectors-memory@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/doc-utils@5.21.0
  - @memberjunction/generic-database-provider@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/skip-types@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-converter@5.21.0
  - @memberjunction/sql-parser@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [cc954e1]
- Updated dependencies [2298f8a]
  - @memberjunction/generic-database-provider@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/ai-vector-dupe@5.20.0
  - @memberjunction/ai-vectors-memory@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/doc-utils@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/skip-types@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-converter@5.20.0
  - @memberjunction/sql-parser@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ai-engine-base@5.19.0
- @memberjunction/ai@5.19.0
- @memberjunction/ai-core-plus@5.19.0
- @memberjunction/aiengine@5.19.0
- @memberjunction/ai-prompts@5.19.0
- @memberjunction/ai-provider-bundle@5.19.0
- @memberjunction/ai-vector-dupe@5.19.0
- @memberjunction/ai-vectors-memory@5.19.0
- @memberjunction/actions-base@5.19.0
- @memberjunction/doc-utils@5.19.0
- @memberjunction/generic-database-provider@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/sql-converter@5.19.0
- @memberjunction/sql-parser@5.19.0
- @memberjunction/sqlserver-dataprovider@5.19.0
- @memberjunction/skip-types@5.19.0

## 5.18.0

### Patch Changes

- 931740a: Fix SQLParser to extract parameters from Jinja2 control flow conditions ({% if %}/{% elif %}) and remove hardcoded golden-queries reusability check from QueryEntityServer.
- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [48f7296]
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/sql-parser@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/skip-types@5.18.0
  - @memberjunction/generic-database-provider@5.18.0
  - @memberjunction/ai-vector-dupe@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/ai-vectors-memory@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/doc-utils@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/sql-converter@5.18.0

## 5.17.0

### Patch Changes

- 4b6fd2a: Add composable query passthrough parameter bubbling, deterministic field type resolution from dependency queries and entity metadata, MJLexer-based template variable manipulation, and refactor MJQueryEntityServer into a 5-stage extraction pipeline
- Updated dependencies [4b6fd2a]
- Updated dependencies [9881045]
  - @memberjunction/sql-parser@5.17.0
  - @memberjunction/generic-database-provider@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/ai-vector-dupe@5.17.0
  - @memberjunction/ai-vectors-memory@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/doc-utils@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/skip-types@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-converter@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/ai-vector-dupe@5.16.0
  - @memberjunction/ai-vectors-memory@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/doc-utils@5.16.0
  - @memberjunction/generic-database-provider@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/skip-types@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/sql-converter@5.16.0
  - @memberjunction/sql-parser@5.16.0

## 5.15.0

### Patch Changes

- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/generic-database-provider@5.15.0
  - @memberjunction/sql-parser@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/ai-vector-dupe@5.15.0
  - @memberjunction/ai-vectors-memory@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/doc-utils@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/skip-types@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/sql-converter@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/generic-database-provider@5.14.0
  - @memberjunction/skip-types@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/ai-vector-dupe@5.14.0
  - @memberjunction/ai-vectors-memory@5.14.0
  - @memberjunction/doc-utils@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/sql-converter@5.14.0
  - @memberjunction/sql-parser@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/ai-vector-dupe@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/doc-utils@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/skip-types@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0
  - @memberjunction/sql-converter@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.
- 1567293: migration

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/skip-types@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/ai-vector-dupe@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/doc-utils@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/global@5.12.0
  - @memberjunction/sql-converter@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/sql-converter@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/ai-vector-dupe@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/doc-utils@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/skip-types@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/aiengine@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/ai-vector-dupe@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/doc-utils@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/sql-converter@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1
- @memberjunction/skip-types@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/skip-types@5.10.0
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/ai-vector-dupe@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/doc-utils@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/global@5.10.0
  - @memberjunction/sql-converter@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/ai-vector-dupe@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/doc-utils@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/skip-types@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0
  - @memberjunction/sql-converter@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/ai-vector-dupe@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/doc-utils@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/skip-types@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/global@5.8.0
  - @memberjunction/sql-converter@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/ai-vector-dupe@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/doc-utils@5.7.0
  - @memberjunction/skip-types@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/global@5.7.0
  - @memberjunction/sql-converter@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/ai-vector-dupe@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/doc-utils@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/skip-types@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/global@5.6.0
  - @memberjunction/sql-converter@5.6.0

## 5.5.0

### Minor Changes

- ee9f788: migrations - postgres sql support!

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/sql-converter@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/ai-vector-dupe@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/doc-utils@5.5.0
  - @memberjunction/skip-types@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-engine-base@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/ai-vector-dupe@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/doc-utils@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/skip-types@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/ai-vector-dupe@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/doc-utils@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/skip-types@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/ai-vector-dupe@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/doc-utils@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/skip-types@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [1692c53]
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/ai-vector-dupe@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/doc-utils@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/skip-types@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/doc-utils@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/ai-vector-dupe@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/skip-types@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/ai-vector-dupe@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/doc-utils@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/skip-types@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/ai-vector-dupe@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/doc-utils@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/skip-types@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/ai-vector-dupe@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/doc-utils@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/skip-types@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-engine-base@4.3.1
- @memberjunction/ai@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/aiengine@4.3.1
- @memberjunction/ai-prompts@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/ai-vector-dupe@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/doc-utils@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1
- @memberjunction/skip-types@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/ai-vector-dupe@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/doc-utils@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/skip-types@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-engine-base@4.2.0
- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/aiengine@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-provider-bundle@4.2.0
- @memberjunction/ai-vector-dupe@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/doc-utils@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0
- @memberjunction/skip-types@4.2.0

## 4.1.0

### Minor Changes

- 2ea241f: metadata

### Patch Changes

- 9fab8ca: ESM Compatibility
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/ai-vector-dupe@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/doc-utils@4.1.0
  - @memberjunction/skip-types@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- 2f86270: no migration
- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/aiengine@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/ai-vector-dupe@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/doc-utils@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/skip-types@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [d596467]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/ai-engine-base@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/ai-vector-dupe@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/doc-utils@3.4.0
  - @memberjunction/skip-types@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ca551dd]
- Updated dependencies [d844955]
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/doc-utils@3.3.0
  - @memberjunction/ai-engine-base@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/ai-vector-dupe@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/skip-types@3.3.0
  - @memberjunction/ai-provider-bundle@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [6806a6c]
- Updated dependencies [cbd2714]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/skip-types@3.2.0
  - @memberjunction/ai-engine-base@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/ai-vector-dupe@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/doc-utils@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai-provider-bundle@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-engine-base@3.1.1
- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/aiengine@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-provider-bundle@3.1.1
- @memberjunction/ai-vector-dupe@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/doc-utils@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1
- @memberjunction/skip-types@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-engine-base@3.0.0
- @memberjunction/ai@3.0.0
- @memberjunction/ai-core-plus@3.0.0
- @memberjunction/aiengine@3.0.0
- @memberjunction/ai-prompts@3.0.0
- @memberjunction/ai-provider-bundle@3.0.0
- @memberjunction/ai-vector-dupe@3.0.0
- @memberjunction/actions-base@3.0.0
- @memberjunction/doc-utils@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/global@3.0.0
- @memberjunction/sqlserver-dataprovider@3.0.0
- @memberjunction/skip-types@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-engine-base@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/ai-vector-dupe@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/doc-utils@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/skip-types@2.133.0
  - @memberjunction/ai-provider-bundle@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-engine-base@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/ai-vector-dupe@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/doc-utils@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/skip-types@2.132.0
  - @memberjunction/ai-provider-bundle@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-engine-base@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/ai-vector-dupe@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/doc-utils@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/skip-types@2.131.0
  - @memberjunction/ai-provider-bundle@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-engine-base@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-provider-bundle@2.130.1
- @memberjunction/ai-vector-dupe@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/doc-utils@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1
- @memberjunction/skip-types@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/ai-engine-base@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-provider-bundle@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/ai-vector-dupe@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/skip-types@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/doc-utils@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/ai-engine-base@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-provider-bundle@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/ai-vector-dupe@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/doc-utils@2.129.0
  - @memberjunction/skip-types@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
- Updated dependencies [5f70858]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-provider-bundle@2.128.0
  - @memberjunction/ai-engine-base@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/ai-vector-dupe@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/doc-utils@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/skip-types@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [65318c4]
- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/skip-types@2.127.0
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/ai-engine-base@2.127.0
  - @memberjunction/ai-vector-dupe@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/doc-utils@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-provider-bundle@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-engine-base@2.126.1
- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-provider-bundle@2.126.1
- @memberjunction/ai-vector-dupe@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/doc-utils@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1
- @memberjunction/skip-types@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [389183e]
- Updated dependencies [703221e]
  - @memberjunction/skip-types@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-engine-base@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/ai-vector-dupe@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/doc-utils@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai-provider-bundle@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/skip-types@2.125.0
  - @memberjunction/ai-engine-base@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/ai-vector-dupe@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/doc-utils@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai-provider-bundle@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/ai-engine-base@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/ai-vector-dupe@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/doc-utils@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/skip-types@2.124.0
  - @memberjunction/ai-provider-bundle@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-engine-base@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-provider-bundle@2.123.1
- @memberjunction/ai-vector-dupe@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/doc-utils@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1
- @memberjunction/skip-types@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/ai-vector-dupe@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/ai-provider-bundle@2.123.0
  - @memberjunction/ai-engine-base@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/doc-utils@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0
  - @memberjunction/skip-types@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/ai-provider-bundle@2.122.2
  - @memberjunction/ai-vector-dupe@2.122.2
  - @memberjunction/ai-engine-base@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/doc-utils@2.122.2
  - @memberjunction/skip-types@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-core-plus@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-prompts@2.122.1
- @memberjunction/ai-provider-bundle@2.122.1
- @memberjunction/ai-vector-dupe@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1
- @memberjunction/skip-types@2.122.1

## 2.122.0

### Minor Changes

- c989c45: migration

### Patch Changes

- 6de83ec: Add component linter enhancements with type inference and control flow analysis, DBAutoDoc query generation features, MCP server diagnostic tools, metadata sync improvements, and enhanced JWKS client with HTTP keep-alive connections and connection pooling to prevent socket hangups
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/skip-types@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-core-plus@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/ai-prompts@2.122.0
  - @memberjunction/ai-vector-dupe@2.122.0
  - @memberjunction/ai-provider-bundle@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-prompts@2.121.0
  - @memberjunction/ai-core-plus@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/ai-vector-dupe@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/skip-types@2.121.0
  - @memberjunction/ai-provider-bundle@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-core-plus@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/ai-prompts@2.120.0
  - @memberjunction/ai-vector-dupe@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/skip-types@2.120.0
  - @memberjunction/ai-provider-bundle@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
- Updated dependencies [0a133df]
- Updated dependencies [efc6451]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-core-plus@2.119.0
  - @memberjunction/ai-prompts@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/ai-vector-dupe@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/skip-types@2.119.0
  - @memberjunction/ai-provider-bundle@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Minor Changes

- 096ece6: migration

### Patch Changes

- Updated dependencies [264c57a]
- Updated dependencies [096ece6]
- Updated dependencies [78721d8]
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/ai-core-plus@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/ai-prompts@2.118.0
  - @memberjunction/ai-vector-dupe@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/skip-types@2.118.0
  - @memberjunction/ai-provider-bundle@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [8c092ec]
  - @memberjunction/core@2.117.0
  - @memberjunction/ai-core-plus@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/ai-prompts@2.117.0
  - @memberjunction/ai-vector-dupe@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/skip-types@2.117.0
  - @memberjunction/ai-provider-bundle@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/ai-core-plus@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/ai-prompts@2.116.0
  - @memberjunction/ai-vector-dupe@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/skip-types@2.116.0
  - @memberjunction/ai-provider-bundle@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [2e0fe8b]
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/ai-prompts@2.115.0
  - @memberjunction/ai-vector-dupe@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/ai-core-plus@2.115.0
  - @memberjunction/ai-provider-bundle@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0
  - @memberjunction/skip-types@2.115.0

## 2.114.0

### Patch Changes

- @memberjunction/ai-core-plus@2.114.0
- @memberjunction/aiengine@2.114.0
- @memberjunction/ai-prompts@2.114.0
- @memberjunction/ai-provider-bundle@2.114.0
- @memberjunction/ai-vector-dupe@2.114.0
- @memberjunction/core@2.114.0
- @memberjunction/core-entities@2.114.0
- @memberjunction/global@2.114.0
- @memberjunction/sqlserver-dataprovider@2.114.0
- @memberjunction/skip-types@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-core-plus@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/ai-prompts@2.113.2
  - @memberjunction/ai-vector-dupe@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/skip-types@2.113.2
  - @memberjunction/ai-provider-bundle@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [ed74bb8]
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/skip-types@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/ai-core-plus@2.112.0
  - @memberjunction/ai-prompts@2.112.0
  - @memberjunction/ai-vector-dupe@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/ai-provider-bundle@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai-core-plus@2.110.1
- @memberjunction/aiengine@2.110.1
- @memberjunction/ai-prompts@2.110.1
- @memberjunction/ai-provider-bundle@2.110.1
- @memberjunction/ai-vector-dupe@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/global@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1
- @memberjunction/skip-types@2.110.1

## 2.110.0

### Minor Changes

- d2d7ab9: migration

### Patch Changes

- 02d72ff: - Sort Zod schema entity field values by sequence in CodeGen for consistent ordering
  - Add unique constraints to QueryCategory and Query tables to prevent duplicates
  - Improve concurrent query creation handling in CreateQueryResolver
  - Fix metadata provider usage in entity server classes
  - Remove automatic error logging from SQLServerDataProvider
- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/ai-core-plus@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/ai-prompts@2.110.0
  - @memberjunction/ai-vector-dupe@2.110.0
  - @memberjunction/skip-types@2.110.0
  - @memberjunction/ai-provider-bundle@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-core-plus@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/ai-prompts@2.109.0
  - @memberjunction/ai-vector-dupe@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/skip-types@2.109.0
  - @memberjunction/ai-provider-bundle@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [687e2ae]
- Updated dependencies [d205a6c]
- Updated dependencies [656d86c]
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai-core-plus@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/ai-prompts@2.108.0
  - @memberjunction/ai-vector-dupe@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-provider-bundle@2.108.0
  - @memberjunction/skip-types@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai-core-plus@2.107.0
- @memberjunction/aiengine@2.107.0
- @memberjunction/ai-prompts@2.107.0
- @memberjunction/ai-provider-bundle@2.107.0
- @memberjunction/ai-vector-dupe@2.107.0
- @memberjunction/core@2.107.0
- @memberjunction/core-entities@2.107.0
- @memberjunction/global@2.107.0
- @memberjunction/sqlserver-dataprovider@2.107.0
- @memberjunction/skip-types@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/ai-core-plus@2.106.0
- @memberjunction/aiengine@2.106.0
- @memberjunction/ai-prompts@2.106.0
- @memberjunction/ai-provider-bundle@2.106.0
- @memberjunction/ai-vector-dupe@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/global@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0
- @memberjunction/skip-types@2.106.0

## 2.105.0

### Patch Changes

- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/ai-core-plus@2.105.0
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/aiengine@2.105.0
  - @memberjunction/ai-prompts@2.105.0
  - @memberjunction/ai-provider-bundle@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/ai-vector-dupe@2.105.0
  - @memberjunction/skip-types@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Minor Changes

- 9ad6353: migrations

### Patch Changes

- 4567af3: **Component Feedback System (Registry-Agnostic)**

  Implement comprehensive component feedback system that works across any component registry (Skip, MJ Central, etc.) with support for custom feedback handlers.
  - Add skip-component-feedback-panel component with sliding panel UI (444 lines CSS, 161 lines HTML, 274 lines TS)
  - Add star ratings (0-5 scale), comments, and component hierarchy visualization
  - Add FeedbackHandler interface for customizable feedback logic per registry
  - Add ComponentFeedbackParams and ComponentFeedbackResponse types with full parameter set
  - Add POST /api/v1/feedback endpoint to ComponentRegistryAPIServer
  - Add submitFeedback() method to ComponentRegistryClient SDK
  - Add SendComponentFeedback mutation to ComponentRegistryResolver (replaces AskSkipResolver implementation)
  - Use ComponentRegistryClient SDK with REGISTRY*URI_OVERRIDE*_ and REGISTRY*API_KEY*_ support
  - Update skip-artifact-viewer to use GraphQLComponentRegistryClient for feedback submission
  - Extract registry name from component spec with fallback to 'Skip'
  - Update dynamic-ui-component and linear-report with component hierarchy tracking
  - Pass conversationID and authenticated user email for contact resolution

  **React Runtime Debug Logging Enhancements**

  Restore debug logging with production guards for better debugging capabilities.
  - Restore 12 debug console.log statements throughout React runtime (prop-builder, component-hierarchy)
  - Wrap all debug logs with LogStatus/GetProductionStatus checks
  - Add comprehensive README.md documentation (95 lines) for debug configuration
  - Logs only execute when not in production mode
  - Update ReactDebugConfig with enhanced environment variable support

  **AI Prompt Error Handling Improvements**

  Replace hardcoded error truncation with configurable maxErrorLength parameter.
  - Add maxErrorLength?: number property to AIPromptParams class
  - Update AIPromptRunner.logError() to accept maxErrorLength in options
  - Thread maxErrorLength through 18 logError calls throughout AIPromptRunner
  - Remove hardcoded MAX_ERROR_LENGTH constant (500 chars)
  - When undefined (default), errors are returned in full for debugging
  - When set, errors are truncated with "... [truncated]" suffix

  **Bug Fixes**
  - Fix AI parameter extraction edge cases in AIPromptRunner and QueryEntity
  - Fix mj.config.cjs configuration
  - Fix component hierarchy tracking in dynamic reports

  Addresses PR #1426 comments #5, #7, and #8

- Updated dependencies [aafa827]
- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [6e7f14a]
  - @memberjunction/ai-prompts@2.104.0
  - @memberjunction/global@2.104.0
  - @memberjunction/ai-core-plus@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/aiengine@2.104.0
  - @memberjunction/ai-local-embeddings@2.104.0
  - @memberjunction/ai-vector-dupe@2.104.0
  - @memberjunction/core@2.104.0
  - @memberjunction/skip-types@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/ai-local-embeddings@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/ai-vector-dupe@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/ai-core-plus@2.103.0
  - @memberjunction/ai-prompts@2.103.0
  - @memberjunction/aiengine@2.103.0
  - @memberjunction/skip-types@2.103.0
  - @memberjunction/global@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/skip-types@2.100.3
- @memberjunction/ai-core-plus@2.100.3
- @memberjunction/aiengine@2.100.3
- @memberjunction/ai-prompts@2.100.3
- @memberjunction/ai-vector-dupe@2.100.3
- @memberjunction/sqlserver-dataprovider@2.100.3
- @memberjunction/ai-local-embeddings@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-core-plus@2.100.2
- @memberjunction/aiengine@2.100.2
- @memberjunction/ai-prompts@2.100.2
- @memberjunction/ai-local-embeddings@2.100.2
- @memberjunction/ai-vector-dupe@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/global@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2
- @memberjunction/skip-types@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-core-plus@2.100.1
- @memberjunction/aiengine@2.100.1
- @memberjunction/ai-prompts@2.100.1
- @memberjunction/ai-local-embeddings@2.100.1
- @memberjunction/ai-vector-dupe@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/global@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1
- @memberjunction/skip-types@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-core-plus@2.100.0
  - @memberjunction/aiengine@2.100.0
  - @memberjunction/ai-prompts@2.100.0
  - @memberjunction/ai-vector-dupe@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/skip-types@2.100.0
  - @memberjunction/ai-local-embeddings@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ai-core-plus@2.99.0
  - @memberjunction/aiengine@2.99.0
  - @memberjunction/ai-prompts@2.99.0
  - @memberjunction/ai-vector-dupe@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/skip-types@2.99.0
  - @memberjunction/ai-local-embeddings@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-core-plus@2.98.0
- @memberjunction/aiengine@2.98.0
- @memberjunction/ai-prompts@2.98.0
- @memberjunction/ai-local-embeddings@2.98.0
- @memberjunction/ai-vector-dupe@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/global@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0
- @memberjunction/skip-types@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/core-entities@2.97.0
- @memberjunction/skip-types@2.97.0
- @memberjunction/ai-core-plus@2.97.0
- @memberjunction/aiengine@2.97.0
- @memberjunction/ai-prompts@2.97.0
- @memberjunction/ai-vector-dupe@2.97.0
- @memberjunction/sqlserver-dataprovider@2.97.0
- @memberjunction/ai-local-embeddings@2.97.0
- @memberjunction/core@2.97.0
- @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
- Updated dependencies [8f34e55]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-prompts@2.96.0
  - @memberjunction/ai-core-plus@2.96.0
  - @memberjunction/aiengine@2.96.0
  - @memberjunction/ai-vector-dupe@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/skip-types@2.96.0
  - @memberjunction/ai-local-embeddings@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-core-plus@2.95.0
  - @memberjunction/aiengine@2.95.0
  - @memberjunction/ai-prompts@2.95.0
  - @memberjunction/ai-vector-dupe@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/skip-types@2.95.0
  - @memberjunction/ai-local-embeddings@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/skip-types@2.94.0
- @memberjunction/ai-core-plus@2.94.0
- @memberjunction/aiengine@2.94.0
- @memberjunction/ai-prompts@2.94.0
- @memberjunction/ai-vector-dupe@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/ai-local-embeddings@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-core-plus@2.93.0
  - @memberjunction/aiengine@2.93.0
  - @memberjunction/ai-prompts@2.93.0
  - @memberjunction/ai-vector-dupe@2.93.0
  - @memberjunction/skip-types@2.93.0
  - @memberjunction/ai-local-embeddings@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [5161d9f]
- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/ai-local-embeddings@2.92.0
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/skip-types@2.92.0
  - @memberjunction/ai-core-plus@2.92.0
  - @memberjunction/aiengine@2.92.0
  - @memberjunction/ai-prompts@2.92.0
  - @memberjunction/ai-vector-dupe@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Minor Changes

- 6476d74: migrations

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/ai-local-embeddings@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/ai-core-plus@2.91.0
  - @memberjunction/aiengine@2.91.0
  - @memberjunction/ai-prompts@2.91.0
  - @memberjunction/ai-vector-dupe@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/skip-types@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Minor Changes

- 146ebcc: migration
- d5d26d7: migration

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/aiengine@2.90.0
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/skip-types@2.90.0
  - @memberjunction/ai-prompts@2.90.0
  - @memberjunction/ai-vector-dupe@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/ai-core-plus@2.90.0
  - @memberjunction/ai-local-embeddings@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
  - @memberjunction/ai-core-plus@2.89.0
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/aiengine@2.89.0
  - @memberjunction/ai-prompts@2.89.0
  - @memberjunction/ai-vector-dupe@2.89.0
  - @memberjunction/skip-types@2.89.0
  - @memberjunction/ai-local-embeddings@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/ai-core-plus@2.88.0
  - @memberjunction/aiengine@2.88.0
  - @memberjunction/ai-prompts@2.88.0
  - @memberjunction/ai-vector-dupe@2.88.0
  - @memberjunction/skip-types@2.88.0
  - @memberjunction/ai-local-embeddings@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-core-plus@2.87.0
  - @memberjunction/aiengine@2.87.0
  - @memberjunction/ai-prompts@2.87.0
  - @memberjunction/ai-vector-dupe@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/skip-types@2.87.0
  - @memberjunction/ai-local-embeddings@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [8846ccc]
- Updated dependencies [7dd2409]
  - @memberjunction/skip-types@2.86.0
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/ai-core-plus@2.86.0
  - @memberjunction/aiengine@2.86.0
  - @memberjunction/ai-prompts@2.86.0
  - @memberjunction/ai-vector-dupe@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/ai-local-embeddings@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [747455a]
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/skip-types@2.85.0
  - @memberjunction/ai-core-plus@2.85.0
  - @memberjunction/aiengine@2.85.0
  - @memberjunction/ai-prompts@2.85.0
  - @memberjunction/ai-local-embeddings@2.85.0
  - @memberjunction/ai-vector-dupe@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/ai-core-plus@2.84.0
  - @memberjunction/aiengine@2.84.0
  - @memberjunction/ai-prompts@2.84.0
  - @memberjunction/ai-vector-dupe@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/skip-types@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
  - @memberjunction/core@2.83.0
  - @memberjunction/aiengine@2.83.0
  - @memberjunction/ai-core-plus@2.83.0
  - @memberjunction/ai-prompts@2.83.0
  - @memberjunction/ai-vector-dupe@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/skip-types@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Minor Changes

- 975e8d1: migration

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-core-plus@2.82.0
  - @memberjunction/ai-prompts@2.82.0
  - @memberjunction/aiengine@2.82.0
  - @memberjunction/ai-vector-dupe@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/skip-types@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Minor Changes

- e623f99: added DisplayName to Entities entity

### Patch Changes

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/ai-core-plus@2.81.0
  - @memberjunction/aiengine@2.81.0
  - @memberjunction/ai-prompts@2.81.0
  - @memberjunction/ai-vector-dupe@2.81.0
  - @memberjunction/skip-types@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-core-plus@2.80.1
- @memberjunction/aiengine@2.80.1
- @memberjunction/ai-prompts@2.80.1
- @memberjunction/ai-vector-dupe@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/global@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1
- @memberjunction/skip-types@2.80.1

## 2.80.0

### Minor Changes

- 3073dc3: migration

### Patch Changes

- 7c5f844: Bug fixes for SQLServerDataProvider and fix ability to use other providers for MD refreshes up and down the stack
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/ai-core-plus@2.80.0
  - @memberjunction/aiengine@2.80.0
  - @memberjunction/ai-prompts@2.80.0
  - @memberjunction/ai-vector-dupe@2.80.0
  - @memberjunction/skip-types@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Minor Changes

- 4bf2634: migrations

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [bad1a60]
  - @memberjunction/ai-prompts@2.79.0
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai-core-plus@2.79.0
  - @memberjunction/aiengine@2.79.0
  - @memberjunction/ai-vector-dupe@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/core@2.79.0
  - @memberjunction/skip-types@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai-prompts@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ai-core-plus@2.78.0
  - @memberjunction/aiengine@2.78.0
  - @memberjunction/ai-vector-dupe@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/skip-types@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/ai-core-plus@2.77.0
  - @memberjunction/aiengine@2.77.0
  - @memberjunction/ai-prompts@2.77.0
  - @memberjunction/ai-vector-dupe@2.77.0
  - @memberjunction/skip-types@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Minor Changes

- 4b27b3c: migration file so minor bump

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/ai-core-plus@2.76.0
  - @memberjunction/aiengine@2.76.0
  - @memberjunction/ai-prompts@2.76.0
  - @memberjunction/ai-vector-dupe@2.76.0
  - @memberjunction/skip-types@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Patch Changes

- Updated dependencies [9ccd145]
- Updated dependencies [0da7b51]
  - @memberjunction/ai-prompts@2.75.0
  - @memberjunction/skip-types@2.75.0
  - @memberjunction/sqlserver-dataprovider@2.75.0
  - @memberjunction/ai-core-plus@2.75.0
  - @memberjunction/aiengine@2.75.0
  - @memberjunction/ai-vector-dupe@2.75.0
  - @memberjunction/core@2.75.0
  - @memberjunction/core-entities@2.75.0
  - @memberjunction/global@2.75.0

## 2.74.0

### Minor Changes

- b70301e: migrations

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [9ff358d]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/ai-prompts@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/ai-core-plus@2.74.0
  - @memberjunction/aiengine@2.74.0
  - @memberjunction/ai-vector-dupe@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0
  - @memberjunction/skip-types@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [26c2b03]
- Updated dependencies [eab6a48]
- Updated dependencies [e99336f]
- Updated dependencies [9801456]
- Updated dependencies [eebfb9a]
  - @memberjunction/aiengine@2.73.0
  - @memberjunction/ai-prompts@2.73.0
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai-vector-dupe@2.73.0
  - @memberjunction/sqlserver-dataprovider@2.73.0
  - @memberjunction/ai-core-plus@2.73.0
  - @memberjunction/skip-types@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ai-core-plus@2.72.0
  - @memberjunction/aiengine@2.72.0
  - @memberjunction/ai-prompts@2.72.0
  - @memberjunction/ai-vector-dupe@2.72.0
  - @memberjunction/sqlserver-dataprovider@2.72.0
  - @memberjunction/skip-types@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
- Updated dependencies [91188ab]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai-core-plus@2.71.0
  - @memberjunction/aiengine@2.71.0
  - @memberjunction/ai-prompts@2.71.0
  - @memberjunction/ai-vector-dupe@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0
  - @memberjunction/skip-types@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai-core-plus@2.70.0
  - @memberjunction/ai-prompts@2.70.0
  - @memberjunction/skip-types@2.70.0
  - @memberjunction/aiengine@2.70.0
  - @memberjunction/ai-vector-dupe@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/sqlserver-dataprovider@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ai-core-plus@2.69.1
  - @memberjunction/aiengine@2.69.1
  - @memberjunction/ai-prompts@2.69.1
  - @memberjunction/ai-vector-dupe@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/sqlserver-dataprovider@2.69.1
  - @memberjunction/skip-types@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/ai-prompts@2.69.0
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/ai-core-plus@2.69.0
  - @memberjunction/aiengine@2.69.0
  - @memberjunction/ai-vector-dupe@2.69.0
  - @memberjunction/core-entities@2.69.0
  - @memberjunction/sqlserver-dataprovider@2.69.0
  - @memberjunction/skip-types@2.69.0

## 2.68.0

### Patch Changes

- 0f38a61: fix template param parsing
- Updated dependencies [a6b43d0]
- Updated dependencies [6fa0b2d]
- Updated dependencies [b10b7e6]
- Updated dependencies [a0ed038]
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/ai-prompts@2.68.0
  - @memberjunction/core@2.68.0
  - @memberjunction/skip-types@2.68.0
  - @memberjunction/ai-core-plus@2.68.0
  - @memberjunction/aiengine@2.68.0
  - @memberjunction/ai-vector-dupe@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/ai-core-plus@2.67.0
  - @memberjunction/aiengine@2.67.0
  - @memberjunction/ai-prompts@2.67.0
  - @memberjunction/ai-vector-dupe@2.67.0
  - @memberjunction/core@2.67.0
  - @memberjunction/core-entities@2.67.0
  - @memberjunction/global@2.67.0
  - @memberjunction/skip-types@2.67.0

## 2.66.0

### Minor Changes

- 7e22e3e: Child Generated Actions - completed implementation!

### Patch Changes

- Updated dependencies [22c1340]
  - @memberjunction/skip-types@2.66.0
  - @memberjunction/ai-core-plus@2.66.0
  - @memberjunction/aiengine@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/ai-prompts@2.66.0
  - @memberjunction/ai-vector-dupe@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai-core-plus@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/aiengine@2.65.0
  - @memberjunction/ai-prompts@2.65.0
  - @memberjunction/ai-vector-dupe@2.65.0
  - @memberjunction/core@2.65.0
  - @memberjunction/skip-types@2.65.0

## 2.64.0

### Minor Changes

- e775f2b: Found bug in metadata extraction from SQL Server, fixed and migration to capture changes for 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/skip-types@2.64.0
  - @memberjunction/ai-core-plus@2.64.0
  - @memberjunction/aiengine@2.64.0
  - @memberjunction/ai-prompts@2.64.0
  - @memberjunction/ai-vector-dupe@2.64.0
  - @memberjunction/sqlserver-dataprovider@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai-core-plus@2.63.1
  - @memberjunction/aiengine@2.63.1
  - @memberjunction/ai-prompts@2.63.1
  - @memberjunction/ai-vector-dupe@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/sqlserver-dataprovider@2.63.1
  - @memberjunction/skip-types@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/ai-core-plus@2.63.0
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/aiengine@2.63.0
  - @memberjunction/ai-prompts@2.63.0
  - @memberjunction/ai-vector-dupe@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0
  - @memberjunction/skip-types@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [4a4b488]
- Updated dependencies [c995603]
  - @memberjunction/ai-prompts@2.62.0
  - @memberjunction/ai-core-plus@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/aiengine@2.62.0
  - @memberjunction/ai-vector-dupe@2.62.0
  - @memberjunction/sqlserver-dataprovider@2.62.0
  - @memberjunction/skip-types@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/ai-core-plus@2.61.0
  - @memberjunction/aiengine@2.61.0
  - @memberjunction/ai-prompts@2.61.0
  - @memberjunction/sqlserver-dataprovider@2.61.0
  - @memberjunction/ai-vector-dupe@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0
  - @memberjunction/skip-types@2.61.0

## 2.60.0

### Minor Changes

- e30ee12: migrations

### Patch Changes

- Updated dependencies [bb46c63]
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/ai-core-plus@2.60.0
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/ai-prompts@2.60.0
  - @memberjunction/aiengine@2.60.0
  - @memberjunction/ai-vector-dupe@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0
  - @memberjunction/skip-types@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ai-core-plus@2.59.0
- @memberjunction/aiengine@2.59.0
- @memberjunction/ai-prompts@2.59.0
- @memberjunction/ai-vector-dupe@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0
- @memberjunction/sqlserver-dataprovider@2.59.0
- @memberjunction/skip-types@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/ai-core-plus@2.58.0
  - @memberjunction/ai-prompts@2.58.0
  - @memberjunction/skip-types@2.58.0
  - @memberjunction/aiengine@2.58.0
  - @memberjunction/ai-vector-dupe@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Minor Changes

- 0ba485f: various bug fixes

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/aiengine@2.57.0
  - @memberjunction/ai-vector-dupe@2.57.0
  - @memberjunction/skip-types@2.57.0

## 2.56.0

### Minor Changes

- bf24cae: Various

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0
  - @memberjunction/aiengine@2.56.0
  - @memberjunction/ai-vector-dupe@2.56.0
  - @memberjunction/skip-types@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- Updated dependencies [c3a49ff]
- Updated dependencies [659f892]
  - @memberjunction/sqlserver-dataprovider@2.55.0
  - @memberjunction/aiengine@2.55.0
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ai-vector-dupe@2.55.0
  - @memberjunction/skip-types@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
- Updated dependencies [a6f553e]
- Updated dependencies [dfca664]
- Updated dependencies [0f6e995]
- Updated dependencies [1273b07]
- Updated dependencies [0046359]
  - @memberjunction/core@2.54.0
  - @memberjunction/aiengine@2.54.0
  - @memberjunction/sqlserver-dataprovider@2.54.0
  - @memberjunction/ai-vector-dupe@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/skip-types@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- Updated dependencies [bddc4ea]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/aiengine@2.53.0
  - @memberjunction/ai-vector-dupe@2.53.0
  - @memberjunction/sqlserver-dataprovider@2.53.0
  - @memberjunction/skip-types@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
  - @memberjunction/aiengine@2.52.0
  - @memberjunction/ai-vector-dupe@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/skip-types@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Minor Changes

- 7a9b88e: AI Improvements

### Patch Changes

- 4a79606: **Breaking circular dependency between AI packages**

  Resolves a circular dependency that was preventing `@memberjunction/core-entities-server` and other packages from
  building during `npm install`.

  **Root Cause:**
  - `@memberjunction/aiengine` imported `AIPromptRunResult` from `@memberjunction/ai-prompts`
  - `@memberjunction/ai-prompts` depended on `@memberjunction/aiengine` in package.json
  - This circular dependency blocked the build chain

  **Solution:**
  - Moved `AIPromptRunResult` and related types to `@memberjunction/ai` as shared types
  - Updated all packages to import from the shared location instead of creating circular references
  - Added comprehensive build failure debugging guide to development documentation

  **Packages Fixed:**
  - `@memberjunction/core-entities-server` now builds successfully
  - All AI packages (`aiengine`, `ai-prompts`, `ai-agents`) build without circular dependency issues
  - Build order now resolves properly in the monorepo

- Updated dependencies [4a79606]
- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
  - @memberjunction/aiengine@2.51.0
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/ai-vector-dupe@2.51.0
  - @memberjunction/skip-types@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/aiengine@2.50.0
- @memberjunction/ai-vector-dupe@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0
- @memberjunction/skip-types@2.50.0

## 2.49.0

### Minor Changes

- cc52ced: Significant changes all around
- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [2f974e2]
- Updated dependencies [cc52ced]
- Updated dependencies [ca3365f]
- Updated dependencies [db17ed7]
- Updated dependencies [62cf1b6]
  - @memberjunction/core-entities@2.49.0
  - @memberjunction/core@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/aiengine@2.49.0
  - @memberjunction/ai-vector-dupe@2.49.0
  - @memberjunction/skip-types@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [e49a91a]
- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
- Updated dependencies [5c72641]
  - @memberjunction/skip-types@2.48.0
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/aiengine@2.48.0
  - @memberjunction/ai-vector-dupe@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- @memberjunction/aiengine@2.47.0
- @memberjunction/ai-vector-dupe@2.47.0
- @memberjunction/core@2.47.0
- @memberjunction/core-entities@2.47.0
- @memberjunction/global@2.47.0
- @memberjunction/skip-types@2.47.0

## 2.46.0

### Minor Changes

- fa98215: Migration to fix issues in Sequences + new package

### Patch Changes

- @memberjunction/aiengine@2.46.0
- @memberjunction/ai-vector-dupe@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0
- @memberjunction/skip-types@2.46.0
