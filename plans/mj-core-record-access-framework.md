# MJ Core Cross-Entity Record Access & Hierarchy RLS Framework

> **Status:** Architecture & Implementation Plan (Prepared for Sponsor & Opus 5.5 Review)  
> **Target Release:** MemberJunction Core `v6.4+` (`next`) + BizApps OpenApp Adoption Cohort (`bizapps-common`, `bizapps-collaboration`, `bizapps-tasks`, `bizapps-planning`, `bizapps-sales`, `bizapps-ats`, `bizapps-caliber`, `bizapps-committees`, `bizapps-community`, `bizapps-contracts`, `bizapps-orders`, `bizapps-accounting`, `bizapps-fpna`, `bizapps-issues`, `bizapps-contact-center`, `bizapps-voting`, `bizapps-forms`, `bizapps-secure-messaging`, `bizapps-marketing`, `bizapps-referrals`, `bizapps-sonar`)  
> **Scope:** `@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/sql-parser`, `@memberjunction/codegen-lib`, `@memberjunction/open-app-engine`, `@memberjunction/cli`, `migrations/v6`, `migrations-pg/v6`, `metadata/`  
> **Anchors in `origin/next`:** [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md), [`packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts), [`packages/SQLParser/src/rlsFilterClassifier.ts`](../packages/SQLParser/src/rlsFilterClassifier.ts), [`packages/SQLServerDataProvider/src/rlsEnforcementDriver.ts`](../packages/SQLServerDataProvider/src/rlsEnforcementDriver.ts), [`packages/PostgreSQLDataProvider/src/rlsEnforcementDriver.ts`](../packages/PostgreSQLDataProvider/src/rlsEnforcementDriver.ts), [`packages/GenericDatabaseProvider/src/clientClauseScreen.ts`](../packages/GenericDatabaseProvider/src/clientClauseScreen.ts), [`packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts), [`packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts), [`packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts`](../packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts), [`packages/MJCoreEntities/src/custom/ArtifactPermissionDelegate.ts`](../packages/MJCoreEntities/src/custom/ArtifactPermissionDelegate.ts), [`packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts`](../packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts), [`packages/MJCoreEntities/src/custom/PermissionProviders/AccessControlRuleProvider.ts`](../packages/MJCoreEntities/src/custom/PermissionProviders/AccessControlRuleProvider.ts), [`packages/MJCoreEntities/src/custom/PermissionProviders/ResourcePermissionProvider.ts`](../packages/MJCoreEntities/src/custom/PermissionProviders/ResourcePermissionProvider.ts), [`packages/MJCoreEntities/src/engines/PermissionEngine.ts`](../packages/MJCoreEntities/src/engines/PermissionEngine.ts), [`packages/OpenApp/Engine/src/install/entity-teardown.ts`](../packages/OpenApp/Engine/src/install/entity-teardown.ts), [`metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts`](../metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts), [`packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json), [`migrations/v6/V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.sql`](../migrations/v6/V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.sql), [`migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql`](../migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql)

---

## 1. Executive Summary & Problem Statement

