# User Management Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/user-management/`)

Domain-validated actions for onboarding MemberJunction users and employees, assigning roles, checking permissions, and validating email uniqueness. `CreateUserAction` and `CreateEmployeeAction` extend `CreateRecordAction` (`../crud/create-record.action.ts`) to layer domain checks onto standard MJ entity creation.

---

## Action Catalog (5 actions)

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `CreateUserAction` | `CreateUserAction` (extends `CreateRecordAction`) | User fields (name, email, type, optional employee link) | `SUCCESS`, `VALIDATION_ERROR`, `EMAIL_EXISTS`, `INVALID_EMPLOYEE`, `FAILED` | Validates email uniqueness and optional `EmployeeID` link before creation |
| `CreateEmployeeAction` | `CreateEmployeeAction` (extends `CreateRecordAction`) | Employee fields (name, email, company, supervisor) | `SUCCESS`, `VALIDATION_ERROR`, `EMAIL_EXISTS`, `INVALID_COMPANY`, `INVALID_SUPERVISOR`, `FAILED` | Validates email uniqueness, company, and supervisor references |
| `AssignUserRolesAction` | `AssignUserRolesAction` | User ID + single role name or array of role names | `SUCCESS`, `VALIDATION_ERROR`, `ROLES_NOT_FOUND`, `FAILED` | Creates `MJ: User Roles` associations |
| `CheckUserPermissionAction` | `CheckUserPermissionAction` | Permission type (`role` \| `authorization` \| `entity`), target name/action | `SUCCESS`, `PERMISSION_DENIED`, `INVALID_PERMISSION_TYPE`, `ENTITY_NOT_FOUND`, `VALIDATION_ERROR` | Verifies whether `ContextUser` holds a role, authorization, or entity permission |
| `ValidateEmailUniqueAction` | `ValidateEmailUniqueAction` | Email address | `SUCCESS`, `INVALID_EMAIL_FORMAT`, `VALIDATION_ERROR`, `FAILED` | Checks email format and reports whether an existing user owns that email |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const unique = await ActionEngineServer.Instance.RunAction({
    ActionName: 'ValidateEmailUniqueAction',
    Params: [{ Name: 'Email', Value: 'new.hire@example.com' }],
    ContextUser: adminUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [CRUD Actions](../crud/README.md)
