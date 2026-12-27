import type { ClassFactory } from '@memberjunction/global';

type FakedMembers = 'CreateInstance' | 'TryCreateInstance' | 'GetRegistration' | 'DescribeMissingRegistration';

/**
 * The ClassFactory members the engine calls, for suites that mock `@memberjunction/global`.
 *
 * `create` returns the driver for a key, or `null` when the suite registered none. The answers for that
 * case follow the real factory's contract for a `@RequiresSubclass()` base: no registration, a throw from
 * CreateInstance, and an unresolved result from TryCreateInstance. A fake that let CreateInstance answer
 * `null` is what hid #7922, because the real factory never does.
 */
export function FakeClassFactory(create: (base: unknown, key: string) => unknown, isRegistered: (key: string) => boolean = () => true): Record<FakedMembers, unknown> {
    const reason = (_base: unknown, key: string): string => `ClassFactory: no registration found with key '${key}'.`;
    return {
        GetRegistration: (_base: unknown, key: string) => (isRegistered(key) ? { Key: key } : null),
        DescribeMissingRegistration: reason,
        CreateInstance: (base: unknown, key: string) => {
            if (!isRegistered(key)) {
                throw new Error(reason(base, key));
            }
            return create(base, key);
        },
        TryCreateInstance: (base: unknown, key: string) =>
            isRegistered(key)
                ? { Resolved: true, Instance: create(base, key) }
                : { Resolved: false, Instance: null, Reason: reason(base, key) },
    } satisfies Record<keyof Pick<ClassFactory, FakedMembers>, unknown>;
}
