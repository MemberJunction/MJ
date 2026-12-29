import type { IMetadataProvider } from '@memberjunction/core';
import {
  CommunicationsSendTestMessageOperation,
  type CommsSendTestMessageInput,
  type CommsSendTestMessageOutput,
  type MJCommunicationPreferenceEntity,
} from '@memberjunction/core-entities';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { TemplateEngineBase } from '@memberjunction/templates-base-types';

/** A message class, as the Communications entities define it. */
export type ComposeMessageClass = NonNullable<MJCommunicationPreferenceEntity['MessageClass']>;

/** The metadata engines the compose surfaces read their reference data from. */
export interface ComposeEngines {
  Comms: CommunicationEngineBase;
  Templates: TemplateEngineBase;
}

/**
 * True when a message of this class goes through the compliance pipeline (suppression, consent
 * and footer checks) rather than straight to a provider. The `Send To Audience` action routes
 * every classified message — Marketing, Operational and Transactional alike — through the
 * pipeline, so this is true for any class; only a send with no class at all can go direct.
 */
export function MessageClassRequiresCompliancePipeline(messageClass: ComposeMessageClass | null | undefined): boolean {
  return messageClass != null;
}

/**
 * Returns the item labelled "Email" (case and whitespace ignored), or the first item when there
 * is none, or null for an empty list. The compose surfaces default to the email channel.
 */
export function FindEmailOrFirst<T>(items: ReadonlyArray<T>, label: (item: T) => string | null | undefined): T | null {
  const email = items.find((item) => (label(item) ?? '').trim().toLowerCase() === 'email');
  return email ?? items[0] ?? null;
}

/**
 * Configures (a no-op when already loaded) and returns the Communication and Template metadata
 * engines bound to the given provider. They cache providers, provider message types, base
 * message types, templates, template contents and template params.
 */
export async function LoadComposeEngines(provider: IMetadataProvider): Promise<ComposeEngines> {
  const comms = CommunicationEngineBase.GetProviderInstance<CommunicationEngineBase>(
    provider,
    CommunicationEngineBase,
  ) as CommunicationEngineBase;
  const [, templates] = await Promise.all([
    comms.Config(false, provider.CurrentUser, provider),
    LoadTemplateEngine(provider),
  ]);
  return { Comms: comms, Templates: templates };
}

/** Loads only the provider-scoped Template engine, for surfaces that need no Communications reference data. */
export async function LoadTemplateEngine(provider: IMetadataProvider): Promise<TemplateEngineBase> {
  const templates = TemplateEngineBase.GetProviderInstance<TemplateEngineBase>(
    provider,
    TemplateEngineBase,
  ) as TemplateEngineBase;
  await templates.Config(false, provider.CurrentUser, provider);
  return templates;
}

/** Sorts a copy of the rows by name, ignoring case. */
export function SortByName<T extends { Name: string }>(rows: ReadonlyArray<T>): T[] {
  return [...rows].sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? '', undefined, { sensitivity: 'base' }));
}

/**
 * Runs `Communications.SendTestMessage` through the typed remote operation and returns its
 * output. Throws when the operation could not be routed or failed without an output, so callers
 * keep one error path; a test that ran but was blocked or rejected returns an output whose
 * `Success` is false.
 */
export async function ExecuteSendTestMessage(
  provider: IMetadataProvider,
  input: CommsSendTestMessageInput,
): Promise<CommsSendTestMessageOutput> {
  const result = await new CommunicationsSendTestMessageOperation().Execute(input, { provider });
  if (!result.Success || result.Output === undefined) {
    throw new Error(result.ErrorMessage || 'The test message operation failed.');
  }
  return result.Output;
}
