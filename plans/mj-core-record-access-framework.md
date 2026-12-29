# MJ Core Cross-Entity Record Access & Hierarchy RLS Framework

> **Status:** Architecture & Implementation Plan (Prepared for Sponsor & Architecture Review)  
> **Target Release:** MemberJunction Core `v6.4+` (`next`) + BizApps OpenApp Adoption Cohort (`bizapps-common`, `bizapps-collaboration`, `bizapps-tasks`, `bizapps-planning`, `bizapps-sales`, `bizapps-ats`, `bizapps-caliber`, `bizapps-committees`, `bizapps-community`, `bizapps-contracts`, `bizapps-orders`, `bizapps-accounting`, `bizapps-fpna`, `bizapps-issues`, `bizapps-contact-center`, `bizapps-voting`, `bizapps-forms`, `bizapps-secure-messaging`, `bizapps-marketing`, `bizapps-referrals`, `bizapps-sonar`, `bizapps-credentialing`)  
> **Scope:** `@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/sql-parser`, `@memberjunction/codegen-lib`, `@memberjunction/open-app-engine`, `@memberjunction/cli`, `migrations/v6`, `migrations-pg/v6`, `metadata/`  
> **Anchors in `origin/next`:** [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md), [`packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts), [`packages/SQLParser/src/rlsFilterClassifier.ts`](../packages/SQLParser/src/rlsFilterClassifier.ts), [`packages/SQLServerDataProvider/src/rlsEnforcementDriver.ts`](../packages/SQLServerDataProvider/src/rlsEnforcementDriver.ts), [`packages/PostgreSQLDataProvider/src/rlsEnforcementDriver.ts`](../packages/PostgreSQLDataProvider/src/rlsEnforcementDriver.ts), [`packages/MJCore/src/generic/rlsSessionIdentity.ts`](../packages/MJCore/src/generic/rlsSessionIdentity.ts), [`packages/GenericDatabaseProvider/src/clientClauseScreen.ts`](../packages/GenericDatabaseProvider/src/clientClauseScreen.ts), [`packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts), [`packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts), [`packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts`](../packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts), [`packages/MJCoreEntities/src/custom/ArtifactPermissionDelegate.ts`](../packages/MJCoreEntities/src/custom/ArtifactPermissionDelegate.ts), [`packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts`](../packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts), [`packages/MJCoreEntities/src/custom/PermissionProviders/AccessControlRuleProvider.ts`](../packages/MJCoreEntities/src/custom/PermissionProviders/AccessControlRuleProvider.ts), [`packages/MJCoreEntities/src/custom/PermissionProviders/ResourcePermissionProvider.ts`](../packages/MJCoreEntities/src/custom/PermissionProviders/ResourcePermissionProvider.ts), [`packages/MJCoreEntities/src/engines/PermissionEngine.ts`](../packages/MJCoreEntities/src/engines/PermissionEngine.ts), [`packages/OpenApp/Engine/src/install/entity-teardown.ts`](../packages/OpenApp/Engine/src/install/entity-teardown.ts), [`metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts`](../metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts), [`packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json), [`migrations/v6/V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.sql`](../migrations/v6/V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.sql), [`migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql`](../migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql)

---

## 1. Executive Summary & Problem Statement