MemberJunction Core already provides a defense-in-depth **Native Database Row-Level Security (RLS)** engine ([`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md)) that stamps the 8–10 canonical `mj.*` session context keys on every SQL execution and enforces `WITH SCHEMABINDING` inline TVFs + `CREATE SECURITY POLICY` on SQL Server alongside `ENABLE` + `FORCE ROW LEVEL SECURITY` on PostgreSQL across the 26 core sensitive entities (`SENSITIVE_RLS_ENTITY_NAMES`).

However, across **MJ Core** and all **22 `bizapps-*` OpenApp repositories**, cross-entity record inheritance (comments, conversations, files, artifacts, transcripts, activities, meetings, and tasks attached polymorphically via `(EntityID, RecordID)` to business records in downstream apps) and org-chart / tree-hierarchy visibility inheritance currently rely on **four incompatible workarounds**, none of which scale cleanly or pass MJ's Native DB RLS classifier (`Native / Native`) on both SQL Server and PostgreSQL:

1. **Core App-Layer `PostRunView` Hooks & TypeScript Delegate Registries (`AnchoredConversationReadSecurityHook`, `ConversationSqlPredicateBuilder`, `BaseArtifactPermissionDelegate`, `ArtifactSecurityHookHelpers`):**
   - `UI: Accessible Conversations` ([`metadata/row-level-security-filters/.sensitive-entity-rls-filters.json`](../metadata/row-level-security-filters/.sensitive-entity-rls-filters.json)) only evaluates entity-level `EntityPermission` on `LinkedEntityID` in SQL; record-level visibility on anchored conversations and `MJ: Comments` is enforced exclusively in JavaScript by [`AnchoredConversationPostRunViewHook`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts#L131) and [`ConversationSqlPredicateBuilder`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts#L74-L82) with a `DEFAULT_ANCHORED_PRECOMPUTE_LIMIT = 2000` row pre-resolution cap, a `MAX_INLINE_ANCHORED_IDS = 10000` `IN (...)` literal ceiling, and keyset count fallback. Direct SQL views or queries above 10,000 anchored threads cannot be pushed down cleanly into the storage engine.
   - `MJ: Artifacts` relies on per-entity TypeScript delegates registered against `BaseArtifactPermissionDelegate` (`DealArtifactPermissionDelegate` in `bizapps-sales`, `MeetingArtifactPermissionDelegate` in `bizapps-tasks`, `NotetakerArtifactPermissionDelegate` in MJ Core) plus a 17-table collection ancestry predicate builder in [`ArtifactSecurityHookHelpers.ts`](../packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts#L844-L1064). Meanwhile, `MJ: Files`, `MJ: File Entity Record Links`, `MJ: Record Artifacts` (`V202611261235`), `MJ: Transcripts`, and `MJ: Notetaker Sessions` (`V202612040600`) have **no** unified native cross-entity SQL inheritance.
   - `MJ: Access Control Rules` (`AccessControlRuleProvider.ts`) enforces permissions only in TypeScript via `PermissionEngine` — there is no native database RLS enforcement for ACRs today.

2. **Upward Core & Cross-App Metadata Collisions + Multi-Statement TVFs (`bizapps-collaboration`, `bizapps-committees`, `bizapps-community`):**
   - `bizapps-collaboration/metadata/entities/.ui-role-permissions.json` overwrites the global `UI` role's `EntityPermission` rows on **8 upstream MJ Core entities** (`MJ: Files`, `MJ: Content Items`, `MJ: Entity Record Documents`, `MJ: Content Item Chunks`, `MJ: Conversations`, `MJ: Conversation Details`, `MJ: Artifacts`, `MJ: Artifact Versions`) with `* In Reach Or Outside Collaboration` RLS filters using fragile `NOT IN (...)` exclusion lists. Furthermore, `bizapps-collaboration/metadata/entity-permissions/.entity-permissions.json` carries **72 entity permissions** for `Space Participant` reaching into MJ Core, `bizapps-common` (`People`), and all 28 `bizapps-tasks` entities (`Tasks`, `Meetings`, etc.). If two OpenApps ship `UI` role filters for `MJ: Files` or `MJ: Conversations`, they collide on the single `EntityPermission(EntityID, RoleID)` uniqueness boundary.
   - `bizapps-committees` couples directly to Collaboration's TVFs (`Collaboration: Data Reach - Committees: *` across 8 RLS filters).
   - `fnCollaborationAccess`, `fnCollaborationTasks`, `fnCollaborationMeetingAccess` (`bizapps-collaboration`), and `fnCommunityForumAccess` (`bizapps-community`) are **multi-statement TVFs (`RETURNS @Table`)**, which [`rlsFilterClassifier.ts`](../packages/SQLParser/src/rlsFilterClassifier.ts#L533-L538) deterministically downgrades from `Native` → **`View`** because SQL Server cannot schema-bind non-builtin multi-statement TVFs inside `CREATE SECURITY POLICY`.

3. **Monolithic Duplicated Inline SQL Walls + Non-Schemabound Recursive Views (`bizapps-tasks`, `bizapps-planning`):**
   - `bizapps-tasks/metadata/row-level-security-filters/.row-level-security-filters.json` (`351,944` bytes, 11 filters) + `.work-report-rls-filters.json` (`9,104` bytes, 3 filters) and `bizapps-planning/metadata/rls-filters/.planning-rls-filters.json` (`786,684` bytes, 38 filters) inline 15 KB walls of 4-way `User ↔ Person` identity resolution (`LinkedUserID` OR `User.LinkedEntityRecordID` OR `LOWER(Email)` OR `EmployeeID → Organization.LinkedCompanyID`), hardcoded admin role names, and `[__mj_BizAppsCommon].[vwPersonReportingChain]` across 48+ `UI` RLS bindings.
   - Because `vwPersonReportingChain` is a **non-schema-bound recursive view** (not in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` at [`rlsEnforcementDriver.ts:42-44`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L42-L44)), `SQLParser` classifies **every single one** of those 48+ filters as **`View`**, never `Native`. Simultaneously, `Tasks: Visible Meetings` hardcodes `MJ_BizApps_Tasks: Tasks` for `MeetingLink`, ignoring `Deals`, `Contracts`, `Issues`, and other domain entities.

4. **Zero SQL RLS Across Most Vertical Business Applications (`bizapps-common`, `bizapps-sales`, `bizapps-ats`, etc.):**
   - `bizapps-common` (`Activity`, `ActivitySyncConnection`, `Person`, `Organization`), `bizapps-sales` (`Deal`, `DealTeamMember`, `SalesAccount`, `SalesContact`, `ForecastSnapshot`), `bizapps-ats`, `bizapps-contracts`, `bizapps-orders`, `bizapps-accounting`, `bizapps-fpna`, `bizapps-issues`, `bizapps-contact-center`, `bizapps-marketing`, `bizapps-referrals`, and `bizapps-sonar` ship **0 SQL RLS filters** today. Any direct query, `RunView`, or reporting join against those base tables relies solely on entity-level RBAC or client/UI guards.

### Architectural Thesis: Inversion of Control via `__mj`

> **"Domain OpenApps project downward into `__mj`; upstream Core and horizontal apps only read `__mj`."**

By introducing **three minimal `__mj` core index tables** (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`), **one declarative policy metadata table** (`__mj.EntityAccessPolicy` + `__mj.Entity.HasRecordAccessRLS`), and **one verified schema-bound helper view** (`__mj.vwUserEffectivePrincipals`), **100% of cross-entity, team-based, company/org-scoped, and org-chart hierarchy RLS collapses into O(1) non-recursive index seeks that classify `Native / Native` on both SQL Server (`WITH SCHEMABINDING`) and PostgreSQL (`FORCE ROW LEVEL SECURITY`).**

---

## 2. Full-Workspace Inventory Matrix (MJ Core + All 22 `bizapps-*` Repos)

A complete audit of MJ Core (`__mj`) and all 22 `bizapps-*` repositories in the workspace establishes every polymorphic `(EntityID, RecordID)` link, tree/DAG hierarchy, team/ownership rule, and current authorization mechanism:

| Repository / Scope | Polymorphic `(EntityID, RecordID)` Links | Hierarchies / Teams / Ownership / Scoping | Current Authorization & RLS Status |
|---|---|---|---|
| **MJ Core (`__mj`)** | 50+ tables in [`.polymorphic-fk-entity-fields.json`](../metadata/entities/.polymorphic-fk-entity-fields.json): `AccessControlRule`, `Conversation` (`LinkedEntityID`/`LinkedRecordID`), `Comment` (IS-A `Conversation`, `V202611101900`), `FieldSuggestion` (IS-A `Comment`), `Artifact` (`DelegateEntityID`/`DelegateRecordID`), `RecordArtifact` (`EntityID`/`RecordID`, `V202611261235`), `FileEntityRecordLink` (`EntityID`/`RecordID`), `Transcript` & `NotetakerSession` (`HostEntityID`/`HostRecordID`, `V202612040600`), `WorkActivity` (`SourceEntityID`), `User` (`LinkedEntityID`/`LinkedEntityRecordID`), `TaggedItem`, `RecordLink`, `GraphEdge`. | `Employee.SupervisorID`, `Employee.CompanyID` (`B202607091514:3139-3154`), `User.EmployeeID` (`:6319-6338`), `UserRole`, `Entity.ParentID` (IS-A), `Collection.ParentID`, `Project.ParentID`, `FileCategory.ParentID`, `AuthorizationRole` → `vwUserHeldAuthorizations WITH SCHEMABINDING` (`V202612022136`). | 26 entities in `SENSITIVE_RLS_ENTITY_NAMES` have `Native` SQL RLS; `AccessControlRule` & `ResourcePermission` (`UI: Own or Shared Projects`) & `ArtifactPermission` are fragmented; anchored `Conversation`/`Comment` and `Artifact` cross-entity links rely on JS `PostRunView` hooks (`2k/10k` cap) & `BaseArtifactPermissionDelegate`. |
| **`bizapps-common`** | `ActivityLink` (`EntityID`, `RecordID`, `Role`, external `IdentityKind`/`IdentityValue`, `V202608171935`), `AddressLink` (`EntityID`, `RecordID`). | `Person.SupervisorPersonID` → recursive non-schemabound `vwPersonReportingChain` + `SyncEmployeesToPeople` (`V202611211215`), `Person.LinkedUserID`, `Organization.ParentID` + `LinkedCompanyID` (`V202611201420`), `Relationship` (`'Reports To'`), `Activity.ParentActivityID`, `Activity.Visibility` (`'Internal' \| 'Private'`) + `LoggedByUserID`. | Structural sync SP `SyncEmployeesToPeople`; `PersonEntity` cycle check; **0 SQL RLS filters** (`Activity` and `ActivityLink` completely unprotected in SQL); `vwPersonReportingChain` forces `View` classification in downstream apps. |
| **`bizapps-sales`** | `Artifact` (`DelegateEntityID = Deals`) via `DealArtifactPermissionDelegate`; upstream `ActivityLink`, `Comment`, `FileEntityRecordLink`, `RecordArtifact`, `TaskLink`, `MeetingLink` attach to `Deal` / `SalesAccount`. | `Deal` (`CompanyID`, `OwnerEmployeeID`, `AccountID`), `SalesAccount` (IS-A `Organization`, `OwnerEmployeeID`), `SalesContact` (`OwnerEmployeeID`), `DealTeamMember` (`EmployeeID` XOR `PersonID`, `DealRole.IsOwnerRole`, `IsActive`, `V202608042101`), `PipelineCompany`, `DealDigestRecipient`. | JS `DealArtifactPermissionDelegate` (`BaseArtifactPermissionDelegate` via `RunView`); **0 SQL RLS filters** on `Deal`, `SalesAccount`, `SalesContact`, `DealTeamMember`, or `ForecastSnapshot`. |
| **`bizapps-collaboration`** | `SpaceAnchor` (`EntityID`, `RecordID`), `SpaceItem` (`SpaceID`, `EntityID`, `RecordID`, `Band='Team'\|'Shared'`, mixes `'ID\|<uuid>'` prefix & raw UUID), `SpaceGrant` (`TargetEntityID`/`RecordID`), `SpaceMemberPin`, `SpaceAgentSourceReceipt`, `SpaceNoticeEvent`. | `Space` (`ParentID`, `OwnerID`, `InheritsMembership`, `AllowParentAssignees`), `SpaceMember` (`UserID`, `PersonID?`, `SpaceRoleTypeID.CanSeeTeamBand/CanInvite/CanContribute/IsOwnerRole`, `Status`), `SpaceNote` (`Band`, `Visibility='Space'\|'Private'`), `SpaceChat` (`ConversationID`, `Kind`, `OwnerUserID`). | **72 RLS filters** + **23 `.ui-role-permissions.json`** (overwriting 8 Core entities with `* In Reach Or Outside Collaboration`) + **72 `Space Participant` permissions** spanning Core/Common/Tasks; **6 TVFs** (`fnCollaborationAccess`, `fnCollaborationTasks`, `fnCollaborationMeetingAccess`, etc.) → all **`View`**. JS `CollaborationSpacePermissionProvider`. |
| **`bizapps-tasks`** | `TaskLink` (`EntityID`, `RecordID`), `TaskAssignment` (`AssigneeEntityID`, `AssigneeRecordID`), `MeetingLink` (`MeetingID`/`SeriesID`, `EntityID`, `RecordID`), `TimesheetLink`, `TaskTimeEntryLink`, `TimeApprover` (`ScopeEntityID`/`RecordID`), `TimesheetSchedule` (`ScopeEntityID`/`RecordID`). | `Task` (`ParentID`, `RootParentID`, `OrganizationID`, `CreatedByPersonID`, `Visibility='Private'\|'Team'\|'Organization'\|'Standard'`), `Meeting` (`OrganizerPersonID`, `Visibility='Private'\|'Standard'`), `MeetingAttendee` (`PersonID`, `UserID`), `WorkReport` (`PersonID`, `Status`), `TaskCategory.ParentID`, `TaskComment.ParentID`, `MeetingAgendaItem.ParentID`. | **14 RLS filters** (`352 KB` + `9 KB` work reports) across 24 UI perms: inline 4-way `User ↔ Person` + `vwPersonReportingChain` → all **`View`**; `Tasks: Visible Meetings` hardcodes `Tasks` entity for `MeetingLink`; JS `MeetingArtifactPermissionDelegate`, `WorkReportAuthority`, `ApprovalTaskAuthority`. |
| **`bizapps-planning`** | `PlanningAlert` (`TargetRecordID`). | `Plan` (`OrganizationID`, `OwnerPersonID`), `PriorityTask` (IS-A `Task`, `ScopeLevel`, `ExecutiveSponsorPersonID`, `OwnerSeatID`), `OrgSeat` (`ParentSeatID`) + `OrgSeatAssignment` (`PersonID`), `PlanningPeriod` (`ParentID`), `CriticalNumber` (`Visibility`, `OrganizationID`, `OwnerPersonID`, `OwnerSeatID`), `Huddle` / `HuddleParticipant`. | **38 RLS filters** (`787 KB` JSON in `.planning-rls-filters.json`) across 24 UI perms: duplicates `vwPersonReportingChain` + `Organization` + `TaskAssignment` + admin role lists → all **`View`**. |
| **`bizapps-committees`** | Upstream `Collaboration.Space` anchors + `ArtifactType.ExtendedEntityID` + `Artifact` (`CommitteeID`, `MeetingID`, `AgendaItemID`, `TaskID`) + `Comment` (`CommitteeID`, `MeetingID`, `TaskID`, `ArtifactID`). | `Committee` (`ParentCommitteeID`, `OrganizationID`, `IsPublic`), `Membership` (`PersonID`, `TermID`, `RoleID`), `AgendaItem` (`ParentAgendaItemID`), `Comment` (`ParentCommentID`). | **8 RLS filters** across 16 perms (`UI` & `Space Participant`), calling Collaboration's `fnCollaborationAccess` (`Collaboration: Data Reach - Committees: *`) → all **`View`**; JS `committee-permission-helper.ts`. |
| **`bizapps-community`** | `ForumPost` (`LinkedEntityID`, `LinkedRecordID`, `V202611060001`). | `Forum` (`ParentForumID`, `VisibilityBand`, `InheritsSpaceMembers`), `ForumMember` (`UserID`), `ForumPost` (`ParentPostID`, `VisibilityBand='Shared'\|'Team'`, `AuthorUserID`/`PersonID`), `ForumTopicTag` (`ParentTagID`). | **3 RLS filters** across 17 `Space Participant` perms calling `fnCommunityForumAccess('{{UserID}}')` → **`View`** due to custom TVF. |
| **`bizapps-caliber`** | Typed `SubjectEntityID` (+ `SubjectRecordID`) across **8 tables**: `Engagement`, `AssessmentSession`, `AssessmentOutcome`, `IntakeSubmission`, `InviteScope`, `EntityBindingRecord`, `Note`, `Step` (`V202609301810`). | `CompanyID` across domain tables; `Engagement` (`ParentEngagementID`, `RootID`); `Step`/`Protocol`/`Rubric` (`BasedOnID`). | **58 RLS role bindings** (`CaliberCompanyUser`: 48 `CompanyID`-scoped; `Caliber Operator`: 7 session/scope-scoped; `Caliber Widget Visitor`: 3) + `Caliber Interviewer` on `MJ: Magic Link Invites`. |
| **`bizapps-forms`** | `FormEntityBindingRecord` (`TargetEntityID`, `TargetRecordID`). | `FormCategory.ParentID`, `Form` (`PublishApproverRoleID`, `SourceFormID`), `FormDistribution.PublicLinkToken`, `FormDistributionRecipient.PersonID`. | **3 RLS filters** on `Form Respondent` role + client/runtime question `visibility.ts`. |
| **`bizapps-voting`** | `ElectionAnchor` (polymorphic/external election context). | `EligibleVoter`, `ElectionCertifier`, `SecrecyMode` (`'Open'`), `RollFrozenAt`, `Status='Certified'`. | **8 RLS filters** in `.voting-row-level-security-filters.json` for `UI` role (freeze/open/certified state gating). |
| **`bizapps-ats`** | Cross-app links (`Applicant.ID = Person.ID`, `Job.ProtocolID`, `Application.EngagementID` / `IntakeSubmissionID` → Caliber). | Strict multi-company `CompanyID` (`Job`, `Applicant`, `Application`, `Interviewer`, `JobInterviewRound`, `InterviewStage`); `Job.HiringManagerUserID`, `Interviewer.UserID`, `JobInterviewRound.DefaultInterviewerUserID`, `JobCategory.ParentID`. | Angular `write-permission.ts` guard only; **0 SQL RLS filters**. |
| **`bizapps-contracts`** | `Contract` (`CreatingEntityID`, `CreatingRecordID` linking back to `Deal`/`Order`). | `Contract` (`CompanyID`, `CustomerOrganizationID`, `PrimaryContactPersonID`, `ParentContractID`). | **0 SQL RLS filters**. |
| **`bizapps-orders`** | `OrderLineProgressMeasurement` (`SourceEntityID`/`SourceRecordID`), `OrderLinePriceComponent` (`SourceEntityID`), `DimensionDefault` (`EntityID`). | Multi-company `CompanyID` (`OrderHeader`, `ExternalInvoice`, `SubscriptionFamily`, `ReferralProgram`, `CheckoutWidget`); `OrderLine.ParentOrderLineID`; `ProductCategory.ParentProductCategoryID`; `vwSalesAuthorities`. | Server authority classes (`RefundAuthority.ts` checking `AccountingCompanyProfile.ApprovalCFOUserID` + roles, `ReversalAuthority.ts`); **0 SQL RLS filters**. |
| **`bizapps-accounting`** | `FinanceException` (`SourceEntityID`/`SourceRecordID`, `CompanyID`), `JournalEntry` (`CompanyID`, `LinkedEntityID`/`LinkedRecordID`), `GLAccountLink` (`EntityID`, `RecordID`). | `AccountingCompanyProfile` (`ParentAccountingCompanyID`, `ApprovalCFOUserID`), `GLAccount` (`CompanyID`, `ParentGLAccountID`), `DimensionValue.ParentDimensionValueID`, `TaxJurisdiction.ParentTaxJurisdictionID`, `IntercompanyAccountMatch`. | Angular UI guard `batch-action-permission.ts`; **0 SQL RLS filters**. |
| **`bizapps-fpna`** | `DistributionBatchPayout` (`HolderEntityID`/`HolderRecordID`), `OriginEntityID`. | `DistributionBatch` (`CompanyID`), `AssumptionSet.ParentAssumptionSetID`. | **0 SQL RLS filters**. |
| **`bizapps-issues`** | `Issue` (`AssigneeEntityID`/`RecordID`, `SourceEntityID`/`RecordID`, `AppScope`, `B202606091000`). | `Issue.ReporterPersonID`, `CreatedByPersonID`; `IssueComment.Source` (`'internal' \| 'email' \| 'external'`); `IssueNumberSequence.ScopeCode`. | **0 SQL RLS filters**. |
| **`bizapps-contact-center`** | `CampaignTarget` (`EntityID`, `RecordID`). | `QueueMembership` (`QueueID`, `HumanAgentID`), `HumanAgent` (`UserID`, `PersonID`), `Queue` (`HoldAgentID`, `OverflowQueueID`), `CallerCredential.PersonID`. | **0 SQL RLS filters**. |
| **`bizapps-secure-messaging`** | `MessageFile.ArtifactID` → `MJ: Artifacts` (verified in `artifact-rls.checks.ts`). | `SecureThread.CreatedByUserID`, `SecureMessage.PersonID`, `FileRequest.RequestedByUserID`, `PortalSession`. | Artifact/tenant RLS boundary checks relying on `MJ: Artifacts`. |
| **`bizapps-marketing`** | `ProgramEntityLink.EntityID`, `ProgramTypeEntity.EntityID`. | `AuthorizedUser` (`UserID`, `CompanyID`), `Brand` (`CompanyID`, `OrganizationID`), `EmployeeSocialProfile.EmployeeID`, `Program.ParentProgramID`. | `vwAuthorizedUsers` SQL view; **0 SQL RLS filters**. |
| **`bizapps-referrals`** | — | `PracticeArea.ParentID`, `Jurisdiction.ParentID`, `ProfessionalProfile` (`PersonID`, `OrganizationID`, `UserID`), `ReferralRequest` (`SeekerPersonID`, `AssignedProfessionalID`), `ReferralAssignment.ConflictStatus`. | App-layer `ConflictScreeningService.ts`; **0 SQL RLS filters**. |
| **`bizapps-sonar`** | `Score` & `ScoreHistory` (`AnchorEntityID`, `AnchorRecordID`). | — | **0 SQL RLS filters**. |
| **`bizapps-credentialing`** | — | — | Minimal/empty schema and metadata surface; no polymorphic links or RLS filters present. |

**Structural Synthesis:** Across all 23 repositories, every single requirement reduces to four reusable primitives: (1) **Unified Principal/Identity Bridge**, (2) **Precomputed DAG/Tree Hierarchy Closure**, (3) **Inverted Effective-Access Index with Visibility Tiers + Hierarchy Propagation Flags**, and (4) **Declarative Policy Compilation & OpenApp Lifecycle Cleanup**.

---

## 3. Design Decision Matrix (Models Considered & Trade-Offs)

```mermaid
flowchart LR
    subgraph DomainApps["Downstream & Vertical OpenApps (Write/Maintain Only)"]
        SALES["bizapps-sales\n(Deal, DealTeamMember)"]
        COLLAB["bizapps-collaboration\n(Space, SpaceMember, SpaceItem)"]
        TASKS["bizapps-tasks / planning\n(Task, Meeting, OrgSeat)"]
        COMMON["bizapps-common\n(Person, Organization)"]
        CORE_SHARE["MJ Core ACLs\n(ACR, ResourcePermission,\nArtifactPermission, Employee)"]
    end

    subgraph MJCoreSubstrate["__mj Core Security Substrate (No Downstream Coupling)"]
        PGM[("__mj.PrincipalGroupMember\n(User/Role -> Person/Org/Space/Queue)")]
        RHC[("__mj.RecordHierarchyClosure\n(Materialized DAG <= 32 hops)")]
        RAG[("__mj.RecordAccessGrant\n(Inverted Record ACL + Tiers + Flags)")]
        VIEW["__mj.vwUserEffectivePrincipals\n(WITH SCHEMABINDING / security_invoker)"]
    end

    subgraph UpstreamReaders["Upstream Core & Horizontal Entities (Native / Native RLS)"]
        ACT["bizapps-common: Activity + ActivityLink"]
        CONV["MJ: Conversations / Comments / Details"]
        ART["MJ: Artifacts / RecordArtifacts"]
        FILES["MJ: Files / FileEntityRecordLink"]
        TRANS["MJ: Transcripts / NotetakerSessions"]
        MEET["bizapps-tasks: Meetings / Tasks"]
    end

    SALES -->|"Tier 1 CodeGen Triggers"| RAG
    COMMON -->|"Tier 1 CodeGen Triggers"| PGM
    COMMON -->|"MaintainClosure Triggers"| RHC
    TASKS -->|"Tier 1 Triggers + Closure"| RAG
    COLLAB -->|"Tier 2 Projector +\nClosure Triggers"| PGM
    COLLAB -->|"Tier 2 Projector"| RAG
    CORE_SHARE -->|"Core Triggers"| RAG
    CORE_SHARE -->|"Employee Closure"| RHC

    PGM --> VIEW
    RHC --> VIEW
    RAG -->|"O(1) UUID/Key Seek +\nMaxVisibilityTier +\nInheritUpHierarchy"| UpstreamReaders
    VIEW -->|"Registered in\nDEFAULT_SCHEMA_BOUND_HELPER_VIEWS"| UpstreamReaders
    RAG -->|"O(1) UUID Seek"| SALES
    VIEW -->|"O(1) Seek"| SALES
```

### 3.1 Core Authorization Model Comparison

| Criterion | Model 1: Extend `ResourcePermission` / `AccessControlRule` + JS Delegates | Model 2: Full ReBAC / Zanzibar Tuple Graph (`RelationTuple` + Runtime/SQL Traversal) | **Model 3 (Chosen): Materialized Principal/Hierarchy Closures + Inverted Effective-Access Index** |
|---|---|---|---|
| **SQL Server `WITH SCHEMABINDING` & `SQLParser` Classification** | **Fails (`View` / `Application`):** Self-referential supervisor queries (`SupportsSelfReferenceHelper: false` in `rlsFilterClassifier.ts:262`), `vwPersonReportingChain`, and multi-statement TVFs downgrade all predicates to `View`; TypeScript delegates cannot be schema-bound. | **Fails (`View` / `Application`):** Recursive multi-hop tuple graph traversal inside inline TVFs degrades to `View` or causes per-row full-graph recursive scans. | **Passes `Native / Native` cleanly:** Zero query-time recursion, zero custom TVFs, zero self-references; filters join physical base tables in `__mj` + `__mj.vwUserEffectivePrincipals` (registered in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS`). |
| **PostgreSQL `FORCE RLS`, Rule 2/Rule 3 & Cycles** | **Poor:** Cross-entity subqueries trigger PostgreSQL Rule 3 fail-closed asymmetric intersections ([`NATIVE_RLS_GUIDE.md:308`](../guides/NATIVE_RLS_GUIDE.md)) and mutual `Read` policy cycles requiring `applyCrossEntityCycleHelpers`. | **Poor:** Self-joins on `RelationTuple` trigger recursive helper wrappers (`SECURITY DEFINER`) and PG Rule 3 evaluation conflicts. | **Optimal:** Strictly acyclic dependency DAG: `Domain/Attachment Table -> __mj.RecordAccessGrant -> __mj.vwUserEffectivePrincipals`. **0 policy cycles**, **0 PG Rule 3 mismatches**, **100% SQL Server/PG parity**. |
| **Upstream <-> Downstream OpenApp Decoupling** | **Broken:** Upstream apps (`MJ: Comments`, `MJ: Files`, `Activity`) must either hardcode downstream tables (`Deal`, `Space`), collide on `EntityPermission(UI)`, or fall back to JS `PostRunView` hooks (capped at 2k/10k IDs). | **Decoupled**, but duplicates every relational foreign key and status rule across the workspace into untyped tuple strings. | **100% Inversion of Control:** Downstream OpenApps project grants into `__mj.RecordAccessGrant`; upstream entities only read `__mj` by `(EntityID, RecordUUID/RecordKey)` with **zero knowledge of downstream schemas** and **zero `EntityPermission(UI)` collisions**. |
| **Read & Write Complexity / Cardinality** | Read cost `O(depth * links * 4 identity joins)` per row; JS hooks incur N `RunView` round-trips. | Read cost `O(graph hops)` per row; deep hierarchies amplify plan latency. | Read cost is **O(1) covering B-tree seek** on `(EntityID, RecordUUID)` and `(PrincipalType, PrincipalID)`. Write cost is **O(1) per grant** (no user×record materialization explosion!). |
| **Reuse of Existing MJ Core Subsystems** | Leaves `AccessControlRule` app-only unless rewritten in every filter. | Parallel authorization engine bypassing MJ `UserRole`, `EntityPermission`, and `Employee`. | **Unifies & enforces** `AccessControlRule`, `ResourcePermission`, `ArtifactPermission`, `CollectionPermission`, `UserRole`, and `Employee.SupervisorID` by projecting them natively into `__mj.RecordAccessGrant` & `__mj.RecordHierarchyClosure`. |

### 3.2 Subsidiary Architectural Decisions

| Concern | Rejected Alternative | **Chosen Approach** |
|---|---|---|
| **Projection Mechanism (DB Triggers vs App-Layer Save Hooks)** | Pure TS `BaseEntityServer` save hooks only (missed by raw SQL, bulk migrations, seeds, and `spUpdate*` procs) **OR** pure DB triggers for complex workflow rules (hard to express stateful band/status matrices like `Collaboration` `SpaceTypeStatus`). | **Two-Tier Hybrid:** **Tier 1** (`CodeGenLib`-compiled dual-DB triggers from `EntityAccessPolicy` + `MaintainClosure`) handles all declarative structural rules (`Owner`, `Company`, `TeamJoin`, `ParentInherit`, tree closures, core `ACR`/`ResourcePermission`/`ArtifactPermission`) atomically inside the DB transaction; **Tier 2** (`RecordAccessEngine` / `IRecordAccessProjector`) handles stateful workflow/band rules (`Collaboration` `SpaceTypeStatus`, `Voting` freeze/secrecy) inside the app's transaction. |
| **Catalog / Unprotected Target Coexistence** | `bizapps-collaboration`'s `"Outside Collaboration"` `NOT IN (...)` exclusion filter (fragile, collides if two apps register filters, requires updating upstream filters whenever a new app installs). | **Opt-In Registry Bit (`Entity.HasRecordAccessRLS BIT NOT NULL DEFAULT 0`):** Record-scoped targets (`HasRecordAccessRLS = 1`) fail closed unless matched in `RecordAccessGrant`; catalog targets (`HasRecordAccessRLS = 0`, e.g., `Product`, `Currency`) remain governed solely by entity-level `EntityPermission`. |
| **Legacy `'ID\|<uuid>'` Key Prefix Handling** | Query-time string parsing (`SUBSTRING(RecordID, CASE WHEN RecordID LIKE 'ID\|%' THEN 4 ELSE 1 END, 450)` + `TRY_CONVERT(UNIQUEIDENTIFIER, ...)`), forcing index scans. | **Write-Time Normalization (`RecordUUID` + `RecordKey`):** Strip `ID\|` prefix and lowercase/trim at projection time, populating `RecordUUID` (`UNIQUEIDENTIFIER`) for single-UUID keys alongside normalized `RecordKey` (`NVARCHAR(450)`), yielding pure fixed-width UUID seeks. |

---

## 4. Core Schema & Storage-Engine Contract (Dual SQL Server + PostgreSQL)

### 4.0 Mandatory DDL Hygiene & CodeGen Ownership Rules

Every table added to `__mj` in this framework **MUST** adhere strictly to [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) and [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md):

1. **Zero hand-authored `__mj_*` system columns:** Hand-written `CREATE TABLE` DDL **MUST NOT** declare `__mj_CreatedAt`, `__mj_UpdatedAt`, `__mj_CreatedByUserID`, or `__mj_UpdatedByUserID`. CodeGen injects and owns timestamp columns (and optional `TrackUserAuditColumns` if enabled) plus update triggers and CRUD stored procedures (`spCreate*`, `spUpdate*`, `spDelete*`).
2. **Zero hand-authored single-column FK indexes:** CodeGen owns `IDX_AUTO_MJ_FKEY_<table>_<col>`. Only multi-column, filtered, or `INCLUDE` covering indexes are authored in migrations.
3. **Explicit collation on all string columns:** Every `NVARCHAR` / `VARCHAR` / `NCHAR` / `CHAR` column MUST declare `COLLATE SQL_Latin1_General_CP1_CI_AS`.
4. **Simple `CHECK` constraints:** Never write `OR Col IS NULL` inside list `CHECK` constraints (`migrations/CLAUDE.md:501-514`) so CodeGen generates clean `EntityFieldValue` rows and TypeScript union types (`MJRecordAccessGrantEntity['SourceKind']`, etc.).
5. **Schema placeholder & extended properties:** Always use `${flyway:defaultSchema}` and supply `sp_addextendedproperty` for every new table and non-PK/non-FK column.
6. **SQL Server 1,700-byte B-tree key ceiling:** Nonclustered index key columns (excluding `INCLUDE`) MUST stay strictly `<= 1,700` bytes across worst-case max column widths on SQL Server (and `<= 2,704` bytes on PostgreSQL B-tree).
7. **Dual PostgreSQL Parity:** Every migration under `migrations/v6/` MUST ship its deterministic `pg-migrate-v2` counterpart (`mj migrate convert --split --bake-codegen` + fresh PG apply & parity proof) under `migrations-pg/v6/`.
8. **Entity Delete FK Policy:** Every FK into `__mj.Entity(ID)` MUST be registered in [`entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json) and handled in `spDeleteEntityWithCoreDependencies` on both SQL Server and PostgreSQL.

---

### 4.1 `__mj.PrincipalGroupMember` (Unified Principal & Identity Bridge)

Eliminates the duplicated 4-way `User ↔ Person ↔ Employee ↔ Company` and membership joins across BizApps.

```sql
CREATE TABLE [${flyway:defaultSchema}].[PrincipalGroupMember] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_PrincipalGroupMember_ID] DEFAULT (NEWSEQUENTIALID()),
    [PrincipalType]              NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalID]                UNIQUEIDENTIFIER NOT NULL,
    [PrincipalHierarchyEntityID] UNIQUEIDENTIFIER NULL,
    [PrincipalHierarchyScope]    NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [MemberType]                 NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [MemberID]                   UNIQUEIDENTIFIER NOT NULL,
    [TierLevel]                  TINYINT NOT NULL CONSTRAINT [DF_PrincipalGroupMember_TierLevel] DEFAULT (1),
    [SourceEntityID]             UNIQUEIDENTIFIER NULL,
    [SourceRecordKey]            NVARCHAR(250) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                   BIT NOT NULL CONSTRAINT [DF_PrincipalGroupMember_IsActive] DEFAULT (1),
    [ExpiresAt]                  DATETIMEOFFSET(7) NULL,
    CONSTRAINT [PK_PrincipalGroupMember] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_PrincipalGroupMember_PrincipalHierarchyEntity] FOREIGN KEY ([PrincipalHierarchyEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_PrincipalGroupMember_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_PrincipalGroupMember_PrincipalType]
        CHECK ([PrincipalType] IN (N'Company', N'Organization', N'Person', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Collection', N'Custom')),
    CONSTRAINT [CK_PrincipalGroupMember_PrincipalHierarchyScope]
        CHECK ([PrincipalHierarchyScope] IN (N'Default', N'Membership', N'Reporting', N'Containment')),
    CONSTRAINT [CK_PrincipalGroupMember_MemberType]
        CHECK ([MemberType] IN (N'User', N'Role')),
    CONSTRAINT [CK_PrincipalGroupMember_TierLevel]
        CHECK ([TierLevel] IN (0, 1, 2, 3))
);
GO

-- Primary read seek used by vwUserEffectivePrincipals (57-byte key width)
CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Member_Active]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([MemberType], [MemberID], [IsActive])
    INCLUDE ([PrincipalType], [PrincipalID], [PrincipalHierarchyEntityID], [PrincipalHierarchyScope], [TierLevel], [ExpiresAt]);
GO

-- Provenance uniqueness & cleanup seeks (<= 688 bytes key width < 1,700B limit)
CREATE UNIQUE NONCLUSTERED INDEX [UX_PrincipalGroupMember_WithSource]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceEntityID], [SourceRecordKey], [PrincipalType], [PrincipalID], [MemberType], [MemberID])
    WHERE [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_PrincipalGroupMember_Direct]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([PrincipalType], [PrincipalID], [MemberType], [MemberID])
    WHERE [SourceEntityID] IS NULL;
