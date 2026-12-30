import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import {
  GetDashboardBoundEntityName,
  IsEntityBoundDashboard,
  MatchDashboardsForEntity,
  ParseDashboardConfig,
  ValidateDashboardConfig,
} from '../index.js';

interface MetadataRecord {
  fields: Record<string, unknown>;
  primaryKey?: { ID?: string };
  sync?: unknown;
}

const UUID_REGEX = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

describe('Shipped MJ Core Entity-Bound Record Dashboards metadata', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
  const viewsPath = resolve(repoRoot, 'metadata/user-views/.record-dashboard-views.json');
  const dashboardsPath = resolve(repoRoot, 'metadata/dashboards/.record-dashboards.json');
  const viewTypesPath = resolve(repoRoot, 'metadata/view-types/.view-types.json');

  const views = JSON.parse(readFileSync(viewsPath, 'utf8')) as MetadataRecord[];
  const dashboards = JSON.parse(readFileSync(dashboardsPath, 'utf8')) as MetadataRecord[];
  const viewTypes = JSON.parse(readFileSync(viewTypesPath, 'utf8')) as MetadataRecord[];

  it('ships 9 valid parameterized User Views and 3 entity-bound Card Grid dashboards with uppercase UUID primaryKeys and valid optional sync blocks', () => {
    expect(views).toHaveLength(9);
    expect(dashboards).toHaveLength(3);

    const seenIds = new Set<string>();
    for (const rec of [...views, ...dashboards]) {
      if (rec.sync !== undefined) {
        const sync = rec.sync as Record<string, unknown>;
        expect(typeof sync['lastModified']).toBe('string');
        expect(typeof sync['checksum']).toBe('string');
      }
      const id = rec.primaryKey?.ID ?? '';
      expect(id).toMatch(UUID_REGEX);
      expect(seenIds.has(id)).toBe(false);
      seenIds.add(id);
    }
  });

  it('uses only valid MJ: View Types @lookup: names in ViewTypeID and nested DisplayState values (never object keys)', () => {
    const validViewTypeNames = new Set(viewTypes.map(vt => String(vt.fields['Name'] ?? '')));
    const lookupPrefix = '@lookup:MJ: View Types.Name=';

    const assertNoLookupKeys = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) assertNoLookupKeys(item);
      } else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          expect(k.startsWith('@lookup:'), `Object key "${k}" must not use @lookup:`).toBe(false);
          assertNoLookupKeys(v);
        }
      }
    };

    for (const v of views) {
      const vt = String(v.fields['ViewTypeID'] ?? '');
      expect(vt.startsWith(lookupPrefix)).toBe(true);
      expect(validViewTypeNames.has(vt.slice(lookupPrefix.length))).toBe(true);

      const ds = v.fields['DisplayState'] as {
        enabledViewTypeIds?: string[];
        viewTypeConfigs?: Array<{ viewTypeId?: string }>;
      };
      expect(ds && typeof ds === 'object').toBe(true);
      assertNoLookupKeys(ds);

      expect(Array.isArray(ds.enabledViewTypeIds) && ds.enabledViewTypeIds.length > 0).toBe(true);
      for (const entry of ds.enabledViewTypeIds ?? []) {
        expect(entry.startsWith(lookupPrefix)).toBe(true);
        expect(validViewTypeNames.has(entry.slice(lookupPrefix.length))).toBe(true);
      }
      for (const cfg of ds.viewTypeConfigs ?? []) {
        const ref = String(cfg.viewTypeId ?? '');
        expect(ref.startsWith(lookupPrefix)).toBe(true);
        expect(validViewTypeNames.has(ref.slice(lookupPrefix.length))).toBe(true);
      }
    }
  });

  it('parses every shipped record dashboard through ParseDashboardConfig and validates every referenced View and inputMapping', () => {
    const viewById = new Map<string, MetadataRecord>();
    for (const v of views) {
      viewById.set(String(v.primaryKey?.ID).toUpperCase(), v);
    }

    const candidates = dashboards.map(d => {
      const uiCfg = d.fields['UIConfigDetails'];
      const serialized = typeof uiCfg === 'string' ? uiCfg : JSON.stringify(uiCfg);
      const rawConfig = typeof uiCfg === 'string' ? JSON.parse(uiCfg) : uiCfg;
      const parsed = ParseDashboardConfig(serialized);
      expect(parsed.LayoutMode).toBe('card-grid');
      expect(IsEntityBoundDashboard(parsed)).toBe(true);
      expect(ValidateDashboardConfig(rawConfig)).toEqual([]);

      expect(parsed.Panels.length).toBeGreaterThanOrEqual(3);
      for (const panel of parsed.Panels) {
        const cfg = panel.Config ?? {};
        const viewId = String(cfg['viewId'] ?? '').toUpperCase();
        const viewRec = viewById.get(viewId);
        expect(viewRec, `Panel ${panel.Id} references missing viewId ${viewId}`).toBeDefined();
        const declaredViewProps = (viewRec!.fields['Properties'] as Array<{ Name: string }>) ?? [];
        const mappings = (cfg['inputMappings'] as Array<{ Input: string; Property: string }>) ?? [];
        expect(mappings.length).toBeGreaterThan(0);
        for (const m of mappings) {
          expect(declaredViewProps.some(p => p.Name === m.Input)).toBe(true);
        }
      }

      return {
        ID: String(d.primaryKey?.ID),
        Name: String(d.fields['Name']),
        Description: String(d.fields['Description'] ?? ''),
        Type: String(d.fields['Type']),
        UIConfigDetails: serialized,
      };
    });

    // Verify Direct Match + Related FK Match via MatchDashboardsForEntity
    const agentEntity = new EntityInfo({
      ID: 'E-AGENTS',
      Name: 'MJ: AI Agents',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'OwnerUserID', Type: 'uniqueidentifier', RelatedEntity: 'MJ: Users' },
      ],
    });
    const matched = MatchDashboardsForEntity(candidates, agentEntity);
    expect(matched.DirectMatches.map(m => GetDashboardBoundEntityName(candidates.find(c => c.ID === m.DashboardID)!))).toEqual(['MJ: AI Agents']);
    expect(matched.ForeignKeyMatches.map(m => m.SourceForeignKeyField)).toEqual(['OwnerUserID']);
  });
});
