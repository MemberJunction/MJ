#!/usr/bin/env node
/**
 * Computes the Predictive Studio agent eval's acceptance verdict from stored child-suite runs (PR 6 Task 13) and prints
 * it as JSON: pass^k with its Wilson interval, per-trap rates, the paired candidate − baseline difference with its 95%
 * interval, the failing safety scenarios and `accepted`.
 *
 *   node packages/AI/PredictiveStudio/Engine/scripts/agent-eval-verdict.mjs <candidate ids,comma-separated> <baseline ids,comma-separated>
 *
 * The ids are `MJ: Test Suite Runs` IDs (each arm runs the child suites one by one). Connects to MJAPI with the system
 * API key: `MJ_API_KEY`, and `MJAPI_URL` or `GRAPHQL_PORT` (+ `GRAPHQL_ROOT_PATH`). Build the Engine first.
 * Exit code: 0 accepted, 2 not accepted, 1 refused or failed (the error is printed).
 */
import { GraphQLDataProvider, GraphQLProviderConfigData } from '@memberjunction/graphql-dataprovider';
import { AgentEvalScenarioManifest, AgentEvalVerdict } from '../dist/index.js';

function splitIds(arg) {
  return (arg ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

function apiUrl() {
  if (process.env.MJAPI_URL) return process.env.MJAPI_URL;
  const root = process.env.GRAPHQL_ROOT_PATH ?? '/';
  return `http://localhost:${process.env.GRAPHQL_PORT ?? '4000'}${root.startsWith('/') ? root : `/${root}`}`;
}

async function main() {
  const [candidateArg, baselineArg] = process.argv.slice(2);
  const candidate = splitIds(candidateArg);
  const baseline = splitIds(baselineArg);
  if (candidate.length === 0 || baseline.length === 0) {
    throw new Error('usage: agent-eval-verdict.mjs <candidate suite run ids,comma-separated> <baseline suite run ids,comma-separated>');
  }
  const apiKey = process.env.MJ_API_KEY;
  if (!apiKey) throw new Error('MJ_API_KEY is not set');
  const provider = new GraphQLDataProvider();
  const config = new GraphQLProviderConfigData('', apiUrl(), '', async () => '', '__mj', undefined, undefined, apiKey);
  if (!(await provider.Config(config, undefined, true))) throw new Error('GraphQLDataProvider Config() returned false');
  const spec = AgentEvalScenarioManifest.ToSuiteSpec(AgentEvalScenarioManifest.LoadPackaged());
  const result = await AgentEvalVerdict.ForSuiteRuns(candidate, baseline, provider, provider.CurrentUser, spec);
  console.log(JSON.stringify(result, null, 2));
  return result.accepted ? 0 : 2;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? (error.stack || error.message) : String(error));
    process.exit(1);
  }
);
