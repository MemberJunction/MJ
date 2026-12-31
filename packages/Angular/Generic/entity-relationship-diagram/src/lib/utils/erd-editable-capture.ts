import { EntityInfo, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDSet } from '@memberjunction/global';
import {
  BuildErdDiagramDocumentFromCapture,
  type DiagramDocument,
  type ErdCaptureFieldInput,
  type ErdCaptureNodeInput,
  type ErdCaptureScopeInput,
  type ErdForeignKey,
  type InitialViewport,
} from '@memberjunction/diagram-core';

/** Options for converting a live ERD view into an independent editable DiagramDocument. */
export interface BuildAuthorizedErdCaptureOptions {
  Title?: string;
  Description?: string;
  SourceOrigin?: string;
  IncludeSchemaZones?: boolean;
  CapturedAt?: string;
  NodePositions?: Readonly<Record<string, { x: number; y: number; fx?: number | null; fy?: number | null }>>;
  InitialViewport?: InitialViewport;
  ShowFieldDetails?: boolean;
}

/** Result returned by {@link BuildAuthorizedErdCaptureScope}. */
export interface AuthorizedErdCaptureResult {
  CaptureScope: ErdCaptureScopeInput;
  Document: DiagramDocument;
  AuthorizedEntityCount: number;
  AuthorizedForeignKeyCount: number;
}

/**
 * Cancelable event emitted when the user confirms `Save as Editable Diagram`
 * inside `<mj-erd-composite>`.
 */
export interface SaveAsEditableDiagramRequestEvent {
  Title: string;
  IncludeSchemaZones: boolean;
  Entities: EntityInfo[];
  AllEntities: EntityInfo[];
  Document: DiagramDocument;
  AuthorizedEntityCount: number;
  AuthorizedForeignKeyCount: number;
  Cancel?: boolean;
}

/**
 * Builds a viewer-authorized v2 `DiagramDocument` (`Preset: 'erd'`) from a set of
 * `EntityInfo` objects. Strictly removes entities without `CanRead` and fields in
 * `GetEffectiveDeniedReadFields(currentUser)`, and excludes any FK touching a denied field
 * or entity so restricted schema metadata never leaks into saved Library diagrams.
 */
export function BuildAuthorizedErdCaptureScope(
  entities: readonly EntityInfo[],
  allEntities: readonly EntityInfo[],
  currentUser: UserInfo | null | undefined,
  options?: BuildAuthorizedErdCaptureOptions,
): AuthorizedErdCaptureResult {
  const capturedAt = options?.CapturedAt ?? new Date().toISOString();
  const includeZones = options?.IncludeSchemaZones !== false;

  // H1: strictly capture ONLY the explicit visible/filtered entity scope (never fall back to allEntities when empty)
  const entityPool = entities;
  const authorizedEntities: EntityInfo[] = [];
  const authorizedById = new Map<string, EntityInfo>();
  const readableFieldIdsByEntity = new Map<string, UUIDSet>();
  const nodes: ErdCaptureNodeInput[] = [];
  const normalizedPositions = new Map<string, { X: number; Y: number }>();
  if (options?.NodePositions) {
    for (const [rawId, pos] of Object.entries(options.NodePositions)) {
      const x = typeof pos.fx === 'number' && Number.isFinite(pos.fx) ? pos.fx : pos.x;
      const y = typeof pos.fy === 'number' && Number.isFinite(pos.fy) ? pos.fy : pos.y;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        normalizedPositions.set(NormalizeUUID(rawId), { X: Math.round(x), Y: Math.round(y) });
      }
    }
  }

  for (const entity of entityPool) {
    if (currentUser) {
      const perms = entity.GetUserPermisions(currentUser);
      if (!perms.CanRead) continue;
    }

    const entityKey = NormalizeUUID(entity.ID);
    if (authorizedById.has(entityKey)) continue;

    const deniedLower = collectDeniedFieldNamesLower(entity, currentUser);
    const fieldIdSet = new UUIDSet();
    const fields: ErdCaptureFieldInput[] = [];

    for (const field of entity.Fields) {
      if (deniedLower.has(field.Name.trim().toLowerCase())) continue;
      fieldIdSet.Add(field.ID);
      fields.push({
        FieldID: field.ID,
        Name: field.Name,
        Type: formatSqlType(field.Type, field.Length),
        Ordinal: field.Sequence,
        Nullable: field.AllowsNull,
        PrimaryKey: field.IsPrimaryKey,
        Visible: field.IsPrimaryKey || Boolean(field.RelatedEntityID) || fields.length < 10,
      });
    }

    authorizedEntities.push(entity);
    authorizedById.set(entityKey, entity);
    readableFieldIdsByEntity.set(entityKey, fieldIdSet);

    const measuredPos = normalizedPositions.get(entityKey);
    nodes.push({
      EntityID: entity.ID,
      EntityName: entity.Name,
      SchemaName: entity.SchemaName || 'dbo',
      Position: measuredPos,
      Collapsed: options?.ShowFieldDetails === false,
      Fields: fields,
    });
  }

  const foreignKeys = extractAuthorizedForeignKeys(authorizedEntities, authorizedById, readableFieldIdsByEntity);
  const defaultTitle = deriveDefaultErdTitle(authorizedEntities);
  const captureScope: ErdCaptureScopeInput = {
    Title: options?.Title?.trim() || defaultTitle,
    Description:
      options?.Description ??
      `Editable ERD captured from ${authorizedEntities.length} entities and ${foreignKeys.length} relationships.`,
    CapturedAt: capturedAt,
    SourceOrigin: options?.SourceOrigin ?? 'erd-composite',
    Nodes: nodes,
    ForeignKeys: foreignKeys,
    InitialViewport: options?.InitialViewport,
  };

  let document = BuildErdDiagramDocumentFromCapture(captureScope);
  if (!includeZones) {
    document = {
      ...document,
      Groups: [],
      Nodes: document.Nodes.map((node) => ({
        ...node,
        GroupID: undefined,
      })),
    };
  }

  return {
    CaptureScope: captureScope,
    Document: document,
    AuthorizedEntityCount: authorizedEntities.length,
    AuthorizedForeignKeyCount: foreignKeys.length,
  };
}

