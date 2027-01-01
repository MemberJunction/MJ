import {
  BuildProjectSectionCounts,
  FormatProjectVisibilityBadge,
  GroupProjectItemsByCoreSection,
  ProjectCardDensity,
  ProjectCoreSectionKey,
  ProjectItemModel,
  ProjectSummaryModel,
  ResolveProjectColor,
  ResolveProjectIcon,
  SortProjectItems,
} from '../project-ux-core.js';
import { MJProjectPillController } from './project-pill.controller.js';

export interface ProjectCardOptions {
  Project: ProjectSummaryModel;
  Density?: ProjectCardDensity;
  Items?: ReadonlyArray<ProjectItemModel>;
  ShowActions?: boolean;
  ShowPinToggle?: boolean;
  OnOpenProject?: (project: ProjectSummaryModel) => void;
  OnShareProject?: (project: ProjectSummaryModel) => void;
  OnAskAI?: (project: ProjectSummaryModel) => void;
  OnLinkItem?: (project: ProjectSummaryModel) => void;
  OnOpenItem?: (item: ProjectItemModel) => void;
  OnTogglePinProject?: (project: ProjectSummaryModel) => void;
}

const MAX_MINI_HUB_ITEMS = 6; // Compact item cap inside the embedded mini-hub widget

/**
 * Framework-agnostic L1 Vanilla DOM controller for `<mj-project-card>` supporting
 * all 3 canonical densities (`pill`, `rich`, `mini-hub`). Zero MJ runtime dependencies.
 */
export class MJProjectCardController {
  private host: HTMLElement;
  private options: ProjectCardOptions;
  private activeMiniTab: 'all' | ProjectCoreSectionKey = 'all';
  private pillController: MJProjectPillController | null = null;
  private destroyed = false;

  constructor(host: HTMLElement, options: ProjectCardOptions) {
    this.host = host;
    this.options = options;
    this.Render();
  }

  public Update(options: Partial<ProjectCardOptions>): void {
    if (this.destroyed) {
      return;
    }
    this.options = { ...this.options, ...options };
    this.Render();
  }

  public Render(): void {
    this.cleanupSubControllers();
    this.host.replaceChildren();

    const density = this.options.Density ?? 'rich';
    if (density === 'pill') {
      this.renderPillDensity();
      return;
    }
    if (density === 'mini-hub') {
      this.renderMiniHubDensity();
      return;
    }
    this.renderRichDensity();
  }

  public Destroy(): void {
    this.destroyed = true;
    this.cleanupSubControllers();
    this.host.replaceChildren();
  }

  private cleanupSubControllers(): void {
    if (this.pillController) {
      this.pillController.Destroy();
      this.pillController = null;
    }
  }

  private renderPillDensity(): void {
    this.pillController = new MJProjectPillController(this.host, {
      Project: this.options.Project,
      Size: 'sm',
      ShowHoverCard: true,
      ShowVisibilitySublabel: true,
      ShowExternalArrow: true,
      OnOpenHub: this.options.OnOpenProject,
      OnShare: this.options.OnShareProject,
    });
  }

