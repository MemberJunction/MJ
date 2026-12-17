import { CompositeKey, EntityInfo, EntityRelationshipInfo, GetIndexRestrictedFieldNames, LogError, LogStatus, OmitDeniedFieldKeys, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJEntityDocumentEntity, MJTemplateContentEntity } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { EntityDocumentTemplateParserBase } from './EntityDocumentTemplateParserBase';
import { EntityDocumentCache } from '../models/EntityDocumentCache';

interface EntityDocumentVirtualProps {
  TemplateText?: string;
  Template?: string;
}

/**
 * First-level subclass of EntityDocumentTemplateParserBase used to parse entity document templates
 * with variables, dotted context paths (__Parent), and functions such as Relationship().
 */
export class EntityDocumentTemplateParser extends EntityDocumentTemplateParserBase {
  /** Convenience factory method to get an instance via ClassFactory, allowing registered subclass overrides */
  public static CreateInstance(): EntityDocumentTemplateParser {
    return MJGlobal.Instance.ClassFactory.CreateInstance<EntityDocumentTemplateParser>(EntityDocumentTemplateParser);
  }

  /**
   * Resolves related records for an entity and recursively renders a child Entity Document over each.
   *
   * @param entityID - ID of the parent entity
   * @param entityRecord - Data of the parent entity record
   * @param ContextUser - Current user info
   * @param relationshipName - Name of the related entity / relationship
   * @param maxRows - Maximum number of related rows to load
   * @param entityDocumentName - Name of the child Entity Document to render over each related row
   * @returns Concatenated rendered output for all related rows, or raw JSON data if no document specified
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected async Relationship(
    entityID: string,
    entityRecord: Record<string, unknown>,
    ContextUser: UserInfo,
    relationshipName: string,
    maxRows: number,
    entityDocumentName: string
  ): Promise<string> {
    // G6 Note: Relationship() loads related entities per parent row. Batch-optimizing
    // related-record loading across multi-row batches is mapped in plans/feature-pipelines-build-plan.md (§3 D12, G6).
    const md = this.ProviderToUse;

    const entityInfo = md.Entities.find((e) => UUIDsEqual(e.ID, entityID));
    if (!entityInfo) {
      throw new Error(`Entity with ID ${entityID} not found.`);
    }

    const re = entityInfo.RelatedEntities.find((r) => r.RelatedEntity === relationshipName);
    if (!re) {
      throw new Error(`Relationship ${relationshipName} not found for entity ${entityInfo.Name}`);
    }

    const obj = await md.GetEntityObject(entityInfo.Name, ContextUser);
    const compositeKey = new CompositeKey();
    compositeKey.LoadFromEntityInfoAndRecord(entityInfo, entityRecord);
    const loadResult = await obj.InnerLoad(compositeKey);
    if (!loadResult) {
      LogError(`Failed to load entity ${entityInfo.Name} with ID ${compositeKey.ToString()}`);
      return '';
    }

    const reData = await obj.GetRelatedEntityDataExt(re, null, maxRows);
    const relatedRows = this.withoutRestrictedRelatedValues(re, reData?.Data ?? [], ContextUser);

    if (relatedRows.length > 0) {
      if (entityDocumentName && entityDocumentName.trim().length > 0) {
        // Resolve child entity document from cache
        const cache = EntityDocumentCache.Instance;
        if (!cache.IsLoaded) {
          await cache.Refresh(false, ContextUser);
        }
        const doc = cache.GetDocumentByName(entityDocumentName);
        if (doc) {
          // Resolve actual template text (C1 fix: never pass the template's name, pass the template's content text)
          const templateText = await this.resolveDocumentTemplateText(doc, ContextUser);
          const parser = EntityDocumentTemplateParser.CreateInstance();
          parser.ProviderOverride = this.ProviderToUse;

          const batchSize = 10;
          const results: string[] = [];

          for (let i = 0; i < relatedRows.length; i += batchSize) {
            const batchPromises = relatedRows.slice(i, i + batchSize).map((data: Record<string, unknown>) => {
              // D14: Child context gains __Parent pointing to the parent data context, chainable to arbitrary depth
              const childRecord: Record<string, unknown> = {
                ...data,
                __Parent: entityRecord,
              };
              return parser.Parse(templateText, re.RelatedEntityID, childRecord, ContextUser);
            });
            const batchResults = await Promise.all(batchPromises);
            results.push(...batchResults);
          }

          return results.map((r) => r + '\n\n').join('');
        } else {
          LogStatus(`Entity Document with name ${entityDocumentName} not found.`);
          return '';
        }
      } else {
        return JSON.stringify({ Relationship: relationshipName, Data: relatedRows });
      }
    } else {
      return '{ No Data for: ' + relationshipName + ' }';
    }
  }

  /**
   * The related rows without the values that must stay out of a derived document. The rendered text is
   * built once and read by many users (an Entity Record Document, autotag content, an inference's
   * context), so two sets of fields are dropped:
   * - the fields the render user may not read, and
   * - the fields some role that can read the related entity may not read, even when the render user
   *   can (the same rule vector sync applies to related rows).
   *
   * The join field (by name and by code name) is kept against the second rule: its value is the parent
   * record's own key. The rows are copied where a value is dropped and never modified.
   */
  protected withoutRestrictedRelatedValues(
    relationship: EntityRelationshipInfo,
    rows: Record<string, unknown>[],
    contextUser: UserInfo
  ): Record<string, unknown>[] {
    const relatedEntity = this.ProviderToUse.Entities.find((e) => UUIDsEqual(e.ID, relationship.RelatedEntityID));
    if (!relatedEntity || rows.length === 0) {
      return rows;
    }
    const restricted = this.relatedFieldsKeptOut(relatedEntity, relationship, contextUser);
    return restricted.size === 0 ? rows : rows.map((row) => OmitDeniedFieldKeys(row, restricted));
  }

