# User and Role Administration Guide

Who may create, change and delete **users**, **roles** and **role assignments** in MemberJunction,
what the server says when it refuses, and how to build an admin screen that works with those rules
instead of discovering them one refusal at a time.

**Audience**: developers building user/role admin UI, anyone writing code that provisions users or
assigns roles, and MJ administrators deciding who should hold which account type.

These rules are enforced on the server, in the entity classes for `MJ: Users`, `MJ: User Roles` and
`MJ: Roles`. They sit **on top of** ordinary entity permissions: a caller still needs `CanCreate` /
`CanUpdate` / `CanDelete` on the entity through one of their roles. The rules below only ever narrow
what those permissions allow — they never grant anything.

> **Related Unified Admin App Guides:** Looking for Agent Computer outbound network policies, Org Ceiling SSRF locks, upload quotas, or swarm dead-drop collusion guards? See the **[Agent Computer Egress Governance Operator Guide](AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md)** (`Admin → System & Dev → Governance & Schema → Agent Egress & Safety`).

---

## 1. The rules at a glance

| Operation | Owner | Non-Owner |
|---|---|---|
| Create a user | Yes | **No** |
| Edit another user's record (including deactivating them) | Yes | **No** |
| Edit own record | Yes | Yes, except `Type`, `Name`, `Email` and the record links (`EmployeeID`, `LinkedRecordType`, `LinkedEntityID`, `LinkedEntityRecordID`) |
| Change any user's `Type` | Yes | **No** |
| Delete a user | Yes (deactivate instead — see §3.4) | **No** |
| Assign a role to a user | Any role | Only a role the caller holds |
| Change an existing assignment | Any | Only if the caller holds both the old role and the new role |
| Remove a role from a user | Any | Only a role the caller holds |
| Create, edit or delete a role | Yes | **No** |
| Create, edit or delete entity, field and row-level permissions, authorization roles or application roles; turn an entity's field-level security on or off | Yes | **No** |
| Demote, deactivate or delete the last active Owner other than the system user | **No** | **No** |
| Give the system user a role that has a field `Deny` | **No** | **No** |
| Take a role off the system user when that loses it field access | **No** | **No** |
| Put a field `Deny` on a role the system user holds | **No** | **No** |

