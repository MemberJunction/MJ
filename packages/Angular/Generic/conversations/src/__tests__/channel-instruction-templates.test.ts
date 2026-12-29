import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_INTERACTIVE_COMPONENT_CHANNEL_INSTRUCTIONS,
  INTERACTIVE_COMPONENT_CHANNEL_INSTRUCTIONS_TEMPLATE_NAME,
  InteractiveComponentChannel,
  ResolveInteractiveComponentChannelInstructions,
} from '../lib/components/realtime/interactive-component/interactive-component-channel';
import {
  FALLBACK_IDENTITY_VERIFICATION_CHANNEL_INSTRUCTIONS,
  IDENTITY_VERIFICATION_CHANNEL_INSTRUCTIONS_TEMPLATE_NAME,
  IdentityVerificationChannel,
  ResolveIdentityVerificationChannelInstructions,
} from '../lib/components/realtime/identity-verification/identity-verification-channel';

const METADATA_TEMPLATES_DIR = resolve(process.cwd(), '../../../../metadata/templates');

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

describe('Realtime channel instruction template parity', () => {
  it('matches interactive component channel .template.md byte-for-byte', () => {
    const md = readFileSync(
      resolve(METADATA_TEMPLATES_DIR, 'templates/realtime-channel-interactive-component-instructions.template.md'),
      'utf8'
    ).trim();
    const meta = JSON.parse(
      readFileSync(resolve(METADATA_TEMPLATES_DIR, '.realtime-channel-interactive-component-instructions-template.json'), 'utf8')
    ) as TemplateMetadataJson;

    expect(FALLBACK_INTERACTIVE_COMPONENT_CHANNEL_INSTRUCTIONS).toBe(md);
    expect(meta.fields?.Name).toBe(INTERACTIVE_COMPONENT_CHANNEL_INSTRUCTIONS_TEMPLATE_NAME);
    if (meta.sync !== undefined) {
      const sync = meta.sync as Record<string, unknown>;
      expect(typeof sync['lastModified']).toBe('string');
      expect(typeof sync['checksum']).toBe('string');
    }
    expect(meta.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/);
    expect(meta.relatedEntities?.['MJ: Template Contents']?.[0]?.fields?.TemplateText).toBe(
      '@file:templates/realtime-channel-interactive-component-instructions.template.md'
    );

    expect(ResolveInteractiveComponentChannelInstructions('  ')).toBe(md);
    expect(ResolveInteractiveComponentChannelInstructions('  Custom.  ')).toBe('Custom.');

    const channel = new InteractiveComponentChannel();
    expect(channel.GetDescriptor().Instructions).toBe(md);
    channel.SetInstructionsTemplate('Custom component instructions.');
    expect(channel.GetDescriptor().Instructions).toBe('Custom component instructions.');
    channel.SetInstructionsTemplate(null);
    expect(channel.GetDescriptor().Instructions).toBe(md);
  });

  it('matches identity verification channel .template.md byte-for-byte', () => {
    const md = readFileSync(
      resolve(METADATA_TEMPLATES_DIR, 'templates/realtime-channel-identity-verification-instructions.template.md'),
      'utf8'
    ).trim();
    const meta = JSON.parse(
      readFileSync(resolve(METADATA_TEMPLATES_DIR, '.realtime-channel-identity-verification-instructions-template.json'), 'utf8')
    ) as TemplateMetadataJson;

    expect(FALLBACK_IDENTITY_VERIFICATION_CHANNEL_INSTRUCTIONS).toBe(md);
    expect(meta.fields?.Name).toBe(IDENTITY_VERIFICATION_CHANNEL_INSTRUCTIONS_TEMPLATE_NAME);
    if (meta.sync !== undefined) {
      const sync = meta.sync as Record<string, unknown>;
      expect(typeof sync['lastModified']).toBe('string');
      expect(typeof sync['checksum']).toBe('string');
    }
    expect(meta.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/);
    expect(meta.relatedEntities?.['MJ: Template Contents']?.[0]?.fields?.TemplateText).toBe(
      '@file:templates/realtime-channel-identity-verification-instructions.template.md'
    );

    expect(ResolveIdentityVerificationChannelInstructions('  ')).toBe(md);
    expect(ResolveIdentityVerificationChannelInstructions('  Custom.  ')).toBe('Custom.');

    const channel = new IdentityVerificationChannel();
    expect(channel.GetDescriptor().Instructions).toBe(md);
    channel.SetInstructionsTemplate('Custom identity instructions.');
    expect(channel.GetDescriptor().Instructions).toBe('Custom identity instructions.');
    channel.SetInstructionsTemplate(null);
    expect(channel.GetDescriptor().Instructions).toBe(md);
  });
});
