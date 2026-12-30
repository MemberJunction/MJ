import type { ApolloServerPlugin } from '@apollo/server';
import { ReadLimits, RunWithReadLimitsBudget } from '@memberjunction/generic-database-provider';
import { defaultFieldResolver } from 'graphql';
import { READ_ROOT_FIELDS } from './OperationLimits.js';

/** Only client read roots share the operation budget across resolver continuations. */
export function CreateReadLimitsBudgetPlugin(): ApolloServerPlugin {
    const budgets = new WeakMap<object, ReadLimits>();
    const wrapped = new WeakSet<object>();
    return {
        async requestDidStart({ contextValue, schema }) {
            const budget = new ReadLimits();
            budgets.set(contextValue, budget);
            const root = schema.getQueryType();
            if (root && !wrapped.has(root)) {
                wrapped.add(root);
                for (const field of Object.values(root.getFields())) {
                    if (!READ_ROOT_FIELDS.has(field.name)) continue;
                    const resolve = field.resolve ?? defaultFieldResolver;
                    field.resolve = function (source, args, context, info) {
                        const activeBudget = budgets.get(context);
                        const work = () => resolve.call(this, source, args, context, info);
                        return activeBudget ? RunWithReadLimitsBudget(work, activeBudget) : work();
                    };
                }
            }
            return {
                async willSendResponse() {
                    budget.Close();
                    budgets.delete(contextValue);
                },
            };
        },
    };
}
