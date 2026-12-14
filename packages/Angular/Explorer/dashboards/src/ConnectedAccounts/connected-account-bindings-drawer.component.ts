import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountTypeCatalogItem,
    FormatAccountIdentityBadge,
    ParseBindingAllowedScopes,
} from './connected-accounts-helpers';

/** Slide-out panel width in pixels for Access & Bindings configuration. */
export const BINDINGS_DRAWER_WIDTH_PX = 540;

/** Grouped target section displayed inside the Access & Bindings slide-out drawer. */
export interface BindingsDrawerTargetSection {
    Title: string;
    IconClass: string;
    Targets: ConnectedAccountBindingTargetOption[];
}

/**
 * Slide-out Access & Bindings configuration panel for a single personal connected account.
 * Displays all bound and unbound AI Agents & Applications, allows binding/removing/pausing/resuming,
 * and supports per-binding `AllowedScopesJSON` allowlist narrowing.
 */
@Component({
    standalone: false,
    selector: 'mj-connected-account-bindings-drawer',
    templateUrl: './connected-account-bindings-drawer.component.html',
    styleUrls: ['./connected-accounts.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectedAccountBindingsDrawerComponent {
    private visible = false;
    private account: MJUserConnectedAccountEntity | null = null;
    private accountBindings: readonly MJUserConnectedAccountBindingEntity[] = [];
    private bindingsByRecordId = new UUIDMap<MJUserConnectedAccountBindingEntity[]>();

    public readonly DrawerWidthPx = BINDINGS_DRAWER_WIDTH_PX;

    @Input()
    public get Visible(): boolean {
        return this.visible;
    }
    public set Visible(value: boolean) {
        if (this.visible === value) {
            return;
        }
        this.visible = value;
        if (!value) {
            this.BindingSearchText = '';
        }
    }

    @Input()
    public get Account(): MJUserConnectedAccountEntity | null {
        return this.account;
    }
    public set Account(value: MJUserConnectedAccountEntity | null) {
        this.account = value;
        this.rebuildBindingIndex();
    }

    @Input() public AccountType: ConnectedAccountTypeCatalogItem | null = null;

    @Input()
    public get AccountBindings(): readonly MJUserConnectedAccountBindingEntity[] {
        return this.accountBindings;
    }
    public set AccountBindings(value: readonly MJUserConnectedAccountBindingEntity[]) {
        this.accountBindings = value;
        this.rebuildBindingIndex();
    }

    @Input() public AgentTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    @Input() public ApplicationTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    @Input() public BusyKeys: ReadonlySet<string> = new Set<string>();

    @Output() public Closed = new EventEmitter<void>();
    @Output() public ToggleTargetBinding = new EventEmitter<{
        Account: MJUserConnectedAccountEntity;
        Target: ConnectedAccountBindingTargetOption;
    }>();
    @Output() public ToggleBindingEnabled = new EventEmitter<MJUserConnectedAccountBindingEntity>();
    @Output() public ToggleBindingScope = new EventEmitter<{
        Binding: MJUserConnectedAccountBindingEntity;
        Scope: string;
    }>();
    @Output() public ResetBindingScopes = new EventEmitter<MJUserConnectedAccountBindingEntity>();

    public BindingSearchText = '';

    public get DrawerTitle(): string {
        return `Access & Bindings — ${this.AccountType?.Name || this.Account?.Type || 'Account'}`;
    }

    public get SelectedAccountBindingCount(): number {
        let count = 0;
        for (const [, list] of this.bindingsByRecordId) {
            count += list.length;
        }
        return count;
    }

    public get IdentitySummary(): string {
        return this.account ? FormatAccountIdentityBadge(this.account) : '';
    }

    public get TargetSections(): BindingsDrawerTargetSection[] {
        return [
            { Title: 'AI Agents', IconClass: 'fa-solid fa-robot', Targets: this.filterTargets(this.AgentTargets) },
            {
                Title: 'Applications',
                IconClass: 'fa-solid fa-grid-2',
                Targets: this.filterTargets(this.ApplicationTargets),
            },
        ];
    }

    public HandleClose(): void {
        this.BindingSearchText = '';
        this.Closed.emit();
    }

    public GetBindingForTarget(
        target: ConnectedAccountBindingTargetOption
    ): MJUserConnectedAccountBindingEntity | null {
        const candidates = this.bindingsByRecordId.Get(target.RecordID);
        if (!candidates || candidates.length === 0) {
            return null;
        }
        const targetEntityNameLower = target.EntityName.toLowerCase();
        return (
            candidates.find(
                (b) =>
                    (target.EntityID && UUIDsEqual(b.TargetEntityID, target.EntityID)) ||
                    (b.TargetEntity ?? '').trim().toLowerCase() === targetEntityNameLower
            ) ?? null
        );
    }

    public IsScopeChecked(binding: MJUserConnectedAccountBindingEntity, scope: string): boolean {
        return ParseBindingAllowedScopes(binding.AllowedScopesJSON).includes(scope);
    }

    public OnToggleTarget(target: ConnectedAccountBindingTargetOption): void {
        if (!this.account) {
            return;
        }
        this.ToggleTargetBinding.emit({ Account: this.account, Target: target });
    }

    public OnToggleBindingEnabled(binding: MJUserConnectedAccountBindingEntity): void {
        this.ToggleBindingEnabled.emit(binding);
    }

    public OnToggleScope(binding: MJUserConnectedAccountBindingEntity, scope: string): void {
        this.ToggleBindingScope.emit({ Binding: binding, Scope: scope });
    }

    public OnResetScopes(binding: MJUserConnectedAccountBindingEntity): void {
        this.ResetBindingScopes.emit(binding);
    }

    private filterTargets(
        targets: readonly ConnectedAccountBindingTargetOption[]
    ): ConnectedAccountBindingTargetOption[] {
        const q = this.BindingSearchText.trim().toLowerCase();
        if (!q) {
            return [...targets];
        }
        return targets.filter(
            (t) => t.Name.toLowerCase().includes(q) || (t.Subtitle ?? '').toLowerCase().includes(q)
        );
    }

    private rebuildBindingIndex(): void {
        const next = new UUIDMap<MJUserConnectedAccountBindingEntity[]>();
        const acctId = this.account?.ID;
        if (acctId) {
            for (const binding of this.accountBindings) {
                if (!UUIDsEqual(binding.UserConnectedAccountID, acctId)) {
                    continue;
                }
                const list = next.Get(binding.TargetRecordID) ?? [];
                list.push(binding);
                next.Set(binding.TargetRecordID, list);
            }
        }
        this.bindingsByRecordId = next;
    }
}
