/**
 * Thin Angular-layer facade delegating whiteboard-widget-broker to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  WhiteboardWidgetBroker as Core_WhiteboardWidgetBroker,
  WhiteboardNativeWidgetTarget as Core_WhiteboardNativeWidgetTarget,
  SameWhiteboardWidgetActions as Core_SameWhiteboardWidgetActions,
  type WhiteboardWidgetBrokerHost as Core_WhiteboardWidgetBrokerHost,
  type WhiteboardWidgetCommandRequest as Core_WhiteboardWidgetCommandRequest,
  type WhiteboardWidgetCommandOutcome as Core_WhiteboardWidgetCommandOutcome,
  type WhiteboardWidgetBrokerOptions as Core_WhiteboardWidgetBrokerOptions,
  type WhiteboardNativeWidgetFactory as Core_WhiteboardNativeWidgetFactory,
  type WhiteboardNativeWidgetHandler as Core_WhiteboardNativeWidgetHandler,
  type WhiteboardNativeWidgetMountContext as Core_WhiteboardNativeWidgetMountContext,
  type WhiteboardNativeInspectSnapshot as Core_WhiteboardNativeInspectSnapshot,
  type WhiteboardNativeOperateResult as Core_WhiteboardNativeOperateResult,
} from '@memberjunction/whiteboard-core';

export const WhiteboardWidgetBroker = Core_WhiteboardWidgetBroker;
export type WhiteboardWidgetBroker = Core_WhiteboardWidgetBroker;
export const WhiteboardNativeWidgetTarget = Core_WhiteboardNativeWidgetTarget;
export type WhiteboardNativeWidgetTarget = Core_WhiteboardNativeWidgetTarget;
export const SameWhiteboardWidgetActions = Core_SameWhiteboardWidgetActions;
export type WhiteboardWidgetBrokerHost = Core_WhiteboardWidgetBrokerHost;
export type WhiteboardWidgetCommandRequest = Core_WhiteboardWidgetCommandRequest;
export type WhiteboardWidgetCommandOutcome = Core_WhiteboardWidgetCommandOutcome;
export type WhiteboardWidgetBrokerOptions = Core_WhiteboardWidgetBrokerOptions;
export type WhiteboardNativeWidgetFactory = Core_WhiteboardNativeWidgetFactory;
export type WhiteboardNativeWidgetHandler = Core_WhiteboardNativeWidgetHandler;
export type WhiteboardNativeWidgetMountContext = Core_WhiteboardNativeWidgetMountContext;
export type WhiteboardNativeInspectSnapshot = Core_WhiteboardNativeInspectSnapshot;
export type WhiteboardNativeOperateResult = Core_WhiteboardNativeOperateResult;
