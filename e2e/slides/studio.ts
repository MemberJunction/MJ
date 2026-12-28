// Runs in a real browser against the same ngc output shipped to Explorer. This unsaved
// document uses the local collaboration session. No API, credentials or database needed.
import '@angular/compiler';
import { createComponent } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { SlideDeckEngine, type SlideDeckSpec, type SlideLayoutKind, type SlideSpec } from '../../packages/MJCoreEntities/dist/custom/SlideDeckEngine';
import { SlideDeckArtifactViewerComponent } from '../../packages/Angular/Generic/artifacts/dist/lib/components/plugins/slide-deck-artifact-viewer.component';
import { SlideDeckExportService } from '../../packages/Angular/Generic/artifacts/dist/lib/services/slide-deck-export.service';
import { ComputeSlideGeometry, type DocumentBlockExecutionResult } from '../../packages/UI/artifacts-core/dist/index';

const engine = SlideDeckEngine.Instance;
type Aspect = SlideDeckSpec['AspectRatio'];

function image(color: string, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toDataURL();
}

function ledger(rows: number) {
  return ['|Quarter|USD|', '|---|---:|', ...Array.from({ length: rows }, (_, i) => `|Period ${i + 1}|${i % 2 ? -12 : 42}|`)].join('\n');
}

function authored(layout: SlideLayoutKind, index: number): SlideSpec {
  const slide = engine.CreateSlide(layout);
  slide.SlideID = layout;
  slide.SlideNumber = index + 1;
  slide.Title = layout === 'Blank' ? '' : 'Board review';
  slide.Subtitle = 'Operating results';
  slide.SpeakerNotes = 'Briefing for the chair';
  slide.Regions.forEach((region, i) => {
    region.Label = `Unit ${i + 1}`;
    region.MarkdownContent = 'At close';
    if (region.Kind === 'big-number') {
      region.BigNumberLabel = 'Margin';
      region.BigNumberValue = '32%';
      region.BigNumberDelta = '+4%';
    }
    if (region.Kind === 'image') region.ImageUrl = image('white', 320, 180);
    if (region.Kind === 'mj-block') region.Kind = 'rich-text';
  });
  if (layout === 'TitleAndBody') {
    slide.Title = 'Operating margin grew\nacross all markets';
    slide.Regions[0].MarkdownContent = '- Sales\n  - **Net** sales\n- *Expenses*';
  }
  if (layout === 'LiveDataSlide') slide.Regions[0].MarkdownContent = ledger(4);
  return slide;
}

function board(aspect: Aspect, palette: string, count: number): SlideDeckSpec {
  const deck = engine.CreateDefaultDeck('Board review');
  deck.AspectRatio = aspect;
  deck.Master = { ...deck.Master, HeaderText: 'Strategy', ShowDate: false };
  deck.Slides = engine.GetLayoutCatalog().map(({ Kind }, i) => authored(Kind, i));
  deck.Slides.push({ ...authored('TitleAndBody', deck.Slides.length), SlideID: 'confidential', Title: 'Hidden slide', Hidden: true });
  const dense = authored('TitleAndBody', deck.Slides.length);
  dense.SlideID = 'ledger';
  dense.Title = 'Quarterly report';
  dense.Regions = [{ RegionID: 'grid', Kind: 'table', Label: '', MarkdownContent: ledger(100) }];
  dense.Locked = true;
  deck.Slides.push(dense);
  while (deck.Slides.length < count) {
    deck.Slides.push({ ...authored('Title', deck.Slides.length), SlideID: `extra-${deck.Slides.length}` });
  }
  if (palette === 'light' || palette === 'dark') {
    const background = palette === 'dark' ? '#111122' : '#fdfdfd';
    deck.Theme = { ...deck.Theme, ThemeID: 'brand-custom', BrandName: 'Northwind', BackgroundColor: background,
      TextColor: background, MutedTextColor: background, AccentColor: background, PrimaryColor: background,
      SurfaceColor: background, LogoVariants: { ForLightSurface: image('navy', 180, 45), ForDarkSurface: image('white', 180, 45) } };
  }
  return deck;
}

const approved = 'ChartAndText:markets:net';

function addChart(deck: SlideDeckSpec) {
  const chart = deck.Slides.find(s => s.Layout === 'ChartAndText')!;
  chart.Regions[0] = { RegionID: 'markets', Label: 'Net', Kind: 'mj-block', MarkdownContent: 'Excludes tax.',
    BlockSpec: { BlockID: 'net', QueryName: 'Cities', Mode: 'Frozen', Kind: 'SavedQuery', DisplayMode: 'chart',
      ChartType: 'line', FrozenSnapshot: {
        FrozenAt: '2026-10-10T00:00:00Z', FrozenByUserID: 'analyst', FrozenByUserName: 'Analyst',
        SecurityWarningAcknowledged: true, TotalRowCount: 13,
        Columns: [{ Name: 'City', DisplayName: 'City', Type: 'string' }, { Name: 'Net', DisplayName: 'Net', Type: 'number' }],
        Rows: Array.from({ length: 13 }, (_, i) => ({ City: 'City' + (i + 1), Net: i === 6 ? null : i - 2 })),
      },
    },
  };
  const denied = structuredClone(chart);
  denied.SlideID = 'denied';
  denied.Regions[0].BlockSpec!.FrozenSnapshot!.Rows[0].City = 'Withheld';
  deck.Slides.splice(deck.Slides.indexOf(chart) + 1, 0, denied);
}