MemberJunction Core already provides a defense-in-depth Native Database Row-Level Security (RLS) engine ([`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md)) that stamps canonical `mj.*` session context keys on every SQL execution and enforces `WITH SCHEMABINDING` inline TVFs plus `CREATE SECURITY POLICY` on SQL Server alongside `ENABLE` and `FORCE ROW LEVEL SECURITY` on PostgreSQL across the 27 core sensitive entities (`SENSITIVE_RLS_ENTITY_NAMES`, [`rlsEnforcementDriver.ts:50-78`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L50-L78)).

Across MJ Core and the 22 `bizapps-*` OpenApp repositories (23 repositories total), cross-entity record inheritance (comments, conversations, files, artifacts, transcripts, activities, meetings, and tasks attached polymorphically via `(EntityID, RecordID)` to business records in downstream apps) and org-chart or tree-hierarchy visibility currently rely on four incompatible workarounds, none of which scale cleanly or pass MJ's Native DB RLS classifier (`Native / Native`) on both SQL Server and PostgreSQL:

1. App-Layer `PostRunView` Hooks & TypeScript Delegate Registries (`AnchoredConversationReadSecurityHook`, `ConversationSqlPredicateBuilder`, `BaseArtifactPermissionDelegate`, `ArtifactSecurityHookHelpers`):
   - `UI: Accessible Conversations` ([`metadata/row-level-security-filters/.sensitive-entity-rls-filters.json`](../metadata/row-level-security-filters/.sensitive-entity-rls-filters.json)) only evaluates entity-level `EntityPermission` on `LinkedEntityID` in SQL. Record-level visibility on anchored conversations and `MJ: Comments` is enforced in JavaScript by [`AnchoredConversationPostRunViewHook`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts#L131) and [`ConversationSqlPredicateBuilder`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts#L74-L82) with a `DEFAULT_ANCHORED_PRECOMPUTE_LIMIT = 2000` row pre-resolution cap, a `MAX_INLINE_ANCHORED_IDS = 10000` `IN (...)` literal ceiling, and keyset fallback. Direct SQL views or queries above 10,000 anchored threads cannot be pushed down cleanly into the storage engine.
   - `MJ: Artifacts` relies on per-entity TypeScript delegates registered against `BaseArtifactPermissionDelegate` (`DealArtifactPermissionDelegate` in `bizapps-sales`, `MeetingArtifactPermissionDelegate` in `bizapps-tasks`, `NotetakerArtifactPermissionDelegate` in MJ Core) plus a 17-table collection ancestry predicate builder in [`ArtifactSecurityHookHelpers.ts`](../packages/MJCoreEntitiesServer/src/custom/ArtifactSecurityHookHelpers.ts#L844-L1064). Meanwhile, `MJ: Files`, `MJ: File Entity Record Links`, `MJ: Record Artifacts` (`V202611261235`), `MJ: Transcripts`, and `MJ: Notetaker Sessions` (`V202612040600`) have no unified native cross-entity SQL inheritance.
   - `MJ: Access Control Rules` (`AccessControlRuleProvider.ts`) enforces permissions only in TypeScript via `PermissionEngine` today, without native database RLS enforcement.

2. Upward Core & Cross-App Metadata Collisions + Multi-Statement TVFs (`bizapps-collaboration`, `bizapps-committees`, `bizapps-community`):
   - `bizapps-collaboration/metadata/entities/.ui-role-permissions.json` overwrites the global `UI` role's `EntityPermission` rows on 8 upstream MJ Core entities (`MJ: Files`, `MJ: Content Items`, `MJ: Entity Record Documents`, `MJ: Content Item Chunks`, `MJ: Conversations`, `MJ: Conversation Details`, `MJ: Artifacts`, `MJ: Artifact Versions`) with `* In Reach Or Outside Collaboration` RLS filters using fragile `NOT IN (...)` exclusion lists. In addition, `bizapps-collaboration/metadata/entity-permissions/.entity-permissions.json` carries 72 entity permissions for `Space Participant` reaching into MJ Core, `bizapps-common` (`People`), and all 28 `bizapps-tasks` entities (`Tasks`, `Meetings`, etc.). If two OpenApps ship `UI` role filters for `MJ: Files` or `MJ: Conversations`, they collide on the single `EntityPermission(EntityID, RoleID)` uniqueness boundary.
   - `bizapps-committees` couples directly to Collaboration's TVFs (`Collaboration: Data Reach - Committees: *` across 8 RLS filters).
   - `bizapps-collaboration/migrations/` defines 9 domain-authored `fn*` functions (plus CodeGen-generated `fnSpaceParentID_GetRootID`): 6 multi-statement TVFs returning `@Table` (`fnCollaborationAccess`, `fnCollaborationAncestorMembers`, `fnCollaborationCommonAccess`, `fnCollaborationTasks`, `fnCollaborationMeetingAccess`, `fnEffectiveKnowledgeSourceGrants`) and 3 inline TVFs returning `TABLE` (`fnCollaborationSpaceStatuses`, `fnCollaborationSpaceAndAncestors`, `fnCollaborationChatScope`). Alongside `fnCommunityForumAccess` in `bizapps-community`, [`rlsFilterClassifier.ts`](../packages/SQLParser/src/rlsFilterClassifier.ts#L533-L538) deterministically downgrades filters calling any non-builtin TVF from `Native` to `View`, and SQL Server cannot schema-bind non-builtin multi-statement TVFs inside `CREATE SECURITY POLICY`.

3. Monolithic Duplicated Inline SQL Walls + Non-Schemabound Recursive Views (`bizapps-tasks`, `bizapps-planning`):
   - `bizapps-tasks/metadata/row-level-security-filters/.row-level-security-filters.json` (`351,944` bytes, 11 filters) plus `.work-report-rls-filters.json` (`9,104` bytes, 3 filters) and `bizapps-planning/metadata/rls-filters/.planning-rls-filters.json` (`786,684` bytes, 38 filters) inline ~15 KB walls of 4-way `User <-> Person` identity resolution (`LinkedUserID` OR `User.LinkedEntityRecordID` OR `LOWER(Email)` OR `EmployeeID -> Organization.LinkedCompanyID`), hardcoded admin role names, and `[__mj_BizAppsCommon].[vwPersonReportingChain]` across 48+ `UI` RLS bindings.
   - Because `vwPersonReportingChain` is a non-schema-bound recursive view (not in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` at [`rlsEnforcementDriver.ts:42-44`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L42-L44)), `SQLParser` classifies every one of those filters as `View`, never `Native`. At the same time, `Tasks: Visible Meetings` hardcodes `MJ_BizApps_Tasks: Tasks` for `MeetingLink`, ignoring `Deals`, `Contracts`, `Issues`, and other domain entities.

4. Zero SQL RLS Across Most Vertical Business Applications (`bizapps-common`, `bizapps-sales`, `bizapps-ats`, etc.):
   - `bizapps-common` (`Activity`, `ActivitySyncConnection`, `Person`, `Organization`), `bizapps-sales` (`Deal`, `DealTeamMember`, `SalesAccount`, `SalesContact`, `ForecastSnapshot`), `bizapps-ats`, `bizapps-contracts`, `bizapps-orders`, `bizapps-accounting`, `bizapps-fpna`, `bizapps-issues`, `bizapps-contact-center`, `bizapps-marketing`, `bizapps-referrals`, and `bizapps-sonar` ship 0 SQL RLS filters today. Direct queries, `RunView` calls, or reporting joins against those base tables rely solely on entity-level RBAC or client/UI guards.

### Architectural Thesis: Inversion of Control via `__mj`

> "Domain OpenApps project downward into `__mj`; upstream Core and horizontal apps only read `__mj`."

By introducing three core index tables in `__mj` (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`), one declarative policy metadata table (`__mj.EntityAccessPolicy` plus 3-state `__mj.Entity.RecordAccessModel`), and one verified schema-bound helper view (`__mj.vwUserEffectivePrincipals`), cross-entity, team-based, company/org-scoped, and reporting-hierarchy RLS predicates collapse into non-recursive joins backed by covering B-tree seeks (plus bounded closure lookups for containment trees) that classify `Native / Native` on both SQL Server (`WITH SCHEMABINDING`) and PostgreSQL (`FORCE ROW LEVEL SECURITY`).

---

## 2. Full-Workspace Inventory Matrix (MJ Core + 22 `bizapps-*` Repos = 23 Repositories)

A workspace audit across MJ Core (`__mj`) and all 22 `bizapps-*` repositories catalogs every polymorphic `(EntityID, RecordID)` link, hierarchy, team/ownership pattern, and current authorization layer:

| Repository / Scope | Polymorphic `(EntityID, RecordID)` Links | Hierarchies / Teams / Ownership / Scoping | Current Authorization & RLS Status |
|---|---|---|---|
| MJ Core (`__mj`) | 50+ tables in [`.polymorphic-fk-entity-fields.json`](../metadata/entities/.polymorphic-fk-entity-fields.json): `AccessControlRule`, `Conversation` (`LinkedEntityID`/`LinkedRecordID`), `Comment` (IS-A `Conversation`, `V202611101900`), `FieldSuggestion` (IS-A `Comment`), `Artifact` (`DelegateEntityID`/`DelegateRecordID`), `RecordArtifact` (`EntityID`/`RecordID`, `V202611261235`), `FileEntityRecordLink` (`EntityID`/`RecordID`), `Transcript` & `NotetakerSession` (`HostEntityID`/`HostRecordID`, `V202612040600`), `WorkActivity` (`SourceEntityID`), `User` (`LinkedEntityID`/`LinkedEntityRecordID`), `TaggedItem`, `RecordLink`, `GraphEdge`. | `Employee.SupervisorID`, `Employee.CompanyID` (`B202607091514:3139-3154`), `User.EmployeeID` (`:6319-6338`), `UserRole`, `Entity.ParentID` (IS-A), `Collection.ParentID`, `Project.ParentID`, `FileCategory.ParentID`, `AuthorizationRole` -> `vwUserHeldAuthorizations WITH SCHEMABINDING` (`V202612022136`). | 27 entities in `SENSITIVE_RLS_ENTITY_NAMES` have `Native` SQL RLS; `AccessControlRule`, `ResourcePermission` (`UI: Own or Shared Projects`), and `ArtifactPermission` are fragmented; anchored `Conversation`/`Comment` and `Artifact` cross-entity links rely on JS `PostRunView` hooks (`2k/10k` cap) & `BaseArtifactPermissionDelegate`. |
| `bizapps-common` | `ActivityLink` (`EntityID`, `RecordID`, `Role`, external `IdentityKind`/`IdentityValue`, `V202608171935`), `AddressLink` (`EntityID`, `RecordID`). | `Person.SupervisorPersonID` -> recursive non-schemabound `vwPersonReportingChain` + `SyncEmployeesToPeople` (`V202611211215`), `Person.LinkedUserID`, `Organization.ParentID` + `LinkedCompanyID` (`V202611201420`), `Relationship` (`'Reports To'`), `Activity.ParentActivityID`, `Activity.Visibility` (`'Internal' \| 'Private'`) + `LoggedByUserID`. | Structural sync SP `SyncEmployeesToPeople`; `PersonEntity` cycle check; 0 SQL RLS filters (`Activity` and `ActivityLink` unprotected in SQL); `vwPersonReportingChain` forces `View` classification in downstream apps. |
| `bizapps-sales` | `Artifact` (`DelegateEntityID = Deals`) via `DealArtifactPermissionDelegate`; upstream `ActivityLink`, `Comment`, `FileEntityRecordLink`, `RecordArtifact`, `TaskLink`, `MeetingLink` attach to `Deal` / `SalesAccount`. | `Deal` (`CompanyID`, `OwnerEmployeeID`, `AccountID`), `SalesAccount` (IS-A `Organization`, `OwnerEmployeeID`), `SalesContact` (`OwnerEmployeeID`), `DealTeamMember` (`EmployeeID` XOR `PersonID`, `DealRole.IsOwnerRole`, `IsActive`, `V202608042101`), `PipelineCompany`, `DealDigestRecipient`. | JS `DealArtifactPermissionDelegate` (`BaseArtifactPermissionDelegate` via `RunView`); 0 SQL RLS filters on `Deal`, `SalesAccount`, `SalesContact`, `DealTeamMember`, or `ForecastSnapshot`. |
| `bizapps-collaboration` | `SpaceAnchor` (`EntityID`, `RecordID`), `SpaceItem` (`SpaceID`, `EntityID`, `RecordID`, `Band='Team'\|'Shared'`, mixes `'ID\|<uuid>'` prefix & raw UUID), `SpaceGrant` (`TargetEntityID`/`RecordID`), `SpaceMemberPin`, `SpaceAgentSourceReceipt`, `SpaceNoticeEvent`. | `Space` (`ParentID`, `OwnerID`, `InheritsMembership`, `AllowParentAssignees`), `SpaceMember` (`UserID`, `PersonID?`, `SpaceRoleTypeID.CanSeeTeamBand/CanInvite/CanContribute/IsOwnerRole`, `Status`), `SpaceNote` (`Band`, `Visibility='Space'\|'Private'`), `SpaceChat` (`ConversationID`, `Kind`, `OwnerUserID`). | 72 RLS filters + 23 `.ui-role-permissions.json` (overwriting 8 Core entities with `* In Reach Or Outside Collaboration`) + 72 `Space Participant` permissions spanning Core/Common/Tasks; 9 domain `fn*` functions (6 multi-statement TVFs: `fnCollaborationAccess`, `fnCollaborationAncestorMembers`, `fnCollaborationCommonAccess`, `fnCollaborationTasks`, `fnCollaborationMeetingAccess`, `fnEffectiveKnowledgeSourceGrants`; 3 inline TVFs: `fnCollaborationSpaceStatuses`, `fnCollaborationSpaceAndAncestors`, `fnCollaborationChatScope`) -> all `View`. JS `CollaborationSpacePermissionProvider`. |
| `bizapps-tasks` | `TaskLink` (`EntityID`, `RecordID`), `TaskAssignment` (`AssigneeEntityID`, `AssigneeRecordID`), `MeetingLink` (`MeetingID`/`SeriesID`, `EntityID`, `RecordID`), `TimesheetLink`, `TaskTimeEntryLink`, `TimeApprover` (`ScopeEntityID`/`RecordID`), `TimesheetSchedule` (`ScopeEntityID`/`RecordID`). | `Task` (`ParentID`, `RootParentID`, `OrganizationID`, `CreatedByPersonID`, `Visibility='Private'\|'Team'\|'Organization'\|'Standard'`), `Meeting` (`OrganizerPersonID`, `Visibility='Private'\|'Standard'`), `MeetingAttendee` (`PersonID`, `UserID`), `WorkReport` (`PersonID`, `Status`), `TaskCategory.ParentID`, `TaskComment.ParentID`, `MeetingAgendaItem.ParentID`. | 14 RLS filters (`352 KB` + `9 KB` work reports) across 24 UI perms: inline 4-way `User <-> Person` + `vwPersonReportingChain` -> all `View`; `Tasks: Visible Meetings` hardcodes `Tasks` entity for `MeetingLink`; JS `MeetingArtifactPermissionDelegate`, `WorkReportAuthority`, `ApprovalTaskAuthority`. |
| `bizapps-planning` | `PlanningAlert` (`TargetRecordID`). | `Plan` (`OrganizationID`, `OwnerPersonID`), `PriorityTask` (IS-A `Task`, `ScopeLevel`, `ExecutiveSponsorPersonID`, `OwnerSeatID`), `OrgSeat` (`ParentSeatID`) + `OrgSeatAssignment` (`PersonID`), `PlanningPeriod` (`ParentID`), `CriticalNumber` (`Visibility`, `OrganizationID`, `OwnerPersonID`, `OwnerSeatID`), `Huddle` / `HuddleParticipant`. | 38 RLS filters (`787 KB` JSON in `.planning-rls-filters.json`) across 24 UI perms: duplicates `vwPersonReportingChain` + `Organization` + `TaskAssignment` + admin role lists -> all `View`. |
| `bizapps-committees` | Upstream `Collaboration.Space` anchors + `ArtifactType.ExtendedEntityID` + `Artifact` (`CommitteeID`, `MeetingID`, `AgendaItemID`, `TaskID`) + `Comment` (`CommitteeID`, `MeetingID`, `TaskID`, `ArtifactID`). | `Committee` (`ParentCommitteeID`, `OrganizationID`, `IsPublic`), `Membership` (`PersonID`, `TermID`, `RoleID`), `AgendaItem` (`ParentAgendaItemID`), `Comment` (`ParentCommentID`). | 8 RLS filters across 16 perms (`UI` & `Space Participant`), calling Collaboration's `fnCollaborationAccess` (`Collaboration: Data Reach - Committees: *`) -> all `View`; JS `committee-permission-helper.ts`. |
| `bizapps-community` | `ForumPost` (`LinkedEntityID`, `LinkedRecordID`, `V202611060001`). | `Forum` (`ParentForumID`, `VisibilityBand`, `InheritsSpaceMembers`), `ForumMember` (`UserID`), `ForumPost` (`ParentPostID`, `VisibilityBand='Shared'\|'Team'`, `AuthorUserID`/`PersonID`), `ForumTopicTag` (`ParentTagID`). | 3 RLS filters across 17 `Space Participant` perms calling `fnCommunityForumAccess('{{UserID}}')` -> `View` due to custom TVF. |
| `bizapps-caliber` | Typed `SubjectEntityID` (+ `SubjectRecordID`) across 8 tables: `Engagement`, `AssessmentSession`, `AssessmentOutcome`, `IntakeSubmission`, `InviteScope`, `EntityBindingRecord`, `Note`, `Step` (`V202609301810`). | `CompanyID` across domain tables; `Engagement` (`ParentEngagementID`, `RootID`); `Step`/`Protocol`/`Rubric` (`BasedOnID`). | 58 RLS role bindings (`CaliberCompanyUser`: 48 `CompanyID`-scoped; `Caliber Operator`: 7 session/scope-scoped; `Caliber Widget Visitor`: 3) + `Caliber Interviewer` on `MJ: Magic Link Invites`. |
| `bizapps-forms` | `FormEntityBindingRecord` (`TargetEntityID`, `TargetRecordID`). | `FormCategory.ParentID`, `Form` (`PublishApproverRoleID`, `SourceFormID`), `FormDistribution.PublicLinkToken`, `FormDistributionRecipient.PersonID`. | 3 RLS filters on `Form Respondent` role + client/runtime question `visibility.ts`. |
| `bizapps-voting` | `ElectionAnchor` (polymorphic/external election context). | `EligibleVoter`, `ElectionCertifier`, `SecrecyMode` (`'Open'`), `RollFrozenAt`, `Status='Certified'`. | 8 RLS filters in `.voting-row-level-security-filters.json` for `UI` role (freeze/open/certified state gating). |
| `bizapps-ats` | Cross-app links (`Applicant.ID = Person.ID`, `Job.ProtocolID`, `Application.EngagementID` / `IntakeSubmissionID` -> Caliber). | Strict multi-company `CompanyID` (`Job`, `Applicant`, `Application`, `Interviewer`, `JobInterviewRound`, `InterviewStage`); `Job.HiringManagerUserID`, `Interviewer.UserID`, `JobInterviewRound.DefaultInterviewerUserID`, `JobCategory.ParentID`. | Angular `write-permission.ts` guard only; 0 SQL RLS filters. |
| `bizapps-contracts` | `Contract` (`CreatingEntityID`, `CreatingRecordID` linking back to `Deal`/`Order`). | `Contract` (`CompanyID`, `CustomerOrganizationID`, `PrimaryContactPersonID`, `ParentContractID`). | 0 SQL RLS filters. |
| `bizapps-orders` | `OrderLineProgressMeasurement` (`SourceEntityID`/`SourceRecordID`), `OrderLinePriceComponent` (`SourceEntityID`), `DimensionDefault` (`EntityID`). | Multi-company `CompanyID` (`OrderHeader`, `ExternalInvoice`, `SubscriptionFamily`, `ReferralProgram`, `CheckoutWidget`); `OrderLine.ParentOrderLineID`; `ProductCategory.ParentProductCategoryID`; `vwSalesAuthorities`. | Server authority classes (`RefundAuthority.ts` checking `AccountingCompanyProfile.ApprovalCFOUserID` + roles, `ReversalAuthority.ts`); 0 SQL RLS filters. |
| `bizapps-accounting` | `FinanceException` (`SourceEntityID`/`SourceRecordID`, `CompanyID`), `JournalEntry` (`CompanyID`, `LinkedEntityID`/`LinkedRecordID`), `GLAccountLink` (`EntityID`, `RecordID`). | `AccountingCompanyProfile` (`ParentAccountingCompanyID`, `ApprovalCFOUserID`), `GLAccount` (`CompanyID`, `ParentGLAccountID`), `DimensionValue.ParentDimensionValueID`, `TaxJurisdiction.ParentTaxJurisdictionID`, `IntercompanyAccountMatch`. | Angular UI guard `batch-action-permission.ts`; 0 SQL RLS filters. |
| `bizapps-fpna` | `DistributionBatchPayout` (`HolderEntityID`/`HolderRecordID`), `OriginEntityID`. | `DistributionBatch` (`CompanyID`), `AssumptionSet.ParentAssumptionSetID`. | 0 SQL RLS filters. |
| `bizapps-issues` | `Issue` (`AssigneeEntityID`/`RecordID`, `SourceEntityID`/`RecordID`, `AppScope`, `B202606091000`). | `Issue.ReporterPersonID`, `CreatedByPersonID`; `IssueComment.Source` (`'internal' \| 'email' \| 'external'`); `IssueNumberSequence.ScopeCode`. | 0 SQL RLS filters. |
| `bizapps-contact-center` | `CampaignTarget` (`EntityID`, `RecordID`). | `QueueMembership` (`QueueID`, `HumanAgentID`), `HumanAgent` (`UserID`, `PersonID`), `Queue` (`HoldAgentID`, `OverflowQueueID`), `CallerCredential.PersonID`. | 0 SQL RLS filters. |
| `bizapps-secure-messaging` | `MessageFile.ArtifactID` -> `MJ: Artifacts` (verified in `artifact-rls.checks.ts`). | `SecureThread.CreatedByUserID`, `SecureMessage.PersonID`, `FileRequest.RequestedByUserID`, `PortalSession`. | Artifact/tenant RLS boundary checks relying on `MJ: Artifacts`. |
| `bizapps-marketing` | `ProgramEntityLink.EntityID`, `ProgramTypeEntity.EntityID`. | `AuthorizedUser` (`UserID`, `CompanyID`), `Brand` (`CompanyID`, `OrganizationID`), `EmployeeSocialProfile.EmployeeID`, `Program.ParentProgramID`. | `vwAuthorizedUsers` SQL view; 0 SQL RLS filters. |
| `bizapps-referrals` | — | `PracticeArea.ParentID`, `Jurisdiction.ParentID`, `ProfessionalProfile` (`PersonID`, `OrganizationID`, `UserID`), `ReferralRequest` (`SeekerPersonID`, `AssignedProfessionalID`), `ReferralAssignment.ConflictStatus`. | App-layer `ConflictScreeningService.ts`; 0 SQL RLS filters. |
| `bizapps-sonar` | `Score` & `ScoreHistory` (`AnchorEntityID`, `AnchorRecordID`). | — | 0 SQL RLS filters. |
| `bizapps-credentialing` | — | — | Minimal/empty schema and metadata surface; no polymorphic links or RLS filters present. |

Structural synthesis: across all 23 repositories, every requirement reduces to four reusable primitives: (1) a unified principal/identity bridge, (2) precomputed DAG/tree hierarchy closure, (3) an inverted effective-access index with visibility tiers and hierarchy propagation flags, and (4) declarative policy compilation with OpenApp lifecycle teardown.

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
    RAG -->|"Indexed UUID/Key Seek +\nMaxVisibilityTier +\nInheritUpHierarchy"| UpstreamReaders
    VIEW -->|"Registered in\nDEFAULT_SCHEMA_BOUND_HELPER_VIEWS"| UpstreamReaders
    RAG -->|"Indexed UUID Seek"| SALES
    VIEW -->|"Indexed Seek"| SALES
```

### 3.1 Core Authorization Model Comparison

| Criterion | Model 1: Extend `ResourcePermission` / `AccessControlRule` + JS Delegates | Model 2: Full ReBAC / Zanzibar Tuple Graph (`RelationTuple` + Runtime/SQL Traversal) | Model 3 (Chosen): Materialized Principal/Hierarchy Closures + Inverted Effective-Access Index |
|---|---|---|---|
| SQL Server `WITH SCHEMABINDING` & `SQLParser` Classification | Fails (`View` / `Application`): self-referential supervisor queries (`SupportsSelfReferenceHelper: false` in `rlsFilterClassifier.ts:262`), `vwPersonReportingChain`, and multi-statement TVFs downgrade predicates to `View`; TypeScript delegates cannot be schema-bound. | Fails (`View` / `Application`): recursive multi-hop tuple graph traversal inside inline TVFs degrades to `View` or triggers per-row graph recursive scans. | Passes `Native / Native` classification: zero query-time recursion, zero custom TVFs, zero self-references; predicates join physical base tables in `__mj` plus `__mj.vwUserEffectivePrincipals` (registered in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS`). |
| PostgreSQL `FORCE RLS`, Rule 2/Rule 3 & Cycles | Poor: cross-entity subqueries trigger PostgreSQL Rule 3 fail-closed asymmetric intersections ([`NATIVE_RLS_GUIDE.md:308`](../guides/NATIVE_RLS_GUIDE.md)) and mutual `Read` policy cycles requiring `applyCrossEntityCycleHelpers`. | Poor: self-joins on `RelationTuple` require recursive `SECURITY DEFINER` helpers and create PG Rule 3 mismatches. | Acyclic dependency DAG: `Domain/Attachment Table -> __mj.RecordAccessGrant -> __mj.vwUserEffectivePrincipals` (with helper-view source tables excluded from user-row RLS across all modes). Zero policy cycles and SQL Server / PG parity. |
| Upstream <-> Downstream OpenApp Decoupling | Broken: upstream apps (`MJ: Comments`, `MJ: Files`, `Activity`) must hardcode downstream tables (`Deal`, `Space`), collide on `EntityPermission(UI)`, or fall back to JS `PostRunView` hooks (2k/10k caps). | Decoupled, but duplicates every relational foreign key and status rule across the workspace into untyped tuple strings. | Inversion of control: downstream OpenApps project grants into `__mj.RecordAccessGrant`; upstream entities only read `__mj` by `(EntityID, RecordUUID/RecordKey)` with zero knowledge of downstream schemas and zero `EntityPermission(UI)` collisions. |
| Read & Write Complexity / Cardinality | Read cost `O(depth * links * 4 identity joins)` per row; JS hooks incur additional `RunView` round-trips. | Read cost `O(graph hops)` per row; deep hierarchies amplify plan latency. | Read path uses covering B-tree seeks on `(EntityID, RecordUUID/RecordKey)` and `(PrincipalType, PrincipalID)`, plus bounded (`Depth <= 32`) `RecordHierarchyClosure` probes for containment trees (plans benchmarked in Slice 0). Grant writes are `O(1)` per grant (no user x record explosion, and `ParentInherit` resolves at query time rather than cloning onto descendants); closure writes are `O(subtree_size)` only on structural reparents. |
| Reuse of Existing MJ Core Subsystems | Leaves `AccessControlRule` app-only unless rewritten in every filter. | Parallel authorization engine bypassing MJ `UserRole`, `EntityPermission`, and `Employee`. | Unifies `AccessControlRule`, `ResourcePermission`, `ArtifactPermission`, `CollectionPermission`, `UserRole`, and `Employee.SupervisorID` by projecting them natively into `__mj.RecordAccessGrant` & `__mj.RecordHierarchyClosure`. |

### 3.2 Subsidiary Architectural Decisions

| Concern | Rejected Alternative | Chosen Approach |
|---|---|---|
| Projection Mechanism (DB Triggers vs App-Layer Save Hooks) | Pure TS `BaseEntityServer` save hooks only (missed by raw SQL, bulk migrations, seeds, and `spUpdate*` procs) OR pure DB triggers for complex workflow rules (hard to express stateful band/status matrices like `Collaboration` `SpaceTypeStatus`). | Two-tier hybrid: Tier 1 (`CodeGenLib`-compiled dual-DB triggers from `EntityAccessPolicy` + `MaintainClosure`) handles structural rules (`Owner`, `Company`, `Organization`, `TeamJoin`, tree closures, core `ACR`/`ResourcePermission`/`ArtifactPermission`) atomically inside the DB transaction. Tier 2 (`RecordAccessEngine` / `IRecordAccessProjector`) handles stateful workflow/band rules (`Collaboration` `SpaceTypeStatus`, `Voting` freeze/secrecy) inside the app transaction, backed by `IRecordAccessProjector.ReconcileAll(...)` and CLI drift/rebuild commands (`mj rls reconcile --rebuild-grants`, `--check-grants`) so raw SQL, bulk loads, and `mj sync push` cannot leave Tier-2 grants stale. |
| `ParentInherit` Cost (Write Cloning vs Query-Time Closure) | Cloning parent grants onto every child/descendant row on parent membership change (`O(grants * subtree)` write amplification). | Query-time closure inheritance: same-entity containment trees (`Task`, `Plan`, `Collection`, `Forum`, `Committee`) maintain edges in `RecordHierarchyClosure (InheritanceScope = 'Containment')` and probe ancestors (`DescendantUUID = ID`) at query time, with `ClosureInheritanceColumn` / `ClosureInheritanceCondition` (such as `Visibility <> 'Private'`) suppressing `Depth > 0` ancestor edges on private children so only their `Depth = 0` self-row remains; cross-entity parent FKs (`DealPaymentSchedule.DealID -> Deal`) join the parent grant directly on `DealID`. Zero grant cloning; grant writes remain `O(1)`. |
| Catalog / Unprotected vs Legacy Row-Filtered Target Coexistence | `bizapps-collaboration`'s `"Outside Collaboration"` `NOT IN (...)` exclusion filter OR a binary `HasRecordAccessRLS` bit (binary bit conflates unprotected catalogs with unmigrated entities carrying `ReadRLSFilterID`, leaking row-filtered records via `EntityPermission`). | Three-state `Entity.RecordAccessModel` (`'Catalog' \| 'LegacyRowFilter' \| 'RecordGrant'`). Invariant enforced by CodeGen/reconciler: any entity with a `ReadRLSFilterID` is never `'Catalog'`. SQL Example B reads `'RecordGrant'` via `RecordAccessGrant` and `'Catalog'` via `EntityPermission`, failing closed (`0` rows) on `'LegacyRowFilter'` in raw SQL; anchor-entity cutover enforces a cohort gate refusing native cutover while installed targets remain in `'LegacyRowFilter'` (or inlines `'LegacyRowFilter'` `EXISTS` predicates via CodeGen), with `RecordAccessModel = 'RecordGrant'` flipped only in the same migration/transaction as backfill. |
| Legacy `'ID\|<uuid>'` Key Prefix Handling | Query-time string parsing on `RecordID` (preventing index seeks) OR modifying persisted writers across `Conversation.LinkedRecordID`, `RecordArtifact.RecordID`, `FileEntityRecordLink.RecordID`, and `SpaceItem.RecordID` (disrupting `CompositeKey` round-trips). | Indexed persisted/stored computed UUID column on each polymorphic link table (`LinkedRecordUUID` on `Conversation`, `RecordUUID` on `RecordArtifact`, `FileEntityRecordLink`, `ActivityLink`, `SpaceItem`, `TaskLink`, `MeetingLink`) generated deterministically from `RecordID`/`LinkedRecordID` (`TRY_CONVERT(UNIQUEIDENTIFIER, ...)` `PERSISTED` on SQL Server; `GENERATED ALWAYS AS (...) STORED` on PostgreSQL, verified in Slice 0). Existing writers and persisted string values remain unchanged; predicates seek directly on the indexed UUID column (with normalized `RecordKey` fallback only when `RecordUUID IS NULL`). |

---

## 4. Core Schema & Storage-Engine Contract (Dual SQL Server + PostgreSQL)

### 4.0 Mandatory DDL Hygiene & CodeGen Ownership Rules

Every table added to `__mj` in this framework must follow [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) and [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md):

1. Zero hand-authored `__mj_*` system columns: hand-written `CREATE TABLE` DDL must not declare `__mj_CreatedAt`, `__mj_UpdatedAt`, `__mj_CreatedByUserID`, or `__mj_UpdatedByUserID`. CodeGen injects and owns timestamp columns (and `TrackUserAuditColumns` if enabled) plus update triggers and CRUD stored procedures (`spCreate*`, `spUpdate*`, `spDelete*`).
2. Zero hand-authored single-column FK indexes: CodeGen owns `IDX_AUTO_MJ_FKEY_<table>_<col>`. Only multi-column, filtered, or `INCLUDE` covering indexes are authored in migrations.
3. Explicit collation on all string columns: every `NVARCHAR` / `VARCHAR` / `NCHAR` / `CHAR` column declares `COLLATE SQL_Latin1_General_CP1_CI_AS`.
4. Simple `CHECK` constraints: never write `OR Col IS NULL` inside list `CHECK` constraints (`migrations/CLAUDE.md:501-514`) so CodeGen generates clean `EntityFieldValue` rows and TypeScript union types (`MJRecordAccessGrantEntity['SourceKind']`, etc.).
5. Schema placeholder & extended properties: always use `${flyway:defaultSchema}` and supply `sp_addextendedproperty` for every new table and non-PK/non-FK column.
6. SQL Server 1,700-byte B-tree key ceiling: nonclustered index key columns (excluding `INCLUDE`) stay strictly `<= 1,700` bytes across worst-case max column widths on SQL Server (and `<= 2,704` bytes on PostgreSQL B-tree).
7. Dual PostgreSQL parity: every migration under `migrations/v6/` ships its deterministic `pg-migrate-v2` counterpart (`mj migrate convert --split --bake-codegen` + fresh PG apply & parity verification) under `migrations-pg/v6/`.
8. Entity Delete FK Policy: every FK into `__mj.Entity(ID)` is registered in [`entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json) and handled in `spDeleteEntityWithCoreDependencies` on both SQL Server and PostgreSQL.

---

### 4.1 `__mj.PrincipalGroupMember` (Unified Principal & Identity Bridge)

Eliminates duplicated 4-way `User <-> Person <-> Employee <-> Company` and membership joins across BizApps.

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

-- Subordinate Person lookup seek used by Branch 8
CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Principal_Active]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([PrincipalType], [PrincipalID], [MemberType], [IsActive])
    INCLUDE ([MemberID], [ExpiresAt]);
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

Design Note on `MemberType` (`'User' | 'Role'`): Restricting `MemberType` to direct runtime identity holders (`User` or `Role`) guarantees `vwUserEffectivePrincipals` resolves principal membership in one join (`UserRole` -> `PrincipalGroupMember`) plus at most one flat lookup into `RecordHierarchyClosure` — zero transitive `Member -> Member` chains at query time. Domain links like `Person <-> Organization` resolve to `User` (via `Person.LinkedUserID`) or `Role` at projection time.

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

-- Key width = 16 + 700 + 700 + 60 = 1,476 bytes (below SQL Server's 1,700-byte index key ceiling)
CREATE UNIQUE NONCLUSTERED INDEX [UQ_RecordHierarchyClosure_Edge]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [AncestorKey], [DescendantKey], [InheritanceScope]);
GO

-- Pure fixed-width 52-byte covering index for downward reach (Ancestor -> Descendants)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_AncestorUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [AncestorUUID], [Depth])
    INCLUDE ([DescendantUUID], [DescendantKey])
    WHERE [AncestorUUID] IS NOT NULL;
