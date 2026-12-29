import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encapsulateStyle } from '@angular/compiler';

/**
 * While the shell loads, its container must stay hidden but keep its layout box (MJ#7515).
 *
 * The tab container lays out the first resource behind the loading screen, and the records Golden
 * Layout refuses to initialize in a 0-size container. The shell marked its loading state with the
 * generic class `hidden`, so a host app's unscoped `.hidden { display: none !important; }` (the
 * Orders BizApp ships one) turned the whole shell into display:none and collapsed the records
 * container to 0x0 while the shell loaded. The loading class must be one no host stylesheet
 * plausibly defines, and the shell's own rule must keep the layout box.
 *
 * The spec reads the class the template binds to `loading`, loads the shell's stylesheet with
 * Angular's emulated encapsulation next to the host rule, and checks the computed style.
 */

/** Stands in for the component id Angular generates for the shell. */
const SHELL_ID = 'shell';

/** The class shell.component.html binds to `loading` on the shell container. */
function loadingClass(): string {
  const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');
  const match = /<div class="shell-container"[^>]*\[class\.([\w-]+)\]="[Ll]oading"/.exec(html);
  if (!match) {
    throw new Error('shell.component.html no longer binds a loading class on .shell-container');
  }
  return match[1];
}

describe('shell loading class', () => {
  const sheets: HTMLStyleElement[] = [];

  beforeAll(() => {
    const shellCss = readFileSync(join(__dirname, 'shell.component.css'), 'utf8');
    // The host app's global rule, as the Orders BizApp loads it (ViewEncapsulation.None).
    const hostCss = '.hidden { display: none !important; }';
    for (const css of [encapsulateStyle(shellCss, SHELL_ID), hostCss]) {
      const sheet = document.createElement('style');
      sheet.textContent = css;
      document.head.appendChild(sheet);
      sheets.push(sheet);
    }
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  afterAll(() => {
    sheets.forEach((sheet) => sheet.remove());
  });

  it('does not use the generic class name `hidden`', () => {
    expect(loadingClass()).not.toBe('hidden');
  });

  it('hides the loading shell without taking away its layout box, even next to a global .hidden rule', () => {
    document.body.innerHTML = `
        <mj-shell _nghost-${SHELL_ID}="">
          <div _ngcontent-${SHELL_ID}="" id="shell" class="shell-container ${loadingClass()} tabs-visible"></div>
        </mj-shell>`;
    const style = getComputedStyle(document.getElementById('shell') as HTMLElement);

    expect(style.display).not.toBe('none');
    expect(style.visibility).toBe('hidden');
  });
});
