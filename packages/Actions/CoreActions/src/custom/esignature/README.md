# eSignature Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/esignature/`)

Thin action wrappers over `SignatureEngine` (`@memberjunction/esignature`) exposing envelope creation, status polling, executed-document download, and voiding to AI agents and workflows. All four actions inherit from `BaseSignatureAction` (`base-esignature.action.ts`), which ensures `SignatureEngine` is configured and delegates all provider logic to the engine.

---

## Action Catalog

| Action Name | Class Name | Key Parameters | Outputs / Result Codes | Notes |
|---|---|---|---|---|
| `Send Document for Signature` | `SendDocumentForSignatureAction` | `SignatureAccountID`, `Title`, `ArtifactID` / `ArtifactVersionID` or base64 `Documents`, signers, `Message`, `EntityID`, `RecordID`, `SendImmediately` | Delegates to `SignatureEngine` | Sends one or more documents/artifacts for electronic signature |
| `Get Signature Status` | `GetSignatureStatusAction` | `SignatureRequestID` (required) | Output: `Status`; codes: `OK`, `PROVIDER_ERROR` | Polls provider via `SignatureEngine.RefreshStatus` and persists envelope state |
| `Download Signed Document` | `DownloadSignedDocumentAction` | `SignatureRequestID` (required) | Output: downloaded document metadata; codes: `OK`, `PROVIDER_ERROR` | Calls `SignatureEngine.DownloadSigned` and stores the executed copy as a `Signed`-role document |
| `Void Signature Request` | `VoidSignatureRequestAction` | `SignatureRequestID` (required), `Reason` (required) | Output: `Status`; codes: `VOIDED`, `PROVIDER_ERROR` | Cancels an in-flight envelope via `SignatureEngine.Void` |

---

## Configuration Requirements

- Configure an active eSignature provider account (`SignatureAccountID`) in MemberJunction via `@memberjunction/esignature` with valid provider credentials.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const status = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Signature Status',
    Params: [{ Name: 'SignatureRequestID', Value: 'sig-req-uuid' }],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