GO

-- Pure fixed-width 52-byte covering index for upward containment / reparent deletes (Descendant -> Ancestors)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_DescendantUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [DescendantUUID], [Depth])
    INCLUDE ([AncestorUUID], [AncestorKey])
    WHERE [DescendantUUID] IS NOT NULL;
GO
```

Why `InheritanceScope` and `Depth = 0` Matter:
- Every tracked node in an enabled entity always owns a self-row `(EntityID, X, X, 0, scope)`.
- Conditional edges (such as `Space.InheritsMembership = 0` in `bizapps-collaboration`) retain their own `Depth = 0` row (`Membership`) while suppressing ancestor edges (`Depth > 0`) whenever `InheritsMembership = 0`. Toggling `InheritsMembership` between `0` and `1` updates only that node's subtree closure rows atomically.
- `InheritanceScope = 'Containment'` lets hierarchical entities (`Task`, `Plan`, `Collection`, `Forum`, `Committee`) resolve grants placed on any ancestor at query time without cloning grant rows down the tree.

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

-- 1. Primary Point / Polymorphic Attachment Seek (35-byte B-tree key)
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

Key Design Boundaries:
- Record-Creation Semantics (`CanCreate` Excluded Intentionally): `RecordAccessGrant` governs access on existing records (`CanRead`, `CanUpdate`, `CanDelete`, `CanShare`). An `AccessControlRule` row with `CanCreate = 1` (authorizing creation of a new unpersisted record with no `RecordID` grant yet) continues to be enforced at the application layer by `EntityPermission` and `AccessControlRuleProvider` (and parent-container creation rules validate the parent container's `CanUpdate` or `CanShare` grant where applicable).
- B-Tree Key Width & Oversized Natural Key Bound: Single-UUID `RecordKey` / `SourceRecordKey` values are 36 chars (`72` bytes), keeping `UX_RecordAccessGrant_Provenance_Principal` at `1,408` bytes worst-case (below SQL Server's `1,700`-byte nonclustered index key limit and PostgreSQL's `2,704`-byte B-tree ceiling). Any entity with a composite natural key exceeding 350 characters maps deterministically to a `'sha256:' + hex` surrogate key.
- Persisted Computed UUID Columns on Polymorphic Link Tables (Zero Writer Mutation): Existing Core and BizApps link tables that store `RecordID` or `LinkedRecordID` as formatted strings (including `'ID|<uuid>'` from `CompositeKey.ToURLSegment()`) are not mutated by writer changes or backfill rewrites. Instead, Slice 4/5 add an indexed persisted/stored computed column on those link tables:
  - SQL Server: `ADD [RecordUUID] AS TRY_CONVERT(UNIQUEIDENTIFIER, CASE WHEN [RecordID] LIKE N'ID|%' THEN SUBSTRING([RecordID], 4, 36) ELSE [RecordID] END) PERSISTED` (and `[LinkedRecordUUID]` on `Conversation`), paired with a filtered nonclustered index `([EntityID], [RecordUUID]) WHERE [RecordUUID] IS NOT NULL`.
  - PostgreSQL: `ADD COLUMN "RecordUUID" uuid GENERATED ALWAYS AS (CASE WHEN "RecordID" ~* '^id\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN substring("RecordID" FROM 4 FOR 36)::uuid WHEN "RecordID" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN "RecordID"::uuid ELSE NULL END) STORED`, paired with a partial B-tree index `WHERE "RecordUUID" IS NOT NULL`. (Both deterministic/immutable persistence and indexability are verified explicitly in the Slice 0 spike.)

---

### 4.4 `__mj.Entity.RecordAccessModel`, `__mj.EntityAccessPolicy` & `IEntityFieldHierarchyConfig`

#### 1. Three-State Access Registry on `__mj.Entity`
```sql
ALTER TABLE [${flyway:defaultSchema}].[Entity]
    ADD [RecordAccessModel] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
            CONSTRAINT [DF_Entity_RecordAccessModel] DEFAULT (N'Catalog'),
        [HasContainmentClosure] BIT NOT NULL
            CONSTRAINT [DF_Entity_HasContainmentClosure] DEFAULT ((0)),
    CONSTRAINT [CK_Entity_RecordAccessModel]
        CHECK ([RecordAccessModel] IN (N'Catalog', N'LegacyRowFilter', N'RecordGrant'));
GO
```
- `'Catalog'`: Entity has zero `ReadRLSFilterID` rows on any `Allow` `EntityPermission` and uses no record-scoped `RecordAccessGrant` policies. Governed strictly by entity-level `EntityPermission`.
- `'LegacyRowFilter'`: Entity has at least one `ReadRLSFilterID IS NOT NULL` on an `Allow` `EntityPermission`, without yet adopting `RecordAccessGrant`. CodeGen and `mj rls reconcile` enforce the hard invariant: an entity with any `ReadRLSFilterID` is never `'Catalog'`. It transitions automatically to `'LegacyRowFilter'` if unmigrated, and never to `'RecordGrant'` until grant backfill runs.
- `'RecordGrant'`: Entity governs record access via `__mj.RecordAccessGrant` (and `HasContainmentClosure = 1` indicates `Containment` edges exist in `RecordHierarchyClosure`).
- Explicit Fail-Closed Flip Rule: `CodeGenLib` and `mj rls reconcile` never flip `RecordAccessModel` from `'Catalog'` or `'LegacyRowFilter'` to `'RecordGrant'` automatically just because an `EntityAccessPolicy` row exists. Enabling an entity creates/compiles its Tier-1 projection triggers cleanly, and flipping `Entity.RecordAccessModel = 'RecordGrant'` must occur explicitly in the same migration/transaction immediately after the backfill completes (or via `mj rls reconcile --rebuild-grants --commit-model` once row-count parity checks pass).

#### 2. `__mj.EntityAccessPolicy` (Declarative, Zero-Free-SQL Rule Table)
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
    [ConditionRulesJSON]       NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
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

Privileged Trigger Security Boundary & Authoring Governance:
- Zero Free SQL Inside Privileged Triggers: `EntityAccessPolicy` deliberately carries no `ConditionSQL` column. Instead:
  - `ConditionRulesJSON` stores a strict JSON array of typed predicates (`Array<{ Field: string; Op: '=' | '<>' | 'IN' | 'NOT IN' | 'IS NULL' | 'IS NOT NULL'; Values?: Array<string | number | boolean> }>`), where every `Field` is resolved strictly against physical non-virtual columns (`!f.IsVirtual`) on `SourceEntityID`, and every `Values` entry is compiled as a typed SQL scalar literal (never an identifier, function call, or subquery).
  - `VisibilityTierMapJSON` is validated strictly as a flat dictionary mapping scalar literal keys (`string`) to integer tiers `0 | 1 | 2 | 3`, compiled deterministically into a `CASE [VisibilityCol] WHEN N'...' THEN 0 ... ELSE DefaultMaxVisibilityTier END` over a verified non-virtual column on `SourceEntityID`.
  - Every field column (`TargetRecordField`, `PrincipalIDField`, `VisibilityField`, `ParentEntityField`) must pass the same exact non-virtual `EntityField` metadata lookup on `EntityID` / `SourceEntityID`.
  - Invalid rules fail closed during both `MJEntityAccessPolicyEntityServer.Validate()` and `CodeGenLib` trigger compilation.
- Write Authorization on `MJ: Entity Access Policies`: `EntityPermission` sets `UI` role to `0,0,0,0` (`CanRead = 0, CanCreate = 0, CanUpdate = 0, CanDelete = 0`), blocking all end-user and AI agent reads/writes. Only the `Developer` role (metadata sync / migrations) and privileged system setup hold write permissions, and live trigger DDL changes only occur when CodeGen / `mj rls reconcile` compiles checked-in metadata.

#### 3. Extending [`IEntityFieldHierarchyConfig`](../metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts#L24-L34)
```typescript
export interface EntityAccessPolicyConditionRule {
    /** Physical non-virtual column on the entity. */
    readonly Field: string;
    readonly Op: '=' | '<>' | 'IN' | 'NOT IN' | 'IS NULL' | 'IS NOT NULL';
    /** Typed scalar literals only (never expressions, identifiers, or subqueries). */
    readonly Values?: ReadonlyArray<string | number | boolean>;
}

export interface IEntityFieldHierarchyConfig {
    IsHierarchy?: boolean;
    MaxDepth?: number;
    /** When true, CodeGen / mj rls reconcile generates dual-DB cycle-safe triggers maintaining __mj.RecordHierarchyClosure. */
    MaintainClosure?: boolean;
    /** Optional BIT column on the entity (e.g. 'InheritsMembership') gating ancestor edge propagation. */
    ClosureInheritanceColumn?: string;
    /** Optional structured Field op Literal condition (e.g. { Field: 'Visibility', Op: '<>', Values: ['Private'] }) gating ancestor edges (Depth > 0) for this child row while keeping its Depth = 0 self-row intact. */
    ClosureInheritanceCondition?: EntityAccessPolicyConditionRule;
    /** Closure InheritanceScope emitted into RecordHierarchyClosure (defaults to 'Default'). */
    ClosureInheritanceScope?: 'Default' | 'Membership' | 'Reporting' | 'Containment';
    /** Hard closure recursion bound enforced by triggers (1..32, defaults to 32). */
    MaxClosureDepth?: number;
}
```

---

### 4.5 `__mj.vwUserEffectivePrincipals` (Schema-Bound Helper View)

```sql
CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwUserEffectivePrincipals]
WITH SCHEMABINDING
AS
-- 1. Direct User Identity (Tier 0, Direct; excludes shared anonymous service principal)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    u.[ID]                          AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
WHERE u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 2. Direct Assigned Roles (Tier 1, Direct; excludes shared anonymous service principal)
SELECT
    ur.[UserID]                     AS [UserID],
    CAST(N'Role' AS NVARCHAR(50))   AS [PrincipalType],
    ur.[RoleID]                     AS [PrincipalID],
    CAST(1 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[UserRole] AS ur
WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 3. Employee + Reporting-Chain Subordinates (Fixed MJ: Employees EntityID = 'D5238F34-2837-EF11-86D4-6045BDEE16E6')
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'Employee' AS NVARCHAR(50)) AS [PrincipalType],
    rhc.[DescendantUUID]            AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(CASE WHEN rhc.[Depth] > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
WHERE u.[EmployeeID] IS NOT NULL
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND rhc.[DescendantUUID] IS NOT NULL

UNION ALL

-- 4. Subordinate User Identities via Employee Reporting Chain (enables UserID-owned entities like Activity.LoggedByUserID to inherit up org chart)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    subU.[ID]                       AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(1 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
   AND rhc.[Depth] > 0
INNER JOIN [${flyway:defaultSchema}].[User] AS subU
    ON subU.[EmployeeID] = rhc.[DescendantUUID]
WHERE u.[EmployeeID] IS NOT NULL
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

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
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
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
  AND pgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND pgm.[IsActive] = 1
  AND (pgm.[ExpiresAt] IS NULL OR pgm.[ExpiresAt] > GETUTCDATE())

UNION ALL

-- 7. Role-Based Group / Org / Space / Queue Memberships (+ optional 1-hop flat closure expansion; excludes anonymous service principal)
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
WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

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
   AND subPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
   AND subPgm.[IsActive] = 1
   AND (subPgm.[ExpiresAt] IS NULL OR subPgm.[ExpiresAt] > GETUTCDATE())
WHERE mgrPgm.[PrincipalType] = N'Person'
  AND mgrPgm.[MemberType] = N'User'
  AND mgrPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND mgrPgm.[IsActive] = 1
  AND (mgrPgm.[ExpiresAt] IS NULL OR mgrPgm.[ExpiresAt] > GETUTCDATE());
GO
```

Note on Broadcast Principals (`Everyone` / `Public`) and Shared Anonymous Principal Defense: `vwUserEffectivePrincipals` emits strictly user-keyed `(PrincipalType, PrincipalID)` rows (`PrincipalID NOT NULL`) so joins remain pure B-tree equality predicates (`ON uep.PrincipalType = rag.PrincipalType AND uep.PrincipalID = rag.PrincipalID`). Every branch (Branches 1–8) explicitly excludes `ANONYMOUS_USER_ID` (`'273910DF-28F1-45C1-A8F8-6E9AD8E5F008'`) so magic-link/widget guests can never inherit persisted `UserRole`, ownership, or team rows even if a `UserRole` record were accidentally attached to the shared anonymous account (enforced alongside an explicit Slice 1 schema guard test asserting zero `UserRole` rows for `ANONYMOUS_USER_ID`). Broadcast grants (`PrincipalType IN ('Everyone', 'Public')`, `PrincipalID IS NULL`) are evaluated in a sibling `EXISTS` clause directly on `RecordAccessGrant` (Section 5.3).

#### PostgreSQL Definition (`security_invoker = true, security_barrier = true`)
PostgreSQL deploys the exact same 8-branch `UNION ALL` projection using `"..."` identifiers, `NOW()`, `SMALLINT`, `BOOLEAN`, and:
```sql
ALTER VIEW "__mj"."vwUserEffectivePrincipals"
    SET (security_invoker = true, security_barrier = true);
```
Both `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` and `BuildRLSFilterCatalogFromMetadata` ([`GenericDatabaseProvider/src/rlsEnforcementDriver.ts:42-44,798-804`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L42-L44)) register `vwUserEffectivePrincipals` with full `ColumnTypes`:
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

Scope Isolation: `PrincipalHierarchyScope` explicitly binds `Person` memberships to `'Reporting'`, `Space`/`Committee`/`Organization` memberships to `'Membership'`, and `OrgSeat`/`Task`/`Collection` hierarchies to `'Default'` or `'Containment'`, preventing cross-scope expansion when one entity participates in multiple closure scopes.

---

### 4.6 Storage-Engine Proofs (SQL Server & PostgreSQL)

#### Proof A — SQL Server `WITH SCHEMABINDING` & `SQLParser` `Native / Native` Classification
1. Strict 2-part base-table references: `vwUserEffectivePrincipals` touches 5 physical base tables in `${flyway:defaultSchema}` (`User`, `UserRole`, `Employee`, `PrincipalGroupMember`, `RecordHierarchyClosure`), using the fixed `MJ: Employees` Entity UUID literal `'D5238F34-2837-EF11-86D4-6045BDEE16E6'` (no `Entity` name lookup, no `SELECT *`, no CTEs, no nested views). SQL Server permits `WITH SCHEMABINDING` directly (note `GETUTCDATE()` is valid in unindexed `WITH SCHEMABINDING` views; only persisted view materialization forbids it, which is unnecessary because every source table carries covering B-tree indexes).
2. `SQLParser` `ClassifyRowLevelSecurityFilterForPlatform` check:
   - `'{{UserID}}'` compares against `uep.UserID` (`'uuid'` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`) or `User.ID` (`'uuid'`), passing `analyzeTokenComparisonContexts` ([`rlsFilterClassifier.ts:1656`](../packages/SQLParser/src/rlsFilterClassifier.ts#L1656)).
   - `'{{IsAnonymous}}'` is registered as a canonical session token (`mj.is_anonymous`, `ValueKind: 'text'`) across `RLS_STAMPED_TOKEN_MAP` (`rlsFilterClassifier.ts`), `EXACT_REGISTERED_TOKENS` (`rowFilterValidation.ts:35`), `RowLevelSecurityFilterInfo.substituteTokens` (`securityInfo.ts:708`), and `analyzeTokenComparisonContexts` so authored filters never call `SESSION_CONTEXT` or `current_setting` directly and stay portable across dialects (verified across both `SQLParser` and `ScreenRoleRowFilterText` in Slice 0).
   - Every scalar function used (`GETUTCDATE()`, `NOW()`, `LOWER()`) belongs to `RLS_PLATFORM_PROFILES[platform].SafeBuiltinScalarFunctions` ([`rlsFilterClassifier.ts:267-304`](../packages/SQLParser/src/rlsFilterClassifier.ts#L267-L304)) and is absent from `CallerSQLForbiddenFunctions`.
   - Every referenced object resolves either to a base table in `Catalog.Entities` or `vwUserEffectivePrincipals` in `SchemaBoundViews`. Every canonical predicate classifies as `Native / Native`.

#### Proof B — PostgreSQL `FORCE ROW LEVEL SECURITY` Rule 2 / Rule 3, Rollout `'all'` Parity & Acyclicity
1. Mandatory Infrastructure Exclusion Across All Rollout Modes (Including `'all'`):
   - In `vwUserEffectivePrincipals`, Branches 4 and 8 read other users' `User` and `PrincipalGroupMember` rows, and PostgreSQL runs the view with `security_invoker = true`. Under rollout `Mode = 'all'` ([`rlsEnforcementDriver.ts:910`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L910)), enabling RLS on any source table of `vwUserEffectivePrincipals` would silently filter out subordinate rows inside PostgreSQL (`security_invoker = true`) while SQL Server or exempt roles might see more, breaking cross-engine parity.
   - Therefore, Slice 1 introduces `RLS_HELPER_VIEW_SOURCE_ENTITIES` (`MJ: Users`, `MJ: User Roles`, `MJ: Employees`, `MJ: Principal Group Members`, `MJ: Record Hierarchy Closures`, `MJ: Record Access Grants`, `MJ: Entity Permissions`, `MJ: Entities`, `MJ: Entity Access Policies`) alongside `RLS_PROTECTED_BOOTSTRAP_ENTITIES`, and enforces inside `EvaluateRLSEntityRollout`, `GenerateEntityRLSEnforcementPlan`, and `BuildProtectedRLSBaseTableSet` that none of these infrastructure tables can ever receive user-row DB RLS enforcement in `'off'`, `'sensitive'`, `'all'`, or via `EntityOverrides`. Dual-DB integration tests under `Mode = 'all'` assert identical row sets on SQL Server and PostgreSQL across multi-user Branches 4 and 8.
2. Strict Acyclic Dependency DAG:
   - Domain/attachment tables reference `__mj.RecordAccessGrant`, `__mj.RecordHierarchyClosure`, and `__mj.vwUserEffectivePrincipals`. Since none of the infrastructure tables carry user-row RLS policies, `applyCrossEntityCycleHelpers` ([`rlsEnforcementDriver.ts:1485-1574`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L1485-L1574)) sees zero policy cycles, zero `SECURITY DEFINER` `fn_rls_*_check` wrappers on cross-entity links, and zero PostgreSQL Rule 3 asymmetric intersections.
3. Exposure Control & Dependent Views:
   - Direct client `RunView` / GraphQL / REST reads against `MJ: Record Access Grants`, `MJ: Principal Group Members`, `MJ: Record Hierarchy Closures`, and `MJ: Entity Access Policies` are denied for the `UI` role via `EntityPermission.CanRead = 0` (and blocked in `ClientClauseScreen.AssertStatementRelationsAllowListed`), while `PermissionEngine` serves scoped sharing summaries safely.
   - Enabling RLS on domain tables automatically sets `security_invoker = true, security_barrier = true` on their base views and all dependent views via `PostgreSQLRLSEnforcementDriver` (`pg_depend`).

#### Proof C — Concurrency, Deadlock Safety, Cycle Guard & Trigger Privilege Model
1. Least-Privilege Trigger Execution Context:
   - SQL Server: triggers run `WITH EXECUTE AS N'mj_rls_trigger_exec'` (the existing loginless user in `[mj_rls_bypass]` provisioned in `V202612031300`), granted explicit `SELECT, INSERT, UPDATE, DELETE` only on `__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, and `__mj.RecordAccessGrant` (plus `SELECT` on the source entity base table). End-users remain confined by base-table `BLOCK PREDICATE`s on the entity table while triggers maintain closures and grants atomically.
   - PostgreSQL: trigger functions run `SECURITY DEFINER SET search_path = __mj, pg_temp` owned by `mj_rls_bypass` (matching `trgConversationDetail_AssignSequence_func` in [`V202612031300.pg.sql:88-104`](../migrations-pg/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.pg.sql#L88-L104)).
2. Deadlock-Free Closure Mutation Locking:
   - Before modifying `RecordHierarchyClosure` on reparent (`UPDATE` of `ParentCol`), the trigger acquires a transaction-scoped advisory lock in deterministic ascending `(EntityID, InheritanceScope)` order:
     - SQL Server: `EXEC sp_getapplock @Resource = @lockKey, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;`
     - PostgreSQL: `PERFORM pg_advisory_xact_lock(hashtext('MJ_RHC'), hashtext(v_entity_id::text));`
3. Strict Cycle & Depth Guard:
   - Triggers reject self-links (`ChildKey = ParentKey`) and ancestor cycles (`EXISTS (SELECT 1 FROM RecordHierarchyClosure WHERE EntityID = E AND AncestorKey = ChildKey AND DescendantKey = ParentKey)`) with an explicit exception (`50001` / `check_violation`), enforcing `Depth <= MaxClosureDepth` (`<= 32`).
4. No-Op Short-Circuit on Non-Hierarchy Updates:
   - SQL Server triggers execute `IF NOT UPDATE([ParentCol]) ... RETURN;` so routine field updates perform zero closure reads or writes.

#### Proof D — Performance & Cardinality Bounds
- Zero User x Record Cross-Product: Adding a member to a `Company`, `Organization`, `Space`, or `Role`, or changing a manager in `Employee`/`Person`, updates `O(1)` rows in `PrincipalGroupMember` or `O(subtree_size)` rows in `RecordHierarchyClosure` — never multiplying across historical `Deals`, `Activities`, `Files`, `Tasks`, or `Comments`.
- Query-Time `ParentInherit` Without Grant Cloning: Changing permissions on a parent `Task` or `Collection` writes `O(1)` rows in `RecordAccessGrant`; child rows probe `<= 32` ancestors in `RecordHierarchyClosure` via `IDX_RecordHierarchyClosure_DescendantUUID` (`52`-byte key).
- Covering Seek Footprints & Indexed Computed UUIDs: Point/attachment seeks probe `IDX_RecordAccessGrant_TargetUUID_Read` (`35`-byte key) via persisted/generated `RecordUUID` / `LinkedRecordUUID` columns on link tables, falling back to `IDX_RecordAccessGrant_TargetKey_Read` only when `RecordUUID IS NULL` (non-UUID composite keys). Actual SQL Server 2022 and PostgreSQL 16 execution plans at `>= 100k` grant scale are captured and verified in Slice 0 before committing Slice 1 DDL.

---

## 5. Canonical Native RLS Predicates & Visibility Model

### 5.1 Unified Numeric Visibility Tiers (`MaxVisibilityTier`) & Broadcast Semantics

#### 1. Formal Definition of `MaxVisibilityTier`
Existing BizApps use distinct string vocabularies (`Private|Internal` in `Activity`, `Private|Team|Organization|Standard` in `Task`, `Private|Standard` in `Meeting`, `Team|Shared` in `SpaceItem`/`ForumPost`, `Private|Participants|Shared` in `Transcript`/`NotetakerSession`). Standardizing `RecordAccessGrant` on numeric `MaxVisibilityTier` (`0..3`) executes one uniform predicate (`uep.MaxVisibilityTier <= rag.MaxVisibilityTier`) with two non-overlapping definitions:

- Principal side (`vwUserEffectivePrincipals.MaxVisibilityTier`): Defines the least-privileged visibility band that the effective principal reaches (`0` = Owner / Reporting Chain, `1` = Internal / Team / Role / Company, `2` = External / Shared, `3` = Public). Because lower numeric tiers confer broader visibility (`0 <= 1 <= 2 <= 3`), this value is constant per `PrincipalType` (`User = 0`, `Employee = 0`, `Role = 1`, `Company = 1`), except on `PrincipalGroupMember` rows (`Branches 6 & 7`), where distinct membership roles on the same container legitimately reach different bands (for instance, `SpaceMember` with `CanSeeTeamBand = 1` projects `TierLevel = 1`, whereas a guest/external `SpaceMember` with `CanSeeTeamBand = 0` projects `TierLevel = 2`).
- Grant side (`RecordAccessGrant.MaxVisibilityTier`): Defines the least-privileged visibility band admitted on that specific grant row (`uep.MaxVisibilityTier <= rag.MaxVisibilityTier`).
- Orthogonal Exclusion Rule (Single Mechanism): Do not emit a grant row for a principal class (such as `Company` or `Organization`) on a record restricted to a tighter audience (such as a `Team`-private `Task`) and expect `MaxVisibilityTier` to suppress it. If a principal class has no access in a record's current visibility state, omit its grant row completely; reserve `MaxVisibilityTier` for distinguishing visibility bands among members of the same granted container/record (such as `Collaboration` `SpaceItem` `Team` vs `Shared`, or `Activity` `Private` vs `Internal` across reporting chain vs deal peers).

| Tier | Canonical Meaning | `vwUserEffectivePrincipals` Holders | Equivalent BizApps Vocabularies |
|---|---|---|---|
| `0` | Private / Owner / Reporting Chain | Direct `User` (`ViaHierarchy=0`), Direct `Employee`/`Person` (`ViaHierarchy=0`), Reporting-Chain Ancestors (`ViaHierarchy=1`), Owner `PrincipalGroupMember (TierLevel=0)` | `Private` (`Activity`, `Task`, `Meeting`, `SpaceNote`, `Transcript`, `NotetakerSession`) |
| `1` | Internal / Team / Organization | Tier `0` + `Role`, `Company`, `PrincipalGroupMember (TierLevel=1)` (`Organization`, `SpaceMember` with `CanSeeTeamBand=1`, etc.) | `Internal` (`Activity`), `Team` (`Task`, `SpaceItem`, `ForumPost`), `Organization` (`Task`), `Participants` (`Transcript`, `NotetakerSession`) |
| `2` | External / Shared / Guest | Tier `0–1` + `PrincipalGroupMember (TierLevel=2)` (external partners, `SpaceMember` with `CanSeeTeamBand=0`, `Shared` guests) | `Shared` (`SpaceItem`, `ForumPost`, `Transcript`, `NotetakerSession`), `Standard` (`Task`, `Meeting`) |
| `3` | Public / Open | Tier `0–2` + broadcast `PrincipalType = 'Public'` | `Public`, `Open` (`Voting` open certified elections) |

#### 2. `Everyone` vs `Public` Broadcast Semantics (Authenticated vs Magic-Link Guests)
`RecordAccessGrant` supports broadcast grants (`PrincipalID IS NULL`) matching `AccessControlRule.GranteeType`:

- `PrincipalType = 'Everyone'`: Represents all authenticated, signed-in non-anonymous organization users (`UserID` present, `<> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'` shared `ANONYMOUS_USER_ID`, and `'{{IsAnonymous}}' <> '1'`). Magic-link guests and widget visitors never match `'Everyone'`.
- `PrincipalType = 'Public'`: Represents any currently supported authorized caller holding a valid session user (`mj.user_id` stamped):
  1. Authenticated signed-in users (`mj.user_id` non-empty, holds entity `CanRead = 1`).
  2. Scoped magic-link guests & web-widget visitors (`IsMagicLinkAnonymous = true` or `WidgetGuestContext` set in [`rlsSessionIdentity.ts:308-318`](../packages/MJCore/src/generic/rlsSessionIdentity.ts#L308-L318)): authenticate under the shared `ANONYMOUS_USER_ID` (`'273910DF-28F1-45C1-A8F8-6E9AD8E5F008'`) carrying `mj.scope_resource_id` and synthesized guest `RoleID`s (`Magic Link Guest`, `Caliber Widget Visitor`, etc.). Excluding `ANONYMOUS_USER_ID` from all 8 branches of `vwUserEffectivePrincipals` ensures guests cannot inherit shared-account ownership or persisted `UserRole` rows, while the dedicated broadcast `EXISTS` matches `[rag_b].[PrincipalType] = N'Public'` (whenever their synthesized guest role grants entity `CanRead = 1` and passes role scope predicates).
- Global Fail-Closed Invariant & Deferred No-`UserID` Category 3: Across Slices 0–7, `BuildRLSSessionStamp` (`rlsSessionIdentity.ts:301-303`) and `RenderUserPresentCheck` in [`BuildRLSAllowedExpression`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L459) stay strictly fail-closed on empty `mj.user_id` across every enforced entity. `mj.is_anonymous` is stamped exclusively from server-side identity inside `BuildRLSSessionStamp` (`'1'` when `IsMagicLinkAnonymous || Boolean(WidgetGuestContext)`, else `'0'`), never from client inputs. Because no active MJ flow today produces a valid session without `user.ID`, supporting future unauthenticated no-`UserID` (`UserID = NULL`) callers is cleanly isolated into an optional post-Slice 7 extension gated by three requirements: (1) missing `mj.user_id` is admitted strictly inside policies/filters that explicitly opt in to unauthenticated `Public` broadcast access (never relaxing `RenderUserPresentCheck` globally), (2) `mj.is_anonymous` stays server-stamped only, and (3) dual-DB integration tests verify `0` rows returned across every entity in `SENSITIVE_RLS_ENTITY_NAMES` for both `EMPTY_RLS_SESSION_STAMP` and no-user/no-guest-role callers.

### 5.2 Reporting-Chain vs. Deal-Peer Matrix Proof (Sponsor Requirement)

Consider the canonical scenario:
- Bob reports to Manager M (`Employee.SupervisorID = M` or `Person.SupervisorPersonID = M`).
- Bob and Peer P are both active `DealTeamMember`s on `Deal D1` (`Deal` emits `(Employee, Bob, Tier=1, InheritUpHierarchy=1, PropagatesToLinked=1)` and `(Employee, PeerP, Tier=1, InheritUpHierarchy=1, PropagatesToLinked=1)`). Colleague Q is in the same company but not on `D1` (no `Company` grant is emitted on team-restricted `D1`).
- Bob is also `OwnerEmployeeID` on `Deal D2` (private to Bob, `Tier=0, InheritUpHierarchy=1`).
- Bob logs:
  - Activity A1 (`Visibility = 'Private'`) linked via `ActivityLink` to `Deal D1` -> grant `(User/Employee, Bob, Tier=0, InheritUpHierarchy=1, PropagatesToLinked=0)`.
  - Activity A2 (`Visibility = 'Internal'`) linked via `ActivityLink` to `Deal D1` -> grant `(User/Employee, Bob, Tier=0, InheritUpHierarchy=1)` + `Activity` inherits `D1`'s `PropagatesToLinked=1` grants because `A2.Visibility = 'Internal'`.
  - Sensitive HR Note N1 (`Visibility = 'Private'`, `InheritUpHierarchy = 0`) -> grant `(User, Bob, Tier=0, InheritUpHierarchy=0)`.
  - Subtask T1 (`Visibility = 'Private'`, `ParentID = T0` where `Task T0` is `'Team'`-visible to Bob and Peer P): `ClosureInheritanceCondition` (`Visibility <> 'Private'`) suppresses `Depth > 0` ancestor edges on `T1`, leaving only `Depth = 0` (`T1 -> T1`) so `T1` inherits zero team grants from `T0` while Bob's direct `Owner` grant (`Tier=0, InheritUpHierarchy=1`) remains intact.

| Actor | `Deal D1` (Bob is `DealTeamMember`) | `Deal D2` (Bob is `OwnerEmployeeID`) | `Activity A1` (`Private`, linked to `D1`) | `Activity A2` (`Internal`, linked to `D1`) | `HR Note N1` (`Private`, `InheritUpHierarchy=0`) | `Subtask T1` (`Private` child of `Team Task T0`) |
|---|---|---|---|---|---|---|
| Bob | Allow (`ViaHierarchy=0`, `0<=1`) | Allow (`ViaHierarchy=0`, `0<=0`) | Allow (`ViaHierarchy=0`, `0<=0`) | Allow (direct + `D1` link) | Allow (`ViaHierarchy=0`, `0<=0`) | Allow (`Depth=0` self grant, `0<=0`) |
| Manager M | Allow (`ViaHierarchy=1`, `InheritUp=1`, `0<=1`) | Allow (`ViaHierarchy=1`, `InheritUp=1`, `0<=0`) | Allow (`ViaHierarchy=1`, `InheritUp=1`, `0<=0`) | Allow (via Bob hierarchy + via `D1`) | Deny (`InheritUp=0` and `ViaHierarchy=1`) | Allow (via Bob `Owner` `InheritUpHierarchy=1`) |
| Deal / Task Peer P | Allow (`ViaHierarchy=0`, `0<=1`) | Deny (not on `D2`) | Deny (`A1.Visibility='Private'` blocks linked propagation) | Allow (`A2.Visibility='Internal'` & `D1.PropagatesToLinked=1`) | Deny | Deny (`Visibility='Private'` suppresses `Depth > 0` `T0->T1` edge) |
| Colleague Q | Deny | Deny | Deny | Deny | Deny | Deny |

Future Extension Note (Optional Redacted Stub): If an organization ever wants Deal Peer P to see a metadata-only stub ("Bob logged a Private Call on Jan 5" with `Title`/`Description` redacted) while protecting the contents, that maps cleanly to an optional Alternate Base View ([`guides/ALTERNATE_BASE_VIEWS_GUIDE.md`](../guides/ALTERNATE_BASE_VIEWS_GUIDE.md)) or a future `RedactedRead` flag on `RecordAccessGrant` — zero schema redesign required, and deferred out of Slices 0–7.

---

### 5.3 Canonical Dual-Dialect `Native / Native` Predicate Examples

#### Example A — Downstream Domain Record (`MJ_BizApps_Sales: Deals`)
Instead of ~15 KB of inline `User <-> Person <-> Employee` + recursive view logic, `Deal`'s Read RLS filter is 37 lines on SQL Server (with zero `OR` inside the view join) and classifies `Native / Native`:

*SQL Server (`FilterText`, 37 lines):*
```sql
(
    EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
        INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
            ON [uep].[PrincipalType] = [rag].[PrincipalType]
           AND [uep].[PrincipalID] = [rag].[PrincipalID]
        WHERE [rag].[EntityID] = '<<DealEntityID>>'
          AND [rag].[RecordUUID] = [ID]
          AND [uep].[UserID] = '{{UserID}}'
          AND [rag].[CanRead] = 1
          AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
          AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
          AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
    )
    OR EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_b]
        WHERE [rag_b].[EntityID] = '<<DealEntityID>>'
          AND [rag_b].[RecordUUID] = [ID]
          AND [rag_b].[CanRead] = 1
          AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE())
          AND (
              [rag_b].[PrincipalType] = N'Public'
              OR (
                  [rag_b].[PrincipalType] = N'Everyone'
                  AND EXISTS (
                      SELECT 1
                      FROM [${flyway:defaultSchema}].[User] AS [eu]
                      WHERE [eu].[ID] = '{{UserID}}'
                        AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                        AND '{{IsAnonymous}}' <> '1'
                  )
              )
          )
    )
)
```
*PostgreSQL (`PlatformVariants.FilterText.postgresql`):* Identical structure using `"..."`, `TRUE`, and `NOW()`, rewritten cleanly from `'{{IsAnonymous}}'` via `SQLParser`. For entities using same-entity `Containment` inheritance (such as `Task`, `Collection`, `Forum`, `Committee`), the first `EXISTS` adds `INNER JOIN RecordHierarchyClosure AS rhc_p ON rhc_p.EntityID = rag.EntityID AND rhc_p.InheritanceScope = N'Containment' AND rhc_p.AncestorUUID = rag.RecordUUID WHERE rhc_p.DescendantUUID = [ID]` (and `[rag_b].[RecordUUID] = [rhc_p].[AncestorUUID]` in the broadcast `EXISTS`), keeping write cost `O(1)` per grant. Crucially, `ClosureInheritanceColumn` / `ClosureInheritanceCondition` (such as `{ Field: 'Visibility', Op: '<>', Values: ['Private'] }`) suppresses `Depth > 0` ancestor edges on private child records (`Task`, `Plan`), so only their `Depth = 0` self-row participates and parent team grants cannot leak to private children.

#### Example B — Upstream Decoupled Polymorphic Record (`MJ_BizAppsCommon: Activities` + `ActivityLink`)
`Activity` has zero references to `Deal`, `Contract`, `Space`, `Task`, or `Applicant`. It evaluates (in 152 lines on SQL Server):
1. Author direct ownership (`[LoggedByUserID] = '{{UserID}}'`) OR direct/hierarchy/broadcast grants on `(ActivityEntityID, [ID])`, OR
2. Linked-record propagation only when `[Visibility] = N'Internal'`, joining `[ActivityLink]` cleanly on its persisted computed `[RecordUUID]` column (or normalized `[RecordKey]` when `RecordUUID IS NULL` for non-UUID composite keys) against either `RecordGrant` targets (`[te].[RecordAccessModel] = N'RecordGrant'`, including `Containment` ancestor inheritance when `[te].[HasContainmentClosure] = 1` plus broadcast `Everyone`/`Public`) or pure catalog targets (`[te].[RecordAccessModel] = N'Catalog'` with zero non-catalog sibling links). Any target with `RecordAccessModel = 'LegacyRowFilter'` matches neither branch and fails closed in SQL.

Template Generation Requirement (Single Source of Truth): Do not hand-copy this 152-line filter across anchor entities and dialects in `.sensitive-entity-rls-filters.json` and `.core-pg-rls-variants.json`. `CodeGenLib` / `mj rls reconcile` provides a canonical `GeneratePolymorphicAttachmentFilter` compiler driven by a compact declarative spec per anchor entity (`AnchorEntityID`, `DirectOwnerField?`, `VisibilityField?`, `InternalVisibilityValue?`, `LinkTableSchema`, `LinkTableName`, `LinkFKColumn`, `TargetEntityIDColumn`, `TargetRecordIDColumn`, `TargetRecordUUIDColumn`), emitting synchronized SQL Server and PostgreSQL filter metadata with an embedded `-- @mj-rls-template-hash:` verified during `mj rls reconcile --check-rls-templates`.

*SQL Server (`FilterText`, 152 lines):*
```sql
(
    [LoggedByUserID] = '{{UserID}}'
    OR EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
        INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
            ON [uep].[PrincipalType] = [rag].[PrincipalType]
           AND [uep].[PrincipalID] = [rag].[PrincipalID]
        WHERE [rag].[EntityID] = '<<ActivityEntityID>>'
          AND [rag].[RecordUUID] = [ID]
          AND [uep].[UserID] = '{{UserID}}'
          AND [rag].[CanRead] = 1
          AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
          AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
          AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
    )
    OR EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_b]
        WHERE [rag_b].[EntityID] = '<<ActivityEntityID>>'
          AND [rag_b].[RecordUUID] = [ID]
          AND [rag_b].[CanRead] = 1
          AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE())
          AND (
              [rag_b].[PrincipalType] = N'Public'
              OR (
                  [rag_b].[PrincipalType] = N'Everyone'
                  AND EXISTS (
                      SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu]
                      WHERE [eu].[ID] = '{{UserID}}'
                        AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                        AND '{{IsAnonymous}}' <> '1'
                  )
              )
          )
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
                      [te].[RecordAccessModel] = N'RecordGrant'
                      AND (
                          EXISTS (
                              SELECT 1
                              FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
                              INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
                                  ON [uep].[PrincipalType] = [rag].[PrincipalType]
                                 AND [uep].[PrincipalID] = [rag].[PrincipalID]
                              WHERE [rag].[EntityID] = [al].[EntityID]
                                AND (
                                    ([al].[RecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [al].[RecordUUID])
                                    OR ([al].[RecordUUID] IS NULL AND [rag].[RecordKey] = LOWER([al].[RecordID]))
                                )
                                AND [rag].[PropagatesToLinked] = 1
                                AND [rag].[CanRead] = 1
                                AND [uep].[UserID] = '{{UserID}}'
                                AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                                AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                                AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                          )
                          OR (
                              [te].[HasContainmentClosure] = 1
                              AND [al].[RecordUUID] IS NOT NULL
                              AND EXISTS (
                                  SELECT 1
                                  FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_p]
                                  INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag]
                                      ON [rag].[EntityID] = [rhc_p].[EntityID]
                                     AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID]
                                  INNER JOIN [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS [uep]
                                      ON [uep].[PrincipalType] = [rag].[PrincipalType]
                                     AND [uep].[PrincipalID] = [rag].[PrincipalID]
                                  WHERE [rhc_p].[EntityID] = [al].[EntityID]
                                    AND [rhc_p].[InheritanceScope] = N'Containment'
                                    AND [rhc_p].[DescendantUUID] = [al].[RecordUUID]
                                    AND [rhc_p].[Depth] > 0
                                    AND [rag].[PropagatesToLinked] = 1
                                    AND [rag].[CanRead] = 1
                                    AND [uep].[UserID] = '{{UserID}}'
                                    AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                                    AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                                    AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                              )
                          )
                          OR EXISTS (
                              SELECT 1
                              FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_b]
                              WHERE [rag_b].[EntityID] = [al].[EntityID]
                                AND (
                                    ([al].[RecordUUID] IS NOT NULL AND [rag_b].[RecordUUID] = [al].[RecordUUID])
                                    OR ([al].[RecordUUID] IS NULL AND [rag_b].[RecordKey] = LOWER([al].[RecordID]))
                                )
                                AND [rag_b].[PropagatesToLinked] = 1
                                AND [rag_b].[CanRead] = 1
                                AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE())
                                AND (
                                    [rag_b].[PrincipalType] = N'Public'
                                    OR (
                                        [rag_b].[PrincipalType] = N'Everyone'
                                        AND EXISTS (
                                            SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu]
                                            WHERE [eu].[ID] = '{{UserID}}'
                                              AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                                              AND '{{IsAnonymous}}' <> '1'
                                        )
                                    )
                                )
                          )
                      )
                  )
                  OR (
                      [te].[RecordAccessModel] = N'Catalog'
                      AND NOT EXISTS (
                          SELECT 1
                          FROM [__mj_BizAppsCommon].[ActivityLink] AS [al_scoped]
                          INNER JOIN [${flyway:defaultSchema}].[Entity] AS [te_scoped]
                              ON [te_scoped].[ID] = [al_scoped].[EntityID]
                          WHERE [al_scoped].[ActivityID] = [ID]
                            AND [te_scoped].[RecordAccessModel] <> N'Catalog'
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
Note that `[te].[RecordAccessModel] = N'LegacyRowFilter'` is excluded from both SQL branches (never treated as `'Catalog'`), and `[al_scoped].[EntityID]` also prevents a `'Catalog'` sibling link (`Product`) from exposing an activity linked to any `'RecordGrant'` or `'LegacyRowFilter'` target.

#### Example C — MJ Core Polymorphic Family & Slice 4 Transitional Cutover Gate
The same `RecordAccessModel` + `RecordAccessGrant` + `vwUserEffectivePrincipals` + computed `RecordUUID`/`LinkedRecordUUID` pattern (generated from the single canonical attachment template) governs:
- `MJ: Conversations`, `MJ: Comments`, and `MJ: Field Suggestions`: Anchored `(LinkedEntityID, LinkedRecordUUID)` resolves natively in SQL, retiring [`ConversationSqlPredicateBuilder`](../packages/MJCoreEntitiesServer/src/custom/ConversationSqlPredicateBuilder.ts#L74-L82)'s 2,000-row / 10,000-ID cap once all anchor targets exit `'LegacyRowFilter'`.
- Transitional Slice 4 Safety Gate (`LegacyRowFilter` Cohort Protection): While unmigrated BizApps entities (e.g., `Caliber` with 58 `CompanyID` filters, `Voting`, `Forms`) carry `RecordAccessModel = 'LegacyRowFilter'`, native DB RLS on anchor entities (`Conversations`, `Comments`, `Files`) drops `'LegacyRowFilter'` rows inside the database before any `PostRunView` hook runs, so a JS `UserCanReadLinkedRecord` hook can only remove rows and cannot restore legitimate rows dropped by SQL. Therefore:
  1. Primary Gate (Option a): `mj rls reconcile --verify-anchor-cutover` refuses switching an anchor entity's Read RLS filter to native `RecordAccessGrant` while any target entity in the installed database has `RecordAccessModel = 'LegacyRowFilter'`. Core-only installations (where no `LegacyRowFilter` targets exist) cut over directly in Slice 4; full BizApps workspaces keep the existing anchor hook active until target cohorts backfill into `'RecordGrant'` (moving `Caliber`, `Voting`, and `Forms` backfill ahead of anchor cutover or activating anchor filters once the last `'LegacyRowFilter'` target flips).
  2. Contingency Option (Option b — Early Incremental Cutover): If an anchor entity must cut over before a `'LegacyRowFilter'` target adopts `RecordAccessGrant`, `CodeGenLib` generates one `EXISTS` branch per active `'LegacyRowFilter'` target inlining that target's native Read RLS filter (`EXISTS (SELECT 1 FROM <target_table> AS t WHERE t.ID = link.RecordUUID AND (<target ReadRLSFilter>))`), preserving `Native / Native` classification for native filters (such as Caliber's `CompanyID` predicates).
  3. Mandatory `B2` Regression Test Under Native RLS: Slice 4 pins a dual-DB integration test with native DB RLS enforcement enabled (`Mode = 'sensitive'` / `EntityOverrides['MJ: Conversations'] = 'on'`) against a target entity carrying `ReadRLSFilterID IS NOT NULL` (`RecordAccessModel = 'LegacyRowFilter'`, zero grants in `RecordAccessGrant`), verifying across both direct SQL and `RunView` that a user holding entity-level `CanRead = 1` cannot read an anchored comment or file when excluded by the target's row filter.
- Preserved Lightweight O(1) Field-Comment FLS: [`AnchoredConversationPostRunViewHook`](../packages/MJCoreEntitiesServer/src/custom/AnchoredConversationReadSecurityHook.ts#L131) retains strictly the in-memory `PostRunView` filter [`IsConversationHiddenByFieldSecurity`](../packages/MJCoreEntities/src/custom/AnchoredConversationSecurity.ts#L95-L143) for `AnchorType = 'Field'` and `AnchorMetadata.restrictedFields` (`FieldName` / `SuggestedValue` per [`EntityFieldPermission`](../packages/MJCoreEntitiesServer/src/custom/RestrictedFieldCommentClassifier.ts) with zero DB queries).
- `MJ: Artifacts`, `MJ: Record Artifacts`, `MJ: Files`, `MJ: File Entity Record Links`, `MJ: Transcripts`, `MJ: Notetaker Sessions`: Resolve natively via `RecordAccessGrant` (+ `RecordHierarchyClosure` for `Collection -> Collection` and self-delegated `Artifact -> Artifact`), retiring `DealArtifactPermissionDelegate`, `MeetingArtifactPermissionDelegate`, `NotetakerArtifactPermissionDelegate`, and the 17-table `ArtifactSecurityHookHelpers` SQL builder once target entities migrate.

---

## 6. Declarative OpenApp Registration, CodeGen Integration & Uninstall Teardown

### 6.1 Tier 1 Compiler (`EntityAccessPolicy` + `MaintainClosure`) & Backfill Discipline

`CodeGenLib` and `mj rls reconcile` compile declarative metadata into deterministic SQL Server & PostgreSQL DDL:

1. Hierarchy Closure Triggers (`IEntityFieldHierarchyConfig.MaintainClosure`):
   - For any entity field configured with `Hierarchy: { IsHierarchy: true, MaintainClosure: true }` (such as `Employee.SupervisorID`, `Person.SupervisorPersonID`, `Organization.ParentID`, `Space.ParentID`, `Committee.ParentCommitteeID`, `OrgSeat.ParentSeatID`, `Task.ParentID`, `Collection.ParentID`):
     - CodeGen emits `trg<Table>_<Col>_HierarchyClosure` (`AFTER INSERT, UPDATE, DELETE`, `WITH EXECUTE AS N'mj_rls_trigger_exec'` on SQL Server; `SECURITY DEFINER` owner `mj_rls_bypass` on PG).
     - Enforces transaction-scoped `EntityID` advisory lock, self-link and cycle check, `Depth <= MaxClosureDepth` (`<= 32`), conditional propagation (`ClosureInheritanceColumn` or structured `ClosureInheritanceCondition` such as `{ Field: 'Visibility', Op: '<>', Values: ['Private'] }`, suppressing `Depth > 0` ancestor edges while keeping `Depth = 0`), set-based subtree reparenting, and maintains `Entity.HasContainmentClosure` when `ClosureInheritanceScope = 'Containment'`.
2. Access Grant Projection Triggers (`MJ: Entity Access Policies`) & Canonical Anchor Filter Generation:
   - `CodeGenLib` reads active rows from `__mj.EntityAccessPolicy` (authored declaratively via `metadata/entity-access-policies/` and synced via `mj sync push`) and generates one consolidated, idempotent trigger per `SourceEntityID` maintaining `__mj.RecordAccessGrant`:
     - `Owner` / `Company` / `Organization`: Projects `(PrincipalType, PrincipalID)` from verified non-virtual base columns with `MaxVisibilityTier` derived from `VisibilityField` + structured `VisibilityTierMapJSON` (or `DefaultMaxVisibilityTier`), `InheritUpHierarchy`, and `PropagatesToLinked`.
     - `TeamJoin`: Triggers on `SourceEntityID` (`DealTeamMember`, `MeetingAttendee`, `TaskAssignment`, `QueueMembership`) projecting `(PrincipalType, PrincipalIDField)` onto `(EntityID, TargetRecordField)` whenever structured `ConditionRulesJSON` rules match (such as `[{ Field: "IsActive", Op: "=", Values: [true] }]`), keyed by `SourceEntityID` + `SourceRecordKey` so removing a member removes only that member's grant.
     - `ParentInherit`: Same-entity containment trees (`Task`, `Plan`, `Collection`, `Forum`, `Committee`) resolve grants at query time through `RecordHierarchyClosure (InheritanceScope = 'Containment')` rather than cloning parent grants onto descendants, with `ClosureInheritanceColumn`/`ClosureInheritanceCondition` blocking parent inheritance onto private children. Cross-entity parent-FK policies (`DealPaymentSchedule.DealID -> Deal`) compile directly into child read predicates joining the parent entity's `RecordAccessGrant` rows on `ParentEntityField` (`[DealID]`). Grant writes stay `O(1)`.
   - Canonical Anchor Template Generation: `GeneratePolymorphicAttachmentFilter` compiles all ~8 anchor entities (`Conversations`, `Comments`, `Field Suggestions`, `FileEntityRecordLink`, `RecordArtifact`, `Transcripts`, `NotetakerSessions`, `Activity`) from one parameterized template with `-- @mj-rls-template-hash:` drift detection (`mj rls reconcile --check-rls-templates`).
3. Explicit Backfill & Fail-Closed Flip Order:
   - `CodeGenLib` and `mj rls reconcile` never flip `Entity.RecordAccessModel` to `'RecordGrant'` automatically before grants are backfilled.
   - Reconcile flags unbackfilled entities cleanly; flipping `RecordAccessModel = 'RecordGrant'` must be executed explicitly inside the same migration/transaction as the entity's grant backfill (or via `mj rls reconcile --rebuild-grants --commit-model` once backfill succeeds).
   - Required operational CLI commands:
     - `mj rls reconcile --rebuild-grants [--entity "<EntityName>"]`: Recomputes Tier-1 set backfill and invokes all registered Tier-2 `IRecordAccessProjector.ReconcileAll(...)` handlers inside a transaction.
     - `mj rls reconcile --check-grants [--entity "<EntityName>"]`: Compares source entity tables / ACL sources against `RecordAccessGrant` row counts and provenance checksums (exposed as an admin diagnostic and MJAPI health probe), reporting missing, orphaned, or stale grants without mutating data.
4. MJ Core Infrastructure Triggers (Shipped in Slice 2):
   - Built-in triggers project MJ Core's sharing and identity tables into `__mj.RecordAccessGrant` and `__mj.RecordHierarchyClosure`:
     - `__mj.AccessControlRule` -> `RecordAccessGrant` (`SourceKind = 'AccessControlRule'`, enforcing `CanRead`/`CanUpdate`/`CanDelete`/`CanShare`, `ExpiresAt`, and `User`/`Role`/`Everyone`/`Public`; ACR `CanCreate` remains app-enforced via `AccessControlRuleProvider` because no `RecordID` grant exists prior to record insertion).
     - `__mj.ResourcePermission` (`Status = 'Approved'`) -> `RecordAccessGrant` (`SourceKind = 'ResourcePermission'`, `StartSharingAt` / `EndSharingAt`).
     - `__mj.ArtifactPermission` & `__mj.CollectionPermission` (joined with `Collection` closure at query time or `CollectionPermission` target projection) -> `RecordAccessGrant` (`SourceKind = 'ArtifactPermission' | 'CollectionPermission'`).
     - `__mj.Employee` (`SupervisorID`) -> `RecordHierarchyClosure` (`Reporting`).

### 6.2 Tier 2 Stateful Projectors & Reconciler (`RecordAccessEngine` & `IRecordAccessProjector`)

For domain invariants that depend on multi-table workflow state machines or cross-role matrices rather than single-row column predicates:
- Contract (`@memberjunction/core-entities-server`):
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

  export interface RecordAccessReconcileResult {
      readonly EntityName: string;
      readonly RecordsScanned: number;
      readonly GrantsUpserted: number;
      readonly GrantsDeleted: number;
  }

  export interface IRecordAccessProjector {
      readonly SupportedEntities: readonly string[];
      SyncRecordGrants(
          entityName: string,
          recordKey: string,
          sourceKind: MJRecordAccessGrantEntity['SourceKind'],
          sourceEntityName: string,
          sourceRecordKey: string,
          grants: readonly RecordAccessGrantSpec[],
          contextUser: UserInfo
      ): Promise<void>;
      ReconcileAll(contextUser: UserInfo, entityName?: string): Promise<RecordAccessReconcileResult>;
  }
  ```
- Reconciler Requirement: Raw SQL scripts, bulk imports, migrations, and `mj sync push` bypass `BaseEntityServer` save hooks. Every Tier-2 domain app (`bizapps-collaboration`, `bizapps-voting`) implements `ReconcileAll`, invoked by `mj rls reconcile --rebuild-grants`, post-`mj sync push` reconciliation, and scheduled integrity jobs (`MJ: Scheduled Jobs`).
- Consumers:
  - `bizapps-collaboration` projects `SpaceItem (Band='Team'|'Shared')`, `SpaceTypeStatus.Visible`, `SpaceRoleType.CanSeeTeamBand`, `SpaceGrant`, and `SpaceChat` via `IRecordAccessProjector`, retiring its 23 `.ui-role-permissions.json` overrides on Core entities and all 9 domain `fn*` functions.
  - `bizapps-voting` projects `EligibleVoter` / `ElectionCertifier` / `SecrecyMode` / `RollFrozenAt` rules into `RecordAccessGrant`.
- Write-Path RLS Alignment (`spCreate` + `AFTER INSERT` Trigger Ordering):
  - Under Native RLS write `BLOCK PREDICATE`s (`AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE`), an entity whose `Create` policy validates an ownership column (`[OwnerUserID] = '{{UserID}}'` or `[OwnerEmployeeID]` via `vwUserEffectivePrincipals`) succeeds before `AFTER INSERT` triggers emit the initial `RecordAccessGrant` row, and `spCreate*`'s view readback (`SELECT * FROM vw*`) executes after the `AFTER INSERT` trigger has inserted the grant — allowing immediate readback in the same statement.

### 6.3 OpenApp Uninstall & Entity Retirement Teardown

To ensure `mj app remove` and entity retirement leave zero orphaned grants, closures, or group memberships (even when an uninstalled app like `bizapps-collaboration` had projected grants onto a surviving Core entity like `MJ: Files` or `MJ: Conversations`):

1. [`entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json) & `spDeleteEntityWithCoreDependencies`:
   - `PrincipalGroupMember.SourceEntityID` (`nullable: true`, `action: "delete"` — deletes memberships originated by the retired entity even if pointing to surviving Core users/roles)
   - `PrincipalGroupMember.PrincipalHierarchyEntityID` (`nullable: true`, `action: "null"`)
   - `RecordHierarchyClosure.EntityID` (`nullable: false`, `action: "delete"`)
   - `RecordAccessGrant.EntityID` (`nullable: false`, `action: "delete"`)
   - `RecordAccessGrant.SourceEntityID` (`nullable: true`, `action: "delete"` — deletes grants projected by the retired entity onto any surviving Core/sibling target entity)
   - `EntityAccessPolicy.EntityID` (`nullable: false`, `action: "delete"`)
   - `EntityAccessPolicy.SourceEntityID` (`nullable: true`, `action: "delete"`)
2. [`BuildEntityTeardownPlan`](../packages/OpenApp/Engine/src/install/entity-teardown.ts#L72-L125) & `RemoveApp` (`install-orchestrator.ts`):
   - Extend `BuildEntityTeardownPlan` (alongside explicit pre-delete hooks for nullable `SourceEntityID` columns) so when `SourceEntityID` falls in the doomed `Entity` set for `PrincipalGroupMember`, `RecordAccessGrant`, and `EntityAccessPolicy`, teardown executes `DELETE` rather than `SET NULL` — preventing ghost grants from remaining on `MJ: Files`, `MJ: Conversations`, or `MJ: Artifacts` after `mj app remove <app>`.

### 6.4 Concrete BizApps Adoption Blueprint

| Cohort / Repo | Declarative / Projector Integration | Legacy Complexity Retired |
|---|---|---|
| `bizapps-common` | `MaintainClosure = true` (`Reporting` / `Default`) on `Person.SupervisorPersonID`, `Organization.ParentID`, `Activity.ParentActivityID`; project `User <-> Person` + `Person <-> Organization` into `PrincipalGroupMember`; `EntityAccessPolicy` + `Native` RLS on `Activity` (`Visibility='Internal'\|'Private'`) + `ActivityLink` (computed `RecordUUID`). | Retires `vwPersonReportingChain` from all RLS predicates; closes 0-RLS gap on `Activity` & `ActivityLink`. |
| `bizapps-collaboration` | `MaintainClosure = true` (`Membership`, `ClosureInheritanceColumn = 'InheritsMembership'`) on `Space.ParentID`; project `SpaceMember` (`CanSeeTeamBand` -> `TierLevel = 1\|2`) to `PrincipalGroupMember`; Tier-2 `IRecordAccessProjector` + `ReconcileAll` for `SpaceItem`, `SpaceChat`, `SpaceTypeStatus`; persisted computed `RecordUUID` on `SpaceItem`. | Deletes all 23 `.ui-role-permissions.json` overrides on 8 MJ Core entities, 72 `Space Participant` cross-app overrides, `"Outside Collaboration"` `NOT IN` lists, and all 9 domain `fn*` functions (6 multi-statement + 3 inline TVFs) — flipping Collaboration policies `View -> Native`. |
| `bizapps-tasks` & `bizapps-planning` | `MaintainClosure = true` (`Containment`) on `Task.ParentID` & `OrgSeat.ParentSeatID`; `EntityAccessPolicy` (`Owner`, `Organization`, `TeamJoin`) on `Task`, `TaskAssignment`, `Meeting`, `MeetingAttendee`, `WorkReport`, `Plan`, `PriorityTask`, `OrgSeat`, `CriticalNumber`, `Huddle`; uniform `RecordAccessGrant` predicates on `TaskLink` & `MeetingLink` supporting any downstream entity. | Retires 352 KB + 9 KB + 787 KB monolithic JSON RLS files; flips 48+ `UI` RLS filters `View -> Native`; deletes `MeetingArtifactPermissionDelegate`. |
| `bizapps-sales` | `EntityAccessPolicy` on `Deal` (`OwnerEmployeeID` + `CompanyID` + `Visibility` + `InheritUpHierarchy=1`, `PropagatesToLinked=1`), `DealTeamMember` (`TeamJoin` on `EmployeeID` & `PersonID`, `ConditionRulesJSON: IsActive=1`), `SalesAccount`, `SalesContact`, `DealPaymentSchedule` (`ParentInherit` via `DealID`). | Closes 0-RLS gap across Sales; unlocks manager-chain + team inheritance across `Activities`, `Comments`, `Files`, `RecordArtifacts`, `Meetings`, `Tasks`; retires `DealArtifactPermissionDelegate`. |
| `bizapps-committees` & `bizapps-community` | `MaintainClosure` (`Containment` / `Membership`) on `Committee.ParentCommitteeID` & `Forum.ParentForumID`; project `Membership` & `ForumMember` into `PrincipalGroupMember`; `ForumPost` via `RecordAccessGrant`. | Removes `bizapps-committees` coupling to Collaboration TVFs; retires `fnCommunityForumAccess` (`View -> Native`). |
| `bizapps-ats` & `bizapps-caliber` | `EntityAccessPolicy` (`CompanyID` + `HiringManagerUserID` + `Interviewer` `TeamJoin` + `DefaultInterviewerUserID`) on `Job`/`Application`/`Applicant`; migrate Caliber's 58 filters & `SubjectEntityID` polymorphic links to `RecordAccessGrant`. | Closes ATS 0-RLS gap; simplifies 58 Caliber filters to unified `Native` policies; exits `'LegacyRowFilter'` cleanly. |
| Financial / Ops Verticals (`contracts`, `orders`, `accounting`, `fpna`, `issues`, `contact-center`, `forms`, `voting`, `secure-messaging`, `marketing`, `referrals`, `sonar`) | Declarative `EntityAccessPolicy` for `CompanyID` multi-company isolation, `QueueMembership`, `Issue` (`Assignee`/`Reporter`), `Contract` (`CreatingEntityID`), `FormDistribution`, and Tier-2 `Voting` freeze/secrecy projector + `ReconcileAll`. | Closes 0-RLS gaps across 12 vertical apps and unifies polymorphic attachment security across MJ Core. |

---

## 7. Shippable Slice Breakdown & Acceptance Contracts (Slices 0–7)

Each slice is independently shippable, reversible, and must pass dual-DB (`SQL Server 2022` + `PostgreSQL 16` via `pg-migrate-v2`) integration parity, `npm run check:guards`, `npm run check:standards`, and `npm run check:codegen-tail`:

| Slice | Deliverables & Packages | Migrations & Metadata | Acceptance Contract & Verification Gate |
|---|---|---|---|
| Slice 0: Performance, Query-Plan & Classifier Proof Spike (Before Schema Commitment) | Stand up an isolated scratch schema (`bootstrap-clean-db`) with `PrincipalGroupMember`, `RecordHierarchyClosure`, `RecordAccessGrant`, `vwUserEffectivePrincipals` (8 branches using fixed `MJ: Employees` UUID literal and excluding `ANONYMOUS_USER_ID` across all 8 branches), register `'{{IsAnonymous}}'` across `RLS_STAMPED_TOKEN_MAP`, `EXACT_REGISTERED_TOKENS`, `substituteTokens`, and `analyzeTokenComparisonContexts`, add persisted computed `RecordUUID` (`TRY_CONVERT` `PERSISTED` on SQL Server; `GENERATED ALWAYS AS (...) STORED` on PostgreSQL), plus synthetic `Deal`, `Task`, `Activity`, and `ActivityLink` (`'ID\|<uuid>'` + raw UUID + composite key rows) seeded with `>= 100k` grant rows and 8-to-12-level hierarchies. | Scratch / spike DDL only (not merged into `migrations/` until plans and classification pass). | Both `SQLParser` (`ClassifyRowLevelSecurityFilterForPlatform`) and `ScreenRoleRowFilterText` accept `'{{IsAnonymous}}'` cleanly; `SQLParser` classifies Example A (`Deal`), containment `ParentInherit` (`Task`), Broadcast `EXISTS` (`Everyone`/`Public`), and Example B (`Activity` + `ActivityLink`) as `Native / Native`; SQL Server 2022 (`SET STATISTICS IO, TIME ON`) and PostgreSQL 16 (`EXPLAIN (ANALYZE, BUFFERS)`) confirm index seeks and acceptable p95 latency on point lookup, 50-row feed, deep org hierarchy, and `<= 32`-hop containment lookup; confirms `PERSISTED` / `GENERATED ALWAYS AS ... STORED` `RecordUUID` indexability on both engines before Slice 1 schema freezes. |
| Slice 1: MJ Core Schema, `vwUserEffectivePrincipals`, Helper Exclusions & Teardown | Add `__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy` (structured `ConditionRulesJSON`, zero `ConditionSQL`), `__mj.Entity.RecordAccessModel` (`'Catalog' \| 'LegacyRowFilter' \| 'RecordGrant'`), `__mj.Entity.HasContainmentClosure`, `__mj.vwUserEffectivePrincipals` (excluding `ANONYMOUS_USER_ID` across all 8 branches), `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS` + `ColumnTypes`, `RLS_HELPER_VIEW_SOURCE_ENTITIES` hard exclusion across all rollout modes (including `'all'`), server-only `mj.is_anonymous` stamping in `BuildRLSSessionStamp` while keeping `RenderUserPresentCheck` globally fail-closed on empty `mj.user_id`, `IEntityFieldHierarchyConfig` (`MaintainClosure`, `ClosureInheritanceColumn`, `ClosureInheritanceCondition`), `BuildEntityTeardownPlan` `SourceEntityID` delete support, `entity-delete-fk-policy.json` + `spDeleteEntityWithCoreDependencies`, and CodeGen subclasses. | `V...__RecordAccess_Core_Schema.sql` (`migrations/v6/` + `migrations-pg/v6/`), zero hand-authored `__mj_*` columns or FK indexes, `.polymorphic-fk-entity-fields.json` registrations, `EntityPermission` (`UI = 0,0,0,0`) on infrastructure & policy tables, `mj_rls_trigger_exec` `GRANT`s. | Schema applies cleanly from blank DB on SQL Server & PG; `SQLParser` classifies test predicates as `Native / Native`; dual-DB integration tests with `Mode = 'all'` prove Branches 4 & 8 return identical cross-user reporting rows on SQL Server and PostgreSQL; guard test asserts zero `UserRole` rows on `ANONYMOUS_USER_ID` and 0 effective rows in `vwUserEffectivePrincipals` even when a test fixture adds one; every entity in `SENSITIVE_RLS_ENTITY_NAMES` returns 0 rows under `EMPTY_RLS_SESSION_STAMP`; `spDeleteEntityWithCoreDependencies` & `BuildEntityTeardownPlan` purge both `EntityID` and `SourceEntityID`; `check:guards`, `check:codegen-tail`, and `delete-entity-fk-coverage.test.ts` pass. |
| Slice 2: Core Projections, `RecordAccessEngine`, Drift Check & `PermissionEngine` Sync | Implement `RecordAccessEngine` / `IRecordAccessProjector` (`SyncRecordGrants` + `ReconcileAll`), `mj rls reconcile --rebuild-grants` and `--check-grants` drift detection, Core triggers & initial backfill projecting `__mj.AccessControlRule` (including `Everyone`/`Public` broadcast, excluding `CanCreate` which stays app-enforced), `__mj.ResourcePermission`, `__mj.ArtifactPermission`, `__mj.CollectionPermission`, `__mj.Collection.ParentID` (`Containment` closure), and `__mj.Employee.SupervisorID` (`Reporting` closure). Flip `RecordAccessModel = 'RecordGrant'` atomically in the backfill migration for migrated Core containers. | `V...__RecordAccess_Core_Projections_And_Backfill.sql` (`migrations/v6/` + `migrations-pg/v6/`), `IEntityFieldHierarchyConfig.MaintainClosure` metadata on `MJ: Employees` & `MJ: Collections`. | Dual-DB trigger + backfill tests: creating/updating/expiring/deleting an `ACR`, `ResourcePermission`, `ArtifactPermission`, `CollectionPermission`, or reparenting `Employee.SupervisorID` / `Collection.ParentID` atomically updates `RecordAccessGrant` / `RecordHierarchyClosure` under non-bypass service login + `FORCE RLS`; `Everyone` excludes `ANONYMOUS_USER_ID` & `IsMagicLinkAnonymous` sessions while `Public` matches authenticated & scoped magic-link/widget guests; Branch 8 enforces `ExpiresAt` on both `mgrPgm` and `subPgm`; cycle reparenting throws and rolls back; concurrent reparent deadlock test passes. |
| Slice 3: Declarative CodeGen Compiler (`MaintainClosure` + `EntityAccessPolicy` + Anchor Templates) | Implement `MaintainClosure` (including `ClosureInheritanceColumn` & `ClosureInheritanceCondition`) & `EntityAccessPolicy` dual-DB trigger compiler in `CodeGenLib` + `mj rls reconcile`, canonical `GeneratePolymorphicAttachmentFilter` template generator + `--check-rls-templates` drift check, strict `ConditionRulesJSON` + `VisibilityTierMapJSON` metadata validator in `MJEntityAccessPolicyEntityServer`, deterministic rule hashing for trigger drift detection, explicit backfill-before-flip validation (`RecordAccessModel` stays unchanged until backfill completes), and query-time `Containment` / parent-FK `ParentInherit` compilation. | CodeGen metadata / schema sync updates (no new core tables). | Unit + dual-DB CodeGen tests: declarative `Owner`, `Company`, `Organization`, `TeamJoin`, `ParentInherit`, and `MaintainClosure` (including `Private` child suppression) emit matching triggers on SQL Server & PG; canonical attachment template generates identical hash-verified SQL across anchor configs; warm-twice CodeGen produces zero drift; invalid `Field` / non-literal operator / malformed `VisibilityTierMapJSON` reject at save and compile time; `RecordAccessModel` cannot be auto-flipped without backfill. |
| Slice 4: MJ Core Polymorphic RLS Cutover (`Conversations`, `Comments`, `Files`, `Artifacts`, `Transcripts`, `Notetaker`) | Add persisted/generated computed `RecordUUID` / `LinkedRecordUUID` columns (leaving writers untouched) on `Conversation`, `RecordArtifact`, `FileEntityRecordLink`; generate Core attachment RLS filters via `GeneratePolymorphicAttachmentFilter`; enforce `mj rls reconcile --verify-anchor-cutover` (blocking anchor cutover while `'LegacyRowFilter'` targets exist, or generating inline `EXISTS` per `'LegacyRowFilter'` target if Option (b) is enabled); retain in-memory `AnchorType = 'Field'` FLS (`IsConversationHiddenByFieldSecurity`); deprecate `ArtifactSecurityHookHelpers` SQL builder for migrated entities. | Computed `RecordUUID`/`LinkedRecordUUID` migration (`migrations/v6/` + `migrations-pg/v6/`); template-generated `.sensitive-entity-rls-filters.json` & `.core-pg-rls-variants.json` updates; atomic backfill + `RecordAccessModel = 'RecordGrant'` flip on Core `Projects`, `Conversations`, `Artifacts`, `Collections`, `Transcripts`, `Notetaker Sessions`. | All `SENSITIVE_RLS_ENTITY_NAMES` filters classify `Native / Native` with `--check-rls-templates` zero drift; `IT217` + anchored `> 10,000`-row benchmark pass on SQL Server & PG with 0 unstamped queries (`MJ_RLS_STAMPING_CENSUS=1`); dedicated `B2` regression test runs with native DB RLS enforcement enabled (`Mode = 'sensitive'` / `EntityOverrides = 'on'`) against a `LegacyRowFilter` target (ReadRLSFilter only, 0 grants) confirming an anchored comment/file stays hidden under both direct SQL and `RunView`; `AnchorType = 'Field'` FLS test confirms redaction intact. |
| Slice 5: `bizapps-common` & Horizontal Work Apps (`Collaboration`, `Tasks`, `Planning`) | Common: `MaintainClosure` on `Person.SupervisorPersonID`, `Organization.ParentID`, `Activity.ParentActivityID`; computed `RecordUUID` on `ActivityLink`; `User <-> Person <-> Org` `PrincipalGroupMember` sync; template-generated `Activity` + `ActivityLink` `Native` RLS; retire `vwPersonReportingChain` from RLS.<br/>Collaboration: `MaintainClosure` on `Space.ParentID`; `SpaceMember` -> `PrincipalGroupMember`; Tier-2 `IRecordAccessProjector` + `ReconcileAll` for `SpaceItem`/`SpaceChat`/`SpaceTypeStatus`; computed `RecordUUID` on `SpaceItem`; delete all 23 `.ui-role-permissions.json` Core overrides, 72 `Space Participant` cross-app overrides, and all 9 domain `fn*` functions.<br/>Tasks & Planning: replace 352 KB + 9 KB + 787 KB monolithic RLS JSON files with `EntityAccessPolicy` + `ClosureInheritanceCondition` (`Visibility <> 'Private'`) on `Task.ParentID` + computed `RecordUUID` on `TaskLink`/`MeetingLink`; retire `MeetingArtifactPermissionDelegate`. | App migrations (each atomically backfilling before flipping `RecordAccessModel = 'RecordGrant'`) + declarative metadata in `bizapps-common`, `bizapps-collaboration`, `bizapps-tasks`, `bizapps-planning`. | All 48+ `Tasks`/`Planning` filters and all `Collaboration` filters flip `View -> Native`; cross-app tests verify `SpaceItem (Band='Team' vs 'Shared')` governs Core `File`/`Artifact`/`Conversation` visibility without Collaboration overrides in `EntityPermission(UI)`; `Subtask` with `Visibility = 'Private'` under `Team` parent stays hidden from team peers (`R2`); `MeetingLink` supports `Deals` & `Tasks` uniformly; `mj rls reconcile --rebuild-grants` and `--check-grants` pass after raw SQL mutations; `mj app remove bizapps-collaboration` leaves zero orphaned grants on Core tables. |
| Slice 6: `bizapps-sales`, `bizapps-ats`, `bizapps-caliber`, `bizapps-committees`, `bizapps-community` | Declare `EntityAccessPolicy` on `Deal`, `DealTeamMember`, `SalesAccount`, `SalesContact`, `DealPaymentSchedule`; retire `DealArtifactPermissionDelegate`. Add `CompanyID` + `HiringManagerUserID` + `Interviewer` policies on `bizapps-ats`. Migrate Caliber's 58 filters & `SubjectEntityID` links out of `'LegacyRowFilter'` to `'RecordGrant'`. Migrate `Committees` & `Community`, deleting Collaboration TVF coupling & `fnCommunityForumAccess`. | App migrations + declarative `EntityAccessPolicy` / `MaintainClosure` metadata + atomic backfill & `RecordAccessModel = 'RecordGrant'` flip per repo. | Sponsor's reporting-chain & deal-peer matrix (Section 5.2) passes end-to-end on SQL Server & PG across `Deal`, `Activity`, `Comment`, `File`, `RecordArtifact`, `Meeting`, and `Task`; ATS multi-company isolation tests pass; Community & Committees flip `View -> Native`; Caliber exits `'LegacyRowFilter'` cleanly. |
| Slice 7: Remaining Verticals, JS Legacy Removal & Cross-App Parity Suite | Onboard `Contracts`, `Orders`, `Accounting`, `FP&A`, `Issues`, `Contact Center`, `Forms`, `Voting` (Tier-2 projector + `ReconcileAll`), `Secure Messaging`, `Marketing`, `Referrals`, `Sonar`; verify zero entities remain in `'LegacyRowFilter'` and activate/retire transitional Core anchor gating; run cross-app `IT217`-style dual-DB parity & concurrency suite (`>= 100k` grant rows, deep org charts, 20-parallel pool saturation). | App migrations + metadata per remaining vertical repo. | Every adopted vertical entity passes dual-DB `Native / Native` classification, App-vs-DB 6-persona parity, write `BLOCK` parity, `--check-grants` and `--check-rls-templates` zero-drift checks, and p95 latency regression bounds established in Slice 0. |

Optional Future Extension (Post-Slice 7 — Category-3 Unauthenticated `Public` Sessions): Deferred outside Slices 0–7 until an MJ surface emits sessions without `user.ID`; requires opt-in per `Public`-capable entity/role rather than modifying global `RenderUserPresentCheck`, server-only `mj.is_anonymous`, and explicit 0-row tests across `SENSITIVE_RLS_ENTITY_NAMES` for `EMPTY_RLS_SESSION_STAMP` and no-user/no-role callers.

---

## 8. Open Review Questions for Sponsor & Architecture Reviewer

Settled design choices folded into Sections 4–7 above include: 3-state `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with same-transaction backfill-before-flip discipline; query-time `ParentInherit` via `RecordHierarchyClosure` (`O(1)` grant writes) with `ClosureInheritanceCondition` gating private children; indexed computed `RecordUUID` columns on polymorphic link tables preserving `CompositeKey` formats; fixed `MJ: Employees` Entity UUID literal and `RLS_HELPER_VIEW_SOURCE_ENTITIES` exclusion across all rollout modes; excluding `ANONYMOUS_USER_ID` across all 8 branches of `vwUserEffectivePrincipals`; formal `MaxVisibilityTier` constancy per principal type except `PrincipalGroupMember`; structured `ConditionRulesJSON` eliminating SQL strings inside `mj_rls_trigger_exec` triggers; `{{IsAnonymous}}` token + server-stamped `mj.is_anonymous` and dedicated broadcast `EXISTS` keeping `RenderUserPresentCheck` globally fail-closed; single-template anchor filter generation; and retaining lightweight in-memory `AnchorType = 'Field'` FLS.

The remaining open product and operational decisions for review are:

| # | Topic | Options | Recommended Default | Open Question for Sponsor & Architecture Reviewer |
|---|---|---|---|---|
| 1 | Multi-Linked Polymorphic Target Precedence (`RecordGrant` Links) | (A) Any-Granted-Link (`EXISTS`): If an `Internal` `Activity` or `File` links to `Account A` (`CanRead`) and `Deal D` (no access), `Account A` grants read (matching multi-regarding CRM email/meeting behavior).<br/>(B) All-Scoped-Links Must Pass: Require read access on every non-`'Catalog'` linked target (`Deal D` blocks read even if `Account A` is readable). | Option (A) for sibling `'RecordGrant'` targets, with strict sibling `'RecordGrant'`/`'LegacyRowFilter'` blocking on `'Catalog'` links | Confirm whether CRM/shared files linked to both `Contact` and a restricted `Deal` should follow Option (A) (`EXISTS` — relying on `Visibility = 'Private'` or link removal to hide) or Option (B) (restrictive intersection across linked `'RecordGrant'` targets). |
| 2 | Slice 4 `LegacyRowFilter` Cutover Mechanism | (A) Cohort Gate (`--verify-anchor-cutover`): Keep existing Core anchor hook/filter active until `Caliber`, `Voting`, and `Forms` migrate out of `'LegacyRowFilter'`, flipping Core anchors in one clean cutover (Core-only installs without `LegacyRowFilter` targets cut over in Slice 4).<br/>(B) CodeGen-Inlined Legacy `EXISTS`: Enable immediate Slice 4 cutover by having `CodeGenLib` emit one inline `EXISTS` branch per active `'LegacyRowFilter'` target carrying that target's native Read RLS filter. | Option (A) | Should multi-app BizApps deployments hold Core anchor cutover until zero `'LegacyRowFilter'` targets remain (Option (A), zero extra filter complexity) or generate CodeGen-inlined `'LegacyRowFilter'` `EXISTS` branches for immediate Slice 4 cutover (Option (B))? |
| 3 | Tier-2 Reconciler Drift Handling in Production | (A) Check + Alert Only: MJAPI startup / scheduled probe runs `mj rls reconcile --check-grants` read-only and logs errors/metrics on drift for operator `mj rls reconcile --rebuild-grants`.<br/>(B) Scheduled Auto-Heal: Background `MJ: Scheduled Jobs` task automatically executes `IRecordAccessProjector.ReconcileAll(...)` for drifted entities. | Option (A) on startup + Option (B) opt-in per scheduled job | Should production drift after manual SQL edits/imports fail loudly for operator rebuild (faster cold start, deterministic audit trail) or auto-reconcile on a schedule? |
| 4 | Optional Future Redacted-Stub View for Peer Activity | Keep `Private` activities completely hidden from `Deal` peers (`0` rows in base RLS) vs add an Alternate Base View (`vwActivityStubs`) later exposing timestamp/activity-type without subject/notes. | Defer out of Slices 0–7 | Confirm that complete hiding (`0` rows) in base RLS satisfies v6.4 launch requirements and any redacted peer summary stays an optional post-v6.4 Alternate Base View. |
