import { Args, Command, Flags } from '@oclif/core';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import * as net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import chalk from 'chalk';
import ora from 'ora-classic';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The .env settings that give agents a model to run on: an API key, or a subscription used through its CLI. */
const AI_ACCESS_VARS = [
  'AI_CLI_SUBSCRIPTIONS',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
] as const;

interface ResolvedPorts {
  apiPort: string;
  dbPort: string;
  explorerPort: string;
}

export default class AgentInit extends Command {
  static description =
    'Initialize a MemberJunction Citizen Agent Builder environment in the current or specified directory, including Docker setup.';

  static aliases = ['ai:agents:init'];

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-agent-workspace',
    '<%= config.bin %> <%= command.id %> --no-start',
    '<%= config.bin %> <%= command.id %> --start',
    '<%= config.bin %> <%= command.id %> --app https://github.com/example-org/sample-open-app',
  ];

  static args = {
    dir: Args.string({
      description: 'Target directory for the agent builder environment (default: current directory).',
      required: false,
      default: '.',
    }),
  };

  static flags = {
    force: Flags.boolean({
      char: 'f',
      description: 'Overwrite existing files in target directory if they already exist.',
      default: false,
    }),
    start: Flags.boolean({
      char: 's',
      description:
        'Start Docker containers and run bootstrap immediately after initialization (starts automatically when an LLM API key or AI subscription is configured; otherwise skips startup until you add one unless --start is passed; pass --no-start to always skip).',
      default: true,
      allowNo: true,
    }),
    app: Flags.string({
      description: 'Open App Git URL to install for business context (default: More Cheese).',
    }),
    'skip-docker-check': Flags.boolean({
      description:
        'Skip the Docker availability check and assume Docker is running (the stack still starts when --start is passed or an LLM API key or AI subscription is configured, unless --no-start is passed).',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { args, flags, metadata } = await this.parse(AgentInit);
    const targetDir = path.resolve(process.cwd(), args.dir);

    this.log(chalk.bold.cyan('\n🚀 MemberJunction Citizen Agent Builder\n'));

    // 1. Resolve template directory
    const templateDir = this.resolveTemplateDir();
    if (!templateDir) {
      this.error(
        chalk.red('✗ Citizen Agent Builder template assets could not be located.\n') +
          'Please ensure @memberjunction/cli is properly installed.'
      );
    }

    // 2. Check Docker availability & attempt auto-launch if stopped on macOS. --skip-docker-check
    //    skips the probe and ASSUMES Docker is available (remote daemon, colima, Podman shim...);
    //    it must not decide Docker is absent, or the stack never starts for exactly those users.
    const dockerAvailable = flags['skip-docker-check'] ? true : this.ensureDockerRunning();

    // 3. Ensure target directory exists
    if (!existsSync(targetDir)) {
      mkdirSync(targetDir, { recursive: true });
    }

    // 4. Check for existing files
    const agentsMdPath = path.join(targetDir, 'AGENTS.md');
    if (existsSync(agentsMdPath) && !flags.force) {
      this.log(
        chalk.yellow(
          `Target directory '${targetDir}' already contains AGENTS.md.\nUse --force to overwrite existing files.\n`
        )
      );
      return;
    }

    // 5. Scaffold files
    const envPath = path.join(targetDir, '.env');
    const spinner = ora('Scaffolding agent builder workspace...').start();
    try {
      cpSync(templateDir, targetDir, { recursive: true });
      this.ensureExecutableScripts(path.join(targetDir, 'scripts'));

      // Create .env from .env.example if missing
      const envExamplePath = path.join(targetDir, '.env.example');
      if (existsSync(envExamplePath) && !existsSync(envPath)) {
        copyFileSync(envExamplePath, envPath);
      }

      if (existsSync(envPath)) {
        // Pin the workspace to this CLI's own release. docker-compose.yml requires MJ_VERSION: the
        // container installs this exact CLI and passes it to `mj install --tag`, so the stack cannot
        // drift onto whatever npm's `latest` or the newest GitHub release happens to be.
        this.upsertEnvValue(envPath, 'MJ_VERSION', this.cliVersion());

        // Set a workspace-unique COMPOSE_PROJECT_NAME so multiple Citizen Builder workspaces on one
        // machine don't collide on Docker container/volume names.
        const slug =
          path
            .basename(targetDir)
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'citizen';
        this.upsertEnvValue(envPath, 'COMPOSE_PROJECT_NAME', `mj-${slug}`);

        // If a custom app URL was supplied, point the workspace at it
        if (flags.app) {
          this.upsertEnvValue(envPath, 'OPEN_APP_INSTALL_URL', flags.app);
        }
      }

      spinner.succeed(chalk.green('Workspace scaffolded successfully!'));
    } catch (err: unknown) {
      spinner.fail(chalk.red('Failed to scaffold workspace.'));
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.error(errorMsg);
    }

    // 6. Check Docker resources & port conflicts
    if (!flags['skip-docker-check']) {
      if (dockerAvailable) {
        this.checkDockerMemory();
      }
      await this.checkPortsAvailable(targetDir);
    }

    // 7. Start Docker only when explicitly requested with --start, or when an LLM API key or AI
    //    subscription is already configured in .env or process.env (unless --no-start was passed).
    const startExplicit = metadata.flags.start?.setFromDefault !== true;
    const hasAiAccess = this.hasConfiguredAiAccess(envPath);
    const shouldStart = startExplicit ? flags.start : hasAiAccess;

    if (shouldStart && dockerAvailable) {
      this.startEnvironment(targetDir);
    } else {
      if (!dockerAvailable && !flags['skip-docker-check']) {
        this.printDockerInstallInstructions();
      } else if (dockerAvailable && !startExplicit && !hasAiAccess) {
        this.log(
          chalk.yellow(
            '\n⏸️  Skipping automatic Docker startup because no LLM API key or AI subscription is configured yet (pass --start to start anyway).'
          )
        );
      }
      this.printNextSteps(targetDir, dockerAvailable);
    }
  }

  private ensureExecutableScripts(scriptsDir: string): void {
    if (!existsSync(scriptsDir)) {
      return;
    }
    for (const entry of readdirSync(scriptsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.sh')) {
        chmodSync(path.join(scriptsDir, entry.name), 0o755);
      }
    }
  }

  private hasConfiguredAiAccess(envPath: string): boolean {
    for (const key of AI_ACCESS_VARS) {
      if (process.env[key]?.trim()) {
        return true;
      }
    }
    if (!existsSync(envPath)) {
      return false;
    }
    const content = readFileSync(envPath, 'utf8');
    for (const key of AI_ACCESS_VARS) {
      const match = content.match(new RegExp(`^${key}=(.+)$`, 'm'));
      if (match) {
        const val = match[1].trim().replace(/^["']|["']$/g, '').trim();
        if (val.length > 0) {
          return true;
        }
      }
    }
    return false;
  }

  private readPortsFromEnv(targetDir: string): ResolvedPorts {
    let apiPort = '4000';
    let dbPort = '1433';
    let explorerPort = '4202';
    const envPath = path.join(targetDir, '.env');
    if (existsSync(envPath)) {
      const content = readFileSync(envPath, 'utf8');
      const apiMatch = content.match(/^API_PORT=(\d+)/m);
      if (apiMatch) apiPort = apiMatch[1];
      const dbMatch = content.match(/^DB_PORT=(\d+)/m);
      if (dbMatch) dbPort = dbMatch[1];
      const explorerMatch = content.match(/^EXPLORER_PORT=(\d+)/m);
      if (explorerMatch) explorerPort = explorerMatch[1];
    }
    return { apiPort, dbPort, explorerPort };
  }

  private checkDockerMemory(): void {
    try {
      const memBytesRaw = execSync("docker info --format '{{.MemTotal}}'", {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim();
      const memBytes = Number(memBytesRaw);
      if (!Number.isFinite(memBytes) || memBytes <= 0) {
        return;
      }
      const memGb = (memBytes / (1024 * 1024 * 1024)).toFixed(1);
      const minRecommendedBytes = 8 * 1024 * 1024 * 1024; // 8 GB
      const multiStackSafeBytes = 16 * 1024 * 1024 * 1024; // 16 GB

      if (memBytes < minRecommendedBytes) {
        this.log(
          chalk.yellow(
            `⚠️  Docker has ${memGb} GB RAM allocated. SQL Server + MJAPI + MJExplorer recommend at least 8–12 GB RAM in Docker Desktop settings.`
          )
        );
        return;
      }

      if (memBytes < multiStackSafeBytes) {
        const runningRaw = execSync('docker ps -q', {
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .toString()
          .trim();
        const runningContainers = runningRaw ? runningRaw.split(/\r?\n/).filter(Boolean) : [];
        if (runningContainers.length > 0) {
          this.log(
            chalk.yellow(
              `⚠️  Docker has ${memGb} GB RAM allocated and ${runningContainers.length} container(s) already running. Running multiple stacks in < 16 GB RAM may OOM-kill SQL Server or MJAPI (stop unused stacks with 'docker compose stop').`
            )
          );
        }
      }
    } catch {
      // Ignore if docker info / docker ps is unsupported
    }
  }

  private async checkPortsAvailable(targetDir: string): Promise<void> {
    const { apiPort, dbPort, explorerPort } = this.readPortsFromEnv(targetDir);
    const envPath = path.join(targetDir, '.env');

    const portsToCheck: Array<{ port: number; envVar: string; label: string }> = [
      { port: Number(dbPort), envVar: 'DB_PORT', label: 'SQL Server' },
      { port: Number(apiPort), envVar: 'API_PORT', label: 'MJAPI' },
      { port: Number(explorerPort), envVar: 'EXPLORER_PORT', label: 'MJExplorer' },
    ];

    for (const item of portsToCheck) {
      const available = await this.isPortAvailable(item.port);
      if (!available) {
        const replacement = await this.findAvailablePort(item.port + 1);
        if (replacement && existsSync(envPath)) {
          this.upsertEnvValue(envPath, item.envVar, String(replacement));
          this.log(
            chalk.yellow(
              `⚠️  Port ${item.port} (${item.label}) is already in use on localhost. Automatically set ${item.envVar}=${replacement} in .env.`
            )
          );
        } else {
          this.log(
            chalk.yellow(
              `⚠️  Port ${item.port} (${item.label}) is already in use on localhost. Update ${item.envVar} in .env before starting Docker if needed.`
            )
          );
        }
      }
    }
  }

  private async findAvailablePort(startPort: number): Promise<number | null> {
    for (let port = startPort; port < startPort + 50; port++) {
      if (await this.isPortAvailable(port)) {
        return port;
      }
    }
    return null;
  }

  private isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      // 1. First probe whether anything is already accepting connections on 127.0.0.1:port.
      //    On macOS/Windows, Docker Desktop's port proxy binds wildcard/IPv6 in a way that
      //    can allow net.createServer().listen(port, '127.0.0.1') to succeed even when
      //    Docker has already allocated the port.
      const socket = net.createConnection({ port, host: '127.0.0.1' });
      socket.setTimeout(250);
      socket.once('connect', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('timeout', () => {
        socket.destroy();
        this.canBindPort(port).then(resolve);
      });
      socket.once('error', () => {
        socket.destroy();
        this.canBindPort(port).then(resolve);
      });
    });
  }

  private canBindPort(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.once('listening', () => {
        server.close(() => resolve(true));
      });
      server.listen(port, '0.0.0.0');
    });
  }

  /**
   * This CLI's own version, read from its package.json. Not `this.config.version`: that is the
   * version of whatever package root oclif resolved, which is this CLI only when the command runs
   * through the `mj` binary. Invoked programmatically it can be oclif's own, and a wrong pin here
   * would silently install an unrelated release into the container.
   */
  private cliVersion(): string {
    // Same depth from src/commands/agent and dist/commands/agent, and package.json always ships.
    const pkgPath = path.join(__dirname, '..', '..', '..', 'package.json');
    const pkg: { name?: string; version?: string } = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.name !== '@memberjunction/cli' || !pkg.version) {
      throw new Error(`Could not determine the @memberjunction/cli version from ${pkgPath}`);
    }
    return pkg.version;
  }

  /**
   * Set `key=value` in a dotenv file: replace the active assignment if there is one, otherwise
   * append it. Commented-out example lines are left untouched.
   */
  private upsertEnvValue(envPath: string, key: string, value: string): void {
    const content = readFileSync(envPath, 'utf8');
    const assignment = `${key}=${value}`;
    const activeLine = new RegExp(`^${key}=.*$`, 'm');
    const updated = activeLine.test(content)
      ? content.replace(activeLine, () => assignment)
      : `${content}${content.endsWith('\n') ? '' : '\n'}${assignment}\n`;
    writeFileSync(envPath, updated, 'utf8');
  }

  private resolveTemplateDir(): string | null {
    // 1. Check bundled template ({src,dist}/init-templates/citizen-builder)
    const bundledPath = path.join(__dirname, '..', '..', 'init-templates', 'citizen-builder');
    if (existsSync(bundledPath)) {
      return bundledPath;
    }

    // 2. Check src template when running from dist in dev mode
    const bundledSrcPath = path.join(__dirname, '..', '..', '..', 'src', 'init-templates', 'citizen-builder');
    if (existsSync(bundledSrcPath)) {
      return bundledSrcPath;
    }

    // 3. Check monorepo root fallback (5 levels up from commands/agent)
    const monorepoRootPath = path.resolve(__dirname, '../../../../../citizen-builder');
    if (existsSync(monorepoRootPath)) {
      return monorepoRootPath;
    }

    return null;
  }

  private ensureDockerRunning(): boolean {
    // Step 1: Check if docker daemon is already responsive
    try {
      execSync('docker info', { stdio: 'ignore' });
      return true;
    } catch {
      // Daemon not answering
    }

    // Step 2: If macOS and Docker.app exists, try launching it automatically
    if (process.platform === 'darwin' && existsSync('/Applications/Docker.app')) {
      const launchSpinner = ora('Docker Desktop is installed but not running. Launching Docker Desktop...').start();
      try {
        execSync('open -a Docker', { stdio: 'ignore' });
        // Poll for up to 20 seconds for the daemon socket
        for (let i = 0; i < 20; i++) {
          try {
            execSync('docker info', { stdio: 'ignore' });
            launchSpinner.succeed(chalk.green('Docker Desktop started!'));
            return true;
          } catch {
            execSync('sleep 1');
          }
        }
        launchSpinner.warn(chalk.yellow('Docker Desktop is still initializing in the background.'));
        return false;
      } catch {
        launchSpinner.fail(chalk.yellow('Could not launch Docker Desktop automatically.'));
        return false;
      }
    }

    return false;
  }

  private startEnvironment(targetDir: string): void {
    const spinner = ora('Starting MemberJunction container stack (docker compose up -d)...').start();
    try {
      execSync('docker compose up -d', { cwd: targetDir, stdio: 'pipe' });
      spinner.succeed(chalk.green('Containers started!'));
    } catch (err: unknown) {
      spinner.fail(chalk.red('Failed to start containers.'));
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.error(errorMsg);
    }

    const { apiPort, dbPort, explorerPort } = this.readPortsFromEnv(targetDir);

    this.log(chalk.bold.cyan('\n🎉 Your MemberJunction local instance is running!'));
    this.log(`   API Endpoint:    ${chalk.green(`http://localhost:${apiPort}`)}`);
    this.log(`   Explorer UI:     ${chalk.green(`http://localhost:${explorerPort}`)}`);
    this.log(`   Database:        ${chalk.green(`localhost:${dbPort}`)} (DB: MemberJunction)`);
    this.log(`   Healthcheck:     ${chalk.gray(`http://localhost:${apiPort}/healthcheck`)}\n`);
    this.printCodingAgentInstructions();
  }

  private printDockerInstallInstructions(): void {
    this.log(chalk.yellow('\n⚠️  Docker Desktop is not installed or not running.'));
    this.log('MemberJunction Agent Builder requires Docker Desktop to run your local database and API.\n');
    this.log(chalk.bold('To install Docker Desktop:'));
    if (process.platform === 'darwin') {
      this.log('  • Download: ' + chalk.cyan('https://www.docker.com/products/docker-desktop'));
      this.log('  • Or install via Homebrew: ' + chalk.cyan('brew install --cask docker'));
    } else if (process.platform === 'win32') {
      this.log('  • Download: ' + chalk.cyan('https://www.docker.com/products/docker-desktop'));
    } else {
      this.log('  • Install Docker Engine: ' + chalk.cyan('https://docs.docker.com/engine/install/'));
    }
  }

  private printNextSteps(targetDir: string, dockerAvailable: boolean): void {
    const { apiPort, explorerPort } = this.readPortsFromEnv(targetDir);
    this.log(chalk.bold.white('\n📋 Next Steps:'));
    this.log(`1. Navigate to your workspace:\n   ${chalk.cyan(`cd ${path.relative(process.cwd(), targetDir) || '.'}`)}`);
    this.log(
      `2. In ${chalk.yellow('.env')}, set ${chalk.yellow('AI_CLI_SUBSCRIPTIONS')} to use your Claude, ChatGPT or Antigravity subscription, or add an LLM API key`
    );
    if (dockerAvailable) {
      this.log(`3. Start your local environment:\n   ${chalk.cyan('docker compose up -d')}`);
    } else {
      this.log(`3. Launch Docker Desktop and run:\n   ${chalk.cyan('docker compose up -d')}`);
    }
    this.log(
      `4. Once running, open MJExplorer at ${chalk.green(`http://localhost:${explorerPort}`)} (MJAPI: ${chalk.green(`http://localhost:${apiPort}`)})`
    );
    this.printCodingAgentInstructions();
  }

  private printCodingAgentInstructions(): void {
    this.log(chalk.bold.green('\n🤖 Ready to Build with your Coding Agent:'));
    this.log('Open your coding agent (Claude Code, Antigravity, Cursor, etc.) in this folder and simply say:');
    this.log(
      chalk.italic.white(
        '  "Build me an agent that scans for overdue invoices and prepares reminder emails."'
      )
    );
    this.log(
      chalk.gray(
        'Your coding agent will read AGENTS.md, author the declarative metadata, and test it against your local database!\n'
      )
    );
  }
}
