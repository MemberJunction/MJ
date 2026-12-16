/**
 * REQ-2.3.3 — the generic FlowStepDomainPreset extension seam.
 *
 * Covers the four contracts an Open App relies on, against the real modules:
 *   1. Registration — ClassFactory providers are discovered; imperative registration overrides by
 *      key; invalid presets are refused; ordering is stable.
 *   2. Palette rendering — presets render under their domain as real buttons, tinted from semantic
 *      tokens via color-mix (never a frozen hex), and a click emits the preset's node type.
 *   3. Node instantiation — dropping a preset creates a step of the BASE type with the preset's
 *      name and configuration, and the canvas node carries the preset's icon and accent.
 *   4. Custom configuration — preset defaults layer over the base type's starting configuration,
 *      and a step whose preset is later unregistered degrades to its base type.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef, ElementRef, RendererFactory2 } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FFlowModule } from '@foblex/flow';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentStepEntity } from '@memberjunction/core-entities';
import { FlowPaletteComponent } from '../lib/components/flow-palette.component';
import { AgentFlowTransformerService, AGENT_STEP_TYPE_CONFIGS } from '../lib/agent-editor/agent-flow-transformer.service';
import { FlowAgentEditorComponent } from '../lib/agent-editor/flow-agent-editor.component';
import type { FlowNode, FlowNodeAddedEvent, FlowNodeTypeConfig } from '../lib/interfaces/flow-types';
import {
  ApplyFlowStepDomainPreset,
  FLOW_STEP_PRESET_BASE_TYPES,
  FLOW_STEP_PRESET_CONFIG_KEY,
  IsFlowStepPresetBaseType,
  FlowStepDomainPresetProvider,
  FlowStepDomainPresetRegistry,
  PresetKeyFromNodeType,
  ReadStepPresetKey,
  ValidateFlowStepDomainPreset,
  type FlowStepDomainPreset,
} from '../lib/presets/flow-step-domain-preset';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CompileFlowToTaskGraph } from '@memberjunction/ai-core-plus';
import { AGENT_STEP_ENTITY_INFO } from './agent-step-entities';

/** A provider registered through the ClassFactory exactly as an Open App would. */
@RegisterClass(FlowStepDomainPresetProvider, 'SpecDomainPresets')
class SpecDomainPresetProvider extends FlowStepDomainPresetProvider {
  public GetPresets(): FlowStepDomainPreset[] {
    return [
      {
        Key: 'spec.wait-for-reply',
        Domain: 'Engagement',
        Label: 'Wait for Reply',
        Description: 'Pause until the contact replies.',
        Icon: 'fa-reply',
        Color: 'var(--mj-brand-primary)',
        BaseStepType: 'External',
        DefaultConfiguration: { domain: 'email-reply', correlationKey: 'payload.WorkflowEnrollment.SubjectRecordID' },
        Sequence: 2,
      },
      {
        Key: 'spec.cool-off',
        Domain: 'Engagement',
        Label: 'Cool-off Period',
        Icon: 'fa-snowflake',
        Color: 'var(--mj-status-info)',
        BaseStepType: 'Wait',
        DefaultStepName: 'Cool off for a day',
        DefaultConfiguration: { durationSeconds: 86400 },
        Sequence: 1,
      },
    ];
  }
}

/** A second registered provider that throws only while a test asks it to. */
let brokenProviderThrows = false;
@RegisterClass(FlowStepDomainPresetProvider, 'SpecBrokenPresets')
class SpecBrokenPresetProvider extends FlowStepDomainPresetProvider {
  public GetPresets(): FlowStepDomainPreset[] {
    if (brokenProviderThrows) throw new Error('provider bug');
    return [];
  }
}

const nurtureEmail: FlowStepDomainPreset = {
  Key: 'spec.send-nurture-email',
  Domain: 'Campaigns',
  Label: 'Send Nurture Email',
  Icon: 'fa-envelope-open-text',
  Color: 'var(--mj-status-success)',
  BaseStepType: 'Action',
  DefaultConfiguration: { template: 'nurture-1' },
};

/** Change detection is not under test, and the editor is not attached to a view. */
class NoopChangeDetectorRef extends ChangeDetectorRef {
  markForCheck(): void {}
  detach(): void {}
  detectChanges(): void {}
  checkNoChanges(): void {}
  reattach(): void {}
}

