import { describe, expect, it } from 'vitest';
import {
  ApplyBeatSlotEdits,
  BuildBeatSlotsRuntimeScript,
  CompileScene,
  CompileSceneSequence,
  HydrateSlottedBeatModule,
  MJ_BEAT_SLOTS_SCRIPT_PATH,
  SCENE_TEMPLATE_MIN_FONT_PX,
  ValidateSlottedBeatModule,
  VIDEO_STUDIO_SPEC_VERSION,
  WithBeatSlots,
  type SlottedBeatModuleSpec,
  type VideoGenerationSpec,
} from '../index.js';

function createBaseVideoSpec(
  modulesById: Record<string, SlottedBeatModuleSpec>,
  sourceFiles: Record<string, string>,
): VideoGenerationSpec {
  return {
    SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
    Status: 'Composed',
    Archetype: { Name: 'KPI Briefing' },
    Film: {
      OneSentence: 'Quarterly growth overview',
      Audience: 'Executive team',
      Purpose: 'Share Q4 performance',
      DurationSeconds: 12,
      Formats: ['16:9'],
    },
    Assets: { Approved: [], Required: [], NeverInvent: ['metrics'] },
    Style: {
      Palette: [{ Name: 'bg', Value: '#FFFFFF', Usage: 'Background' }],
      Typography: [{ Role: 'Headline', FontFamily: 'MJ Sans', Weight: 700, SizeByFormat: { '16:9': '64px' } }],
      Composition: 'Clean editorial layout',
      Pacing: { AvgSecondsBetweenChanges: 4, HoldRules: 'Hold metrics 2s' },
      MotionRules: [{ ObjectClass: 'Headline', Easing: 'ease-out', DurationMs: 400, Notes: 'Slide up' }],
      Keep: ['clarity'],
      Avoid: ['clutter'],
      References: [],
    },
    Beats: [
      {
        Key: 'beat-1',
        Label: 'Title',
        StartSeconds: 0,
        EndSeconds: 6,
        EntryState: 'intro',
        ExitState: 'title-settled',
        Purpose: 'Open briefing',
        OnScreenText: ['Q4 Growth'],
        DataRefs: [],
        AssetRefs: [],
        LayoutNotes: { '16:9': 'Centered title' },
      },
      {
        Key: 'beat-2',
        Label: 'KPI',
        StartSeconds: 6,
        EndSeconds: 12,
        EntryState: 'title-settled',
        ExitState: 'kpi-settled',
        Purpose: 'Highlight ARR',
        OnScreenText: ['ARR Growth'],
        DataRefs: [],
        AssetRefs: [],
        LayoutNotes: { '16:9': 'KPI split' },
      },
    ],
    DataBindings: [],
    Audio: { Cues: [], Captions: 'None' },
    Render: { Renderer: 'HyperFrames', RendererVersion: '0.8.134', Fps: 30, Seed: 7, Quality: 'standard' },
    Interaction: { Mode: 'Autonomous', MaxRepairRounds: 2 },
    Deliverables: { Formats: ['16:9'], Poster: true, ContactSheets: true, Source: true, Captions: false },
    Review: { Gates: [], Rounds: [] },
    Output: {
      Videos: {},
      RenderMetadata: {
        Renderer: 'HyperFrames',
        RendererVersion: '0.8.134',
        Seed: 7,
        Fps: 30,
        DurationByFormat: { '16:9': 12 },
        RenderedAt: '2026-12-28T00:00:00.000Z',
      },
      Source: {
        '16:9': {
          Format: '16:9',
          EntryFile: 'index.html',
          Files: sourceFiles,
          AssetKeys: [],
        },
      },
    },
    MediaExtensions: {
      SlottedModulesById: modulesById,
    },
  };
}

