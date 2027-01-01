import {
  FormatProjectVisibilityBadge,
  ProjectSummaryModel,
  ResolveProjectColor,
  ResolveProjectIcon,
} from '../project-ux-core.js';

export interface ProjectPillOptions {
  Project: ProjectSummaryModel;
  Size?: 'xs' | 'sm' | 'md';
  ShowHoverCard?: boolean;
  ShowVisibilitySublabel?: boolean;
  ShowUnlinkButton?: boolean;
  ShowExternalArrow?: boolean;
  OnClick?: (project: ProjectSummaryModel) => void;
  OnOpenHub?: (project: ProjectSummaryModel) => void;
  OnShare?: (project: ProjectSummaryModel) => void;
  OnUnlink?: (project: ProjectSummaryModel) => void;
}

const HOVER_OPEN_DELAY_MS = 180; // Slight intent delay before opening hover card on pointer enter
const HOVER_CLOSE_DELAY_MS = 160; // Grace window allowing pointer transit from pill onto hover card

/**
 * Framework-agnostic L1 Vanilla DOM controller for `<mj-project-pill>` with
 * an integrated Project Hover Card popover. Zero MJ runtime or Angular dependencies.
 */
export class MJProjectPillController {
  private host: HTMLElement;
  private options: ProjectPillOptions;
  private pillButton: HTMLButtonElement | null = null;
  private hoverCardEl: HTMLDivElement | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private destroyed = false;

  constructor(host: HTMLElement, options: ProjectPillOptions) {
    this.host = host;
    this.options = options;
    this.Render();
  }

  public Update(options: Partial<ProjectPillOptions>): void {
    if (this.destroyed) {
      return;
    }
    this.options = { ...this.options, ...options };
    this.Render();
  }

