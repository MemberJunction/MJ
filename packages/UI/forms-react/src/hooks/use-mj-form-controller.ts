import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { FieldRenderDescriptor, FormConfigSpec } from '@memberjunction/forms-core';
import {
  MJFieldController,
  MJFormChromeController,
  MJFormController,
  type MJFieldLookupState,
  type MJFormChromeOptions,
  type MJFormChromeSnapshot,
  type MJFormStateSnapshot,
} from '@memberjunction/entity-forms-core';

export interface UseMJFormControllerOptions {
  EntityName?: string;
  PrimaryKey?: string | CompositeKey | null;
  Record?: BaseEntity | null;
  NewRecordValues?: Record<string, unknown>;
  Provider?: IMetadataProvider;
  ContextUser?: UserInfo | null;
  Mode?: 'read' | 'edit';
  Config?: FormConfigSpec;
  HiddenFieldNames?: readonly string[];
  ClaimedFields?: ReadonlyMap<string, string>;
}

export interface UseMJFormControllerResult {
  Controller: MJFormController;
  Snapshot: MJFormStateSnapshot;
}

function stableDigest(value: unknown): string {
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * React 19 StrictMode-safe hook binding an `MJFormController` via `useSyncExternalStore`.
 * Recreates cleanly when Provider/ContextUser change and uses generation cancellation
 * rather than destructive unmount kills during StrictMode double-effects.
 */
export function UseMJFormController(options: UseMJFormControllerOptions): UseMJFormControllerResult {
  const controller = useMemo(
    () =>
      new MJFormController({
        Provider: options.Provider,
        ContextUser: options.ContextUser,
      }),
    [options.Provider, options.ContextUser],
  );

  const configDigest = stableDigest(options.Config);
  const configRef = useRef<FormConfigSpec | undefined>(options.Config);
  configRef.current = options.Config;

  useEffect(() => {
    controller.UpdateConfig(configRef.current ?? {});
  }, [controller, configDigest]);

  const hiddenDigest = stableDigest(options.HiddenFieldNames);
  const claimedDigest = useMemo(() => {
    if (!options.ClaimedFields || options.ClaimedFields.size === 0) return '';
    return Array.from(options.ClaimedFields.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
  }, [options.ClaimedFields]);

  const hiddenRef = useRef<readonly string[]>(options.HiddenFieldNames ?? []);
  hiddenRef.current = options.HiddenFieldNames ?? [];
  const claimedRef = useRef<ReadonlyMap<string, string>>(options.ClaimedFields ?? new Map());
  claimedRef.current = options.ClaimedFields ?? new Map();

  useEffect(() => {
    controller.UpdateFieldVisibility(hiddenRef.current, claimedRef.current);
  }, [controller, hiddenDigest, claimedDigest]);

  const startEdit =
    options.Mode === 'edit' ? true : options.Mode === 'read' ? false : undefined;
  const pkKey =
    typeof options.PrimaryKey === 'string'
      ? options.PrimaryKey
      : options.PrimaryKey
        ? options.PrimaryKey.ToConcatenatedString()
        : '';

  const newValuesDigest = stableDigest(options.NewRecordValues);
  const newValuesRef = useRef<Record<string, unknown> | undefined>(options.NewRecordValues);
  newValuesRef.current = options.NewRecordValues;
  const primaryKeyRef = useRef<string | CompositeKey | null | undefined>(options.PrimaryKey);
  primaryKeyRef.current = options.PrimaryKey;

  useEffect(() => {
    if (options.Record) {
      controller.BindRecord(options.Record, startEdit);
    } else if (options.EntityName && primaryKeyRef.current) {
      void controller.Load(options.EntityName, primaryKeyRef.current, startEdit);
    } else if (options.EntityName) {
      void controller.CreateNew(options.EntityName, newValuesRef.current);
    }
    return () => {
      controller.CancelPendingLoads();
    };
  }, [controller, options.Record, options.EntityName, pkKey, startEdit, newValuesDigest]);

  const snapshot = useSyncExternalStore(
    (onStoreChange) => controller.Subscribe(onStoreChange),
    () => controller.GetSnapshot(),
    () => controller.GetSnapshot(),
  );

  return { Controller: controller, Snapshot: snapshot };
}

export interface UseMJFieldControllerResult {
  FieldController: MJFieldController;
  Descriptor: FieldRenderDescriptor | null;
  LookupState: MJFieldLookupState;
}

/**
 * React 19 StrictMode-safe hook binding a lazy-subscribing `MJFieldController`.
 */
export function UseMJFieldController(
  formController: MJFormController,
  fieldName: string,
): UseMJFieldControllerResult {
  const fieldController = useMemo(
    () => new MJFieldController(formController, fieldName),
    [formController, fieldName],
  );

  useEffect(() => {
    return () => {
      fieldController.CancelPendingSearch();
    };
  }, [fieldController]);

  const descriptor = useSyncExternalStore(
    (onStoreChange) => fieldController.Subscribe(onStoreChange),
    () => fieldController.GetDescriptor(),
    () => fieldController.GetDescriptor(),
  );

  const lookupState = useSyncExternalStore(
    (onStoreChange) => fieldController.Subscribe(onStoreChange),
    () => fieldController.GetLookupState(),
    () => fieldController.GetLookupState(),
  );

  return {
    FieldController: fieldController,
    Descriptor: descriptor,
    LookupState: lookupState,
  };
}

export interface UseMJFormChromeControllerResult {
  ChromeController: MJFormChromeController;
  ChromeSnapshot: MJFormChromeSnapshot;
}

/**
 * React 19 StrictMode-safe hook binding a lazy-subscribing `MJFormChromeController`.
 */
export function UseMJFormChromeController(
  formController: MJFormController,
  options?: MJFormChromeOptions,
): UseMJFormChromeControllerResult {
  const persist = options?.PersistPreferences;
  const preferred = options?.PreferredLayoutMode;
  const narrow = options?.IsNarrowViewport;

  const chromeController = useMemo(
    () =>
      new MJFormChromeController(formController, {
        PersistPreferences: persist,
        PreferredLayoutMode: preferred,
        IsNarrowViewport: narrow,
      }),
    [formController, persist, preferred, narrow],
  );

  const chromeSnapshot = useSyncExternalStore(
    (onStoreChange) => chromeController.Subscribe(onStoreChange),
    () => chromeController.GetSnapshot(),
    () => chromeController.GetSnapshot(),
  );

  return {
    ChromeController: chromeController,
    ChromeSnapshot: chromeSnapshot,
  };
}