describe('Slotted beat modules and deterministic hydration', () => {
  it('hydrates defaults + overrides deterministically and escapes HTML safely', () => {
    const mod: SlottedBeatModuleSpec = {
      ModuleID: 'mod-title',
      BeatKey: 'beat-1',
      Name: 'Hero Title',
      TemplateKind: 'title',
      EntryFile: 'beats/beat-1.js',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true, MaxLength: 80 },
        { Key: 'accentColor', Label: 'Accent', Type: 'color', DefaultValue: '#1e3a8a' },
        { Key: 'count', Label: 'Count', Type: 'number', Min: 0, Max: 100, DefaultValue: 42 },
      ],
      SlotValues: { headline: 'Original Headline' },
    };

    const hydrated = HydrateSlottedBeatModule(mod, {
      Overrides: { headline: 'Q4 ARR & Net Retention' },
      TemplateSource: '<h1>{{slot:headline}}</h1><script>var S = /*__MJ_SLOT_VALUES_START__*/{}/*__MJ_SLOT_VALUES_END__*/;</script>',
    });

    expect(hydrated.Valid).toBe(true);
    expect(hydrated.DefaultsApplied).toEqual(['accentColor', 'count']);
    expect(hydrated.ResolvedValues).toEqual({
      headline: 'Q4 ARR & Net Retention',
      accentColor: '#1e3a8a',
      count: 42,
    });
    expect(hydrated.HydratedSource).toContain('<h1>Q4 ARR &amp; Net Retention</h1>');
    expect(hydrated.HydratedSource).toContain('"headline":"Q4 ARR & Net Retention"');
    expect(hydrated.ModuleDigest).toMatch(/^[0-9a-f]{32}$/);
  });

  it('rejects unknown slots, out-of-range numbers, raw HTML, and base64 URIs', () => {
    const mod: SlottedBeatModuleSpec = {
      ModuleID: 'mod-kpi',
      BeatKey: 'beat-2',
      Name: 'KPI Card',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true },
        { Key: 'score', Label: 'Score', Type: 'number', Min: 0, Max: 10 },
      ],
      SlotValues: { headline: 'Valid' },
    };

    const badUnknown = HydrateSlottedBeatModule(mod, { Overrides: { nonExistent: 'x' } });
    expect(badUnknown.Valid).toBe(false);
    expect(badUnknown.Errors.join(' ')).toContain('Unknown slot');

    const badRange = HydrateSlottedBeatModule(mod, { Overrides: { score: 99 } });
    expect(badRange.Valid).toBe(false);
    expect(badRange.Errors.join(' ')).toContain('exceeds Max');

    const badHtml = HydrateSlottedBeatModule(mod, { Overrides: { headline: '<script>alert(1)</script>' } });
    expect(badHtml.Valid).toBe(false);

    const badBase64 = HydrateSlottedBeatModule(mod, {
      Overrides: { headline: 'data:image/png;base64,iVBORw0KGgo=' },
    });
    expect(badBase64.Valid).toBe(false);
  });

  it('applies targeted slot edits with zero LLM recomposition while keeping untouched beat modules intact', () => {
    const seq = CompileSceneSequence([
      {
        Kind: 'Title',
        BeatKey: 'beat-1',
        StartSeconds: 0,
        EndSeconds: 6,
        Headline: 'Original Q4 Headline',
        Subtitle: 'Executive Update',
      },
      {
        Kind: 'KpiChart',
        BeatKey: 'beat-2',
        StartSeconds: 6,
        EndSeconds: 12,
        Title: 'Revenue Momentum',
        KpiLabel: 'Net ARR',
        KpiValue: '$14.2M',
        KpiDelta: '+38% YoY',
        KpiDeltaDirection: 'positive',
        BindingKey: 'kpi.arr',
        Series: [
          { Label: 'Q1', Value: 9.2 },
          { Label: 'Q4', Value: 14.2 },
        ],
      },
    ]);

    const spec = createBaseVideoSpec(seq.SlottedModulesById, { ...seq.Files });
    const originalBeat1File = spec.Output!.Source!['16:9']!.Files['beats/beat-1.js'];

    const editResult = ApplyBeatSlotEdits(spec, [
      { BeatKey: 'beat-2', SlotValues: { kpiValue: '$15.8M', kpiDelta: '+44% YoY' } },
    ]);

    expect(editResult.Valid).toBe(true);
    expect(editResult.RequiresLlmRecompose).toBe(false);
    expect(editResult.TouchedBeatKeys).toEqual(['beat-2']);
    expect(editResult.PreservedBeatKeys).toEqual(['beat-1']);

    // Untouched beat module stays byte-for-byte identical
    expect(editResult.Spec.Output!.Source!['16:9']!.Files['beats/beat-1.js']).toBe(originalBeat1File);
    // Touched beat module & runtime slot script reflect edited values deterministically
    expect(editResult.Spec.Output!.Source!['16:9']!.Files['beats/beat-2.js']).toContain('$15.8M');
    expect(editResult.Spec.Output!.Source!['16:9']!.Files[MJ_BEAT_SLOTS_SCRIPT_PATH]).toContain('$15.8M');
    expect(editResult.Spec.MediaExtensions!.BeatSlotsByKey!['beat-2']!.SlotValues!['kpiValue']).toBe('$15.8M');
  });

  it('stages mj/beat-slots.js and injects script tag via WithBeatSlots', () => {
    const compiled = CompileScene({
      Kind: 'Statement',
      BeatKey: 'beat-stmt',
      StartSeconds: 0,
      EndSeconds: 5,
      Statement: 'Clarity drives execution.',
    });

    const bundle = WithBeatSlots(
      {
        Format: '16:9',
        EntryFile: 'index.html',
        Files: [{ Path: 'index.html', Content: '<!doctype html><html><head></head><body></body></html>' }],
        Assets: [],
        Seed: 1,
      },
      { [compiled.SlottedModule.ModuleID]: compiled.SlottedModule },
    );

    const entry = bundle.Files.find((f) => f.Path === 'index.html')!;
    const slotsJs = bundle.Files.find((f) => f.Path === MJ_BEAT_SLOTS_SCRIPT_PATH)!;
    expect(entry.Content).toContain(`<script src="${MJ_BEAT_SLOTS_SCRIPT_PATH}"></script>`);
    expect(slotsJs.Content).toContain('Clarity drives execution.');
    expect(BuildBeatSlotsRuntimeScript({ [compiled.SlottedModule.ModuleID]: compiled.SlottedModule })).toContain('MJBeatSlots');
  });

  it('preserves {{slot:Key}} template tokens across successive ApplyBeatSlotEdits calls and hydrates fresh values at bundle time (F-1)', () => {
    const mod: SlottedBeatModuleSpec = {
      ModuleID: 'mod-mustache',
      BeatKey: 'beat-1',
      Name: 'Mustache Hero',
      EntryFile: 'beats/beat-1.html',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true },
        { Key: 'metric', Label: 'Metric', Type: 'text', DefaultValue: '$10M' },
      ],
      SlotValues: { headline: 'First', metric: '$10M' },
    };

    const spec = createBaseVideoSpec(
      { 'mod-mustache': mod },
      {
        'index.html': '<!doctype html><html><head></head><body></body></html>',
        'beats/beat-1.html': '<h1>{{slot:headline}}</h1><p>{{slot:metric}}</p>',
      },
    );

    const edit1 = ApplyBeatSlotEdits(spec, [{ BeatKey: 'beat-1', SlotValues: { headline: 'Second' } }]);
    expect(edit1.Valid).toBe(true);
    expect(edit1.Spec.MediaExtensions!.SlottedModulesById!['mod-mustache'].SlotValues.headline).toBe('Second');
    // Un-hydrated placeholder template remains intact in Output.Source
    expect(edit1.Spec.Output!.Source!['16:9']!.Files['beats/beat-1.html']).toBe(
      '<h1>{{slot:headline}}</h1><p>{{slot:metric}}</p>',
    );
    const bundle1 = WithBeatSlots(
      {
        Format: '16:9',
        EntryFile: 'index.html',
        Files: Object.entries(edit1.Spec.Output!.Source!['16:9']!.Files).map(([Path, Content]) => ({ Path, Content })),
        Assets: [],
        Seed: 1,
      },
      edit1.Spec.MediaExtensions!.SlottedModulesById,
    );
    expect(bundle1.Files.find((f) => f.Path === 'beats/beat-1.html')?.Content).toBe('<h1>Second</h1><p>$10M</p>');

    // Second successive edit MUST update the hydrated bundle output to 'Third'
    const edit2 = ApplyBeatSlotEdits(edit1.Spec, [
      { BeatKey: 'beat-1', SlotValues: { headline: 'Third', metric: '$18M' } },
    ]);
    expect(edit2.Valid).toBe(true);
    expect(edit2.Spec.MediaExtensions!.SlottedModulesById!['mod-mustache'].SlotValues.headline).toBe('Third');
    expect(edit2.Spec.Output!.Source!['16:9']!.Files['beats/beat-1.html']).toBe(
      '<h1>{{slot:headline}}</h1><p>{{slot:metric}}</p>',
    );
    const bundle2 = WithBeatSlots(
      {
        Format: '16:9',
        EntryFile: 'index.html',
        Files: Object.entries(edit2.Spec.Output!.Source!['16:9']!.Files).map(([Path, Content]) => ({ Path, Content })),
        Assets: [],
        Seed: 1,
      },
      edit2.Spec.MediaExtensions!.SlottedModulesById,
    );
    expect(bundle2.Files.find((f) => f.Path === 'beats/beat-1.html')?.Content).toBe('<h1>Third</h1><p>$18M</p>');
  });
});