  public Render(): void {
    this.closeHoverCardImmediate();
    this.host.replaceChildren();

    const { Project } = this.options;
    const color = ResolveProjectColor(Project.Color);
    const iconClass = ResolveProjectIcon(Project.Icon);
    const size = this.options.Size ?? 'sm';

    const wrap = document.createElement('span');
    wrap.className = `mj-proj-pill-wrap mj-proj-tone-${color.Key}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mj-proj-pill mj-proj-pill--${size}`;
    btn.setAttribute('aria-haspopup', this.options.ShowHoverCard !== false ? 'dialog' : 'false');
    btn.title = Project.Name;

    const icon = document.createElement('i');
    icon.className = `${iconClass} mj-proj-pill__icon`;
    icon.setAttribute('aria-hidden', 'true');
    btn.appendChild(icon);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'mj-proj-pill__name';
    nameSpan.textContent = Project.Name;
    btn.appendChild(nameSpan);

    if (this.options.ShowVisibilitySublabel) {
      const sub = document.createElement('span');
      sub.className = 'mj-proj-pill__sub';
      sub.textContent = FormatProjectVisibilityBadge(Project.Visibility, Project.MemberCount).Label;
      btn.appendChild(sub);
    }

    if (this.options.ShowExternalArrow) {
      const arrow = document.createElement('i');
      arrow.className = 'fa-solid fa-arrow-up-right-from-square mj-proj-pill__arrow';
      arrow.setAttribute('aria-hidden', 'true');
      btn.appendChild(arrow);
    }

    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.closeHoverCardImmediate();
      if (this.options.OnClick) {
        this.options.OnClick(Project);
      } else if (this.options.OnOpenHub) {
        this.options.OnOpenHub(Project);
      }
    });

    if (this.options.ShowHoverCard !== false) {
      btn.addEventListener('mouseenter', () => this.scheduleHoverOpen());
      btn.addEventListener('mouseleave', () => this.scheduleHoverClose());
      btn.addEventListener('focus', () => this.scheduleHoverOpen());
      btn.addEventListener('blur', () => this.scheduleHoverClose());
    }

    wrap.appendChild(btn);

    if (this.options.ShowUnlinkButton && this.options.OnUnlink) {
      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'mj-proj-pill__unlink';
      unlinkBtn.title = `Unlink from ${Project.Name}`;
      unlinkBtn.setAttribute('aria-label', `Unlink from ${Project.Name}`);
      unlinkBtn.appendChild(this.createIcon('fa-solid fa-xmark'));
      unlinkBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.closeHoverCardImmediate();
        this.options.OnUnlink?.(Project);
      });
      wrap.appendChild(unlinkBtn);
    }

    this.pillButton = btn;
    this.host.appendChild(wrap);
  }

  public ShowHoverCard(): void {
    if (this.destroyed || !this.pillButton) {
      return;
    }
    this.clearTimers();
    if (this.hoverCardEl) {
      return;
    }

    const card = this.buildHoverCardElement();
    document.body.appendChild(card);
    this.hoverCardEl = card;
    this.positionHoverCard(card, this.pillButton);

    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        this.closeHoverCardImmediate();
      }
    };
    document.addEventListener('keydown', this.keydownHandler);
  }

  public HideHoverCard(): void {
    this.closeHoverCardImmediate();
  }

  public Destroy(): void {
    this.destroyed = true;
    this.closeHoverCardImmediate();
    this.host.replaceChildren();
    this.pillButton = null;
  }

  private scheduleHoverOpen(): void {
    this.clearTimers();
    this.openTimer = setTimeout(() => this.ShowHoverCard(), HOVER_OPEN_DELAY_MS);
  }

  private scheduleHoverClose(): void {
    this.clearTimers();
    this.closeTimer = setTimeout(() => this.closeHoverCardImmediate(), HOVER_CLOSE_DELAY_MS);
  }

  private clearTimers(): void {
    if (this.openTimer !== null) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private closeHoverCardImmediate(): void {
    this.clearTimers();
    if (this.hoverCardEl) {
      this.hoverCardEl.remove();
      this.hoverCardEl = null;
    }
    if (this.keydownHandler) {
      document.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  private buildHoverCardElement(): HTMLDivElement {
    const { Project } = this.options;
    const color = ResolveProjectColor(Project.Color);
    const iconClass = ResolveProjectIcon(Project.Icon);
    const vis = FormatProjectVisibilityBadge(Project.Visibility, Project.MemberCount);

    const card = document.createElement('div');
    card.className = `mj-proj-hover-card mj-proj-tone-${color.Key}`;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `${Project.Name} preview`);

    card.addEventListener('mouseenter', () => this.clearTimers());
    card.addEventListener('mouseleave', () => this.scheduleHoverClose());

    const bar = document.createElement('div');
    bar.className = 'mj-proj-hover-card__bar';
    card.appendChild(bar);

    const body = document.createElement('div');
    body.className = 'mj-proj-hover-card__body';

    const head = document.createElement('div');
    head.className = 'mj-proj-hover-card__head';

    const iconBox = document.createElement('div');
    iconBox.className = 'mj-proj-icon-box mj-proj-icon-box--sm';
    iconBox.appendChild(this.createIcon(iconClass));
    head.appendChild(iconBox);

    const titleWrap = document.createElement('div');
    titleWrap.className = 'mj-proj-hover-card__title-wrap';
    const title = document.createElement('div');
    title.className = 'mj-proj-hover-card__title';
    title.textContent = Project.Name;
    titleWrap.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'mj-proj-hover-card__meta';
    const visBadge = document.createElement('span');
    visBadge.className = `mj-proj-badge mj-proj-badge--${vis.Tone}`;
    visBadge.appendChild(this.createIcon(vis.Icon));
    visBadge.appendChild(document.createTextNode(` ${vis.Label}`));
    meta.appendChild(visBadge);

    if (Project.Instructions?.trim()) {
      const aiBadge = document.createElement('span');
      aiBadge.className = 'mj-proj-badge mj-proj-badge--ai';
      aiBadge.appendChild(this.createIcon('fa-solid fa-wand-magic-sparkles'));
      aiBadge.appendChild(document.createTextNode(' AI Instructions'));
      meta.appendChild(aiBadge);
    }

    titleWrap.appendChild(meta);
    head.appendChild(titleWrap);
    body.appendChild(head);

    if (Project.Description?.trim()) {
      const desc = document.createElement('p');
      desc.className = 'mj-proj-hover-card__desc';
      desc.textContent = Project.Description.trim();
      body.appendChild(desc);
    }

    const chips = this.buildCountChips(Project);
    if (chips) {
      body.appendChild(chips);
    }

    card.appendChild(body);
    card.appendChild(this.buildHoverFooter(Project));
    return card;
  }

  private buildCountChips(project: ProjectSummaryModel): HTMLDivElement | null {
    const counts = project.SectionCounts?.filter((s) => s.Count > 0) ?? [];
    if (counts.length === 0 && project.TotalItemCount === 0 && project.ChildCount === 0) {
      return null;
    }
    const row = document.createElement('div');
    row.className = 'mj-proj-chip-row';
    if (counts.length > 0) {
      for (const summary of counts.slice(0, 4)) {
        row.appendChild(this.createCountChip(ResolveProjectIcon(summary.Icon), summary.Count, summary.Label));
      }
    } else if (project.TotalItemCount > 0) {
      row.appendChild(this.createCountChip('fa-solid fa-link', project.TotalItemCount, 'linked items'));
    }
    if (project.ChildCount > 0) {
      row.appendChild(this.createCountChip('fa-solid fa-diagram-project', project.ChildCount, 'sub-projects'));
    }
    return row;
  }

  private buildHoverFooter(project: ProjectSummaryModel): HTMLDivElement {
    const footer = document.createElement('div');
    footer.className = 'mj-proj-hover-card__footer';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'mj-proj-action-btn mj-proj-action-btn--primary';
    openBtn.appendChild(this.createIcon('fa-solid fa-arrow-up-right-from-square'));
    openBtn.appendChild(document.createTextNode(' Open Project'));
    openBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.closeHoverCardImmediate();
      (this.options.OnOpenHub ?? this.options.OnClick)?.(project);
    });
    footer.appendChild(openBtn);

    if (this.options.OnShare) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'mj-proj-action-btn';
      shareBtn.appendChild(this.createIcon('fa-solid fa-share-nodes'));
      shareBtn.appendChild(document.createTextNode(' Share'));
      shareBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.closeHoverCardImmediate();
        this.options.OnShare?.(project);
      });
      footer.appendChild(shareBtn);
    }

    return footer;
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

  private positionHoverCard(card: HTMLDivElement, anchor: HTMLElement): void {
    const rect = anchor.getBoundingClientRect();
    const cardWidth = 312;
    const viewportW = window.innerWidth || 1440;
    const viewportH = window.innerHeight || 900;
    const gap = 8;

    let left = rect.left;
    if (left + cardWidth > viewportW - 12) {
      left = Math.max(12, viewportW - cardWidth - 12);
    }

    const estimatedHeight = card.offsetHeight || 180;
    let top = rect.bottom + gap;
    if (top + estimatedHeight > viewportH - 12 && rect.top - estimatedHeight - gap > 12) {
      top = rect.top - estimatedHeight - gap;
    }

    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }
}
