import {
  MJGlobal,
  RequiresSubclass,
  StampClassName,
  type ClassRegistration,
} from '@memberjunction/global';
import {
  LogError,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';

/** Default per-plugin timeout (ms) when evaluating or executing a downstream message action. */
export const DEFAULT_MESSAGE_ACTION_TIMEOUT_MS = 4_000; // isolates slow downstream plugins so Inbox never stalls

/** Supported typed input field kinds rendered by Inbox's shared generic action popover. */
export type InboxActionInputFieldType =
  | 'text'
  | 'textarea'
  | 'select'
  | 'checkbox'
  | 'number'
  | 'date';

/** Option item for a `'select'` input field declared on an {@link InboxMessageActionOffer}. */
export interface InboxActionInputFieldOption {
  Value: string;
  Label: string;
  Subtitle?: string;
}

/** Declarative input field schema rendered by Inbox's single shared generic action popover. */
export interface InboxActionInputField {
  Name: string;
  Label: string;
  Type: InboxActionInputFieldType;
  Required?: boolean;
  Placeholder?: string;
  HelpText?: string;
  DefaultValue?: string | number | boolean | null;
  Options?: ReadonlyArray<InboxActionInputFieldOption>;
}

/** Participant descriptor supplied in {@link InboxMessageActionContext}. */
export interface InboxMessageActionParticipant {
  Name?: string | null;
  Address?: string | null;
  Role?: string | null;
}

/** RLS-verified linked record entry already attached to the thread. */
export interface InboxMessageActionLinkedRecord {
  LinkID: string;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName?: string | null;
  LinkType: string;
  State?: string;
}

/** Parameters accepted by {@link InboxMessageActionContext.CreateConfirmedLink}. */
export interface InboxCreateConfirmedLinkParams {
  EntityName: string;
  RecordID: string;
  DisplayName?: string | null;
  MessageID?: string | null;
}

/** Reference to a confirmed `MJ: Inbox Entity Links` row created by a message action. */
export interface InboxCreatedLinkRef {
  LinkID: string;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName?: string | null;
}

/**
 * Principal-scoped context handed to every {@link BaseInboxMessageAction} during both
 * `Evaluate()` and `Execute()`. All thread, message, and link data has already been verified
 * for `ContextUser` under RLS/FLS and `#8324` agent connected-account binding rules.
 */
export interface InboxMessageActionContext {
  Provider: IMetadataProvider;
  ContextUser: UserInfo;
  Thread: MJInboxThreadEntity;
  Message?: MJInboxMessageEntity | null;
  Sender: InboxMessageActionParticipant;
  Participants: ReadonlyArray<InboxMessageActionParticipant>;
  /** All active/confirmed `MJ: Inbox Entity Links` on this thread (already RLS-verified for `ContextUser`). */
  LinkedRecords: ReadonlyArray<InboxMessageActionLinkedRecord>;
  /**
   * Optional server-scoped helper supplied by `InboxService` that creates (or confirms)
   * a private `MJ: Inbox Entity Links` row after verifying live caller read access to the
   * target record under `ContextUser`.
   */
  CreateConfirmedLink?: (params: InboxCreateConfirmedLinkParams) => Promise<InboxCreatedLinkRef>;
}

/** Semantic UI grouping for contextual message action offers. */
export type InboxMessageActionGroup = 'Link' | 'Log' | 'Create' | 'Workflow';

/** Eligible contextual action offer returned by {@link BaseInboxMessageAction.Evaluate}. */
export interface InboxMessageActionOffer {
  OfferID: string;
  ActionKey: string;
  Label: string;
  Subtitle?: string;
  IconClass: string;
  Group: InboxMessageActionGroup;
  Priority: number;
  AppName: string;
  /** Omit for instant 1-click execution; populate for auto-rendered typed input popover. */
  InputFields?: ReadonlyArray<InboxActionInputField>;
}

/** Structured outcome returned by {@link BaseInboxMessageAction.Execute}. */
export interface InboxMessageActionResult {
  Success: boolean;
  Message?: string;
  ErrorMessage?: string;
  RefreshConnectedRecords?: boolean;
  CreatedLinks?: ReadonlyArray<InboxCreatedLinkRef>;
  CreatedRecordEntityName?: string;
  CreatedRecordID?: string;
}

/** Per-plugin isolated error captured during {@link InboxMessageActionRegistry.EvaluateAll}. */
export interface InboxMessageActionEvaluationError {
  ActionKey: string;
  ErrorMessage: string;
}

/** Aggregate result returned by {@link InboxMessageActionRegistry.EvaluateAll}. */
export interface InboxMessageActionEvaluationOutcome {
  Offers: InboxMessageActionOffer[];
  Errors: InboxMessageActionEvaluationError[];
}

/**
 * Axis 5 Plugin Base Class — Contextual Downstream Message & Thread Actions.
 *
 * Any downstream MJ Open App (`bizapps-common`, `bizapps-sales`, `bizapps-orders`, etc.)
 * subclasses `BaseInboxMessageAction`, decorates it with `@RegisterClass(BaseInboxMessageAction, '<ActionKey>')`,
 * and automatically surfaces 1-click or typed-input actions inside MJ Inbox with zero custom
 * GraphQL resolvers, Remotable Operations, or Angular UI code.
 */
@RequiresSubclass()
export abstract class BaseInboxMessageAction {
  public abstract readonly ActionKey: string;
  public abstract readonly AppName: string;
  /**
   * Optional fast-path guard: when non-empty, `Evaluate()` is only invoked if at least one
   * named entity is currently present in `ctx.LinkedRecords` (and registered in metadata).
   */
  public readonly TriggerEntityNames?: ReadonlyArray<string>;

  public abstract Evaluate(
    ctx: InboxMessageActionContext,
  ): Promise<ReadonlyArray<InboxMessageActionOffer>>;

  public abstract Execute(
    ctx: InboxMessageActionContext,
    offerID: string,
    inputs?: Record<string, unknown>,
  ): Promise<InboxMessageActionResult>;
}

StampClassName(BaseInboxMessageAction, 'BaseInboxMessageAction');

const VALID_GROUPS: ReadonlySet<InboxMessageActionGroup> = new Set([
  'Link',
  'Log',
  'Create',
  'Workflow',
]);

const VALID_INPUT_FIELD_TYPES: ReadonlySet<InboxActionInputFieldType> = new Set([
  'text',
  'textarea',
  'select',
  'checkbox',
  'number',
  'date',
]);

function isMessageActionInstance(candidate: unknown): candidate is BaseInboxMessageAction {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const obj = candidate as Partial<BaseInboxMessageAction>;
  return (
    typeof obj.ActionKey === 'string' &&
    obj.ActionKey.trim().length > 0 &&
    typeof obj.AppName === 'string' &&
    typeof obj.Evaluate === 'function' &&
    typeof obj.Execute === 'function'
  );
}

function runWithTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return work;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Message action '${label}' timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function normalizeTriggerEntityNames(
  names: ReadonlyArray<string> | undefined,
): string[] {
  if (!Array.isArray(names) || names.length === 0) {
    return [];
  }
  return names.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0);
}