GO

CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Source]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceEntityID], [SourceRecordKey])
    WHERE [SourceEntityID] IS NOT NULL;
GO
```

**Design Note on `MemberType` (`'User' | 'Role'`):** Restricting `MemberType` to direct runtime identity holders (`User` or `Role`) guarantees that `vwUserEffectivePrincipals` resolves every principal membership in **exactly one join** (`UserRole` → `PrincipalGroupMember`) plus **at most one flat lookup** into `RecordHierarchyClosure` — zero transitive multi-hop `Member → Member` chains at query time. Domain links like `Person ↔ Organization` resolve to `User` (via `Person.LinkedUserID`) or `Role` at projection time.

---

### 4.2 `__mj.RecordHierarchyClosure` (Materialized Cycle-Safe DAG/Tree Closure)

Replaces recursive `vwPersonReportingChain`, `fnCollaborationAccess`, `Employee.SupervisorID` walks, `Organization.ParentID`, `Committee.ParentCommitteeID`, `Task.ParentID`, `OrgSeat.ParentSeatID`, and `Collection.ParentID`.

```sql
CREATE TABLE [${flyway:defaultSchema}].[RecordHierarchyClosure] (
    [ID]               UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_RecordHierarchyClosure_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]         UNIQUEIDENTIFIER NOT NULL,
    [AncestorUUID]     UNIQUEIDENTIFIER NULL,
    [DescendantUUID]   UNIQUEIDENTIFIER NULL,
    [AncestorKey]      NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DescendantKey]    NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Depth]            INT NOT NULL,
    [InheritanceScope] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordHierarchyClosure_InheritanceScope] DEFAULT (N'Default'),
    CONSTRAINT [PK_RecordHierarchyClosure] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_RecordHierarchyClosure_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordHierarchyClosure_Depth]
        CHECK ([Depth] >= 0 AND [Depth] <= 32),
    CONSTRAINT [CK_RecordHierarchyClosure_InheritanceScope]
        CHECK ([InheritanceScope] IN (N'Default', N'Membership', N'Reporting', N'Containment'))
);
GO

