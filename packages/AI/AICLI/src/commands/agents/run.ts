import { Command, Flags } from '@oclif/core';
import * as fs from 'node:fs';
import chalk from 'chalk';
import ora from 'ora-classic';
import { AgentService } from '../../services/AgentService';
import { ConversationService } from '../../services/ConversationService';
import { ValidationService } from '../../services/ValidationService';
import { ReadAgentPayload } from '../../lib/agent-payload';
import { OutputFormatter } from '../../lib/output-formatter';
import { CloseMJProvider } from '../../lib/mj-provider';

export default class AgentsRun extends Command {
  static description = 'Execute AI agents with custom prompts';

  static examples = [
    '<%= config.bin %> <%= command.id %> -a "Demo Loop Agent" -p "Hello world"',
    '<%= config.bin %> <%= command.id %> -a "Demo Loop Agent" --chat',
    '<%= config.bin %> <%= command.id %> -a "Demo Loop Agent" -p "Get weather" --verbose',
    `<%= config.bin %> <%= command.id %> -a "My Flow Agent" --payload '{"topic":"Q3 results"}'`,
    '<%= config.bin %> <%= command.id %> --output=json',
  ];

  static flags = {
    agent: Flags.string({
      char: 'a',
      description: 'Name of the AI agent to execute',
      required: false
    }),
    prompt: Flags.string({
      char: 'p', 
      description: 'Prompt text to send to the agent',
      exclusive: ['prompt-file']
    }),
    'prompt-file': Flags.string({
      char: 'f',
      description: 'Path to a file containing the prompt text to send to the agent',
      exclusive: ['prompt']
    }),
    payload: Flags.string({
      description: 'JSON object the run starts with. This is how a Flow agent gets its inputs; no prompt is needed',
      exclusive: ['payload-file', 'chat']
    }),
    'payload-file': Flags.string({
      description: 'Path to a file containing the JSON payload',
      exclusive: ['payload', 'chat']
    }),
    chat: Flags.boolean({
      char: 'c',
      description: 'Start interactive conversation mode'
    }),
    verbose: Flags.boolean({
      char: 'v',
      description: 'Show detailed execution information'
    }),
    timeout: Flags.integer({
      description: 'Cancel the run after this many milliseconds and exit with an error',
      default: 300000
    }),
    'dry-run': Flags.boolean({
      description: 'Validate without executing'
    }),
    output: Flags.string({
      description: 'Output format',
      options: ['compact', 'json', 'table'],
      default: 'compact'
    })
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(AgentsRun);
    const spinner = ora();

    try {
      const resolvedPrompt = flags['prompt-file']
        ? fs.readFileSync(flags['prompt-file'], 'utf-8').trim()
        : flags.prompt;
      const payload = ReadAgentPayload({ Json: flags.payload, FilePath: flags['payload-file'] });

      // Validate inputs
      const validator = new ValidationService();
      const outputFormat = validator.validateOutputFormat(flags.output);
      const timeout = validator.validateTimeout(flags.timeout);
      
      await validator.ValidateAgentInput(flags.agent, resolvedPrompt, flags.chat, payload !== undefined);

      // Show available agents if none specified
      if (!flags.agent) {
        spinner.start('Loading available agents...');
        
        const agentService = new AgentService();
        await agentService.initialize();
        
        const agents = await agentService.listAgents();
        spinner.stop();
        
        const formatter = new OutputFormatter(outputFormat);
        this.log(formatter.formatAgentList(agents));
        return;
      }

      if (flags['dry-run']) {
        spinner.start('Validating agent and configuration...');
        
        const agentService = new AgentService();
        await agentService.initialize();
        
        // Try to find the agent to validate it exists
        const agent = await agentService.findAgent(flags.agent);
        spinner.stop();
        
        if (!agent) {
          this.error(`Agent "${flags.agent}" not found. Use 'mj-ai agents:list' to see available agents.`);
        }
        
        this.log(chalk.green('✓ Validation passed - dry run complete'));
        this.log(chalk.dim(`Agent: ${flags.agent}`));
        if (resolvedPrompt) {
          this.log(chalk.dim(`Prompt: ${resolvedPrompt.substring(0, 100)}${resolvedPrompt.length > 100 ? '...' : ''}`));
        }
        if (payload) {
          this.log(chalk.dim(`Payload fields: ${Object.keys(payload).join(', ') || '(none)'}`));
        }
        this.log(chalk.dim(`Mode: ${flags.chat ? 'Interactive chat' : 'Single execution'}`));
        this.log(chalk.dim(`Timeout: ${timeout}ms`));
        return;
      }

      // Execute agent in chat mode
      if (flags.chat) {
        const conversationService = new ConversationService();
        await conversationService.startChat(flags.agent, resolvedPrompt, {
          verbose: flags.verbose,
          timeout: timeout
        });
        return;
      }

      // Execute agent once, with a prompt, a payload or both
      if (!resolvedPrompt && !payload) {
        this.error('Prompt or payload is required for non-interactive mode. Use --chat for interactive mode, or provide --prompt, --prompt-file, --payload or --payload-file.');
      }

      spinner.start(`Executing agent: ${flags.agent}...`);
      
      const agentService = new AgentService();
      await agentService.initialize();
      
      const result = await agentService.executeAgent(flags.agent, resolvedPrompt ?? '', {
        verbose: flags.verbose,
        timeout: timeout,
        Payload: payload
      });

      spinner.stop();

      const formatter = new OutputFormatter(outputFormat);
      this.log(formatter.formatAgentResult(result));

      // Clean up resources
      await this.cleanup();
      
      // Exit with error code if execution failed
      if (!result.success) {
        this.exit(1);
      }
      
      // Force exit after successful completion
      setImmediate(() => process.exit(0));

    } catch (error: any) {
      await this.cleanup();
      if (spinner.isSpinning) {
        spinner.fail('Operation failed');
      }
      
      // If it's a formatted error message, show it cleanly
      if (error.message.startsWith('❌')) {
        this.log(error.message);
        if (flags.verbose && error.stack) {
          this.log('\nStack trace:');
          this.log(error.stack);
        }
        this.exit(1);
      } else {
        // Show stack trace in verbose mode
        if (flags.verbose && error.stack) {
          this.error(error.stack);
        } else {
          this.error(error.message);
        }
      }
    } finally {
      await this.cleanup();
    }
  }

  private async cleanup(): Promise<void> {
    try {
      await CloseMJProvider();
    } catch {
      // Ignore cleanup errors to not interfere with main execution
    }
  }
}