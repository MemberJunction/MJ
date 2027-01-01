import dotenv from 'dotenv';

dotenv.config({ quiet: true });

import { z } from 'zod';
import { cosmiconfigSync } from 'cosmiconfig';
import { LogError, LogStatus } from '@memberjunction/core';
import { mergeConfigs, StrictBoolean } from '@memberjunction/config';
import {
  IsPIIDecisionModel, IsValidPIIEntityType, IsValidPIIPolicyProfile, PIIPolicyConfigurationError,
  PIIProtectionEngine, PIIRedactionOperatorRegistry, PIIScrubPolicy, type IPIIDecisionModel, type PIIOperatorType,
} from '@memberjunction/pii-protection';
import { DEFAULT_SERVER_CONFIG } from '@memberjunction/server';

const explorer = cosmiconfigSync('mj');

const databaseSettingsInfoSchema = z.object({
  connectionTimeout: z.number(),
  requestTimeout: z.number(),
  dbReadOnlyUsername: z.string().optional(),
  dbReadOnlyPassword: z.string().optional(),
});

const a2aServerEntityCapabilitySchema = z.object({
  entityName: z.string().optional(),
  schemaName: z.string().optional(),
  get: z.boolean().optional().default(false),
  create: z.boolean().optional().default(false),
  update: z.boolean().optional().default(false),
  delete: z.boolean().optional().default(false),
  runView: z.boolean().optional().default(false),
});

const a2aServerAgentCapabilitySchema = z.object({
  agentName: z.string().optional(),
  discover: z.boolean().optional().default(false),
  execute: z.boolean().optional().default(false),
  monitor: z.boolean().optional().default(false),
  cancel: z.boolean().optional().default(false),
});

const piiScrubbingSchema = z.object({
  enabled: z.boolean().default(false),
  // Trusted runtime dependencies from the host configuration only, never client input.
  engine: z.instanceof(PIIProtectionEngine).optional(),
  stage2Model: z.custom<IPIIDecisionModel>(IsPIIDecisionModel, 'Invalid Stage-2 decision model').optional(),
  profile: z.string().refine(IsValidPIIPolicyProfile, 'Invalid PII profile').optional(),
  mode: z.string().refine(
    (value): value is PIIOperatorType => PIIRedactionOperatorRegistry.CreateDefault().Has(value),
    'Invalid PII operator'
  ).optional(),
  entityTypes: z.array(z.string().refine(IsValidPIIEntityType, 'Invalid PII entity type')).optional(),
  allowPaths: z.array(z.string()).optional(),
  forceRedactPaths: z.array(z.string()).optional(),
});

const a2aServerInfoSchema = z.object({
  /** Scrub entity values only after field projection. Use `**.Field` to match records and view rows. */
  piiScrubbing: piiScrubbingSchema.optional(),
  port: z.coerce.number().optional().default(3200),
  entityCapabilities: z.array(a2aServerEntityCapabilitySchema).optional(),
  agentCapabilities: z.array(a2aServerAgentCapabilitySchema).optional(),
  enableA2AServer: z.boolean().optional().default(false),
  agentName: z.string().optional().default("MemberJunction"),
  agentDescription: z.string().optional().default("MemberJunction A2A Agent"),
  streamingEnabled: z.boolean().optional().default(true),
  taskStoreMode: z.enum(['entity', 'memory']).optional().default('memory').describe(
    "Where A2A tasks are kept. 'memory' (the default): in this process, so tasks/get, cancel and resubscribe must reach the replica that holds the task. " +
    "'entity': in MJ: Tasks rows filed under the 'A2A Task' task type (seeded by metadata), so any replica can serve them. Every A2A caller then needs " +
    "Create and Update permission on MJ: Tasks; a caller without it gets 'The task could not be saved'."
  ),
  userEmail: z.string().optional().describe("Email address of the service user for work done without a caller, such as building the agent card. Tasks run as their authenticated caller, not as this user."),
  statusPollIntervalMs: z.coerce.number().min(1000).optional().default(5000).describe(
    "In durable mode ('entity'), interval in milliseconds at which a running replica polls stored status " +
    "to detect cancellation from another replica, and at which an SSE resubscriber polls stored status (default 5000, " +
    "at least 1000: each poll is a database read per running or watched task)."
  ),
});

const configInfoSchema = z.object({
  databaseSettings: databaseSettingsInfoSchema,

  dbHost: z.string().default('localhost'),
  dbDatabase: z.string(),
  dbPort: z.number({ coerce: true }).default(1433),
  dbUsername: z.string(),
  dbPassword: z.string(),
  dbReadOnlyUsername: z.string().optional(),
  dbReadOnlyPassword: z.string().optional(),
  dbTrustServerCertificate: StrictBoolean().transform((v) => (v === undefined ? 'Y' : v ? 'Y' : 'N')),
  dbInstanceName: z.string().optional(),

  // A2A Server settings
  a2aServerSettings: a2aServerInfoSchema.optional(),

  mjCoreSchema: z.string(),
});

export type DatabaseSettingsInfo = z.infer<typeof databaseSettingsInfoSchema>;
export type ConfigInfo = z.infer<typeof configInfoSchema>;

export const configInfo: ConfigInfo = LoadConfig();  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope

export const {
  dbUsername,
  dbPassword,
  dbHost,
  dbDatabase,
  dbPort,
  dbTrustServerCertificate,
  dbInstanceName,
  a2aServerSettings,
  mjCoreSchema: mj_core_schema,
  dbReadOnlyUsername,
  dbReadOnlyPassword,
} = configInfo;

export function LoadConfig(): ConfigInfo {
  const configSearchResult = explorer.search(process.cwd());

  // Start with DEFAULT_SERVER_CONFIG as base
  let mergedConfig = DEFAULT_SERVER_CONFIG;

  // If user config exists, merge it with defaults
  if (configSearchResult && !configSearchResult.isEmpty) {
    LogStatus(`A2A Server: Config file found at ${configSearchResult.filepath}`);

    // Merge user config with defaults (user config takes precedence)
    mergedConfig = mergeConfigs(DEFAULT_SERVER_CONFIG, configSearchResult.config);
  } else {
    LogStatus(`A2A Server: No config file found, using DEFAULT_SERVER_CONFIG`);
  }

  // Validate the merged configuration
  const configParsing = configInfoSchema.safeParse(mergedConfig);
  if (!configParsing.success) {
    const piiIssue = configParsing.error.issues.find(issue => issue.path.includes('piiScrubbing'));
    if (piiIssue) throw new PIIPolicyConfigurationError(`Configuration validation failed for piiScrubbing. ${piiIssue.message}`);
    LogError('Error parsing config file', '', JSON.stringify(configParsing.error.issues, null, 2));
    throw new Error('Configuration validation failed');
  }
  PIIScrubPolicy.FromSettings(configParsing.data.a2aServerSettings?.piiScrubbing);
  return configParsing.data;
}

/** @deprecated Use {@link LoadConfig}. */
export function loadConfig(): ConfigInfo {
  return LoadConfig();
}
