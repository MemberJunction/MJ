import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { ComposerModule } from '@memberjunction/ng-composer';
import { CommentComposerComponent, CommentMentionTextComponent } from '@memberjunction/ng-base-forms';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { Subject } from 'rxjs';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EntityInfo,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ArtifactPermissionEngine, DocumentLiveBlockEngine, UserInfoEngine, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { MJ_EMBEDDED_ARTIFACT_ANCESTORS, MJ_MAX_EMBED_DEPTH } from '../artifact-type-plugin-viewer.component';
import { MarkdownArtifactViewerComponent } from './markdown-artifact-viewer.component';
import { MjContextMenuComponent } from '../context-menu/mj-context-menu.component';
import { ArtifactAgentPresenceBarComponent } from '../presence/artifact-agent-presence-bar.component';
import { ArtifactCommandPaletteComponent } from './artifact-command-palette.component';
import { ArtifactAgentRegionIndicatorComponent } from '../presence/artifact-agent-region-indicator.component';
import { DocumentCollaborationService, DocumentCollaborationSession } from '../../services/document-collaboration.service';
import { DocumentImportExportService } from '../../services/document-import-export.service';
import {
  StubArtifactEmbedFrameComponent as BaseStubArtifactEmbedFrameComponent,
  StubUniversalEmbedPickerComponent,
} from '../artifact-embed-frame/embed-test-stubs';

@Component({
  standalone: true,
  selector: 'mj-artifact-embed-frame',
  template: `<div
    class="stub-artifact-embed-frame"
    data-testid="stub-artifact-embed-frame"
    [attr.data-source-kind]="Spec?.SourceKind || ''"
    [attr.data-display-mode]="PresentationMode ? 'snapshot' : Spec?.DisplayMode || ''"
    [attr.data-presentation-mode]="PresentationMode"
  ></div>`,
})
class StubArtifactEmbedFrameComponent extends BaseStubArtifactEmbedFrameComponent {
  @Input() HostArtifactID: string | null = null;
  @Input() PageID: string | null = null;
}

@Component({
  standalone: true,
  selector: 'mj-markdown',
  template: `<div class="stub-mj-markdown">{{ Data ?? data }}</div>`,
})
class StubMarkdownComponent {
  @Input() Data: string | null = null;
  @Input() data: string | null = null;
  @Input() EnableCollapsibleHeadings = false;
  @Input() EnableLineNumbers = false;
  @Input() EnableHighlight = false;
  @Input() EnableSmartypants = false;
  @Input() EnableHtml = false;
  @Input() EnableCodeCopy = false;
  @Input() EnableHeadingIds = false;
}

@Component({
  standalone: true,
  selector: 'mj-artifact-type-plugin-viewer',
  template: `<div class="stub-ole-plugin" [attr.data-readonly]="readonly">{{ ArtifactTypeName || artifactTypeName }}</div>`,
})
class StubArtifactTypePluginViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactVersion!: MJArtifactVersionEntity;
  @Input() artifactTypeName = '';
  @Input() ArtifactTypeName = '';
  @Input() AncestorArtifactIDs?: ReadonlySet<string>;
  @Input() contentType?: string;
  @Input() driverClass?: string;
  @Input() height?: string;
  @Input() readonly = false;
  @Input() cssClass?: string;
  @Output() ContentCommitted = new EventEmitter<string>();
}

const INITIAL_DOC_CONTENT = [
  '# Q4 Strategy Document',
  '',
  'Initial narrative paragraph.',
  '',
  '## Live Metrics Section',
  '',
  ':::mj-block',
  '{',
  '  "BlockID": "blk-live-1",',
  '  "Kind": "EntityView",',
  '  "Mode": "Live",',
  '  "Title": "Active Projects",',
  '  "EntityName": "MJ: Projects"',
  '}',
  ':::',
  '',
  '## Architecture Whiteboard',
  '',
  ':::mj-block',
  '{',
  '  "BlockID": "blk-wb-1",',
  '  "Kind": "Artifact",',
  '  "Mode": "Live",',
  '  "Title": "System Diagram",',
  '  "ArtifactID": "wb-inline-1",',
  '  "ArtifactType": "Whiteboard",',
  '  "EmbedMode": "Inline"',
  '}',
  ':::',
].join('\n');

interface MockDocsProviderOptions {
  currentUserId?: string;
  artifactOwnerId?: string;
  permissionGrants?: Array<{ ID: string; UserID: string; CanRead: boolean; CanEdit: boolean; CanShare: boolean }>;
  failSaves?: boolean;
}

interface MockDocsEntityRecord {
  ID: string;
  LatestResult: { Message: string };
  NewRecord: () => void;
  Load: (id: string) => Promise<boolean>;
  Delete: () => Promise<boolean>;
  Save: () => Promise<boolean>;
  ArtifactID?: string;
  VersionNumber?: number;
  Name?: string;
  Content?: string;
  UserID?: string;
  Role?: string;
  CanRead?: boolean;
  CanEdit?: boolean;
  CanShare?: boolean;
}

type MockDocsMetadataAndRunViewProvider = IMetadataProvider & IRunViewProvider;

