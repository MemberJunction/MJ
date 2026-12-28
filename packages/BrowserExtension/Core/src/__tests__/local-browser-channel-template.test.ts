import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS,
  LOCAL_BROWSER_CHANNEL_DESCRIPTOR,
  LocalBrowserChannel,
  REALTIME_CHANNEL_LOCAL_BROWSER_INSTRUCTIONS_TEMPLATE_NAME,
  ResolveLocalBrowserChannelInstructions,
} from '../channel/LocalBrowserChannel.js';

const METADATA_TEMPLATES_DIR = resolve(process.cwd(), '../../../metadata/templates');
const TEMPLATE_MD_PATH = resolve(
  METADATA_TEMPLATES_DIR,
  'templates/realtime-channel-local-browser-instructions.template.md'
);
const TEMPLATE_JSON_PATH = resolve(
  METADATA_TEMPLATES_DIR,
  '.realtime-channel-local-browser-instructions-template.json'
);

interface TemplateMetadataJson {
  primaryKey?: { ID?: string };
  sync?: unknown;
  fields?: { Name?: string };
  relatedEntities?: {
    'MJ: Template Contents'?: Array<{
      primaryKey?: { ID?: string };
      fields?: { TemplateText?: string };
    }>;
  };
}

describe('LocalBrowserChannel instruction template parity', () => {
  it('matches metadata/templates .template.md byte-for-byte', () => {
    const templateText = readFileSync(TEMPLATE_MD_PATH, 'utf8').trim();
    expect(FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS).toBe(templateText);
    expect(LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Instructions).toBe(templateText);
    expect(templateText).not.toMatch(/MemberJunction/i);
  });

  it('has valid declarative metadata JSON referencing the template file', () => {
    const meta = JSON.parse(readFileSync(TEMPLATE_JSON_PATH, 'utf8')) as TemplateMetadataJson;
    expect(meta.fields?.Name).toBe(REALTIME_CHANNEL_LOCAL_BROWSER_INSTRUCTIONS_TEMPLATE_NAME);
    expect(meta.primaryKey?.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    if (meta.sync !== undefined) {
      const sync = meta.sync as Record<string, unknown>;
      expect(typeof sync['lastModified']).toBe('string');
      expect(typeof sync['checksum']).toBe('string');
    }
    const content = meta.relatedEntities?.['MJ: Template Contents']?.[0];
    expect(content?.primaryKey?.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    expect(content?.fields?.TemplateText).toBe('@file:templates/realtime-channel-local-browser-instructions.template.md');
  });

  it('prefers non-empty overrides and restores the fallback for null or whitespace', () => {
    expect(ResolveLocalBrowserChannelInstructions()).toBe(FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS);
    expect(ResolveLocalBrowserChannelInstructions('   ')).toBe(FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS);
    expect(ResolveLocalBrowserChannelInstructions('  Custom instructions.  ')).toBe('Custom instructions.');

    const channel = new LocalBrowserChannel();
    expect(channel.GetDescriptor()).toBe(LOCAL_BROWSER_CHANNEL_DESCRIPTOR);
    channel.SetInstructionsTemplate('  Override from metadata.  ');
    expect(channel.GetDescriptor().Instructions).toBe('Override from metadata.');
    expect(LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Instructions).toBe(FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS);
    channel.SetInstructionsTemplate('   ');
    expect(channel.GetDescriptor()).toBe(LOCAL_BROWSER_CHANNEL_DESCRIPTOR);
  });

  it('marks only read-only browser inspection verbs with ReadsOnly: true (#6391)', () => {
    const readOnly = LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Verbs.filter((v) => v.ReadsOnly === true).map((v) => v.Name);
    expect(readOnly).toEqual(['GetPageContext', 'GetPageText', 'DescribePage']);
    for (const mutating of ['Navigate', 'ClickElement', 'FillInput', 'HighlightElement', 'ClearHighlights', 'WaitForUserAction', 'RunPlaybookStep']) {
      expect(LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Verbs.find((v) => v.Name === mutating)?.ReadsOnly).toBeUndefined();
    }
  });
});
