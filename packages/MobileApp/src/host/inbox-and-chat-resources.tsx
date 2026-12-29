import type { ComponentType } from 'react';
import { RegisterClass } from '@memberjunction/global';
import { MobileArtifactsListScreen } from '@/artifacts/MobileArtifactsListScreen';
import { MobileConversationsScreen } from '@/chat/MobileConversationsScreen';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { BaseMobileResource, type MobileResourceProps } from './BaseMobileResource';

/**
 * @fileoverview Native mobile resource registrations for the `Inbox` and `Chat` MJ applications.
 *
 * `MJ: Applications` declares:
 * - `Inbox` → `DriverClass: 'InboxResource'`
 * - `Chat`  → `DriverClass: 'ChatConversationsResource'` (default), `'ChatCollectionsResource'`
 *
 * Registering these {@link BaseMobileResource} subclasses lets tapping **Apps → Inbox** or
 * **Apps → Chat** open the native mobile Inbox / Chat screens inside the hosted app shell
 * instead of falling back to "opens on desktop".
 */

function HostedInboxAppScreen({ NavItem }: MobileResourceProps) {
    return <MobileInboxScreen ShowHeader={false} InitialThreadKey={NavItem.RecordID ?? null} />;
}

function HostedChatConversationsScreen(_props: MobileResourceProps) {
    return <MobileConversationsScreen ShowHeader={false} ShowFooterNav={false} />;
}

function HostedChatCollectionsScreen(_props: MobileResourceProps) {
    return <MobileArtifactsListScreen ShowHeader={false} />;
}

/** The `Inbox` application's default nav item (`DriverClass: 'InboxResource'`). */
@RegisterClass(BaseMobileResource, 'InboxResource')
export class InboxAppMobileResource extends BaseMobileResource {
    /** @inheritdoc */
    public get Component(): ComponentType<MobileResourceProps> {
        return HostedInboxAppScreen;
    }

    /** @inheritdoc */
    public override get Title(): string | null {
        return 'Inbox';
    }
}

/** The `Chat` application's Conversations nav item (`DriverClass: 'ChatConversationsResource'`). */
@RegisterClass(BaseMobileResource, 'ChatConversationsResource')
export class ChatConversationsMobileResource extends BaseMobileResource {
    /** @inheritdoc */
    public get Component(): ComponentType<MobileResourceProps> {
        return HostedChatConversationsScreen;
    }

    /** @inheritdoc */
    public override get Title(): string | null {
        return 'Conversations';
    }
}

/** The `Chat` application's Library nav item (`DriverClass: 'ChatCollectionsResource'`). */
@RegisterClass(BaseMobileResource, 'ChatCollectionsResource')
export class ChatCollectionsMobileResource extends BaseMobileResource {
    /** @inheritdoc */
    public get Component(): ComponentType<MobileResourceProps> {
        return HostedChatCollectionsScreen;
    }

    /** @inheritdoc */
    public override get Title(): string | null {
        return 'Library';
    }
}

/**
 * Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles.
 * Called from {@link ./registry.LoadHostedMobileResources}.
 */
export function LoadInboxAndChatMobileResources(): void {
    /* intentionally empty — preserves @RegisterClass registrations */
}