function matchesTriggerEntities(
  action: BaseInboxMessageAction,
  ctx: InboxMessageActionContext,
): boolean {
  const triggers = normalizeTriggerEntityNames(action.TriggerEntityNames);
  if (triggers.length === 0) {
    return true;
  }
  const linkedEntityNames = new Set(
    ctx.LinkedRecords.map((l) => l.EntityName.trim().toLowerCase()).filter(Boolean),
  );
  if (linkedEntityNames.size === 0) {
    return false;
  }
  for (const trigger of triggers) {
    if (linkedEntityNames.has(trigger)) {
      return true;
    }
  }
  return false;
}

function sanitizeInputFields(
  rawFields: ReadonlyArray<InboxActionInputField> | undefined,
): InboxActionInputField[] | undefined {
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    return undefined;
  }
  const clean: InboxActionInputField[] = [];
  for (const field of rawFields) {
    if (!field || typeof field.Name !== 'string' || !field.Name.trim()) continue;
    if (typeof field.Label !== 'string' || !field.Label.trim()) continue;
    if (!VALID_INPUT_FIELD_TYPES.has(field.Type)) continue;
    clean.push({
      Name: field.Name.trim(),
      Label: field.Label.trim(),
      Type: field.Type,
      ...(typeof field.Required === 'boolean' ? { Required: field.Required } : {}),
      ...(typeof field.Placeholder === 'string' ? { Placeholder: field.Placeholder } : {}),
      ...(typeof field.HelpText === 'string' ? { HelpText: field.HelpText } : {}),
      ...(field.DefaultValue !== undefined ? { DefaultValue: field.DefaultValue } : {}),
      ...(Array.isArray(field.Options)
        ? {
            Options: field.Options.filter(
              (o) => o && typeof o.Value === 'string' && typeof o.Label === 'string',
            ).map((o) => ({
              Value: o.Value,
              Label: o.Label,
              ...(typeof o.Subtitle === 'string' ? { Subtitle: o.Subtitle } : {}),
            })),
          }
        : {}),
    });
  }
  return clean.length > 0 ? clean : undefined;
}

