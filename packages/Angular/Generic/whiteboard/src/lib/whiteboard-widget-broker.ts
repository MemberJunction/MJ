/**
 * Thin Angular-layer facade delegating whiteboard-widget-broker to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  WhiteboardWidgetBroker as Core_WhiteboardWidgetBroker,
  SameWhiteboardWidgetActions as Core_SameWhiteboardWidgetActions,
  type WhiteboardWidgetBrokerHost as Core_WhiteboardWidgetBrokerHost,
  type WhiteboardWidgetCommandRequest as Core_WhiteboardWidgetCommandRequest,
  type WhiteboardWidgetCommandOutcome as Core_WhiteboardWidgetCommandOutcome,
  type WhiteboardWidgetBrokerOptions as Core_WhiteboardWidgetBrokerOptions,
} from '@memberjunction/whiteboard-core';

export const WhiteboardWidgetBroker = Core_WhiteboardWidgetBroker;
export type WhiteboardWidgetBroker = Core_WhiteboardWidgetBroker;
export const SameWhiteboardWidgetActions = Core_SameWhiteboardWidgetActions;
export type WhiteboardWidgetBrokerHost = Core_WhiteboardWidgetBrokerHost;
export type WhiteboardWidgetCommandRequest = Core_WhiteboardWidgetCommandRequest;
export type WhiteboardWidgetCommandOutcome = Core_WhiteboardWidgetCommandOutcome;
export type WhiteboardWidgetBrokerOptions = Core_WhiteboardWidgetBrokerOptions;