function exportDeck(deck: SlideDeckSpec) {
  const service = new SlideDeckExportService();
  const results = new Map<string, DocumentBlockExecutionResult>();
  const verification = { VerifiedBlockIds: new Set([approved]) };
  const pptx = service.ExportToPptxPackage(deck, results, null, verification);
  const entries = service.InspectPptxArchiveEntries(pptx.Bytes);
  const visible = pptx.FrozenDeck.Slides.filter(s => !s.Hidden);
  const kpi = visible.find(s => s.Layout === 'KpiStrip')!;
  return {
    print: service.BuildPrintableDeckHtml(deck, results, false, null, verification),
    html: service.ExportToStandaloneHtmlPackage(deck, results, null, verification).Html,
    chart: entries.get('ppt/charts/chart1.xml'),
    pptx: entries.get('ppt/presentation.xml')!,
    notes: entries.get('ppt/notesSlides/notesSlide1.xml')!,
    kpi: entries.get(`ppt/slides/slide${visible.indexOf(kpi) + 1}.xml`)!,
    frames: ComputeSlideGeometry(kpi, deck.AspectRatio).Regions,
    reopened: engine.ImportDeckFromPptxBytes(pptx.Bytes).Slides.length,
    pages: pptx.SlideCount,
    rows: [...entries].filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).map(([, xml]) => xml).join('').match(/Period \d+/g),
  };
}

function studio(viewer: SlideDeckArtifactViewerComponent, render: () => void) {
  return {
    layouts: engine.GetLayoutCatalog().map(l => l.Kind),
    select(id: string) { viewer.SelectSlide(id); render(); },
    async present(mode: 'presenter' | 'present') { await viewer.EnterPresentationMode(mode); render(); },
    inspector() { viewer.ToggleRightDrawer('theme'); render(); },
    exports() { return exportDeck(viewer.Deck); },
    current() { return viewer.ActiveSlide; },
    remote(id: string, title: string) {
      const doc = viewer.CollaborationSession!.YDoc;
      const slide = viewer.Deck.Slides.find(s => s.SlideID === id)!;
      doc.transact(() => doc.getMap<string>('slidesById').set(id, JSON.stringify({ ...slide, Title: title })), 'remote');
      render();
    },
    suggest() {
      viewer.SharedSuggestions = [{ SuggestionID: 'review', SlideID: viewer.ActiveSlideID, Field: 'slide-title',
        AuthorID: 'bob', AuthorName: 'Bob', OriginalText: viewer.ActiveSlide.Title, SuggestedText: 'Revised title',
        Status: 'Pending', CreatedAt: '2026-10-10T12:00:00Z' }];
      viewer.CollaborationSession!.SetSharedSuggestionRaw('review', JSON.stringify(viewer.SharedSuggestions[0]));
      render();
    },
    order() { return viewer.Deck.Slides.map(s => s.SlideID); },
    polish() { viewer.OnPolishActiveSlide(); render(); },
  };
}

declare global {
  interface Window {
    slides: ReturnType<typeof studio>;
  }
}

async function mount() {
  const query = new URL(location.href).searchParams;
  const deck = board(query.get('aspect') === '4:3' ? '4:3' : '16:9', query.get('brand') ?? '', Number(query.get('count')));
  const app = await createApplication();
  const ref = createComponent(SlideDeckArtifactViewerComponent, {
    environmentInjector: app.injector, hostElement: document.querySelector('main')!,
  });
  if (query.get('brand') === 'chart') {
    addChart(deck);
    ref.setInput('GuestSnapshotMode', true);
    ref.setInput('PreVerifiedFrozenSnapshots', { [approved]: { Verified: true }, 'denied:markets:net': { Verified: false } });
  }
  ref.setInput('artifactVersion', { ID: 'draft', ArtifactID: '', VersionNumber: 1, ContentMode: 'Text',
    Configuration: null, Content: engine.SerializeDeckSpec(deck) });
  ref.setInput('readonly', false);
  ref.instance.ShowFilmstrip = true;
  if (!ref.instance.NotesOpen) ref.instance.ToggleNotes();
  app.attachView(ref.hostView);
  ref.changeDetectorRef.detectChanges();
  window.slides = studio(ref.instance, () => ref.changeDetectorRef.detectChanges());
}

void mount();
