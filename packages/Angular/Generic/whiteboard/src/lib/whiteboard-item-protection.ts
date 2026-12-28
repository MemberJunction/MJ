/**
 * Thin Angular-layer facade delegating whiteboard-item-protection to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  WHITEBOARD_ITEM_OPERATIONS as Core_WHITEBOARD_ITEM_OPERATIONS,
  WHITEBOARD_PROTECTED_DEFAULT_ALLOW as Core_WHITEBOARD_PROTECTED_DEFAULT_ALLOW,
  NormalizeWhiteboardItemProtection as Core_NormalizeWhiteboardItemProtection,
  IsItemProtected as Core_IsItemProtected,
  CanUserApply as Core_CanUserApply,
  ClassifyWhiteboardItemChange as Core_ClassifyWhiteboardItemChange,
  CanUserApplyStateStep as Core_CanUserApplyStateStep,
  UserDeletableItems as Core_UserDeletableItems,
  CanUserDelete as Core_CanUserDelete,
  HoldsUndeletableItem as Core_HoldsUndeletableItem,
  type WhiteboardItemOperation as Core_WhiteboardItemOperation,
  type WhiteboardItemProtectionRule as Core_WhiteboardItemProtectionRule,
  type WhiteboardItemProtection as Core_WhiteboardItemProtection,
} from '@memberjunction/whiteboard-core';

export const WHITEBOARD_ITEM_OPERATIONS = Core_WHITEBOARD_ITEM_OPERATIONS;
export const WHITEBOARD_PROTECTED_DEFAULT_ALLOW = Core_WHITEBOARD_PROTECTED_DEFAULT_ALLOW;
export const NormalizeWhiteboardItemProtection = Core_NormalizeWhiteboardItemProtection;
export const IsItemProtected = Core_IsItemProtected;
export const CanUserApply = Core_CanUserApply;
export const ClassifyWhiteboardItemChange = Core_ClassifyWhiteboardItemChange;
export const CanUserApplyStateStep = Core_CanUserApplyStateStep;
export const UserDeletableItems = Core_UserDeletableItems;
export const CanUserDelete = Core_CanUserDelete;
export const HoldsUndeletableItem = Core_HoldsUndeletableItem;
export type WhiteboardItemOperation = Core_WhiteboardItemOperation;
export type WhiteboardItemProtectionRule = Core_WhiteboardItemProtectionRule;
export type WhiteboardItemProtection = Core_WhiteboardItemProtection;
