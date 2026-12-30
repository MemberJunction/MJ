import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BaseEntity, IMetadataProvider, IRunViewProvider, RunView, UserInfo } from '@memberjunction/core';
import { MJGlobal, MJEventType } from '@memberjunction/global';
import {
    MJAIAgentUserPolicyEntity,
    MJAIAgentUserPolicyEntity_IAgentUserActionPolicyRule,
    MJAIAgentUserPolicyEntity_IAgentUserEntityAccessRule,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '../AgentUserPolicyEngine';

interface MockPolicyShape {
    ID: string;
    AgentID: string;
    UserID: string;
    DisplayNameOverride: string | null;
    PreferredPersonaID: string | null;
    Status: MJAIAgentUserPolicyEntity['Status'];
    OnboardingStatus: MJAIAgentUserPolicyEntity['OnboardingStatus'];
    CoordinationMode: MJAIAgentUserPolicyEntity['CoordinationMode'];
    DefaultDataAccessMode: MJAIAgentUserPolicyEntity['DefaultDataAccessMode'];
    EmailChannelMode: MJAIAgentUserPolicyEntity['EmailChannelMode'];
    CalendarChannelMode: MJAIAgentUserPolicyEntity['CalendarChannelMode'];
    PhoneChannelMode: MJAIAgentUserPolicyEntity['PhoneChannelMode'];
    MessagingChannelMode: MJAIAgentUserPolicyEntity['MessagingChannelMode'];
    AllowInterAgentCoordination: boolean;
    RequireApprovalForExternalComms: boolean;
    RequireApprovalForFinancials: boolean;
    RequireApprovalForDestructiveActions: boolean;
    AutoApproveAmountThreshold: number | null;
    EntityAccessRules: string | null;
    EntityAccessRulesObject: MJAIAgentUserPolicyEntity_IAgentUserEntityAccessRule[] | null;
    ActionPolicyRules: string | null;
    ActionPolicyRulesObject: MJAIAgentUserPolicyEntity_IAgentUserActionPolicyRule[] | null;
    InstructionsOverride: string | null;
}

function buildPolicy(overrides: Partial<MockPolicyShape> = {}): MJAIAgentUserPolicyEntity {
    const base: MockPolicyShape = {
        ID: 'policy-1',
        AgentID: 'agent-cos',
        UserID: 'user-alice-1',
        DisplayNameOverride: 'Maya',
        PreferredPersonaID: null,
        Status: 'Active',
        OnboardingStatus: 'Completed',
        CoordinationMode: 'Coordinator',
        DefaultDataAccessMode: 'UserCeiling',
        EmailChannelMode: 'DraftOnly',
        CalendarChannelMode: 'ProposeWithApproval',
        PhoneChannelMode: 'OutboundWithApproval',
        MessagingChannelMode: 'Enabled',
        AllowInterAgentCoordination: true,
        RequireApprovalForExternalComms: true,
        RequireApprovalForFinancials: true,
        RequireApprovalForDestructiveActions: true,
        AutoApproveAmountThreshold: 250,
        EntityAccessRules: null,
        EntityAccessRulesObject: null,
        ActionPolicyRules: null,
        ActionPolicyRulesObject: null,
        InstructionsOverride: 'Keep executive briefings concise and bulleted.',
        ...overrides,
    };
    return base as unknown as MJAIAgentUserPolicyEntity;
}

const aliceUser = {
    ID: 'user-alice-1',
    Name: 'Alice Executive',
    Email: 'alice@example.com',
    IsActive: true,
} as UserInfo;

describe('AgentUserPolicyEngine', () => {
    const engine = AgentUserPolicyEngine.Instance;

    beforeEach(() => {
        engine.ClearCache();
    });

    describe('Entity Access Evaluation — Ceiling, CRUD, RLS, FLS, Time Windows', () => {
        it('enforces the user permission ceiling even when the agent policy rule says ReadWrite', () => {
            const policy = buildPolicy({
                EntityAccessRulesObject: [
                    {
                        entityPattern: 'MJ_BizApps_Accounting:*',
                        access: 'ReadWrite',
                    },
                ],
            });

            const result = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Accounting: Journal Entries',
                operation: 'Create',
                contextUser: aliceUser,
                policy,
                userPermissionCeiling: {
                    canRead: true,
                    canCreate: false,
                    canUpdate: false,
                    canDelete: false,
                },
            });

            expect(result.verdict).toBe('Deny');
            expect(result.reason).toContain('cannot exceed the user\'s permission ceiling');
        });

        it('enforces DefaultDataAccessMode ReadOnly and AllowListOnly when no explicit rule matches', () => {
            const readOnlyPolicy = buildPolicy({ DefaultDataAccessMode: 'ReadOnly' });
            expect(
                engine.EvaluateEntityAccess({
                    entityName: 'MJ_BizApps_Tasks: Tasks',
                    operation: 'Read',
                    contextUser: aliceUser,
                    policy: readOnlyPolicy,
                }).verdict
            ).toBe('Allow');
            expect(
                engine.EvaluateEntityAccess({
                    entityName: 'MJ_BizApps_Tasks: Tasks',
                    operation: 'Update',
                    contextUser: aliceUser,
                    policy: readOnlyPolicy,
                }).verdict
            ).toBe('Deny');

            const allowListPolicy = buildPolicy({
                DefaultDataAccessMode: 'AllowListOnly',
                EntityAccessRulesObject: [{ entityPattern: 'MJ_BizApps_Tasks:*', access: 'ReadWrite' }],
            });
            expect(
                engine.EvaluateEntityAccess({
                    entityName: 'MJ_BizApps_Issues: Issues',
                    operation: 'Read',
                    contextUser: aliceUser,
                    policy: allowListPolicy,
                }).verdict
            ).toBe('Deny');
        });

        it('validates and interpolates RLS whereClause and evaluates recordConditionExpression', () => {
            const policy = buildPolicy({
                EntityAccessRulesObject: [
                    {
                        entityPattern: 'MJ_BizApps_Sales: Deals',
                        access: 'ReadWrite',
                        rlsNarrowing: {
                            whereClause: 'OwnerUserID = {{UserID}} AND Stage <> \'Archived\'',
                            recordConditionExpression: 'record.Amount <= 50000 && record.OwnerUserID === user.ID',
                        },
                    },
                ],
            });

            const allowed = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Sales: Deals',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                record: { Amount: 25000, OwnerUserID: 'user-alice-1' },
            });
            expect(allowed.verdict).toBe('Allow');
            expect(allowed.combinedRlsWhereClause).toBe("(OwnerUserID = 'user-alice-1' AND Stage <> 'Archived')");

            const deniedByRecord = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Sales: Deals',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                record: { Amount: 120000, OwnerUserID: 'user-alice-1' },
            });
            expect(deniedByRecord.verdict).toBe('Deny');
            expect(deniedByRecord.reason).toContain('recordConditionExpression');
        });

        it('rejects unsafe SQL injection in RLS whereClause via SQLExpressionValidator', () => {
            const policy = buildPolicy({
                EntityAccessRulesObject: [
                    {
                        entityPattern: '*',
                        access: 'ReadOnly',
                        rlsNarrowing: {
                            whereClause: '1=1; DROP TABLE __mj.User --',
                        },
                    },
                ],
            });

            const result = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Tasks: Tasks',
                operation: 'Read',
                contextUser: aliceUser,
                policy,
            });
            expect(result.verdict).toBe('Deny');
            expect(result.reason).toContain('SQLExpressionValidator');
        });

        it('enforces FLS deniedFields, readOnlyFields, requireApprovalFields, and MaskRecordFields', () => {
            const policy = buildPolicy({
                EntityAccessRulesObject: [
                    {
                        entityPattern: 'MJ_BizApps_Common: People',
                        access: 'ReadWrite',
                        flsNarrowing: {
                            deniedFields: ['*SSN*', 'TaxID'],
                            readOnlyFields: ['LinkedUserID'],
                            requireApprovalFields: ['Email', 'PrimaryPhone'],
                        },
                    },
                ],
            });

            const deniedMutation = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Common: People',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                mutatedFields: ['FirstName', 'LinkedUserID'],
            });
            expect(deniedMutation.verdict).toBe('Deny');
            expect(deniedMutation.reason).toContain('LinkedUserID');

            const approvalMutation = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Common: People',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                mutatedFields: ['FirstName', 'Email'],
            });
            expect(approvalMutation.verdict).toBe('RequireApproval');

            const masked = engine.MaskRecordFields(
                {
                    ID: 'p-1',
                    FirstName: 'Alice',
                    EncryptedSSN: '123-45-6789',
                    TaxID: '99-999999',
                },
                approvalMutation.deniedFieldPatterns
            );
            expect(masked).toEqual({ ID: 'p-1', FirstName: 'Alice' });
        });

        it('evaluates timeWindows and outsideWindowBehavior (ReadOnly, DeferUntilNextWindow)', () => {
            const policy = buildPolicy({
                EntityAccessRulesObject: [
                    {
                        entityPattern: 'MJ_BizApps_Tasks: Tasks',
                        access: 'ReadWrite',
                        timeWindows: [
                            {
                                daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
                                startTime: '08:00',
                                endTime: '18:00',
                                timezone: 'UTC',
                                outsideWindowBehavior: 'DeferUntilNextWindow',
                            },
                        ],
                    },
                ],
            });

            // Saturday 2026-10-17T12:00:00Z is outside Mon-Fri 08:00-18:00
            const saturdayNoon = new Date('2026-10-17T12:00:00Z');
            const outOfWindow = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Tasks: Tasks',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                now: saturdayNoon,
            });
            expect(outOfWindow.verdict).toBe('DeferUntilNextWindow');
            expect(outOfWindow.nextWindowStartISO).toBe('2026-10-19T08:00:00.000Z'); // Monday 08:00 UTC

            // Monday 2026-10-19T10:00:00Z is inside window
            const mondayMorning = new Date('2026-10-19T10:00:00Z');
            const inWindow = engine.EvaluateEntityAccess({
                entityName: 'MJ_BizApps_Tasks: Tasks',
                operation: 'Update',
                contextUser: aliceUser,
                policy,
                now: mondayMorning,
            });
            expect(inWindow.verdict).toBe('Allow');
        });
    });

    describe('Action Policy Evaluation — Guardrails, Conditions & Time Windows', () => {
        it('requires approval for external communications and financial thresholds', () => {
            const policy = buildPolicy({
                RequireApprovalForExternalComms: true,
                RequireApprovalForFinancials: false,
                AutoApproveAmountThreshold: 250,
            });

            const externalComms = engine.EvaluateActionExecution({
                actionName: 'Send Single Message',
                params: { IsExternal: true, Recipient: 'vendor@external.com' },
                contextUser: aliceUser,
                policy,
            });
            expect(externalComms.verdict).toBe('RequireApproval');

            const lowAmount = engine.EvaluateActionExecution({
                actionName: 'Approve Expense',
                params: { Amount: 120 },
                contextUser: aliceUser,
                policy,
            });
            expect(lowAmount.verdict).toBe('Allow');

            const highAmount = engine.EvaluateActionExecution({
                actionName: 'Approve Expense',
                params: { Amount: 650 },
                contextUser: aliceUser,
                policy,
            });
            expect(highAmount.verdict).toBe('RequireApproval');
            expect(highAmount.reason).toContain('AutoApproveAmountThreshold');
        });

        it('evaluates ActionPolicyRules with conditionExpression and timeWindows', () => {
            const policy = buildPolicy({
                RequireApprovalForExternalComms: false,
                ActionPolicyRulesObject: [
                    {
                        actionPattern: '*Outbound Call*',
                        policy: 'Allow',
                        timeWindows: [
                            {
                                daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
                                startTime: '09:00',
                                endTime: '17:00',
                                timezone: 'UTC',
                                outsideWindowBehavior: 'RequireApproval',
                            },
                        ],
                    },
                    {
                        actionPattern: '*Nudge*',
                        policy: 'Deny',
                        conditionExpression: 'params.Urgency === "Low"',
                    },
                ],
            });

            const weekendCall = engine.EvaluateActionExecution({
                actionName: 'Prepare Outbound Call Brief',
                params: {},
                contextUser: aliceUser,
                policy,
                now: new Date('2026-10-17T14:00:00Z'), // Saturday
            });
            expect(weekendCall.verdict).toBe('RequireApproval');

            const lowUrgencyNudge = engine.EvaluateActionExecution({
                actionName: 'Send Owner Nudge',
                params: { Urgency: 'Low' },
                contextUser: aliceUser,
                policy,
            });
            expect(lowUrgencyNudge.verdict).toBe('Deny');

            const highUrgencyNudge = engine.EvaluateActionExecution({
                actionName: 'Send Owner Nudge',
                params: { Urgency: 'High' },
                contextUser: aliceUser,
                policy,
            });
            expect(highUrgencyNudge.verdict).toBe('Allow');
        });

        it('formats BuildPromptPolicyContextBlock with onboarding status, CalendarChannelMode, and standing instructions', () => {
            const policy = buildPolicy();
            const block = engine.BuildPromptPolicyContextBlock(policy, aliceUser);
            expect(block).toContain('Maya');
            expect(block).toContain('Coordinator');
            expect(block).toContain('Calendar=`ProposeWithApproval`');
            expect(block).toContain('Keep executive briefings concise and bulleted.');
        });

        it('evaluates CalendarChannelMode and EmailChannelMode verdicts accurately', () => {
            const proposePolicy = buildPolicy({ CalendarChannelMode: 'ProposeWithApproval', EmailChannelMode: 'DraftOnly' });
            expect(engine.EvaluateCalendarOperation(proposePolicy, false).verdict).toBe('Allow');
            expect(engine.EvaluateCalendarOperation(proposePolicy, true).verdict).toBe('RequireApproval');
            expect(engine.EvaluateEmailOperation(proposePolicy, 'Read').verdict).toBe('Allow');
            expect(engine.EvaluateEmailOperation(proposePolicy, 'Draft').verdict).toBe('Allow');
            expect(engine.EvaluateEmailOperation(proposePolicy, 'Send').verdict).toBe('Deny');

            const readOnlyCal = buildPolicy({ CalendarChannelMode: 'ReadOnly' });
            expect(engine.EvaluateCalendarOperation(readOnlyCal, false).verdict).toBe('Allow');
            expect(engine.EvaluateCalendarOperation(readOnlyCal, true).verdict).toBe('Deny');

            const autonomousCal = buildPolicy({ CalendarChannelMode: 'Autonomous', EmailChannelMode: 'SendAsUser' });
            expect(engine.EvaluateCalendarOperation(autonomousCal, true).verdict).toBe('Allow');
            expect(engine.EvaluateEmailOperation(autonomousCal, 'Send').verdict).toBe('RequireApproval');
        });

        it('evaluates PhoneChannelMode verdicts and disables phone calls when PhoneChannelMode is Disabled', () => {
            const disabledPhone = buildPolicy({ PhoneChannelMode: 'Disabled' });
            expect(engine.EvaluatePhoneOperation(disabledPhone, 'Inbound').verdict).toBe('Deny');
            expect(engine.EvaluatePhoneOperation(disabledPhone, 'Outbound').verdict).toBe('Deny');

            const inboundOnly = buildPolicy({ PhoneChannelMode: 'InboundOnly' });
            expect(engine.EvaluatePhoneOperation(inboundOnly, 'Inbound').verdict).toBe('Allow');
            expect(engine.EvaluatePhoneOperation(inboundOnly, 'Outbound').verdict).toBe('Deny');

            const outboundApproval = buildPolicy({ PhoneChannelMode: 'OutboundWithApproval' });
            expect(engine.EvaluatePhoneOperation(outboundApproval, 'Inbound').verdict).toBe('Allow');
            expect(engine.EvaluatePhoneOperation(outboundApproval, 'Outbound').verdict).toBe('RequireApproval');

            const outboundAutoApproval = buildPolicy({ PhoneChannelMode: 'OutboundAutonomous', RequireApprovalForExternalComms: true });
            expect(engine.EvaluatePhoneOperation(outboundAutoApproval, 'Outbound').verdict).toBe('RequireApproval');

            const outboundAuto = buildPolicy({ PhoneChannelMode: 'OutboundAutonomous', RequireApprovalForExternalComms: false });
            expect(engine.EvaluatePhoneOperation(outboundAuto, 'Outbound').verdict).toBe('Allow');
        });
    });
});

