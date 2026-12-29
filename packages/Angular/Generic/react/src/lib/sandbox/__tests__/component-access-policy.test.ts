import { describe, it, expect } from 'vitest';
import { ComponentDataRequirements } from '@memberjunction/interactive-component-types';
import { ComponentAccessPolicy, ComponentAccessPolicyError, OPERATION_RATE_LIMIT_WINDOW_MS } from '../component-access-policy';

function buildSampleRequirements(): ComponentDataRequirements {
  return {
    mode: 'hybrid',
    entities: [
      {
        name: 'MJ: Tasks',
        displayFields: ['ID', 'Name', 'Status', 'DueAt'],
        filterFields: ['Status'],
        sortFields: ['DueAt'],
        fieldMetadata: [],
        permissionLevelNeeded: ['read', 'update'],
      },
      {
        name: 'MJ: Organizations',
        displayFields: ['ID', 'Name'],
        fieldMetadata: [],
        permissionLevelNeeded: ['read'],
      },
    ],
    queries: [
      {
        name: 'ActiveTasksByTeam',
        categoryPath: '/Workspace/Tasks',
        fields: [],
        entityNames: ['MJ: Tasks'],
      },
    ],
    operations: [
      {
        operationKey: 'Tasks.AssignOwner',
        description: 'Assigns a task to an active team member',
        executionMode: 'Sync',
        maxCallsPerMinute: 2,
      },
      {
        operationKey: 'Reports.ExportSummary',
        executionMode: 'LongRunning',
      },
    ],
  };
}

