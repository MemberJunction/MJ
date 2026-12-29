import { ResolveHumanReviewAuthority } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { PayloadAtStartOf, ParseStepConfiguration, WaitingStepOutputTaint, type PendingWaitingSignal } from './waiting-steps';

/**
 * Both immediate completion and buffered delivery pass through this gate. The only value saved
 * by the guarded claim procedure is its computed taint, never an approval bit from the signal.
 */
export async function SignalOutputTaint(
    task: Pick<MJTaskEntity, 'ID' | 'ParentID' | 'UserID' | 'StepType' | 'AgentRunID'>,
    config: ReturnType<typeof ParseStepConfiguration>,
    signal: PendingWaitingSignal,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<boolean> {
    if (task.StepType !== 'Human' || !config.human?.provider) return WaitingStepOutputTaint(config, signal.payload);
    if (signal.status !== 'Complete' || !signal.completedByUserID || !signal.payload || !task.UserID || !task.ParentID) {
        return WaitingStepOutputTaint(config, signal.payload);
    }
    try {
        const authority = ResolveHumanReviewAuthority(config.human.provider);
        if (!authority) return WaitingStepOutputTaint(config, signal.payload);
        const verified = await authority.VerifyDecision({
            StepID: task.ID, ParentTaskID: task.ParentID, AgentRunID: task.AgentRunID,
            AssignedUserID: task.UserID, CompletedByUserID: signal.completedByUserID,
            Payload: signal.payload, Input: PayloadAtStartOf(config) ?? {}, Provider: provider, ContextUser: contextUser,
        });
        return verified !== true;
    } catch {
        return true;
    }
}