function normalizeOffer(
  raw: InboxMessageActionOffer,
  plugin: BaseInboxMessageAction,
): InboxMessageActionOffer | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const offerId = typeof raw.OfferID === 'string' ? raw.OfferID.trim() : '';
  const label = typeof raw.Label === 'string' ? raw.Label.trim() : '';
  if (!offerId || !label) {
    return null;
  }
  const group: InboxMessageActionGroup = VALID_GROUPS.has(raw.Group) ? raw.Group : 'Workflow';
  const priority = typeof raw.Priority === 'number' && Number.isFinite(raw.Priority) ? raw.Priority : 100;
  const iconClass =
    typeof raw.IconClass === 'string' && raw.IconClass.trim().length > 0
      ? raw.IconClass.trim()
      : 'fa-solid fa-bolt';
  const appName =
    typeof raw.AppName === 'string' && raw.AppName.trim().length > 0
      ? raw.AppName.trim()
      : plugin.AppName;
  const inputFields = sanitizeInputFields(raw.InputFields);

  return {
    OfferID: offerId,
    ActionKey: plugin.ActionKey,
    Label: label,
    ...(typeof raw.Subtitle === 'string' && raw.Subtitle.trim()
      ? { Subtitle: raw.Subtitle.trim() }
      : {}),
    IconClass: iconClass,
    Group: group,
    Priority: priority,
    AppName: appName,
    ...(inputFields ? { InputFields: inputFields } : {}),
  };
}

function validateAndNormalizeInputs(
  offer: InboxMessageActionOffer,
  rawInputs: Record<string, unknown> | undefined,
): { Ok: true; Inputs: Record<string, unknown> | undefined } | { Ok: false; ErrorMessage: string } {
  const fields = offer.InputFields ?? [];
  if (fields.length === 0) {
    // 1-click offers accept no client-supplied inputs; never forward arbitrary unvalidated keys.
    return { Ok: true, Inputs: undefined };
  }

  const provided = rawInputs ?? {};
  const validated: Record<string, unknown> = {};

  for (const field of fields) {
    const rawVal = provided[field.Name] !== undefined ? provided[field.Name] : field.DefaultValue;
    const result = validateSingleInputField(field, rawVal);
    if (result.Ok === false) {
      return result;
    }
    if (result.Value !== undefined) {
      validated[field.Name] = result.Value;
    }
  }

  return { Ok: true, Inputs: validated };
}

function validateSingleInputField(
  field: InboxActionInputField,
  rawVal: unknown,
): { Ok: true; Value: unknown } | { Ok: false; ErrorMessage: string } {
  if (field.Type === 'checkbox') {
    if (rawVal !== undefined && rawVal !== null && typeof rawVal !== 'boolean') {
      return { Ok: false, ErrorMessage: `'${field.Label}' must be a boolean.` };
    }
    const boolVal = rawVal === true;
    if (field.Required && !boolVal) {
      return { Ok: false, ErrorMessage: `'${field.Label}' must be confirmed to continue.` };
    }
    return { Ok: true, Value: boolVal };
  }

  if (field.Type === 'number') {
    if (rawVal === undefined || rawVal === null || rawVal === '') {
      if (field.Required) {
        return { Ok: false, ErrorMessage: `'${field.Label}' is required.` };
      }
      return { Ok: true, Value: undefined };
    }
    const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!Number.isFinite(numVal)) {
      return { Ok: false, ErrorMessage: `'${field.Label}' must be a valid number.` };
    }
    return { Ok: true, Value: numVal };
  }

  const strVal = typeof rawVal === 'string' ? rawVal.trim() : '';
  if (!strVal) {
    if (field.Required) {
      return { Ok: false, ErrorMessage: `'${field.Label}' is required.` };
    }
    return { Ok: true, Value: undefined };
  }

  if (field.Type === 'date') {
    if (!Number.isFinite(Date.parse(strVal))) {
      return { Ok: false, ErrorMessage: `'${field.Label}' must be a valid date.` };
    }
  }

  if (field.Type === 'select') {
    const options = field.Options ?? [];
    const allowed = options.length > 0 && options.some((opt) => opt.Value === strVal);
    if (!allowed) {
      return { Ok: false, ErrorMessage: `Invalid selection for '${field.Label}'.` };
    }
  }

  return { Ok: true, Value: strVal };
}