/** The editor with its step factory and the members under test opened up. */
class TestFlowAgentEditor extends FlowAgentEditorComponent {
  protected override async CreateStepEntity(): Promise<MJAIAgentStepEntity> {
    return new MJAIAgentStepEntity(AGENT_STEP_ENTITY_INFO);
  }
  public AddNode(event: FlowNodeAddedEvent): Promise<void> {
    return this.onNodeAdded(event);
  }
  public get Steps(): MJAIAgentStepEntity[] {
    return this.steps;
  }
  public get Nodes(): FlowNode[] {
    return this.nodes;
  }
  public get PaletteTypes(): FlowNodeTypeConfig[] {
    return this.nodeTypes;
  }
}

function makeEditor(): TestFlowAgentEditor {
  const renderer = TestBed.inject(RendererFactory2).createRenderer(null, null);
  return new TestFlowAgentEditor(
    new NoopChangeDetectorRef(),
    new AgentFlowTransformerService(),
    new ElementRef<HTMLElement>(document.createElement('div')),
    renderer,
  );
}

/** A palette entry of `config` dropped onto the canvas. */
function dropped(config: FlowNodeTypeConfig): FlowNodeAddedEvent {
  return {
    Node: { ID: 'palette-node', Type: config.Type, Label: config.Label, Status: 'default', Position: { X: 0, Y: 0 }, Ports: [] },
    DropPosition: { X: 40, Y: 60 },
  };
}

const registry = (): FlowStepDomainPresetRegistry => FlowStepDomainPresetRegistry.Instance;

/**
 * A preset as a plain-JavaScript provider (or one built against an older type) would hand over: the
 * value arrives through JSON with no compile-time guarantee, exactly the input runtime validation
 * exists for. No type assertion — `JSON.parse` yields an unchecked value.
 */
function untypedPreset(raw: Record<string, unknown>): FlowStepDomainPreset {
  return JSON.parse(JSON.stringify(raw));
}
const presetType = (key: string): FlowNodeTypeConfig => {
  const found = new AgentFlowTransformerService().GetNodeTypeConfigs().find(t => t.PresetKey === key);
  if (!found) throw new Error(`preset ${key} not in palette`);
  return found;
};

beforeEach(() => {
  void SpecDomainPresetProvider;
  void SpecBrokenPresetProvider;
  registry().Clear();
});

afterEach(() => {
  registry().Clear();
});

describe('FlowStepDomainPreset — registration', () => {
  it('discovers ClassFactory-registered providers with zero coupling to the contributor', () => {
    const keys = registry().GetPresets().map(p => p.Key);
    expect(keys).toEqual(['spec.cool-off', 'spec.wait-for-reply']);
  });

  it('adds imperatively registered presets, ordered by domain then sequence then label', () => {
    expect(registry().Register(nurtureEmail)).toBe(true);
    expect(registry().GetPresets().map(p => `${p.Domain}/${p.Key}`)).toEqual([
      'Campaigns/spec.send-nurture-email',
      'Engagement/spec.cool-off',
      'Engagement/spec.wait-for-reply',
    ]);
  });

  it('lets a host override a shipped preset by key, and unregister it again', () => {
    registry().Register({ ...nurtureEmail, Key: 'spec.cool-off', Domain: 'Engagement', Label: 'Host cool-off', BaseStepType: 'Wait' });
    expect(registry().GetPreset('spec.cool-off')?.Label).toBe('Host cool-off');
    registry().Unregister('spec.cool-off');
    expect(registry().GetPreset('spec.cool-off')?.Label).toBe('Cool-off Period');
  });

  it('refuses invalid presets — including a Decision base type, whose configuration cannot be templated', () => {
    const decision = untypedPreset({ ...nurtureEmail, Key: 'bad.decision', BaseStepType: 'Decision' });
    expect(registry().Register(decision)).toBe(false);
    expect(registry().Register({ ...nurtureEmail, Key: ' ' })).toBe(false);
    expect(ValidateFlowStepDomainPreset({ ...nurtureEmail, Icon: '' })).toContain('Icon is required.');
    expect(registry().GetPreset('bad.decision')).toBeNull();
  });

  it('M8: refuses base types the Flow compiler cannot run (Custom) and arbitrary runtime strings', () => {
    for (const bad of ['Custom', 'Webhook', '']) {
      const preset = untypedPreset({ ...nurtureEmail, Key: `bad.${bad || 'empty'}`, BaseStepType: bad });
      expect(ValidateFlowStepDomainPreset(preset)).toEqual([expect.stringContaining('BaseStepType must be one of')]);
      expect(registry().Register(preset)).toBe(false);
    }
    expect(FLOW_STEP_PRESET_BASE_TYPES).not.toContain('Custom');
    expect(FLOW_STEP_PRESET_BASE_TYPES).not.toContain('Decision');
    expect(FLOW_STEP_PRESET_BASE_TYPES.every(t => IsFlowStepPresetBaseType(t))).toBe(true);
  });

  it('M8: refuses a Wait preset that sets both an absolute moment and a duration', () => {
    const both: FlowStepDomainPreset = { ...nurtureEmail, Key: 'bad.wait', BaseStepType: 'Wait', DefaultConfiguration: { until: 'payload.When', durationSeconds: 60 } };
    expect(ValidateFlowStepDomainPreset(both)).toEqual([expect.stringContaining('either "until" or a duration')]);
  });

  it('isolates a provider that throws so the palette still builds', () => {
    brokenProviderThrows = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(registry().GetPresets().map(p => p.Key)).toEqual(['spec.cool-off', 'spec.wait-for-reply']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('SpecBrokenPresets'));
    } finally {
      brokenProviderThrows = false;
      warn.mockRestore();
    }
  });
});

