# Security Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/security/`)

Password strength evaluation and cryptographically generated password utilities powered by `zxcvbn`.

---

## Action Catalog (1 action)

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `Password Strength` | `PasswordStrengthAction` | `Operation` (`check` \| `generate`), `Password`, `UserInputs`, `Requirements`, `Length`, `IncludeUppercase`, `IncludeLowercase`, `IncludeNumbers`, `IncludeSymbols`, `ExcludeAmbiguous` | `PASSWORD_GENERATED`, `MISSING_PASSWORD`, `INVALID_OPERATION`, `INVALID_LENGTH`, `NO_CHARSET`, `REQUIREMENTS_TOO_STRICT`, `OPERATION_FAILED` | Evaluates password entropy/crack times via `zxcvbn` or generates policy-compliant random passwords |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const generated = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Password Strength',
    Params: [
        { Name: 'Operation', Value: 'generate' },
        { Name: 'Length', Value: 20 },
        { Name: 'ExcludeAmbiguous', Value: true },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