describe('ComponentAccessPolicy', () => {
  describe('default-deny when requirements are omitted or empty', () => {
    it('denies every entity, query, and operation when requirements are null or undefined', () => {
      const nullPolicy = new ComponentAccessPolicy(null);
      const undefPolicy = new ComponentAccessPolicy(undefined);

      for (const policy of [nullPolicy, undefPolicy]) {
        const entityDecision = policy.CheckEntityAccess('MJ: Tasks', 'read');
        expect(entityDecision.Allowed).toBe(false);
        expect(entityDecision.Code).toBe('POLICY_UNDECLARED_REQUIREMENTS');

        const queryDecision = policy.CheckQueryAccess('ActiveTasksByTeam');
        expect(queryDecision.Allowed).toBe(false);
        expect(queryDecision.Code).toBe('POLICY_UNDECLARED_REQUIREMENTS');

        const opDecision = policy.CheckOperationAccess('Tasks.AssignOwner');
        expect(opDecision.Allowed).toBe(false);
        expect(opDecision.Code).toBe('POLICY_UNDECLARED_REQUIREMENTS');

        expect(() => policy.AssertEntityAccess('MJ: Tasks', 'read')).toThrow(ComponentAccessPolicyError);
        expect(() => policy.AssertQueryAccess('ActiveTasksByTeam')).toThrow(ComponentAccessPolicyError);
        expect(() => policy.AssertOperationAccess('Tasks.AssignOwner')).toThrow(ComponentAccessPolicyError);
      }
    });

    it('denies all utilities.ops when operations field is omitted (P11 default-deny)', () => {
      const reqs = buildSampleRequirements();
      delete reqs.operations;
      const policy = new ComponentAccessPolicy(reqs);

      expect(policy.GetAllowedOperationKeys()).toEqual([]);
      const decision = policy.CheckOperationAccess('Tasks.AssignOwner');
      expect(decision.Allowed).toBe(false);
      expect(decision.Code).toBe('OPERATION_NOT_ALLOWED');
    });
  });

  describe('entity read & write enforcement', () => {
    it('permits declared entity permissions case-insensitively and rejects undeclared permissions', () => {
      const policy = new ComponentAccessPolicy(buildSampleRequirements());

      expect(policy.CheckEntityAccess('  mj: tasks  ', 'read').Allowed).toBe(true);
      expect(policy.CheckEntityAccess('MJ: Tasks', 'update').Allowed).toBe(true);

      const createDenial = policy.CheckEntityAccess('MJ: Tasks', 'create');
      expect(createDenial.Allowed).toBe(false);
      expect(createDenial.Code).toBe('ENTITY_PERMISSION_DENIED');

      const deleteDenial = policy.CheckEntityAccess('MJ: Organizations', 'delete');
      expect(deleteDenial.Allowed).toBe(false);
      expect(deleteDenial.Code).toBe('ENTITY_PERMISSION_DENIED');
    });

    it('rejects undeclared entities, empty names, and wildcards fail-closed', () => {
      const policy = new ComponentAccessPolicy(buildSampleRequirements());

      expect(policy.CheckEntityAccess('MJ: Users', 'read').Code).toBe('ENTITY_NOT_DECLARED');
      expect(policy.CheckEntityAccess('', 'read').Code).toBe('ENTITY_INVALID_NAME');
      expect(policy.CheckEntityAccess('*', 'read').Code).toBe('ENTITY_INVALID_NAME');
      expect(policy.CheckEntityAccess('MJ: *', 'read').Code).toBe('ENTITY_INVALID_NAME');
    });
  });

  describe('query enforcement', () => {
    it('allows declared queries with matching or omitted categoryPath and denies others', () => {
      const policy = new ComponentAccessPolicy(buildSampleRequirements());

      expect(policy.CheckQueryAccess('ActiveTasksByTeam').Allowed).toBe(true);
      expect(policy.CheckQueryAccess('activetasksbyteam', '/workspace/tasks').Allowed).toBe(true);

      const wrongCategory = policy.CheckQueryAccess('ActiveTasksByTeam', '/Admin/Secrets');
      expect(wrongCategory.Allowed).toBe(false);
      expect(wrongCategory.Code).toBe('QUERY_NOT_DECLARED');

      const undeclaredQuery = policy.CheckQueryAccess('AllSalaryRecords');
      expect(undeclaredQuery.Allowed).toBe(false);
      expect(undeclaredQuery.Code).toBe('QUERY_NOT_DECLARED');

      expect(policy.CheckQueryAccess('Active*').Code).toBe('QUERY_INVALID_NAME');
    });
  });

  describe('utilities.ops RemoteOperationRequirement allowlist', () => {
    it('allows exact-matched operation keys and rejects undeclared or wildcard keys', () => {
      const policy = new ComponentAccessPolicy(buildSampleRequirements());

      expect(policy.CheckOperationAccess('Tasks.AssignOwner').Allowed).toBe(true);
      expect(policy.CheckOperationAccess('Reports.ExportSummary').Allowed).toBe(true);
      expect(policy.GetOperationRequirement('Tasks.AssignOwner')?.executionMode).toBe('Sync');

      expect(policy.CheckOperationAccess('Tasks.DeleteAll').Code).toBe('OPERATION_NOT_ALLOWED');
      expect(policy.CheckOperationAccess('Tasks.*').Code).toBe('OPERATION_INVALID_KEY');
      expect(policy.CheckOperationAccess('*').Code).toBe('OPERATION_INVALID_KEY');
      expect(policy.CheckOperationAccess('').Code).toBe('OPERATION_INVALID_KEY');
      expect(policy.CheckOperationAccess('Tasks.AssignOwner ').Code).toBe('OPERATION_INVALID_KEY');
    });

    it('enforces maxCallsPerMinute sliding window and resets after 60s', () => {
      const policy = new ComponentAccessPolicy(buildSampleRequirements());
      const t0 = 1_000_000;

      policy.AssertOperationAccess('Tasks.AssignOwner', t0);
      policy.AssertOperationAccess('Tasks.AssignOwner', t0 + 1_000);

      expect(() => policy.AssertOperationAccess('Tasks.AssignOwner', t0 + 2_000)).toThrow(/exceeded maxCallsPerMinute/i);
      expect(policy.CheckOperationAccess('Tasks.AssignOwner', t0 + 2_000).Code).toBe('OPERATION_RATE_LIMIT_EXCEEDED');

      // Once window elapses, calls succeed again
      expect(policy.CheckOperationAccess('Tasks.AssignOwner', t0 + OPERATION_RATE_LIMIT_WINDOW_MS + 1).Allowed).toBe(true);
    });

    it('snapshots allowlists immutably so post-construction mutations cannot widen access', () => {
      const reqs = buildSampleRequirements();
      const policy = new ComponentAccessPolicy(reqs);

      reqs.entities.push({
        name: 'MJ: SecretKeys',
        displayFields: ['ID'],
        fieldMetadata: [],
        permissionLevelNeeded: ['read'],
      });
      reqs.queries.push({
        name: 'SecretQuery',
        categoryPath: '/Secrets',
        fields: [],
        entityNames: [],
      });
      reqs.operations?.push({ operationKey: 'Admin.DropDatabase' });

      expect(policy.CheckEntityAccess('MJ: SecretKeys', 'read').Allowed).toBe(false);
      expect(policy.CheckQueryAccess('SecretQuery').Allowed).toBe(false);
      expect(policy.CheckOperationAccess('Admin.DropDatabase').Allowed).toBe(false);
    });
  });
});