/**
 * Axis 5 Plugin Registry discovering all registered {@link BaseInboxMessageAction} subclasses
 * via `MJGlobal.Instance.ClassFactory`. Enforces parallel evaluation, `TriggerEntityNames`
 * fast-path filtering, per-plugin timeout & error isolation, and mandatory server-side
 * re-evaluation before executing any offer.
 */
export class InboxMessageActionRegistry {
  private readonly pluginTimeoutMs: number;

  constructor(options?: { PluginTimeoutMs?: number }) {
    this.pluginTimeoutMs =
      typeof options?.PluginTimeoutMs === 'number' && options.PluginTimeoutMs > 0
        ? options.PluginTimeoutMs
        : DEFAULT_MESSAGE_ACTION_TIMEOUT_MS;
  }

  /**
   * Discover all distinct registered {@link BaseInboxMessageAction} plugin instances,
   * selecting the highest-priority registration per normalized key.
   */
  public DiscoverActions(): BaseInboxMessageAction[] {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseInboxMessageAction);
    if (registrations.length === 0) {
      return [];
    }

    const winnersByKey = new Map<string, ClassRegistration>();
    for (const reg of registrations) {
      const normalizedKey = (reg.Key ?? '').trim().toLowerCase();
      if (!normalizedKey) continue;
      const existing = winnersByKey.get(normalizedKey);
      if (!existing || reg.Priority >= existing.Priority) {
        winnersByKey.set(normalizedKey, reg);
      }
    }

