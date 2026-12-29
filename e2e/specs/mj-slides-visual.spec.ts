/**
 * Blueprint §11.2–11.6. Build @memberjunction/ng-artifacts and its workspace
 * dependencies, then run pnpm exec playwright test -c e2e/slides/playwright.config.ts.
 * For Chromium only, use pnpm run test:e2e mj-slides-visual.spec.ts. The local
 * fixture mounts the production AOT component. No Explorer login or database.
 */
import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type {} from '../slides/studio';

const root = resolve(__dirname, '../..');
const tokens = readFileSync(resolve(root, 'packages/Angular/Generic/shared/src/lib/_tokens.scss'), 'utf8');
const font = resolve(root, 'packages/AI/VideoStudio/RenderWorker/assets/fonts/Inter-Regular.ttf');
const canvasId = 'active-slide-canvas';
const viewportId = 'slide-viewport';
let bundle: Buffer;

test.beforeAll(async () => {
  // Reuse the esbuild version pinned with our Angular toolchain.
  const builder = createRequire(require.resolve('@angular/build'))('esbuild');
  const build = await builder.build({
    entryPoints: [resolve(__dirname, '../slides/studio.ts')], write: false, bundle: true, minify: true,
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  });
  bundle = Buffer.from(build.outputFiles[0].contents);
});

