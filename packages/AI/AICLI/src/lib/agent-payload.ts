import * as fs from 'node:fs';

/** Where `agents run` reads the payload from: the `--payload` and `--payload-file` flags. At most one is set. */
export interface AgentPayloadSource {
  /** `--payload`: the JSON itself. */
  Json?: string;
  /** `--payload-file`: a file holding the JSON. */
  FilePath?: string;
}

/**
 * Reads the payload an agent run starts with, or `undefined` when neither flag was given.
 *
 * The payload is the agent's working state, which every agent type treats as an object with named
 * fields. Anything else (invalid JSON, an array, a bare value) is refused here, before the run starts,
 * because an agent given one would run to completion and find none of its inputs.
 *
 * @throws An error naming the flag and what is wrong with its value.
 */
export function ReadAgentPayload(source: AgentPayloadSource): Record<string, unknown> | undefined {
  if (source.FilePath !== undefined) {
    return parsePayload(readPayloadFile(source.FilePath), `--payload-file ${source.FilePath}`);
  }
  return source.Json === undefined ? undefined : parsePayload(source.Json, '--payload');
}

function readPayloadFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (error) {
    throw new Error(`--payload-file ${filePath} could not be read: ${messageOf(error)}`);
  }
}

function parsePayload(text: string, flag: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${flag} is not valid JSON: ${messageOf(error)}. Example: --payload '{"topic":"Q3 results"}'`);
  }
  if (!isRecord(value)) {
    throw new Error(`${flag} must be a JSON object, such as '{"topic":"Q3 results"}', not ${describe(value)}.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'an array' : `a ${typeof value}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