describe('AgentUserPolicyEngine — the cache follows entity saves', () => {
    const POLICY_ENTITY = 'MJ: AI Agent User Policies';

    /** A saved policy as the entity layer announces it: the entity instance plus its EntityInfo name. */
    function asSavedEntity(policy: MJAIAgentUserPolicyEntity): BaseEntity {
        return Object.assign(policy, { EntityInfo: { Name: POLICY_ENTITY } }) as unknown as BaseEntity;
    }

    function raise(type: 'save' | 'delete' | 'remote-invalidate', baseEntity: BaseEntity | null, entityName?: string): void {
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: {},
            args: { type, baseEntity, entityName, payload: null },
        });
    }

    beforeEach(() => {
        AgentUserPolicyEngine.Instance.ClearCache();
        AgentUserPolicyEngine.Instance.SetCachedPolicy(buildPolicy({ EmailChannelMode: 'DraftOnly' }));
    });

    it('a save of the same (agent, user) policy replaces the cached copy, so a Governance-tab edit reaches the agent without a restart', () => {
        raise('save', asSavedEntity(buildPolicy({ EmailChannelMode: 'SendAsUser' })));
        expect(AgentUserPolicyEngine.Instance.GetCachedPolicy('agent-cos', 'user-alice-1')?.EmailChannelMode).toBe('SendAsUser');
    });

    it('a delete evicts the cached policy', () => {
        raise('delete', asSavedEntity(buildPolicy()));
        expect(AgentUserPolicyEngine.Instance.GetCachedPolicy('agent-cos', 'user-alice-1')).toBeNull();
    });

    it('a remote invalidation for the policy entity clears the cache, since another server saved the row', () => {
        raise('remote-invalidate', null, POLICY_ENTITY);
        expect(AgentUserPolicyEngine.Instance.GetCachedPolicy('agent-cos', 'user-alice-1')).toBeNull();
    });

    it('events for other entities leave the cache alone', () => {
        const other = Object.assign({ ID: 'x' }, { EntityInfo: { Name: 'MJ: Conversations' } }) as unknown as BaseEntity;
        raise('save', other);
        raise('remote-invalidate', null, 'MJ: AI Agent Requests');
        expect(AgentUserPolicyEngine.Instance.GetCachedPolicy('agent-cos', 'user-alice-1')?.EmailChannelMode).toBe('DraftOnly');
    });
});