async function mount(page: Page, aspect = '16:9', brand = '', count = 18, delayFont?: Promise<void>) {
  page.on('pageerror', error => { throw error; });
  await page.route('http://studio.test/**', async route => {
    switch (new URL(route.request().url()).pathname) {
      case '/studio.js':
        return route.fulfill({ contentType: 'text/javascript', body: bundle });
      case '/Inter.ttf':
        await delayFont;
        return route.fulfill({ path: font, contentType: 'font/ttf' });
      default:
        return route.fulfill({ contentType: 'text/html', body: `<!DOCTYPE html><style>
          ${tokens}
          @font-face { font-family: Inter; src: url(/Inter.ttf); font-display: swap; }
          body { margin: 0; } #drawer { height: 100vh; width: 100%; }
          </style><div id="drawer"><main></main></div><script src="/studio.js"></script>` });
    }
  });
  await page.goto(`http://studio.test/?aspect=${aspect}&brand=${brand}&count=${count}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId(viewportId)).toBeVisible();
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => image.decode()));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function select(page: Page, id: string) {
  await page.evaluate(id => window.slides.select(id), id);
  await expect(page.getByTestId('slide-canvas-stage')).toHaveAttribute('data-slide-id', id);
  await settle(page);
}

// DOMRect positions are transformed, scroll metrics aren't. Inspect both, then
// compare every line fragment to the closest clipping ancestors, including SVG.
async function violations(scenes: Locator) {
  return scenes.evaluateAll(elements => {
    const errors: string[] = [];
    const context = document.createElement('canvas').getContext('2d')!;
    // Browser ranges include unpainted font ascender/descender space outside tight
    // display line boxes. Keep each fragment's measured width and test painted ink.
    function ink(text: Node, rect: DOMRect, scale: number) {
      const style = getComputedStyle(text.parentElement!);
      if (style.writingMode !== 'horizontal-tb' || text.parentElement instanceof SVGElement) return rect;
      context.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
      const m = context.measureText(text.textContent!);
      const baseline = rect.top + m.fontBoundingBoxAscent * scale;
      return new DOMRect(rect.left, baseline - m.actualBoundingBoxAscent * scale,
        rect.width, (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) * scale);
    }
    const outside = (a: DOMRect, b: DOMRect) => a.left < b.left - 1 || a.top < b.top - 1 ||
      a.right > b.right + 1 || a.bottom > b.bottom + 1;
    for (const scene of elements) {
      const stage = scene.getBoundingClientRect();
      const footer = scene.querySelector('.mj-footer')?.getBoundingClientRect();
      for (const box of Array.from(scene.querySelectorAll<HTMLElement>('[data-fit-box],.mj-region,.mj-master,.mj-footer'))) {
        const rect = box.getBoundingClientRect();
        if (outside(rect, stage) || (box.hasAttribute('data-fit-box') && (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1)))
          errors.push(`${scene.getAttribute('data-layout')}: ${box.dataset.fitBox || box.className} overflows`);
        if (footer && !scene.classList.contains('mj-bleed') && box.matches('.mj-region') && rect.bottom > footer.top + 1)
          errors.push(`${box.dataset.fitBox} intersects footer`);
      }
      const nodes = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (nodes.nextNode()) {
        const text = nodes.currentNode;
        if (!text.textContent?.trim() || text.parentElement?.closest('button,select,.mj-slide-region-toolbar,.mj-slide-live-block-header,.mj-slide-block-provenance')) continue;
        range.selectNodeContents(text);
        for (const line of Array.from(range.getClientRects())) {
          if (!line.width || !line.height) continue;
          for (let p = text.parentElement; p; p = p.parentElement) {
            if ((p === scene || getComputedStyle(p).overflow !== 'visible') && outside(ink(text, line, stage.height / 720), p.getBoundingClientRect()))
              errors.push(`${scene.getAttribute('data-layout')}: ${text.textContent} outside ${p.getAttribute('class')}`);
            if (p === scene) break;
          }
        }
      }
    }
    return errors;
  });
}

async function geometry(page: Page, width: number) {
  await settle(page);
  const canvas = page.getByTestId(canvasId);
  const result = await canvas.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const viewport = el.parentElement!.getBoundingClientRect();
    return { width: (el as HTMLElement).offsetWidth, height: (el as HTMLElement).offsetHeight,
      x: rect.width, y: rect.height, dx: Math.abs(rect.width - viewport.width), dy: Math.abs(rect.height - viewport.height) };
  });
  expect([result.width, result.height]).toEqual([width, 720]);
  expect(result.x / width).toBeCloseTo(result.y / 720, 4);
  expect(result.x).toBeGreaterThan(0);
  expect(Math.max(result.dx, result.dy)).toBeLessThanOrEqual(1);
  expect(await violations(page.getByTestId('slide-canvas-stage'))).toEqual([]);
  return result;
}

test.use({ contextOptions: { reducedMotion: 'reduce' } });

for (const [aspect, width] of [['16:9', 1280], ['4:3', 960]] as const) {
  test(`${aspect} contains text and fit boxes in all sixteen layouts`, async ({ page }) => {
    await mount(page, aspect);
    const layouts = await page.evaluate(() => window.slides.layouts);
    expect(new Set(layouts).size).toBe(16);
    for (const layout of layouts) {
      await select(page, layout);
      expect.soft(await violations(page.getByTestId('slide-canvas-stage')), layout).toEqual([]);
      const mini = page.getByTestId(`filmstrip-slide-${layout}`).locator('.mj-slide-scene');
      await expect(mini).toHaveAttribute('data-layout', layout);
      await expect(mini).toHaveCSS('width', `${width}px`);
      await expect(mini).toHaveCSS('height', '720px');
    }
    await geometry(page, width);
  });

  test(`${aspect} fullscreen enlarges the centered slide and skips hidden content`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mount(page, aspect);
    await page.evaluate(() => window.slides.present('present'));
    await expect(page.getByTestId(viewportId)).toHaveCSS('height', '1080px');
    const stage = await geometry(page, width);
    expect(stage.x).toBeCloseTo(width * 1.5);
    const rect = (await page.getByTestId(viewportId).boundingBox())!;
    expect(rect.x).toBeCloseTo((1920 - stage.x) / 2);
    // The hidden slide sits between the last layout and the locked ledger.
    const layouts = await page.evaluate(() => window.slides.layouts);
    await select(page, layouts[layouts.length - 1]);
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('slide-canvas-stage')).toHaveAttribute('data-slide-id', 'ledger');
    await expect(page.getByTestId(canvasId)).toContainText('Period 1');
    await geometry(page, width);
    await page.keyboard.press('End');
    await expect(page.getByTestId(canvasId)).toContainText('Period 100');
    await geometry(page, width);
  });
}

test('drawer, split pane, hidden tab, delayed fonts and inspector reserve room for notes', async ({ page }) => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await mount(page, '16:9', '', 30, pending);
  await page.waitForFunction(() => document.fonts.status === 'loading');
  finish();
  const drawer = page.locator('#drawer');
  for (const [width, height, size] of [
    [1440, 900, '640px'], [1440, 900, '680px'], [1440, 900, '760px'], [640, 900, '92vw'],
    [1440, 700, '720px'], [1440, 720, '100%'], [1440, 900, '100%'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await drawer.evaluate((el, size) => { el.style.width = size; }, size);
    if (size === '92vw') expect((await drawer.boundingBox())!.width).toBeCloseTo(588.8, 1);
    await geometry(page, 1280);
    if (!await page.getByTestId('speaker-notes-panel').isVisible()) await page.getByTestId('toggle-speaker-notes').click();
    await settle(page);
    const stage = (await page.getByTestId(viewportId).boundingBox())!;
    const notes = (await page.getByTestId('speaker-notes-panel').boundingBox())!;
    expect(stage.y + stage.height).toBeLessThanOrEqual(notes.y);
    expect(notes.y + notes.height).toBeLessThanOrEqual(height);
    await expect(page.locator('.mj-slides-filmstrip-list')).toHaveCSS('flex-direction', size === '100%' ? 'column' : 'row');
  }
  const before = await geometry(page, 1280);
  await page.evaluate(() => window.slides.inspector());
  expect((await geometry(page, 1280)).x).toBeLessThan(before.x);
  await drawer.evaluate(el => { el.setAttribute('hidden', ''); });
  await expect(page.getByTestId(viewportId)).toBeHidden();
  await drawer.evaluate(el => { el.style.width = '680px'; el.removeAttribute('hidden'); });
  await expect(page.getByTestId(viewportId)).toBeVisible();
  await geometry(page, 1280);
});

type Exported = ReturnType<Window['slides']['exports']>;

async function checkPrint(page: Page, output: Exported, width: number) {
  await page.emulateMedia({ media: 'print' });
  await page.setContent(output.print);
  await settle(page);
  await expect(page.locator('.print-slide-page')).toHaveCount(output.pages);
  await expect(page.locator('body')).not.toContainText('Briefing for the chair');
  await expect(page.locator('.print-slide-page').last()).toContainText('Period 100');
  expect(await violations(page.locator('.print-slide-page .mj-slide-scene'))).toEqual([]);
  if (page.context().browser()?.browserType().name() === 'chromium') {
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const media = pdf.toString('latin1').match(/\/MediaBox\s*\[0 0 [\d.]+ [\d.]+\]/g) ?? [];
    expect(media).toHaveLength(output.pages);
    for (const box of media) expect(box).toContain(`0 0 ${width * 0.75} 540`);
  }
}

async function checkOffline(page: Page, output: Exported, width: number) {
  const requests: string[] = [];
  await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
  await page.setContent(output.html);
  const scene = page.locator('.deck-slide.is-active .mj-slide-scene');
  await expect(page.locator('.deck-slide')).toHaveCount(output.pages);
  await expect(page.locator('body')).not.toContainText('Hidden slide');
  for (const viewport of [{ width: 760, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    await settle(page);
    const bounds = (await scene.boundingBox())!;
    expect(bounds.width / width).toBeCloseTo(bounds.height / 720, 4);
    expect(bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(await violations(scene)).toEqual([]);
  }
  await page.keyboard.press('g');
  await expect(page.locator('.deck-miniature[inert][aria-hidden="true"] .mj-slide-scene')).toHaveCount(output.pages);
  await expect(page.locator('.deck-miniature [id]')).toHaveCount(0);
  await page.locator('.deck-overview-card').last().click();
  await expect(scene).toContainText('Period 100');
  expect(await violations(scene)).toEqual([]);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#mj-slide-counter')).toHaveText(`${output.pages - 1} / ${output.pages}`);
  await page.locator('#mj-btn-next').click();
  await expect(page.locator('#mj-slide-counter')).toHaveText(`${output.pages} / ${output.pages}`);
  expect(requests).toEqual([]);
}

function checkPowerPoint(output: Exported, width: number) {
  expect(output.pages).toBeGreaterThan(17);
  expect(output.reopened).toEqual(output.pages);
  expect(output.pptx).toContain(`<p:sldSz cx="${width * 9525}" cy="${720 * 9525}"`);
  expect(output.notes).toContain('Briefing for the chair');
  expect(output.rows?.slice(-100)).toEqual(Array.from({ length: 100 }, (_, i) => `Period ${i + 1}`));
  const emu = (px: number) => Math.round(px * 9525);
  for (const { RegionID, Bounds: box } of output.frames) {
    expect(output.kpi).toContain(`<a:off x="${emu(box.X)}" y="${emu(box.Y)}"/><a:ext cx="${emu(box.Width)}" cy="${emu(box.Height)}"/>`);
    for (const part of ['Label', 'Value', 'Delta']) expect(output.kpi).toContain(`name="Metric${part}-${RegionID}"`);
  }
}

for (const [aspect, width] of [['16:9', 1280], ['4:3', 960]] as const) {
  test(`${aspect} preserves visible pages, notes, KPI shapes and ledger rows across HTML, PDF and PPTX`, async ({ page, context }) => {
    await mount(page, aspect);
    const output = await page.evaluate(() => window.slides.exports());
    checkPowerPoint(output, width);
    await checkOffline(await context.newPage(), output, width);
    await checkPrint(await context.newPage(), output, width);
  });
}

test('IME survives Enter, drawer resize and an unrelated remote slide update', async ({ page }) => {
  await mount(page);
  const drawer = page.locator('#drawer');
  await drawer.evaluate(el => { el.style.width = '640px'; });
  expect((await geometry(page, 1280)).x / 1280).toBeCloseTo(.475, 2);
  const title = page.getByTestId('editable-slide-title');
  await title.focus();
  // WebKit's End scrolls rather than moving a contenteditable caret on macOS.
  const caret = await title.evaluate(el => {
    const text = el.firstChild!;
    getSelection()!.collapse(text, text.textContent!.length);
    return getSelection()!.focusOffset;
  });
  expect(caret).toBe('Board review'.length);
  await title.dispatchEvent('compositionstart', { bubbles: true });
  await drawer.evaluate(el => { el.style.width = '680px'; });
  await page.evaluate(() => window.slides.remote('SectionHeader', 'New section'));
  // A synthetic composition does not engage the OS IME. Dispatch its key event
  // directly so an ordinary browser Enter does not insert an artificial newline.
  expect(await title.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })))).toBe(true);
  await expect(title).toBeFocused();
  expect(await page.evaluate(() => getSelection()!.focusOffset)).toBe(caret);
  await page.keyboard.insertText(' 会議');
  await title.dispatchEvent('compositionend', { bubbles: true, data: '会議' });
  await title.blur();
  await select(page, 'SectionHeader');
  await expect(title).toHaveText('New section');
  await select(page, 'Title');
  await expect(title).toHaveText('Board review 会議');
});

test('editing nested bullets, redlines, context menus, dragging and locks preserve anchors', async ({ page }) => {
  await mount(page);
  await select(page, 'TitleAndBody');
  const nested = page.getByTestId(canvasId).locator('li li');
  await nested.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' revised');
  await page.getByTestId('filmstrip-slide-Title').click();
  await select(page, 'TitleAndBody');
  await expect(nested).toContainText('revised');
  await expect(nested.locator('strong')).toHaveText('Net');
  await page.evaluate(() => window.slides.suggest());
  await page.getByTestId('stage-accept-title-suggestion-review').click();
  await expect(page.getByTestId('editable-slide-title')).toHaveText('Revised title');
  const first = page.getByTestId('filmstrip-slide-Title');
  const second = page.getByTestId('filmstrip-slide-SectionHeader');
  await first.click({ button: 'right' });
  await expect(page.getByTestId('mj-context-menu-item-duplicate-slide')).toBeVisible();
  await page.keyboard.press('Escape');
  await first.dragTo(second);
  expect((await page.evaluate(() => window.slides.order())).slice(0, 2)).toEqual(['SectionHeader', 'Title']);
  await select(page, 'ledger');
  const locked = await page.evaluate(() => window.slides.current());
  await page.evaluate(() => window.slides.polish());
  expect(await page.evaluate(() => window.slides.current())).toEqual(locked);
});

test('Presenter isolates notes and keeps the audience laser at the origin across resize', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mount(page);
  await page.evaluate(() => window.slides.present('presenter'));
  await expect(page.getByTestId('presenter-next-slide-card').locator('.mj-slide-scene')).toBeVisible();
  await expect(page.getByTestId('presenter-speaker-notes-card')).toContainText('Briefing for the chair');
  await expect(page.getByTestId('presenter-elapsed-timer')).toBeVisible();
  const [audience] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('present-popout-audience-btn').click()]);
  await expect(audience.locator('#stage .mj-headline')).toHaveText('Board review');
  await expect(audience.locator('body')).not.toContainText('Briefing for the chair');
  await page.getByTestId('present-laser-btn').click();
  const viewport = (await page.getByTestId(viewportId).boundingBox())!;
  await page.mouse.move(Math.floor(viewport.x), Math.floor(viewport.y));
  for (const width of [1280, 840]) {
    await audience.setViewportSize({ width, height: 720 });
    await settle(audience);
    const origin = (await audience.locator('#stage').boundingBox())!;
    const dot = (await audience.locator('#laser').boundingBox())!;
    expect(Math.abs(dot.x + dot.width / 2 - origin.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(dot.y + dot.height / 2 - origin.y)).toBeLessThanOrEqual(1);
  }
});

// Hide only the ink. Sampling the actual compositor beneath each line catches
// paper, image, scrim and gradient failures a token-to-token comparison misses.
async function checkContrast(page: Page) {
  const png = await page.screenshot({ scale: 'css', animations: 'disabled', style: '* { -webkit-text-fill-color: transparent !important }' });
  const samples = await page.evaluate(async base64 => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    function luminance(rgb: number[]) {
      const [r, g, b] = rgb.map(n => n / 255).map(v => v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4));
      return .2126 * r + .7152 * g + .0722 * b;
    }
    const selector = '.mj-fit-status,.mj-slide-canvas-stage :is(.mj-kicker,.mj-wordmark,h1,.mj-premise,.mj-photo-caption,.mj-footer)';
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).flatMap(el => {
      const style = getComputedStyle(el);
      const foreground = luminance(style.color.match(/\d+/g)!.map(Number));
      const range = document.createRange();
      range.selectNodeContents(el);
      return Array.from(range.getClientRects()).filter(rect => rect.width && rect.height).flatMap(rect =>
        [.1, .5, .9].map(fraction => {
          const pixel = context.getImageData(rect.left + rect.width * fraction, rect.top + rect.height / 2, 1, 1);
          const background = luminance(Array.from(pixel.data));
          const ratio = (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05);
          return { label: el.className, ratio, minimum: parseFloat(style.fontSize) >= 24 ? 3 : 4.5 };
        }));
    });
  }, png.toString('base64'));
  expect(samples.some(s => s.label.includes('mj-fit-status'))).toBe(true);
  expect(samples.some(s => s.label.includes('mj-kicker'))).toBe(true);
  expect.soft(samples.filter(s => s.ratio < s.minimum)).toEqual([]);
}

for (const brand of ['light', 'dark']) {
  test(`${brand} adverse Brand Kit and Explorer telemetry maintain composited contrast`, async ({ page }) => {
    await mount(page, '16:9', brand);
    await page.evaluate(brand => { document.documentElement.dataset.theme = brand; }, brand);
    for (const layout of ['Title', 'FullBleedImage', 'ledger']) {
      await select(page, layout);
      await checkContrast(page);
    }
    const logo = page.getByTestId(canvasId).locator('img.deck-master-logo');
    await expect(logo).toHaveCSS('object-fit', 'contain');
    expect(await logo.evaluate(img => (img as HTMLImageElement).naturalWidth / (img as HTMLImageElement).naturalHeight)).toBe(4);
  });
}

test.describe('high DPI', () => {
  test.use({ deviceScaleFactor: 2 });

  test('100 slides virtualize inert artwork matching the downscaled active scene', async ({ page }, info) => {
    await mount(page, '16:9', '', 100);
    await page.locator('#drawer').evaluate(el => { el.style.width = '760px'; });
    await geometry(page, 1280);
    const miniatures = page.locator('mj-slide-miniature');
    await expect(miniatures).toHaveCount(100);
    const mounted = miniatures.locator('[inert][aria-hidden="true"] .mj-slide-scene');
    expect(await mounted.count()).toBeGreaterThan(1);
    expect(await mounted.count()).toBeLessThan(100);
    await expect(miniatures.locator('[contenteditable=true], [data-testid^=editable-], mj-artifact-embed-frame, button, input')).toHaveCount(0);
    const mini = page.getByTestId('filmstrip-slide-Title').locator('.mj-slide-scene');
    await expect(mini.locator('.mj-headline')).toHaveText('Board review');
    await expect(mini.locator('.mj-corner-accent svg')).toBeVisible();
    // Compare rendered pixels after averaging at the same low spatial frequency.
    // This keeps the check independent of host-specific glyph antialiasing.
    const screenshots = await Promise.all([page.getByTestId(viewportId), mini].map(el =>
      el.screenshot({ animations: 'disabled', style: '.mj-slides-thumbnail-top {visibility:hidden}' })));
    await info.attach('board-pack-cover-drawer-760', { body: screenshots[0], contentType: 'image/png' });
    await info.attach('board-pack-cover-miniature', { body: screenshots[1], contentType: 'image/png' });
    const delta = await page.evaluate(async images => {
      const pixels = await Promise.all(images.map(async base64 => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + base64;
        await img.decode();
        const context = document.createElement('canvas').getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        // Exclude viewport shadows and rounded corners from the samples.
        context.drawImage(img, img.width * .02, img.height * .02, img.width * .96, img.height * .96, 0, 0, 32, 18);
        return context.getImageData(0, 0, 32, 18).data;
      }));
      const sum = pixels[0].reduce((s, value, i) => s + Math.abs(value - pixels[1][i]), 0);
      return sum / pixels[0].length;
    }, screenshots.map(shot => shot.toString('base64')));
    expect(delta).toBeLessThan(5); // mean absolute channel error on a 0–255 scale
  });
});

test('verified chart geometry, negative values and gaps survive Presenter, audience and export', async ({ page }) => {
  await mount(page, '16:9', 'chart');
  await select(page, 'ChartAndText');
  const stage = page.getByTestId(canvasId);
  await expect(stage.locator('svg.mj-slide-chart-svg circle')).toHaveCount(12);
  await expect(stage).toContainText('Excludes tax.');
  await expect(stage).toContainText('City13');
  await geometry(page, 1280);
  await page.evaluate(() => window.slides.present('presenter'));
  const [audience] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('present-popout-audience-btn').click()]);
  await expect(audience.locator('#stage svg.mj-slide-chart-svg circle')).toHaveCount(12);
  await expect(audience.locator('#stage')).toContainText('City13');
  await expect(page.getByTestId('presenter-next-slide-card')).not.toContainText('Withheld');
  await page.getByTestId('present-next-slide-btn').click();
  await expect(audience.locator('#stage svg.mj-slide-chart-svg')).toHaveCount(0);
  await expect(stage).not.toContainText('Withheld');
  const exported = await page.evaluate(() => window.slides.exports());
  for (const artifact of [exported.print, exported.html, exported.chart!]) {
    expect(artifact).toContain('City13');
    expect(artifact).not.toContain('Withheld');
  }
  expect(exported.chart).toContain('<c:v>-2</c:v>');
  const points = exported.chart!.split('<c:val>')[1];
  expect(points).toContain('<c:pt idx="12">');
  expect(points).not.toContain('<c:pt idx="6">');
});
