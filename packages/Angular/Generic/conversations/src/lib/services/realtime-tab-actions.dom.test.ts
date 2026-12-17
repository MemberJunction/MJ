import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimeTabActions } from './realtime-tab-actions';

describe('RealtimeTabActions', () => {
  let root: HTMLElement;
  let actions: RealtimeTabActions;
  let hit: Element | null;
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');

  beforeEach(() => {
    root = document.createElement('mj-shell');
    document.body.appendChild(root);
    actions = new RealtimeTabActions(root, {
      NavigationSelector: '.demo-nav',
      CardSelector: '.demo-card',
      CardTitleSelector: '.demo-title',
    });
    hit = null;
    // jsdom has no layout engine. Model distinct hit boxes for each child.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
      return new DOMRect(0, Array.from(root.querySelectorAll('*')).indexOf(this) * 10, 80, 10);
    });
    Object.defineProperty(document, 'elementFromPoint', { configurable: true,
      value: (x: number, y: number) => hit ?? root.querySelectorAll('*')[Math.floor(y / 10)] });
  });

  afterEach(() => {
    root.remove();
    vi.restoreAllMocks();
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  });

  function inspect(offset = 0) {
    const result = actions.Execute({ operation: 'inspect', offset });
    if (!result.Data) throw new Error(result.ErrorMessage);
    return result.Data;
  }

  it('dispatches a real click on the displayed control once and invalidates all siblings', () => {
    root.innerHTML = '<button role="tab">Overview</button><mj-card class="demo-card"><span class="demo-title">Team</span>Confidential metadata</mj-card>';
    const click = vi.fn();
    root.lastElementChild!.addEventListener('click', click);
    const { Controls } = inspect();
    expect(Controls.map(c => c.label)).toEqual(['Overview', 'Team']);
    hit = root.querySelector('.demo-title');
    expect(actions.Execute({ operation: 'click', target: Controls[1].target }).Success).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    for (const { target } of Controls) expect(actions.Execute({ operation: 'click', target }).Success).toBe(false);
  });

  it('recognizes only the navigation widgets supplied by the trusted host', () => {
    root.innerHTML = '<button class="demo-nav">Overview</button><button class="other-nav">More</button>';
    expect(inspect().Controls.map(c => c.label)).toEqual(['Overview']);
  });

  it('skips non-rendered markup and denies state-changing inputs, inline actions and disguised submissions', () => {
    root.innerHTML = `
      <div role="tab">Public<script>private()</script><style>.private { color: red }</style>
        <input type="hidden" value="hidden"><span data-mj-sensitive>Secret</span>
      </div>
      <input type="checkbox" role="tab" aria-label="Search">
      <input type="text" formcontrolname="field" aria-label="Search">
      <form role="search"><input type="search" aria-label="Filter"></form>
      <button aria-expanded="true" onclick="submit()">More</button>
      <button aria-expanded="true" aria-label="More">Delete</button>
      <button class="demo-nav" type="submit">Next</button>
      <button class="demo-nav" commandfor="confirm">Next</button>`;
    expect(inspect().Controls.map(c => c.label)).toEqual(['Public']);
  });

  it('never accepts selectors, coordinates or an off-page reference', () => {
    root.innerHTML = '<button role="tab">Summary</button>'.repeat(30);
    expect(actions.Execute({ operation: 'click', target: 'button', x: 5, y: 5 }).Success).toBe(false);
    const first = inspect();
    expect(first.Total).toBe(30);
    const next = inspect(first.NextOffset!);
    expect(next.Controls.length + first.Controls.length).toBe(30);
    expect(next.NextOffset).toBeNull();
    expect(actions.Execute({ operation: 'click', target: first.Controls[0].target }).Success).toBe(false);
    expect(actions.Execute({ operation: 'inspect', offset: -1 }).Success).toBe(false);
  });

  it('filters hidden, disabled, sensitive, destructive, dialog and agent controls', () => {
    root.innerHTML = `
      <button role="tab">Reports<span hidden>hidden</span><span style="display:none">hidden too</span></button>
      <button role="tab" disabled>Home</button><button style="opacity:0" role="tab">Other</button>
      <button aria-expanded="false">Delete project</button><button role="tab">Publish</button>
      <button aria-expanded="false">Pay now</button><button>Unreviewed operation</button>
      <form><button role="tab">Next</button></form>
      <dialog open><button role="tab">Dialog</button></dialog>
      <mj-chat-agents-overlay><button role="tab">Chat area</button></mj-chat-agents-overlay>
      <mj-realtime-session-overlay><button role="tab">Preview</button></mj-realtime-session-overlay>
      <section data-mj-sensitive><button role="tab">Personal</button></section>
      <section data-mj-tab-control-exclude><button role="tab">Excluded</button></section>
      <input type="password" aria-label="Search"><input type="file" aria-label="Filter">
      <input type="search" autocomplete="cc-number" aria-label="Search">
      <input type="search" name="apiKey" aria-label="Search"><input type="search" readonly aria-label="Filter">
      <input aria-label="Regular field"> `;
    expect(inspect().Controls.map(c => c.label)).toEqual(['Reports']);
  });

  it('rejects covered, replaced, relabeled, deactivated and offscreen targets', () => {
    for (const change of [
      (button: HTMLElement) => { hit = document.body; },
      (button: HTMLElement) => button.replaceWith(button.cloneNode(true)),
      (button: HTMLElement) => { button.textContent = 'Different'; },
      (button: HTMLElement) => button.setAttribute('data-mj-sensitive', ''),
      (button: HTMLElement) => { button.getBoundingClientRect = () => new DOMRect(-500, 2, 50, 12); }
    ]) {
      hit = null;
      root.innerHTML = '<button aria-expanded="false">Details</button>';
      const { target } = inspect().Controls[0];
      const click = vi.fn();
      root.firstElementChild!.addEventListener('click', click);
      change(root.querySelector('button')!);
      expect(actions.Execute({ operation: 'click', target }).Success).toBe(false);
      expect(click).not.toHaveBeenCalled();
    }
  });

  it('permits same-origin navigation only and detects a changed destination', () => {
    root.innerHTML = `
      <a href="/app/reports">Reports</a><a href="//example.org/">External</a>
      <a href="javascript:void(0)">JS</a><a href="/logout">Exit</a>
      <a href="/app" target="_blank">New tab</a><a href="/a" download>File</a>`;
    const { Controls } = inspect();
    expect(Controls.map(c => c.label)).toEqual(['Reports']);
    root.querySelector('a')!.href = '/app/other';
    expect(actions.Execute({ operation: 'click', target: Controls[0].target }).Success).toBe(false);
  });

  it('replaces only a search query through a bubbling input event without exposing its value', () => {
    root.innerHTML = '<input type="text" aria-label="Filter views" value="private">';
    const input = root.querySelector('input')!;
    const listener = vi.fn();
    root.addEventListener('input', listener);
    expect(JSON.stringify(inspect())).not.toContain('private');
    const type = (text: string) => actions.Execute({ operation: 'type', target: inspect().Controls[0].target, text });
    expect(type('two\nlines').Success).toBe(false);
    expect(type('reports').Success).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    expect(input.value).toBe('reports');
    const { target } = inspect().Controls[0];
    input.type = 'password';
    expect(actions.Execute({ operation: 'type', target, text: 'test' }).Success).toBe(false);
  });

  it('scrolls a visible region by a fraction of its own viewport', () => {
    root.innerHTML = '<section style="overflow:auto">Private row text</section>';
    const region = root.querySelector('section')!;
    Object.defineProperties(region, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
    const { Controls } = inspect();
    expect(Controls[0]).toMatchObject({ role: 'region', label: 'Scroll area' });
    expect(actions.Execute({ operation: 'scroll', target: Controls[0].target, direction: 'down' }).Success).toBe(true);
    expect(region.scrollTop).toBe(75);
    expect(actions.Execute({ operation: 'scroll', target: inspect().Controls[0].target, direction: 'left' }).Success).toBe(false);
  });
});
