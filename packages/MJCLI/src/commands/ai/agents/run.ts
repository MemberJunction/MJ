import { Command, Flags } from '@oclif/core';
import * as fs from 'node:fs';
import ora from 'ora-classic';
import chalk from 'chalk';
import { AI_FORMAT_MAP, CANONICAL_FORMAT_FLAG, ResolveLegacyFormat } from '../../../lib/format-compat.js';
import { FailOnNonInteractive, requireInteractive } from '../../../lib/interactive-guard.js';

export default class AgentsRun extends Command {
  static description = 'Execute an AI agent with a prompt or a JSON payload, or start interactive chat';

  static examples = [
    '<%= config.bin %> <%= command.id %> -a "Skip: Requirements Expert" -p "Create a dashboard for sales metrics"',
    '<%= config.bin %> <%= command.id %> -a "Customer Insight Agent" -f ./prompt.txt',
    `<%= config.bin %> <%= command.id %> -a "Content Pipeline" --payload '{"topic":"Q3 results"}'`,
    '<%= config.bin %> <%= command.id %> -a "Child Component Generator Sub-agent" --chat',
    '<%= config.bin %> <%= command.id %> -a "Skip: Technical Design Expert" -p "Build a React component" --verbose --timeout=600000',
  ];

  static flags = {
    agent: Flags.string({
      char: 'a',
      description: 'Agent name',
      required: true,
    }),
    prompt: Flags.string({
      char: 'p',
      description: 'Prompt to execute',
      exclusive: ['chat', 'prompt-file'],
    }),
    'prompt-file': Flags.string({
      char: 'f',
      description: 'Path to a file containing the prompt to execute',
      exclusive: ['chat', 'prompt'],
    }),
    payload: Flags.string({
      description: 'JSON object the run starts with. This is how a Flow agent gets its inputs; no prompt is needed',
      exclusive: ['chat', 'payload-file'],
    }),
    'payload-file': Flags.string({
      description: 'Path to a file containing the JSON payload',
      exclusive: ['chat', 'payload'],
    }),
    chat: Flags.boolean({
      char: 'c',
      description: 'Start interactive chat mode',
      exclusive: ['prompt', 'prompt-file', 'payload', 'payload-file'],
    }),
    format: CANONICAL_FORMAT_FLAG,
    output: Flags.string({
      char: 'o',
      description:
        "Output format (legacy alias for --format in the 'mj ai' family; elsewhere -o is an output FILE path). "
        + 'Prefer --format.',
      options: ['compact', 'json', 'table'],
      default: 'compact',
    }),
    verbose: Flags.boolean({
      char: 'v',
      description: 'Show detailed execution information',
    }),
    timeout: Flags.integer({
      description: 'Cancel the run after this many milliseconds and exit with an error',
      default: 300000, // 5 minutes
    }),
  };

  async run(): Promise<void> {
    const { flags, metadata } = await this.parse(AgentsRun);
    const resolvedPrompt = flags['prompt-file']
      ? fs.readFileSync(flags['prompt-file'], 'utf-8').trim()
      : flags.prompt;

    const hasPayload = flags.payload !== undefined || flags['payload-file'] !== undefined;
    if (!resolvedPrompt && !hasPayload && !flags.chat) {
      this.error('One of --prompt, --prompt-file, --payload, --payload-file or --chat is required');
    }

    // --chat is a REPL that reads stdin turn by turn: interactive by nature, with no
    // flag that could stand in for the conversation. Spawned or piped it would sit on
    // stdin forever, so refuse before loading anything and name the flag that does work
    // headlessly. Checked here — ahead of the service import — so the refusal costs
    // nothing and cannot be mistaken for a startup failure.
    if (flags.chat) {
      try {
        requireInteractive(
          'Interactive chat mode',
          'Use --prompt "<your prompt>" for a single non-interactive execution, or re-run --chat at an interactive terminal.'
        );
      } catch (error) {
        FailOnNonInteractive(this, error);
      }
    }

    const { AgentService, OutputFormatter, ConversationService, CloseMJProvider, FlushStdout, ReadAgentPayload } = await import('@memberjunction/ai-cli');

    let payload: Record<string, unknown> | undefined;
    try {
      payload = ReadAgentPayload({ Json: flags.payload, FilePath: flags['payload-file'] });
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error));
    }

    const service = new AgentService();
    const format = ResolveLegacyFormat({
      Format: flags.format,
      Legacy: flags.output as 'compact' | 'json' | 'table',
      LegacyDefault: 'compact' as const,
      LegacyWasExplicit: metadata.flags.output?.setFromDefault === false,
      Map: AI_FORMAT_MAP,
    });
    const formatter = new OutputFormatter(format);

    let exitCode = 0;
    const isJson = format === 'json';
    const spinner = !flags.chat && !isJson ? ora() : null;

    try {
      if (flags.chat) {
        const conversationService = new ConversationService();
        await conversationService.startChat(flags.agent, undefined, {
          verbose: flags.verbose,
          timeout: flags.timeout,
        });
      } else {
        // Single execution
        spinner?.start(`Executing agent: ${flags.agent}`);

        const result = await service.executeAgent(flags.agent, resolvedPrompt ?? '', {
          verbose: flags.verbose,
          timeout: flags.timeout,
          SuppressProgress: isJson,
          Payload: payload,
        });

        spinner?.stop();
        this.log(formatter.formatAgentResult(result));

        if (!result.success) {
          exitCode = 1;
        }
      }
    } catch (error) {
      spinner?.fail(`Failed to execute agent: ${flags.agent}`);
      this.error(error as Error);
    } finally {
      await CloseMJProvider().catch(() => {});
    }

    await FlushStdout();
    if (exitCode !== 0) {
      this.exit(exitCode);
    }
    if (!flags.chat) {
      setImmediate(() => process.exit(0));
    }
  }
}