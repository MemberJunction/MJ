# List Management, Materialization & Audience Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/lists/`)

Comprehensive thin wrappers over `@memberjunction/lists` (`ListOperations` and `ListSharing`) covering list CRUD, view/query materialization, set composition, drop-guarded syncing, audience resolution, and sharing/invitations (18 actions + shared `_action-helpers.ts`).

---

## Action Catalog (18 actions)

### Core List & Membership Operations

| Action Name | Class Name | Key Parameters | Outputs | Notes |
|---|---|---|---|---|
| `Create List` | `CreateListAction` | `Name`, `Description`, `EntityName`/`EntityID`, `CategoryID`, initial `RecordIDs` | `ListID`, `ListName`, `RecordsAdded` | Creates list with optional initial records |
| `Add Records to List` | `AddRecordsToListAction` | `ListID`, `RecordIDs`, `SkipDuplicates`, `DefaultStatus`, `AdditionalData` | `TotalRecords`, `Added`, `Skipped`, `Failed`, `Errors` | Additive membership insert |
| `Remove Records from List` | `RemoveRecordsFromListAction` | `ListID`, `RecordIDs`, `FilterByStatus`, `RemoveAll` | `Removed`, `Failed` | Removes targeted or status-filtered members |
| `Get List Records` | `GetListRecordsAction` | `ListID`, `FilterByStatus`, `MaxRecords`, `IncludeRecordDetails`, `OrderBy` | `Records`, `TotalCount`, `ListName`, `EntityName` | Retrieves members with optional full record hydration |
| `Get Record List Membership` | `GetRecordListMembershipAction` | `EntityName`/`EntityID`, `RecordID`, `UserID` | `Lists`, `MembershipDetails`, `Count` | Finds all lists containing a record |
| `Update List Item Status` | `UpdateListItemStatusAction` | `ListID`, `RecordIDs`, `CurrentStatus`, `NewStatus` | `Updated`, `Failed` | Status update for selected or status-matched items |
| `Bulk Update List Item Status` | `BulkUpdateListItemStatusAction` | `ListID`, `NewStatus`, item selectors | `Updated`, `Failed`, `Errors` | Bulk status transition |
| `Move List Members` | `MoveListMembersAction` | `SourceListID`, `TargetListID`, `Mode` (`move` \| `copy`), `ConfirmDrops` | `Added`, `Removed`, `Failed`, `Errors` | Additive insert to target + optional removal from source (`DROP_NOT_CONFIRMED` guard) |

### Materialization, Refresh & Composition

| Action Name | Class Name | Key Parameters | Outputs | Notes |
|---|---|---|---|---|
| `Materialize List From View` | `MaterializeListFromViewAction` | `ViewID`, `ListName`, `RefreshMode`, `CategoryID`, `Description`, `RememberLineage`, `UseSnapshot` | `CreatedListID`, `Added`, `Failed` | Captures User View results into a new List with optional lineage |
| `Create List From Query` | `CreateListFromQueryAction` | `ListName`, `QueryID`/`QueryName` or (`SQL` + `EntityName`), `RefreshMode`, `KeyField`, `RefreshAutomatically`, `Parameters` | `ListID`, `Added`, `Failed`, `SourceQueryID`, `SourceQueryName`, `SourceQueryStatus`, `Refreshes` | Creates a query-backed list that can stay current |
| `Add View Results To List` | `AddViewResultsToListAction` | `ViewID`, `ListID` | `Added`, `Removed`, `Failed` | Strictly additive (never removes existing members) |
| `Refresh List From Source` | `RefreshListFromSourceAction` | `ListID`, `Mode`, `ConfirmDrops` (default `false`) | `Added`, `Removed`, `Failed` | Re-syncs against captured source view; Sync-mode drops fail with `DROP_NOT_CONFIRMED` unless confirmed |
| `Compose Lists` | `ComposeListsAction` | Sources, `Op` (`union` \| `intersection` \| `difference`), optional Target, `ConfirmDrops` | `DeltaToken`, `Add`, `Remove`, `Unchanged`, `Warnings`, `Added`, `Removed`, `Failed` | Preview-only by default when no target is supplied |
| `Resolve Audience` | `ResolveAudienceAction` | `Source` (`AudienceSource`) | `EntityName`, `RecordCount`, `RecordIDs` | Read-only audience preview before [`Send To Audience`](../communication/README.md) |

### Sharing & Invitations

| Action Name | Class Name | Key Parameters | Outputs | Notes |
|---|---|---|---|---|
| `Share List` | `ShareListAction` | `ListID`, `TargetKind` (`user` \| `role`), `TargetID`, `PermissionLevel` | `PermissionID` | Idempotent direct share via `ListSharing.Share` |
| `Unshare List` | `UnshareListAction` | `PermissionID` | — | Soft-revokes (`Status = 'Revoked'`) preserving audit trail |
| `Invite To List` | `InviteToListAction` | `ListID`, `Email`, `Role` (`Editor` \| `Viewer`), `TtlHours` | `InvitationID`, `Token`, `ExpiresAt` | Issues email invitation token for downstream delivery |
| `Revoke List Invitation` | `RevokeListInvitationAction` | `InvitationID` | — | Cancels pending invitation (`INVITATION_ALREADY_USED` if already accepted) |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const preview = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Compose Lists',
    Params: [
        { Name: 'Op', Value: 'intersection' },
        { Name: 'Sources', Value: [{ Kind: 'List', ID: 'list-a' }, { Kind: 'List', ID: 'list-b' }] },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [Communication — Send To Audience](../communication/docs/webhooks-and-messaging.md)
