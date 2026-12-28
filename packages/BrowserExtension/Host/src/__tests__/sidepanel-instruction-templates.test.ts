import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_EXTENSION_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE_NAME,
  BROWSER_EXTENSION_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE_NAME,
  FALLBACK_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE,
  FALLBACK_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE,
  RenderSidePanelBasePromptInstructions,
} from '../../sidepanel-app/sidepanel-root.component.js';

const METADATA_TEMPLATES_DIR = resolve(process.cwd(), '../../../metadata/templates');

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

describe('BrowserExtension Side Panel instruction template parity', () => {
  it('matches active and suppressed .template.md files byte-for-byte', () => {
    const activeMd = readFileSync(
      resolve(METADATA_TEMPLATES_DIR, 'templates/browser-extension-sidepanel-active-instructions.template.md'),
      'utf8'
    ).trim();
    const suppressedMd = readFileSync(
      resolve(METADATA_TEMPLATES_DIR, 'templates/browser-extension-sidepanel-suppressed-instructions.template.md'),
      'utf8'
    ).trim();

    expect(FALLBACK_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE).toBe(activeMd);
    expect(FALLBACK_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE).toBe(suppressedMd);
  });

  it('has valid declarative metadata JSON for both templates', () => {
    const activeMeta = JSON.parse(
      readFileSync(resolve(METADATA_TEMPLATES_DIR, '.browser-extension-sidepanel-active-instructions-template.json'), 'utf8')
    ) as TemplateMetadataJson;
    const suppressedMeta = JSON.parse(
      readFileSync(resolve(METADATA_TEMPLATES_DIR, '.browser-extension-sidepanel-suppressed-instructions-template.json'), 'utf8')
    ) as TemplateMetadataJson;

    expect(activeMeta.fields?.Name).toBe(BROWSER_EXTENSION_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE_NAME);
    if (activeMeta.sync !== undefined) {
      const sync = activeMeta.sync as Record<string, unknown>;
      expect(typeof sync['lastModified']).toBe('string');
      expect(typeof sync['checksum']).toBe('string');
    }
    expect(activeMeta.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/);
    expect(activeMeta.relatedEntities?.['MJ: Template Contents']?.[0]?.fields?.TemplateText).toBe(
      '@file:templates/browser-extension-sidepanel-active-instructions.template.md'
    );

    expect(suppressedMeta.fields?.Name).toBe(BROWSER_EXTENSION_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE_NAME);
    if (suppressedMeta.sync !== undefined) {
      const sync = suppressedMeta.sync as Record<string, unknown>;
      expect(typeof sync['lastModified']).toBe('string');
      expect(typeof sync['checksum']).toBe('string');
    }
    expect(suppressedMeta.primaryKey?.ID).toMatch(/^[0-9A-F-]{36}$/);
    expect(suppressedMeta.relatedEntities?.['MJ: Template Contents']?.[0]?.fields?.TemplateText).toBe(
      '@file:templates/browser-extension-sidepanel-suppressed-instructions.template.md'
    );
  });

  it('renders active, suppressed, dynamic, and overridden templates accurately', () => {
    const activeRendered = RenderSidePanelBasePromptInstructions({
      PerceptionSuppressed: false,
      AssistantDisplayName: 'Helper',
      BrandName: 'AcmeCloud',
      MatchedRecordContextKey: 'MatchedAcmeCloudRecord',
      DisabledByPolicy: false,
      DynamicInstructions: ['Extra rule.'],
    });
    expect(activeRendered).toContain('You are Helper, operating inside the AcmeCloud Side Panel alongside');
    expect(activeRendered).toContain('MatchedAcmeCloudRecord');
    expect(activeRendered.endsWith('Extra rule.')).toBe(true);

    const suppressedPolicy = RenderSidePanelBasePromptInstructions({
      PerceptionSuppressed: true,
      AssistantDisplayName: 'Helper',
      BrandName: 'AcmeCloud',
      MatchedRecordContextKey: 'MatchedAcmeCloudRecord',
      DisabledByPolicy: true,
    });
    expect(suppressedPolicy).toBe(
      'You are Helper, operating inside the AcmeCloud Side Panel. Browser tab perception and tools are currently disabled by Support Permission policy.'
    );

    const suppressedPaused = RenderSidePanelBasePromptInstructions({
      PerceptionSuppressed: true,
      AssistantDisplayName: 'Helper',
      BrandName: 'AcmeCloud',
      MatchedRecordContextKey: 'MatchedAcmeCloudRecord',
      DisabledByPolicy: false,
    });
    expect(suppressedPaused).toBe(
      'You are Helper, operating inside the AcmeCloud Side Panel. Browser tab perception and tools are currently paused by the user (Exposure: none).'
    );

    const overridden = RenderSidePanelBasePromptInstructions(
      {
        PerceptionSuppressed: false,
        AssistantDisplayName: 'Helper',
        BrandName: 'AcmeCloud',
        MatchedRecordContextKey: 'MatchedAcmeCloudRecord',
        DisabledByPolicy: false,
      },
      { ActiveTemplate: '  Override {{ brandName }} {{ matchedRecordContextKey }}.  ' }
    );
    expect(overridden).toBe('Override AcmeCloud MatchedAcmeCloudRecord.');
  });
});