describe('FlowStepDomainPreset — palette rendering', () => {
  function renderPalette(): ComponentFixture<FlowPaletteComponent> {
    TestBed.configureTestingModule({ imports: [CommonModule, FFlowModule], declarations: [FlowPaletteComponent] });
    const fixture = TestBed.createComponent(FlowPaletteComponent);
    fixture.componentRef.setInput('NodeTypes', new AgentFlowTransformerService().GetNodeTypeConfigs());
    fixture.detectChanges();
    return fixture;
  }
  const root = (f: ComponentFixture<FlowPaletteComponent>): HTMLElement => f.nativeElement as HTMLElement;

  it('renders presets under their domain after the built-in categories', () => {
    registry().Register(nurtureEmail);
    const labels = Array.from(root(renderPalette()).querySelectorAll('.mj-flow-palette-category-label')).map(e => e.textContent?.trim());
    expect(labels).toEqual(['Steps', 'Waiting', 'Loops', 'Campaigns', 'Engagement']);
  });

  it('renders each preset as a real button carrying its key, label and preset marker', () => {
    const buttons = Array.from(root(renderPalette()).querySelectorAll<HTMLButtonElement>('button.mj-flow-palette-item--preset'));
    expect(buttons.map(b => b.dataset['presetKey'])).toEqual(['spec.cool-off', 'spec.wait-for-reply']);
    expect(buttons[1].querySelector('.mj-flow-palette-item-label')?.textContent?.trim()).toBe('Wait for Reply');
    expect(buttons[1].querySelector('.mj-flow-palette-item-preset-mark')).not.toBeNull();
    expect(buttons[1].getAttribute('title')).toContain('Pause until the contact replies.');
    expect(buttons[1].getAttribute('title')).toContain('drag');
  });

  it('tints the icon chip from the semantic token with color-mix — no frozen hex', () => {
    const palette = renderPalette();
    expect(palette.componentInstance.GetBgColor('var(--mj-brand-primary)', 0.08)).toBe('color-mix(in srgb, var(--mj-brand-primary) 8%, transparent)');
    const chip = root(palette).querySelector<HTMLElement>('[data-preset-key="spec.wait-for-reply"] .mj-flow-palette-item-icon');
    expect(chip?.getAttribute('style') ?? '').toContain('var(--mj-brand-primary)');
    expect(chip?.getAttribute('style') ?? '').not.toMatch(/#[0-9a-f]{6}/i);
    // Built-in hex accents keep their exact rgba tint.
    expect(palette.componentInstance.GetBgColor('#3B82F6', 0.08)).toBe('rgba(59, 130, 246, 0.08)');
  });

  it('emits the preset node type when clicked', () => {
    const fixture = renderPalette();
    const seen: FlowNodeTypeConfig[] = [];
    fixture.componentInstance.NodeTypeActivated.subscribe(c => seen.push(c));
    root(fixture).querySelector<HTMLButtonElement>('[data-preset-key="spec.cool-off"]')?.click();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ Type: 'preset:spec.cool-off', PresetKey: 'spec.cool-off', Category: 'Engagement' });
    expect(PresetKeyFromNodeType(seen[0].Type)).toBe('spec.cool-off');
  });
});