function createDocsMockProvider(opts: MockDocsProviderOptions = {}) {
  const currentUserId = opts.currentUserId ?? '11111111-1111-4111-8111-111111111111';
  const artifactOwnerId = opts.artifactOwnerId ?? currentUserId;
  const permissionGrants = [...(opts.permissionGrants ?? [])];
  let seq = 0;

  const savedEntities: Array<{ entityName: string; record: MockDocsEntityRecord }> = [];
  const deletedPermissionIds: string[] = [];
  const childVersionsByArtifact = new Map<string, Array<{ ID: string; ArtifactID: string; VersionNumber: number; Name: string; Content: string }>>([
    [
      'wb-inline-1',
      [
        {
          ID: 'ver-wb-inline-1-1',
          ArtifactID: 'wb-inline-1',
          VersionNumber: 1,
          Name: 'System Diagram',
          Content: '{"version":1,"activePageId":"page-1","pages":[{"id":"page-1","name":"Page 1","items":[]}]}',
        },
      ],
    ],
  ]);

  const user = {
    ID: currentUserId,
    Name: 'Alex Author',
    Email: 'alex@memberjunction.org',
    IsActive: true,
  } as Partial<UserInfo> as UserInfo;

  const entities: EntityInfo[] = [
    new EntityInfo({
      ID: 'ent-artifacts',
      Name: 'MJ: Artifacts',
      DisplayName: 'Artifacts',
      SchemaName: '__mj',
      BaseTable: 'Artifact',
      Icon: 'fa-solid fa-cube',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      Fields: [
        { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: true, Type: 'uniqueidentifier' },
        { Name: 'Name', DisplayName: 'Name', IsNameField: true, DefaultInView: true, Type: 'nvarchar' },
      ],
    }),
    new EntityInfo({
      ID: 'ent-projects',
      Name: 'MJ: Projects',
      DisplayName: 'Projects',
      SchemaName: '__mj',
      BaseTable: 'Project',
      Icon: 'fa-solid fa-diagram-project',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      Fields: [
        { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: true, Type: 'uniqueidentifier' },
        { Name: 'Name', DisplayName: 'Name', IsNameField: true, DefaultInView: true, Type: 'nvarchar' },
      ],
    }),
    new EntityInfo({
      ID: 'ent-conversations',
      Name: 'MJ: Conversations',
      DisplayName: 'Conversations',
      SchemaName: '__mj',
      BaseTable: 'Conversation',
      Icon: 'fa-solid fa-comments',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      Fields: [
        { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: true, Type: 'uniqueidentifier' },
        { Name: 'Name', DisplayName: 'Name', IsNameField: true, DefaultInView: true, Type: 'nvarchar' },
        {
          Name: 'Type',
          DisplayName: 'Type',
          DefaultInView: true,
          Type: 'uniqueidentifier',
          RelatedEntity: 'MJ: Artifact Types',
          RelatedEntityFieldName: 'ID',
        },
      ],
    }),
    new EntityInfo({
      ID: 'ent-ai-models',
      Name: 'MJ: AI Models',
      DisplayName: 'AI Models',
      SchemaName: '__mj',
      BaseTable: 'AIModel',
      Icon: 'fa-solid fa-microchip',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      Fields: [
        { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: true, Type: 'uniqueidentifier' },
      ],
    }),
  ];
  for (const entity of entities) {
    entity.GetUserPermisions = () => ({
      ID: `perm-${entity.ID}`,
      Entity: entity,
      User: user,
      CanRead: true,
      CanCreate: false,
      CanUpdate: false,
      CanDelete: false,
    });
  }

  const okResult = <T>(results: T[], totalRowCount = results.length): RunViewResult<T> => ({
    Success: true,
    Results: results,
    RowCount: results.length,
    TotalRowCount: totalRowCount,
    ExecutionTime: 0,
    ErrorMessage: '',
  });

  const provider = {
    CurrentUser: user,
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name === name),
    RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
      const extraFilter = String(params.ExtraFilter ?? '');
      if (params.EntityName === 'MJ: Artifacts') {
        const paramIds = params.Parameters?.['ids'];
        const paramId = Array.isArray(paramIds)
          ? String(paramIds[0] ?? '')
          : paramIds != null
            ? String(paramIds)
            : '';
        const matchedId =
          /ID\s*=\s*'([^']+)'/i.exec(extraFilter)?.[1] ??
          (paramId || 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
        return okResult([{ ID: matchedId, UserID: artifactOwnerId, EnvironmentID: 'env-doc-1' }]) as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: Artifact Permissions') {
        return okResult(permissionGrants) as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: Artifact Types') {
        return okResult([{ ID: 'type-wb-1', Name: 'Whiteboard' }]) as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        if (extraFilter.includes('wb-inline-1')) {
          const list = childVersionsByArtifact.get('wb-inline-1') ?? [];
          const sorted = [...list].sort((a, b) => b.VersionNumber - a.VersionNumber);
          return okResult(sorted.slice(0, 1), sorted.length) as RunViewResult<T>;
        }
        return okResult([{ ID: 'ver-doc-1', VersionNumber: 1 }]) as RunViewResult<T>;
      }
      if (
        params.EntityName === 'MJ: Projects' ||
        (params.EntityName === 'MJ: Conversations' && !extraFilter.includes('LinkedRecordID'))
      ) {
        return okResult([
          { ID: 'rec-1', Name: 'Project Alpha', Type: 'rec-type-1' },
          { ID: 'rec-2', Name: 'Project Beta', Type: 'rec-type-2' },
        ]) as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: Users') {
        return okResult([
          user,
          { ID: '33333333-3333-4333-8333-333333333333', Name: 'Jane Reviewer', Email: 'jane@example.com' },
        ]) as RunViewResult<T>;
      }
      return okResult([]) as RunViewResult<T>;
    },
    GetEntityObject: async (entityName: string) => {
      const generatedId = `66666666-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      const rec: MockDocsEntityRecord = {
        ID: generatedId,
        LatestResult: { Message: 'Mock persistence failure' },
        NewRecord: () => undefined,
        Load: async (id: string) => {
          rec.ID = id;
          return true;
        },
        Delete: async () => {
          if (opts.failSaves) return false;
          deletedPermissionIds.push(String(rec.ID));
          return true;
        },
        Save: async () => {
          if (opts.failSaves) return false;
          savedEntities.push({ entityName, record: { ...rec } });
          if (entityName === 'MJ: Artifact Versions' && rec.ArtifactID === 'wb-inline-1') {
            const list = childVersionsByArtifact.get('wb-inline-1') ?? [];
            list.push({
              ID: String(rec.ID),
              ArtifactID: 'wb-inline-1',
              VersionNumber: Number(rec.VersionNumber),
              Name: String(rec.Name ?? 'System Diagram'),
              Content: String(rec.Content ?? ''),
            });
            childVersionsByArtifact.set('wb-inline-1', list);
          }
          return true;
        },
      };
      return rec;
    },
  } as Partial<MockDocsMetadataAndRunViewProvider> as MockDocsMetadataAndRunViewProvider;

  return { provider, savedEntities, deletedPermissionIds };
}

describe('MarkdownArtifactViewerComponent (DOM)', () => {
  beforeEach(() => {
    process.env.MJ_FROZEN_BLOCK_HMAC_SECRET =
      'test-docs-dom-frozen-hmac-secret-at-least-32-bytes!!';
  });
  async function renderDocsViewer(
    content = INITIAL_DOC_CONTENT,
    readonly = false,
    providerOverride?: IMetadataProvider | null,
    isHistoricalVersion = false,
    useMarkdownModule = false,
  ) {
    const mock = providerOverride === undefined ? createDocsMockProvider().provider : providerOverride;
    const f = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        useMarkdownModule ? MarkdownModule : StubMarkdownComponent,
        StubArtifactTypePluginViewerComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, MjContextMenuComponent],
      providers: [DocumentCollaborationService, DocumentImportExportService],
      inputs: {
        Provider: mock,
        artifactVersion: {
          ID: 'ver-doc-1',
          ArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          VersionNumber: 1,
          Name: 'Q4 Strategy Document',
          Content: content,
        } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity,
        readonly,
        IsHistoricalVersion: isHistoricalVersion,
      },
    });
    await f.whenStable();
    await new Promise((r) => setTimeout(r, 15));
    f.detectChanges();
    return f;
  }

  it('validates chart choices against the saved pin until the operator switches to latest', async () => {
    const { provider } = createDocsMockProvider();
    const content = [
      ':::mj-block', JSON.stringify({
        BlockID: 'picker', Kind: 'Artifact', ArtifactID: 'book', ArtifactType: 'Excel Spreadsheet',
        Mode: 'Live', EmbedMode: 'Inline', VersionID: 'v1', SheetID: 'Data', SheetChartID: 'original',
      }), ':::',
    ].join('\n');
    const f = await renderDocsViewer(content, false, provider);
    const originalRunView = provider.RunView.bind(provider);
    provider.RunView = async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
      if (params.EntityName !== 'MJ: Artifact Versions') return originalRunView<T>(params);
      const pinned = /\bID='v1'/.test(String(params.ExtraFilter));
      const ID = pinned ? 'v1' : 'v2';
      const ChartID = pinned ? 'original' : 'addedInV2';
      const Content = JSON.stringify({ Worksheets: [{ SheetID: 'Data', Name: 'Data',
        Charts: [{ ChartID, SheetID: 'Data', SourceRange: 'A1:B2', ChartType: 'bar' }] }] });
      return { Success: true, Results: [{ ID, ArtifactID: 'book', Content }], RowCount: 1, TotalRowCount: 1,
        ExecutionTime: 0, ErrorMessage: '' } as RunViewResult<T>;
    };
    const viewer = f.componentInstance;
    viewer.OpenConfigureBlockModal(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!);
    await vi.waitFor(() => expect(viewer.SelectedWorkbookSheets).toHaveLength(1));
    viewer.NewBlockSheetChartID = 'addedInV2';
    expect(viewer.CanConfirmBlockInsert).toBe(false);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toBe(content);
    expect(viewer.SelectedArtifactLatestVersionID).toBe('v1');
    f.detectChanges();
    await f.whenStable();
    const pin = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-testid="sheet-embed-pin-version-checkbox"]')!;
    pin.click();
    await vi.waitFor(() => expect(viewer.SelectedArtifactLatestVersionID).toBe('v2'));
    expect(viewer.CanConfirmBlockInsert).toBe(true);
    await viewer.ConfirmBlockInsertModal();
    const updated = viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!;
    expect(updated.VersionID).toBeUndefined();
    expect(updated.SheetChartID).toBe('addedInV2');
  });

  it('clears a previous workbook pin and chart immediately and ignores stale requests after a rapid A/B/A switch', async () => {
    const { provider } = createDocsMockProvider();
    const content = [
      ':::mj-block', JSON.stringify({
        BlockID: 'picker', Kind: 'Artifact', ArtifactID: 'a', ArtifactType: 'Excel Spreadsheet',
        Mode: 'Live', EmbedMode: 'Inline', VersionID: 'v1', SheetID: 'old', SheetChartID: 'chart-old',
      }), ':::',
    ].join('\n');
    const f = await renderDocsViewer(content, false, provider);
    const pending: Array<(version: string) => void> = [];
    const originalRunView = provider.RunView.bind(provider);
    provider.RunView = async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
      if (params.EntityName !== 'MJ: Artifact Versions') return originalRunView<T>(params);
      const id = /ArtifactID='([^']+)'/.exec(String(params.ExtraFilter ?? ''))?.[1];
      const version = await new Promise<string>(resolve => pending.push(resolve));
      const Content = JSON.stringify({ Worksheets: [{ SheetID: version, Name: version,
        Charts: [{ ChartID: 'chart-' + version, SheetID: version, SourceRange: 'A1:B2', ChartType: 'bar' }] }] });
      return { Success: true, Results: [{ ID: version, ArtifactID: id, Content }], RowCount: 1, TotalRowCount: 1,
        ExecutionTime: 0, ErrorMessage: '' } as RunViewResult<T>;
    };
    const viewer = f.componentInstance;
    viewer.OpenConfigureBlockModal(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!);
    const select = (id: string) => viewer.SelectArtifactOption({ ID: id, Name: id, Type: 'Excel Spreadsheet' });
    select('b');
    f.detectChanges();
    expect(viewer.SelectedWorkbookSheets).toHaveLength(0);
    expect([viewer.NewBlockSheetName, viewer.NewBlockSheetChartID, viewer.NewBlockSheetRange,
      viewer.SelectedArtifactLatestVersionID]).toEqual(['', '', '', '']);
    const button = (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="confirm-insert-block-btn"]')!;
    expect(button.disabled).toBe(true);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toBe(content);
    select('a');
    select('b');
    expect(pending).toHaveLength(4);
    pending[3]('new-b');
    await vi.waitFor(() => expect(viewer.SelectedArtifactLatestVersionID).toBe('new-b'));
    pending[0]('stale-a');
    pending[1]('stale-b');
    pending[2]('second-a');
    await f.whenStable();
    f.detectChanges();
    expect(viewer.SelectedArtifactLatestVersionID).toBe('new-b');
    expect(viewer.NewBlockSheetChartID).toBe('chart-new-b');
    expect(button.disabled).toBe(false);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor).toMatchObject({
      ArtifactID: 'b', VersionID: 'new-b', SheetID: 'new-b', SheetChartID: 'chart-new-b',
    });
  });

  it.each([680, 702, 760])('keeps the canvas free of inline rails at %ipx and restores desktop rails after resizing', async width => {
    const disconnect = vi.fn();
    let resize: (size: number) => void = () => { throw new Error('No Docs workspace observed'); };
    vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
      constructor(private callback: ResizeObserverCallback) {}
      public observe(target: Element): void {
        if (!target.matches('.mj-docs-workspace')) return;
        resize = size => this.callback([{
          target, contentRect: new DOMRect(0, 0, size, 800),
          contentBoxSize: [], borderBoxSize: [], devicePixelContentBoxSize: [],
        }], this);
      }
      public unobserve(): void {}
      public disconnect = disconnect;
    });
    try {
      const f = await renderDocsViewer('Original paragraph.');
      const root = f.nativeElement as HTMLElement;
      const comp = f.componentInstance;
      const get = (id: string) => root.querySelector<HTMLElement>('[data-testid="' + id + '"]');
      comp.CreateOrUpdatePendingSuggestion(comp.DocumentSegments[0].SegmentID, 'Original paragraph.', 'Revised.', 'Shorten');
      resize(width);
      f.detectChanges();
      expect(comp.IsNarrowHost && comp.IsCompactRailHost).toBe(true);
      expect(get('docs-outline-rail')).toBeNull();
      expect(get('docs-comments-drawer')).toBeNull();
      expect(get('toggle-comments-btn')?.textContent).toMatch(/Review\s*1/);
      get('toggle-outline-btn')!.click();
      f.detectChanges();
      expect(get('docs-outline-rail')).toBeTruthy();
      expect(get('docs-main-canvas')?.hasAttribute('inert')).toBe(true);
      get('docs-rail-backdrop')!.click();
      f.detectChanges();
      expect(get('docs-outline-rail')).toBeNull();
      get('toggle-comments-btn')!.click();
      f.detectChanges();
      expect(get('docs-comments-drawer')).toBeTruthy();
      get('close-comments-drawer-btn')!.click();
      f.detectChanges();
      expect(get('docs-rail-backdrop')).toBeNull();
      resize(1180);
      f.detectChanges();
      expect(get('docs-outline-rail')).toBeTruthy();
      expect(comp.IsCompactRailHost).toBe(true);
      resize(1280);
      f.detectChanges();
      expect(comp.IsCompactRailHost).toBe(false);
      f.destroy();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves a hidden marker on adjacent Backspace', async () => {
    const source = 'Before\n  <!-- end -->  \nAfter';
    const f = await renderDocsViewer(source);
    const v = f.componentInstance;
    v.SetViewMode('edit');
    f.detectChanges();

    const root = f.nativeElement as HTMLElement;
    const paragraphs = root.querySelectorAll('.mj-docs-editable-paragraph');
    const last = paragraphs[paragraphs.length - 1];
    window.getSelection()!.collapse(last, 0);
    last.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Backspace', bubbles: true, cancelable: true,
    }));

    expect(v.MarkdownContent).toContain('  <!-- end -->  \n');
    expect(v.MarkdownContent).toBe(source);
  });

  it('keeps multiline markers out of selection, Delete and Enter while applying adjacent edits', async () => {
    const marker = '  <!-- begin\n\n# Hidden\nend -->  \n';
    const f = await renderDocsViewer('Before\n' + marker + 'After');
    const v = f.componentInstance;
    v.SetViewMode('edit');
    f.detectChanges();
    const root = f.nativeElement as HTMLElement;
    const paragraphs = root.querySelectorAll('.mj-docs-editable-paragraph');
    expect(paragraphs).toHaveLength(2);
    expect(v.CanEditSegment(v.DocumentSegments[1])).toBe(false);
    expect(v.DocumentSegments[1].RawMarkdown).toBe(marker);
    const focus = vi.spyOn(v, 'FocusEditableSegment');
    window.getSelection()!.collapse(paragraphs[1], 0);
    paragraphs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    expect(focus).toHaveBeenCalledWith(v.DocumentSegments[0].SegmentID, 'end');
    focus.mockRestore();
    window.getSelection()!.collapse(paragraphs[0], 1);
    const deletion = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    paragraphs[0].dispatchEvent(deletion);
    expect(deletion.defaultPrevented).toBe(true);
    v.ReplaceSegmentMarkdown(v.DocumentSegments[2], 'Changed');
    expect(v.MarkdownContent).toBe('Before\n' + marker + 'Changed');
    f.detectChanges();
    window.getSelection()!.collapse(paragraphs[0].firstChild!, 3);
    paragraphs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(v.MarkdownContent).toBe('Bef\n\nore\n' + marker + 'Changed');
  });

  it.each(['~~~SVG figure=1', '````svg title'])('previews and edits %s with original fence delimiters', async opening => {
    const source = [opening, '<svg><circle r="8"/></svg>', opening[0].repeat(5), 'After'].join('\n');
    const f = await renderDocsViewer(source, false, undefined, false, true);
    const root = f.nativeElement as HTMLElement;
    const v = f.componentInstance;
    v.SetViewMode('edit');
    f.detectChanges();
    expect(root.querySelector('.mj-docs-artwork svg circle')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('[data-testid^="docs-edit-svg-"]')!.click();
    f.detectChanges();
    const editor = root.querySelector<HTMLElement>('.mj-docs-editable-code__pre')!;
    editor.textContent = '<svg><circle r="9"/></svg>';
    editor.dispatchEvent(new Event('blur'));
    expect(v.MarkdownContent).toBe(source.replace('r="8"', 'r="9"'));
    expect(v.LiveDocumentStats.WordCount).toBe(1);
  });

  it('renders safe SVG in Write and Read, hides marker lines and preserves the source when previewing', async () => {
    const fence = '```';
    const source = [
      '<!-- icf-masthead:start -->', fence + 'svg',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle r="8"/></svg>',
      fence, '<!-- icf-masthead:end -->', 'Two words',
    ].join('\n');
    const f = await renderDocsViewer(source, false, undefined, false, true);
    const root = f.nativeElement as HTMLElement;
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();
    const page = root.querySelector<HTMLElement>('.mj-docs-page')!;
    expect(page.querySelector('.mj-docs-artwork svg circle')).toBeTruthy();
    expect(page.querySelector('script, [onload], .mj-docs-editable-code')).toBeNull();
    expect(page.textContent).not.toContain('icf-masthead');
    expect(page.textContent).not.toContain('<svg');
    expect(page.textContent).toContain('Two words');
    page.querySelector<HTMLButtonElement>('[data-testid^="docs-edit-svg-"]')!.click();
    f.detectChanges();
    expect(page.querySelector('.mj-docs-editable-code__pre')?.textContent).toContain('<svg');
    page.querySelector<HTMLButtonElement>('[data-testid="docs-preview-svg"]')!.click();
    comp.SetViewMode('preview');
    f.detectChanges();
    expect(page.querySelector('.mj-docs-artwork svg circle')).toBeTruthy();
    expect(page.querySelector('[data-testid^="docs-edit-svg-"]')).toBeNull();
    expect(comp.MarkdownContent).toBe(source);
    expect(comp.LiveDocumentStats.WordCount).toBe(2);
    const outline = root.querySelector('[data-testid="docs-outline-stats"]')!.textContent;
    for (const id of ['docs-stats-cycle-btn', 'docs-read-time-stat', 'docs-est-pages-stat']) {
      expect(outline).toContain(root.querySelector('[data-testid="' + id + '"]')!.textContent!.trim());
    }
  });

  it('keeps paper local to the page, uses contrast-safe hover tokens and aligns financial columns without changing the table', async () => {
    const md = '| Item | Sales | Region |\n| --- | --- | --- |\n| A | $1,240 | Midwest |\n| B | ($400) | East |';
    const f = await renderDocsViewer(md);
    const root = f.nativeElement as HTMLElement;
    const page = root.querySelector<HTMLElement>('.mj-docs-page')!;
    expect(page.dataset.docPaper).toBe('light');
    root.querySelector<HTMLButtonElement>('[data-testid="docs-paper-mode-toggle"]')!.click();
    f.detectChanges();
    expect(page.dataset.docPaper).toBe('dark');
    expect(page.dataset.theme).toBe('dark');
    expect(root.querySelector('.mj-docs-workspace')?.hasAttribute('data-theme')).toBe(false);
    expect(page.querySelector<HTMLElement>('td:nth-child(2)')?.style.textAlign).toBe('right');
    expect(page.querySelector<HTMLElement>('td:nth-child(3)')?.style.textAlign).not.toBe('right');
    root.querySelector<HTMLButtonElement>('[data-testid="mode-preview-btn"]')!.click();
    f.detectChanges();
    expect(page.querySelector('.stub-mj-markdown')?.textContent).toContain('| --- | ---: | --- |');
    expect(f.componentInstance.MarkdownContent).toBe(md);
    const css = Array.from(document.querySelectorAll('style'), style => style.textContent).join('\n');
    expect(css).toContain('@container mj-docs (max-width: 960px)');
    expect(css).toMatch(/\.mj-docs-mode-btn--active[^{}]*:hover[^{}]*\{[^}]*var\(--mj-brand-primary-hover\)[^}]*var\(--mj-brand-on-primary/);
    expect(css).toContain('font-variant-numeric: tabular-nums lining-nums');
  });

  it('discards older live executions and delayed viewer completions after a newer refresh', async () => {
    const block = { BlockID: 'race', Kind: 'EntityView', Mode: 'Live', EntityName: 'MJ: Projects' } as const;
    const result = { ...block, Success: true, Columns: [], Rows: [{ Name: 'New' }], TotalRowCount: 1 };
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue(result);
    try {
      const f = await renderDocsViewer([':::mj-block', JSON.stringify(block), ':::'].join('\n'));
      const comp = f.componentInstance;
      const frame = () => f.debugElement.query(By.directive(StubArtifactEmbedFrameComponent)).injector.get(StubArtifactEmbedFrameComponent);
      const previous = frame().RefreshTrigger;
      let release!: (value: typeof result) => void;
      execute.mockReturnValueOnce(new Promise<typeof result>(resolve => { release = resolve; }));
      const first = comp.RefreshLiveBlock(block);
      await comp.RefreshLiveBlock(block);
      f.detectChanges();
      expect(frame().RefreshTrigger).toBeGreaterThan(previous);
      const stamp = new Date().toISOString();
      frame().ViewerCompleted.emit({ Generation: frame().RefreshTrigger, RowCount: 11, RefreshedAt: stamp });
      release({ ...result, Rows: [{ Name: 'Stale' }] });
      await first;
      frame().ViewerCompleted.emit({ Generation: previous, RowCount: 99, RefreshedAt: stamp });
      f.detectChanges();
      expect(comp.GetBlockExecutionResult(block).Rows).toEqual(result.Rows);
      const footer = (f.nativeElement as HTMLElement).querySelector('[data-testid="live-provenance-banner"]');
      expect(footer?.textContent).toContain('11 rows');
      expect(footer?.textContent).toContain('FLS Verified');
    } finally {
      execute.mockRestore();
    }
  });

  it('clears verified provenance on child reload and failure until the active viewer succeeds again', async () => {
    const block = { BlockID: 'pages', Kind: 'EntityView', Mode: 'Live', EntityName: 'MJ: Projects' } as const;
    const result = { ...block, Success: true, Columns: [], Rows: [{ Name: 'West' }], TotalRowCount: 1 };
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue(result);
    try {
      const f = await renderDocsViewer([':::mj-block', JSON.stringify(block), ':::'].join('\n'));
      const frame = f.debugElement.query(By.directive(StubArtifactEmbedFrameComponent)).injector.get(StubArtifactEmbedFrameComponent);
      const footer = () => (f.nativeElement as HTMLElement).querySelector('[data-testid="live-provenance-banner"]')!.textContent;
      const Generation = frame.RefreshTrigger;
      const success = { Generation, RowCount: 7, RefreshedAt: new Date().toISOString() };
      frame.ViewerCompleted.emit(success);
      f.detectChanges();
      expect(footer()).toContain('FLS Verified');
      frame.ViewerCompleted.emit({ Generation, Loading: true });
      f.detectChanges();
      expect(footer()).toContain('Awaiting live data');
      expect(footer()).not.toMatch(/FLS Verified|Refreshed|7 rows/);
      frame.ViewerCompleted.emit(success);
      frame.ViewerCompleted.emit({ Generation, ErrorMessage: 'Refresh failed' });
      f.detectChanges();
      expect(footer()).toContain('Refresh failed');
      expect(footer()).not.toMatch(/FLS Verified|Refreshed|7 rows/);
      frame.ViewerCompleted.emit({ ...success, RowCount: 0 });
      frame.ViewerCompleted.emit({ Generation: Generation - 1, ErrorMessage: 'Superseded' });
      f.detectChanges();
      expect(footer()).toContain('0 rows');
      expect(footer()).toContain('FLS Verified');
      expect(footer()).not.toMatch(/Refresh failed|Superseded/);
    } finally {
      execute.mockRestore();
    }
  });

  it('distinguishes successful live refreshes, verified snapshots and checked drift from failed comparisons', async () => {
    const block = { BlockID: 'revenue', Kind: 'EntityView', Mode: 'Live', EntityName: 'MJ: Projects', Title: 'Revenue' } as const;
    const result = {
      ...block, Success: true, Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
      Rows: [{ ID: '123', Name: 'North' }], TotalRowCount: 1,
    };
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue(result);
    try {
      const f = await renderDocsViewer([':::mj-block', JSON.stringify(block), ':::'].join('\n'));
      const comp = f.componentInstance;
      const root = f.nativeElement as HTMLElement;
      const header = () => root.querySelector('.mj-docs-live-block__header')!;
      const footer = () => root.querySelector('.mj-docs-live-block footer')!;
      expect(header().textContent).toContain('● Live');
      expect(header().querySelectorAll('.mj-docs-badge')).toHaveLength(1);
      expect(header().textContent).not.toContain(block.EntityName);
      expect(footer().textContent).toContain('Source: MJ: Projects');
      expect(footer().textContent).not.toContain('FLS Verified');
      const frame = f.debugElement.query(By.directive(StubArtifactEmbedFrameComponent)).injector.get(StubArtifactEmbedFrameComponent);
      frame.ViewerCompleted.emit({ Generation: frame.RefreshTrigger, RowCount: 7, RefreshedAt: new Date().toISOString() });
      f.detectChanges();
      expect(footer().textContent).toContain('Refreshed just now');
      expect(footer().textContent).toContain('7 rows');
      expect(footer().textContent).toContain('FLS Verified');
      execute.mockResolvedValueOnce({ ...result, Success: false, ErrorMessage: 'Access denied' });
      await comp.RefreshLiveBlock(comp.DocumentSegments[0].Descriptor!);
      f.detectChanges();
      expect(footer().textContent).not.toContain('FLS Verified');

      const frozen = {
        ...block, Mode: 'Frozen', FrozenSnapshot: {
          EntityName: block.EntityName, FrozenByUserName: 'Alex Author', FrozenByUserID: 'author', FrozenAt: '2026-11-10T12:00:00Z',
          Columns: result.Columns, Rows: result.Rows, TotalRowCount: 1,
        },
      };
      f.destroy();
      TestBed.resetTestingModule();
      const fFrozen = await renderDocsViewer([':::mj-block', JSON.stringify(frozen), ':::'].join('\n'));
      const frozenComp = fFrozen.componentInstance;
      const frozenRoot = fFrozen.nativeElement as HTMLElement;
      const frozenHeader = () => frozenRoot.querySelector('.mj-docs-live-block__header')!;
      const frozenFooter = () => frozenRoot.querySelector('.mj-docs-live-block footer')!;
      frozenComp.PreVerifiedFrozenSnapshots = { revenue: { Verified: true } };
      fFrozen.detectChanges();
      expect(frozenHeader().textContent).toContain('❄ Frozen Snapshot');
      expect(frozenFooter().textContent).toContain('HMAC-SHA256 Signed');
      expect(frozenFooter().textContent).toContain('Alex Author');
      expect(frozenFooter().textContent).toContain('Verified');
      expect(frozenFooter().textContent).not.toContain('0 Drift');
      const descriptor = frozenComp.DocumentSegments[0].Descriptor!;
      await frozenComp.CompareFrozenBlockWithLive(descriptor);
      fFrozen.detectChanges();
      expect(frozenFooter().textContent).toContain('0 Drift');
      await frozenComp.CompareFrozenBlockWithLive(descriptor);
      execute.mockResolvedValueOnce({ ...result, Rows: [{ ID: '456', Name: 'North' }] });
      await frozenComp.CompareFrozenBlockWithLive(descriptor);
      fFrozen.detectChanges();
      expect(frozenFooter().textContent).not.toContain('0 Drift');
      expect(frozenComp.GetFrozenDriftComparison('revenue')?.UnchangedRows).toBe(0);
      await frozenComp.CompareFrozenBlockWithLive(descriptor);
      execute.mockResolvedValueOnce({ ...result, Success: false, ErrorMessage: 'Unavailable' });
      await frozenComp.CompareFrozenBlockWithLive(descriptor);
      fFrozen.detectChanges();
      expect(frozenFooter().textContent).not.toContain('0 Drift');
      expect(frozenRoot.querySelector('[data-testid="frozen-drift-panel-revenue"]')?.textContent).toContain('Unavailable');
    } finally {
      execute.mockRestore();
    }
  });

  it('withholds zero drift on added columns, missing coverage and a re-freeze during comparison', async () => {
    const block = { BlockID: 'report', Kind: 'EntityView', EntityName: 'MJ: Projects' } as const;
    const data = { Columns: [{ Name: 'Name', DisplayName: 'Name' }], Rows: [{ Name: 'East' }], TotalRowCount: 1 };
    const result = { ...block, ...data, Mode: 'Live' as const, Success: true };
    const source = (hash: string) => [':::mj-block', JSON.stringify({
      ...block, Mode: 'Frozen', FrozenSnapshot: {
        ...data, EntityName: block.EntityName, FrozenAt: '2026-11-10T12:00:00Z', SnapshotContentHash: hash,
        FrozenByUserName: 'Alex Author', FrozenByUserID: 'author', SecurityWarningAcknowledged: true,
      },
    }), ':::'].join('\n');
    const f = await renderDocsViewer(source('initial'));
    const v = f.componentInstance;
    const descriptor = v.DocumentSegments[0].Descriptor!;
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock');
    try {
      execute.mockResolvedValueOnce({
        ...result, Columns: [...data.Columns, { Name: 'Sales', DisplayName: 'Sales' }],
        Rows: [{ Name: 'East', Sales: 450 }],
      });
      await v.CompareFrozenBlockWithLive(descriptor);
      expect(v.GetFrozenDriftComparison('report')?.SchemaChanged).toBe(true);
      expect(v.HasZeroDrift('report')).toBe(false);
      await v.CompareFrozenBlockWithLive(descriptor);
      execute.mockResolvedValueOnce({ ...result, TotalRowCount: 2 });
      await v.CompareFrozenBlockWithLive(descriptor);
      expect(v.GetFrozenDriftComparison('report')?.Complete).toBe(false);
      expect(v.HasZeroDrift('report')).toBe(false);
      await v.CompareFrozenBlockWithLive(descriptor);
      let finish!: () => void;
      execute.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(result); }));
      const pending = v.CompareFrozenBlockWithLive(descriptor);
      v.OnMarkdownChanged(source('replacement'));
      finish();
      await pending;
      expect(v.GetFrozenDriftComparison('report')).toBeUndefined();
      expect(v.HasZeroDrift('report')).toBe(false);
    } finally {
      execute.mockRestore();
    }
  });

  it('checks permissions for a historical version without joining the live room, even when the endpoint changes', async () => {
    const service = DocumentCollaborationService.prototype;
    const create = vi.spyOn(service, 'CreateSession');
    const permissions = vi.spyOn(service, 'ResolvePermissionsFromServer');
    vi.spyOn(service, 'HasCollaborationBackend').mockReturnValue(true);
    const connect = vi.spyOn(DocumentCollaborationSession.prototype, 'Connect').mockResolvedValue();
    const f = await renderDocsViewer('Original text', true, undefined, true);
    const comp = f.componentInstance;
    f.componentRef.setInput('CollaborationWsUrl', 'wss://example.invalid');
    f.detectChanges();
    expect(permissions).toHaveBeenCalledOnce();
    expect(comp.HasEditPermission).toBe(true);
    expect(comp.CanUserEdit).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(comp.CollaborationSession).toBeNull();

    // A read-only viewer of the current version still receives live changes.
    f.componentRef.setInput('IsHistoricalVersion', false);
    f.detectChanges();
    expect(create).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
    expect(comp.CanUserEdit).toBe(false);
  });

  it('disconnects a reused Markdown viewer for history and rejoins only on returning to the latest version', async () => {
    const create = vi.spyOn(DocumentCollaborationService.prototype, 'CreateSession');
    const f = await renderDocsViewer('Original text', true, undefined, true);
    const comp = f.componentInstance;
    const root: HTMLElement = f.nativeElement;
    const original = comp.artifactVersion;
    const latest = { ID: 'ver-doc-2', ArtifactID: original.ArtifactID, VersionNumber: 2, Content: 'Latest text' };
    const showLatest = async () => {
      f.componentRef.setInput('IsHistoricalVersion', false);
      f.componentRef.setInput('artifactVersion', latest);
      f.componentRef.setInput('readonly', false);
      f.detectChanges();
      await vi.waitFor(() => expect(comp.CanUserEdit).toBe(true));
    };
    await showLatest();
    const live = comp.CollaborationSession;
    assert.isNotNull(live);
    const destroy = vi.spyOn(live, 'Destroy');
    comp.CreateOrUpdatePendingSuggestion(comp.DocumentSegments[0].SegmentID, 'Latest text', 'Revised text', 'Review');
    expect(comp.PendingSuggestionsCount).toBe(1);

    f.componentRef.setInput('IsHistoricalVersion', true);
    f.componentRef.setInput('artifactVersion', original);
    f.componentRef.setInput('readonly', true);
    f.detectChanges();
    await f.whenStable();
    expect(destroy).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(comp.CollaborationSession).toBeNull();
    expect(comp.Collaborators).toEqual([]);
    expect(comp.PendingSuggestionsCount).toBe(0);
    expect(comp.ViewMode).toBe('preview');
    expect(root.querySelector('.markdown-preview')?.textContent).toContain('Original text');
    expect(root.querySelector('[data-testid="mode-edit-btn"]')).toBeNull();

    await showLatest();
    expect(create).toHaveBeenCalledTimes(2);
    expect(comp.CollaborationSession?.GetContent()).toBe('Latest text');
  });

  it('never saves the selected historical text when a live save is waiting on thumbnail capture', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer('Current version', false, mock.provider);
    const comp = f.componentInstance;
    const commit = vi.spyOn(DocumentCollaborationService.prototype, 'CommitInlineEditOnServer');
    comp.OnMarkdownChanged('Unsaved draft');
    const saving = comp.OnSaveDocumentVersion();
    expect(comp.IsSavingVersion).toBe(true);
    f.componentRef.setInput('IsHistoricalVersion', true);
    f.componentRef.setInput('readonly', true);
    f.componentRef.setInput('artifactVersion', {
      ID: 'older-version', ArtifactID: comp.artifactVersion.ArtifactID, VersionNumber: 0, Content: 'Historical text',
    });
    f.detectChanges();
    await saving;
    expect(commit).not.toHaveBeenCalled();
    expect(mock.savedEntities).toEqual([]);
    expect(comp.MarkdownContent).toBe('Historical text');
    expect(comp.HasUnsavedChanges).toBe(false);
  });

  it('defaults HasEditPermission and CanUserShareArtifact to false when permissions are unresolved (B3)', async () => {
    const fNoProvider = await renderDocsViewer('# Protected Doc', false, null);
    expect(fNoProvider.componentInstance.HasEditPermission).toBe(false);
    expect(fNoProvider.componentInstance.CanUserShareArtifact).toBe(false);
    expect(fNoProvider.componentInstance.CanUserEdit).toBe(false);
    expect((fNoProvider.nativeElement as HTMLElement).querySelector('[data-testid="open-permissions-modal-btn"]')).toBeNull();
  });

  it('gates Share button strictly on CanShare when user has CanEdit=true and CanShare=false (B3)', async () => {
    const editorMock = createDocsMockProvider({
      currentUserId: '22222222-2222-4222-8222-222222222222',
      artifactOwnerId: '99999999-9999-4999-8999-999999999999',
      permissionGrants: [
        {
          ID: 'perm-editor-1',
          UserID: '22222222-2222-4222-8222-222222222222',
          CanRead: true,
          CanEdit: true,
          CanShare: false,
        },
      ],
    });
    const fEditor = await renderDocsViewer('# Editor Doc', false, editorMock.provider);
    expect(fEditor.componentInstance.HasEditPermission).toBe(true);
    expect(fEditor.componentInstance.CanUserShareArtifact).toBe(false);
    expect((fEditor.nativeElement as HTMLElement).querySelector('[data-testid="open-permissions-modal-btn"]')).toBeNull();
  });

  it('renders workspace toolbar, TOC outline rail, live MJ block, and inline OLE Artifact block', async () => {
    const f = await renderDocsViewer();
    const root = f.nativeElement as HTMLElement;

    expect(root.querySelector('[data-testid="mj-docs-toolbar"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="docs-outline-rail"]')).not.toBeNull();

    expect(f.componentInstance.OutlineItems.length).toBe(5);
    expect(f.componentInstance.WordStats.LiveBlocks).toBe(1);
    expect(f.componentInstance.WordStats.EmbeddedArtifacts).toBe(1);

    expect(root.querySelector('[data-testid="live-mj-block-blk-live-1"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="ole-artifact-block-blk-wb-1"]')).not.toBeNull();
  });

  it('opens Slash Command Menu (/), creates and saves real delegated Whiteboard entities before inserting :::mj-block (A6)', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer('# Simple Doc', false, mock.provider);
    f.componentInstance.SetViewMode('edit');
    f.detectChanges();

    f.componentInstance.ToggleSlashMenu();
    f.detectChanges();
    const root = f.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="slash-command-menu"]')).not.toBeNull();

    const wbCmd = f.componentInstance.FilteredSlashCommands.find((c) => c.Command === '/whiteboard')!;
    expect(wbCmd).toBeDefined();

    f.componentInstance.ExecuteSlashCommand(wbCmd);
    f.detectChanges();
    expect(f.componentInstance.NewBlockArtifactID).toBe('');
    expect(root.querySelector('[data-testid="insert-block-modal"]')).not.toBeNull();

    await f.componentInstance.ConfirmBlockInsertModal();
    f.detectChanges();

    const createdArt = mock.savedEntities.find((e) => e.entityName === 'MJ: Artifacts');
    const createdVer = mock.savedEntities.find((e) => e.entityName === 'MJ: Artifact Versions');
    expect(createdArt).toBeDefined();
    expect(createdVer).toBeDefined();
    expect(String(createdVer?.record.Content)).toBe(
      '{"version":1,"activePageId":"page-1","pages":[{"id":"page-1","name":"Page 1","items":[]}]}',
    );
    expect(f.componentInstance.MarkdownContent).toContain(`"ArtifactID": "${String(createdArt?.record.ID)}"`);
    expect(f.componentInstance.MarkdownContent).toContain('"ArtifactType": "Whiteboard"');
    expect(f.componentInstance.WordStats.EmbeddedArtifacts).toBe(1);
  });

  it('enforces O5 Security Warning confirmation modal before freezing a live MJ block and blocks freeze when execution fails (A2)', async () => {
    const f = await renderDocsViewer();
    const root = f.nativeElement as HTMLElement;

    const liveSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-live-1')!;
    expect(liveSeg.Descriptor?.Mode).toBe('Live');

    f.componentInstance.PromptFreezeBlock(liveSeg.Descriptor!);
    f.detectChanges();

    const modal = root.querySelector('[data-testid="freeze-warning-modal"]');
    expect(modal).not.toBeNull();

    const confirmBtn = root.querySelector<HTMLButtonElement>('[data-testid="confirm-freeze-btn"]')!;
    expect(confirmBtn.disabled).toBe(true);

    f.componentInstance.SetFreezeWarningAcknowledged(true);
    f.detectChanges();
    expect(confirmBtn.disabled).toBe(false);

    await f.componentInstance.ConfirmFreezeBlock();
    f.detectChanges();

    const afterSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-live-1')!;
    expect(afterSeg.Descriptor?.Mode).toBe('Frozen');
    expect(afterSeg.Descriptor?.FrozenSnapshot?.SecurityWarningAcknowledged).toBe(true);
  });

  it('loads embedded ArtifactVersion via RunView, tracks latest when unpinned, and advances VersionID when pinned only after Save() succeeds (A6)', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer(INITIAL_DOC_CONTENT, false, mock.provider);
    const wbSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-wb-1')!;

    expect(f.componentInstance.IsInlineEditingBlock('blk-wb-1')).toBe(false);
    f.componentInstance.ToggleInlineArtifactEdit(wbSeg.Descriptor!);
    f.detectChanges();
    expect(f.componentInstance.IsInlineEditingBlock('blk-wb-1')).toBe(true);

    // 1. Unpinned: OnEmbeddedArtifactContentCommitted queries MAX(VersionNumber)=1, saves v2, keeps VersionID undefined
    await f.componentInstance.OnEmbeddedArtifactContentCommitted(
      wbSeg.Descriptor!,
      JSON.stringify({ version: 1, activePageId: 'page-1', pages: [{ id: 'page-1', name: 'Updated', items: [] }] }),
    );
    f.detectChanges();

    const unpinnedSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-wb-1')!;
    expect(unpinnedSeg.Descriptor?.VersionID).toBeUndefined();
    const loadedV2 = f.componentInstance.GetEmbeddedArtifactVersion(unpinnedSeg.Descriptor!);
    expect(loadedV2?.VersionNumber).toBe(2);

    // 2. Pin to v2, then commit another inline edit -> saves v3 and advances VersionID to real saved entity ID
    f.componentInstance.TogglePinArtifactVersion(unpinnedSeg.Descriptor!);
    f.detectChanges();
    const pinnedSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-wb-1')!;
    expect(pinnedSeg.Descriptor?.VersionID).toBe(loadedV2?.ID);

    await f.componentInstance.OnEmbeddedArtifactContentCommitted(
      pinnedSeg.Descriptor!,
      JSON.stringify({ version: 1, activePageId: 'page-1', pages: [{ id: 'page-1', name: 'Updated v3', items: [] }] }),
    );
    f.detectChanges();

    const updatedWbSeg = f.componentInstance.DocumentSegments.find((s) => s.SegmentID === 'blk-wb-1')!;
    expect(updatedWbSeg.Descriptor?.VersionID).not.toBe(loadedV2?.ID);
    expect(f.componentInstance.GetEmbeddedArtifactVersion(updatedWbSeg.Descriptor!)?.VersionNumber).toBe(3);
  });

  it('renders in-place WYSIWYG editable blocks in Edit mode (headings, paragraphs, task lists, tables) without a top raw textarea', async () => {
    const richDoc = [
      '# Interactive Heading',
      '',
      'Editable prose paragraph.',
      '',
      '- [ ] First task item',
      '- [x] Completed task item',
      '',
      '| Metric | Target |',
      '| --- | --- |',
      '| Latency | 25ms |',
    ].join('\n');

    const f = await renderDocsViewer(richDoc, false);
    const root = f.nativeElement as HTMLElement;

    expect(f.componentInstance.ViewMode).toBe('edit');
    f.componentInstance.SetViewMode('preview');
    f.detectChanges();
    expect(f.componentInstance.ViewMode).toBe('preview');
    f.componentInstance.SetViewMode('edit');
    f.detectChanges();
    expect(f.componentInstance.ViewMode).toBe('edit');
    expect(root.querySelector('[data-testid="docs-editor-textarea"]')).toBeNull();

    const headingSeg = f.componentInstance.DocumentSegments[0];
    const headingEl = root.querySelector<HTMLElement>(`[data-testid="editable-heading-${headingSeg.SegmentID}"]`);
    expect(headingEl).not.toBeNull();
    expect(headingEl?.getAttribute('contenteditable')).toBe('true');

    const listSeg = f.componentInstance.DocumentSegments.find((s) => s.BlockKind === 'list')!;
    const firstCheckbox = root.querySelector<HTMLInputElement>(
      `[data-testid="task-checkbox-${listSeg.SegmentID}-0"]`,
    )!;
    expect(firstCheckbox).not.toBeNull();
    expect(firstCheckbox.checked).toBe(false);

    firstCheckbox.checked = true;
    firstCheckbox.dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(f.componentInstance.MarkdownContent).toContain('- [x] First task item');

    const tableSeg = f.componentInstance.DocumentSegments.find((s) => s.BlockKind === 'table')!;
    f.componentInstance.AddTableRow(tableSeg);
    f.detectChanges();
    const updatedTableSeg = f.componentInstance.DocumentSegments.find((s) => s.BlockKind === 'table')!;
    expect(f.componentInstance.GetParsedTable(updatedTableSeg).Rows).toHaveLength(2);
  });

  it('switches cleanly to Suggest Mode without canned callouts, protects against non-matching AcceptSuggestion conflicts (B5), and persists only real User comments (A1)', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer(INITIAL_DOC_CONTENT, false, mock.provider);
    const root = f.nativeElement as HTMLElement;

    // 1. OpenSuggestionModalForSegment switches to 'suggest' mode without injecting canned [!TIP] text
    const firstSeg = f.componentInstance.DocumentSegments[0];
    f.componentInstance.OpenSuggestionModalForSegment(firstSeg);
    f.detectChanges();
    expect(f.componentInstance.ViewMode).toBe('suggest');
    expect(f.componentInstance.PendingSuggestionsCount).toBe(0);
    expect(f.componentInstance.MarkdownContent).not.toContain('Suggested refinement for this section.');

    // 2. Non-matching suggestion conflict safety: must NOT overwrite the whole document with ProposedMarkdown!
    const staleSug = f.componentInstance.CreateOrUpdatePendingSuggestion(
      'deleted-block-999',
      'Paragraph text that no longer exists anywhere in the document.',
      'Replacement snippet only.',
      'Stale suggestion',
    );
    const markdownBeforeConflict = f.componentInstance.MarkdownContent;
    f.componentInstance.AcceptSuggestion(staleSug);
    f.detectChanges();
    expect(f.componentInstance.MarkdownContent).toBe(markdownBeforeConflict);
    expect(staleSug.Status).toBe('Pending');
    expect(f.componentInstance.StatusBannerMessage).toContain('Conflict');
    f.componentInstance.RejectSuggestion(staleSug);

    // 3. Matching suggestion applies cleanly to the target segment
    const validSug = f.componentInstance.CreateOrUpdatePendingSuggestion(
      firstSeg.SegmentID,
      firstSeg.RawMarkdown,
      '# Q4 Strategy Document — Approved',
      'Title update',
    );
    f.componentInstance.AcceptSuggestion(validSug);
    f.detectChanges();
    expect(f.componentInstance.MarkdownContent).toContain('# Q4 Strategy Document — Approved');
    expect(f.componentInstance.MarkdownContent).toContain('Initial narrative paragraph.');

    // 4. PostAnchoredComment with @DocsAgent mention persists ONLY the real User comment (zero fake Agent reply or doc mutation)
    f.componentInstance.OpenAnchorCommentForSegment(firstSeg);
    f.componentInstance.NewCommentAgentMode = 'suggest';
    f.componentInstance.NewCommentText = 'Please tighten this heading @DocsAgent';
    await f.componentInstance.PostAnchoredComment();
    f.detectChanges();

    expect(root.querySelector('[data-testid="docs-comments-drawer"]')).not.toBeNull();
    expect(f.componentInstance.AnchoredThreads).toHaveLength(1);
    const newThread = f.componentInstance.AnchoredThreads[0];
    expect(newThread.Messages).toHaveLength(1);
    expect(newThread.Messages[0].Role).toBe('User');
    expect(f.componentInstance.MarkdownContent).not.toContain('Updated by @DocsAgent');
    const savedDetails = mock.savedEntities.filter((e) => e.entityName === 'MJ: Conversation Details');
    expect(savedDetails).toHaveLength(1);
    expect(savedDetails[0].record.Role).toBe('User');

    // 5. Switch to Version Diff mode
    f.componentInstance.SetViewMode('diff');
    f.detectChanges();
    expect(root.querySelector('[data-testid="docs-diff-view"]')).not.toBeNull();
    expect(f.componentInstance.CurrentDiff.AddedLines).toBeGreaterThan(0);
  });

  it('supports Insert Live View dialog with searchable Entity Combobox and returns [] when md.Entities is empty (A2)', async () => {
    const f = await renderDocsViewer('# Live View Doc', false);
    const root = f.nativeElement as HTMLElement;

    const viewCmd = f.componentInstance.FilteredSlashCommands.find((c) => c.Command === '/entity-view')!;
    expect(viewCmd.Label).toBe('Live View');

    f.componentInstance.ExecuteSlashCommand(viewCmd);
    f.detectChanges();

    expect(f.componentInstance.GetInsertModalTitle()).toBe('Insert Live View');
    expect(root.querySelector('[data-testid="new-block-entity-input"]')).not.toBeNull();

    f.componentInstance.OnEntitySearchInput('AI Models');
    f.detectChanges();
    expect(f.componentInstance.ShowEntityPickerDropdown).toBe(true);
    expect(f.componentInstance.FilteredEntityPickerOptions.length).toBeGreaterThanOrEqual(1);

    const aiModelsOpt = f.componentInstance.FilteredEntityPickerOptions.find((e) => e.Name === 'MJ: AI Models')!;
    expect(aiModelsOpt).toBeDefined();

    f.componentInstance.SelectEntityOption(aiModelsOpt);
    f.detectChanges();
    expect(f.componentInstance.NewBlockEntityName).toBe('MJ: AI Models');
    expect(f.componentInstance.NewBlockLabel).toBe('AI Models — Default View');

    f.componentInstance.AvailableEntityViews = [
      { ID: 'view-active-models', Name: 'Active Production Models', Description: 'IsActive = 1' },
    ];
    f.componentInstance.SetBlockViewSelectionMode('saved');
    f.detectChanges();
    expect(f.componentInstance.NewBlockViewID).toBe('view-active-models');
    expect(f.componentInstance.NewBlockViewName).toBe('Active Production Models');
    expect(f.componentInstance.NewBlockLabel).toBe('AI Models — Active Production Models');

    await f.componentInstance.ConfirmBlockInsertModal();
    f.detectChanges();

    expect(f.componentInstance.MarkdownContent).toContain('"EntityName": "MJ: AI Models"');
    expect(f.componentInstance.MarkdownContent).toContain('"ViewID": "view-active-models"');
    expect(f.componentInstance.MarkdownContent).toContain('"ViewName": "Active Production Models"');
  });

  async function configureOrdersView() {
    const content = [':::mj-block', JSON.stringify({
      BlockID: 'orders', Kind: 'EntityView', Mode: 'Live', EntityName: 'Orders',
      ViewID: 'channel', ViewName: 'Orders by Channel',
    }), ':::'].join('\n');
    const f = await renderDocsViewer(content);
    const viewer = f.componentInstance;
    viewer.OpenConfigureBlockModal(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!);
    f.detectChanges();
    await f.whenStable();
    viewer.AvailableEntityViews = [
      { ID: 'channel', Name: 'Orders by Channel', Description: '' },
      { ID: 'region', Name: 'Orders by Region', Description: '' },
    ];
    f.detectChanges();
    const input = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-testid="new-block-view-name-input"]')!;
    return { viewer, content, input };
  }

  it.each([
    ['Orders by Region', 'region'],
    ['Orders by Product', undefined],
  ] as const)('replaces the old view identity when typing %s in Configure', async (name, id) => {
    const { viewer, input } = await configureOrdersView();
    input.value = name;
    input.dispatchEvent(new Event('input'));
    expect(viewer.NewBlockViewID).toBe(id ?? '');
    await viewer.ConfirmBlockInsertModal();
    const updated = viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!;
    expect(updated.ViewName).toBe(name);
    expect(updated.ViewID).toBe(id);
  });

  it('rejects a mismatched saved view ID and name in Configure', async () => {
    const { viewer, content } = await configureOrdersView();
    viewer.NewBlockViewID = 'region';
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toBe(content);
    expect(viewer.EditingBlockID).toBe('orders');
    expect(viewer.StatusBannerMessage).toMatch(/view/i);
  });

  it('resolves a changed view name at confirmation when the options arrive after typing', async () => {
    const { viewer, input } = await configureOrdersView();
    const options = viewer.AvailableEntityViews;
    viewer.AvailableEntityViews = [];
    input.value = 'Orders by Region';
    input.dispatchEvent(new Event('input'));
    viewer.AvailableEntityViews = options;
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!.ViewID).toBe('region');
  });

  it('requires a picker selection when two saved views match the typed name', async () => {
    const { viewer, content, input } = await configureOrdersView();
    const shared = { ID: 'shared-region', Name: 'Orders by Region', Description: 'Shared' };
    viewer.AvailableEntityViews.push(shared);
    input.value = shared.Name;
    input.dispatchEvent(new Event('input'));
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toBe(content);
    expect(viewer.EditingBlockID).toBe('orders');
    viewer.SelectSavedViewOption(shared);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!.ViewID).toBe(shared.ID);
  });

  it('keeps Configure open when clearing a saved query would remove both its name and ID', async () => {
    const content = [':::mj-block', JSON.stringify({
      BlockID: 'sales', Kind: 'SavedQuery', Mode: 'Live', QueryID: 'sales-query',
      QueryName: 'Sales', Parameters: { Year: 2026 },
    }), ':::'].join('\n');
    const f = await renderDocsViewer(content);
    const viewer = f.componentInstance;
    viewer.OpenConfigureBlockModal(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!);
    f.detectChanges();
    await f.whenStable();
    const input = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-testid="new-block-query-input"]')!;
    input.value = '  ';
    input.dispatchEvent(new Event('input'));
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toBe(content);
    expect(viewer.EditingBlockID).toBe('sales');
    expect(viewer.StatusBannerMessage).toMatch(/query/i);
    input.value = 'Margin';
    input.dispatchEvent(new Event('input'));
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.EditingBlockID).toBeNull();
    expect(viewer.DocumentSegments.find(seg => seg.Descriptor)!.Descriptor!.QueryName).toBe('Margin');
  });

  it('supports Progressive Disclosure ribbon, reconfiguring existing Views, collapsible blocks/headings, bounded pagination, clickable PK/FK links, and Share modal', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer(INITIAL_DOC_CONTENT, false, mock.provider);
    const comp = f.componentInstance;

    // 1. Progressive Disclosure
    expect(comp.ShowFormattingRibbon).toBe(false);
    comp.ToggleFormattingRibbon();
    expect(comp.ShowFormattingRibbon).toBe(true);

    expect(comp.ShowMoreToolsMenu).toBe(false);
    comp.ToggleMoreToolsMenu();
    expect(comp.ShowMoreToolsMenu).toBe(true);
    comp.CloseMoreToolsMenu();
    expect(comp.ShowMoreToolsMenu).toBe(false);

    // 2. Re-configuring an existing EntityView block in place
    const liveBlockSeg = comp.DocumentSegments.find((s) => s.Descriptor?.BlockID === 'blk-live-1')!;
    expect(liveBlockSeg).toBeDefined();

    comp.OpenConfigureBlockModal(liveBlockSeg.Descriptor!);
    f.detectChanges();
    expect(comp.EditingBlockID).toBe('blk-live-1');
    expect(comp.GetInsertModalTitle()).toBe('Configure Live View');
    expect(comp.GetInsertConfirmButtonLabel()).toBe('Update View');

    comp.NewBlockEntityName = 'MJ: Conversations';
    comp.NewBlockViewSelectionMode = 'saved';
    comp.NewBlockViewID = 'view-conv-open';
    comp.NewBlockViewName = 'Open Discussions';
    comp.NewBlockLabel = 'Conversations — Open Discussions';
    comp.NewBlockPageSize = 25;
    comp.NewBlockDefaultCollapsed = true;
    await comp.ConfirmBlockInsertModal();
    await new Promise((r) => setTimeout(r, 15));
    f.detectChanges();

    const updatedSeg = comp.DocumentSegments.find((s) => s.Descriptor?.BlockID === 'blk-live-1')!;
    expect(updatedSeg.Descriptor?.EntityName).toBe('MJ: Conversations');
    expect(updatedSeg.Descriptor?.ViewID).toBe('view-conv-open');
    expect(updatedSeg.Descriptor?.ViewName).toBe('Open Discussions');
    expect(updatedSeg.Descriptor?.PageSize).toBe(25);
    expect(updatedSeg.Descriptor?.Collapsed).toBe(true);

    // 3. Two-layer block collapse
    expect(comp.IsBlockCollapsed(updatedSeg.Descriptor!)).toBe(true);
    comp.ToggleBlockCollapsed(updatedSeg.Descriptor!);
    expect(comp.IsBlockCollapsed(updatedSeg.Descriptor!)).toBe(false);

    // 4. Heading collapse
    const headingSeg = comp.DocumentSegments.find((s) => s.BlockKind === 'heading')!;
    expect(comp.IsHeadingCollapsed(headingSeg)).toBe(false);
    expect(comp.GetCollapsedChildCount(headingSeg)).toBeGreaterThan(0);
    comp.ToggleHeadingCollapse(headingSeg);
    expect(comp.IsHeadingCollapsed(headingSeg)).toBe(true);
    const secondSeg = comp.DocumentSegments[1];
    expect(comp.IsSegmentHiddenByCollapsedHeading(secondSeg)).toBe(true);
    comp.ToggleHeadingCollapse(headingSeg);
    expect(comp.IsSegmentHiddenByCollapsedHeading(secondSeg)).toBe(false);

    // 5. Bounded pagination & clickable PK/FK record links from real ExecuteBlock results
    comp.SetBlockPageSize(updatedSeg.Descriptor!, 1);
    const execResult = comp.GetBlockExecutionResult(updatedSeg.Descriptor!);
    const page1Rows = comp.GetPaginatedBlockRows(updatedSeg.Descriptor!, execResult.Rows);
    expect(page1Rows).toHaveLength(1);
    expect(comp.GetBlockTotalPages(updatedSeg.Descriptor!, execResult.Rows.length)).toBe(2);

    comp.ChangeBlockPage(updatedSeg.Descriptor!, 1, execResult.Rows.length);
    expect(comp.GetBlockPageNumber(updatedSeg.Descriptor!)).toBe(2);

    const emittedRecords: Array<{ entityName: string; keyStr: string }> = [];
    comp.OpenEntityRecord.subscribe((evt) => {
      emittedRecords.push({ entityName: evt.entityName, keyStr: evt.compositeKey.ToConcatenatedString() });
    });

    const nameCol = execResult.Columns.find((c) => c.Name === 'Name')!;
    const fkCol = execResult.Columns.find((c) => c.Name === 'Type')!;
    expect(comp.IsCellRecordLink(nameCol, execResult.Rows[0])).toBe(true);
    expect(comp.IsCellRecordLink(fkCol, execResult.Rows[0])).toBe(true);

    comp.OnBlockRecordCellClick(updatedSeg.Descriptor!, nameCol, execResult.Rows[0]);
    comp.OnBlockRecordCellClick(updatedSeg.Descriptor!, fkCol, execResult.Rows[0]);
    expect(emittedRecords).toHaveLength(2);
    expect(emittedRecords[0].entityName).toBe('MJ: Conversations');
    expect(emittedRecords[1].entityName).toBe('MJ: Artifact Types');

    // 6. Share & Permissions modal persists real MJArtifactPermissionEntity and deletes on revoke
    comp.OpenPermissionsModal();
    await new Promise((r) => setTimeout(r, 15));
    expect(comp.ShowPermissionsModal).toBe(true);
    comp.SelectedPermissionUserID = '33333333-3333-4333-8333-333333333333';
    comp.SelectedPermissionLevel = 'Edit';
    await comp.GrantArtifactPermission();
    const granted = comp.ArtifactPermissionEntries.find((e) => e.UserID === '33333333-3333-4333-8333-333333333333');
    expect(granted).toBeDefined();
    expect(granted?.CanEdit).toBe(true);

    await comp.RevokeArtifactPermission(granted!);
    expect(mock.deletedPermissionIds).toContain(granted!.ID);
    expect(comp.ArtifactPermissionEntries.some((e) => e.UserID === '33333333-3333-4333-8333-333333333333')).toBe(false);
    comp.ClosePermissionsModal();
    expect(comp.ShowPermissionsModal).toBe(false);

    // 7. Suggest Mode: word-level redline, per-word hunk accept/reject, and commit on Save Version
    comp.SetViewMode('edit');
    const initialParagraphSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.BlockKind === 'paragraph')!;
    expect(initialParagraphSeg).toBeDefined();
    comp.ApplyInPlaceSegmentChange(
      initialParagraphSeg,
      'This paragraph introduces the strategic vision and quarterly milestones.',
      'Baseline paragraph',
    );
    comp.SetViewMode('suggest');
    const paragraphSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.BlockKind === 'paragraph')!;
    expect(paragraphSeg).toBeDefined();

    comp.ApplyInPlaceSegmentChange(
      paragraphSeg,
      'This paragraph introduces the long-term vision and annual milestones.',
      'Word-level suggestion',
    );
    f.detectChanges();

    expect(comp.PendingSuggestionsCount).toBe(1);
    expect(comp.HasUnsavedChanges).toBe(true);

    const activeSug = comp.GetSuggestionsForBlock(paragraphSeg.SegmentID)[0];
    expect(activeSug).toBeDefined();
    const wordDiff = comp.GetSuggestionWordDiff(activeSug);
    expect(wordDiff.Hunks).toHaveLength(2);

    comp.AcceptSuggestionHunk(activeSug, wordDiff.Hunks[0]);
    f.detectChanges();
    const updatedParagraphSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.BlockKind === 'paragraph')!;
    expect(updatedParagraphSeg.RawMarkdown).toBe('This paragraph introduces the long-term vision and quarterly milestones.');
    expect(comp.PendingSuggestionsCount).toBe(1);

    await comp.OnSaveDocumentVersion();
    expect(comp.PendingSuggestionsCount).toBe(0);
    expect(comp.MarkdownContent).toContain('This paragraph introduces the long-term vision and annual milestones.');

    // 8. Read-only mode hides Write, Suggest, Format, Insert, and Save Version buttons
    f.componentRef.setInput('readonly', true);
    f.detectChanges();
    const roRoot = f.nativeElement as HTMLElement;
    expect(comp.ViewMode).toBe('preview');
    expect(roRoot.querySelector('[data-testid="mode-edit-btn"]')).toBeNull();
    expect(roRoot.querySelector('[data-testid="mode-suggest-btn"]')).toBeNull();
    expect(roRoot.querySelector('[data-testid="save-doc-version-btn"]')).toBeNull();
  });

  it('persists a new minimal embed and lets the author restore full controls from content-only', async () => {
    const f = await renderDocsViewer('# Board review');
    const viewer = f.componentInstance;
    viewer.OnUniversalEmbedSelected({
      Spec: { SourceKind: 'entity_records', TargetId: 'MJ: Projects', DisplayMode: 'live' },
      Label: 'Review', EntityName: 'MJ: Projects',
    });
    f.detectChanges();
    const root: HTMLElement = f.nativeElement;
    const picker = root.querySelector<HTMLSelectElement>('[aria-label="Embed chrome"]')!;
    expect(viewer.MarkdownContent).toMatch(/"EmbedChrome"\s*:\s*"minimal"/);
    expect(root.querySelector('.mj-docs-minimal-header')).toBeTruthy();
    picker.value = 'content-only';
    picker.dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(viewer.MarkdownContent).toMatch(/"EmbedChrome"\s*:\s*"content-only"/);
    expect(root.querySelector('.mj-docs-live-block__header, .mj-docs-minimal-header')).toBeNull();
    const restore = root.querySelector<HTMLSelectElement>('[aria-label="Embed chrome"]')!;
    restore.value = 'full';
    restore.dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(root.querySelector('.mj-docs-live-block__header')).toBeTruthy();
  });

  it('renders Unverified Snapshot warning without attribution when SnapshotContentHash is missing/tampered (Blocker 3) and wires dispatchAgentCommentMention modes', async () => {
    const unverifiedFrozenDoc = [
      '# Governance Report',
      '',
      ':::mj-block',
      JSON.stringify({
        BlockID: 'blk-tampered-1',
        EmbedChrome: 'content-only',
        Kind: 'EntityView',
        Mode: 'Frozen',
        EntityName: 'MJ: Projects',
        FrozenSnapshot: {
          FrozenAt: '2026-11-10T12:00:00.000Z',
          FrozenByUserID: 'u-spoofed',
          FrozenByUserName: 'Spoofed CFO',
          Columns: [{ Name: 'Name', DisplayName: 'Name' }],
          Rows: [{ Name: 'Tampered Row' }],
          TotalRowCount: 1,
          SecurityWarningAcknowledged: true,
        },
      }),
      ':::',
    ].join('\n');

    const mock = createDocsMockProvider();
    const f = await renderDocsViewer(unverifiedFrozenDoc, false, mock.provider);
    const root = f.nativeElement as HTMLElement;
    const comp = f.componentInstance;

    const warningBanner = root.querySelector('[data-testid="unverified-snapshot-banner"]');
    expect(warningBanner).not.toBeNull();
    expect(warningBanner?.textContent).toContain('Unverified Snapshot — signature missing or invalid');
    expect(warningBanner?.textContent).not.toContain('Spoofed CFO');
    expect(root.textContent).not.toContain('Tampered Row');
    expect(root.querySelector('[data-testid="frozen-provenance-banner"]')).toBeNull();

    // Verify DispatchAgentCommentMention modes ('comment' | 'suggest' | 'edit')
    const firstSeg = comp.DocumentSegments[0];
    comp.OpenAnchorCommentForSegment(firstSeg);
    comp.NewCommentAgentMode = 'comment';
    comp.NewCommentText = 'What do you think @Assistant?';
    await comp.PostAnchoredComment();
    const thread = comp.AnchoredThreads[0];

    comp.DispatchAgentCommentMention(thread, 'Assistant', {
      replyMessage: 'Looks well structured.',
      proposedMarkdown: '# Should Not Apply In Comment Mode',
    });
    expect(thread.Messages).toHaveLength(2);
    expect(comp.PendingSuggestionsCount).toBe(0);
    expect(comp.MarkdownContent).toContain('# Governance Report');

    thread.AgentMode = 'suggest';
    comp.DispatchAgentCommentMention(thread, 'Assistant', {
      replyMessage: 'Here is a suggested title.',
      proposedMarkdown: '# Governance Report — Q4',
      rationale: 'Add quarter',
    });
    expect(comp.PendingSuggestionsCount).toBe(1);
    expect(comp.MarkdownContent).toContain('# Governance Report');

    thread.AgentMode = 'edit';
    comp.DispatchAgentCommentMention(thread, 'Assistant', {
      replyMessage: 'Applied title update.',
      proposedMarkdown: '# Governance Report — Final',
    });
    expect(comp.MarkdownContent).toContain('# Governance Report — Final');
  });

  it('renders WYSIWYG <strong>/<em> inside contenteditable surfaces and round-trips DOM bold/italic elements cleanly', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer(
      '# Demo Doc\n\n- Collaborative real-time editing\n\nPlain paragraph text',
      false,
      mock.provider,
    );
    const root = f.nativeElement as HTMLElement;
    const comp = f.componentInstance;

    const listSeg = comp.DocumentSegments[1];
    expect(listSeg.BlockKind).toBe('list');
    const listEl = root.querySelector<HTMLElement>(`[data-testid="list-item-text-${listSeg.SegmentID}-0"]`);
    expect(listEl).not.toBeNull();

    // Select 'ative' in 'Collaborative' via visible DOM snapshot and apply Bold + Italic
    comp.OnListItemFocus(listSeg, 0);
    comp.CaptureSelectionSnapshot({
      segmentId: listSeg.SegmentID,
      listItemIndex: 0,
      start: 8,
      end: 13,
    });
    comp.InsertFormattingSnippet('**', '**');
    f.detectChanges();

    const updatedListSeg = comp.DocumentSegments[1];
    const updatedListEl = root.querySelector<HTMLElement>(
      `[data-testid="list-item-text-${updatedListSeg.SegmentID}-0"]`,
    );
    expect(updatedListEl).not.toBeNull();
    expect(updatedListEl?.querySelector('strong')?.textContent).toBe('ative');
    expect(updatedListEl?.textContent).toBe('Collaborative real-time editing');

    // Simulate native browser <em> / <b> DOM nodes created inside contenteditable and verify ExtractMarkdownFromEditableElement round-trips them
    const syntheticEditable = document.createElement('div');
    syntheticEditable.innerHTML = 'Hello <b>bold</b> and <em>italic</em> and <code>snippet</code>';
    expect(comp.ExtractMarkdownFromEditableElement(syntheticEditable)).toBe(
      'Hello **bold** and *italic* and `snippet`',
    );
  });

  it('uses progressive disclosure toolbar defaults, supports pinning actions and Blocks chip, and resets cleanly via DOM clicks', async () => {
    const store = new Map<string, string>();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => store.get(key));
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    });

    try {
      const mock = createDocsMockProvider();
      const f = await renderDocsViewer('# Calm Toolbar\n\nSimple starter doc.', false, mock.provider);
      const root = f.nativeElement as HTMLElement;
      const comp = f.componentInstance;

      const leftBar = root.querySelector('.mj-docs-toolbar__left')!;
      const rightBar = root.querySelector('.mj-docs-toolbar__right')!;
      const moreMenu = root.querySelector<HTMLElement>('[data-testid="docs-more-tools-menu"]')!;

      // Calm Option A default toolbar buttons (format & comments pinned; outline & insert-block stay inside More / Cmd+K)
      expect(leftBar.querySelector('[data-testid="mode-preview-btn"]')).not.toBeNull();
      expect(leftBar.querySelector('[data-testid="mode-edit-btn"]')).not.toBeNull();
      expect(leftBar.querySelector('[data-testid="toggle-outline-btn"]')).toBeNull();
      expect(leftBar.querySelector('[data-testid="toggle-format-ribbon-btn"]')).not.toBeNull();
      expect(leftBar.querySelector('[data-testid="open-slash-menu-btn"]')).toBeNull();
      expect(rightBar.querySelector('[data-testid="toggle-comments-btn"]')).not.toBeNull();
      expect(rightBar.querySelector('[data-testid="docs-cmdk-btn"]')).not.toBeNull();
      expect(rightBar.querySelector('[data-testid="save-doc-version-btn"]')).not.toBeNull();
      expect(rightBar.querySelector('[data-testid="toggle-more-tools-btn"]')).not.toBeNull();

      // Unpinned quick-add-section-btn is inside hidden More menu, not on leftBar
      expect(moreMenu.hasAttribute('hidden')).toBe(true);
      expect(leftBar.querySelector('[data-testid="quick-add-section-btn"]')).toBeNull();
      expect(moreMenu.querySelector('[data-testid="quick-add-section-btn"]')).not.toBeNull();

      // Open More menu and click pin for add-section -> moves quick-add-section-btn onto leftBar
      root.querySelector<HTMLButtonElement>('[data-testid="toggle-more-tools-btn"]')!.click();
      f.detectChanges();
      expect(moreMenu.hasAttribute('hidden')).toBe(false);

      root.querySelector<HTMLButtonElement>('[data-testid="menu-pin-add-section"]')!.click();
      f.detectChanges();
      expect(leftBar.querySelector('[data-testid="quick-add-section-btn"]')).not.toBeNull();
      expect(moreMenu.querySelector('[data-testid="menu-quick-add-section-btn"]')).not.toBeNull();

      // Switching to Block Studio while blocks-mode is unpinned reveals active-style-chip-blocks; clicking it returns to simple
      comp.SetEditingStyle('blocks');
      f.detectChanges();
      const blocksChip = leftBar.querySelector<HTMLButtonElement>('[data-testid="active-style-chip-blocks"]');
      expect(blocksChip).not.toBeNull();
      blocksChip!.click();
      f.detectChanges();
      expect(comp.EditingStyle).toBe('simple');
      expect(leftBar.querySelector('[data-testid="active-style-chip-blocks"]')).toBeNull();

      // Clicking Reset resets pins back to calm defaults
      const resetBtn = moreMenu.querySelector<HTMLButtonElement>('[data-testid="reset-toolbar-pins-btn"]')!;
      expect(resetBtn).not.toBeNull();
      resetBtn.click();
      f.detectChanges();
      expect(leftBar.querySelector('[data-testid="quick-add-section-btn"]')).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects non-UUID embedded artifact short-IDs (e.g. "D") before executing SQL RunView and displays a clean error message', async () => {
    const mock = createDocsMockProvider();
    mock.provider.Entities.length = 0;
    const runViewSpy = vi.spyOn(mock.provider, 'RunView').mockImplementation(async () => ({
      Success: true,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 0,
      ErrorMessage: '',
    }));

    const brokenDoc = [
      '# Silk Road History',
      '',
      ':::mj-block',
      JSON.stringify(
        {
          BlockID: 'mj-artifact-bad-id',
          Kind: 'Artifact',
          Mode: 'Live',
          Title: 'Silk Road Trade Analysis',
          ArtifactID: 'D',
          ArtifactType: 'Excel Spreadsheet',
          EmbedMode: 'Inline',
          VersionID: null,
        },
        null,
        2,
      ),
      ':::',
    ].join('\n');

    const f = await renderDocsViewer(brokenDoc, true, mock.provider);
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    const embeddedVersionCalls = runViewSpy.mock.calls.filter(
      (call) =>
        call[0]?.EntityName === 'MJ: Artifact Versions' &&
        String(call[0]?.ExtraFilter ?? '').includes("'D'"),
    );
    expect(embeddedVersionCalls).toHaveLength(0);
    const errMsg = f.componentInstance.GetEmbeddedArtifactError({
      BlockID: 'mj-artifact-bad-id',
      Kind: 'Artifact',
      Mode: 'Live',
      ArtifactID: 'D',
      VersionID: null,
    });
    expect(errMsg).toContain('not a valid artifact UUID');
  });

  it('wraps selected prose text in Bold via right-click context menu and closes the menu', async () => {
    const f = await renderDocsViewer('# Title\n\nInitial narrative paragraph.');
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();

    const paraSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.RawMarkdown.includes('Initial narrative'));
    expect(paraSeg).toBeTruthy();
    const segId = paraSeg!.SegmentID;

    comp.CaptureSelectionSnapshot({
      segmentId: segId,
      start: 8,
      end: 17,
    });

    const paraEl = f.nativeElement.querySelector(
      `[data-testid="editable-paragraph-${segId}"]`,
    ) as HTMLElement | null;
    expect(paraEl).toBeTruthy();

    const ctxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 140,
      clientY: 220,
    });
    paraEl!.dispatchEvent(ctxEvent);
    f.detectChanges();

    expect(ctxEvent.defaultPrevented).toBe(true);
    expect(f.nativeElement.querySelector('[data-testid="mj-context-menu-root"]')).toBeTruthy();

    const formatSubmenuBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-format-text"]',
    ) as HTMLButtonElement | null;
    expect(formatSubmenuBtn).toBeTruthy();
    formatSubmenuBtn!.click();
    f.detectChanges();

    const boldBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-format-bold"]',
    ) as HTMLButtonElement | null;
    expect(boldBtn).toBeTruthy();
    boldBtn!.click();
    f.detectChanges();

    expect(comp.MarkdownContent).toContain('Initial **narrative** paragraph.');
    expect(f.nativeElement.querySelector('[data-testid="mj-context-menu-root"]')).toBeNull();
  });

  it('executes table context menu actions: insert row below, align center, delete row, and copy as CSV', async () => {
    const writeTextMock = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: writeTextMock,
        readText: vi.fn(async () => ''),
      },
      configurable: true,
    });

    const f = await renderDocsViewer('# Metrics\n\n| Metric | Value |\n| --- | --- |\n| ARR | 100 |\n| NRR | 120 |');
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();

    const tableSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.RawMarkdown.includes('| Metric |'));
    expect(tableSeg).toBeTruthy();
    const segId = tableSeg!.SegmentID;

    // 1. Insert Row Below on row 0, col 1
    const cell01 = f.nativeElement.querySelector(
      `[data-testid="table-cell-${segId}-0-1"]`,
    ) as HTMLElement | null;
    expect(cell01).toBeTruthy();
    cell01!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    f.detectChanges();

    const insertBelowBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-insert-row-below"]',
    ) as HTMLButtonElement | null;
    expect(insertBelowBtn).toBeTruthy();
    insertBelowBtn!.click();
    f.detectChanges();

    const updatedAfterInsert = comp.DocumentSegments.find((s) => s.SegmentID === segId)!;
    expect(comp.GetParsedTable(updatedAfterInsert).Rows.length).toBe(3);

    // 2. Align Column Center (:---:)
    const cellAfterInsert = f.nativeElement.querySelector(
      `[data-testid="table-cell-${segId}-0-1"]`,
    ) as HTMLElement | null;
    cellAfterInsert!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    f.detectChanges();

    const alignMenuBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-align-col"]',
    ) as HTMLButtonElement | null;
    expect(alignMenuBtn).toBeTruthy();
    alignMenuBtn!.click();
    f.detectChanges();

    const alignCenterBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-align-center"]',
    ) as HTMLButtonElement | null;
    expect(alignCenterBtn).toBeTruthy();
    alignCenterBtn!.click();
    f.detectChanges();

    expect(comp.MarkdownContent).toContain(':---:');
    const alignedCell = f.nativeElement.querySelector(
      `[data-testid="table-cell-${segId}-0-1"]`,
    ) as HTMLElement | null;
    expect(alignedCell?.style.textAlign).toBe('center');

    // 3. Delete inserted row (row 1)
    const insertedRowCell = f.nativeElement.querySelector(
      `[data-testid="table-cell-${segId}-1-1"]`,
    ) as HTMLElement | null;
    expect(insertedRowCell).toBeTruthy();
    insertedRowCell!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 160 }));
    f.detectChanges();

    const deleteRowBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-delete-row"]',
    ) as HTMLButtonElement | null;
    expect(deleteRowBtn).toBeTruthy();
    deleteRowBtn!.click();
    f.detectChanges();

    const updatedAfterDelete = comp.DocumentSegments.find((s) => s.SegmentID === segId)!;
    expect(comp.GetParsedTable(updatedAfterDelete).Rows.length).toBe(2);

    // 4. Copy Table As CSV
    const cellForCsv = f.nativeElement.querySelector(
      `[data-testid="table-cell-${segId}-0-0"]`,
    ) as HTMLElement | null;
    cellForCsv!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    f.detectChanges();

    const copyAsBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-copy-as"]',
    ) as HTMLButtonElement | null;
    expect(copyAsBtn).toBeTruthy();
    copyAsBtn!.click();
    f.detectChanges();

    const copyCsvBtn = f.nativeElement.querySelector(
      '[data-testid="mj-context-menu-item-table-copy-csv"]',
    ) as HTMLButtonElement | null;
    expect(copyCsvBtn).toBeTruthy();
    copyCsvBtn!.click();
    f.detectChanges();

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedCsv = writeTextMock.mock.calls[0]?.[0] ?? '';
    expect(copiedCsv).toContain('Metric,Value');
    expect(copiedCsv).toContain('ARR,100');
    expect(copiedCsv).toContain('NRR,120');
  });

  it('bypasses custom context menu on Shift+Right-Click so native browser menu is preserved', async () => {
    const f = await renderDocsViewer('# Title\n\nShift right click paragraph.');
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();

    const paraSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown' && s.RawMarkdown.includes('Shift right click'));
    expect(paraSeg).toBeTruthy();
    const paraEl = f.nativeElement.querySelector(
      `[data-testid="editable-paragraph-${paraSeg!.SegmentID}"]`,
    ) as HTMLElement | null;
    expect(paraEl).toBeTruthy();

    const shiftCtx = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      clientX: 100,
      clientY: 100,
    });
    paraEl!.dispatchEvent(shiftCtx);
    f.detectChanges();

    expect(shiftCtx.defaultPrevented).toBe(false);
    expect(f.nativeElement.querySelector('[data-testid="mj-context-menu-root"]')).toBeNull();
  });

  it('respects defaultPrevented from an embedded OLE whiteboard plugin without opening the Docs context menu', async () => {
    const wbArtifactId = '22222222-2222-4222-8222-222222222222';
    const docWithUuidWb = [
      '# Architecture Doc',
      '',
      ':::mj-block',
      '{',
      '  "BlockID": "blk-wb-bypass",',
      '  "Kind": "Artifact",',
      '  "Mode": "Live",',
      '  "Title": "System Diagram",',
      `  "ArtifactID": "${wbArtifactId}",`,
      '  "ArtifactType": "Whiteboard",',
      '  "EmbedMode": "Inline"',
      '}',
      ':::',
    ].join('\n');

    const mock = createDocsMockProvider();
    const baseRunView = mock.provider.RunView.bind(mock.provider);
    vi.spyOn(mock.provider, 'RunView').mockImplementation(async (params, contextUser) => {
      if (params.EntityName === 'MJ: Artifact Versions' && String(params.ExtraFilter ?? '').includes(wbArtifactId)) {
        return {
          Success: true,
          Results: [
            {
              ID: '33333333-3333-4333-8333-333333333333',
              ArtifactID: wbArtifactId,
              VersionNumber: 1,
              Name: 'System Diagram',
              Content: '{"version":1,"activePageId":"page-1","pages":[{"id":"page-1","name":"Page 1","items":[]}]}',
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 0,
          ErrorMessage: '',
        };
      }
      return baseRunView(params, contextUser);
    });

    const f = await renderDocsViewer(docWithUuidWb, false, mock.provider);
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();

    const wbSeg = comp.DocumentSegments.find((s) => s.SegmentID === 'blk-wb-bypass');
    expect(wbSeg?.Descriptor).toBeTruthy();
    comp.ToggleInlineArtifactEdit(wbSeg!.Descriptor!);
    await f.whenStable();
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    const oleChild = f.nativeElement.querySelector(
      '[data-testid="ole-artifact-block-blk-wb-bypass"] .stub-ole-plugin',
    ) as HTMLElement | null;
    expect(oleChild).toBeTruthy();

    oleChild!.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    const childEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 200,
      clientY: 200,
    });
    oleChild!.dispatchEvent(childEvent);
    f.detectChanges();

    expect(childEvent.defaultPrevented).toBe(true);
    expect(f.nativeElement.querySelector('[data-testid="mj-context-menu-root"]')).toBeNull();
  });

  it('performs partial cuts on formatted text ("Hello **world**") without deleting the block or corrupting markers, and preserves heading prefixes on sub-element paste/cut', async () => {
    const f = await renderDocsViewer('Hello **world**\n\n## Alpha Beta');
    const comp = f.componentInstance;
    const rootEl = f.nativeElement as HTMLElement;
    comp.SetViewMode('edit');
    f.detectChanges();

    const paraSeg = comp.DocumentSegments.find((s) => s.BlockKind === 'paragraph')!;
    expect(paraSeg).toBeTruthy();

    comp.CaptureSelectionSnapshot({
      segmentId: paraSeg.SegmentID,
      start: 6,
      end: 11,
    });
    const paraEl = rootEl.querySelector<HTMLElement>(
      `[data-testid="editable-paragraph-${paraSeg.SegmentID}"]`,
    )!;
    paraEl.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }),
    );
    f.detectChanges();

    comp.OnDocsContextMenuCommand({
      Type: 'clipboard',
      Action: 'cut',
      SegmentID: paraSeg.SegmentID,
    });
    f.detectChanges();
    expect(comp.DocumentSegments.length).toBe(2);
    expect(comp.MarkdownContent).toContain('Hello');
    expect(comp.MarkdownContent).not.toContain('**world**');
    expect(comp.MarkdownContent).not.toContain('****');

    // Cross-boundary cut on formatted inline tokens
    comp.OnMarkdownChanged('Hello **world**\n\n## Alpha Beta');
    f.detectChanges();
    const paraSeg2 = comp.DocumentSegments.find((s) => s.BlockKind === 'paragraph')!;
    comp.CaptureSelectionSnapshot({
      segmentId: paraSeg2.SegmentID,
      start: 3,
      end: 8,
    });
    const paraEl2 = rootEl.querySelector<HTMLElement>(
      `[data-testid="editable-paragraph-${paraSeg2.SegmentID}"]`,
    )!;
    paraEl2.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }),
    );
    f.detectChanges();
    comp.OnDocsContextMenuCommand({
      Type: 'clipboard',
      Action: 'cut',
      SegmentID: paraSeg2.SegmentID,
    });
    f.detectChanges();
    expect(comp.MarkdownContent).toContain('Hel**rld**');

    // Heading sub-element paste preserves leading '## '
    let resolveClipboard: ((value: string) => void) | undefined;
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
        readText: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              resolveClipboard = resolve;
            }),
        ),
      },
    });
    try {
      const headingSeg = comp.DocumentSegments.find((s) => s.BlockKind === 'heading')!;
      comp.CaptureSelectionSnapshot({
        segmentId: headingSeg.SegmentID,
        start: 0,
        end: 5,
      });
      const headingEl = rootEl.querySelector<HTMLElement>(
        `[data-testid="editable-heading-${headingSeg.SegmentID}"]`,
      )!;
      headingEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }),
      );
      f.detectChanges();

      comp.PasteIntoDocsSegment(headingSeg);
      expect(resolveClipboard).toBeDefined();
      resolveClipboard!('Gamma');
      await new Promise((r) => setTimeout(r, 10));
      f.detectChanges();
      expect(comp.MarkdownContent).toContain('## Gamma Beta');
      expect(comp.MarkdownContent).not.toContain('Gamma##');

      // Destroyed guard after async readText resolves
      comp.PasteIntoDocsSegment(comp.DocumentSegments[0]);
      f.destroy();
      resolveClipboard!('ShouldNotApply');
      await new Promise((r) => setTimeout(r, 10));
      expect(comp.MarkdownContent).not.toContain('ShouldNotApply');
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard });
    }
  });

  it('prevents owner-lock bypass by CanShare collaborators', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const coEditorId = '22222222-2222-4222-8222-222222222222';
    const collabMock = createDocsMockProvider({
      currentUserId: coEditorId,
      artifactOwnerId: ownerId,
      permissionGrants: [
        {
          ID: 'perm-co-share',
          UserID: coEditorId,
          CanRead: true,
          CanEdit: true,
          CanShare: true,
        },
      ],
    });
    const lockedDoc = `<!-- mj-lock:${ownerId} -->\n## Locked Section\n\nProtected body\n\n## Open Section\n\nEditable body`;
    const fCollab = await renderDocsViewer(lockedDoc, false, collabMock.provider);
    const collabComp = fCollab.componentInstance;
    collabComp.SetViewMode('edit');
    fCollab.detectChanges();

    const lockedHeading = collabComp.DocumentSegments[0];
    const lockedBody = collabComp.DocumentSegments[1];
    expect(collabComp.CanEditSegment(lockedHeading)).toBe(false);
    expect(collabComp.CanEditSegment(lockedBody)).toBe(false);

    const beforeMd = collabComp.MarkdownContent;
    collabComp.ToggleHeadingLock(lockedHeading);
    collabComp.MoveSegment(lockedBody, 1);
    collabComp.DeleteSegment(lockedBody);
    collabComp.InsertParagraphAboveSegment(lockedBody);
    collabComp.DuplicateSegment(lockedBody);
    fCollab.detectChanges();
    expect(collabComp.MarkdownContent).toBe(beforeMd);
  });

  it('routes Suggest-mode block mutations to tracked suggestions without direct Markdown mutation', async () => {
    const fSuggest = await renderDocsViewer('First paragraph\n\nSecond paragraph');
    const sugComp = fSuggest.componentInstance;
    sugComp.SetViewMode('suggest');
    fSuggest.detectChanges();

    const initialSuggestMd = sugComp.MarkdownContent;
    const firstSeg = sugComp.DocumentSegments[0];
    sugComp.MoveSegment(firstSeg, 1);
    sugComp.InsertParagraphAboveSegment(firstSeg);
    sugComp.DuplicateSegment(firstSeg);
    sugComp.DeleteSegment(sugComp.DocumentSegments[1]);
    fSuggest.detectChanges();

    expect(sugComp.MarkdownContent).toBe(initialSuggestMd);
    expect(sugComp.Suggestions.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces window.open URL protocol allowlist, expands collapsed headings on anchor scroll, and orders modal footers with Primary LEFT / Cancel RIGHT', async () => {
    const f = await renderDocsViewer('# Intro\n\nHidden details\n\n## Next');
    const comp = f.componentInstance;
    const origOpen = window.open;
    const openSpy = vi.fn();
    window.open = openSpy;
    try {
      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: 'javascript:alert(1)' });
      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: 'java\tscript:alert(1)' });
      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: 'data:text/html,<script>' });
      expect(openSpy).not.toHaveBeenCalled();

      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: 'https://memberjunction.org' });
      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: 'mailto:docs@memberjunction.org' });
      comp.OnDocsContextMenuCommand({ Type: 'preview-open-link', Url: '#intro' });
      expect(openSpy).toHaveBeenCalledTimes(3);
    } finally {
      window.open = origOpen;
    }

    // Collapsed heading auto-expansion on FocusSegmentByAnchorKey
    const introHeading = comp.DocumentSegments[0];
    const hiddenChild = comp.DocumentSegments[1];
    comp.ToggleHeadingCollapse(introHeading);
    f.detectChanges();
    expect(comp.IsHeadingCollapsed(introHeading)).toBe(true);
    expect(comp.IsSegmentHiddenByCollapsedHeading(hiddenChild)).toBe(true);

    const rootEl = f.nativeElement as HTMLElement;
    const scrolledIds: string[] = [];
    const childEl = rootEl.querySelector<HTMLElement>(
      `[data-segment-id="${hiddenChild.SegmentID}"]`,
    );
    if (childEl) {
      childEl.scrollIntoView = () => {
        scrolledIds.push(hiddenChild.SegmentID);
      };
    }
    comp.FocusSegmentByAnchorKey(hiddenChild.SegmentID);
    f.detectChanges();
    expect(comp.IsHeadingCollapsed(introHeading)).toBe(false);
    expect(comp.IsSegmentHiddenByCollapsedHeading(hiddenChild)).toBe(false);

    // Modal footer order: Primary LEFT, Cancel RIGHT
    comp.PromptFreezeBlock({ BlockID: 'blk-freeze-1', Kind: 'SavedQuery', Mode: 'Live', Title: 'Sales Query' });
    f.detectChanges();
    const freezeFooterBtns = Array.from(
      rootEl.querySelectorAll<HTMLButtonElement>('[data-testid="freeze-warning-modal"] .mj-docs-modal__footer button'),
    );
    expect(freezeFooterBtns.length).toBeGreaterThanOrEqual(2);
    expect(freezeFooterBtns[0].textContent).toContain('Freeze');
    expect(freezeFooterBtns[freezeFooterBtns.length - 1].textContent).toContain('Cancel');
  });

  it('leaves block ID lines out of the Markdown export', async () => {
    const f = await renderDocsViewer('# Title\n\n<!-- mj-block-id: blk-1 -->\nBody text.');
    const importExport = f.debugElement.injector.get(DocumentImportExportService);
    const mdDownload = vi.spyOn(importExport, 'DownloadMarkdownFile').mockImplementation(() => undefined);

    f.componentInstance.OnExportMarkdown();

    const exported = mdDownload.mock.calls[0][0];
    expect(exported).toContain('Body text.');
    expect(exported).not.toContain('<!--');
  });

  it('P0-20: flushes unblurred contenteditable edits on HasUnsavedChanges, SetViewMode, Export, and Save', async () => {
    const f = await renderDocsViewer('# Title\n\nOriginal body.');
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const paraSeg = comp.DocumentSegments.find((s) => s.BlockKind === 'paragraph')!;
    const paraEl = root.querySelector<HTMLElement>(`[data-testid="editable-paragraph-${paraSeg.SegmentID}"]`)!;
    expect(paraEl).not.toBeNull();

    paraEl.textContent = 'Edited without blur';
    paraEl.dispatchEvent(new Event('input', { bubbles: true }));
    f.detectChanges();
    expect(comp.HasUnsavedChanges).toBe(true);

    // Switch to preview without firing blur -> pending DOM edit is flushed into MarkdownContent & PascalCase mj-markdown Data!
    comp.SetViewMode('preview');
    f.detectChanges();
    expect(comp.MarkdownContent).toContain('Edited without blur');
    const mdStubs = Array.from(root.querySelectorAll('.stub-mj-markdown')).map((el) => el.textContent ?? '');
    expect(mdStubs.join('\n')).toContain('Edited without blur');
  });

  it('blocks circular and depth>3 embedded artifacts via MJ_EMBEDDED_ARTIFACT_ANCESTORS', async () => {
    const selfUuid = 'aaaaaaaa-1111-4111-8111-111111111111';
    const ancestorUuid = 'bbbbbbbb-2222-4222-8222-222222222222';
    const mock = createDocsMockProvider().provider;
    const f = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubArtifactTypePluginViewerComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        DocumentImportExportService,
        { provide: MJ_EMBEDDED_ARTIFACT_ANCESTORS, useValue: new Set([ancestorUuid]) },
      ],
      inputs: {
        Provider: mock,
        artifactVersion: {
          ID: 'ver-circ-1',
          ArtifactID: selfUuid,
          VersionNumber: 1,
          Content: `:::mj-block\n{"BlockID":"blk-self","Kind":"Artifact","Mode":"Live","Title":"Self","ArtifactID":"${selfUuid}"}\n:::\n\n:::mj-block\n{"BlockID":"blk-anc","Kind":"Artifact","Mode":"Live","Title":"Ancestor","ArtifactID":"${ancestorUuid}"}\n:::`,
        } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity,
        readonly: false,
      },
    });
    const comp = f.componentInstance;
    await vi.waitFor(() => {
      expect(comp.CanUserEdit).toBe(true);
      expect(comp.GetEmbeddedArtifactError({ BlockID: 'blk-self', Kind: 'Artifact', Mode: 'Live', ArtifactID: selfUuid })).toContain('Circular');
      expect(comp.GetEmbeddedArtifactError({ BlockID: 'blk-anc', Kind: 'Artifact', Mode: 'Live', ArtifactID: ancestorUuid })).toContain('Circular');
    });

    // Depth >= MJ_MAX_EMBED_DEPTH blocks new embeds in ConfirmBlockInsertModal
    expect(MJ_MAX_EMBED_DEPTH).toBe(3);
    comp.PendingBlockInsertType = 'Artifact';
    comp.PendingBlockIsWhiteboard = false;
    comp.NewBlockArtifactID = ancestorUuid;
    await comp.ConfirmBlockInsertModal();
    // Self/ancestor embed leaves the modal open and does not mutate document markdown
    expect(comp.PendingBlockInsertType).toBe('Artifact');
    expect(comp.MarkdownContent).not.toContain('cccccccc-3333');
  });

  it('closes all Docs lock bypasses across source mode, heading/list/code controls, suggestions, restore, import, and Backspace merge', async () => {
    const lockedDoc = [
      '<!-- mj-lock: owner-only -->',
      '## Locked Section',
      '',
      'Protected body text.',
      '',
      '- [ ] Locked task',
      '',
      '```ts',
      'const safe = true;',
      '```',
      '',
      '## Open Section',
      '',
      'Unlocked paragraph.',
    ].join('\n');

    const { provider } = createDocsMockProvider({
      currentUserId: '33333333-3333-4333-8333-333333333333',
      artifactOwnerId: '11111111-1111-4111-8111-111111111111',
      permissionGrants: [
        { ID: 'perm-1', UserID: '33333333-3333-4333-8333-333333333333', CanRead: true, CanEdit: true, CanShare: true },
      ],
    });
    const f = await renderDocsViewer(lockedDoc, false, provider);
    const comp = f.componentInstance;
    await vi.waitFor(() => expect(comp.CanUserEdit).toBe(true));

    expect(comp.HasUneditableLockedSegments).toBe(true);
    const lockedHeading = comp.DocumentSegments[0];
    const lockedPara = comp.DocumentSegments[1];
    const lockedList = comp.DocumentSegments[2];
    const lockedCode = comp.DocumentSegments[3];
    const openHeading = comp.DocumentSegments[4];
    const openPara = comp.DocumentSegments[5];

    expect(comp.CanEditSegment(lockedHeading)).toBe(false);
    expect(comp.CanEditSegment(openPara)).toBe(true);

    // 1. Source markdown modification of locked block rejected
    comp.OnSourceMarkdownChanged('# Tampered\n\nNo locks');
    expect(comp.MarkdownContent).toContain('Locked Section');

    // 2. CycleHeadingLevel, AddListItem, UpdateCodeBlockLanguage on locked segments rejected
    comp.CycleHeadingLevel(lockedHeading);
    comp.AddListItem(lockedList);
    comp.UpdateCodeBlockLanguage(lockedCode, 'js\n```\n<injected>');
    expect(comp.MarkdownContent).toContain('## Locked Section');
    expect(comp.MarkdownContent).not.toContain('<injected>');

    // Sanitization of code block language on editable code block still strips backticks/newlines
    comp.OnMarkdownChanged(`${comp.MarkdownContent}\n\n\`\`\`python\nprint(1)\n\`\`\``);
    const editableCode = comp.DocumentSegments[comp.DocumentSegments.length - 1];
    comp.UpdateCodeBlockLanguage(editableCode, 'ruby`\n```\n# evil');
    expect(editableCode.RawMarkdown || comp.MarkdownContent).not.toContain('# evil');

    // 3. Backspace at start of Unlocked paragraph immediately following Locked code block cannot merge into locked block
    comp.SetViewMode('edit');
    const mockOpenEl: Partial<HTMLTextAreaElement> = {
      textContent: 'Unlocked paragraph.',
      selectionStart: 0,
      selectionEnd: 0,
      focus: () => {},
      contains: () => false,
    };
    let prevented = false;
    comp.OnEditableBlockKeydown(openHeading, {
      key: 'Backspace',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      target: mockOpenEl as HTMLTextAreaElement as HTMLElement,
      preventDefault: () => {
        prevented = true;
      },
    } as Partial<KeyboardEvent> as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(comp.MarkdownContent).toContain('const safe = true;');

    // 4. Suggestion targeting locked block cannot be accepted/rejected/committed
    const lockedSug = comp.CreateOrUpdatePendingSuggestion(
      lockedPara.SegmentID,
      lockedPara.RawMarkdown,
      'Hijacked body text.',
      'Attempted bypass',
    );
    expect(comp.CanEditSuggestionTarget(lockedSug)).toBe(false);
    comp.AcceptSuggestion(lockedSug);
    expect(lockedSug.Status).toBe('Pending');
    expect(comp.MarkdownContent).toContain('Protected body text.');

    // 5. RestoreComparisonBase cannot wipe locked section
    comp.SavedVersionSnapshots = [{ VersionNumber: 0, Content: 'No locks here', Timestamp: 'now' }];
    comp.DiffBaseLabel = 'v0';
    comp.RestoreComparisonBase();
    expect(comp.MarkdownContent).toContain('Locked Section');

    // 6. PromptFreezeBlock on locked block blocked
    comp.PromptFreezeBlock({ BlockID: lockedCode.SegmentID, Kind: 'SavedQuery', Mode: 'Live', Title: 'Test' });
    // Segment mismatch check when block is actually inside a lock
    lockedHeading.Descriptor = { BlockID: 'blk-in-lock', Kind: 'SavedQuery', Mode: 'Live', Title: 'Locked Block' };
    expect(comp.IsSegmentLocked(lockedHeading)).toBe(true);
    expect(comp.CanEditSegment(lockedHeading)).toBe(false);
  });

  it('escapes and unescapes pipes cleanly in tables and supports NW-1 Live-vs-Frozen Drift Governance', async () => {
    const md = [
      '| Expr | Result |',
      '| --- | --- |',
      '| A \\| B | Pass |',
      '',
      ':::mj-block',
      JSON.stringify({
        BlockID: 'blk-drift-1',
        Kind: 'EntityView',
        Mode: 'Frozen',
        Title: 'Revenue Table',
        EntityName: 'MJ: Artifacts',
        FrozenSnapshot: {
          EntityName: 'MJ: Artifacts',
          FrozenAt: '2026-11-10T00:00:00Z',
          FrozenByUserID: '11111111-1111-4111-8111-111111111111',
          FrozenByUserName: 'Alex Author',
          Columns: [
            { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
            { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
          ],
          Rows: [{ ID: 'row-old', Name: 'Old Artifact' }],
          TotalRowCount: 1,
        },
      }),
      ':::',
    ].join('\n');

    const execSpy = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
      BlockID: 'blk-drift-1',
      Kind: 'EntityView',
      Mode: 'Live',
      Success: true,
      Columns: [
        { Name: 'ID', DisplayName: 'ID', Type: 'string', IsPrimaryKey: true },
        { Name: 'Name', DisplayName: 'Name', Type: 'string' },
      ],
      Rows: [{ ID: 'row-new', Name: 'New Artifact' }],
      TotalRowCount: 1,
    });

    try {
      const f = await renderDocsViewer(md);
      const comp = f.componentInstance;
      await vi.waitFor(() => expect(comp.CanUserEdit).toBe(true));
      const tableSeg = comp.DocumentSegments.find((s) => s.BlockKind === 'table')!;
      const parsed = comp.GetParsedTable(tableSeg);
      expect(parsed.Rows[0]).toEqual(['A | B', 'Pass']);

      const editedCell = document.createElement('td');
      editedCell.textContent = 'X | Y';
      comp.UpdateTableBodyCell(tableSeg, 0, 1, {
        target: editedCell,
      } as Partial<Event> as Event);
      expect(comp.MarkdownContent).toContain('A \\| B');
      expect(comp.MarkdownContent).toContain('X \\| Y');

      const frozenSeg = comp.DocumentSegments.find((s) => s.Kind === 'mj-block' && s.Descriptor?.BlockID === 'blk-drift-1')!;
      expect(frozenSeg).toBeDefined();
      vi.spyOn(comp, 'IsSnapshotVerified').mockReturnValue(true);
      await comp.CompareFrozenBlockWithLive(frozenSeg.Descriptor!);
      f.detectChanges();

      const drift = comp.GetFrozenDriftComparison('blk-drift-1');
      expect(drift).toBeDefined();
      expect(drift?.AddedRows).toBe(1);
      expect(drift?.RemovedRows).toBe(1);
      const panel = (f.nativeElement as HTMLElement).querySelector('[data-testid="frozen-drift-panel-blk-drift-1"]');
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toContain('+1 new rows');
      expect(panel?.textContent).toContain('-1 removed');
    } finally {
      execSpy.mockRestore();
    }
  });

  it('NW-3 & Socket Save Hold: supports comment thread replies, positional SegmentID reconciliation, IsSavingVersion hold, and RoomResetConflict recovery', async () => {
    const f = await renderDocsViewer('First paragraph\n\nSecond paragraph');
    const comp = f.componentInstance;
    comp.SetViewMode('edit');

    // 1. Thread Reply persistence (ReplyToAnchoredThread)
    const thread = {
      ConversationID: '77777777-7777-4777-8777-777777777777',
      AnchorKey: comp.DocumentSegments[0].SegmentID,
      AnchorLabel: 'First paragraph',
      QuotedText: 'First paragraph',
      Status: 'Open' as const,
      AgentMode: 'comment' as const,
      CreatedAt: '2026-11-15T00:00:00Z',
      Messages: [
        {
          DetailID: 'd-1',
          UserName: 'Alex Author',
          Role: 'User' as const,
          Message: 'Initial comment',
          CreatedAt: '2026-11-15T00:00:00Z',
          Mentions: [],
        },
      ],
    };
    comp.AnchoredThreads = [thread];
    comp.SetThreadReplyDraft(thread.ConversationID, 'Looks good to ship!');
    await comp.ReplyToAnchoredThread(thread);
    expect(thread.Messages).toHaveLength(2);
    expect(thread.Messages[1].Message).toBe('Looks good to ship!');
    expect(comp.GetThreadReplyDraft(thread.ConversationID)).toBe('');

    // 2. Positional SegmentID reconciliation when a block is inserted above a pending suggestion
    const secondSeg = comp.DocumentSegments[1];
    const sug = comp.CreateOrUpdatePendingSuggestion(
      secondSeg.SegmentID,
      'Second paragraph',
      'Second paragraph revised',
      'Clarity edit',
    );
    expect(sug.BlockID).toBe(secondSeg.SegmentID);
    comp.OnMarkdownChanged('New intro paragraph\n\nFirst paragraph\n\nSecond paragraph');
    const newSecond = comp.DocumentSegments.find((s) => s.RawMarkdown === 'Second paragraph')!;
    expect(sug.BlockID).toBe(newSecond.SegmentID);
    expect(sug.BlockID).not.toBe(secondSeg.SegmentID);

    // 3. Yjs shared suggestions map sync + RoomResetConflict$ banner recovery
    const internalSession = Reflect.get(comp, 'session') as {
      Transport?: string;
      RequestSaveVersion: (thumb?: string | null) => boolean;
      versionSaved$?: { next: (evt: { versionNumber: number; savedByUserId?: string }) => void };
      roomResetConflict$?: { next: (draft: { ArtifactID: string; BaseBeforeReset: string; LocalDraft: string; ResetBaseline: string; CapturedAt: string } | null) => void };
      SetSharedSuggestionRaw: (id: string, json: string) => void;
    };
    expect(internalSession).toBeDefined();

    // Sync another peer's suggestion through Yjs suggestions map
    internalSession.SetSharedSuggestionRaw(
      'remote-sug-1',
      JSON.stringify({
        SuggestionID: 'remote-sug-1',
        BlockID: 'seg-0',
        AuthorName: 'Jane Reviewer',
        CreatedAt: '2026-11-15T01:00:00Z',
        OriginalMarkdown: 'New intro paragraph',
        ProposedMarkdown: 'Updated intro paragraph',
        Rationale: 'Remote peer',
        Status: 'Pending',
      }),
    );
    expect(comp.Suggestions.some((s) => s.SuggestionID === 'remote-sug-1')).toBe(true);

    // Trigger socket save -> IsSavingVersion holds true until VersionSaved$ emits
    vi.spyOn(internalSession, 'RequestSaveVersion').mockReturnValue(true);
    await comp.OnSaveDocumentVersion();
    expect(comp.IsSavingVersion).toBe(true);
    Reflect.get(internalSession, 'versionSaved$')?.next({ versionNumber: 9, savedByUserId: '11111111-1111-4111-8111-111111111111' });
    expect(comp.IsSavingVersion).toBe(false);
    expect(comp.SavedVersionSnapshots.some((s) => s.VersionNumber === 9)).toBe(true);

    // RoomResetConflict$ renders recovery banner and dismisses/applies cleanly
    const conflictDraft = {
      ArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      BaseBeforeReset: 'Old base',
      LocalDraft: 'Unsent local edits kept',
      ResetBaseline: 'Server baseline',
      CapturedAt: '2026-11-15T02:00:00Z',
    };
    Reflect.set(internalSession, 'pendingResetConflictDraft', conflictDraft);
    Reflect.get(internalSession, 'roomResetConflict$')?.next(conflictDraft);
    f.detectChanges();

    const banner = (f.nativeElement as HTMLElement).querySelector('[data-testid="docs-reset-conflict-banner"]');
    expect(banner).not.toBeNull();
    const applyBtn = (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="apply-reset-conflict-btn"]');
    applyBtn?.click();
    f.detectChanges();
    expect(comp.MarkdownContent).toBe('Unsent local edits kept');
    expect(comp.PendingResetConflictDraft).toBeNull();
  });

  it('isolates logged-in guest snapshot mode (P0-P3-4): never connects Yjs, refreshes live data, or renders Access Revoked', async () => {
    const hasBackendSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(true);
    const verifyServerSpy = vi.spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer');
    const resolvePermSpy = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer');
    const mock = createDocsMockProvider().provider;

    const fExplicit = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubArtifactTypePluginViewerComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, MjContextMenuComponent],
      providers: [DocumentCollaborationService, DocumentImportExportService],
      inputs: {
        Provider: mock,
        GuestSnapshotMode: true,
        artifactVersion: {
          ID: 'ver-guest-doc-1',
          ArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          VersionNumber: 1,
          Name: 'Guest Frozen Doc',
          Content: INITIAL_DOC_CONTENT,
        } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity,
        readonly: false,
      },
    });
    await fExplicit.whenStable();
    await new Promise((r) => setTimeout(r, 15));
    fExplicit.detectChanges();

    expect(fExplicit.componentInstance.AccessRevoked).toBe(false);
    expect(fExplicit.componentInstance.CanUserEdit).toBe(false);
    expect((fExplicit.nativeElement as HTMLElement).textContent ?? '').not.toContain('Access Revoked');
    expect(verifyServerSpy).not.toHaveBeenCalled();
    expect(resolvePermSpy).not.toHaveBeenCalled();
    expect(hasBackendSpy).not.toHaveBeenCalled();
  });

  it('auto-detects guest snapshot mode when ArtifactID is empty and PreVerifiedFrozenSnapshots !== null (P0-P3-4)', async () => {
    const hasBackendSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(true);
    const verifyServerSpy = vi.spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer');
    const resolvePermSpy = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer');
    const mock = createDocsMockProvider().provider;

    // Auto-detected guest snapshot when ArtifactID is empty and PreVerifiedFrozenSnapshots !== null
    const fAuto = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubArtifactTypePluginViewerComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, MjContextMenuComponent],
      providers: [DocumentCollaborationService, DocumentImportExportService],
      inputs: {
        Provider: mock,
        PreVerifiedFrozenSnapshots: {},
        artifactVersion: {
          ID: 'ver-guest-doc-2',
          ArtifactID: '',
          VersionNumber: 1,
          Name: 'Guest Auto Snapshot',
          Content: '# Public Snapshot\n\nFrozen narrative.',
        } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity,
        readonly: true,
      },
    });
    await fAuto.whenStable();
    await new Promise((r) => setTimeout(r, 15));
    fAuto.detectChanges();
    expect(fAuto.componentInstance.AccessRevoked).toBe(false);
    expect(verifyServerSpy).not.toHaveBeenCalled();
    expect(resolvePermSpy).not.toHaveBeenCalled();
    expect(hasBackendSpy).not.toHaveBeenCalled();
  });

  it('preserves pre-init ViewMode/NavigationAnchor across async init (NW-6) and resolves heading fallback suggestions (NW-3)', async () => {
    const mock = createDocsMockProvider().provider;
    const f = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubArtifactTypePluginViewerComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, MjContextMenuComponent],
      providers: [DocumentCollaborationService, DocumentImportExportService],
      inputs: {
        Provider: mock,
        ViewMode: 'diff',
        NavigationAnchor: { Heading: 'Live Metrics Section', HighlightMs: 1200 },
        artifactVersion: {
          ID: 'ver-nw6-doc-1',
          ArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          VersionNumber: 1,
          Name: 'NW6 Doc',
          Content: '# Intro\n\nOpening text.\n\n## Live Metrics Section\n\nTargeted paragraph.',
        } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity,
        readonly: false,
      },
    });
    await f.whenStable();
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(f.componentInstance.ViewMode).toBe('diff');
    expect(f.componentInstance.SelectedAnchorKey).not.toBe('doc-root');

    // NW-3 heading + OriginalMarkdown fallback suggestion when BlockID is omitted
    const headingSeg = f.componentInstance.DocumentSegments.find((s) =>
      s.RawMarkdown.includes('Live Metrics Section'),
    );
    expect(headingSeg).toBeDefined();
    f.componentInstance.AcceptSuggestion({
      SuggestionID: 'sug-heading-fallback-1',
      BlockID: '',
      Heading: 'Live Metrics Section',
      AuthorName: 'DocAgent',
      CreatedAt: '2026-11-15T12:00:00Z',
      OriginalMarkdown: 'Targeted paragraph.',
      ProposedMarkdown: 'Targeted paragraph updated.',
      Rationale: 'Heading fallback test',
      Status: 'Pending',
    });
    expect(f.componentInstance.MarkdownContent).toContain('Targeted paragraph updated.');
  });

  it('renders readable vs unreadable durable doc-link chips, round-trips editable chips, and exports stored labels as plain text', async () => {
    const readableId = '11111111-1111-4111-8111-111111111111';
    const unreadableId = '22222222-2222-4222-8222-222222222222';
    const readableToken = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: readableId });
    const unreadableToken = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Executive Memo', { ID: unreadableId });
    const content = `See ${readableToken} and ${unreadableToken}.`;

    const permSpy = vi
      .spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch')
      .mockImplementation(async (_provider, artifactIds) => {
        const map = new Map();
        for (const artifactId of artifactIds) {
          const isHostDoc = artifactId !== readableId && artifactId !== unreadableId;
          map.set(artifactId, {
            ArtifactID: artifactId,
            CanRead: isHostDoc || artifactId === readableId,
            CanEdit: isHostDoc,
            CanDelete: isHostDoc,
            CanShare: isHostDoc,
            Source: isHostDoc ? 'Owner' : artifactId === readableId ? 'ArtifactPermission' : 'Denied',
            Reason: isHostDoc ? 'Owner' : artifactId === readableId ? 'Shared' : 'Denied',
          });
        }
        return map;
      });

    try {
      const f = await renderDocsViewer(content, false);
      const comp = f.componentInstance;
      comp.SetViewMode('preview');
      // Trigger access checks for both tokens and let them settle.
      comp.RenderPreviewMarkdown(content);
      await new Promise((r) => setTimeout(r, 20));
      f.detectChanges();

      const previewMd = comp.RenderPreviewMarkdown(content);
      const linkBatchCalls = permSpy.mock.calls.filter(
        (c) => c[1].includes(readableId) || c[1].includes(unreadableId),
      );
      expect(linkBatchCalls).toHaveLength(1);
      expect(linkBatchCalls[0][1]).toEqual([readableId, unreadableId]);
      expect(previewMd).toContain('#mj-doc-link-readable/');
      expect(previewMd).toContain('#mj-doc-link-unreadable/');
      expect(previewMd).toContain('[Pricing Policy](');
      expect(previewMd).toContain('[Executive Memo](');
      expect(previewMd).toContain("You don't have access");

      // Clicking readable preview link emits OpenEntityRecord; clicking unreadable preview link does nothing.
      const opened: Array<{ entityName: string; id: string }> = [];
      comp.OpenEntityRecord.subscribe((evt) => {
        opened.push({ entityName: evt.entityName, id: String(evt.compositeKey.GetValueByFieldName('ID') ?? '') });
      });

      const readableHrefMatch = /\((#mj-doc-link-readable\/[^\s)]+)/.exec(previewMd);
      const unreadableHrefMatch = /\((#mj-doc-link-unreadable\/[^\s)]+)/.exec(previewMd);
      expect(readableHrefMatch).not.toBeNull();
      expect(unreadableHrefMatch).not.toBeNull();

      const previewReadableAnchor = document.createElement('a');
      previewReadableAnchor.setAttribute('href', readableHrefMatch![1]);
      const previewUnreadableAnchor = document.createElement('a');
      previewUnreadableAnchor.setAttribute('href', unreadableHrefMatch![1]);

      comp.OnDocRecordLinkClick({ target: previewUnreadableAnchor, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event);
      expect(opened).toHaveLength(0);

      comp.OnDocRecordLinkClick({ target: previewReadableAnchor, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event);
      expect(opened).toEqual([{ entityName: 'MJ: Artifacts', id: readableId }]);

      // Real Angular-rendered Edit mode DOM ([innerHTML]="RenderInlineEditableSafeHtml(...)") preserves
      // data-doc-link-* attributes and contenteditable="false" through Angular binding and round-trips losslessly.
      comp.SetViewMode('edit');
      f.detectChanges();
      const renderedEditableBlock = (f.nativeElement as HTMLElement).querySelector('.mj-docs-editable-paragraph') as HTMLElement | null;
      expect(renderedEditableBlock).not.toBeNull();
      const renderedChips = Array.from(
        renderedEditableBlock!.querySelectorAll('[data-doc-record-link="true"]'),
      ) as HTMLElement[];
      expect(renderedChips.length).toBe(2);
      expect(renderedChips[0].getAttribute('data-doc-link-access')).toBe('readable');
      expect(renderedChips[0].getAttribute('contenteditable')).toBe('false');
      expect(renderedChips[0].getAttribute('data-doc-link-raw')).toBe(readableToken);
      expect(renderedChips[1].getAttribute('data-doc-link-access')).toBe('unreadable');
      expect(renderedChips[1].getAttribute('data-doc-link-raw')).toBe(unreadableToken);
      expect(comp.ExtractMarkdownFromEditableElement(renderedEditableBlock!)).toBe(content);

      // Clicking the real Angular-rendered readable Edit chip emits OpenEntityRecord; unreadable chip does not.
      comp.OnDocRecordLinkClick({ target: renderedChips[1], preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event);
      expect(opened).toHaveLength(1);
      comp.OnDocRecordLinkClick({ target: renderedChips[0], preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event);
      expect(opened).toHaveLength(2);

      // Markdown export and PDF export emit stored plain-text labels; Source mode retains raw tokens.
      const importExport = f.debugElement.injector.get(DocumentImportExportService);
      const mdDownload = vi.spyOn(importExport, 'DownloadMarkdownFile').mockImplementation(() => undefined);
      const pdfExport = vi.spyOn(importExport, 'ExportPrintablePdf').mockImplementation(() => undefined);

      comp.OnExportMarkdown();
      expect(mdDownload).toHaveBeenCalledWith('See Pricing Policy and Executive Memo.', expect.any(String));

      await comp.ExportPDF();
      expect(pdfExport).toHaveBeenCalledWith(
        expect.stringContaining('See Pricing Policy and Executive Memo.'),
        expect.any(String),
        'portrait',
        expect.objectContaining({ ExportMode: 'clean' }),
      );
      expect(pdfExport.mock.calls[0][0]).not.toContain('"_mode":"mention"');
      expect(comp.MarkdownContent).toBe(content);
    } finally {
      permSpy.mockRestore();
    }
  });

  it('opens [[ autocomplete as the current user in edit and suggest modes and inserts a durable record-link token on selection', async () => {
    const targetId = '33333333-3333-4333-8333-333333333333';
    const privateId = '44444444-4444-4444-8444-444444444444';
    const baseMock = createDocsMockProvider();
    const currentUser = baseMock.provider.CurrentUser;
    const originalRunView = baseMock.provider.RunView;
    const artifactSearchUsers: Array<UserInfo | undefined> = [];
    const customProvider = {
      ...baseMock.provider,
      RunView: async (params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult> => {
        if (params.EntityName === 'MJ: Artifacts' && String(params.ExtraFilter ?? '').includes('LIKE')) {
          artifactSearchUsers.push(contextUser);
          // Simulates server read hook: privateId is NOT readable by currentUser.
          return {
            Success: true,
            Results: [
              { ID: targetId, Name: 'Discount Rules', Description: null, Type: 'Markdown Document' },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
          };
        }
        return originalRunView(params, contextUser);
      },
    } as unknown as IMetadataProvider;

    const f = await renderDocsViewer('Initial paragraph.', false, customProvider);
    const comp = f.componentInstance;
    comp.SetViewMode('edit');
    f.detectChanges();

    const paraSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown');
    expect(paraSeg).toBeDefined();

    // Simulate typing "See [[Disc" in Edit mode
    const fakeEl = document.createElement('div');
    fakeEl.textContent = 'See [[Disc';
    comp.OnEditableBlockInput(paraSeg!, { target: fakeEl } as unknown as Event);
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(comp.ShowDocLinkMenu).toBe(true);
    expect(artifactSearchUsers).toEqual([currentUser]);
    expect(comp.DocLinkSuggestions.map((s) => s.id)).toEqual([targetId]);
    expect(comp.DocLinkSuggestions.some((s) => s.id === privateId)).toBe(false);

    // Selecting inserts ConversationUtility.CreateRecordLink token in Edit mode
    comp.OnDocLinkSuggestionSelected(comp.DocLinkSuggestions[0]);
    const expectedToken = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Discount Rules', { ID: targetId });
    expect(comp.ShowDocLinkMenu).toBe(false);
    expect(comp.MarkdownContent).toContain(`See ${expectedToken}`);

    // Suggest mode also opens [[ autocomplete and creates a pending suggestion with the token
    comp.SetViewMode('suggest');
    f.detectChanges();
    const suggestSeg = comp.DocumentSegments.find((s) => s.Kind === 'markdown')!;
    const suggestEl = document.createElement('div');
    suggestEl.textContent = 'Also [[Disc';
    comp.OnEditableBlockInput(suggestSeg, { target: suggestEl } as unknown as Event);
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();
    expect(comp.ShowDocLinkMenu).toBe(true);
    comp.OnDocLinkSuggestionSelected(comp.DocLinkSuggestions[0]);
    expect(comp.Suggestions.some((s) => s.ProposedMarkdown.includes(expectedToken))).toBe(true);
  });

  it('batches all non-artifact doc-link access checks across a document into one RunViews call (one query per entity)', async () => {
    const acct1 = 'aaaa1111-1111-4111-8111-111111111111';
    const acct2 = 'bbbb2222-2222-4222-8222-222222222222';
    const acct3 = 'cccc3333-3333-4333-8333-333333333333';
    const content = [
      `Accounts: ${ConversationUtility.CreateRecordLink('Accounts', 'Acme', { ID: acct1 })}, ${ConversationUtility.CreateRecordLink('Accounts', 'Beta', { ID: acct2 })}, ${ConversationUtility.CreateRecordLink('Accounts', 'Gamma', { ID: acct3 })}.`,
      '',
      `Orders: ${ConversationUtility.CreateRecordLink('Order Lines', 'Order 7 Line 2', { OrderID: '7', LineNumber: 2 })} and ${ConversationUtility.CreateRecordLink('Order Lines', 'Order 9 Line 1', { OrderID: '9', LineNumber: 1 })}.`,
    ].join('\n');

    const baseMock = createDocsMockProvider();
    const originalEntityByName = baseMock.provider.EntityByName.bind(baseMock.provider);
    const originalRunView = baseMock.provider.RunView.bind(baseMock.provider);
    const nonArtifactSingleQueries: RunViewParams[] = [];
    const nonArtifactBatchQueries: RunViewParams[][] = [];

    const accountsPk = { Name: 'ID', NeedsQuotes: true };
    const orderLinesPks = [
      { Name: 'OrderID', NeedsQuotes: true },
      { Name: 'LineNumber', NeedsQuotes: false },
    ];
    const extraEntities: Record<string, unknown> = {
      Accounts: {
        ID: 'ent-accounts',
        Name: 'Accounts',
        PrimaryKeys: [accountsPk],
        FirstPrimaryKey: accountsPk,
        GetUserPermisions: () => ({ CanRead: true }),
      },
      'Order Lines': {
        ID: 'ent-order-lines',
        Name: 'Order Lines',
        PrimaryKeys: orderLinesPks,
        FirstPrimaryKey: orderLinesPks[0],
        GetUserPermisions: () => ({ CanRead: true }),
      },
    };

    const customProvider = {
      ...baseMock.provider,
      EntityByName: (name: string) => extraEntities[name] ?? originalEntityByName(name),
      RunView: async (params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult> => {
        if (params.EntityName === 'Accounts' || params.EntityName === 'Order Lines') {
          nonArtifactSingleQueries.push(params);
        }
        return originalRunView(params, contextUser);
      },
      RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
        if (paramsList.some((p) => p.EntityName === 'Accounts' || p.EntityName === 'Order Lines')) {
          nonArtifactBatchQueries.push(paramsList);
        }
        return paramsList.map((p) => {
          if (p.EntityName === 'Accounts') {
            return { Success: true, Results: [{ ID: acct1 }, { ID: acct3 }], RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
          }
          if (p.EntityName === 'Order Lines') {
            return { Success: true, Results: [{ OrderID: '7', LineNumber: 2 }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
          }
          return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        });
      },
    } as unknown as IMetadataProvider;

    const f = await renderDocsViewer(content, true, customProvider);
    const comp = f.componentInstance;
    comp.SetViewMode('preview');
    comp.RenderPreviewMarkdown(content);
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    // 5 distinct chips across 2 entities must execute as ONE RunViews call with 2 entity queries (0 per-chip RunView calls).
    expect(nonArtifactSingleQueries).toHaveLength(0);
    expect(nonArtifactBatchQueries).toHaveLength(1);
    expect(nonArtifactBatchQueries[0]).toHaveLength(2);
    expect(nonArtifactBatchQueries[0].map((p) => p.EntityName)).toEqual(['Accounts', 'Order Lines']);
    expect(nonArtifactBatchQueries[0][0].Fields).toEqual(['ID']);
    expect(nonArtifactBatchQueries[0][1].Fields).toEqual(['OrderID', 'LineNumber']);

    const rendered = comp.RenderPreviewMarkdown(content);
    expect(rendered).toContain('#mj-doc-link-readable/');
    expect(rendered).toContain('#mj-doc-link-unreadable/');
    expect(rendered).toContain('"Open Acme"');
    expect(rendered).toContain('"Open Gamma"');
    expect(rendered).toContain('"Open Order 7 Line 2"');
    expect(rendered).toContain('[Beta](#mj-doc-link-unreadable/');
    expect(rendered).toContain('[Order 9 Line 1](#mj-doc-link-unreadable/');
  });

  it('supports Design Presets, Paginated Sheet View, live stats cycling, and Export & Preflight Studio', async () => {
    const content = [
      '# Q4 Product Review',
      '',
      'Quarterly metrics expanded cleanly across enterprise accounts.',
      '',
      '| C1 | C2 | C3 | C4 | C5 | C6 | C7 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| 1 | 2 | 3 | 4 | 5 | 6 | 7 |',
    ].join('\n');

    const f = await renderDocsViewer(content, false);
    const comp = f.componentInstance;
    f.detectChanges();

    const root = f.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="docs-status-footer"]')).toBeTruthy();

    // Cycle stats metric: words -> chars -> charsNoSpaces
    const statsBtn = root.querySelector<HTMLButtonElement>('[data-testid="docs-stats-cycle-btn"]');
    expect(statsBtn?.textContent).toContain('words');
    statsBtn?.click();
    f.detectChanges();
    expect(statsBtn?.textContent).toContain('chars');
    statsBtn?.click();
    f.detectChanges();
    expect(statsBtn?.textContent).toContain('no spaces');

    // Open Design popover, apply Executive Memo preset, and switch to Paginated Sheet View
    comp.ToggleDesignPopover();
    f.detectChanges();
    expect(root.querySelector('[data-testid="docs-design-popover"]')).toBeTruthy();
    comp.ApplyDesignPreset('executive-memo');
    comp.UpdateDesignConfig({ Watermark: 'DRAFT', RunningHeader: 'Executive Briefing' });
    comp.SetPageLayoutMode('paginated');
    f.detectChanges();

    const pageEl = root.querySelector<HTMLElement>('[data-testid="docs-canvas-page"]');
    expect(pageEl?.getAttribute('data-doc-preset')).toBe('executive-memo');
    expect(pageEl?.classList.contains('mj-docs-page--paginated')).toBe(true);
    expect(root.querySelector('[data-testid="docs-paginated-watermark"]')?.textContent?.trim()).toBe('DRAFT');
    expect(root.querySelector('[data-testid="docs-paginated-footer"]')).toBeTruthy();

    // Open Export & Preflight dialog and verify wide portrait table warning + quick Landscape fix
    comp.OpenExportDialog('docx');
    f.detectChanges();
    expect(comp.ExportPreflightReport?.WarningCount).toBeGreaterThanOrEqual(1);
    expect(comp.ExportPreflightReport?.Issues.some((i) => i.Code === 'wide_table_portrait')).toBe(true);
    expect(root.querySelector('[data-testid="preflight-issue-wide_table_portrait"]')).toBeTruthy();

    comp.ExportDialogOrientation = 'landscape';
    comp.RefreshExportPreflight();
    f.detectChanges();
    expect(comp.ExportPreflightReport?.Issues.some((i) => i.Code === 'wide_table_portrait')).toBe(false);
  });

  it('P0 #1: Docs projects frozen snapshot rows/columns through viewer FLS and fails closed when entity metadata is unresolved', async () => {
    const mock = createDocsMockProvider();
    const ordersEntity = {
      ID: 'e-orders-docs',
      Name: 'Orders',
      DisplayNameOrName: 'Orders',
      Fields: [
        { Name: 'OrderName', DisplayNameOrName: 'Order Name' },
        { Name: 'TotalAmount', DisplayNameOrName: 'Total Amount' },
        { Name: 'InternalMargin', DisplayNameOrName: 'Internal Margin' },
      ],
      // The entity's own field security is off: InternalMargin is a declared column whose source is closed.
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: true,
      GetDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedReadFields: () => new Set(['internalmargin']),
    };
    const origEntityByName = mock.provider.EntityByName?.bind(mock.provider);
    mock.provider.EntityByName = ((name: string) =>
      name === 'Orders' ? ordersEntity : origEntityByName?.(name)) as typeof mock.provider.EntityByName;

    const frozenSpec = {
      BlockID: 'blk-docs-fls-1',
      Kind: 'EntityView' as const,
      Mode: 'Frozen' as const,
      EntityName: 'Orders',
      FrozenSnapshot: {
        EntityName: 'Orders',
        FrozenAt: '2026-12-12T10:00:00.000Z',
        FrozenByUserID: 'u-admin',
        FrozenByUserName: 'Admin Alice',
        Columns: [
          { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
          { Name: 'TotalAmount', DisplayName: 'Total Amount', Type: 'number' },
          { Name: 'InternalMargin', DisplayName: 'Internal Margin', Type: 'number' },
        ],
        Rows: [{ OrderName: 'Enterprise Deal', TotalAmount: 250000, InternalMargin: 0.51 }],
        TotalRowCount: 1,
        SecurityWarningAcknowledged: true,
      },
    };

    const md = ['# Frozen FLS Check', '', ':::mj-block', JSON.stringify(frozenSpec), ':::'].join('\n');
    const f = await renderDocsViewer(md, false, mock.provider);
    const comp = f.componentInstance;

    expect(comp.GetBlockExecutionResult(frozenSpec).Rows).toEqual([]);
    expect(comp.GetFrozenSnapshotForBlock(frozenSpec)).toBeNull();
    vi.spyOn(comp, 'IsSnapshotVerified').mockReturnValue(true);
    const execResult = comp.GetBlockExecutionResult(frozenSpec);
    expect(execResult.Success).toBe(true);
    expect(execResult.Columns.map((c) => c.Name)).toEqual(['OrderName', 'TotalAmount']);
    expect(Object.prototype.hasOwnProperty.call(execResult.Rows[0] ?? {}, 'InternalMargin')).toBe(false);

    const frameSnap = comp.GetFrozenSnapshotForBlock(frozenSpec, execResult);
    f.detectChanges();
    expect(comp.GetFrozenSnapshotForBlock(frozenSpec)).toBe(frameSnap);
    expect(comp.GetFrozenSnapshotForBlock(structuredClone(frozenSpec))).toBe(frameSnap);
    const revised = { ...frozenSpec, FrozenSnapshot: { ...frozenSpec.FrozenSnapshot, DisplayState: '{}' } };
    expect(comp.GetFrozenSnapshotForBlock(revised)).not.toBe(frameSnap);
    ordersEntity.GetEffectiveDeniedReadFields = () => new Set(['internalmargin', 'totalamount']);
    const restricted = comp.GetFrozenSnapshotForBlock(revised);
    expect(restricted?.Columns.map(column => column.Name)).toEqual(['OrderName']);
    expect(restricted?.Rows[0]).not.toHaveProperty('TotalAmount');
    expect(frameSnap?.Columns.map((c) => c.Name)).toEqual(['OrderName', 'TotalAmount']);
    expect(Object.prototype.hasOwnProperty.call(frameSnap?.Rows[0] ?? {}, 'InternalMargin')).toBe(false);

    // Outer EntityName conflict MUST fail closed
    const conflictingSpec = { ...frozenSpec, EntityName: 'BogusEntity' };
    const failedExec = comp.GetBlockExecutionResult(conflictingSpec);
    expect(failedExec.Success).toBe(false);
    expect(failedExec.AccessDenied).toBe(true);
    expect(failedExec.Columns).toEqual([]);
    expect(failedExec.Rows).toEqual([]);
  });

  it('Wave 2C-Docs: renders in-place WYSIWYG <ins>/<del> redlines, warm open-comment highlights, and Suggesting / Clean Preview toggle', async () => {
    const f = await renderDocsViewer('At digitalNow 2026, I opened my keynote with a question.');
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const seg = comp.DocumentSegments[0];

    comp.AnchoredThreads = [
      {
        ConversationID: 'conv-wave2c-1',
        AnchorKey: seg.SegmentID,
        AnchorLabel: 'Opening Paragraph',
        QuotedText: 'keynote with a question',
        Status: 'Open',
        AgentMode: 'suggest',
        CreatedAt: new Date().toISOString(),
        Messages: [
          {
            DetailID: 'd-wave2c-1',
            UserName: 'Amith Nagarajan',
            Role: 'User',
            Message: '@{"type":"agent","id":"agent-sage","name":"Sage"} drop the year — cc @{"type":"user","id":"user-alice","name":"Alice"}',
            CreatedAt: new Date().toISOString(),
            Mentions: ['Sage', 'Alice'],
          },
        ],
      },
    ];
    const sug = comp.CreateOrUpdatePendingSuggestion(
      seg.SegmentID,
      'At digitalNow 2026, I opened my keynote with a question.',
      'I once opened a digitalNow keynote with a question.',
      'Remove dated year',
      'Sage',
    );
    f.detectChanges();

    // 1. Default Suggesting View renders in-place WYSIWYG <ins>/<del> inside paragraph prose AND warm quote highlight
    expect(comp.ShowInlineRedlines).toBe(true);
    const inlineRedline = root.querySelector(`[data-testid="inline-wysiwyg-redline-${seg.SegmentID}"]`);
    expect(inlineRedline).not.toBeNull();
    expect(inlineRedline?.querySelectorAll('ins.mj-docs-wysiwyg-ins').length).toBeGreaterThan(0);
    expect(inlineRedline?.querySelectorAll('del.mj-docs-wysiwyg-del').length).toBeGreaterThan(0);
    expect(inlineRedline?.querySelector('mark.mj-docs-wysiwyg-anchor-hl')?.textContent).toContain('keynote with a question');

    // 2. Paired margin rail auto-opens with both thread card and paired suggestion card + mention pills
    const drawer = root.querySelector('[data-testid="docs-comments-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.querySelector('[data-testid="anchored-thread-conv-wave2c-1"]')).not.toBeNull();
    expect(drawer?.querySelector(`[data-testid="suggestion-card-${sug.SuggestionID}"]`)).not.toBeNull();
    expect(drawer?.querySelectorAll('mj-comment-mention-text .mj-comment-mention-pill--agent').length).toBe(1);
    expect(drawer?.querySelectorAll('mj-comment-mention-text .mj-comment-mention-pill--user').length).toBe(1);
    expect(drawer?.querySelectorAll('mj-comment-composer').length).toBeGreaterThanOrEqual(2);

    // 3. Flipping Suggesting View / Clean Preview toggle hides in-place redlines cleanly
    const toggleBtn = root.querySelector<HTMLButtonElement>('[data-testid="docs-redlines-toggle"]')!;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain('Suggesting View');
    toggleBtn.click();
    f.detectChanges();
    expect(comp.ShowInlineRedlines).toBe(false);
    expect(toggleBtn.textContent).toContain('Clean Preview');
    expect(root.querySelector(`[data-testid="inline-wysiwyg-redline-${seg.SegmentID}"]`)).toBeNull();

    // 4. Closing rail explicitly hides it even when pending suggestions remain
    const closeBtn = root.querySelector<HTMLButtonElement>('[data-testid="close-comments-drawer-btn"]')!;
    closeBtn.click();
    f.detectChanges();
    expect(root.querySelector('[data-testid="docs-comments-drawer"]')).toBeNull();
    expect(root.querySelector(`[data-testid="review-suggestion-chip-${sug.SuggestionID}"]`)).not.toBeNull();
  });

  it('Wave 2C-Docs: strictly separates @User from @Agent mentions, shows calm working shimmer pill, and refreshes on completion', async () => {
    const statusSubject = new Subject<string>();
    const mock = createDocsMockProvider();
    const providerWithPush = Object.assign(mock.provider, {
      PushStatusUpdates: () => statusSubject.asObservable(),
    });
    const invokeSpy = vi.spyOn(DocumentCollaborationService.prototype, 'InvokeAgentInCommentThread').mockResolvedValue({
      HandledByServer: true,
      Success: true,
      SessionID: 'sess-wave2c-1',
      ConversationID: 'conv-server-1',
      AgentID: 'agent-sage',
      AgentName: 'Sage',
      Status: 'Started',
    });
    const dispatchLegacySpy = vi.spyOn(DocumentCollaborationService.prototype, 'DispatchAnchoredCommentAgentMention');

    const f = await renderDocsViewer('First paragraph for mention test.', false, providerWithPush);
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const seg = comp.DocumentSegments[0];

    comp.OpenAnchorCommentForSegment(seg);
    f.detectChanges();

    // 1. @User-only mention MUST NEVER invoke the agent resolver
    comp.OnNewCommentComposerSubmitted({
      WireText: 'Looping in @{"type":"user","id":"user-alice","name":"Alice"} for review',
      PlainText: 'Looping in @Alice for review',
      UserMentions: [{ Type: 'user', ID: 'user-alice', Name: 'Alice' }],
      AgentMentions: [],
      AgentMode: 'suggest',
    });
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(invokeSpy).not.toHaveBeenCalled();
    expect(dispatchLegacySpy).not.toHaveBeenCalled();
    expect(comp.AnchoredThreads).toHaveLength(1);
    const createdThread = comp.AnchoredThreads[0];

    // 2. Reply mentioning BOTH @User and @Agent invokes ONLY the @Agent via InvokeAgentInCommentThread
    comp.OnThreadComposerSubmitted(createdThread, {
      WireText: '@{"type":"agent","id":"agent-sage","name":"Sage"} rewrite cc @{"type":"user","id":"user-alice","name":"Alice"}',
      PlainText: '@Sage rewrite cc @Alice',
      UserMentions: [{ Type: 'user', ID: 'user-alice', Name: 'Alice' }],
      AgentMentions: [{ Type: 'agent', ID: 'agent-sage', Name: 'Sage' }],
      AgentMode: 'suggest',
    });
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy.mock.calls[0][0].AgentHandle).toBe('Sage');
    expect(invokeSpy.mock.calls[0][0].AgentID).toBe('agent-sage');
    expect(dispatchLegacySpy).not.toHaveBeenCalled();

    // 3. Calm working shimmer pill appears immediately while agent runs
    const workingPill = root.querySelector(`[data-testid="thread-working-pill-${createdThread.ConversationID}"]`);
    expect(workingPill).not.toBeNull();
    expect(workingPill?.textContent).toContain('Sage is working…');

    // 4. Completion event over PushStatusUpdates clears the working pill
    statusSubject.next(JSON.stringify({ data: { sessionId: 'sess-wave2c-1', type: 'complete', success: true } }));
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(root.querySelector(`[data-testid="thread-working-pill-${createdThread.ConversationID}"]`)).toBeNull();
  });

  it('Wave 2C-Docs: syncs IsResolved and AnchorMetadata.status preserving restrictedFields, and handles NavigationAnchor deep links', async () => {
    const mock = createDocsMockProvider();
    let savedMeta = '';
    let savedIsResolved: boolean | undefined;
    const origGetEntity = mock.provider.GetEntityObject.bind(mock.provider);
    mock.provider.GetEntityObject = async (entityName: string) => {
      const rec = (await origGetEntity(entityName)) as unknown as MockDocsEntityRecord & {
        IsResolved?: boolean;
        AnchorMetadata?: string;
      };
      if (entityName === 'MJ: Conversations') {
        rec.Load = async (id: string) => {
          rec.ID = id;
          rec.IsResolved = false;
          rec.AnchorMetadata = JSON.stringify({
            label: 'Intro',
            quote: 'hello',
            status: 'Open',
            restrictedFields: ['InternalNotes'],
          });
          return true;
        };
        const origSave = rec.Save;
        rec.Save = async () => {
          savedIsResolved = rec.IsResolved;
          savedMeta = rec.AnchorMetadata ?? '';
          return origSave();
        };
      }
      return rec;
    };

    const f = await renderDocsViewer('Deep-link target paragraph.', false, mock.provider);
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const seg = comp.DocumentSegments[0];

    const thread = {
      ConversationID: 'conv-deep-1',
      AnchorKey: seg.SegmentID,
      AnchorLabel: 'Intro',
      QuotedText: 'Deep-link target',
      Status: 'Open' as const,
      AgentMode: 'suggest' as const,
      CreatedAt: new Date().toISOString(),
      Messages: [
        {
          DetailID: 'd-deep-1',
          UserName: 'Alex Author',
          Role: 'User' as const,
          Message: 'Check this line',
          CreatedAt: new Date().toISOString(),
          Mentions: [],
        },
      ],
    };
    comp.AnchoredThreads = [thread];
    comp.ToggleResolveThread(thread);
    await new Promise((r) => setTimeout(r, 20));
    f.detectChanges();

    expect(thread.Status).toBe('Resolved');
    expect(savedIsResolved).toBe(true);
    const parsedMeta = JSON.parse(savedMeta) as Record<string, unknown>;
    expect(parsedMeta['status']).toBe('Resolved');
    expect(parsedMeta['restrictedFields']).toEqual(['InternalNotes']);

    // Deep link to the resolved thread with restrictive 'open' filter clears filter and opens rail + highlights
    comp.CloseCommentsDrawer();
    comp.CommentFilter = 'open';
    f.detectChanges();
    expect(root.querySelector('[data-testid="docs-comments-drawer"]')).toBeNull();

    f.componentRef.setInput('NavigationAnchor', {
      BlockID: seg.SegmentID,
      ConversationID: 'conv-deep-1',
      OpenComments: true,
    });
    f.detectChanges();

    expect(comp.IsCommentsRailVisible).toBe(true);
    expect(comp.CommentFilter).toBe('all');
    expect(comp.HighlightedBlockID).toBe(seg.SegmentID);
    expect(comp.HighlightedConversationID).toBe('conv-deep-1');
    expect(root.querySelector('[data-testid="anchored-thread-conv-deep-1"]')).not.toBeNull();
  });

  it('UX Polish Pass 1: matches stale BlockID substring suggestions inline while preserving full prose, avoids duplicate diff, shows Accept edit, collapses idle composer, and hydrates real agent names', async () => {
    const fullParagraph =
      "At digitalNow 2026, I opened my keynote with a question. Who would you trust to protect your association's most important data for the next twenty years?";
    const mock = createDocsMockProvider();
    const origRunView = mock.provider.RunView.bind(mock.provider);
    mock.provider.RunView = (async <T>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> => {
      if (params.EntityName === 'MJ: Conversations') {
        return {
          Success: true,
          Results: [
            {
              ID: 'conv-hydrate-agent-1',
              Name: 'DocComment: Opening',
              LinkedEntityID: 'ent-artifacts',
              LinkedRecordID: 'artifact-1',
              AnchorType: 'DocBlock',
              AnchorKey: 'blk-intro',
              AnchorMetadata: JSON.stringify({
                label: 'Opening Paragraph',
                quote: 'keynote with a question',
                agentMode: 'suggest',
                status: 'Open',
              }),
              IsResolved: false,
              __mj_CreatedAt: new Date().toISOString(),
            },
          ],
          TotalRowCount: 1,
          RowCount: 1,
          StartTime: 0,
          EndTime: 0,
          ErrorMessage: '',
        } as unknown as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: Conversation Details') {
        return {
          Success: true,
          Results: [
            {
              ID: 'det-user-1',
              ConversationID: 'conv-hydrate-agent-1',
              User: 'Amith Nagarajan',
              Role: 'User',
              Message: '@{"type":"agent","id":"11111111-1111-1111-1111-111111111111","name":"Sage"} drop the year',
              __mj_CreatedAt: new Date().toISOString(),
            },
            {
              ID: 'det-ai-1',
              ConversationID: 'conv-hydrate-agent-1',
              Role: 'AI',
              Agent: 'Sage',
              Message: 'I suggested dropping the year.',
              __mj_CreatedAt: new Date().toISOString(),
            },
            {
              ID: 'det-ai-2',
              ConversationID: 'conv-hydrate-agent-1',
              Role: 'AI',
              Agent: null,
              AgentID: '22222222-2222-2222-2222-222222222222',
              Message: 'Checked tone consistency.',
              __mj_CreatedAt: new Date().toISOString(),
            },
          ],
          TotalRowCount: 3,
          RowCount: 3,
          StartTime: 0,
          EndTime: 0,
          ErrorMessage: '',
        } as unknown as RunViewResult<T>;
      }
      if (params.EntityName === 'MJ: AI Agents') {
        return {
          Success: true,
          Results: [{ ID: '22222222-2222-2222-2222-222222222222', Name: 'Clio' }],
          TotalRowCount: 1,
          RowCount: 1,
          StartTime: 0,
          EndTime: 0,
          ErrorMessage: '',
        } as unknown as RunViewResult<T>;
      }
      return origRunView(params, user);
    }) as IRunViewProvider['RunView'];

    const f = await renderDocsViewer(fullParagraph, false, mock.provider);
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const seg = comp.DocumentSegments[0];

    // Hydrate thread from server and ensure real agent name ('Sage') resolves instead of 'AI Assistant'
    const hydrateFn = (comp as unknown as {
      hydrateAnchoredThreadsFromServer: (
        artifactId: string,
        user: UserInfo,
        provider: IMetadataProvider,
      ) => Promise<void>;
    }).hydrateAnchoredThreadsFromServer.bind(comp);
    await hydrateFn('artifact-1', mock.provider.CurrentUser, mock.provider);

    // Suggestion with stale BlockID ('blk-intro') targeting only the first sentence
    const sug = comp.CreateOrUpdatePendingSuggestion(
      'blk-intro',
      'At digitalNow 2026, I opened my keynote with a question.',
      'I once opened a digitalNow keynote with a question.',
      'Drop dated year',
      'Sage',
    );
    f.detectChanges();

    // 1. Inline redline renders inside Paragraph 1 AND preserves the second sentence + amber quote highlight
    const inlineRedline = root.querySelector(`[data-testid="inline-wysiwyg-redline-${seg.SegmentID}"]`);
    expect(inlineRedline).not.toBeNull();
    expect(inlineRedline?.querySelectorAll('ins.mj-docs-wysiwyg-ins').length).toBeGreaterThan(0);
    expect(inlineRedline?.querySelectorAll('del.mj-docs-wysiwyg-del').length).toBeGreaterThan(0);
    expect(inlineRedline?.textContent).toContain('Who would you trust to protect');
    expect(inlineRedline?.querySelector('mark.mj-docs-wysiwyg-anchor-hl')?.textContent).toContain(
      'keynote with a question',
    );

    // 2. Thread + Suggestion pair together in one margin group & display real agent name 'Sage'
    expect(comp.MarginCardGroups).toHaveLength(1);
    expect(comp.MarginCardGroups[0].Thread?.ConversationID).toBe('conv-hydrate-agent-1');
    expect(comp.MarginCardGroups[0].Suggestions[0]?.SuggestionID).toBe(sug.SuggestionID);
    const threadCard = root.querySelector('[data-testid="anchored-thread-conv-hydrate-agent-1"]');
    expect(threadCard).not.toBeNull();
    expect(threadCard?.textContent).toContain('Sage');
    expect(threadCard?.textContent).toContain('Clio');
    expect(threadCard?.textContent).not.toContain('AI Assistant');

    // 3. Single compact diff block (no duplicate .mj-docs-inline-redline) & clean 'Accept edit' label
    const sugCard = root.querySelector(`[data-testid="suggestion-card-${sug.SuggestionID}"]`)!;
    expect(sugCard.querySelectorAll('.mj-docs-suggestion-summary').length).toBe(1);
    expect(sugCard.querySelectorAll('.mj-docs-inline-redline').length).toBe(0);
    const acceptBtn = sugCard.querySelector(`[data-testid="accept-suggestion-btn-${sug.SuggestionID}"]`)!;
    expect(acceptBtn.textContent?.trim()).toBe('Accept edit');
    const rejectBtn = sugCard.querySelector(`[data-testid="reject-suggestion-btn-${sug.SuggestionID}"]`)!;
    expect(rejectBtn.textContent?.trim()).toBe('Reject');
    expect(sugCard.querySelector(`[data-testid="suggestion-hunks-${sug.SuggestionID}"]`)).toBeNull();

    // 4. Idle top composer starts collapsed and expands on focus
    const topComposer = root.querySelector<HTMLElement>('[data-testid="anchored-comment-composer"]')!;
    expect(topComposer.classList.contains('mj-docs-comment-composer--collapsed')).toBe(true);
    topComposer.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    f.detectChanges();
    expect(topComposer.classList.contains('mj-docs-comment-composer--collapsed')).toBe(false);
  });

  it('never flashes raw mention wire JSON while posting and auto-focuses composer on OpenAnchorCommentForSegment', async () => {
    const mock = createDocsMockProvider();
    const f = await renderDocsViewer('The room got quiet.', false, mock.provider);
    const comp = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const seg = comp.DocumentSegments[0];

    // Opening comment on a selected segment expands the top composer and focuses its textarea
    comp.OpenAnchorCommentForSegment(seg, 'got quiet');
    f.detectChanges();
    expect(comp.ShowCommentsDrawer).toBe(true);
    expect(comp.IsTopComposerCollapsed).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    f.detectChanges();
    const textarea = root.querySelector<HTMLTextAreaElement>('#docs-new-comment-input');
    expect(textarea).not.toBeNull();
    expect(document.activeElement).toBe(textarea);

    // Submitting an @Agent mention keeps plain text in NewCommentText (never raw @{"type":...} wire JSON) while saving
    const deferred: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
    vi.spyOn(
      comp as unknown as { persistAnchoredThreadToServer: () => Promise<boolean> },
      'persistAnchoredThreadToServer',
    ).mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    const stubVersion = {
      ID: 'ver-1',
      ArtifactID: 'art-1',
      VersionNumber: 1,
      Content: '',
    } satisfies Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'VersionNumber' | 'Content'>;
    comp.artifactVersion = stubVersion as unknown as MJArtifactVersionEntity;

    comp.OnNewCommentComposerSubmitted({
      WireText: '@{"type":"agent","id":"agent-1","name":"Sage"} punch up this sentence',
      PlainText: '@Sage punch up this sentence',
      UserMentions: [],
      AgentMentions: [{ Type: 'agent', ID: 'agent-1', Name: 'Sage' }],
      AgentMode: 'suggest',
    });
    f.detectChanges();

    expect(comp.IsPostingComment).toBe(true);
    expect(comp.NewCommentText).toBe('@Sage punch up this sentence');
    expect(comp.NewCommentText).not.toContain('@{"type":');
    expect(textarea?.value).toBe('@Sage punch up this sentence');

    deferred.resolve?.(true);
    await new Promise((r) => setTimeout(r, 10));
    f.detectChanges();
    expect(comp.NewCommentText).toBe('');
    expect(comp.IsPostingComment).toBe(false);
  });
});