    const instances: BaseInboxMessageAction[] = [];
    const seenActionKeys = new Set<string>();
    for (const [regKey, reg] of winnersByKey.entries()) {
      const instance = this.instantiateRegistration(reg, regKey);
      if (!instance) continue;
      const actionKeyLower = instance.ActionKey.trim().toLowerCase();
      if (seenActionKeys.has(actionKeyLower)) continue;
      seenActionKeys.add(actionKeyLower);
      instances.push(instance);
    }
    return instances;
  }

  /**
   * Resolve a single registered {@link BaseInboxMessageAction} by its `ActionKey` (or ClassFactory key).
   * Returns `null` when unregistered — never falls back to instantiating the abstract base class.
   */
  public ResolveByKey(actionKey: string): BaseInboxMessageAction | null {
    const trimmed = actionKey.trim();
    if (!trimmed) {
      return null;
    }
    const directReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseInboxMessageAction, trimmed);
    if (directReg) {
      return this.instantiateRegistration(directReg, trimmed);
    }
    const lower = trimmed.toLowerCase();
    for (const action of this.DiscoverActions()) {
      if (action.ActionKey.trim().toLowerCase() === lower) {
        return action;
      }
    }
    return null;
  }

  /**
   * Evaluate all eligible {@link BaseInboxMessageAction} plugins in parallel with `TriggerEntityNames`
   * fast-path filtering and per-plugin timeout & error isolation.
   */
  public async EvaluateAll(
    ctx: InboxMessageActionContext,
  ): Promise<InboxMessageActionEvaluationOutcome> {
    const plugins = this.DiscoverActions();
    if (plugins.length === 0) {
      return { Offers: [], Errors: [] };
    }

    const eligible = plugins.filter((plugin) => matchesTriggerEntities(plugin, ctx));
    if (eligible.length === 0) {
      return { Offers: [], Errors: [] };
    }

    const settled = await Promise.all(
      eligible.map((plugin) => this.evaluateSinglePlugin(plugin, ctx)),
    );

    const offers: InboxMessageActionOffer[] = [];
    const errors: InboxMessageActionEvaluationError[] = [];
    const seenKeys = new Set<string>();

    for (const outcome of settled) {
      if (outcome.Error) {
        errors.push(outcome.Error);
        continue;
      }
      for (const offer of outcome.Offers) {
        const dedupeKey = `${offer.ActionKey.toLowerCase()}::${offer.OfferID}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        offers.push(offer);
      }
    }

    offers.sort((a, b) => {
      if (a.Priority !== b.Priority) return a.Priority - b.Priority;
      const appCmp = a.AppName.localeCompare(b.AppName);
      if (appCmp !== 0) return appCmp;
      return a.Label.localeCompare(b.Label);
    });

    return { Offers: offers, Errors: errors };
  }

  /**
   * Execute a specific offer on a registered {@link BaseInboxMessageAction}.
   * Re-evaluates eligibility strictly server-side under `ctx.ContextUser` BEFORE executing
   * so tampered or stale client `OfferID` / `Inputs` are always refused.
   */
  public async ExecuteAction(
    ctx: InboxMessageActionContext,
    request: {
      ActionKey: string;
      OfferID: string;
      Inputs?: Record<string, unknown>;
    },
  ): Promise<InboxMessageActionResult> {
    const actionKey = request.ActionKey.trim();
    const offerId = request.OfferID.trim();
    if (!actionKey || !offerId) {
      return {
        Success: false,
        ErrorMessage: 'ActionKey and OfferID are required.',
      };
    }

    const plugin = this.ResolveByKey(actionKey);
    if (!plugin) {
      return {
        Success: false,
        ErrorMessage: `Message action '${actionKey}' is not registered.`,
      };
    }

    if (!matchesTriggerEntities(plugin, ctx)) {
      return {
        Success: false,
        ErrorMessage: `Message action '${plugin.ActionKey}' is not eligible for the current linked records.`,
      };
    }

    const reeval = await this.evaluateSinglePlugin(plugin, ctx);
    if (reeval.Error) {
      return {
        Success: false,
        ErrorMessage: `Failed to verify eligibility for '${plugin.ActionKey}': ${reeval.Error.ErrorMessage}`,
      };
    }

    const matchedOffer = reeval.Offers.find((o) => o.OfferID === offerId);
    if (!matchedOffer) {
      return {
        Success: false,
        ErrorMessage: `Offer '${offerId}' is not eligible for this thread or caller.`,
      };
    }

    const validatedInputs = validateAndNormalizeInputs(matchedOffer, request.Inputs);
    if (validatedInputs.Ok === false) {
      return {
        Success: false,
        ErrorMessage: validatedInputs.ErrorMessage,
      };
    }

    try {
      // Do NOT race Execute() against a short read timeout: abandoning an un-cancellable write
      // causes false failures and duplicate retries while the underlying write still commits.
      const result = await plugin.Execute(ctx, matchedOffer.OfferID, validatedInputs.Inputs);
      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      LogError(`[InboxMessageActionRegistry] Execute failed for '${plugin.ActionKey}': ${errorMessage}`);
      return {
        Success: false,
        ErrorMessage: errorMessage,
      };
    }
  }

  private instantiateRegistration(
    reg: ClassRegistration,
    keyLabel: string,
  ): BaseInboxMessageAction | null {
    try {
      const Ctor = reg.SubClass as new () => unknown;
      if (typeof Ctor !== 'function') {
        return null;
      }
      const instance = new Ctor();
      if (!isMessageActionInstance(instance)) {
        LogError(
          `[InboxMessageActionRegistry] Registration '${keyLabel}' does not implement the BaseInboxMessageAction contract.`,
        );
        return null;
      }
      return instance;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`[InboxMessageActionRegistry] Failed to instantiate '${keyLabel}': ${msg}`);
      return null;
    }
  }

  private async evaluateSinglePlugin(
    plugin: BaseInboxMessageAction,
    ctx: InboxMessageActionContext,
  ): Promise<{ Offers: InboxMessageActionOffer[]; Error?: InboxMessageActionEvaluationError }> {
    try {
      const rawOffers = await runWithTimeout(
        plugin.Evaluate(ctx),
        this.pluginTimeoutMs,
        plugin.ActionKey,
      );
      const normalized: InboxMessageActionOffer[] = [];
      if (Array.isArray(rawOffers)) {
        for (const raw of rawOffers) {
          const clean = normalizeOffer(raw, plugin);
          if (clean) {
            normalized.push(clean);
          }
        }
      }
      return { Offers: normalized };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      LogError(`[InboxMessageActionRegistry] Evaluate failed for '${plugin.ActionKey}': ${errorMessage}`);
      return {
        Offers: [],
        Error: {
          ActionKey: plugin.ActionKey,
          ErrorMessage: errorMessage,
        },
      };
    }
  }
}
