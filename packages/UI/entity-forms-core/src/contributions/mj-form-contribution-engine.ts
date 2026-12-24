import type { BaseEntity, EntityInfo, UserInfo } from '@memberjunction/core';
import { FormContributionOutranks, FormPanelHideSettingKey, MJEntityFormContributionEntity, ParseHiddenFormPanelKeys, UserInfoEngine } from '@memberjunction/core-entities';
import {
  FilterHiddenByKey,
  FormatFieldValue,
  IsFieldValueEmpty,
  SlotDisplayOrder,
  type DeclarativeFormContribution,
  type DeclarativeKpiItem,
  type FormFieldSchema,
  type FormPanelSlot,
  type FormSectionSchema,
  type IFormLayoutSchema,
} from '@memberjunction/forms-core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJFormSchemaAdapter } from '../schema/mj-form-schema-adapter.js';

export type ContributionScopeLevel = NonNullable<MJEntityFormContributionEntity['Scope']>;

export interface MJContributionCandidate {
  ContributionKey: string;
  Source: 'class' | 'metadata' | 'declarative';
  Scope: ContributionScopeLevel;
  Priority: number;
  Slot: FormPanelSlot;
  SortKey: number;
  Title: string;
  EntityNames?: readonly string[];
  RelatedEntityName?: string;
  ReplacesSectionKey?: string;
  ReplacesFieldNames?: readonly string[];
  Declarative?: DeclarativeFormContribution;
}

export interface EvaluatedKpiItem {
  Key: string;
  Label: string;
  DisplayValue: string;
  Icon?: string;
  Tone: NonNullable<DeclarativeKpiItem['Tone']>;
}

/**
 * Headless L2 contribution resolution and declarative contribution evaluator.
 * Enforces Field-Level Security on every field read in KPI strips and embedded displays.
 */
export class MJFormContributionEngine {
  public static ResolveWinners(
    entityName: string,
    candidates: readonly MJContributionCandidate[],
    hiddenKeys: readonly string[] = [],
  ): MJContributionCandidate[] {
    const applicable = candidates.filter((candidate) =>
      MJFormContributionEngine.MatchesEntity(candidate, entityName),
    );

    const winnersByKey = new Map<string, MJContributionCandidate>();
    for (const candidate of applicable) {
      const existing = winnersByKey.get(candidate.ContributionKey);
      if (!existing) {
        winnersByKey.set(candidate.ContributionKey, candidate);
        continue;
      }
      if (MJFormContributionEngine.Outranks(candidate, existing)) {
        winnersByKey.set(candidate.ContributionKey, candidate);
      }
    }

    const winners = Array.from(winnersByKey.values());
    const visible = FilterHiddenByKey(winners, hiddenKeys, (item) => item.ContributionKey);

    return [...visible].sort((a, b) => {
      const orderDiff = SlotDisplayOrder(a.Slot, a.SortKey) - SlotDisplayOrder(b.Slot, b.SortKey);
      if (orderDiff !== 0) return orderDiff;
      return a.ContributionKey.localeCompare(b.ContributionKey);
    });
  }

  public static ReadUserHiddenPanelKeys(entityName: string): string[] {
    try {
      const settingKey = FormPanelHideSettingKey(entityName);
      const raw = UserInfoEngine.Instance.GetSetting(settingKey);
      return ParseHiddenFormPanelKeys(raw);
    } catch {
      return [];
    }
  }

  public static Outranks(a: MJContributionCandidate, b: MJContributionCandidate): boolean {
    if (a.Source === 'metadata' && b.Source === 'metadata') {
      return FormContributionOutranks(
        { Scope: a.Scope, Precedence: a.Priority },
        { Scope: b.Scope, Precedence: b.Priority },
      );
    }
    const scopeRank = (s: ContributionScopeLevel): number =>
      s === 'User' ? 3 : s === 'Role' ? 2 : 1;
    const rankDiff = scopeRank(a.Scope) - scopeRank(b.Scope);
    if (rankDiff !== 0) return rankDiff > 0;
    return a.Priority > b.Priority;
  }

  public static MatchesEntity(candidate: MJContributionCandidate, entityName: string): boolean {
    if (!candidate.EntityNames || candidate.EntityNames.length === 0) {
      return true;
    }
    const target = entityName.trim().toLowerCase();
    return candidate.EntityNames.some((name) => {
      const n = name.trim().toLowerCase();
      return n === '*' || n === target;
    });
  }