  /** The lowercased names of the related entity's fields {@link withoutRestrictedRelatedValues} drops. */
  private relatedFieldsKeptOut(relatedEntity: EntityInfo, relationship: EntityRelationshipInfo, contextUser: UserInfo): Set<string> {
    const restricted = GetIndexRestrictedFieldNames(relatedEntity);
    const joinFieldName = (relationship.RelatedEntityJoinField ?? '').trim().toLowerCase();
    const joinField = relatedEntity.Fields?.find((f) => f.Name.trim().toLowerCase() === joinFieldName);
    restricted.delete(joinFieldName);
    if (joinField?.CodeName) {
      restricted.delete(joinField.CodeName.trim().toLowerCase());
    }
    if (relatedEntity.FieldLevelSecurityApplies) {
      for (const name of relatedEntity.GetDeniedReadFields(contextUser)) {
        restricted.add(name);
      }
    }
    return restricted;
  }

  /**
   * Resolves the template text from an Entity Document.
   * Priority:
   * 1. doc.TemplateText virtual property (MJEntityDocumentEntityExtended)
   * 2. TemplateEngine cached contents for doc.TemplateID
   * 3. RunView on MJ: Template Contents
   */
  public async resolveDocumentTemplateText(doc: MJEntityDocumentEntity, contextUser: UserInfo): Promise<string> {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
    // 1. Virtual property on extended entity subclass if populated
    const virtualDoc = doc as EntityDocumentVirtualProps;
    if (virtualDoc.TemplateText && virtualDoc.TemplateText.trim().length > 0) {
      return virtualDoc.TemplateText;
    }

    // 2. TemplateEngine cached template contents
    if (doc.TemplateID) {
      const cached = TemplateEngineServer.Instance.TemplateContents.filter((tc) =>
        UUIDsEqual(tc.TemplateID, doc.TemplateID)
      );
      if (cached.length > 0) {
        const sorted = cached.sort((a, b) => {
          const aP = a.Priority ?? 0;
          const bP = b.Priority ?? 0;
          return aP - bP;
        });
        if (sorted[0]?.TemplateText) {
          return sorted[0].TemplateText;
        }
      }

      // Warm template cache if needed
      await TemplateEngineServer.Instance.Config(false, contextUser);
      const afterWarm = TemplateEngineServer.Instance.TemplateContents.filter((tc) =>
        UUIDsEqual(tc.TemplateID, doc.TemplateID)
      );
      if (afterWarm.length > 0) {
        if (afterWarm[0]?.TemplateText) {
          return afterWarm[0].TemplateText;
        }
      }

      // 3. Fallback: RunView lookup for template content
      const rv = new RunView();
      const rvResult = await rv.RunView<MJTemplateContentEntity>(
        {
          EntityName: 'MJ: Template Contents',
          ExtraFilter: `TemplateID = '${EscapeSQLString(doc.TemplateID)}'`,
          OrderBy: 'Priority ASC',
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'entity_object',
        },
        contextUser
      );

      if (rvResult.Success && rvResult.Results.length > 0 && rvResult.Results[0].TemplateText) {
        return rvResult.Results[0].TemplateText;
      }
    }

    // Fallback: if doc has a Template property that is string, return it as last resort
    const fallbackTemplate = (doc as EntityDocumentVirtualProps).Template;
    return fallbackTemplate ?? '';
  }
}