function collectDeniedFieldNamesLower(entity: EntityInfo, currentUser: UserInfo | null | undefined): Set<string> {
  if (!currentUser) return new Set<string>();
  const denied = entity.GetEffectiveDeniedReadFields(currentUser);
  const result = new Set<string>();
  for (const name of denied) {
    result.add(name.trim().toLowerCase());
  }
  return result;
}

function extractAuthorizedForeignKeys(
  authorizedEntities: readonly EntityInfo[],
  authorizedById: ReadonlyMap<string, EntityInfo>,
  readableFieldIdsByEntity: ReadonlyMap<string, UUIDSet>,
): ErdForeignKey[] {
  const fks: ErdForeignKey[] = [];
  const seen = new Set<string>();

  for (const child of authorizedEntities) {
    const childKey = NormalizeUUID(child.ID);
    const childFields = readableFieldIdsByEntity.get(childKey);
    if (!childFields) continue;

    for (const field of child.Fields) {
      if (!field.RelatedEntityID || !childFields.Has(field.ID)) continue;
      const parentKey = NormalizeUUID(field.RelatedEntityID);
      const parent = authorizedById.get(parentKey);
      if (!parent || parent.PrimaryKeys.length !== 1) continue;
      const parentPk = parent.FirstPrimaryKey; // first-pk-ok: FK target is single-column PK
      const parentFields = readableFieldIdsByEntity.get(parentKey);
      if (!parentFields?.Has(parentPk.ID)) continue;

      const relId = `${childKey}:${NormalizeUUID(field.ID)}->${parentKey}:${NormalizeUUID(parentPk.ID)}`;
      if (seen.has(relId)) continue;
      seen.add(relId);

      fks.push({
        RelationshipID: relId,
        Name: field.Name,
        ChildEntityID: child.ID,
        ParentEntityID: parent.ID,
        Pairs: [{ ChildFieldID: field.ID, ParentFieldID: parentPk.ID }],
        Optional: field.AllowsNull,
        Unique: field.IsUnique,
      });
    }
  }

  return fks;
}

function deriveDefaultErdTitle(entities: readonly EntityInfo[]): string {
  if (entities.length === 1) {
    return `${entities[0].Name} — Editable ERD`;
  }
  const schemas = Array.from(new Set(entities.map((e) => e.SchemaName || 'dbo')));
  if (schemas.length === 1) {
    return `${schemas[0]} Schema — Editable ERD`;
  }
  return 'Entity Relationship Diagram — Editable';
}

function formatSqlType(sqlType: string, length: number): string {
  const clean = (sqlType || 'nvarchar').trim();
  if (length > 0 && /char|binary/i.test(clean) && !clean.includes('(')) {
    return `${clean}(${length})`;
  }
  return clean;
}
