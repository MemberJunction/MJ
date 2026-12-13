/**
 * A fixture database for the agent-eval oracle and verdict tests: tables of plain rows read through a fake `RunView`
 * (`RunView.FromMetadataProvider` is spied) that evaluates the filters the code writes (`F='v'`, `F IN (…)`,
 * `F IS NULL`, AND/OR, parentheses), keyset pages on `ID` (`AfterKey`), `MaxRows` and `OrderBy '<field> ASC'`.
 * An entity named in `FailingEntities` answers every read with `Success: false`.
 */
import { vi } from 'vitest';
import { BaseEngineRegistry, EntityInfo, RunView, type CompositeKey, type IMetadataProvider } from '@memberjunction/core';

export type FixtureValue = string | number | boolean | null;
export type FixtureRow = Record<string, FixtureValue>;

type Token = { t: 'id' | 'str' | 'op' | 'lp' | 'rp' | 'comma'; v: string };

function Tokens(s: string): Token[] {
  const out: Token[] = [];
  const re = /\s*(?:('(?:[^']|'')*')|(\()|(\))|(,)|(=)|([A-Za-z_][A-Za-z0-9_]*))/y;
  let m: RegExpExecArray | null;
  while (re.lastIndex < s.length && (m = re.exec(s)) !== null) {
    if (m[1]) out.push({ t: 'str', v: m[1].slice(1, -1).replace(/''/g, "'") });
    else if (m[2]) out.push({ t: 'lp', v: '(' });
    else if (m[3]) out.push({ t: 'rp', v: ')' });
    else if (m[4]) out.push({ t: 'comma', v: ',' });
    else if (m[5]) out.push({ t: 'op', v: '=' });
    else if (m[6]) out.push({ t: 'id', v: m[6] });
    if (s.slice(re.lastIndex).trim() === '') break;
  }
  return out;
}

const Eq = (a: FixtureValue, b: string): boolean => typeof a === 'string' && a.toUpperCase() === b.toUpperCase();

/** A row predicate for one filter. */
export function ParseFilter(s: string): (r: FixtureRow) => boolean {
  const ts = Tokens(s);
  let i = 0;
  const kw = (w: string): boolean => ts[i]?.t === 'id' && ts[i].v.toUpperCase() === w;
  function primary(): (r: FixtureRow) => boolean {
    if (ts[i]?.t === 'lp') { i++; const e = or(); i++; return e; }
    const field = ts[i++].v;
    if (kw('IS')) { i++; const not = kw('NOT'); if (not) i++; i++; return (r) => (r[field] === null || r[field] === undefined) !== not; }
    if (kw('IN')) {
      i += 2; const vals: string[] = [];
      while (ts[i].t !== 'rp') { if (ts[i].t === 'str') vals.push(ts[i].v); i++; }
      i++; return (r) => vals.some((v) => Eq(r[field] ?? null, v));
    }
    i++; const v = ts[i++].v; return (r) => Eq(r[field] ?? null, v);
  }
  function and(): (r: FixtureRow) => boolean { let l = primary(); while (kw('AND')) { i++; const a = l, b = primary(); l = (r) => a(r) && b(r); } return l; }
  function or(): (r: FixtureRow) => boolean { let l = and(); while (kw('OR')) { i++; const a = l, b = and(); l = (r) => a(r) || b(r); } return l; }
  return or();
}

export interface FixtureParams {
  EntityName: string;
  ExtraFilter?: string;
  OrderBy?: string;
  MaxRows?: number;
  AfterKey?: CompositeKey;
}

/** The fixture database and the fake provider and `RunView` over it. */
export class FixtureDb {
  public readonly Tables: Record<string, FixtureRow[]> = {};
  public readonly Reads: FixtureParams[] = [];
  public readonly FailingEntities = new Set<string>();

  public constructor(public readonly EntityNames: readonly string[]) {
    for (const name of EntityNames) this.Tables[name] = [];
  }

  /** A provider whose `Entities` are this database's tables. */
  public Provider(): IMetadataProvider {
    const entities = this.EntityNames.map((n) => new EntityInfo({ ID: `ent-${n}`, Name: n, BaseTable: n, BaseView: `vw${n}` }));
    return { Entities: entities, EntityByName: (n: string) => entities.find((e) => e.Name === n) } as unknown as IMetadataProvider;
  }

  /** Spies `RunView.FromMetadataProvider` (and empties the engine registry) so every read comes from these tables. */
  public Install(): void {
    vi.spyOn(BaseEngineRegistry.Instance, 'TryGetCachedRecords').mockReturnValue(null);
    const rv = {
      RunView: vi.fn(async (p: FixtureParams) => this.read(p)),
      RunViews: vi.fn(async (ps: FixtureParams[]) => ps.map((p) => this.read(p))),
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);
  }

  private read(p: FixtureParams): { Success: boolean; Results: FixtureRow[]; ErrorMessage?: string } {
    this.Reads.push(p);
    if (this.FailingEntities.has(p.EntityName)) return { Success: false, Results: [], ErrorMessage: `${p.EntityName} read failed (fixture)` };
    const all = this.Tables[p.EntityName] ?? [];
    const filtered = p.ExtraFilter ? all.filter(ParseFilter(p.ExtraFilter)) : [...all];
    const orderField = p.OrderBy?.split(/\s+/)[0] ?? 'ID';
    const sorted = [...filtered].sort((a, b) => String(a[orderField]).localeCompare(String(b[orderField])));
    const afterId = p.AfterKey ? String(p.AfterKey.KeyValuePairs[0].Value) : null;
    const page = afterId ? sorted.filter((r) => String(r.ID).localeCompare(afterId) > 0) : sorted;
    return { Success: true, Results: p.MaxRows ? page.slice(0, p.MaxRows) : page };
  }
}