-- Key width = 16 + 700 + 700 + 60 = 1,476 bytes (safely below SQL Server's 1,700-byte index key ceiling)
CREATE UNIQUE NONCLUSTERED INDEX [UQ_RecordHierarchyClosure_Edge]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [AncestorKey], [DescendantKey], [InheritanceScope]);
GO

-- Pure fixed-width 52-byte covering index for downward reach (Ancestor -> Descendants)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_AncestorUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [AncestorUUID], [Depth])
    INCLUDE ([DescendantUUID], [DescendantKey])
    WHERE [AncestorUUID] IS NOT NULL;
GO

-- Pure fixed-width 52-byte covering index for upward subtree / reparent deletes (Descendant -> Ancestors)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_DescendantUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [DescendantUUID], [Depth])
    INCLUDE ([AncestorUUID], [AncestorKey])
    WHERE [DescendantUUID] IS NOT NULL;
GO
```

**Why `InheritanceScope` + `Depth = 0` Matter:**
- Every tracked node in an enabled entity ALWAYS owns a self-row `(EntityID, X, X, 0, scope)`.
- Conditional edges (such as `Space.InheritsMembership = 0` in `bizapps-collaboration`) hold their own `Depth = 0` row (`Membership`) while suppressing ancestor edges (`Depth > 0`) whenever `InheritsMembership = 0`. Toggling `InheritsMembership` between `0` and `1` updates only that node's subtree closure rows atomically.

---

### 4.3 `__mj.RecordAccessGrant` (Inverted Cross-Entity Record ACL Projection)

Single source of truth read by both downstream domain RLS policies (`Deal`, `Task`, `Space`, `Job`) and upstream decoupled polymorphic entities (`Activity`, `Conversation`, `Comment`, `File`, `Artifact`, `RecordArtifact`, `Transcript`, `NotetakerSession`).

```sql
CREATE TABLE [${flyway:defaultSchema}].[RecordAccessGrant] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_RecordAccessGrant_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]            UNIQUEIDENTIFIER NOT NULL,
    [RecordUUID]          UNIQUEIDENTIFIER NULL,
    [RecordKey]           NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalType]       NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalID]         UNIQUEIDENTIFIER NULL,
    [CanRead]             BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanRead] DEFAULT (1),
    [CanUpdate]           BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanUpdate] DEFAULT (0),
    [CanDelete]           BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanDelete] DEFAULT (0),
    [CanShare]            BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanShare] DEFAULT (0),
    [MaxVisibilityTier]   TINYINT NOT NULL CONSTRAINT [DF_RecordAccessGrant_MaxVisibilityTier] DEFAULT (1),
    [InheritUpHierarchy]  BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_InheritUpHierarchy] DEFAULT (0),
    [PropagatesToLinked]  BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_PropagatesToLinked] DEFAULT (1),
    [SourceKind]          NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceEntityID]      UNIQUEIDENTIFIER NULL,
    [SourceRecordKey]     NVARCHAR(250) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ExpiresAt]           DATETIMEOFFSET(7) NULL,
    CONSTRAINT [PK_RecordAccessGrant] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_RecordAccessGrant_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_RecordAccessGrant_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordAccessGrant_PrincipalType]
        CHECK ([PrincipalType] IN (N'User', N'Role', N'Employee', N'Person', N'Company', N'Organization', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Everyone', N'Public')),
    CONSTRAINT [CK_RecordAccessGrant_PublicPrincipal]
        CHECK (([PrincipalType] IN (N'Everyone', N'Public') AND [PrincipalID] IS NULL) OR ([PrincipalType] NOT IN (N'Everyone', N'Public') AND [PrincipalID] IS NOT NULL)),
    CONSTRAINT [CK_RecordAccessGrant_MaxVisibilityTier]
        CHECK ([MaxVisibilityTier] IN (0, 1, 2, 3)),
    CONSTRAINT [CK_RecordAccessGrant_SourceKind]
        CHECK ([SourceKind] IN (N'Owner', N'Team', N'Company', N'Organization', N'Visibility', N'ParentInherit', N'AccessControlRule', N'ResourcePermission', N'ArtifactPermission', N'CollectionPermission', N'SpaceItem', N'Delegate', N'Projector'))
);
GO

-- 1. Primary Point / Polymorphic Attachment Seek (35-byte B-tree key!)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_TargetUUID_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordUUID], [CanRead], [MaxVisibilityTier], [PropagatesToLinked])
    INCLUDE ([PrincipalType], [PrincipalID], [InheritUpHierarchy], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt])
    WHERE [RecordUUID] IS NOT NULL;
GO

-- 2. Composite / Non-UUID Primary Key Fallback Seek (717-byte key < 1,700B limit)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_TargetKey_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [CanRead], [MaxVisibilityTier], [PropagatesToLinked])
    INCLUDE ([PrincipalType], [PrincipalID], [InheritUpHierarchy], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt]);
GO

-- 3. Principal-First Feed / List Seek (118-byte key)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_Principal_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([PrincipalType], [PrincipalID], [EntityID], [CanRead])
    INCLUDE ([RecordUUID], [RecordKey], [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked], [CanUpdate], [ExpiresAt]);
GO

-- 4. Trigger & Uninstall Cleanup Seek (516-byte key)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_Source]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([SourceEntityID], [SourceRecordKey])
    WHERE [SourceEntityID] IS NOT NULL;
GO

-- 5. Provenance Uniqueness (max key width = 16+700+100+16+60+16+500 = 1,408 bytes < 1,700B limit)
CREATE UNIQUE NONCLUSTERED INDEX [UX_RecordAccessGrant_Provenance_Principal]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [PrincipalType], [PrincipalID], [SourceKind], [SourceEntityID], [SourceRecordKey])
    WHERE [PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_RecordAccessGrant_Provenance_Broadcast]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [PrincipalType], [SourceKind], [SourceEntityID], [SourceRecordKey])
    WHERE [PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO
```

**B-Tree Key Width & Oversized Natural Key Bound:** Single-UUID `RecordKey` / `SourceRecordKey` values are 36 chars (`72` bytes), and two-part composite keys remain well under 250 chars; keeping `RecordKey NVARCHAR(350)` (`700` bytes) and `SourceRecordKey NVARCHAR(250)` (`500` bytes) ensures `UX_RecordAccessGrant_Provenance_Principal` has a worst-case key width of `1,408` bytes — safely below SQL Server's `1,700`-byte nonclustered index key limit and PostgreSQL's `2,704`-byte B-tree tuple ceiling. For any future entity with a composite natural key exceeding 350 characters, the projection normalizer maps it deterministically to a `'sha256:' + hex` surrogate key.

---

### 4.4 `__mj.EntityAccessPolicy`, `__mj.Entity.HasRecordAccessRLS` & `IEntityFieldHierarchyConfig`

#### 1. Declarative Opt-In Registry on `__mj.Entity`
```sql
ALTER TABLE [${flyway:defaultSchema}].[Entity]
    ADD [HasRecordAccessRLS] BIT NOT NULL
        CONSTRAINT [DF_Entity_HasRecordAccessRLS] DEFAULT ((0));
GO
```
- **Invariant:** `HasRecordAccessRLS = 1` indicates that records of this entity are governed by `__mj.RecordAccessGrant` (via declarative `EntityAccessPolicy`, Tier-2 `IRecordAccessProjector`, or Core ACL sync). `HasRecordAccessRLS = 0` indicates an open/catalog entity governed solely by table-level `EntityPermission`. CodeGen / `mj rls reconcile` verifies that any entity with active `EntityAccessPolicy` rows has `HasRecordAccessRLS = 1`.

#### 2. `__mj.EntityAccessPolicy`
```sql
CREATE TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] (
    [ID]                       UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_EntityAccessPolicy_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]                 UNIQUEIDENTIFIER NOT NULL,
    [Name]                     NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]              NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PolicyKind]               NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceEntityID]           UNIQUEIDENTIFIER NULL,
    [TargetRecordField]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_EntityAccessPolicy_TargetRecordField] DEFAULT (N'ID'),
    [PrincipalSourceType]      NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PrincipalIDField]         NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [VisibilityField]          NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [VisibilityTierMapJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DefaultMaxVisibilityTier] TINYINT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_DefaultTier] DEFAULT (1),
    [InheritUpHierarchy]       BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_InheritUp] DEFAULT (0),
    [PropagatesToLinked]       BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_Propagates] DEFAULT (1),
    [CanRead]                  BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanRead] DEFAULT (1),
    [CanUpdate]                BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanUpdate] DEFAULT (0),
    [CanDelete]                BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanDelete] DEFAULT (0),
    [CanShare]                 BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanShare] DEFAULT (0),
    [ParentEntityField]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConditionSQL]             NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                 BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_IsActive] DEFAULT (1),
    [Sequence]                 INT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_Sequence] DEFAULT (0),
    CONSTRAINT [PK_EntityAccessPolicy] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_EntityAccessPolicy_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_EntityAccessPolicy_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [UQ_EntityAccessPolicy_Entity_Name] UNIQUE ([EntityID], [Name]),
    CONSTRAINT [CK_EntityAccessPolicy_PolicyKind]
        CHECK ([PolicyKind] IN (N'Owner', N'Company', N'Organization', N'TeamJoin', N'ParentInherit', N'CustomProjector')),
    CONSTRAINT [CK_EntityAccessPolicy_PrincipalSourceType]
        CHECK ([PrincipalSourceType] IN (N'User', N'Role', N'Employee', N'Person', N'Company', N'Organization', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Public')),
    CONSTRAINT [CK_EntityAccessPolicy_DefaultTier]
        CHECK ([DefaultMaxVisibilityTier] IN (0, 1, 2, 3))
);
GO
```

#### 3. Extending [`IEntityFieldHierarchyConfig`](../metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts#L24-L34)
```typescript
export interface IEntityFieldHierarchyConfig {
    IsHierarchy?: boolean;
    MaxDepth?: number;
    /** When true, CodeGen / mj rls reconcile generates dual-DB cycle-safe triggers maintaining __mj.RecordHierarchyClosure. */
    MaintainClosure?: boolean;
    /** Optional BIT column on the entity (e.g. 'InheritsMembership') gating ancestor edge propagation. */
    ClosureInheritanceColumn?: string;
    /** Closure InheritanceScope emitted into RecordHierarchyClosure (defaults to 'Default'). */
    ClosureInheritanceScope?: 'Default' | 'Membership' | 'Reporting' | 'Containment';
    /** Hard closure recursion bound enforced by triggers (1..32, defaults to 32). */
    MaxClosureDepth?: number;
}
```

---

### 4.5 `__mj.vwUserEffectivePrincipals` (Schema-Bound Helper View)

#### SQL Server Definition (`WITH SCHEMABINDING`)
```sql
CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwUserEffectivePrincipals]
WITH SCHEMABINDING
AS
-- 1. Direct User Identity (Tier 0, Direct)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    u.[ID]                          AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u

UNION ALL

