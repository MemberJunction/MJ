/**
 * Lightweight mobile stub for `@memberjunction/artifacts-core`.
 *
 * `packages/MJCoreEntities` imports diagram frozen-block projection and artifact
 * type-chain helpers from `@memberjunction/artifacts-core`. MobileApp keeps
 * `@memberjunction/core-entities` in Hermes while excluding desktop/server artifact
 * engines; exporting inert fail-closed stubs satisfies Metro named-import resolution
 * without bundling desktop diagram/office engines into Hermes.
 */
const MAX_FROZEN_SCENE_BYTES = 2 * 1024 * 1024;
const WORKFLOW_CANONICAL_PAGE_ID = 'workflow-main';

function BuildBlockIdentityBinding() {
  return '';
}

function ComputeFrozenSnapshotHash() {
  return '';
}

function IsProtectedDiagramArtifactBlock() {
  return false;
}

function NormalizeProtectedDiagramLeafType() {
  return null;
}

function ProjectDiagramForFreeze() {
  return null;
}

function ResolveFrozenSnapshotSigningSecret() {
  return '';
}

function ValidateFrozenBlockSnapshot() {
  return { Valid: false, Errors: ['Frozen snapshot verification is unavailable on mobile.'] };
}

function ValidateFrozenDiagramScenePayload() {
  return { Valid: false, Errors: ['Frozen diagram validation is unavailable on mobile.'] };
}

function VerifyProtectedDiagramFrozenBlock() {
  return { Valid: false, Errors: ['Frozen diagram verification is unavailable on mobile.'] };
}

function ResolveArtifactCapabilityPolicy() {
  return null;
}

function ResolveArtifactTypeChain() {
  return [];
}

module.exports = {
  MAX_FROZEN_SCENE_BYTES,
  WORKFLOW_CANONICAL_PAGE_ID,
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  IsProtectedDiagramArtifactBlock,
  NormalizeProtectedDiagramLeafType,
  ProjectDiagramForFreeze,
  ResolveFrozenSnapshotSigningSecret,
  ValidateFrozenBlockSnapshot,
  ValidateFrozenDiagramScenePayload,
  VerifyProtectedDiagramFrozenBlock,
  ResolveArtifactCapabilityPolicy,
  ResolveArtifactTypeChain,
};
