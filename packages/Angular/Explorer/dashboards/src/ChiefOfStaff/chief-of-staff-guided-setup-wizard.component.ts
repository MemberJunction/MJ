import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
} from '@angular/core';
import {
    AGENT_CHANNEL_RULE_PRESETS,
    ValidateAgentEmailLocalPart,
    type AgentChannelPresetKey,
    type AgentChannelRulePresetDefinition,
} from '@memberjunction/ai-core-plus';
import { Metadata, RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

export interface GuidedSetupAgentOption {
    readonly ID: string;
    readonly Name: string;
    readonly EmailAddress?: string | null;
    readonly PhoneNumber?: string | null;
}

export interface GuidedSetupWizardSaveResult {
    readonly AgentID: string;
    readonly AgentName: string;
    readonly EmailAddress: string | null;
    readonly PhoneNumber: string | null;
    readonly PhoneVerified: boolean;
    readonly SelectedPresetKey: AgentChannelPresetKey | null;
}

const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;
const MAX_EMAIL_SUGGESTIONS = 3; // Caps non-enumerating email address suggestions shown in Step 2

@Component({
    standalone: false,
    selector: 'mj-cos-guided-setup-wizard',
    templateUrl: './chief-of-staff-guided-setup-wizard.component.html',
    styleUrls: ['./chief-of-staff-guided-setup-wizard.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffGuidedSetupWizardComponent implements OnChanges {
    @Input() public Visible = false;
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public OwnAgents: ReadonlyArray<GuidedSetupAgentOption> = [];
    @Input() public InitialAgentID: string | null = null;
    @Input() public AgentEmailDomain = 'agents.example.org';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly Completed = new EventEmitter<GuidedSetupWizardSaveResult>();

    public readonly Steps = [
        { StepNumber: 1, ShortLabel: 'Agent' },
        { StepNumber: 2, ShortLabel: 'Email' },
        { StepNumber: 3, ShortLabel: 'Phone' },
        { StepNumber: 4, ShortLabel: 'Starter Rule' },
    ];

    public readonly Presets: ReadonlyArray<AgentChannelRulePresetDefinition> = AGENT_CHANNEL_RULE_PRESETS;

    public CurrentStep = 1;
    public SelectedAgentID = '';
    public AgentDisplayName = '';
    public EmailLocalPart = '';
    public EmailStatus: 'idle' | 'checking' | 'available' | 'unavailable' | 'invalid' = 'idle';
    public EmailValidationMessage = '';
    public EmailSuggestions: string[] = [];
    public SkippedEmail = false;

    public PhoneNumberInput = '';
    public VerificationCodeSent = false;
    public VerificationCodeInput = '';
    public PhoneVerified = false;
    public PhoneStatusMessage = '';
    public SkippedPhone = false;

    public SelectedPresetKey: AgentChannelPresetKey | null = 'owner-draft-review';
    public IsSaving = false;
    public ErrorMessage = '';

    private emailCheckCounter = 0;
    private initialAgentEmailDomain = 'agents.example.org';

    constructor(private readonly cdr: ChangeDetectorRef) {}

    public ngOnChanges(changes: SimpleChanges): void {
        const justOpened = changes['Visible']?.currentValue === true && changes['Visible']?.previousValue !== true;
        const initialAgentChanged = Boolean(changes['InitialAgentID']) && this.Visible && !this.SelectedAgentID;
        if (justOpened || initialAgentChanged) {
            this.initializeFromInputs();
        }
    }

    public get IsPhoneValidFormat(): boolean {
        return E164_PHONE_REGEX.test(this.PhoneNumberInput.trim());
    }

    public get PlainEnglishPreview(): string {
        const name = this.AgentDisplayName.trim() || 'Your agent';
        const emailPart = !this.SkippedEmail && this.EmailStatus === 'available' && this.EmailLocalPart.trim()
            ? `reachable at ${this.EmailLocalPart.trim().toLowerCase()}@${this.AgentEmailDomain}`
            : 'without a dedicated email address yet';
        const phonePart = !this.SkippedPhone && this.PhoneVerified && this.PhoneNumberInput.trim()
            ? `SMS verified for ${this.PhoneNumberInput.trim()}`
            : 'SMS paused (off)';
        const preset = this.Presets.find((p) => p.PresetKey === this.SelectedPresetKey);
        const rulePart = preset
            ? `Starter rule "${preset.Title}" (${preset.Subtitle}). External replies always wait for your approval.`
            : 'No starter rules enabled — inbound mail is stored silently with zero actions.';
        return `${name} will be ${emailPart}, ${phonePart}. ${rulePart}`;
    }

    public SelectAgent(agent: GuidedSetupAgentOption): void {
        this.emailCheckCounter++;
        this.SelectedAgentID = agent.ID;
        this.AgentDisplayName = agent.Name;
        this.emailCheckCounter++;
        this.AgentEmailDomain = this.initialAgentEmailDomain;
        this.SelectedPresetKey = 'owner-draft-review';
        this.EmailLocalPart = '';
        this.EmailStatus = 'idle';
        this.EmailValidationMessage = '';
        this.EmailSuggestions = [];
        this.SkippedEmail = false;
        this.PhoneNumberInput = '';
        this.VerificationCodeSent = false;
        this.VerificationCodeInput = '';
        this.PhoneVerified = false;
        this.PhoneStatusMessage = '';
        this.SkippedPhone = false;
        this.ErrorMessage = '';
        if (agent.EmailAddress && agent.EmailAddress.includes('@')) {
            const [local, dom] = agent.EmailAddress.split('@');
            this.EmailLocalPart = local ?? '';
            if (dom) {
                this.AgentEmailDomain = dom.toLowerCase();
            }
            void this.validateAndCheckEmail(this.EmailLocalPart);
        }
        this.cdr.markForCheck();
    }

    public OnAgentNameInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.AgentDisplayName = target?.value ?? '';
        this.cdr.markForCheck();
    }

    public OnEmailLocalInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.EmailLocalPart = target?.value ?? '';
        this.SkippedEmail = false;
        void this.validateAndCheckEmail(this.EmailLocalPart);
    }

    public ApplyEmailSuggestion(localPart: string): void {
        this.EmailLocalPart = localPart;
        this.SkippedEmail = false;
        void this.validateAndCheckEmail(localPart);
    }

    public OnPhoneInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.PhoneNumberInput = target?.value ?? '';
        this.PhoneVerified = false;
        this.VerificationCodeSent = false;
        this.PhoneStatusMessage = '';
        this.SkippedPhone = false;
        this.cdr.markForCheck();
    }

    public SendVerificationCode(): void {
        if (!this.IsPhoneValidFormat) return;
        // Owner mobile verification is executed server-side via Twilio challenge-word binding in Agent Channels
        this.VerificationCodeSent = false;
        this.PhoneVerified = false;
        this.PhoneStatusMessage =
            'Server-side SMS verification for your mobile number is configured in Agent Channels after finishing this wizard. No unverified phone number will be persisted.';
        this.cdr.markForCheck();
    }

    public OnVerificationCodeInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.VerificationCodeInput = (target?.value ?? '').replace(/\D/g, '').slice(0, 6);
        this.cdr.markForCheck();
    }

    public ConfirmVerificationCode(): void {
        // Server-side SMS verification only — client-side confirmation is intentionally disabled
        this.PhoneVerified = false;
        this.PhoneStatusMessage = 'SMS verification requires a server-issued challenge via Twilio in Agent Channels.';
        this.cdr.markForCheck();
    }

    public SelectPreset(presetKey: AgentChannelPresetKey): void {
        this.SelectedPresetKey = presetKey;
        this.cdr.markForCheck();
    }

    public GoToStep(stepNumber: number): void {
        if (stepNumber >= 1 && stepNumber <= 4) {
            this.CurrentStep = stepNumber;
            this.ErrorMessage = '';
            this.cdr.markForCheck();
        }
    }

    public NextStep(): void {
        if (this.CurrentStep < 4) {
            this.CurrentStep++;
            this.ErrorMessage = '';
            this.cdr.markForCheck();
        }
    }

    public PreviousStep(): void {
        if (this.CurrentStep > 1) {
            this.CurrentStep--;
            this.ErrorMessage = '';
            this.cdr.markForCheck();
        }
    }

    public SkipCurrentStep(): void {
        if (this.CurrentStep === 2) {
            this.SkippedEmail = true;
            this.EmailStatus = 'idle';
            this.EmailValidationMessage = '';
            this.EmailSuggestions = [];
        } else if (this.CurrentStep === 3) {
            this.SkippedPhone = true;
            this.PhoneVerified = false;
            this.VerificationCodeSent = false;
            this.PhoneStatusMessage = '';
        }
        this.NextStep();
    }

    public OnCancel(): void {
        this.Closed.emit();
    }

    public SaveAndFinish(): void {
        this.ErrorMessage = '';
        if (!this.SelectedAgentID) {
            this.ErrorMessage = 'Select a personal agent before saving.';
            this.cdr.markForCheck();
            return;
        }
        if (!this.SkippedEmail && this.EmailLocalPart.trim()) {
            if (this.EmailStatus === 'checking') {
                this.ErrorMessage = 'Wait for email address availability verification to complete before saving.';
                this.cdr.markForCheck();
                return;
            }
            if (this.EmailStatus !== 'available') {
                this.ErrorMessage = this.EmailValidationMessage || 'Choose an available email address or skip the email step.';
                this.cdr.markForCheck();
                return;
            }
        }
        this.IsSaving = true;
        const finalEmail =
            !this.SkippedEmail && this.EmailStatus === 'available' && this.EmailLocalPart.trim()
                ? `${this.EmailLocalPart.trim().toLowerCase()}@${this.AgentEmailDomain}`
                : null;
        // Never persist an unverified client-supplied phone number onto MJAIAgentEntity.PhoneNumber
        const finalPhone = null;

        this.Completed.emit({
            AgentID: this.SelectedAgentID,
            AgentName: this.AgentDisplayName.trim() || 'My Agent',
            EmailAddress: finalEmail,
            PhoneNumber: finalPhone,
            PhoneVerified: this.PhoneVerified,
            SelectedPresetKey: this.SelectedPresetKey,
        });
        this.IsSaving = false;
        this.cdr.markForCheck();
    }

    private initializeFromInputs(): void {
        this.CurrentStep = 1;
        this.ErrorMessage = '';
        this.SkippedEmail = false;
        this.SkippedPhone = false;
        this.VerificationCodeSent = false;
        this.VerificationCodeInput = '';
        this.PhoneVerified = false;
        this.PhoneStatusMessage = '';
        this.SelectedPresetKey = 'owner-draft-review';

        const initial =
            this.OwnAgents.find((a) => UUIDsEqual(a.ID, this.InitialAgentID)) ??
            this.OwnAgents[0] ??
            null;
        if (initial) {
            this.SelectAgent(initial);
        } else {
            this.SelectedAgentID = '';
            this.AgentDisplayName = '';
            this.EmailLocalPart = '';
            this.EmailStatus = 'idle';
            this.EmailValidationMessage = '';
            this.EmailSuggestions = [];
        }
        this.cdr.markForCheck();
    }

    private async validateAndCheckEmail(rawLocal: string): Promise<void> {
        const seq = ++this.emailCheckCounter;
        const trimmed = rawLocal.trim();
        if (!trimmed) {
            this.EmailStatus = 'idle';
            this.EmailValidationMessage = '';
            this.EmailSuggestions = [];
            this.cdr.markForCheck();
            return;
        }
        const validation = ValidateAgentEmailLocalPart(trimmed);
        if (!validation.Valid || !validation.NormalizedLocalPart) {
            this.EmailStatus = 'invalid';
            this.EmailValidationMessage = validation.Message || 'Enter a valid email local-part.';
            this.EmailSuggestions = this.buildSuggestions(this.AgentDisplayName || 'assistant');
            this.cdr.markForCheck();
            return;
        }
        this.EmailStatus = 'checking';
        this.EmailValidationMessage = 'Checking availability...';
        this.EmailSuggestions = [];
        this.cdr.markForCheck();

        const candidateAddress = `${validation.NormalizedLocalPart}@${this.AgentEmailDomain}`.toLowerCase();
        const availability = await this.checkAddressAvailableNonEnumerating(candidateAddress);
        if (seq !== this.emailCheckCounter) return;

        if (availability === 'available') {
            this.EmailStatus = 'available';
            this.EmailValidationMessage = `${candidateAddress} is available.`;
            this.EmailSuggestions = [];
        } else if (availability === 'unavailable') {
            // Non-enumerating message: never reveals who owns an unavailable address
            this.EmailStatus = 'unavailable';
            this.EmailValidationMessage = `${candidateAddress} is unavailable. Try one of the alternatives below.`;
            this.EmailSuggestions = this.buildSuggestions(validation.NormalizedLocalPart);
        } else {
            this.EmailStatus = 'invalid';
            this.EmailValidationMessage = 'Unable to verify address availability right now. Please retry or skip this step.';
            this.EmailSuggestions = [];
        }
        this.cdr.markForCheck();
    }

    private async checkAddressAvailableNonEnumerating(
        fullAddress: string,
    ): Promise<'available' | 'unavailable' | 'error'> {
        try {
            const provider = this.Provider ?? Metadata.Provider;
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Agents',
                    Fields: ['ID'],
                    ExtraFilter: `LOWER(EmailAddress) = '${EscapeSQLString(fullAddress.toLowerCase())}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
            );
            if (!res.Success) return 'error';
            const hit = res.Results?.[0];
            if (!hit) return 'available';
            return UUIDsEqual(hit.ID, this.SelectedAgentID) ? 'available' : 'unavailable';
        } catch {
            return 'error';
        }
    }

    private buildSuggestions(seed: string): string[] {
        const clean = seed
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '.')
            .replace(/^\.+|\.+$/g, '')
            .slice(0, 20) || 'assistant';
        const candidates = [`${clean}.desk`, `${clean}.inbox`, `${clean}.team`];
        return candidates
            .filter((c) => ValidateAgentEmailLocalPart(c).Valid)
            .slice(0, MAX_EMAIL_SUGGESTIONS);
    }
}
