/**
 * @fileoverview MessageListComponent.RefreshRenderedMessage — refreshing one rendered message
 * in place for a streamed delta, marking the item as streaming so its stylesheet can lift the
 * status-line cap, and clearing that mark once the message settles. Instantiated via the
 * prototype with a hand-built rendered-entry map.
 */
import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { MessageListComponent } from '../lib/components/message/message-list.component';
import type { MJConversationDetailEntity } from '@memberjunction/core-entities';

interface ComponentEntry {
    kind: 'component';
    ref: {
        instance: { message: MJConversationDetailEntity | null; IsStreaming: boolean };
        changeDetectorRef: { detectChanges: ReturnType<typeof vi.fn>; destroyed: boolean };
    };
}

function detail(status = 'In-Progress'): MJConversationDetailEntity {
    return { ID: 'ai-1', Status: status, Message: 'partial' } as unknown as MJConversationDetailEntity;
}

function componentEntry(destroyed = false): ComponentEntry {
    return {
        kind: 'component',
        ref: {
            instance: { message: null, IsStreaming: false },
            changeDetectorRef: { detectChanges: vi.fn(), destroyed },
        },
    };
}

function buildList(entries: Record<string, unknown>): MessageListComponent {
    const component = Object.create(MessageListComponent.prototype) as MessageListComponent;
    Object.assign(component as unknown as Record<string, unknown>, {
        _renderedMessages: new Map(Object.entries(entries)),
    });
    return component;
}