The last-Owner row and the last three rows protect the platform and the server's own account, not
the caller's authority, so they apply to Owners too (§3.3, §6). The access-defining records are
covered in the [Unified Permissions Guide §5.3](UNIFIED_PERMISSIONS_GUIDE.md#53-who-may-change-access-records--owners-only).

---

## 2. Who is an Owner

An Owner is a user whose `MJ: Users.Type` is `'Owner'`. The column has two values, `'User'` and
`'Owner'`. It is a fixed-width `NCHAR` column, so the server compares it trimmed and
case-insensitively; do the same in client code (`user.Type?.trim().toLowerCase() === 'owner'`).

`Type` is what every Owner check in the platform reads, so it is effectively the superuser flag.
Roles do **not** make anyone an Owner, and no role — including `Developer`, `Integration` or
`Administrator` — confers the Owner exemptions in this guide.

The MJ **system user** (the account the server runs its own work as) is seeded with
`Type = 'Owner'`, which is how server-run user and role synchronization passes the Owner-only rules
(§6).

**Why these rules exist at all.** On a baseline install the `Developer` and `Integration` roles hold
unfiltered create, update and delete on `MJ: Users`, `MJ: User Roles` and `MJ: Roles`, and the
entities allow writes through the API. Before these rules, a `Type = 'User'` caller holding only
`Developer` and `UI` could grant itself `Integration`, create a new role, or set its own `Type` to
`'Owner'` — every write passed. Entity permissions and row-level security cannot express "may edit
own row but not this column", so the rules live in the entity classes' save and delete paths.

---

## 3. Users (`MJ: Users`)

### 3.1 Creating a user — Owner only

A non-Owner cannot create a user record at all, whatever its `Type`.

**Why not just "may not create an Owner"?** `Name` has no unique index, and the server resolves its
configured provisioning principals (`contextUserForNewUserCreation`, `contextUserForProvisioning`,
`contextUserForLookup`) by matching `User.Name` first, lowest ID winning. A non-Owner able to insert
users could create rows named to match that setting until one sorted ahead of the real account —
and the server would then act as that user.

**What this means for provisioning.** JWT auto-provisioning and magic-link provisioning create
users as the user their setting names. When unset, the setting falls back to the system user and
then the lowest-ID active Owner, so a default install is unaffected. **If a deployment points either
setting at a non-Owner** (by `Name` or `Email`), provisioning fails at the save with the create
refusal below — loudly, rather than creating users as that non-Owner. Point it at an Owner.

### 3.2 Editing a user

For a non-Owner caller, on an existing record:

- **Only their own record.** Ownership is compared against the record's `ID` as it was loaded, not
  whatever `ID` the object holds at save time, so rewriting `ID` does not get around it. If the
  loaded identity cannot be established the save is refused (fails closed). This also means a
  non-Owner **cannot deactivate another user** — that is an edit to another user's record.
- **`Type` is frozen.** Any change is either self-promotion to Owner or demoting someone else.
- **`Name` is frozen.** It is the login identifier (auto-provisioning sets `Name` to the email
  address) and the value principal resolution matches first, so renaming yourself to the configured
  principal's name would redirect which user the server acts as. `FirstName`, `LastName` and
  `Title` are the display fields.
- **`Email` is frozen.** It is a verified identity anchor that server-side authorization checks
  rely on (meeting host/attendee matching, delegation subject resolution), so only an Owner or a
  server provisioning flow may change it.

- **The record links are frozen**: `EmployeeID`, `LinkedRecordType`, `LinkedEntityID` and
  `LinkedEntityRecordID`. Row-level security filters can scope rows through `{{UserEmployeeID}}` and
  `{{UserLinkedEntityRecordID}}`, so repointing your own link could expose another person's records.

Every other column on their own record stays editable by a non-Owner who has `CanUpdate`:
`FirstName`, `LastName`, `Title`, `UserImageURL`, `UserImageIconClass`, `IsActive` and `IsTemplate`.

Several refusals can apply at once — a non-Owner renaming another user gets both the
"own record" and the `Name` message.

### 3.3 Owners

Owners are exempt from all of §3. They may create users, edit any field on any user (including
`Type`, `Name` and `Email`), and delete users.

**The last-Owner rule applies to Owners too.** No save or delete may leave the platform without an
active Owner other than the system user — demoting, deactivating or deleting that last Owner is
refused with *"At least one active Owner other than the system user is required. Make another user
an Owner before demoting, deactivating or deleting this one."* The rule also refuses when it cannot
read the count. It only blocks a change from one such Owner to none, so a deployment that never had
a human Owner is not affected by unrelated writes.

The server does **not** stop an Owner from changing the system user's `Type`. That is legitimate in
principle and dangerous in practice — a system user that is no longer an Owner makes user/role sync
and provisioning fail (§6.1). Admin UI should confirm it explicitly.

### 3.4 Deleting a user — Owner only, and prefer deactivation

A non-Owner cannot delete any user record, including their own. MJ deactivates users by setting
`IsActive = false`; it does not delete them. An unguarded delete would let a non-Owner remove any
account, Owners included — the very accounts every exemption here depends on. Owners can delete,
but deactivation keeps the record, its history and its references intact.

---

## 4. Role assignments (`MJ: User Roles`)

### 4.1 The rule: a non-Owner may only grant, move or revoke a role they hold

| Operation by a non-Owner | Allowed when |
|---|---|
| Create an assignment (any user, including themselves) | The caller holds `RoleID` |
| Update an assignment | The caller holds the **new** `RoleID` **and** the **previous** `RoleID` |
| Delete an assignment | The caller holds the assignment's `RoleID` |

- `UserID` is deliberately not frozen: moving a held-role grant from one user to another stays
  within the caller's own authority.
- A caller with no roles can assign nothing.
- If the previous `RoleID` of an edited assignment cannot be established, the save is refused.

**Why this rule.** Unlike `User.Type`, role assignment has real non-Owner uses — delegated
administration, directory/group sync, onboarding automation. "Only roles you hold" is the weakest
rule that still closes elevation completely, because it is a ceiling: whatever a non-Owner hands out
is authority they already had, so no sequence of calls lets anyone exceed their own grant. The
previous-role check matters because moving an assignment off a role is a revocation; without it a
non-Owner could strip anyone of any role by re-pointing the row.

**A consequence chosen knowingly.** Because revocation shares the granting ceiling, a non-Owner may
remove **any** user's assignment of a role the caller also holds — including an Owner's. That is not
elevation (Owner authority lives in `User.Type`, not in a role), it is reversible by an Owner, and it
is recorded in Record Changes. Restricting revocation to the caller's own row would break delegated
administration.

Owners may assign, change and remove any role for any user — subject only to the system-user rules
in §6.

### 4.2 Magic-link sessions

A magic-link session's synthesized roles count as roles held, so it is measured by the same rule.
Such a session still needs `CanCreate` on `MJ: User Roles` to reach the rule, which the
`Magic Link Baseline` role does not grant.

---

## 5. Roles (`MJ: Roles`)

A non-Owner cannot create, change or delete a role — the whole operation, not selected fields, and
even a save that changes nothing is refused. Every field on a role carries authority:

- `Name` is what user/role synchronization matches roles by, and what Explorer resolves role links
  against, so renaming a role redirects which role a sync lands on.
- `DirectoryID` maps an external directory group to the role.
- `SQLName` decides which database role CodeGen grants object rights to on every regenerated view
  and procedure.
- Creating a role is step one of "create a role, grant it to myself, give it permissions".
- Deleting a role removes it from every user who holds it.

Freezing only those columns was considered and declined: the list would have to be re-derived every
time a column is added, to keep `Description` writable.

---

## 6. The system user

The system user is a fixed-ID account seeded with `Type = 'Owner'`. The server runs background work
as it: it pre-warms the shared engine caches at startup, and in task mode (job and agent runners) it
is often the first caller to load an engine, which configures that engine for the whole process.

### 6.1 Its Owner status is load-bearing

`SyncRoles`, `SyncUsers` and `SyncRolesAndUsers` require the system user and run as it, so they pass
the Owner-only rules on a default install. **If a deployment's system user is not an Owner, those
mutations fail closed at the save**, as do provisioning paths that resolve to it. Keep it an Owner.

### 6.2 Field-access rules — no Owner exemption

There is **no user exempt from a field `Deny` at runtime**, the system user included: its field
access comes from ordinary `Allow` rows on the standard roles it holds (UI, Developer, Integration).
Engine caches are process-wide and shared across users, so a field-restricted system user would
leave partially loaded records in a cache everyone reads, with nothing pointing back at the cause.

MJ therefore guards the **configuration** that would restrict it. These apply to every caller,
Owners included, and to `ReplayOnly` saves:

| Write | Refused when |
|---|---|
| Assign a role to the system user (`MJ: User Roles` create, or re-point onto it) | The role carries a `Deny` on any field, any verb, on any entity — even one with field security switched off |
| Remove a role from the system user (`MJ: User Roles` delete, or re-point off it) | The roles it keeps would no longer grant a field it can use now |
| Add or edit a field rule (`MJ: Entity Field Permissions`) | It is a `Deny` on a role the system user holds |
| Edit or delete a field rule | It would remove the system user's last `Allow` on a field |
| Any two of the above in one transaction group | Either concerns the system user — save them one at a time |

Only a `Deny` blocks an assignment: `Allow` grants and `No Access` is neutral, so refusing those would
make field security impossible to enable. The guards read the system user's roles and rules from the
database, not caches, so two quick saves cannot each pass against state the other has not reached.
If that read fails, the write is refused. When the user cache is cold (no system user resolved yet),
the checks stand down and a startup sweep logs any field the system user has lost.

The full model is in [Field-Level Security Guide §1.4](FIELD_LEVEL_SECURITY_GUIDE.md#14-nobody-is-exempt).

### 6.3 Impersonation

Owner accounts and the system user cannot be impersonation targets, and no impersonation session may
read or write `MJ: Users`, `MJ: Roles`, `MJ: User Roles` or the other identity and permission
entities. See the [User Impersonation Guide](USER_IMPERSONATION_GUIDE.md).

---

## 7. Where the rules hold

- **Every write path.** The checks run inside the entity's `Validate()`, `Save()` and `Delete()`, so
  they hold for GraphQL, REST, Remote Operations, the Create/Update/Delete Record actions, metadata
  sync and scripts, and for any role a deployment invents.
- **`ReplayOnly` cannot switch them off.** `ReplayOnly` skips `Validate()` but still writes, so a
  non-Owner's `ReplayOnly` save on any of the three entities is refused outright. Owners may replay.
- **Transaction groups are all-or-nothing.** If the server refuses any item, it submits nothing and
  returns each refused item's reason on that item's `LatestResult`. Items it did not single out
  carry the provider's placeholder (`'Transaction failed'` / `'Transaction failed to commit'`).
- **`Assign User Roles` action.** Assigns atomically as its context user; one unheld role fails the
  whole batch with the refusal message. Automation running as a non-Owner must hold every role it
  grants.

### What these rules do not cover

- **The records that fill roles with authority** — entity, field and row-level permissions,
  authorization roles and application roles — are covered by a separate Owner-only rule, described in
  the [Unified Permissions Guide §5.3](UNIFIED_PERMISSIONS_GUIDE.md#53-who-may-change-access-records--owners-only).
- **No guard on an Owner editing the system user** (§3.3).
- **Server code running with no user** is not refused by these checks; the ordinary permission check
  refuses it instead.

---

## 8. Refusal messages

A refused `Save()` or `Delete()` returns `false`; the reason is in
`entity.LatestResult.CompleteMessage`. Refusals raised in `Validate()` also arrive as structured
entries in `LatestResult.Errors` naming a field (the **Field** column), which forms use to highlight
the control. Refusals raised in `Save()`/`Delete()` carry the message only.

### `MJ: Users`

| When | Field | Message |
|---|---|---|
| Non-Owner creates a user | `ID` | `Only an Owner may create a user record.` |
| Non-Owner changes `Type` | `Type` | `Only an Owner may set or change a user's Type. Type is the column MJ's Owner checks read, so changing it grants platform-superuser access.` |
| Non-Owner edits another user's record | `ID` | `You may only modify your own user record. Changing another user's record requires an Owner.` |
| Loaded identity unknown | `ID` | `Could not determine this record's pre-save identity, so ownership cannot be verified. Refusing to save rather than risk permitting an edit to another user's row.` |
| Non-Owner changes `Name` | `Name` | `Only an Owner may change a user's Name. Name is the identifier MJ's configured-principal resolution matches against, so changing it can redirect which user the server acts as. Update FirstName, LastName or Title instead.` |
| Non-Owner changes `Email` | `Email` | `Only an Owner may change a user's Email address.` |
| Non-Owner deletes a user | — | `Only an Owner may delete a user record. MJ deactivates users via IsActive rather than deleting them.` |
| Non-Owner `ReplayOnly` save | — | `Only an Owner may perform a ReplayOnly save on a user record. ReplayOnly bypasses validation, which is where this entity's privilege-elevation invariants are enforced.` |

### `MJ: User Roles`

| When | Field | Message |
|---|---|---|
| Non-Owner assigns an unheld role | `RoleID` | `You may only assign a role that you hold yourself. Assigning a role you do not hold would grant authority you were not given. Ask an Owner to make this assignment.` |
| Non-Owner edits an assignment of an unheld role | `RoleID` | `You may only change an assignment of a role that you hold yourself. This assignment currently grants a role you do not hold, so changing it would revoke authority you were never granted.` |
| Previous role unknown | `RoleID` | `Could not determine which role this assignment previously granted, so it cannot be checked against your own roles. Refusing to save rather than risk changing a grant you were not entitled to change.` |
| Non-Owner removes an unheld role | — | `You may only revoke a role that you hold yourself. Revoking a role you do not hold would let you strip authority you were never granted. Ask an Owner to make this change.` |
| Non-Owner `ReplayOnly` save | — | `Only an Owner may perform a ReplayOnly save on a user-role assignment. ReplayOnly bypasses validation, which is where this entity's role-elevation invariants are enforced.` |
| Role with a `Deny` given to the system user | `RoleID` (when caught in `Validate()`) | Begins `This role denies access to at least one field (on <entities>), so it cannot be assigned to the MJ system user.` |
| Removal costs the system user field access | — | Begins `Removing this role from the MJ system user would leave it unable to use <n> field(s) (<Entity.Field, …>).` |
| Re-point whose previous user/role is unknown | — | Begins `Could not determine which user and role this assignment granted before the edit` |
| System-user check could not read the database | — | Begins `Could not check this change against the MJ system user's field access, so it was not saved.` |

### `MJ: Roles`

| When | Field | Message |
|---|---|---|
| Non-Owner creates a role | `ID` | `Only an Owner may create a role. Roles are the containers MJ expresses authority in, so creating one is the first step in granting authority that was not given.` |
| Non-Owner saves an existing role | `ID` | `Only an Owner may change a role. A role's Name is what user/role synchronization matches on, its DirectoryID maps an external directory group to this role, and its SQLName decides which database role CodeGen grants object rights to — so editing any of them redirects authority.` |
| Non-Owner deletes a role | — | `Only an Owner may delete a role. Deleting one removes it from every user who holds it.` |
| Non-Owner `ReplayOnly` save | — | `Only an Owner may perform a ReplayOnly save on a role. ReplayOnly bypasses validation, which is where this entity's role-elevation invariants are enforced.` |

### System-user field rules and transaction groups

| When | Message |
|---|---|
| `Deny` on a role the system user holds (`MJ: Entity Field Permissions`) | Begins `Role '<role>' is held by the MJ system user, so it cannot carry a Deny on any field.` |
| Edit/delete removes the system user's last `Allow` | Begins `This change would leave the MJ system user unable to <read/update/create> field '<field>' on '<entity>'.` |
| Two guarded system-user writes in one transaction group | Begins `This transaction group changes the MJ system user's roles or field rules together with another role assignment or field rule.` |

Match on the stable opening words if you must, but prefer showing the message as-is — the full text
explains the fix.

---

## 9. Building admin UI against these rules

The server checks are in `@memberjunction/core-entities-server`, which does not load in the browser.
A browser save passes local validation and is refused only when it reaches the server, so the UI has
to know the rules up front. Read the current user from `Metadata.CurrentUser` (`Type`, and
`UserRoles[].RoleID`), and compare role IDs with `UUIDsEqual` — the same ID arrives in different
casing from different sources.

**Hide or disable what the user cannot do, and say why.**
- Non-Owner: no "New user", no "Delete user", no edit or activate/deactivate on any user but
  themselves. On their own record, show `Type`, `Name` and `Email` read-only with a short note
  ("Only an Owner can change this").
- Non-Owner: the roles screen is read-only — no create, edit or delete.
- Offer "Delete user" to Owners only behind a confirmation that recommends deactivating instead.
- Ask for confirmation when an Owner demotes or deactivates an Owner, and when anyone edits the
  system user.

**Filter role pickers.**
- For a non-Owner, offer only roles in their own `UserRoles` when assigning, and show the remove
  control only on assignments of those roles. Show other assignments as read-only rather than hiding
  them, so the user can see why.
- When the target is the system user, warn that roles carrying a field `Deny` cannot be assigned and
  that removing a role may be refused.

**Treat a refusal as a message, not a page error.** `Save()` and `Delete()` return `false` for a
refusal; they do not throw. Show `LatestResult.CompleteMessage` next to the action (and paint any
field named in `LatestResult.Errors`), keep the dialog open, and leave the rest of the page working.
Reserve the error page for transport failures.

**Batch operations.** Bulk role assignment in a transaction group is all-or-nothing: on failure, list
each item whose `LatestResult.CompleteMessage` is not the provider placeholder (`'Transaction
failed'` / `'Transaction failed to commit'`), labelled with the user it was for, and say nothing was
saved. Explorer's `ServerRefusalReasons` in
`packages/Angular/Explorer/explorer-settings/src/lib/user-management/transaction-group-refusals.ts`
does exactly this. Do not put two system-user role or field-rule changes in one group — save them
one at a time.

**Check every `Save()` return when enrolling.** In a transaction group, `Save()` reports enrolment,
not the write. A row refused client-side returns `false` and is not enrolled; ignoring that return
makes an all-refused batch submit an empty group and report success.

---

## 10. Where to look

| What | File |
|---|---|
| User rules | `packages/MJCoreEntitiesServer/src/custom/MJUserEntityServer.server.ts` |
| Role-assignment rules and system-user role guard | `packages/MJCoreEntitiesServer/src/custom/MJUserRoleEntityServer.server.ts` |
| Role rules | `packages/MJCoreEntitiesServer/src/custom/MJRoleEntityServer.server.ts` |
| System-user field-rule guard | `packages/MJCoreEntitiesServer/src/custom/MJEntityFieldPermissionEntityServer.server.ts`, `systemUserGuardState.ts` |
| Tests (clearest statement of intent) | `packages/MJCoreEntitiesServer/src/__tests__/MJUserEntityServer.test.ts`, `MJUserRoleEntityServer.test.ts`, `MJUserRoleEntityServer.systemUserRepoint.test.ts`, `MJRoleEntityServer.test.ts`, `fieldSecurity.systemUserGuard*.test.ts` |
| Transaction-group refusal reporting | `packages/MJServer/src/resolvers/TransactionGroupResolver.ts` |
| Provisioning principal settings | `packages/MJServer/src/config.ts`, `packages/MJServer/src/auth/principals.ts` |

---

## Related Guides & Package References

- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md) — How roles feed into authorizations and entity permissions
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Configuring role-based field visibility and editability
- [Magic Link Access Guide](MAGIC_LINK_GUIDE.md) — Provisioning external app-scoped users
- [User Impersonation Guide](USER_IMPERSONATION_GUIDE.md) — Previewing the app as another user
- [User Connected Accounts & OAuth Architecture](USER_CONNECTED_ACCOUNTS_GUIDE.md) — Managing per-user OAuth credentials and external accounts
- [`packages/MJServer/README.md`](../packages/MJServer/README.md) — Auth middleware and user provisioning config
