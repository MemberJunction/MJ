/**
 * @fileoverview Factory and singleton registry for Identity Directory & Provisioning providers.
 *
 * Mirrors {@link AuthProviderFactory}: this file deliberately contains NO hard-coded list
 * of concrete providers. Any `@RegisterClass(BaseIdentityDirectoryProvider, '<key>')` subclass
 * exported by `@memberjunction/auth-providers` or a third-party package in the class manifest
 * is discovered and instantiated dynamically through `MJGlobal.Instance.ClassFactory`.
 */

import { LogStatusEx } from '@memberjunction/core';
import { BaseSingleton, MJGlobal } from '@memberjunction/global';
import { BaseIdentityDirectoryProvider } from './BaseIdentityDirectoryProvider.js';
import {
  type IdentityDirectoryProviderConfig,
  type IIdentityDirectoryProvider,
  IsEnvironmentConfigurableDirectoryProvider,
} from './IIdentityDirectoryProvider.js';

/**
 * Factory and runtime registry for configured {@link IIdentityDirectoryProvider} instances.
 */
export class IdentityDirectoryProviderFactory extends BaseSingleton<IdentityDirectoryProviderFactory> {
  private readonly providersByName = new Map<string, IIdentityDirectoryProvider>();
  private readonly providersByKey = new Map<string, IIdentityDirectoryProvider>();

  public constructor() {
    super();
  }

  /** Singleton instance of the directory provider factory. */
  public static get Instance(): IdentityDirectoryProviderFactory {
    return IdentityDirectoryProviderFactory.getInstance<IdentityDirectoryProviderFactory>();
  }

  /**
   * Instantiates a directory provider subclass via `MJGlobal.Instance.ClassFactory`.
   * Throws when no subclass is registered for `config.Type`.
   */
  public static CreateProvider(config: IdentityDirectoryProviderConfig): IIdentityDirectoryProvider {
    try {
      const normalizedType = typeof config.Type === 'string' ? config.Type.trim().toLowerCase() : '';
      if (!normalizedType) {
        throw new Error('Provider Type is required.');
      }
      const provider = MJGlobal.Instance.ClassFactory.CreateInstance<BaseIdentityDirectoryProvider>(
        BaseIdentityDirectoryProvider,
        normalizedType,
        config
      );

      if (!provider) {
        throw new Error(`No identity directory provider registered for type: ${config.Type}`);
      }

      return provider;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to create identity directory provider for type '${config.Type}': ${message}`
      );
    }
  }

  /**
   * Registers a configured directory provider instance.
   * Disposes any replaced instance with the same {@link IIdentityDirectoryProvider.Name}
   * and keeps the secondary `ProviderKey` index free of stale/disposed entries.
   */
  public Register(provider: IIdentityDirectoryProvider): void {
    if (!provider.ValidateConfig()) {
      throw new Error(`Invalid configuration for identity directory provider: ${provider.Name}`);
    }

    const existingByName = this.providersByName.get(provider.Name);
    if (existingByName && existingByName !== provider) {
      const oldKey = existingByName.ProviderKey.trim().toLowerCase();
      existingByName.Dispose?.();
      this.providersByName.delete(provider.Name);
      if (this.providersByKey.get(oldKey) === existingByName) {
        this.providersByKey.delete(oldKey);
        // Re-index any remaining sibling sharing `oldKey` so GetByProviderKey stays accurate.
        for (const sibling of this.providersByName.values()) {
          if (sibling.ProviderKey.trim().toLowerCase() === oldKey) {
            this.providersByKey.set(oldKey, sibling);
            break;
          }
        }
      }
    }

    const normalizedKey = provider.ProviderKey.trim().toLowerCase();
    this.providersByName.set(provider.Name, provider);
    // Latest registered instance becomes the default lookup for `normalizedKey`,
    // without evicting or disposing distinct named sibling instances (e.g. multi-tenant Auth0 rows).
    this.providersByKey.set(normalizedKey, provider);

    LogStatusEx({
      message: `Registered identity directory provider: ${provider.Name} (${provider.ProviderKey})`,
      verboseOnly: true,
    });
  }

  /** Looks up a registered provider by instance name (e.g. `'workos'`, `'azure'`). */
  public GetByName(name: string): IIdentityDirectoryProvider | undefined {
    return this.providersByName.get(name);
  }

  /** Looks up a registered provider by normalized driver key (e.g. `'workos'`, `'auth0'`, `'msal'`, `'google'`). */
  public GetByProviderKey(providerKey: string): IIdentityDirectoryProvider | undefined {
    const normalized = providerKey.trim().toLowerCase();
    return this.providersByKey.get(normalized) ?? this.providersByName.get(providerKey);
  }

  /** Returns all currently registered directory providers. */
  public GetAllProviders(): IIdentityDirectoryProvider[] {
    return Array.from(this.providersByName.values());
  }

  /** Returns the first registered provider, or `undefined` when none are configured. */
  public GetDefaultProvider(): IIdentityDirectoryProvider | undefined {
    const first = this.providersByName.values().next();
    return first.done ? undefined : first.value;
  }

  /** Returns `true` when at least one directory provider is registered. */
  public HasProviders(): boolean {
    return this.providersByName.size > 0;
  }

  /** Disposes and clears all registered providers (used during server startup refresh and tests). */
  public Clear(): void {
    for (const provider of this.providersByName.values()) {
      provider.Dispose?.();
    }
    this.providersByName.clear();
    this.providersByKey.clear();
  }

  /** Returns all driver keys registered on {@link BaseIdentityDirectoryProvider} in `ClassFactory`. */
  public static GetRegisteredProviderTypes(): string[] {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
      BaseIdentityDirectoryProvider
    );
    const keys = registrations
      .map((reg) => reg.Key)
      .filter((key): key is string => key !== null && key !== undefined);
    return Array.from(new Set(keys));
  }

  /** Returns `true` if a driver class is registered for the given key. */
  public static IsProviderTypeRegistered(type: string): boolean {
    try {
      const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
        BaseIdentityDirectoryProvider,
        type.trim().toLowerCase()
      );
      return registration !== null && registration !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * Collects directory provider configurations from environment variables by asking every
   * registered {@link BaseIdentityDirectoryProvider} subclass that implements
   * {@link IEnvironmentConfigurableDirectoryProvider}.
   */
  public static DiscoverFromEnvironment(
    env: NodeJS.ProcessEnv = process.env
  ): IdentityDirectoryProviderConfig[] {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
      BaseIdentityDirectoryProvider
    );
    const configs = new Map<string, IdentityDirectoryProviderConfig>();

    for (const registration of registrations) {
      const providerClass: unknown = registration.SubClass;
      if (!IsEnvironmentConfigurableDirectoryProvider(providerClass)) {
        continue;
      }
      try {
        const config = providerClass.ConfigFromEnvironment(env);
        if (config && !configs.has(config.Name)) {
          configs.set(config.Name, config);
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        LogStatusEx({
          message: `Identity directory provider '${registration.Key}' failed to build configuration from environment: ${message}`,
          verboseOnly: true,
        });
      }
    }

    return Array.from(configs.values());
  }
}