describe('FlowStepDomainPreset — node instantiation in the Flow Agent editor', () => {
  let editor: TestFlowAgentEditor;

  beforeEach(() => {
    vi.useFakeTimers();
    editor = makeEditor();
    editor.AgentID = 'agent-1';
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('offers the presets in the editor palette alongside every built-in step type', () => {
    registry().Register(nurtureEmail);
    editor.Provider = CreateFakeProvider({ runViewResults: () => [] });
    editor.ngOnInit();
    const types = editor.PaletteTypes.map(t => t.Type);
    expect(types.slice(0, AGENT_STEP_TYPE_CONFIGS.length)).toEqual(AGENT_STEP_TYPE_CONFIGS.map(t => t.Type));
    expect(types).toContain('preset:spec.send-nurture-email');
  });

  it('creates a step of the BASE type with the preset name and configuration', async () => {
    registry().Register(nurtureEmail);
    await editor.AddNode(dropped(presetType('spec.send-nurture-email')));
    const [step] = editor.Steps;
    expect(step.StepType).toBe('Action');
    expect(step.Name).toBe('Send Nurture Email');
    expect(JSON.parse(step.Configuration ?? '{}')).toEqual({ template: 'nurture-1', [FLOW_STEP_PRESET_CONFIG_KEY]: 'spec.send-nurture-email' });
    expect(step.StartingStep).toBe(true);
  });

  it('renders the created node with the preset icon, accent and domain', async () => {
    await editor.AddNode(dropped(presetType('spec.wait-for-reply')));
    const [step] = editor.Steps;
    const node = editor.Nodes.find(n => UUIDsEqual(n.ID, step.ID));
    expect(node).toMatchObject({ Type: 'External', Icon: 'fa-reply', IconColor: 'var(--mj-brand-primary)' });
    expect(node?.Subtitle?.startsWith('Engagement · ')).toBe(true);
    expect(node?.Data?.['PresetKey']).toBe('spec.wait-for-reply');
  });

  it('refuses a drop whose preset was unregistered after the palette was built', async () => {
    const stale = { ...presetType('spec.wait-for-reply'), Type: 'preset:spec.gone' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await editor.AddNode(dropped(stale));
    expect(editor.Steps).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('spec.gone'));
    warn.mockRestore();
  });
});

describe('FlowStepDomainPreset — custom preset configuration', () => {
  it("layers preset defaults over the base type's starting configuration", async () => {
    vi.useFakeTimers();
    const editor = makeEditor();
    editor.AgentID = 'agent-1';
    await editor.AddNode(dropped(presetType('spec.cool-off')));
    await editor.AddNode(dropped(presetType('spec.wait-for-reply')));
    vi.runOnlyPendingTimers();
    vi.useRealTimers();

    const [wait, external] = editor.Steps;
    expect(wait.Name).toBe('Cool off for a day');
    expect(JSON.parse(wait.Configuration ?? '{}')).toEqual({ durationSeconds: 86400, domainPreset: 'spec.cool-off' });
    expect(JSON.parse(external.Configuration ?? '{}')).toEqual({
      domain: 'email-reply',
      correlationKey: 'payload.WorkflowEnrollment.SubjectRecordID',
      domainPreset: 'spec.wait-for-reply',
    });
  });

  it('M8: a Wait preset with `until` drops the base `durationSeconds` (and vice versa) so the step compiles', () => {
    const untilPreset: FlowStepDomainPreset = { ...nurtureEmail, Key: 'spec.until', BaseStepType: 'Wait', DefaultConfiguration: { until: 'payload.RenewalDate' } };
    const fromUntil = JSON.parse(ApplyFlowStepDomainPreset(untilPreset, JSON.stringify({ durationSeconds: 3600 })).Configuration);
    expect(fromUntil).toEqual({ until: 'payload.RenewalDate', domainPreset: 'spec.until' });

    const durationPreset: FlowStepDomainPreset = { ...nurtureEmail, Key: 'spec.dur', BaseStepType: 'Wait', DefaultConfiguration: { durationSeconds: 120 } };
    const fromDuration = JSON.parse(ApplyFlowStepDomainPreset(durationPreset, JSON.stringify({ until: '2027-01-01T00:00:00Z' })).Configuration);
    expect(fromDuration).toEqual({ durationSeconds: 120, domainPreset: 'spec.dur' });

    // The compiler (and the dispatcher's validator) accept exactly-one-of: compile the produced step.
    const compiled = CompileFlowToTaskGraph(
      [{
        ID: 'a0000000-0000-4000-8000-000000000001', Name: 'Wait for renewal', Description: null, StepType: 'Wait', StartingStep: true, Status: 'Active',
        ActionID: null, SubAgentID: null, PromptID: null, LoopBodyType: null, Configuration: JSON.stringify(fromUntil),
        ActionInputMapping: null, ActionOutputMapping: null, TimeoutSeconds: null, RetryCount: 0, OnErrorBehavior: 'fail',
        PositionX: 0, PositionY: 0, Width: 200, Height: 80,
      }],
      [],
      { WorkflowName: 'Renewal', Reasoning: 'spec', Isolation: null, ResolveAgentName: () => null, ResolveActionName: () => null, ResolvePromptName: () => null, TraversalMode: 'sequential' },
    );
    expect(compiled.Errors).toEqual([]);
    expect(compiled.Success).toBe(true);
  });

  it('never lets preset defaults overwrite the preset marker, and survives malformed base JSON', () => {
    const sneaky: FlowStepDomainPreset = { ...nurtureEmail, DefaultConfiguration: { domainPreset: 'someone-else' } };
    expect(ReadStepPresetKey(ApplyFlowStepDomainPreset(sneaky, '{not json').Configuration)).toBe('spec.send-nurture-email');
    expect(ReadStepPresetKey(null)).toBeNull();
    expect(ReadStepPresetKey('[1,2]')).toBeNull();
  });

  it('renders a saved preset step as its plain base type once the preset is no longer registered', () => {
    registry().Register(nurtureEmail);
    const transformer = new AgentFlowTransformerService();
    const step = new MJAIAgentStepEntity(AGENT_STEP_ENTITY_INFO);
    step.NewRecord();
    step.Name = 'Send Nurture Email';
    step.StepType = 'Action';
    step.Status = 'Active';
    step.Configuration = ApplyFlowStepDomainPreset(nurtureEmail, null).Configuration;

    expect(transformer.StepToNode(step).Icon).toBe('fa-envelope-open-text');
    registry().Unregister(nurtureEmail.Key);
    const plain = transformer.StepToNode(step);
    expect(plain.Icon).not.toBe('fa-envelope-open-text');
    expect(plain.IconColor).toBeUndefined();
    expect(plain.Type).toBe('Action');
  });
});

/**
 * A provider shipping Wait presets whose timing the compiler would ignore or the runtime would
 * reject — the plain-JavaScript contributor runtime validation exists for.
 */
@RegisterClass(FlowStepDomainPresetProvider, 'SpecInvalidWaitPresets')
class SpecInvalidWaitPresetProvider extends FlowStepDomainPresetProvider {
  public GetPresets(): FlowStepDomainPreset[] {
    return [
      { ...nurtureEmail, Key: 'spec.bad-wait.duration', Domain: 'Engagement', BaseStepType: 'Wait', DefaultConfiguration: { duration: 60 } },
      { ...nurtureEmail, Key: 'spec.bad-wait.until', Domain: 'Engagement', BaseStepType: 'Wait', DefaultConfiguration: { until: '' } },
      { ...nurtureEmail, Key: 'spec.bad-wait.negative', Domain: 'Engagement', BaseStepType: 'Wait', DefaultConfiguration: { durationSeconds: -1 } },
    ];
  }
}

describe('FlowStepDomainPreset — N4: Wait preset timing', () => {
  const waitPreset = (key: string, cfg: Record<string, unknown>): FlowStepDomainPreset =>
    ({ ...nurtureEmail, Key: key, Domain: 'Timing', Label: `Wait ${key}`, BaseStepType: 'Wait', DefaultConfiguration: cfg });

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ['duration', { duration: 60 }, 'Use "durationSeconds"'],
    ['until-empty', { until: '' }, '"until" must be an ISO-8601 timestamp'],
    ['until-blank', { until: '   ' }, '"until" must be an ISO-8601 timestamp'],
    ['until-garbage', { until: 'not-a-date' }, '"until" must be an ISO-8601 timestamp'],
    ['seconds-negative', { durationSeconds: -1 }, '"durationSeconds" must be a finite number of seconds greater than zero'],
    ['seconds-zero', { durationSeconds: 0 }, '"durationSeconds" must be a finite number of seconds greater than zero'],
    ['seconds-nan', { durationSeconds: Number.NaN }, '"durationSeconds" must be a finite number of seconds greater than zero'],
  ];

  it.each(invalid)('refuses %s at validation and registration, and keeps it out of the palette', (key, cfg, message) => {
    const preset = waitPreset(`spec.n4.${key}`, cfg);
    expect(ValidateFlowStepDomainPreset(preset)).toEqual([expect.stringContaining(message)]);
    expect(registry().Register(preset)).toBe(false);
    expect(registry().GetPreset(preset.Key)).toBeNull();
    expect(new AgentFlowTransformerService().GetNodeTypeConfigs().some(t => t.PresetKey === preset.Key)).toBe(false);
  });

  it('drops a ClassFactory provider\'s invalid Wait presets while its valid neighbours still load', () => {
    void SpecInvalidWaitPresetProvider;
    const keys = registry().GetPresets().map(p => p.Key);
    expect(keys).toEqual(['spec.cool-off', 'spec.wait-for-reply']);
  });

  it('accepts a positive durationSeconds and an ISO-8601 until, and offers both in the palette', () => {
    const seconds = waitPreset('spec.n4.seconds', { durationSeconds: 60 });
    const until = waitPreset('spec.n4.until', { until: '2027-01-01T00:00:00Z' });
    expect(ValidateFlowStepDomainPreset(seconds)).toEqual([]);
    expect(ValidateFlowStepDomainPreset(until)).toEqual([]);
    expect(registry().Register(seconds)).toBe(true);
    expect(registry().Register(until)).toBe(true);
    const paletteKeys = new AgentFlowTransformerService().GetNodeTypeConfigs().map(t => t.PresetKey);
    expect(paletteKeys).toEqual(expect.arrayContaining(['spec.n4.seconds', 'spec.n4.until']));
  });

  it('withdraws a registered preset whose timing is made invalid after registration', () => {
    const cfg: Record<string, unknown> = { durationSeconds: 60 };
    const preset = waitPreset('spec.n4.mutated', cfg);
    expect(registry().Register(preset)).toBe(true);
    cfg['durationSeconds'] = -1;
    expect(registry().GetPreset(preset.Key)).toBeNull();
  });

  it('drops a valid ISO until preset as a Wait that does NOT inherit the base durationSeconds, and compiles it', async () => {
    registry().Register(waitPreset('spec.n4.until', { until: '2027-01-01T00:00:00Z' }));
    vi.useFakeTimers();
    const editor = makeEditor();
    editor.AgentID = 'agent-1';
    await editor.AddNode(dropped(presetType('spec.n4.until')));
    vi.runOnlyPendingTimers();
    vi.useRealTimers();

    const [step] = editor.Steps;
    expect(step.StepType).toBe('Wait');
    const configuration = JSON.parse(step.Configuration ?? '{}');
    expect(configuration).toEqual({ until: '2027-01-01T00:00:00Z', [FLOW_STEP_PRESET_CONFIG_KEY]: 'spec.n4.until' });
    expect('durationSeconds' in configuration).toBe(false);

    const compiled = CompileFlowToTaskGraph(
      [{
        ID: 'a0000000-0000-4000-8000-000000000002', Name: step.Name, Description: null, StepType: 'Wait', StartingStep: true, Status: 'Active',
        ActionID: null, SubAgentID: null, PromptID: null, LoopBodyType: null, Configuration: step.Configuration,
        ActionInputMapping: null, ActionOutputMapping: null, TimeoutSeconds: null, RetryCount: 0, OnErrorBehavior: 'fail',
        PositionX: 0, PositionY: 0, Width: 200, Height: 80,
      }],
      [],
      { WorkflowName: 'Fixed date', Reasoning: 'spec', Isolation: null, ResolveAgentName: () => null, ResolveActionName: () => null, ResolvePromptName: () => null, TraversalMode: 'sequential' },
    );
    expect(compiled.Errors).toEqual([]);
    expect(compiled.Success).toBe(true);
  });

  it('drops a valid durationSeconds preset with the preset length, not the base 3,600 seconds', async () => {
    registry().Register(waitPreset('spec.n4.seconds', { durationSeconds: 60 }));
    vi.useFakeTimers();
    const editor = makeEditor();
    editor.AgentID = 'agent-1';
    await editor.AddNode(dropped(presetType('spec.n4.seconds')));
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    expect(JSON.parse(editor.Steps[0].Configuration ?? '{}')).toEqual({ durationSeconds: 60, [FLOW_STEP_PRESET_CONFIG_KEY]: 'spec.n4.seconds' });
  });
});