  private renderRichDensity(): void {
    const { Project } = this.options;
    const color = ResolveProjectColor(Project.Color);
    const iconClass = ResolveProjectIcon(Project.Icon);
    const vis = FormatProjectVisibilityBadge(Project.Visibility, Project.MemberCount);

    const card = document.createElement('article');
    card.className = `mj-proj-card mj-proj-tone-${color.Key}`;
    if (this.options.OnOpenProject) {
      card.classList.add('mj-proj-card--clickable');
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Open project ${Project.Name}`);
      card.addEventListener('click', () => this.options.OnOpenProject?.(Project));
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.options.OnOpenProject?.(Project);
        }
      });
    }

    const body = document.createElement('div');
    body.className = 'mj-proj-card__body';

    const head = document.createElement('div');
    head.className = 'mj-proj-card__head';

    const iconBox = document.createElement('div');
    iconBox.className = 'mj-proj-icon-box';
    iconBox.appendChild(this.createIcon(iconClass));
    head.appendChild(iconBox);

    const titleBlock = document.createElement('div');
    titleBlock.className = 'mj-proj-card__title-block';

    const titleRow = document.createElement('div');
    titleRow.className = 'mj-proj-card__title-row';

    const heading = document.createElement('h3');
    heading.className = 'mj-proj-card__title';
    heading.textContent = Project.Name;
    titleRow.appendChild(heading);

    if (this.options.ShowPinToggle && this.options.OnTogglePinProject) {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `mj-proj-pin-btn${Project.IsPinned ? ' is-pinned' : ''}`;
      pinBtn.title = Project.IsPinned ? 'Unpin project' : 'Pin project';
      pinBtn.setAttribute('aria-label', pinBtn.title);
      pinBtn.appendChild(this.createIcon('fa-solid fa-thumbtack'));
      pinBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.options.OnTogglePinProject?.(Project);
      });
      titleRow.appendChild(pinBtn);
    }

    titleBlock.appendChild(titleRow);

    const badgeRow = document.createElement('div');
    badgeRow.className = 'mj-proj-card__badges';

    const visBadge = document.createElement('span');
    visBadge.className = `mj-proj-badge mj-proj-badge--${vis.Tone}`;
    visBadge.title = vis.Tooltip;
    visBadge.appendChild(this.createIcon(vis.Icon));
    visBadge.appendChild(document.createTextNode(` ${vis.Label}`));
    badgeRow.appendChild(visBadge);

    if (Project.Instructions?.trim()) {
      const aiBadge = document.createElement('span');
      aiBadge.className = 'mj-proj-badge mj-proj-badge--ai';
      aiBadge.appendChild(this.createIcon('fa-solid fa-wand-magic-sparkles'));
      aiBadge.appendChild(document.createTextNode(' AI Context'));
      badgeRow.appendChild(aiBadge);
    }

    if (Project.IsArchived) {
      const arch = document.createElement('span');
      arch.className = 'mj-proj-badge mj-proj-badge--neutral';
      arch.appendChild(this.createIcon('fa-solid fa-box-archive'));
      arch.appendChild(document.createTextNode(' Archived'));
      badgeRow.appendChild(arch);
    }

    titleBlock.appendChild(badgeRow);
    head.appendChild(titleBlock);
    body.appendChild(head);

    if (Project.Description?.trim()) {
      const desc = document.createElement('p');
      desc.className = 'mj-proj-card__desc';
      desc.textContent = Project.Description.trim();
      body.appendChild(desc);
    }

    body.appendChild(this.buildSectionChips(Project));
    card.appendChild(body);
    card.appendChild(this.buildRichFooter(Project));

    this.host.appendChild(card);
  }

  private renderMiniHubDensity(): void {
    const { Project } = this.options;
    const items = this.options.Items ?? [];
    const color = ResolveProjectColor(Project.Color);
    const iconClass = ResolveProjectIcon(Project.Icon);
    const vis = FormatProjectVisibilityBadge(Project.Visibility, Project.MemberCount);

    const shell = document.createElement('section');
    shell.className = `mj-proj-minihub mj-proj-tone-${color.Key}`;
    shell.setAttribute('aria-label', `${Project.Name} mini-hub`);

    const header = document.createElement('div');
    header.className = 'mj-proj-minihub__header';

    const left = document.createElement('div');
    left.className = 'mj-proj-minihub__identity';
    const miniIconBox = document.createElement('div');
    miniIconBox.className = 'mj-proj-icon-box mj-proj-icon-box--sm';
    miniIconBox.appendChild(this.createIcon(iconClass));
    left.appendChild(miniIconBox);

    const meta = document.createElement('div');
    meta.className = 'mj-proj-minihub__meta';
    const title = document.createElement('div');
    title.className = 'mj-proj-minihub__title';
    title.textContent = Project.Name;
    const sub = document.createElement('div');
    sub.className = 'mj-proj-minihub__sub';
    sub.textContent = `${vis.Label} · ${items.length || Project.TotalItemCount} items`;
    meta.appendChild(title);
    meta.appendChild(sub);
    left.appendChild(meta);
    header.appendChild(left);

    const headerBtns = document.createElement('div');
    headerBtns.className = 'mj-proj-minihub__actions';
    if (this.options.OnLinkItem) {
      const linkBtn = document.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'mj-proj-action-btn';
      linkBtn.appendChild(this.createIcon('fa-solid fa-plus'));
      linkBtn.appendChild(document.createTextNode(' Link'));
      linkBtn.addEventListener('click', () => this.options.OnLinkItem?.(Project));
      headerBtns.appendChild(linkBtn);
    }
    if (this.options.OnOpenProject) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'mj-proj-action-btn mj-proj-action-btn--primary';
      openBtn.appendChild(document.createTextNode('Open '));
      openBtn.appendChild(this.createIcon('fa-solid fa-arrow-up-right-from-square'));
      openBtn.addEventListener('click', () => this.options.OnOpenProject?.(Project));
      headerBtns.appendChild(openBtn);
    }
    header.appendChild(headerBtns);
    shell.appendChild(header);

    shell.appendChild(this.buildMiniHubTabs(items));
    shell.appendChild(this.buildMiniHubList(items));

    if (Project.Instructions?.trim()) {
      const aiStrip = document.createElement('div');
      aiStrip.className = 'mj-proj-minihub__ai';
      aiStrip.appendChild(this.createIcon('fa-solid fa-wand-magic-sparkles'));
      const txt = document.createElement('span');
      txt.textContent = Project.Instructions.trim();
      aiStrip.appendChild(txt);
      shell.appendChild(aiStrip);
    }

    this.host.appendChild(shell);
  }

  private buildMiniHubTabs(items: ReadonlyArray<ProjectItemModel>): HTMLDivElement {
    const counts = BuildProjectSectionCounts(items);
    const tabs = document.createElement('div');
    tabs.className = 'mj-proj-minihub__tabs';
    tabs.setAttribute('role', 'tablist');

    const entries: Array<{ Key: 'all' | ProjectCoreSectionKey; Label: string; Count: number }> = [
      { Key: 'all', Label: 'All', Count: items.length },
      ...counts.map((c) => ({ Key: c.Section, Label: c.Label, Count: c.Count })),
    ];

    for (const entry of entries) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(this.activeMiniTab === entry.Key));
      tab.className = `mj-proj-minihub__tab${this.activeMiniTab === entry.Key ? ' is-active' : ''}`;
      tab.textContent = `${entry.Label} (${entry.Count})`;
      tab.addEventListener('click', () => {
        this.activeMiniTab = entry.Key;
        this.Render();
      });
      tabs.appendChild(tab);
    }
    return tabs;
  }

  private buildMiniHubList(items: ReadonlyArray<ProjectItemModel>): HTMLDivElement {
    const list = document.createElement('div');
    list.className = 'mj-proj-minihub__list';

    const filtered =
      this.activeMiniTab === 'all'
        ? SortProjectItems(items)
        : GroupProjectItemsByCoreSection(items)[this.activeMiniTab];

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mj-proj-minihub__empty';
      empty.textContent = 'No linked items yet.';
      list.appendChild(empty);
      return list;
    }

    for (const item of filtered.slice(0, MAX_MINI_HUB_ITEMS)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'mj-proj-minihub__row';
      row.addEventListener('click', () => this.options.OnOpenItem?.(item));

      const icon = document.createElement('i');
      icon.className = `${ResolveProjectIcon(item.EntityIcon || 'fa-solid fa-file')} mj-proj-minihub__row-icon`;
      icon.setAttribute('aria-hidden', 'true');
      row.appendChild(icon);

      const main = document.createElement('div');
      main.className = 'mj-proj-minihub__row-main';
      const title = document.createElement('div');
      title.className = 'mj-proj-minihub__row-title';
      title.textContent = item.DisplayTitle;
      const meta = document.createElement('div');
      meta.className = 'mj-proj-minihub__row-meta';
      meta.textContent = item.LinkTypeName
        ? `${item.EntityDisplayName} · ${item.LinkTypeName}`
        : item.EntityDisplayName;
      main.appendChild(title);
      main.appendChild(meta);
      row.appendChild(main);

      if (item.IsPinned) {
        const pin = document.createElement('i');
        pin.className = 'fa-solid fa-thumbtack mj-proj-minihub__pin';
        pin.title = 'Pinned item';
        row.appendChild(pin);
      }
      list.appendChild(row);
    }

    return list;
  }

  private buildSectionChips(project: ProjectSummaryModel): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'mj-proj-chip-row';

    const counts = project.SectionCounts?.filter((s) => s.Count > 0) ?? [];
    if (counts.length > 0) {
      for (const s of counts.slice(0, 5)) {
        row.appendChild(this.createCountChip(ResolveProjectIcon(s.Icon), s.Count, s.Label));
      }
    } else {
      row.appendChild(this.createCountChip('fa-solid fa-layer-group', project.TotalItemCount, 'items'));
    }

    if (project.ChildCount > 0) {
      row.appendChild(this.createCountChip('fa-solid fa-diagram-project', project.ChildCount, 'sub-projects'));
    }
    return row;
  }

  private createIcon(iconClass: string): HTMLElement {
    const icon = document.createElement('i');
    icon.className = ResolveProjectIcon(iconClass);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  private createCountChip(iconClass: string, count: number, label: string): HTMLSpanElement {
    const chip = document.createElement('span');
    chip.className = 'mj-proj-count-chip';
    chip.appendChild(this.createIcon(iconClass));
    const strong = document.createElement('strong');
    strong.textContent = String(count);
    chip.appendChild(strong);
    chip.appendChild(document.createTextNode(` ${label}`));
    return chip;
  }

  private buildRichFooter(project: ProjectSummaryModel): HTMLDivElement {
    const footer = document.createElement('div');
    footer.className = 'mj-proj-card__footer';

    const membersWrap = document.createElement('div');
    membersWrap.className = 'mj-proj-avatar-stack';
    const members = project.Members ?? [];
    for (const member of members.slice(0, 3)) {
      const av = document.createElement('span');
      av.className = 'mj-proj-avatar';
      av.title = `${member.DisplayName} (${member.PermissionLevel})`;
      av.textContent = member.Initials;
      membersWrap.appendChild(av);
    }
    if (project.MemberCount > 3) {
      const extra = document.createElement('span');
      extra.className = 'mj-proj-avatar mj-proj-avatar--more';
      extra.textContent = `+${project.MemberCount - 3}`;
      membersWrap.appendChild(extra);
    }
    footer.appendChild(membersWrap);

    if (this.options.ShowActions !== false) {
      const actions = document.createElement('div');
      actions.className = 'mj-proj-card__footer-actions';

      if (this.options.OnAskAI) {
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = 'mj-proj-action-btn mj-proj-action-btn--ai';
        aiBtn.appendChild(this.createIcon('fa-solid fa-wand-magic-sparkles'));
        aiBtn.appendChild(document.createTextNode(' Ask AI'));
        aiBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.options.OnAskAI?.(project);
        });
        actions.appendChild(aiBtn);
      }

      if (this.options.OnShareProject) {
        const shareBtn = document.createElement('button');
        shareBtn.type = 'button';
        shareBtn.className = 'mj-proj-action-btn';
        shareBtn.appendChild(this.createIcon('fa-solid fa-share-nodes'));
        shareBtn.title = 'Share project';
        shareBtn.setAttribute('aria-label', `Share ${project.Name}`);
        shareBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.options.OnShareProject?.(project);
        });
        actions.appendChild(shareBtn);
      }

      footer.appendChild(actions);
    }

    return footer;
  }
}