describe('CompileScene deterministic fast-path template compiler', () => {
  it('compiles Title, Statement, KpiChart, and Slide in 16:9 video mode with minFontPx >= 18 and MJVideo.OnFrame', () => {
    const scenes = [
      CompileScene({
        Kind: 'Title',
        BeatKey: 'b-title',
        StartSeconds: 0,
        EndSeconds: 4,
        Eyebrow: 'FY27 Briefing',
        Headline: 'Accelerating Enterprise Media Production',
        Subtitle: 'Unified Image, Video, and Audio Workflows',
      }),
      CompileScene({
        Kind: 'Statement',
        BeatKey: 'b-stmt',
        StartSeconds: 4,
        EndSeconds: 8,
        Statement: 'Every team can publish brand-governed media in minutes.',
        Attribution: 'Product Strategy Team',
      }),
      CompileScene({
        Kind: 'KpiChart',
        BeatKey: 'b-kpi',
        StartSeconds: 8,
        EndSeconds: 13,
        Title: 'Quarterly Adoption',
        KpiLabel: 'Active Studios',
        KpiValue: '1,420',
        KpiDelta: '+62% QoQ',
        KpiDeltaDirection: 'positive',
        BindingKey: 'kpi.studios',
        Series: [
          { Label: 'Q1', Value: 520 },
          { Label: 'Q2', Value: 880 },
          { Label: 'Q3', Value: 1420 },
        ],
      }),
      CompileScene({
        Kind: 'Slide',
        BeatKey: 'b-slide',
        StartSeconds: 13,
        EndSeconds: 18,
        Title: 'Next Quarter Priorities',
        Bullets: ['Ship Audio Briefing producer', 'Enable region-pinned reviews', 'Expand Brand Kit governance'],
        CalloutTitle: 'Key Milestone',
        CalloutBody: '100% storage-backed renditions with zero base64 in SQL.',
      }),
    ];

    for (const scene of scenes) {
      expect(scene.Format).toBe('16:9');
      expect(scene.MinFontPx).toBeGreaterThanOrEqual(SCENE_TEMPLATE_MIN_FONT_PX);
      expect(scene.Files['index.html']).toContain('data-composition-id="root"');
      expect(scene.Files['index.html']).toContain('data-width="1920" data-height="1080"');
      expect(scene.Files[scene.ModuleFile]).toContain('MJVideo.OnFrame');
      expect(scene.Files[scene.ModuleFile]).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|Date\.now/);
      expect(ValidateSlottedBeatModule(scene.SlottedModule)).toEqual([]);
    }

    // Verify all CSS font-size declarations respect minFontPx >= 18
    for (const scene of scenes) {
      const fontSizes = Array.from(scene.Files['index.html'].matchAll(/font-size:\s*(\d+)px/g)).map((m) => Number(m[1]));
      expect(fontSizes.length).toBeGreaterThan(0);
      for (const px of fontSizes) {
        expect(px).toBeGreaterThanOrEqual(SCENE_TEMPLATE_MIN_FONT_PX);
      }
    }
  });

  it('rejects MinFontPx < 18, non-16:9 formats, and raw HTML payloads', () => {
    expect(() =>
      CompileScene(
        { Kind: 'Title', BeatKey: 'b1', StartSeconds: 0, EndSeconds: 5, Headline: 'Hello' },
        { MinFontPx: 14 },
      ),
    ).toThrow(/MinFontPx >= 18/);

    expect(() =>
      CompileScene(
        { Kind: 'Title', BeatKey: 'b1', StartSeconds: 0, EndSeconds: 5, Headline: 'Hello' },
        { Format: '9:16' },
      ),
    ).toThrow(/16:9/);

    expect(() =>
      CompileScene({
        Kind: 'Statement',
        BeatKey: 'b1',
        StartSeconds: 0,
        EndSeconds: 5,
        Statement: '<script>evil()</script>',
      }),
    ).toThrow(/raw HTML/i);
  });

  it('hydrates KpiChart kpiDeltaDirection and chartType slots dynamically in OnFrame(t) (F-11)', () => {
    const compiled = CompileScene({
      Kind: 'KpiChart',
      BeatKey: 'beat-kpi',
      StartSeconds: 0,
      EndSeconds: 6,
      Title: 'Net Retention',
      KpiLabel: 'NRR',
      KpiValue: '124%',
      KpiDelta: '+8% YoY',
      KpiDeltaDirection: 'positive',
      ChartType: 'bar',
      Series: [
        { Label: 'Q1', Value: 112 },
        { Label: 'Q2', Value: 118 },
        { Label: 'Q3', Value: 124 },
      ],
    });

    interface MiniEl {
      tagName: string;
      id?: string;
      className: string;
      textContent: string;
      innerHTML: string;
      attrs: Record<string, string>;
      style: {
        display: string;
        opacity: string;
        transform: string;
        props: Record<string, string>;
        setProperty: (k: string, v: string) => void;
      };
      getAttribute: (k: string) => string | null;
      setAttribute: (k: string, v: string) => void;
      querySelectorAll: (sel: string) => MiniEl[];
      querySelector: (sel: string) => MiniEl | null;
    }

    const makeEl = (tagName: string, attrs: Record<string, string> = {}, className = ''): MiniEl => {
      const styleObj = {
        display: '',
        opacity: '',
        transform: '',
        props: {} as Record<string, string>,
        setProperty(k: string, v: string) {
          styleObj.props[k] = v;
        },
      };
      return {
        tagName,
        id: attrs['id'],
        className,
        textContent: '',
        innerHTML: '',
        attrs: { ...attrs },
        style: styleObj,
        getAttribute(k: string) {
          return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
        },
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
        },
        querySelectorAll: () => [],
        querySelector: () => null,
      };
    };

    const runSceneFrame = (slotsJs: string, beatJs: string, timeSeconds: number) => {
      const titleEl = makeEl('H2', { 'data-mj-slot': 'title' });
      const labelEl = makeEl('DIV', { 'data-mj-slot': 'kpiLabel' });
      const valueEl = makeEl('DIV', { 'data-mj-slot': 'kpiValue' });
      const deltaEl = makeEl('DIV', { 'data-mj-slot': 'kpiDelta' }, 'mj-delta mj-delta-pos');
      const sourceEl = makeEl('DIV', { 'data-mj-slot': 'sourceNote' });
      const slotNodes = [titleEl, labelEl, valueEl, deltaEl, sourceEl];
      const chartHost = makeEl('DIV', { id: 'chart-beat-kpi' });
      const sceneEl = makeEl('SECTION', { id: 'scene-beat-kpi' });
      sceneEl.querySelectorAll = (sel: string) => (sel === '[data-mj-slot]' ? slotNodes : []);
      sceneEl.querySelector = (sel: string) => (sel.includes('kpiDelta') ? deltaEl : null);

      let registeredOnFrame: ((t: number) => void) | null = null;
      const sandboxWindow: Record<string, unknown> = {
        document: {
          getElementById: (id: string) =>
            id === 'scene-beat-kpi' ? sceneEl : id === 'chart-beat-kpi' ? chartHost : null,
          createElement: (tag: string) => makeEl(tag.toUpperCase()),
        },
        MJVideo: {
          OnFrame: (fn: (t: number) => void) => {
            registeredOnFrame = fn;
          },
        },
      };

      const execInWindow = new Function('window', 'globalThis', `${slotsJs}\n${beatJs}`);
      execInWindow(sandboxWindow, sandboxWindow);
      expect(registeredOnFrame).not.toBeNull();
      registeredOnFrame!(timeSeconds);
      return { valueEl, deltaEl, chartHost };
    };

    // Before edit: positive bar chart
    const before = runSceneFrame(
      compiled.Files[MJ_BEAT_SLOTS_SCRIPT_PATH],
      compiled.Files[compiled.ModuleFile],
      3.0,
    );
    expect(before.valueEl.textContent).toBe('124%');
    expect(before.deltaEl.className).toContain('mj-delta-pos');
    expect(before.deltaEl.className).not.toContain('mj-delta-neg');
    expect(before.deltaEl.getAttribute('data-mj-delta-direction')).toBe('positive');
    expect(before.chartHost.innerHTML).toContain('data-chart-type="bar"');
    expect(before.chartHost.innerHTML).toContain('<rect ');
    expect(before.chartHost.innerHTML).not.toContain('<polyline');

    // Hydrate changed kpiDeltaDirection -> 'negative' and chartType -> 'line' via ApplyBeatSlotEdits
    const spec = createBaseVideoSpec(
      { [compiled.SlottedModule.ModuleID]: compiled.SlottedModule },
      { ...compiled.Files },
    );
    const edited = ApplyBeatSlotEdits(spec, [
      {
        BeatKey: 'beat-kpi',
        SlotValues: {
          kpiValue: '96%',
          kpiDelta: '-12% YoY',
          kpiDeltaDirection: 'negative',
          chartType: 'line',
        },
      },
    ]);
    expect(edited.Valid).toBe(true);

    const after = runSceneFrame(
      edited.Spec.Output!.Source!['16:9']!.Files[MJ_BEAT_SLOTS_SCRIPT_PATH],
      edited.Spec.Output!.Source!['16:9']!.Files[compiled.ModuleFile],
      3.0,
    );
    expect(after.valueEl.textContent).toBe('96%');
    expect(after.deltaEl.textContent).toBe('-12% YoY');
    expect(after.deltaEl.className).toContain('mj-delta-neg');
    expect(after.deltaEl.className).not.toContain('mj-delta-pos');
    expect(after.deltaEl.getAttribute('data-mj-delta-direction')).toBe('negative');
    expect(after.chartHost.innerHTML).toContain('data-chart-type="line"');
    expect(after.chartHost.innerHTML).toContain('<polyline ');
    expect(after.chartHost.innerHTML).toContain('<circle ');
    expect(after.chartHost.innerHTML).not.toContain('<rect ');
  });

  it('preserves $$, $&, $`, and $\' sequences verbatim during inline slot hydration and ApplyBeatSlotEdits (F-4)', () => {
    const dollarCopy = "Save $$5, keep $& intact, keep $` prefix, and keep $' suffix";
    const mod: SlottedBeatModuleSpec = {
      ModuleID: 'mod-dollar',
      BeatKey: 'beat-dollar',
      Name: 'Dollar Promo',
      EntryFile: 'beats/beat-dollar.js',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true },
        { Key: 'subtitle', Label: 'Subtitle', Type: 'text', DefaultValue: '' },
      ],
      SlotValues: { headline: 'Initial headline', subtitle: 'Initial subtitle' },
    };

    const templateJs = [
      '(function() {',
      '  var SLOT_BLOCK = /*__MJ_SLOT_VALUES_START__*/{"headline":"Initial headline","subtitle":"Initial subtitle"}/*__MJ_SLOT_VALUES_END__*/;',
      '  return SLOT_BLOCK;',
      '})();',
    ].join('\n');

    // 1. Direct HydrateSlottedBeatModule preserves $$, $&, $`, and $' verbatim without corrupting JS
    const hydrated = HydrateSlottedBeatModule(mod, {
      Overrides: {
        headline: dollarCopy,
        subtitle: "Price $$99 vs $& ($` / $')",
      },
      TemplateSource: templateJs,
    });
    expect(hydrated.Valid).toBe(true);
    expect(hydrated.HydratedSource).toBeDefined();
    const evalHydrated = new Function(`return ${hydrated.HydratedSource}`)() as Record<string, string>;
    expect(evalHydrated['headline']).toBe(dollarCopy);
    expect(evalHydrated['subtitle']).toBe("Price $$99 vs $& ($` / $')");

    // 2. Compiled scene + ApplyBeatSlotEdits + WithBeatSlots keeps module JS valid and exact
    const compiled = CompileScene({
      Kind: 'Title',
      BeatKey: 'beat-1',
      StartSeconds: 0,
      EndSeconds: 6,
      Headline: 'Original Copy',
      Subtitle: 'Sub',
    });
    const spec = createBaseVideoSpec(
      { [compiled.SlottedModule.ModuleID]: compiled.SlottedModule },
      { ...compiled.Files },
    );
    const editRes = ApplyBeatSlotEdits(spec, [
      {
        BeatKey: 'beat-1',
        SlotValues: {
          headline: dollarCopy,
          subtitle: "$$100 off & $& plus $` and $'",
        },
      },
    ]);
    expect(editRes.Valid).toBe(true);
    const updatedModuleJs = editRes.Spec.Output!.Source!['16:9']!.Files[compiled.ModuleFile];
    const match = /\/\*__MJ_SLOT_VALUES_START__\*\/([\s\S]*?)\/\*__MJ_SLOT_VALUES_END__\*\//.exec(updatedModuleJs);
    expect(match).not.toBeNull();
    const parsedSlots = JSON.parse(match![1]) as Record<string, string>;
    expect(parsedSlots['headline']).toBe(dollarCopy);
    expect(parsedSlots['subtitle']).toBe("$$100 off & $& plus $` and $'");

    // Also verify WithBeatSlots produces valid JS that executes without SyntaxError
    const bundle = WithBeatSlots(
      {
        Format: '16:9',
        EntryFile: 'index.html',
        Files: Object.entries(editRes.Spec.Output!.Source!['16:9']!.Files).map(([Path, Content]) => ({ Path, Content })),
        Assets: [],
        Seed: 1,
      },
      editRes.Spec.MediaExtensions!.SlottedModulesById,
    );
    const bundledModuleJs = bundle.Files.find((f) => f.Path === compiled.ModuleFile)!.Content;
    const bundledSlotsJs = bundle.Files.find((f) => f.Path === MJ_BEAT_SLOTS_SCRIPT_PATH)!.Content;
    const sandbox: Record<string, unknown> = {
      MJVideo: { OnFrame: () => undefined },
    };
    expect(() => new Function('window', 'globalThis', `${bundledSlotsJs}\n${bundledModuleJs}`)(sandbox, sandbox)).not.toThrow();
    const mjSlot = sandbox['mjSlot'] as (key: string, slot: string, fb?: string) => string;
    expect(mjSlot('beat-1', 'headline')).toBe(dollarCopy);
    expect(mjSlot('beat-1', 'subtitle')).toBe("$$100 off & $& plus $` and $'");
  });

  it('deduplicates colliding slugs deterministically in CompileSceneSequence for ASCII collisions and non-ASCII BeatKeys (F-5)', () => {
    // Case 1: 'Beat 1' and 'beat-1' both sanitize to 'beat-1' -> must keep BOTH scenes with unique module IDs, files, and DOM IDs
    const asciiCollision = CompileSceneSequence([
      { Kind: 'Title', BeatKey: 'Beat 1', StartSeconds: 0, EndSeconds: 5, Headline: 'First Scene' },
      { Kind: 'Statement', BeatKey: 'beat-1', StartSeconds: 5, EndSeconds: 10, Statement: 'Second Scene' },
    ]);

    const asciiModules = Object.values(asciiCollision.SlottedModulesById);
    expect(asciiModules).toHaveLength(2);
    expect(asciiModules.map((m) => m.BeatKey)).toEqual(['Beat 1', 'beat-1']);
    expect(asciiModules.map((m) => m.ModuleID)).toEqual(['scene-beat-1', 'scene-beat-1-2']);
    expect(asciiModules.map((m) => m.EntryFile)).toEqual(['beats/beat-1.js', 'beats/beat-1-2.js']);
    expect(asciiCollision.Files['beats/beat-1.js']).toContain('First Scene');
    expect(asciiCollision.Files['beats/beat-1-2.js']).toContain('Second Scene');
    expect(asciiCollision.Files['index.html']).toContain('id="scene-beat-1"');
    expect(asciiCollision.Files['index.html']).toContain('id="scene-beat-1-2"');
    expect(asciiCollision.Files['index.html']).toContain('<script src="beats/beat-1.js"></script>');
    expect(asciiCollision.Files['index.html']).toContain('<script src="beats/beat-1-2.js"></script>');

    // Targeted ApplyBeatSlotEdits updates ONLY 'beat-1' without disturbing 'Beat 1'
    const asciiSpec = createBaseVideoSpec(asciiCollision.SlottedModulesById, { ...asciiCollision.Files });
    const origFirstJs = asciiSpec.Output!.Source!['16:9']!.Files['beats/beat-1.js'];
    const asciiEdit = ApplyBeatSlotEdits(asciiSpec, [
      { BeatKey: 'beat-1', SlotValues: { statement: 'Updated Second Scene' } },
    ]);
    expect(asciiEdit.Valid).toBe(true);
    expect(asciiEdit.Spec.Output!.Source!['16:9']!.Files['beats/beat-1.js']).toBe(origFirstJs);
    expect(asciiEdit.Spec.Output!.Source!['16:9']!.Files['beats/beat-1-2.js']).toContain('Updated Second Scene');

    // Case 2: Two fully non-ASCII BeatKeys both sanitize to 'beat' -> must keep BOTH scenes with unique slugs ('beat', 'beat-2')
    const nonAsciiCollision = CompileSceneSequence([
      { Kind: 'Title', BeatKey: '導入', StartSeconds: 0, EndSeconds: 4, Headline: 'Opening Chapter' },
      { Kind: 'KpiChart', BeatKey: '結果', StartSeconds: 4, EndSeconds: 9, Title: 'Results', KpiLabel: 'ARR', KpiValue: '$20M' },
    ]);

    const nonAsciiModules = Object.values(nonAsciiCollision.SlottedModulesById);
    expect(nonAsciiModules).toHaveLength(2);
    expect(nonAsciiModules.map((m) => m.BeatKey)).toEqual(['導入', '結果']);
    expect(nonAsciiModules.map((m) => m.ModuleID)).toEqual(['scene-beat', 'scene-beat-2']);
    expect(nonAsciiModules.map((m) => m.EntryFile)).toEqual(['beats/beat.js', 'beats/beat-2.js']);
    expect(nonAsciiCollision.Files['beats/beat.js']).toContain('Opening Chapter');
    expect(nonAsciiCollision.Files['beats/beat-2.js']).toContain('$20M');
    expect(nonAsciiCollision.Files['index.html']).toContain('id="scene-beat"');
    expect(nonAsciiCollision.Files['index.html']).toContain('id="scene-beat-2"');
    expect(nonAsciiCollision.Files['index.html']).toContain('id="chart-beat-2"');

    // Exact duplicate BeatKey (including whitespace-padded duplicate) still throws a clear error
    expect(() =>
      CompileSceneSequence([
        { Kind: 'Title', BeatKey: 'beat-dup', StartSeconds: 0, EndSeconds: 4, Headline: 'A' },
        { Kind: 'Statement', BeatKey: ' beat-dup ', StartSeconds: 4, EndSeconds: 8, Statement: 'B' },
      ]),
    ).toThrow(/duplicate BeatKey/i);
  });
});
