// Load the JIT compiler BEFORE Angular decorators evaluate.
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import {
  BaseSingleton,
  ClassFactory,
  GetClassName,
  HasStampedClassName,
  MJ_CLASS_NAME_SYMBOL,
  StampClassName,
} from '@memberjunction/global';
import { BaseNotificationCardComponent } from '../lib/base-notification-card.component';

describe('BaseNotificationCardComponent StampClassName anchor', () => {
  it('stamps BaseNotificationCardComponent with its canonical unminified class name', () => {
    expect(HasStampedClassName(BaseNotificationCardComponent)).toBe(true);
    expect(GetClassName(BaseNotificationCardComponent)).toBe('BaseNotificationCardComponent');
    expect(
      Object.getOwnPropertyDescriptor(BaseNotificationCardComponent, MJ_CLASS_NAME_SYMBOL)?.value,
    ).toBe('BaseNotificationCardComponent');
    expect(
      Object.getOwnPropertyDescriptor(BaseNotificationCardComponent, '__mjClassName')?.value,
    ).toBe('BaseNotificationCardComponent');
  });

  it('resolves ClassFactory registrations across duplicate/renamed chunks even when minification is active', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(BaseSingleton, 'name');
    // Force `ClassNamesAreMangled()` to return true, matching minified Angular/esbuild production
    // bundles where unstamped duplicate base classes fall back to constructor-identity isolation.
    Object.defineProperty(BaseSingleton, 'name', {
      value: 'a',
      configurable: true,
    });

    try {
      const factory = new ClassFactory();

      // Simulate Angular/esbuild code-splitting emitting a second renamed copy of the base class
      // in another chunk (`BaseNotificationCardComponent2`) stamped with the canonical name.
      abstract class BaseNotificationCardComponent2 {}
      StampClassName(BaseNotificationCardComponent2, 'BaseNotificationCardComponent');

      class CrossChunkCustomNotificationCard extends BaseNotificationCardComponent2 {}
      factory.Register(
        BaseNotificationCardComponent2,
        CrossChunkCustomNotificationCard,
        'CrossChunkTestCard',
      );

      // Lookup against the real BaseNotificationCardComponent succeeds ONLY because it is stamped.
      const registration = factory.GetRegistration(
        BaseNotificationCardComponent,
        'CrossChunkTestCard',
      );
      expect(registration).not.toBeNull();
      expect(registration?.SubClass).toBe(CrossChunkCustomNotificationCard);

      // Control check: an unstamped duplicate base class in mangled mode is isolated and does NOT match.
      abstract class UnstampedDuplicateBase {}
      class IsolatedCard extends UnstampedDuplicateBase {}
      factory.Register(UnstampedDuplicateBase, IsolatedCard, 'UnstampedControlCard');
      expect(factory.GetRegistration(BaseNotificationCardComponent, 'UnstampedControlCard')).toBeNull();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(BaseSingleton, 'name', originalDescriptor);
      }
    }
  });
});
