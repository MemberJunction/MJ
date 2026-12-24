import type { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { FieldRenderDescriptor, FormConfigSpec } from '@memberjunction/forms-core';
import {
  MJFieldController,
  MJFormChromeController,
  MJFormController,
  type MJFieldControllerOptions,
  type MJFieldLookupState,
  type MJFormChromeOptions,
  type MJFormChromeSnapshot,
  type MJFormStateSnapshot,
} from '@memberjunction/entity-forms-core';

export interface CreateMJFormStateOptions {
  EntityName?: string;
  PrimaryKey?: string | CompositeKey | null;
  Record?: BaseEntity | null;
  NewRecordValues?: Record<string, unknown>;
  Provider?: IMetadataProvider;
  ContextUser?: UserInfo | null;
  Mode?: 'read' | 'edit';
  Config?: FormConfigSpec;
  HiddenFieldNames?: readonly string[];
}

export interface MJFormSvelteState {
  readonly Controller: MJFormController;
  readonly Snapshot: MJFormStateSnapshot;
  subscribe: (run: (value: MJFormStateSnapshot) => void) => () => void;
  Destroy: () => void;
}

/**
 * Creates a Svelte 5 reactive state adapter wrapping `MJFormController`.
 * Implements Svelte's `Readable<MJFormStateSnapshot>` store contract and exposes
 * `.Controller`, `.Snapshot`, and `.Destroy()` for `$effect` cleanup.
 */
export function CreateMJFormState(options: CreateMJFormStateOptions = {}): MJFormSvelteState {
  const controller = new MJFormController({
    Provider: options.Provider,
    ContextUser: options.ContextUser,
    Config: options.Config,
    HiddenFieldNames: options.HiddenFieldNames,
  });

  const startEdit =
    options.Mode === 'edit' ? true : options.Mode === 'read' ? false : undefined;

  if (options.Record) {
    controller.BindRecord(options.Record, startEdit);
  } else if (options.EntityName && options.PrimaryKey) {
    void controller.Load(options.EntityName, options.PrimaryKey, startEdit);
  } else if (options.EntityName) {
    void controller.CreateNew(options.EntityName, options.NewRecordValues);
  }

  return {
    get Controller(): MJFormController {
      return controller;
    },
    get Snapshot(): MJFormStateSnapshot {
      return controller.GetSnapshot();
    },
    subscribe(run: (value: MJFormStateSnapshot) => void): () => void {
      run(controller.GetSnapshot());
      return controller.Subscribe(() => {
        run(controller.GetSnapshot());
      });
    },
    Destroy(): void {
      controller.Destroy();
    },
  };
}

export interface MJFieldSvelteSnapshot {
  Descriptor: FieldRenderDescriptor | null;
  LookupState: MJFieldLookupState;
}

export interface MJFieldSvelteState {
  readonly FieldController: MJFieldController;
  readonly Snapshot: MJFieldSvelteSnapshot;
  subscribe: (run: (value: MJFieldSvelteSnapshot) => void) => () => void;
  Destroy: () => void;
}

/**
 * Creates a Svelte 5 reactive state adapter wrapping `MJFieldController`.
 */
export function CreateMJFieldState(
  formController: MJFormController,
  fieldName: string,
  options?: MJFieldControllerOptions,
): MJFieldSvelteState {
  const fieldController = new MJFieldController(formController, fieldName, options);

  const readSnapshot = (): MJFieldSvelteSnapshot => ({
    Descriptor: fieldController.GetDescriptor(),
    LookupState: fieldController.GetLookupState(),
  });

  return {
    get FieldController(): MJFieldController {
      return fieldController;
    },
    get Snapshot(): MJFieldSvelteSnapshot {
      return readSnapshot();
    },
    subscribe(run: (value: MJFieldSvelteSnapshot) => void): () => void {
      run(readSnapshot());
      return fieldController.Subscribe(() => {
        run(readSnapshot());
      });
    },
    Destroy(): void {
      fieldController.Destroy();
    },
  };
}

export interface MJFormChromeSvelteState {
  readonly ChromeController: MJFormChromeController;
  readonly Snapshot: MJFormChromeSnapshot;
  subscribe: (run: (value: MJFormChromeSnapshot) => void) => () => void;
  Destroy: () => void;
}

/**
 * Creates a Svelte 5 reactive state adapter wrapping `MJFormChromeController`.
 */
export function CreateMJFormChromeState(
  formController: MJFormController,
  options?: MJFormChromeOptions,
): MJFormChromeSvelteState {
  const chromeController = new MJFormChromeController(formController, options);

  return {
    get ChromeController(): MJFormChromeController {
      return chromeController;
    },
    get Snapshot(): MJFormChromeSnapshot {
      return chromeController.GetSnapshot();
    },
    subscribe(run: (value: MJFormChromeSnapshot) => void): () => void {
      run(chromeController.GetSnapshot());
      return chromeController.Subscribe(() => {
        run(chromeController.GetSnapshot());
      });
    },
    Destroy(): void {
      chromeController.Destroy();
    },
  };
}
