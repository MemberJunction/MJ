import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { RESTRICTED_CARD_PLACEHOLDER_LABEL } from '@memberjunction/diagram-core';
import type { DiagramStudioCardDisplay } from '@memberjunction/ng-diagram-studio';

/**
 * Safe L3A card display slot host rendered for pre-authorized {@link DiagramStudioCardDisplay} DTOs.
 * Never renders raw HTML, never echoes query/view secrets, and masks denied cards as "Restricted card" (§2.7.1, §5.1).
 */
@Component({
    selector: 'mj-diagram-card-host',
    standalone: true,
    imports: [MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div
            class="mj-dch"
            data-testid="diagram-card-host"
            [attr.data-card-status]="Display?.Status ?? 'restricted'"
        >
            @if (!Display || Display.Status === 'restricted') {
                <div class="mj-dch__restricted" data-testid="diagram-card-restricted">
                    <i class="fa-solid fa-lock"></i>
                    <span>{{ RestrictedLabel }}</span>
                    @if (Display?.Subtitle) {
                        <span class="mj-dch__sub">· {{ Display?.Subtitle }}</span>
                    }
                </div>
            } @else {
                <div class="mj-dch__header">
                    <span class="mj-dch__title">{{ Display.Title }}</span>
                    @if (Display.Subtitle) {
                        <span class="mj-dch__sub">{{ Display.Subtitle }}</span>
                    }
                </div>
                @if (Display.PrimaryValue) {
                    <div class="mj-dch__kpi" data-testid="diagram-card-value">{{ Display.PrimaryValue }}</div>
                }
                @if (Display.Rows && Display.Rows.length > 0) {
                    <table class="mj-dch__table" data-testid="diagram-card-table" [attr.aria-label]="Display.Title + ' rows'">
                        @if (Display.Columns && Display.Columns.length > 0) {
                            <thead>
                                <tr>
                                    @for (col of Display.Columns; track col) {
                                        <th scope="col">{{ col }}</th>
                                    }
                                </tr>
                            </thead>
                        }
                        <tbody>
                            @for (row of Display.Rows; track $index) {
                                <tr>
                                    @for (cell of row; track $index) {
                                        <td>{{ cell }}</td>
                                    }
                                </tr>
                            }
                        </tbody>
                    </table>
                }
                @if (Display.TargetArtifactID || Display.TargetEntityName) {
                    <div class="mj-dch__footer">
                        <button
                            type="button"
                            mjButton
                            variant="outline"
                            size="sm"
                            data-testid="diagram-card-open-btn"
                            (click)="OnOpenTarget()"
                        >
                            <i class="fa-solid fa-arrow-up-right-from-square"></i>
                            {{ Display.ActionLabel || 'Open' }}
                        </button>
                    </div>
                }
            }
        </div>
    `,
    styles: [`
        .mj-dch {
            display: flex;
            flex-direction: column;
            gap: 6px;
            padding: 10px;
            border-radius: 8px;
            background: var(--mj-bg-surface-card);
            border: 1px solid var(--mj-border-default);
            color: var(--mj-text-primary);
            font-size: 12px;
        }
        .mj-dch__restricted {
            display: flex;
            align-items: center;
            gap: 6px;
            color: var(--mj-text-muted);
            font-style: italic;
        }
        .mj-dch__header {
            display: flex;
            flex-direction: column;
            gap: 2px;
        }
        .mj-dch__title {
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .mj-dch__sub {
            font-size: 11px;
            color: var(--mj-text-secondary);
        }
        .mj-dch__kpi {
            font-size: 18px;
            font-weight: 700;
            color: var(--mj-brand-primary);
        }
        .mj-dch__table {
            width: 100%;
            border-collapse: collapse;
            font-size: 11px;
            color: var(--mj-text-primary);
        }
        .mj-dch__table th,
        .mj-dch__table td {
            padding: 3px 6px;
            text-align: left;
            border-bottom: 1px solid var(--mj-border-subtle);
        }
        .mj-dch__table th {
            font-weight: 600;
            color: var(--mj-text-secondary);
            background: var(--mj-bg-surface);
        }
        .mj-dch__footer {
            display: flex;
            justify-content: flex-start;
        }
    `],
})
export class DiagramCardHostComponent {
    public readonly RestrictedLabel = RESTRICTED_CARD_PLACEHOLDER_LABEL;

    private _display: DiagramStudioCardDisplay | null = null;

    @Input()
    public set Display(value: DiagramStudioCardDisplay | null) {
        this._display = value;
    }
    public get Display(): DiagramStudioCardDisplay | null {
        return this._display;
    }

    @Output() public readonly OpenArtifactRequested = new EventEmitter<string>();
    @Output() public readonly OpenEntityRequested = new EventEmitter<{ EntityName: string; RecordID?: string }>();

    public OnOpenTarget(): void {
        if (!this._display || this._display.Status === 'restricted') return;
        if (this._display.TargetArtifactID) {
            this.OpenArtifactRequested.emit(this._display.TargetArtifactID);
        } else if (this._display.TargetEntityName) {
            this.OpenEntityRequested.emit({
                EntityName: this._display.TargetEntityName,
                RecordID: this._display.TargetRecordID,
            });
        }
    }
}