-- 2. Direct Assigned Roles (Tier 1, Direct)
SELECT
    ur.[UserID]                     AS [UserID],
    CAST(N'Role' AS NVARCHAR(50))   AS [PrincipalType],
    ur.[RoleID]                     AS [PrincipalID],
    CAST(1 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[UserRole] AS ur

UNION ALL

-- 3. Employee + Reporting-Chain Subordinates (Depth 0 -> ViaHierarchy=0; Depth > 0 -> ViaHierarchy=1; Tier 0 so Manager sees Private subordinate grants when InheritUpHierarchy=1)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'Employee' AS NVARCHAR(50)) AS [PrincipalType],
    rhc.[DescendantUUID]            AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(CASE WHEN rhc.[Depth] > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[Entity] AS ent
    ON ent.[Name] = N'MJ: Employees'
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = ent.[ID]
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
WHERE u.[EmployeeID] IS NOT NULL
  AND rhc.[DescendantUUID] IS NOT NULL

UNION ALL

-- 4. Subordinate User Identities via Employee Reporting Chain (enables UserID-owned entities like Activity.LoggedByUserID to inherit up org chart!)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    subU.[ID]                       AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(1 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[Entity] AS ent
    ON ent.[Name] = N'MJ: Employees'
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = ent.[ID]
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
   AND rhc.[Depth] > 0
INNER JOIN [${flyway:defaultSchema}].[User] AS subU
    ON subU.[EmployeeID] = rhc.[DescendantUUID]
WHERE u.[EmployeeID] IS NOT NULL

UNION ALL

-- 5. Active Employee Company Boundary (Tier 1, Direct)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'Company' AS NVARCHAR(50)) AS [PrincipalType],
    e.[CompanyID]                   AS [PrincipalID],
    CAST(1 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[Employee] AS e
    ON e.[ID] = u.[EmployeeID]
WHERE u.[EmployeeID] IS NOT NULL
  AND e.[Active] = 1

UNION ALL

-- 6. Unified User Group / Org / Space / Committee / Person Memberships (+ optional 1-hop flat closure expansion)
SELECT
    pgm.[MemberID]                  AS [UserID],
    pgm.[PrincipalType]             AS [PrincipalType],
    COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
    pgm.[TierLevel]                 AS [MaxVisibilityTier],
    CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
   AND rhc.[AncestorUUID] = pgm.[PrincipalID]
WHERE pgm.[MemberType] = N'User'
  AND pgm.[IsActive] = 1
  AND (pgm.[ExpiresAt] IS NULL OR pgm.[ExpiresAt] > GETUTCDATE())

UNION ALL

-- 7. Role-Based Group / Org / Space / Queue Memberships (+ optional 1-hop flat closure expansion)
SELECT
    ur.[UserID]                     AS [UserID],
    pgm.[PrincipalType]             AS [PrincipalType],
    COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
    pgm.[TierLevel]                 AS [MaxVisibilityTier],
    CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[UserRole] AS ur
INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
    ON pgm.[MemberType] = N'Role'
   AND pgm.[MemberID] = ur.[RoleID]
   AND pgm.[IsActive] = 1
   AND (pgm.[ExpiresAt] IS NULL OR pgm.[ExpiresAt] > GETUTCDATE())
LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
   AND rhc.[AncestorUUID] = pgm.[PrincipalID]

UNION ALL

-- 8. Subordinate User Identities via Person Reporting Chain (covers non-Employee Users linked via bizapps-common Person.SupervisorPersonID)
SELECT
    mgrPgm.[MemberID]               AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    subPgm.[MemberID]               AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(1 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS mgrPgm
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON mgrPgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = mgrPgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = mgrPgm.[PrincipalID]
   AND rhc.[Depth] > 0
INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS subPgm
    ON subPgm.[PrincipalType] = mgrPgm.[PrincipalType]
   AND subPgm.[PrincipalID] = rhc.[DescendantUUID]
   AND subPgm.[MemberType] = N'User'
   AND subPgm.[IsActive] = 1
WHERE mgrPgm.[PrincipalType] = N'Person'
  AND mgrPgm.[MemberType] = N'User'
  AND mgrPgm.[IsActive] = 1;
GO
```

#### PostgreSQL Definition (`security_invoker = true, security_barrier = true`)
PostgreSQL deploys the exact same 8-branch `UNION ALL` projection using `"..."` identifiers, `NOW()`, `SMALLINT`, `BOOLEAN`, and:
```sql
ALTER VIEW "__mj"."vwUserEffectivePrincipals"
    SET (security_invoker = true, security_barrier = true);
```
And both `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` and `BuildRLSFilterCatalogFromMetadata` ([`GenericDatabaseProvider/src/rlsEnforcementDriver.ts:42-44,798-804`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L42-L44)) register `vwUserEffectivePrincipals` with full `ColumnTypes`:
```typescript
export const DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS: Readonly<Record<string, Readonly<Record<string, RLSFilterColumnValueKind>>>> = Object.freeze({
    vwuserheldauthorizations: { userid: 'uuid', authorizationid: 'uuid' },
    vwusereffectiveprincipals: {
        userid: 'uuid',
        principaltype: 'text',
        principalid: 'uuid',
        maxvisibilitytier: 'numeric',
        viahierarchy: 'boolean',
    },
});
```

> **Scope Isolation:** `PrincipalHierarchyScope` explicitly binds `Person` memberships to `'Reporting'`, `Space`/`Committee`/`Organization` memberships to `'Membership'`, and `OrgSeat` memberships to `'Default'`, preventing unintended cross-scope expansion when a single entity participates in multiple closure scopes.

---

### 4.6 Storage-Engine Proofs (SQL Server & PostgreSQL)

#### Proof A — SQL Server `WITH SCHEMABINDING` & `SQLParser` `Native / Native` Classification
1. **Strict 2-part base-table references:** Every `FROM` / `JOIN` target inside `vwUserEffectivePrincipals` is a physical table in `${flyway:defaultSchema}` (`User`, `UserRole`, `Entity`, `Employee`, `PrincipalGroupMember`, `RecordHierarchyClosure`). There are no `SELECT *`, no CTEs requiring schema-binding workarounds, no views, and no external DB/schema links. SQL Server accepts `WITH SCHEMABINDING` natively (and note `GETUTCDATE()` is permitted in unindexed `WITH SCHEMABINDING` views — it only blocks `CREATE UNIQUE CLUSTERED INDEX` on the view itself, which we do not need because every input table carries covering B-tree indexes).
2. **`SQLParser` `ClassifyRowLevelSecurityFilterForPlatform` check:**
   - Every token (`'{{UserID}}'`) compares against `uep.UserID`, which maps to `'uuid'` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, passing `analyzeTokenComparisonContexts` ([`rlsFilterClassifier.ts:1656`](../packages/SQLParser/src/rlsFilterClassifier.ts#L1656)).
   - Every scalar function used (`GETUTCDATE()`, `NOW()`, `LOWER()`) belongs to `RLS_PLATFORM_PROFILES[platform].SafeBuiltinScalarFunctions` ([`rlsFilterClassifier.ts:267-304`](../packages/SQLParser/src/rlsFilterClassifier.ts#L267-L304)).
   - Every referenced object resolves to either an entity base table in `Catalog.Entities` (`__mj.RecordAccessGrant`, `__mj.Entity`, `__mj.EntityPermission`, `__mj.UserRole`, `__mj_BizAppsCommon.ActivityLink`) or a verified schema-bound helper view in `SchemaBoundViews` (`__mj.vwUserEffectivePrincipals`).
   - Result: **Every canonical predicate classifies deterministically as `Native / Native`.**

#### Proof B — PostgreSQL `FORCE ROW LEVEL SECURITY` Rule 2 / Rule 3 & Acyclicity
1. **Strict DAG with Zero Cycles:** In `CompileRLSEntityEnforcementRules`, `applyCrossEntityCycleHelpers` ([`rlsEnforcementDriver.ts:1485-1574`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L1485-L1574)) inspects the `Read`-policy dependency graph across entities.
   - `Domain Table (Deal, Activity, Conversation)` → references `__mj.RecordAccessGrant` + `__mj.vwUserEffectivePrincipals` (`User`, `UserRole`, `Employee`, `Entity`, `PrincipalGroupMember`, `RecordHierarchyClosure`).
   - None of those 7 infrastructure tables hold user-row RLS filters (`EntityPermission`, `UserRole`, `Entity`, `PrincipalGroupMember`, `RecordHierarchyClosure`, and `RecordAccessGrant` carry zero `RowLevelSecurityFilter` rows — identical to MJ Core's existing `EntityPermission`, `UserRole`, `ResourcePermission`, and `AuthorizationRole` security infrastructure tables!).
   - Consequently:
     - **0 mutual RLS cycles** → zero `SECURITY DEFINER` `fn_rls_*_check` wrappers needed for cross-entity links.
     - **0 duplicate policy evaluation** on `RecordAccessGrant` inside outer `EXISTS` joins.
     - **0 PostgreSQL Rule 3 asymmetric fail-closed intersections** ([`NATIVE_RLS_GUIDE.md:308`](../guides/NATIVE_RLS_GUIDE.md)).
2. **Infrastructure Table Exposure Control:** Direct client `RunView` / GraphQL / REST reads against `MJ: Record Access Grants`, `MJ: Principal Group Members`, and `MJ: Record Hierarchy Closures` are blocked for the `UI` role via `EntityPermission.CanRead = 0` (and `ClientClauseScreen.AssertStatementRelationsAllowListed` refuses direct SQL reads to base tables / non-allow-listed objects), while `PermissionEngine` exposes scoped sharing views safely.
3. **PostgreSQL Dependent Views (`pg_depend`):** Enabling RLS on domain tables (`Deal`, `Activity`, `Conversation`, etc.) automatically sets `security_invoker = true, security_barrier = true` on their own base views and all dependent views via `PostgreSQLRLSEnforcementDriver` (`pg_depend` recursive block), and `vwUserEffectivePrincipals` itself carries `security_invoker = true, security_barrier = true`.

#### Proof C — Concurrency, Deadlock Safety, Cycle Guard & Trigger Privilege Model
1. **Least-Privilege Trigger Execution Context:**
   - **SQL Server:** Triggers run `WITH EXECUTE AS N'mj_rls_trigger_exec'` (the existing loginless user in `[mj_rls_bypass]` provisioned in `V202612031300`), granted explicit `SELECT, INSERT, UPDATE, DELETE` ONLY on `__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, and `__mj.RecordAccessGrant` (plus `SELECT` on the source entity base table). End-users invoking `spCreate*`/`spUpdate*`/`spDelete*` stay confined by base-table RLS `BLOCK PREDICATE`s on the entity table while the trigger maintains closures and grants atomically across rows the caller may not read directly!
   - **PostgreSQL:** Trigger functions run `SECURITY DEFINER SET search_path = __mj, pg_temp` owned by `mj_rls_bypass` (matching `trgConversationDetail_AssignSequence_func` in [`V202612031300.pg.sql:88-104`](../migrations-pg/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.pg.sql#L88-L104)).
2. **Deadlock-Free Closure Mutation Locking:**
   - Before modifying `RecordHierarchyClosure` on reparent (`UPDATE` of `ParentID`), the trigger acquires a transaction-scoped advisory lock in deterministic ascending `(EntityID, InheritanceScope)` order:
     - SQL Server: `EXEC sp_getapplock @Resource = @lockKey, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;`
     - PostgreSQL: `PERFORM pg_advisory_xact_lock(hashtext('MJ_RHC'), hashtext(v_entity_id::text));`
3. **Strict Cycle & Depth Guard:**
   - On `INSERT`/`UPDATE` of `(ChildKey, ParentKey)`, triggers reject self-links (`ChildKey = ParentKey`) and ancestor cycles (`EXISTS (SELECT 1 FROM RecordHierarchyClosure WHERE EntityID = E AND AncestorKey = ChildKey AND DescendantKey = ParentKey)`) with an explicit exception (`50001` / `check_violation`), and enforce `Depth <= MaxClosureDepth` (`<= 32`).
4. **No-Op Short-Circuit on Non-Hierarchy Updates:**
   - SQL Server triggers execute `IF NOT UPDATE([ParentCol]) ... RETURN;` so routine field updates incur **zero** closure reads or writes. Set-based `inserted`/`deleted` operations handle multi-row bulk `UPDATE`s cleanly.

#### Proof D — Performance & Cardinality Bounds
- **Zero User × Record Cross-Product:** Adding a new member to a `Company`, `Organization`, `Space`, or `Role`, or hiring/re-assigning a manager in `Employee`/`Person`, inserts/updates **O(1)** rows in `PrincipalGroupMember` or **O(subtree_size)** rows in `RecordHierarchyClosure` — it **NEVER** multiplies across all historical `Deals`, `Activities`, `Files`, `Tasks`, or `Comments`.
- **O(1) Query Seek Footprints:**
  - Point/attachment lookups (`ActivityLink` → `RecordAccessGrant`) seek on `(EntityID, RecordUUID, CanRead, MaxVisibilityTier, PropagatesToLinked)` — a **35-byte** B-tree key.
  - Feed/list queries (`SELECT * FROM vwDeals`) allow the SQL optimizer to choose either target-first `(EntityID, RecordUUID)` or principal-first `(PrincipalType, PrincipalID, EntityID, CanRead)` via `IDX_RecordAccessGrant_Principal_Read`.
- **Key Normalization (Zero Runtime String Parsing):** Write triggers / `RecordAccessEngine` normalize `RecordID` at projection time:
  - Strip `'ID|'` prefix (`BizApps Collaboration` legacy `SpaceItem` compatibility)
  - Trim & lowercase `RecordKey`
  - Parse valid UUIDs into `RecordUUID` (`UNIQUEIDENTIFIER` / `UUID`) so SQL executes native equality `[rag].[RecordUUID] = [al].[RecordUUID]` or `TRY_CONVERT` / direct UUID match with **zero `SUBSTRING`/`REPLACE`/`LOWER(CAST)` table scans**.

---

## 5. Canonical Native RLS Predicates & Visibility Model

### 5.1 Unified Numeric Visibility Tiers (`MaxVisibilityTier`)

Existing BizApps spell visibility differently across repos (`Private|Internal` in `Activity`, `Private|Team|Organization|Standard` in `Task`, `Private|Standard` in `Meeting`, `Team|Shared` in `SpaceItem`/`ForumPost`, `Private|Participants|Shared` in `Transcript`/`NotetakerSession`). Standardizing `RecordAccessGrant` on numeric `MaxVisibilityTier` preserves domain labels in each app's UI while executing one uniform integer inequality (`uep.MaxVisibilityTier <= rag.MaxVisibilityTier`):

| Tier | Canonical Meaning | `vwUserEffectivePrincipals` Holders | Equivalent BizApps Vocabularies |
|---|---|---|---|
| **`0`** | **Private / Owner / Reporting Chain** | Direct `User` (`ViaHierarchy=0`), Direct `Employee`/`Person` (`ViaHierarchy=0`), Reporting-Chain Ancestors (`ViaHierarchy=1`), Owner `SpaceMember` / `PrincipalGroupMember (TierLevel=0)` | `Private` (`Activity`, `Task`, `Meeting`, `SpaceNote`, `Transcript`, `NotetakerSession`) |
| **`1`** | **Internal / Team / Organization** | All Tier `0` + `Role`, `Company`, `Organization`, `DealTeamMember`, `MeetingAttendee`, `TaskAssignment`, `SpaceMember (CanSeeTeamBand=1)`, `Participants` | `Internal` (`Activity`), `Team` (`Task`, `SpaceItem`, `ForumPost`), `Organization` (`Task`), `Participants` (`Transcript`, `NotetakerSession`) |
| **`2`** | **External / Shared / Guest** | All Tier `0–1` + External Partners, `SpaceMember (CanSeeTeamBand=0)`, `Shared` guests, `External` linkees | `Shared` (`SpaceItem`, `ForumPost`, `Transcript`, `NotetakerSession`), `Standard` (`Task`, `Meeting`), `Everyone` |
| **`3`** | **Public / Open** | All Tier `0–2` + `PrincipalType = 'Public'` (anonymous/portal/open records) | `Public`, `Open` (`Voting` open certified elections) |

### 5.2 Reporting-Chain vs. Deal-Peer Matrix Proof (Sponsor Requirement)

Consider Sponsor's canonical scenario:
- **Bob** reports to **Manager M** (`Employee.SupervisorID = M` or `Person.SupervisorPersonID = M`).
- **Bob** and **Peer P** are both active `DealTeamMember`s on `Deal D1` (`Deal` grants `(Employee, Bob, Tier=1, InheritUpHierarchy=1, PropagatesToLinked=1)` and `(Employee, PeerP, Tier=1, InheritUpHierarchy=1, PropagatesToLinked=1)`). **Colleague Q** is in the same company but not on `D1` (`D1` is team-private).
- **Bob** is also `OwnerEmployeeID` on `Deal D2` (private to Bob, `Tier=0, InheritUpHierarchy=1`).
- **Bob** logs:
  - **Activity A1 (`Visibility = 'Private'`)** linked via `ActivityLink` to `Deal D1` → grant `(User/Employee, Bob, Tier=0, InheritUpHierarchy=1, PropagatesToLinked=0)`.
  - **Activity A2 (`Visibility = 'Internal'`)** linked via `ActivityLink` to `Deal D1` → grant `(User/Employee, Bob, Tier=0, InheritUpHierarchy=1)` + `Activity` inherits `D1`'s `PropagatesToLinked=1` grants because `A2.Visibility = 'Internal'`.
  - **Sensitive HR Note N1 (`Visibility = 'Private'`, `InheritUpHierarchy = 0`)** → grant `(User, Bob, Tier=0, InheritUpHierarchy=0)`.

| Actor | `Deal D1` (Bob is `DealTeamMember`) | `Deal D2` (Bob is `OwnerEmployeeID`) | `Activity A1` (`Private`, linked to `D1`) | `Activity A2` (`Internal`, linked to `D1`) | `HR Note N1` (`Private`, `InheritUpHierarchy=0`) |
|---|---|---|---|---|---|
| **Bob** | **ALLOW** (`ViaHierarchy=0`, `0<=1`) | **ALLOW** (`ViaHierarchy=0`, `0<=0`) | **ALLOW** (`ViaHierarchy=0`, `0<=0`) | **ALLOW** (direct + `D1` link) | **ALLOW** (`ViaHierarchy=0`, `0<=0`) |
| **Manager M** | **ALLOW** (`ViaHierarchy=1`, `InheritUp=1`, `0<=1`) | **ALLOW** (`ViaHierarchy=1`, `InheritUp=1`, `0<=0`) | **ALLOW** (`ViaHierarchy=1`, `InheritUp=1`, `0<=0`) | **ALLOW** (via Bob hierarchy + via `D1`) | **DENY** (`InheritUp=0` and `ViaHierarchy=1`) |
| **Deal Peer P** | **ALLOW** (`ViaHierarchy=0`, `0<=1`) | **DENY** (not on `D2`) | **DENY** (`A1.Visibility='Private'` blocks linked propagation!) | **ALLOW** (`A2.Visibility='Internal'` & `D1.PropagatesToLinked=1`) | **DENY** |
| **Colleague Q** | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** |

> **Future Extension Note (Optional Redacted Stub):** If an organization ever wishes Deal Peer P to see a metadata-only stub (*"Bob logged a Private Call on Jan 5"* with `Title`/`Description` redacted) while protecting the contents, that maps cleanly to an optional **Alternate Base View** ([`guides/ALTERNATE_BASE_VIEWS_GUIDE.md`](../guides/ALTERNATE_BASE_VIEWS_GUIDE.md)) or a future `RedactedRead` flag on `RecordAccessGrant` — zero schema redesign required, and cleanly deferred out of Slices 1–7.

---

### 5.3 Canonical Dual-Dialect `Native / Native` Predicate Examples

#### Example A — Downstream Domain Record (`MJ_BizApps_Sales: Deals`)
Instead of 15 KB of inline `User ↔ Person ↔ Employee` + recursive view logic, `Deal`'s Read RLS filter is **11 lines** and classifies **`Native / Native`**:

*SQL Server (`FilterText`):*
```sql
EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
    INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
        ON [uep].[PrincipalType] = [rag].[PrincipalType]
       AND ([uep].[PrincipalID] = [rag].[PrincipalID] OR [rag].[PrincipalType] IN (N'Everyone', N'Public'))
    WHERE [rag].[EntityID] = '<<DealEntityID>>'
      AND [rag].[RecordUUID] = [ID]
      AND [uep].[UserID] = '{{UserID}}'
      AND [rag].[CanRead] = 1
      AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
      AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
      AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
)
```
*PostgreSQL (`PlatformVariants.FilterText.postgresql`):*
```sql
EXISTS (
    SELECT 1
    FROM "__mj"."RecordAccessGrant" AS rag
    INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
        ON uep."PrincipalType" = rag."PrincipalType"
       AND (uep."PrincipalID" = rag."PrincipalID" OR rag."PrincipalType" IN ('Everyone', 'Public'))
    WHERE rag."EntityID" = '<<DealEntityID>>'
      AND rag."RecordUUID" = "ID"
      AND uep."UserID" = '{{UserID}}'
      AND rag."CanRead" = TRUE
      AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
      AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
      AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
)
```

#### Example B — Upstream Decoupled Polymorphic Record (`MJ_BizAppsCommon: Activities` + `ActivityLink`)
`Activity` has **zero references** to `Deal`, `Contract`, `Space`, `Task`, or `Applicant`. It evaluates:
1. Direct / Owner / Reporting-Chain grants on `(ActivityEntityID, [ID])` (covers `Private` & `Internal` activities for author + manager chain + explicit ACR shares), **OR**
2. Linked-record propagation **only when `[Visibility] = N'Internal'`**, checking `ActivityLink` against either `RecordAccessGrant` (`HasRecordAccessRLS = 1`) or `EntityPermission` (`HasRecordAccessRLS = 0`):

*SQL Server (`FilterText`):*
```sql
(
    [LoggedByUserID] = '{{UserID}}'
    OR EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
        INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
            ON [uep].[PrincipalType] = [rag].[PrincipalType]
           AND ([uep].[PrincipalID] = [rag].[PrincipalID] OR [rag].[PrincipalType] IN (N'Everyone', N'Public'))
        WHERE [rag].[EntityID] = '<<ActivityEntityID>>'
          AND [rag].[RecordUUID] = [ID]
          AND [uep].[UserID] = '{{UserID}}'
          AND [rag].[CanRead] = 1
          AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
          AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
          AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
    )
    OR (
        [Visibility] = N'Internal'
        AND EXISTS (
            SELECT 1
            FROM [__mj_BizAppsCommon].[ActivityLink] AS [al]
            INNER JOIN [${flyway:defaultSchema}].[Entity] AS [te]
                ON [te].[ID] = [al].[EntityID]
            WHERE [al].[ActivityID] = [ID]
              AND [al].[EntityID] IS NOT NULL
              AND (
                  (
                      [te].[HasRecordAccessRLS] = 1
                      AND EXISTS (
                          SELECT 1
                          FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
                          INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
                              ON [uep].[PrincipalType] = [rag].[PrincipalType]
                             AND ([uep].[PrincipalID] = [rag].[PrincipalID] OR [rag].[PrincipalType] IN (N'Everyone', N'Public'))
                          WHERE [rag].[EntityID] = [al].[EntityID]
                            AND [rag].[RecordKey] = LOWER([al].[RecordID])
                            AND [rag].[PropagatesToLinked] = 1
                            AND [rag].[CanRead] = 1
                            AND [uep].[UserID] = '{{UserID}}'
                            AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                            AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                            AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                      )
                  )
                  OR (
                      [te].[HasRecordAccessRLS] = 0
                      AND NOT EXISTS (
                          SELECT 1
                          FROM [__mj_BizAppsCommon].[ActivityLink] AS [al_rls]
                          INNER JOIN [${flyway:defaultSchema}].[Entity] AS [te_rls]
                              ON [te_rls].[ID] = [al_rls].[EntityID]
                          WHERE [al_rls].[ActivityID] = [ID]
                            AND [te_rls].[HasRecordAccessRLS] = 1
                      )
                      AND EXISTS (
                          SELECT 1
                          FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep]
                          INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur]
                              ON [ur].[RoleID] = [ep].[RoleID]
                          WHERE [ep].[EntityID] = [al].[EntityID]
                            AND [ur].[UserID] = '{{UserID}}'
                            AND [ep].[CanRead] = 1
                            AND ([ep].[Type] IS NULL OR [ep].[Type] <> N'Deny')
                      )
                      AND NOT EXISTS (
                          SELECT 1
                          FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd]
                          INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd]
                              ON [urd].[RoleID] = [epd].[RoleID]
                          WHERE [epd].[EntityID] = [al].[EntityID]
                            AND [urd].[UserID] = '{{UserID}}'
                            AND [epd].[CanRead] = 1
                            AND [epd].[Type] = N'Deny'
                      )
                  )
              )
        )
    )
)
```
*(Notice: PostgreSQL variant uses `"..."`, `TRUE`, `NOW()`, and zero regex/cast scans on `RecordKey`. For Core link tables where historical rows may carry `'ID|<uuid>'` formatting from `CompositeKey.ToURLSegment()` — such as `Conversation.LinkedRecordID`, `RecordArtifact.RecordID`, `FileEntityRecordLink.RecordID`, and Collaboration's `SpaceItem.RecordID` — Slice 4/5 normalizes existing rows via backfill and standardizes writers to strip `'ID|'` before persisting, guaranteeing `LOWER([al].[RecordID]) = [rag].[RecordKey]` executes pure index seeks with zero runtime `SUBSTRING` parsing. Note also that the `NOT EXISTS (... al_rls ... te_rls.HasRecordAccessRLS = 1)` guard inside the `HasRecordAccessRLS = 0` branch ensures a catalog link like `Product` cannot leak an activity that is also anchored to a record-scoped `Deal` or `Space`.)*

#### Example C — MJ Core Polymorphic Family (`Conversations`, `Comments`, `Files`, `Artifacts`, `RecordArtifacts`, `Transcripts`, `NotetakerSessions`)
The exact same `HasRecordAccessRLS` + `RecordAccessGrant` + `vwUserEffectivePrincipals` pattern replaces:
- **`MJ: Conversations` & `MJ: Comments` / `MJ: Field Suggestions`:** Anchored `(LinkedEntityID, LinkedRecordID)` resolves natively in SQL against `RecordAccessGrant` (or `EntityPermission` when `HasRecordAccessRLS = 0`), eliminating [`ConversationSqlPredicateBuilder`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts#L74-L82)'s 2,000-row / 10,000-ID `IN (...)` cap and N target-entity `RunView`s!
- **Preserved Lightweight O(1) Field-Comment FLS:** [`AnchoredConversationPostRunViewHook`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts#L131) sheds all record-visibility `PreRunView` / target-entity querying and retains **only** the O(1) in-memory `PostRunView` filter [`IsConversationHiddenByFieldSecurity`](../packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts#L95-L143) for `AnchorType = 'Field'` and `AnchorMetadata.restrictedFields` (protecting `FieldName` / `SuggestedValue` per [`EntityFieldPermission`](../packages/MJCoreEntitiesServer/src/custom/RestrictedFieldCommentClassifier.ts) with zero DB queries).
- **`MJ: Artifacts` & `MJ: Record Artifacts`:** `RecordArtifact (EntityID, RecordID)` and `Artifact (DelegateEntityID, DelegateRecordID)` resolve natively in SQL via `RecordAccessGrant` + `RecordHierarchyClosure` (`Artifact -> Artifact` parent delegation + `Collection -> Collection` hierarchy), retiring `DealArtifactPermissionDelegate`, `MeetingArtifactPermissionDelegate`, `NotetakerArtifactPermissionDelegate`, and the 17-table `ArtifactSecurityHookHelpers` SQL builder for migrated entities!
- **`MJ: Files` & `MJ: File Entity Record Links`, `MJ: Transcripts`, `MJ: Notetaker Sessions`:** Attach cleanly via `(EntityID/HostEntityID, RecordID/HostRecordID)` -> `RecordAccessGrant` with zero upward edits from Collaboration, Sales, Tasks, or ATS.

---

## 6. Declarative OpenApp Registration, CodeGen Integration & Uninstall Teardown

### 6.1 Tier 1 Compiler (`EntityAccessPolicy` + `MaintainClosure`)

`CodeGenLib` (`ManageMetadataBase` / SQL generators) and `mj rls reconcile` compile declarative metadata into deterministic SQL Server & PostgreSQL DDL:

1. **Hierarchy Closure Triggers (`IEntityFieldHierarchyConfig.MaintainClosure`):**
   - For any entity field configured with `Hierarchy: { IsHierarchy: true, MaintainClosure: true }` (e.g., `Employee.SupervisorID`, `Person.SupervisorPersonID`, `Organization.ParentID`, `Space.ParentID`, `Committee.ParentCommitteeID`, `OrgSeat.ParentSeatID`, `Task.ParentID`, `Collection.ParentID`, `Artifact.DelegateRecordID` where self-delegated):
     - CodeGen emits `trg<Table>_<Col>_HierarchyClosure` (`AFTER INSERT, UPDATE, DELETE`, `WITH EXECUTE AS N'mj_rls_trigger_exec'` on SQL Server; `SECURITY DEFINER` owner `mj_rls_bypass` on PG).
     - Enforces transaction-scoped `EntityID` advisory lock, `Child <> Parent` & cycle check, `Depth <= MaxClosureDepth` (`<= 32`), conditional propagation (`ClosureInheritanceColumn`), and set-based subtree reparenting.
2. **Access Grant Projection Triggers (`MJ: Entity Access Policies`):**
   - `CodeGenLib` reads active rows from `__mj.EntityAccessPolicy` (authored declaratively via `metadata/entity-access-policies/` and pushed with `mj sync push`) and generates one consolidated, idempotent trigger per `SourceEntityID` maintaining `__mj.RecordAccessGrant`:
     - **`Owner` / `Company` / `Organization`:** Projects `(PrincipalType, PrincipalID)` from base columns with `MaxVisibilityTier` derived from `VisibilityField` + `VisibilityTierMapJSON` (or `DefaultMaxVisibilityTier`), `InheritUpHierarchy`, and `PropagatesToLinked`.
     - **`TeamJoin`:** Triggers on `SourceEntityID` (e.g. `DealTeamMember`, `MeetingAttendee`, `TaskAssignment`, `QueueMembership`) projecting `(PrincipalType, PrincipalIDField)` onto `(EntityID, TargetRecordField)` whenever `ConditionSQL` holds (e.g. `IsActive = 1`), keyed by `SourceEntityID` + `SourceRecordKey` so removing a member removes only that member's grant.
     - **`ParentInherit`:** Triggers when child links to parent (`DealPaymentSchedule.DealID → Deal`, `PriorityTask.PlanID → Plan`), cloning/refreshing parent grants onto the child (`SourceKind = 'ParentInherit'`).
   - Also sets `Entity.HasRecordAccessRLS = 1` automatically during reconciliation when an entity has active `EntityAccessPolicy` or record-scoped RLS filters.
3. **MJ Core Infrastructure Triggers (Shipped in Slice 2):**
   - Built-in triggers project MJ Core's existing sharing & identity tables into `__mj.RecordAccessGrant` and `__mj.PrincipalGroupMember`:
     - `__mj.AccessControlRule` → `RecordAccessGrant` (`SourceKind = 'AccessControlRule'`, native enforcement of ACR `CanRead`/`CanCreate`/`CanUpdate`/`CanDelete`/`CanShare` + `ExpiresAt` + `Everyone`/`Public`/`Role`/`User`!)
     - `__mj.ResourcePermission` (`Status = 'Approved'`) → `RecordAccessGrant` (`SourceKind = 'ResourcePermission'`, `StartSharingAt` / `EndSharingAt`)
     - `__mj.ArtifactPermission` & `__mj.CollectionPermission` (joined with `Collection` closure) → `RecordAccessGrant` (`SourceKind = 'ArtifactPermission' | 'CollectionPermission'`)
     - `__mj.Employee` (`SupervisorID`) → `RecordHierarchyClosure` (`Reporting`)

### 6.2 Tier 2 Stateful Projectors (`RecordAccessEngine` & `IRecordAccessProjector`)

For domain invariants that depend on multi-table workflow state machines or cross-role matrices rather than single-row column expressions:
- **Contract (`@memberjunction/core-entities-server`):**
  ```typescript
  export interface RecordAccessGrantSpec {
      readonly PrincipalType: MJRecordAccessGrantEntity['PrincipalType'];
      readonly PrincipalID: string | null;
      readonly CanRead: boolean;
      readonly CanUpdate?: boolean;
      readonly CanDelete?: boolean;
      readonly CanShare?: boolean;
      readonly MaxVisibilityTier: 0 | 1 | 2 | 3;
      readonly InheritUpHierarchy?: boolean;
      readonly PropagatesToLinked?: boolean;
      readonly ExpiresAt?: Date | null;
  }

  export interface IRecordAccessProjector {
      SyncRecordGrants(
          entityName: string,
          recordKey: string,
          sourceKind: MJRecordAccessGrantEntity['SourceKind'],
          sourceEntityName: string,
          sourceRecordKey: string,
          grants: readonly RecordAccessGrantSpec[],
          contextUser: UserInfo
      ): Promise<void>;
  }
  ```
- **Consumers:**
  - `bizapps-collaboration` projects `SpaceItem (Band='Team'|'Shared')`, `SpaceTypeStatus.Visible`, `SpaceRoleType.CanSeeTeamBand`, `SpaceGrant`, and `SpaceChat` via `IRecordAccessProjector` inside its entity server transaction — **deleting all 23 `.ui-role-permissions.json` overrides on Core entities and all 6 TVFs**!
  - `bizapps-voting` projects `EligibleVoter` / `ElectionCertifier` / `SecrecyMode` / `RollFrozenAt` rules into `RecordAccessGrant` cleanly.
- **Write-Path RLS Alignment (`spCreate` + `AFTER INSERT` Trigger Ordering):**
  - Under Native RLS write `BLOCK PREDICATE`s (`AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE`), an entity whose `Create` policy validates an ownership column (`[OwnerUserID] = '{{UserID}}'` or `[OwnerEmployeeID]` via `vwUserEffectivePrincipals`) succeeds **before** `AFTER INSERT` triggers emit the initial `RecordAccessGrant` row, and then `spCreate*`'s view readback (`SELECT * FROM vw*`) executes **after** the `AFTER INSERT` trigger has written the `RecordAccessGrant` row — so readback immediately succeeds inside the same statement!

### 6.3 OpenApp Uninstall & Entity Retirement Teardown

To ensure `mj app remove` and entity retirement leave **zero orphaned grants, closures, or group memberships** (even when an uninstalled app like `bizapps-collaboration` had projected grants onto a surviving Core entity like `MJ: Files` or `MJ: Conversations`!):

1. **[`entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json) & `spDeleteEntityWithCoreDependencies`:**
   - `PrincipalGroupMember.SourceEntityID` (`nullable: true`, `action: "delete"` — deletes memberships originated by the retired app's entity even if pointing to surviving Core users/roles)
   - `PrincipalGroupMember.PrincipalHierarchyEntityID` (`nullable: true`, `action: "null"`)
   - `RecordHierarchyClosure.EntityID` (`nullable: false`, `action: "delete"`)
   - `RecordAccessGrant.EntityID` (`nullable: false`, `action: "delete"`)
   - `RecordAccessGrant.SourceEntityID` (`nullable: true`, **`action: "delete"`** — deletes grants *projected by* the retired entity onto any surviving Core/sibling target entity!)
   - `EntityAccessPolicy.EntityID` (`nullable: false`, `action: "delete"`)
   - `EntityAccessPolicy.SourceEntityID` (`nullable: true`, `action: "delete"`)
2. **[`BuildEntityTeardownPlan`](../packages/OpenApp/Engine/src/install/entity-teardown.ts#L72-L125) & `RemoveApp` (`install-orchestrator.ts`):**
   - Extend `BuildEntityTeardownPlan` (or add a targeted pre-delete hook alongside nullable FK overrides) so when `SourceEntityID` is in the doomed `Entity` set for `PrincipalGroupMember`, `RecordAccessGrant`, and `EntityAccessPolicy`, teardown executes `DELETE` rather than `SET NULL` — guaranteeing **zero ghost grants** remain on `MJ: Files`, `MJ: Conversations`, or `MJ: Artifacts` after `mj app remove <app>`!

### 6.4 Concrete BizApps Adoption Blueprint

| Cohort / Repo | Declarative / Projector Integration | Legacy Complexity Retired |
|---|---|---|
| **`bizapps-common`** | `MaintainClosure = true` (`Reporting` / `Default`) on `Person.SupervisorPersonID`, `Organization.ParentID`, `Activity.ParentActivityID`; project `User ↔ Person` + `Person ↔ Organization` into `PrincipalGroupMember`; `EntityAccessPolicy` + 12-line `Native` RLS on `Activity` (`Visibility='Internal'\|'Private'`) + `ActivityLink`. | Retires `vwPersonReportingChain` from all RLS predicates; closes 0-RLS gap on `Activity` & `ActivityLink`. |
| **`bizapps-collaboration`** | `MaintainClosure = true` (`Membership`, `ClosureInheritanceColumn = 'InheritsMembership'`) on `Space.ParentID`; project `SpaceMember` (`CanSeeTeamBand` → `TierLevel = 1\|2`) to `PrincipalGroupMember`; Tier-2 `IRecordAccessProjector` for `SpaceItem`, `SpaceChat`, `SpaceTypeStatus`; normalize `'ID\|<uuid>'` at write time. | **Deletes all 23 `.ui-role-permissions.json` overrides on 8 MJ Core entities, 72 `Space Participant` cross-app overrides, `"Outside Collaboration"` `NOT IN` lists, and all 6 TVFs** (`fnCollaborationAccess`, `fnCollaborationTasks`, `fnCollaborationMeetingAccess`, etc.) — flipping all Collaboration policies `View → Native`. |
| **`bizapps-tasks` & `bizapps-planning`** | `MaintainClosure = true` on `Task.ParentID` & `OrgSeat.ParentSeatID`; `EntityAccessPolicy` (`Owner`, `Organization`, `TeamJoin`) on `Task`, `TaskAssignment`, `Meeting`, `MeetingAttendee`, `WorkReport`, `Plan`, `PriorityTask`, `OrgSeat`, `CriticalNumber`, `Huddle`; `RecordAccessGrant` predicates on `TaskLink` & `MeetingLink` supporting **any** downstream entity. | **Retires 352 KB + 9 KB + 787 KB monolithic JSON RLS files**; flips **48+ `UI` RLS filters `View → Native`**; deletes `MeetingArtifactPermissionDelegate`. |
| **`bizapps-sales`** | `EntityAccessPolicy` on `Deal` (`OwnerEmployeeID` + `CompanyID` + `Visibility` + `InheritUpHierarchy=1`, `PropagatesToLinked=1`), `DealTeamMember` (`TeamJoin` on `EmployeeID` & `PersonID`, `IsActive=1`), `SalesAccount`, `SalesContact`, `DealPaymentSchedule` (`ParentInherit`). | Closes 0-RLS gap across Sales; unlocks native manager-chain + team inheritance across `Activities`, `Comments`, `Files`, `RecordArtifacts`, `Meetings`, `Tasks`; retires `DealArtifactPermissionDelegate`. |
| **`bizapps-committees` & `bizapps-community`** | `MaintainClosure` on `Committee.ParentCommitteeID` & `Forum.ParentForumID`; project `Membership` & `ForumMember` into `PrincipalGroupMember`; `ForumPost` via `RecordAccessGrant`. | Removes `bizapps-committees` coupling to Collaboration TVFs; retires `fnCommunityForumAccess` (`View → Native`). |
| **`bizapps-ats` & `bizapps-caliber`** | `EntityAccessPolicy` (`CompanyID` + `HiringManagerUserID` + `Interviewer` `TeamJoin` + `DefaultInterviewerUserID`) on `Job`/`Application`/`Applicant`; migrate Caliber's 58 filters & `SubjectEntityID` polymorphic links to `RecordAccessGrant`. | Closes ATS 0-RLS gap; simplifies 58 Caliber filters to unified `Native` policies. |
| **Financial / Ops Verticals (`contracts`, `orders`, `accounting`, `fpna`, `issues`, `contact-center`, `forms`, `voting`, `secure-messaging`, `marketing`, `referrals`, `sonar`)** | Declarative `EntityAccessPolicy` for `CompanyID` multi-company isolation, `QueueMembership`, `Issue` (`Assignee`/`Reporter`), `Contract` (`CreatingEntityID`), `FormDistribution`, and Tier-2 `Voting` freeze/secrecy projector. | Closes 0-RLS gaps across 12 vertical apps and unifies polymorphic attachment security across `MJ` Core. |

---

## 7. Shippable Slice Breakdown & Acceptance Contracts (Slices 1–7)

Each slice is independently shippable, reversible, and must pass dual-DB (`SQL Server 2022` + `PostgreSQL 16` via `pg-migrate-v2`) integration parity, `npm run check:guards`, `npm run check:standards`, and `npm run check:codegen-tail`:

| Slice | Deliverables & Packages | Migrations & Metadata | Acceptance Contract & Verification Gate |
|---|---|---|---|
| **Slice 1: MJ Core Schema, `vwUserEffectivePrincipals` & Lifecycle Teardown** | Add `__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`, `__mj.Entity.HasRecordAccessRLS`, `__mj.vwUserEffectivePrincipals` (`WITH SCHEMABINDING` / `security_invoker + security_barrier`), `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS` + `ColumnTypes` (`GenericDatabaseProvider/src/rlsEnforcementDriver.ts`), `IEntityFieldHierarchyConfig` extensions (`IEntityFieldConfiguration.ts`), `BuildEntityTeardownPlan` `SourceEntityID` delete support (`entity-teardown.ts` + `install-orchestrator.ts`), `entity-delete-fk-policy.json` + `spDeleteEntityWithCoreDependencies` updates, CodeGen generated subclasses & manifests. | `V...__RecordAccess_Core_Schema.sql` (`migrations/v6/` + `migrations-pg/v6/` via `pg-migrate-v2`), zero hand-authored `__mj_*` columns or FK indexes, `.polymorphic-fk-entity-fields.json` registrations, `mj_rls_trigger_exec` least-privilege `GRANT`s. | Schema applies cleanly from blank DB on SQL Server & PG; `vwUserEffectivePrincipals` passes `WITH SCHEMABINDING` creation and `SQLParser` classifies test predicates using it as `Native / Native`; `spDeleteEntityWithCoreDependencies` & `BuildEntityTeardownPlan` purge both `EntityID` and `SourceEntityID` rows cleanly; `check:guards`, `check:codegen-tail`, and `delete-entity-fk-coverage.test.ts` pass. |
| **Slice 2: Core Projections, `RecordAccessEngine` & PermissionEngine Sync** | Implement `RecordAccessEngine` / `IRecordAccessProjector` (`@memberjunction/core-entities-server`), Core triggers & initial backfill projecting `__mj.AccessControlRule`, `__mj.ResourcePermission`, `__mj.ArtifactPermission`, `__mj.CollectionPermission`, `__mj.Collection.ParentID` closure, and `__mj.Employee.SupervisorID` (`Reporting` closure) into `RecordAccessGrant` & `RecordHierarchyClosure`. Wire `AccessControlRule` native RLS parity into `PermissionEngine` / `AccessControlRuleProvider`. | `V...__RecordAccess_Core_Projections_And_Backfill.sql` (`migrations/v6/` + `migrations-pg/v6/`), `IEntityFieldHierarchyConfig.MaintainClosure` metadata on `MJ: Employees` & `MJ: Collections`. | Dual-DB trigger + backfill parity tests: creating/updating/expiring/deleting an `ACR`, `ResourcePermission`, `ArtifactPermission`, `CollectionPermission`, or reparenting `Employee.SupervisorID` / `Collection.ParentID` atomically updates `RecordAccessGrant` / `RecordHierarchyClosure` under non-bypass service login + `FORCE RLS`; cycle reparenting throws and rolls back; concurrent reparent deadlock test passes (`sp_getapplock` / `pg_advisory_xact_lock`). |
| **Slice 3: Declarative CodeGen Compiler (`MaintainClosure` + `EntityAccessPolicy`)** | Implement `MaintainClosure` & `EntityAccessPolicy` dual-DB trigger compiler in `CodeGenLib` + `mj rls reconcile`, `EntityAccessPolicy` condition SQL validation via `@memberjunction/sql-parser`, deterministic rule hashing for trigger drift detection, automatic `Entity.HasRecordAccessRLS` maintenance, and `RecordKey`/`RecordUUID` normalization helper. | CodeGen metadata / schema sync updates (no new core tables). | Unit + dual-DB CodeGen tests: declarative `Owner`, `Company`, `TeamJoin`, `ParentInherit`, and `MaintainClosure` policies emit identical working triggers on SQL Server (`WITH EXECUTE AS N'mj_rls_trigger_exec'`) & PG (`SECURITY DEFINER` owner `mj_rls_bypass`); warm-twice CodeGen produces zero drift; invalid `ConditionSQL` fails closed at compile time. |
| **Slice 4: MJ Core Polymorphic RLS Cutover (`Conversations`, `Comments`, `Files`, `Artifacts`, `Transcripts`, `Notetaker`)** | Switch `UI: Accessible Conversations`, `Comment`, `FieldSuggestion`, `ConversationDetail*`, `File`, `FileEntityRecordLink`, `Artifact`, `RecordArtifact`, `Transcript`, and `NotetakerSession` RLS filters to `RecordAccessGrant` + `vwUserEffectivePrincipals` + `HasRecordAccessRLS`. Strip 2k/10k ID pre-resolution from `ConversationSqlPredicateBuilder` & `AnchoredConversationReadSecurityHook` while preserving O(1) in-memory `AnchorType = 'Field'` FLS (`IsConversationHiddenByFieldSecurity`); deprecate 17-table `ArtifactSecurityHookHelpers` SQL builder for migrated entities. | `metadata/row-level-security-filters/.sensitive-entity-rls-filters.json` & `.core-pg-rls-variants.json` updates; `HasRecordAccessRLS = 1` on `MJ: Projects`, `MJ: Conversations`, `MJ: Artifacts`, `MJ: Collections`, `MJ: Transcripts`, `MJ: Notetaker Sessions`. | All `SENSITIVE_RLS_ENTITY_NAMES` filters classify **`Native / Native`**; `IT217` (`NRP1`–`NRP11`) + anchored >10,000-row scaling benchmark pass on SQL Server & PG with 0 unstamped queries (`MJ_RLS_STAMPING_CENSUS=1`); `AnchorType = 'Field'` FLS test confirms restricted `FieldName`/`SuggestedValue` redaction remains intact; legacy catalog entities (`HasRecordAccessRLS = 0`) continue working without regression. |
| **Slice 5: `bizapps-common` & Horizontal Work Apps (`Collaboration`, `Tasks`, `Planning`)** | **Common:** `MaintainClosure` on `Person.SupervisorPersonID`, `Organization.ParentID`, `Activity.ParentActivityID`; `User ↔ Person ↔ Org` `PrincipalGroupMember` sync; `Activity` + `ActivityLink` 12-line `Native` RLS; retire `vwPersonReportingChain` from RLS.<br/>**Collaboration:** `MaintainClosure` on `Space.ParentID`; `SpaceMember` → `PrincipalGroupMember`; Tier-2 `IRecordAccessProjector` for `SpaceItem`/`SpaceChat`/`SpaceTypeStatus`; normalize `'ID\|'`; **delete all 23 `.ui-role-permissions.json` Core overrides, 72 `Space Participant` cross-app overrides, and 6 TVFs**.<br/>**Tasks & Planning:** Replace 352 KB + 9 KB + 787 KB RLS JSON walls with `EntityAccessPolicy` + uniform `TaskLink`/`MeetingLink` predicates; retire `MeetingArtifactPermissionDelegate`. | App migrations + declarative metadata in `bizapps-common`, `bizapps-collaboration`, `bizapps-tasks`, `bizapps-planning`. | **All 48+ `Tasks`/`Planning` filters and all `Collaboration` filters flip `View → Native`!** Cross-app integration tests verify: `SpaceItem (Band='Team' vs 'Shared')` controls Core `File`/`Artifact`/`Conversation` visibility without any Collaboration override rows in `EntityPermission(UI)`; `MeetingLink` works for `Deals` & `Tasks` uniformly; `mj app remove bizapps-collaboration` leaves zero orphaned grants on Core tables! |
| **Slice 6: `bizapps-sales`, `bizapps-ats`, `bizapps-caliber`, `bizapps-committees`, `bizapps-community`** | Declare `EntityAccessPolicy` on `Deal` (`OwnerEmployeeID`, `DealTeamMember`, `CompanyID`, `Visibility`), `SalesAccount`, `SalesContact`, `DealPaymentSchedule`; retire `DealArtifactPermissionDelegate`. Add `CompanyID` + `HiringManagerUserID` + `Interviewer` policies on `bizapps-ats`. Migrate Caliber's 58 filters & `SubjectEntityID`. Migrate `Committees` (`MaintainClosure` + `PrincipalGroupMember`) & `Community` (`Forum` closure + `ForumPost` grants), deleting Collaboration TVF coupling & `fnCommunityForumAccess`. | App migrations + declarative `EntityAccessPolicy` / `MaintainClosure` metadata per repo. | Sponsor's reporting-chain & deal-peer matrix (Section 5.2) passes end-to-end on SQL Server & PG across `Deal`, `Activity`, `Comment`, `File`, `RecordArtifact`, `Meeting`, and `Task`; ATS multi-company isolation tests pass; Community & Committees flip `View → Native`. |
| **Slice 7: Remaining Verticals & Dual-DB Scale/Parity Suite** | Onboard `Contracts`, `Orders`, `Accounting`, `FP&A`, `Issues`, `Contact Center`, `Forms`, `Voting` (Tier-2 projector), `Secure Messaging`, `Marketing`, `Referrals`, `Sonar`; publish cross-app `IT217`-style dual-DB parity & latency benchmark (`>= 100k` grant rows, deep org charts, 20-parallel pool saturation). | App migrations + metadata per remaining vertical repo. | Every adopted vertical entity passes dual-DB `Native / Native` classification, App-vs-DB 6-persona parity, write `BLOCK` parity, and p95 latency regression thresholds (`<= +1 ms` loopback vs baseline). |

---

## 8. Design Decisions & Open Review Questions for Sponsor + Opus 5.5

| # | Topic | Options Considered | **Recommended Default** | What Opus 5.5 Should Scrutinize |
|---|---|---|---|---|
| **1** | **Unprotected / Catalog Target Entities (`HasRecordAccessRLS`)** | **(A)** Implicit `Allow` if target entity has 0 rows in `RecordAccessGrant` (dangerous: fails open if a record-scoped table is simply missing grants!).<br/>**(B)** Explicit `Entity.HasRecordAccessRLS BIT NOT NULL DEFAULT 0` computed/reconciled by CodeGen when `EntityAccessPolicy` or record-level ReadRLS is present. | **Option (B)** | Verify whether `HasRecordAccessRLS = 1` + 0 matching rows in `RecordAccessGrant` fails closed cleanly (`0` rows) during initial backfill windows and whether `EntityPermission` check in the `HasRecordAccessRLS = 0` branch handles `Deny` rows identically to `BuildRLSAllowedExpression`. |
| **2** | **Canonical `MaxVisibilityTier` Vocabulary** | **(A)** Keep string enums (`Private \| Internal \| Team \| Organization \| Shared \| Standard \| Public`) across `RecordAccessGrant` and translate in every SQL filter.<br/>**(B)** Standardize on numeric `TINYINT` (`0=Owner/Private`, `1=Internal/Team`, `2=External/Shared`, `3=Public`) via `VisibilityTierMapJSON` at write time. | **Option (B)** | Confirm `0 <= 1 <= 2 <= 3` covers all existing Collaboration (`Team` vs `Shared`), Tasks (`Private/Team/Organization/Standard`), Notetaker (`Private/Participants/Shared`), and Activity (`Private/Internal`) semantics without subtle partial-order edge cases (e.g., `Organization` vs `Team` — if a user has `Company` grant at `Tier 1`, should `Team`-only records set `Tier 1` *only* for Team grantees and omit the `Company` grant row?). *(Answer: Yes! Visibility tier gates which grants apply on a row; omitting the `(Company, CompanyID)` row keeps a `Team` record restricted to team members even at `Tier 1`!)* |
| **3** | **Write-Time `'ID\|<uuid>'` Normalization (`RecordUUID` + `RecordKey`)** | **(A)** Parse `'ID\|'` prefixes and cast strings to UUID inside every RLS SQL predicate (`SUBSTRING`/`TRY_CONVERT`).<br/>**(B)** Normalize `RecordUUID` + `RecordKey` (stripping `'ID\|'` & lowercasing) at write/projection time so SQL executes pure fixed-width UUID/key seeks. | **Option (B)** | Verify upstream link tables (`ActivityLink`, `FileEntityRecordLink`, `RecordArtifact`, `Conversation`) and BizApps tables (`SpaceItem`, `TaskLink`, `MeetingLink`) migrate cleanly and how composite multi-column keys (`RecordUUID IS NULL`, `RecordKey = 'k1\|v1\|\|k2\|v2'`) behave on index key-width (`<= 350` chars vs hash fallback for oversized natural keys). |
| **4** | **Chain-of-Command on `Private` Records (`InheritUpHierarchy`)** | **(A)** Managers never see subordinate `Private` records (`InheritUpHierarchy = 0` everywhere).<br/>**(B)** `InheritUpHierarchy = 1` on standard CRM/workspace `Owner` + `Team` grants so reporting-chain managers see subordinate `Private` activities & deals (while excluding `Deal` peers who only inherit `Internal` activities via `PropagatesToLinked = 1`), with `InheritUpHierarchy = 0` reserved for strictly confidential items. | **Option (B)** | Stress-test Branch 3, Branch 4, and Branch 8 of `vwUserEffectivePrincipals` (`MaxVisibilityTier = 0, ViaHierarchy = 1` for reporting chains vs `InheritUpHierarchy` flag on `RecordAccessGrant`), and evaluate whether future redacted-stub summaries for peers belong in an Alternate Base View rather than base RLS. |
| **5** | **Anchored Field-Comment FLS (`AnchorType = 'Field'`)** | **(A)** Push per-field `EntityFieldPermission` checks into SQL `RecordAccessGrant` (forces field×user grant explosion and breaks dynamic FLS).<br/>**(B)** Enforce record-level `(LinkedEntityID, LinkedRecordID)` visibility 100% natively in SQL via `RecordAccessGrant`, and keep only the O(1) in-memory `PostRunView` check (`IsConversationHiddenByFieldSecurity`) strictly for `AnchorType = 'Field'` / `restrictedFields`. | **Option (B)** | Verify `RowCount` / `TotalRowCount` behavior if a small page contains `AnchorType = 'Field'` comments redacted by `PostRunView`, and confirm zero DB queries remain in `AnchoredConversationPostRunViewHook`. |
| **6** | **Multi-Linked Polymorphic Target Precedence** | **(A)** **Any-Granted-Link (`EXISTS`):** If an `Internal` `Activity` links to `Account A` (`CanRead`) AND `Deal D` (no access), `Account A` grants read (matches multi-regarding CRM email/meeting expectations).<br/>**(B)** **Record-Scoped Dominates Catalog:** An unprotected catalog link (`HasRecordAccessRLS = 0`, e.g., `Product`) grants read **only** when the activity/file has no ungranted `HasRecordAccessRLS = 1` sibling link. | **Option (A) for `RecordAccessGrant`, with (B) guard for `HasRecordAccessRLS = 0` catalog links** *(i.e., if an attachment links to BOTH `Product` and `Confidential Deal`, a user who cannot read `Confidential Deal` shouldn't unlock it via `Product`, while legitimate multi-regarding CRM links to `Contact` + `Deal` remain configurable via `Visibility = 'Private'` or explicit link roles)*. | Challenge whether strict `AND` vs `EXISTS` across `HasRecordAccessRLS = 1` links is preferable for shared attachments (`FileEntityRecordLink`, `RecordArtifact`, `ActivityLink`) or whether domain `Activity.Visibility = 'Private'` / `ActivityLink.Role` suffices. |
| **7** | **Infrastructure Table Write Privilege under `mj_rls_trigger_exec` vs Direct `Save()`** | **(A)** End-users write directly to `RecordAccessGrant` under complex `CREATE` RLS policies.<br/>**(B)** End-users never write directly to `RecordAccessGrant` / `RecordHierarchyClosure` / `PrincipalGroupMember` (`EntityPermission` denies direct `UI` mutations); writes flow strictly through `WITH EXECUTE AS N'mj_rls_trigger_exec'` / `SECURITY DEFINER` triggers, `RecordAccessEngine`, and server sharing entities (`MJAccessControlRuleEntityServer`, `MJResourcePermissionEntityServer`, `MJArtifactPermissionEntityServer`). | **Option (B)** | Verify PostgreSQL `SECURITY DEFINER` + SQL Server `EXECUTE AS` behavior when an end-user creates a new record (`Deal`, `Activity`) under simultaneous `INSERT` + `SELECT` readback (`spCreate*`) — confirming `AFTER INSERT` trigger completes grant insertion before `spCreate*`'s `SELECT * FROM vw*` readback executes! |
