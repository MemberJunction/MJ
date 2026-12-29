---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Add optional `DelegateEntityName`, `DelegateRecordID`, `LinkToRecord`, and `LinkRole` parameters (and `RecordArtifactID` output) to `GovernedArtifactService.CreateGovernedArtifact` and the `Create Governed Artifact` CoreAction, backed by fail-closed `ArtifactPermissionEngine.ResolveDelegatedRecordPermissions` checks prior to artifact creation (requiring a registered `IArtifactPermissionDelegate` or `MJ: Artifacts` parent for non-system callers, matching `MJArtifactEntityServer.Save`) and best-effort rollback if `LinkArtifactToRecord` fails.