describe('MessageListComponent.RefreshRenderedMessage', () => {
    it('returns false when the message has no rendered entry', () => {
        const list = buildList({});
        expect(list.RefreshRenderedMessage(detail())).toBe(false);
    });

    it('updates the rendered component in place, marks it streaming and checks its view', () => {
        const entry = componentEntry();
        const list = buildList({ 'ai-1': entry });
        const message = detail();
        expect(list.RefreshRenderedMessage(message)).toBe(true);
        expect(entry.ref.instance.message).toBe(message);
        expect(entry.ref.instance.IsStreaming).toBe(true);
        expect(entry.ref.changeDetectorRef.detectChanges).toHaveBeenCalledTimes(1);
    });

    it('does not check a destroyed component view', () => {
        const entry = componentEntry(true);
        const list = buildList({ 'ai-1': entry });
        expect(list.RefreshRenderedMessage(detail())).toBe(true);
        expect(entry.ref.changeDetectorRef.detectChanges).not.toHaveBeenCalled();
    });

    it('updates an embedded custom-renderer view through its context', () => {
        const context: { $implicit: unknown; message: unknown } = { $implicit: null, message: null };
        const detectChanges = vi.fn();
        const list = buildList({ 'ai-1': { kind: 'embedded', ref: { context, detectChanges, destroyed: false } } });
        const message = detail();
        expect(list.RefreshRenderedMessage(message)).toBe(true);
        expect(context.$implicit).toBe(message);
        expect(context.message).toBe(message);
        expect(detectChanges).toHaveBeenCalledTimes(1);
    });

    it('does not check a destroyed embedded view', () => {
        const detectChanges = vi.fn();
        const list = buildList({ 'ai-1': { kind: 'embedded', ref: { context: {}, detectChanges, destroyed: true } } });
        expect(list.RefreshRenderedMessage(detail())).toBe(true);
        expect(detectChanges).not.toHaveBeenCalled();
    });

    it('treats a spacer standing in for an unmounted message as refreshed (nothing to paint, no fallback)', () => {
        const list = buildList({ 'ai-1': { kind: 'spacer', ref: {} } });
        expect(list.RefreshRenderedMessage(detail())).toBe(true);
    });

    it('updates agentRun from AgentRunMap and respects markStreaming: false', () => {
        const entry = componentEntry();
        const list = buildList({ 'ai-1': entry });
        const run = { ID: 'run-1', Status: 'Running' };
        (list as unknown as { AgentRunMap: Map<string, unknown> }).AgentRunMap = new Map([['ai-1', run]]);
        const message = detail();
        expect(list.RefreshRenderedMessage(message, { markStreaming: false })).toBe(true);
        expect(entry.ref.instance.message).toBe(message);
        expect((entry.ref.instance as unknown as { agentRun: unknown }).agentRun).toBe(run);
        expect(entry.ref.instance.IsStreaming).toBe(false);
        expect(entry.ref.changeDetectorRef.detectChanges).toHaveBeenCalledTimes(1);
    });

    it('detaches the scroll listener on ngOnDestroy', () => {
        const list = buildList({});
        const detachSpy = vi.fn();
        (list as unknown as { detachScrollListener: () => void }).detachScrollListener = detachSpy;
        (list as unknown as { _scrollParentRetryHandle: number | null })._scrollParentRetryHandle = null;
        list.ngOnDestroy();
        expect(detachSpy).toHaveBeenCalledTimes(1);
    });

    it('firstElementNode skips leading Comment/Text nodes in embedded rootNodes (MJ-P2-2)', () => {
        const commentNode = { nodeType: 8 };
        const textNode = { nodeType: 3 };
        const elementNode = { nodeType: 1, offsetHeight: 142, getBoundingClientRect: () => ({ top: 0, height: 142 }) };
        const list = buildList({
            'ai-1': { kind: 'embedded', ref: { rootNodes: [commentNode, textNode, elementNode] } },
        });

        const internal = list as unknown as {
            nodeForKey(key: string): HTMLElement | undefined;
            rememberHeight(key: string, entry: { kind: 'embedded'; ref: { rootNodes: readonly object[] } }): void;
            _measuredHeights: Map<string, number>;
        };
        internal._measuredHeights = new Map();

        expect(internal.nodeForKey('ai-1')).toBe(elementNode);
        internal.rememberHeight('ai-1', { kind: 'embedded', ref: { rootNodes: [commentNode, textNode, elementNode] } });
        expect(internal._measuredHeights.get('ai-1')).toBe(142);
    });

    it('renderMessageItem skips markForCheck and detectChanges on a destroyed embedded view (MJ-P2-2)', () => {
        const markForCheck = vi.fn();
        const detectChanges = vi.fn();
        const list = buildList({
            'ai-1': { kind: 'embedded', ref: { context: {}, markForCheck, detectChanges, destroyed: true } },
        });
        const internal = list as unknown as {
            MessageRendererTemplate: object | null;
            renderMessageItem(m: MJConversationDetailEntity, msgs: MJConversationDetailEntity[], isLast: boolean, isLatest: boolean, idx: number): void;
        };
        internal.MessageRendererTemplate = {};

        const message = detail();
        internal.renderMessageItem(message, [message], true, true, 0);

        expect(markForCheck).not.toHaveBeenCalled();
        expect(detectChanges).not.toHaveBeenCalled();
    });

    it('createRenderedEntry registers the embedded view in _renderedMessages BEFORE detectChanges runs (MJ-P2-2)', () => {
        const list = buildList({});
        const internal = list as unknown as {
            MessageRendererTemplate: object | null;
            MessageContainerRef: { createEmbeddedView: ReturnType<typeof vi.fn> };
            _renderedMessages: Map<string, unknown>;
            createRenderedEntry(
                m: MJConversationDetailEntity,
                msgs: MJConversationDetailEntity[],
                index: number,
                isLatestTurn: boolean,
                key: string,
                useCustomRenderer: boolean,
                timelineIndex: number
            ): void;
        };
        let registeredBeforeDetectChanges = false;
        const viewRef = {
            destroyed: false,
            detectChanges: vi.fn(() => {
                registeredBeforeDetectChanges = internal._renderedMessages.has('ai-1');
            }),
        };
        internal.MessageRendererTemplate = {};
        internal.MessageContainerRef = { createEmbeddedView: vi.fn(() => viewRef) };

        const message = detail();
        internal.createRenderedEntry(message, [message], 0, true, 'ai-1', true, 0);

        expect(viewRef.detectChanges).toHaveBeenCalledTimes(1);
        expect(registeredBeforeDetectChanges).toBe(true);
    });
});
