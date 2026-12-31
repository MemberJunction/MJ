import { EvaluateRecipientPolicy, GetMessageSendPolicy, type MessageSendReservation } from './MessageSendPolicy';
import { ActionResultSimple, RunActionParams } from "@memberjunction/actions-base";
import { BaseAction } from "@memberjunction/actions";
import { UNTRUSTED_SENDER_ACTION_BLOCKED } from "@memberjunction/ai-core-plus";
import { LogWarning, Metadata } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { CommunicationEngine } from "@memberjunction/communication-engine";
import { Message } from "@memberjunction/communication-types";

function isUntrustedExternalSenderContext(context: unknown): boolean {
    if (!context || typeof context !== 'object') {
        return false;
    }
    const rec = context as Record<string, unknown>;
    return rec['UntrustedExternalSender'] === true || rec['SenderTrustLevel'] === 'untrusted_external';
}

/**
 * This class provides a simple wrapper of the most basic feature in the MJ Communication Framework, sending a single message. 
 * This class takes in a set of parameters and uses the MJ Communication Framework to send a single message to a single recipient.
 * 
 * Params:
 *  * Subject: The subject of the message.
 *  * Body: The body of the message.
 *  * HTMLBody: Optional HTML body of the message.
 *  * To: The recipient of the message.
 *  * From: The sender of the message.
 *  * Provider: The name of the Communication Provider to use to send the message.
 *  * MessageType: The name of the Message Type (within the provider) to use to send the message.
 */
@RegisterClass(BaseAction, "__SendSingleMessage")
export class SendSingleMessageAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        // Refuse outbound sends during turns originating from an unverified external sender.
        if (isUntrustedExternalSenderContext(params.Context)) {
            return {
                Success: false,
                ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                Message:
                    'Send Single Message refused: turns originating from an unverified external sender cannot trigger outbound messages without explicit owner approval.',
            };
        }

        // Extract all parameters first
        const subject = params.Params.find(p => p.Name.trim().toLowerCase() === 'subject');
        const body = params.Params.find(p => p.Name.trim().toLowerCase() === 'body');
        const htmlBody = params.Params.find(p => p.Name.trim().toLowerCase() === 'htmlbody');
        const to = params.Params.find(p => p.Name.trim().toLowerCase() === 'to');
        const from = params.Params.find(p => p.Name.trim().toLowerCase() === 'from');
        const provider = params.Params.find(p => p.Name.trim().toLowerCase() === 'provider');
        const messageType = params.Params.find(p => p.Name.trim().toLowerCase() === 'messagetype');

        // Validate ALL required parameters exist BEFORE using their values
        if (!provider || !provider.Value)
            throw new Error('Provider parameter is required');
        if (!messageType || !messageType.Value)
            throw new Error('MessageType parameter is required');
        if (!from || !from.Value)
            throw new Error('From parameter is required');
        if (!to || !to.Value)
            throw new Error('To parameter is required');

        const refused = { Success: false, ResultCode: 'MESSAGE_REFUSED', Message: 'Message could not be authorized.' };
        const policy = GetMessageSendPolicy();
        const providerForPolicy = params.Provider ?? Metadata.Provider; // global-provider-ok: standalone CLI hosts may not attach params.Provider
        if (!policy || !params.ContextUser?.ID?.trim() || !providerForPolicy || typeof messageType.Value !== 'string') return refused;
        const recipients = EvaluateRecipientPolicy(to.Value, messageType.Value);
        if (!recipients) return refused;

        // Initialize Communication Engine
        await CommunicationEngine.Instance.Config(false, params.ContextUser);

        // Lookup provider and validate it exists BEFORE accessing properties
        const p = CommunicationEngine.Instance.Providers.find(p => p.Name === provider.Value);
        if (!p)
            throw new Error(`Provider '${provider.Value}' not found. Available providers: ${CommunicationEngine.Instance.Providers.map(p => p.Name).join(', ')}`);

        // NOW safe to access p.MessageTypes
        const mt = p.MessageTypes.find(mt => mt.Name === messageType.Value);
        if (!mt)
            throw new Error(`Provider Message Type '${messageType.Value}' not found for provider '${provider.Value}'. Available message types: ${p.MessageTypes.map(mt => mt.Name).join(', ')}`);

        // Build message object
        const m: Message = {
            MessageType: mt,
            From: from.Value,
            To: recipients.join(','),
            ToRecipients: [...recipients],
            Subject: subject?.Value,
            Body: body?.Value,
            HTMLBody: htmlBody?.Value,
        }

        let reservation: MessageSendReservation;
        try {
            reservation = await policy.Reserve({
                User: params.ContextUser, Provider: providerForPolicy, Recipients: recipients, MessageType: mt.Name
            });
        } catch (error) {
            // The caller only sees the generic refusal. Log the reason so an admin can tell a daily limit from
            // a recipient rule. Leave the recipients out of the log.
            const reason = error instanceof Error ? error.message : String(error);
            LogWarning(`Send Single Message refused for user ${params.ContextUser.ID}, ${recipients.length} recipient(s): ${reason}`);
            return refused;
        }

        const failed = { Success: false, ResultCode: 'FAILED', Message: 'Message delivery failed.' };
        try {
            const result = await CommunicationEngine.Instance.SendSingleMessage(provider.Value, mt.Name, m);
            if (!result.Success) {
                await reservation.Release();
                return failed;
            }
        } catch {
            // A transport exception can occur after delivery. Retain the reservation.
            return failed;
        }
        // Never release a delivered message or encourage a duplicate retry on settlement failure.
        await reservation.Complete().catch(() => undefined);
        return { Success: true, ResultCode: 'SUCCESS', Message: '' };
    }
}