describe('AgentUserPolicyEngine — ResolvePolicyForAgentAndUser & DetectAgentPolicyWidening', () => {
    const engine = AgentUserPolicyEngine.Instance;

    beforeEach(() => {
        engine.ClearCache();
        vi.restoreAllMocks();
    });

    it('distinguishes found, none, and error in ResolvePolicyForAgentAndUser', async () => {
        const policy = buildPolicy();
        const runViewFn = vi
            .fn()
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            })
            .mockResolvedValueOnce({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: 'DB connection lost',
                UserViewRunID: '',
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [policy],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as Partial<RunView> as RunView);

        const provider = {} as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        const noneRes = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, { provider });
        expect(noneRes).toEqual({ status: 'none', policy: null });
        expect(runViewFn).toHaveBeenCalledTimes(1);

        // Cached 'none' result avoids a second RunView query until forceRefresh is requested
        const cachedNoneRes = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, { provider });
        expect(cachedNoneRes).toEqual({ status: 'none', policy: null });
        expect(runViewFn).toHaveBeenCalledTimes(1);

        const errRes = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
            provider,
            forceRefresh: true,
        });
        expect(errRes.status).toBe('error');
        if (errRes.status === 'error') {
            expect(errRes.errorMessage).toContain('DB connection lost');
        }

        const foundRes = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
            provider,
            forceRefresh: true,
        });
        expect(foundRes).toEqual({ status: 'found', policy });
    });

    it('blocks agent-initiated policy widening across all privilege axes while allowing tightening and display updates', () => {
        const baseline = engine.SnapshotPolicy(
            buildPolicy({
                Status: 'Paused',
                CoordinationMode: 'Coordinator',
                DefaultDataAccessMode: 'ReadOnly',
                EmailChannelMode: 'DraftOnly',
                CalendarChannelMode: 'ProposeWithApproval',
                PhoneChannelMode: 'Disabled',
                MessagingChannelMode: 'DraftOnly',
                AllowInterAgentCoordination: false,
                RequireApprovalForExternalComms: true,
                RequireApprovalForFinancials: true,
                RequireApprovalForDestructiveActions: true,
                AutoApproveAmountThreshold: 250,
            })
        );

        // Tightening + non-security fields are permitted
        const tightened = buildPolicy({
            Status: 'Paused',
            CoordinationMode: 'Observer',
            DefaultDataAccessMode: 'AllowListOnly',
            EmailChannelMode: 'Disabled',
            CalendarChannelMode: 'ReadOnly',
            PhoneChannelMode: 'Disabled',
            MessagingChannelMode: 'Disabled',
            AllowInterAgentCoordination: false,
            RequireApprovalForExternalComms: true,
            RequireApprovalForFinancials: true,
            RequireApprovalForDestructiveActions: true,
            AutoApproveAmountThreshold: 100,
            DisplayNameOverride: 'Maya v2',
            InstructionsOverride: 'Tighter instructions',
        });
        expect(engine.DetectAgentPolicyWidening(baseline, tightened)).toEqual([]);

        // Unpausing itself is blocked
        expect(
            engine.DetectAgentPolicyWidening(baseline, buildPolicy({ Status: 'Active' })).join('; ')
        ).toMatch(/Status/);

        // Widening DefaultDataAccessMode is blocked
        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(buildPolicy({ DefaultDataAccessMode: 'ReadOnly' })),
                    buildPolicy({ DefaultDataAccessMode: 'UserCeiling' })
                )
                .join('; ')
        ).toMatch(/DefaultDataAccessMode/);

        // Widening EmailChannelMode or disabling RequireApprovalForFinancials or raising AutoApproveAmountThreshold is blocked
        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(buildPolicy({ EmailChannelMode: 'DraftOnly' })),
                    buildPolicy({ EmailChannelMode: 'SendAsUser' })
                )
                .join('; ')
        ).toMatch(/EmailChannelMode/);

        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(buildPolicy({ RequireApprovalForFinancials: true })),
                    buildPolicy({ RequireApprovalForFinancials: false })
                )
                .join('; ')
        ).toMatch(/RequireApprovalForFinancials/);

        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(buildPolicy({ AutoApproveAmountThreshold: 250 })),
                    buildPolicy({ AutoApproveAmountThreshold: 1000 })
                )
                .join('; ')
        ).toMatch(/AutoApproveAmountThreshold/);

        // Widening EntityAccessRules or dropping Deny ActionPolicyRules from an agent call is blocked
        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(
                        buildPolicy({
                            DefaultDataAccessMode: 'AllowListOnly',
                            EntityAccessRulesObject: [{ entityPattern: 'Tasks', access: 'ReadOnly' }],
                        })
                    ),
                    buildPolicy({
                        DefaultDataAccessMode: 'AllowListOnly',
                        EntityAccessRulesObject: [{ entityPattern: 'Tasks', access: 'ReadWrite' }],
                    })
                )
                .join('; ')
        ).toMatch(/Tasks/);

        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(
                        buildPolicy({
                            ActionPolicyRulesObject: [{ actionPattern: '*Delete*', policy: 'Deny' }],
                        })
                    ),
                    buildPolicy({ ActionPolicyRulesObject: [] })
                )
                .join('; ')
        ).toMatch(/Delete/);

        // Adding a new non-Deny rule under ReadOnly baseline is blocked (prevents lifting ReadOnly default via {entityPattern: '*', access: 'ReadWrite'})
        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(
                        buildPolicy({
                            DefaultDataAccessMode: 'ReadOnly',
                            EntityAccessRulesObject: [],
                        })
                    ),
                    buildPolicy({
                        DefaultDataAccessMode: 'ReadOnly',
                        EntityAccessRulesObject: [{ entityPattern: '*', access: 'ReadWrite' }],
                    })
                )
                .join('; ')
        ).toMatch(/Cannot add non-Deny EntityAccessRule '\*' while DefaultDataAccessMode is ReadOnly/);

        // Adding a new rule under UserCeiling that is broader than an overlapping baseline rule is blocked
        expect(
            engine
                .DetectAgentPolicyWidening(
                    engine.SnapshotPolicy(
                        buildPolicy({
                            DefaultDataAccessMode: 'UserCeiling',
                            EntityAccessRulesObject: [{ entityPattern: 'Finance*', access: 'ReadOnly' }],
                        })
                    ),
                    buildPolicy({
                        DefaultDataAccessMode: 'UserCeiling',
                        EntityAccessRulesObject: [
                            { entityPattern: 'Finance*', access: 'ReadOnly' },
                            { entityPattern: 'Finance: Invoices', access: 'ReadWrite' },
                        ],
                    })
                )
                .join('; ')
        ).toMatch(/broader than existing rule/);
    });

    it('isolates cached policies across distinct provider instances while preserving default cache fallback', () => {
        const providerA = {} as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {} as Partial<IMetadataProvider> as IMetadataProvider;
        const policyA = buildPolicy({ ID: 'pol-provider-a', EmailChannelMode: 'Disabled' });
        const policyB = buildPolicy({ ID: 'pol-provider-b', EmailChannelMode: 'DraftOnly' });

        engine.SetCachedPolicy(policyA, providerA);
        engine.SetCachedPolicy(policyB, providerB);

        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerA)?.ID).toBe('pol-provider-a');
        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerB)?.ID).toBe('pol-provider-b');

        engine.ClearCache('agent-cos', 'user-alice-1', providerA);
        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerA)).toBeNull();
        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerB)?.ID).toBe('pol-provider-b');

        // Saving a policy evicts stale provider-scoped entries across all providers
        const savedPolicy = buildPolicy({ ID: 'pol-saved-fresh', EmailChannelMode: 'Disabled' });
        engine.SetCachedPolicy(savedPolicy);
        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerB)?.ID).toBe('pol-saved-fresh');
    });

    it('never retains per-request provider entries in defaultPolicyCache and supports WeakMap scoping without arbitrary caps', async () => {
        const runViewFn = vi.fn().mockResolvedValue({
            Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1,
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as Partial<RunView> as RunView);

        // MJServer builds one provider per request; each one lives in a WeakMap keyed by provider identity,
        // so defaultPolicyCache stays at 0 and all concurrent live providers remain cached without eviction.
        const liveProviders: IMetadataProvider[] = [];
        for (let i = 0; i < 2_500; i++) {
            const perRequestProvider = {} as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
            liveProviders.push(perRequestProvider);
            await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
                provider: perRequestProvider,
            });
        }
        expect(engine.DefaultCachedPolicySlotCount).toBe(0);

        // Repeat lookup on provider #0 still hits its WeakMap slot (not arbitrarily evicted by provider #2499)
        await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
            provider: liveProviders[0],
        });
        expect(runViewFn).toHaveBeenCalledTimes(2_500);

        // Clearing the pair invalidates every still-live provider's slot via generation stamp
        engine.ClearCache('agent-cos', 'user-alice-1');
        await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
            provider: liveProviders[0],
        });
        expect(runViewFn).toHaveBeenCalledTimes(2_501);
    });

    it('clears one (agent, user) pair across providers without touching other pairs', () => {
        const providerA = {} as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {} as Partial<IMetadataProvider> as IMetadataProvider;
        engine.SetCachedPolicy(buildPolicy({ ID: 'alice-a' }), providerA);
        engine.SetCachedPolicy(buildPolicy({ ID: 'alice-b' }), providerB);
        engine.SetCachedPolicy(buildPolicy({ ID: 'bob-a', UserID: 'user-bob-2' }), providerA);

        engine.ClearCache('agent-cos', 'user-alice-1');

        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerA)).toBeNull();
        expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerB)).toBeNull();
        expect(engine.GetCachedPolicy('agent-cos', 'user-bob-2', providerA)?.ID).toBe('bob-a');
    });

    it('never leaks a cached "none" across providers and expires negative cache entries after TTL', async () => {
        const policyOnProviderB = buildPolicy({ ID: 'pol-b-only', DefaultDataAccessMode: 'ReadOnly' });
        const runViewFn = vi
            .fn()
            .mockResolvedValueOnce({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1 })
            .mockResolvedValueOnce({
                Success: true,
                Results: [policyOnProviderB],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [policyOnProviderB],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as Partial<RunView> as RunView);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(runViewFn);

        // 1. Default provider caches 'none' (null)
        const defaultNone = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser);
        expect(defaultNone).toEqual({ status: 'none', policy: null });
        expect(runViewFn).toHaveBeenCalledTimes(1);

        // 2. Custom providerB MUST NOT fall back to the default provider's cached 'none'; it queries providerB and finds policyOnProviderB
        const providerB = {} as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const bFound = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, {
            provider: providerB,
        });
        expect(bFound).toEqual({ status: 'found', policy: policyOnProviderB });
        expect(runViewFn).toHaveBeenCalledTimes(2);

        // 3. After TTL expires, the default provider's negative cache entry expires and re-queries RunView
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
        try {
            const refreshedAfterTtl = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser);
            expect(refreshedAfterTtl).toEqual({ status: 'found', policy: policyOnProviderB });
            expect(runViewFn).toHaveBeenCalledTimes(3);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('does not overwrite a newly saved strict policy in defaultPolicyCache when an in-flight pre-save RunView resolves later', async () => {
        const permissivePolicy = buildPolicy({ ID: 'pol-permissive', DefaultDataAccessMode: 'UserCeiling' });
        const strictPolicy = buildPolicy({ ID: 'pol-strict', DefaultDataAccessMode: 'AllowListOnly' });
        (strictPolicy as unknown as { EntityInfo: { Name: string } }).EntityInfo = { Name: 'MJ: AI Agent User Policies' };

        let resolveInflight!: (res: { Success: boolean; Results: MJAIAgentUserPolicyEntity[]; RowCount: number; TotalRowCount: number; ExecutionTime: number }) => void;
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveInflight = resolve;
                }) as ReturnType<RunView['RunView']>,
        );

        try {
            // 1. Start default-provider lookup while DB still had permissive policy
            const inflightPromise = engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser);

            // 2. While lookup is in flight, a strict policy save event arrives
            engine.HandleEntityEvent({
                event: MJEventType.ComponentEvent,
                eventCode: BaseEntity.BaseEventCode,
                component: null,
                args: { type: 'save', baseEntity: strictPolicy },
            });
            expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1')?.ID).toBe('pol-strict');

            // 3. Stale pre-save RunView resolves with the permissive snapshot
            resolveInflight({
                Success: true,
                Results: [permissivePolicy],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            });
            await inflightPromise;

            // 4. Cache MUST still hold the strict policy, never overwritten by the stale pre-save snapshot
            expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1')?.ID).toBe('pol-strict');
        } finally {
            runViewSpy.mockRestore();
        }
    });

    it('does not poison provider or default caches when ClearCache() or remote-invalidate runs during an in-flight RunView', async () => {
        const stalePolicy = buildPolicy({ ID: 'pol-stale', DefaultDataAccessMode: 'UserCeiling' });
        const freshStrictPolicy = buildPolicy({ ID: 'pol-fresh-strict', DefaultDataAccessMode: 'ReadOnly' });
        const providerA = {} as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        let resolveProviderInflight!: (res: { Success: boolean; Results: MJAIAgentUserPolicyEntity[]; RowCount: number; TotalRowCount: number; ExecutionTime: number }) => void;
        const providerRunViewFn = vi
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveProviderInflight = resolve;
                    }),
            )
            .mockResolvedValueOnce({
                Success: true,
                Results: [freshStrictPolicy],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            });
        const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: providerRunViewFn,
        } as Partial<RunView> as RunView);

        try {
            // 1. Start provider-scoped lookup
            const inflight = engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, { provider: providerA });

            // 2. Remote invalidation clears all caches while query is in flight
            engine.HandleEntityEvent({
                event: MJEventType.ComponentEvent,
                eventCode: BaseEntity.BaseEventCode,
                component: null,
                args: { type: 'remote-invalidate', entityName: 'MJ: AI Agent User Policies' },
            });

            // 3. Stale query finishes with pre-invalidation snapshot (or negative-cache none)
            resolveProviderInflight({
                Success: true,
                Results: [stalePolicy],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            });
            await inflight;

            // 4. Provider cache MUST NOT contain the stale pre-invalidation snapshot; next lookup re-queries freshStrictPolicy
            expect(engine.GetCachedPolicy('agent-cos', 'user-alice-1', providerA)).toBeNull();
            const nextLookup = await engine.ResolvePolicyForAgentAndUser('agent-cos', 'user-alice-1', aliceUser, { provider: providerA });
            expect(nextLookup).toEqual({ status: 'found', policy: freshStrictPolicy });
            expect(providerRunViewFn).toHaveBeenCalledTimes(2);
        } finally {
            fromProviderSpy.mockRestore();
        }
    });
});