  /** Collects replaced section keys and a map of lowercase fieldName -> claiming contribution key. */
  public static CollectReplacements(winners: readonly MJContributionCandidate[]): {
    HiddenSectionKeys: string[];
    ClaimedFieldNames: string[];
    ClaimedFieldsMap: Map<string, string>;
  } {
    const hiddenSectionKeys = new Set<string>();
    const claimedFieldNames = new Set<string>();
    const claimedFieldsMap = new Map<string, string>();

    for (const winner of winners) {
      if (winner.ReplacesSectionKey) {
        hiddenSectionKeys.add(winner.ReplacesSectionKey);
      }
      if (winner.ReplacesFieldNames) {
        for (const fieldName of winner.ReplacesFieldNames) {
          claimedFieldNames.add(fieldName);
          claimedFieldsMap.set(fieldName.toLowerCase(), winner.ContributionKey);
        }
      }
    }

    return {
      HiddenSectionKeys: Array.from(hiddenSectionKeys),
      ClaimedFieldNames: Array.from(claimedFieldNames),
      ClaimedFieldsMap: claimedFieldsMap,
    };
  }

  public static FromDeclarative(
    contributions: readonly DeclarativeFormContribution[],
  ): MJContributionCandidate[] {
    return contributions.map((item) => ({
      ContributionKey: item.Key,
      Source: 'declarative',
      Scope: 'Global',
      Priority: item.Priority ?? 0,
      Slot: item.Slot,
      SortKey: item.SortKey ?? 0,
      Title: item.Title,
      EntityNames: item.EntityNames,
      ReplacesSectionKey: item.ReplacesSectionKey,
      ReplacesFieldNames: item.ReplacesFieldNames,
      Declarative: item,
    }));
  }

  /**
   * Evaluates a declarative KPI strip against a live `BaseEntity` and form schema,
   * strictly enforcing Field-Level Security (`CanUserReadField` + schema presence).
   */
  public static EvaluateKpiStrip(
    items: readonly DeclarativeKpiItem[],
    record: BaseEntity,
    schema: IFormLayoutSchema,
    contextUser?: UserInfo | null,
  ): EvaluatedKpiItem[] {
    return items.map((item): EvaluatedKpiItem => {
      let displayValue = '';

      if (item.FieldName) {
        const readable = MJFormContributionEngine.ReadFormattedFieldValue(
          item.FieldName,
          record,
          schema,
          contextUser,
        );
        displayValue = readable ?? '—';
      } else {
        displayValue = MJFormContributionEngine.formatKpiValue(item.StaticValue, item);
      }

      return {
        Key: item.Key,
        Label: item.Label,
        DisplayValue: displayValue || '—',
        Icon: item.Icon,
        Tone: item.Tone ?? 'default',
      };
    });
  }

  /**
   * Reads and formats a single field from `record` ONLY when it is present in `schema`
   * AND passes `MJFormSchemaAdapter.CanUserReadField`. Returns `null` when denied/absent.
   */
  public static ReadFormattedFieldValue(
    fieldName: string,
    record: BaseEntity,
    schema: IFormLayoutSchema,
    contextUser?: UserInfo | null,
  ): string | null {
    const fieldSchema = MJFormContributionEngine.findSchemaField(schema, fieldName);
    if (!fieldSchema) return null;

    const fieldInfo = record.EntityInfo.Fields.find(
      (f) => f.Name.toLowerCase() === fieldName.toLowerCase(),
    );
    if (!fieldInfo) return null;

    if (!MJFormSchemaAdapter.CanUserReadField(fieldInfo, record.EntityInfo, contextUser)) {
      return null;
    }

    const rawValue = record.Get(fieldInfo.Name);
    const formatted = FormatFieldValue(fieldSchema, rawValue);
    return formatted.length > 0 ? formatted : '—';
  }

  public static IsIsaChildEntity(entityInfo: EntityInfo, isaChildEntityIDs: readonly string[]): boolean {
    return isaChildEntityIDs.some((childId) => UUIDsEqual(childId, entityInfo.ID));
  }

  private static findSchemaField(schema: IFormLayoutSchema, fieldName: string): FormFieldSchema | undefined {
    const sections: readonly FormSectionSchema[] = schema.SystemSection
      ? [...schema.Sections, schema.SystemSection]
      : schema.Sections;
    for (const sec of sections) {
      const found = sec.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
      if (found) return found;
    }
    return undefined;
  }

  private static formatKpiValue(rawValue: unknown, item: DeclarativeKpiItem): string {
    if (IsFieldValueEmpty(rawValue)) return '—';
    const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (item.Format === 'currency' && !Number.isNaN(num)) {
      const sym = item.CurrencySymbol ?? '$';
      return `${sym}${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (item.Format === 'percent' && !Number.isNaN(num)) {
      return `${num.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
    }
    if (item.Format === 'number' && !Number.isNaN(num)) {
      return num.toLocaleString();
    }
    return String(rawValue);
  }
}
