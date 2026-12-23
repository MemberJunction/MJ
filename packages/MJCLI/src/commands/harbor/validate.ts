import { Args, Command, Flags } from '@oclif/core';

export default class HarborValidate extends Command {
  static description = 'Inertly validate a Harbor task bundle (directory, .tar, or .tar.gz) with zero execution.';

  static examples = [
    '<%= config.bin %> <%= command.id %> ./my-harbor-task',
    '<%= config.bin %> <%= command.id %> ./task.tar.gz --require-pinned-image --require-air-gapped',
    '<%= config.bin %> <%= command.id %> ./my-harbor-task --json',
  ];

  static args = {
    path: Args.string({
      description: 'Path to a Harbor bundle directory, .tar, or .tar.gz archive',
      required: true,
    }),
  };

  static flags = {
    'require-pinned-image': Flags.boolean({
      description: 'Fail validation if sandbox.image is not pinned with @sha256:<64-hex>',
      default: false,
    }),
    'require-air-gapped': Flags.boolean({
      description: 'Fail validation if sandbox.network_policy is not "none"',
      default: false,
    }),
    json: Flags.boolean({
      description: 'Output full JSON validation report',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { HarborCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(HarborValidate);
    const cmd = new HarborCommand();
    const result = cmd.Validate(args.path, {
      RequirePinnedImage: flags['require-pinned-image'],
      RequireAirGappedNetwork: flags['require-air-gapped'],
    });
    if (flags.json) {
      this.log(JSON.stringify(result.Validation, null, 2));
    } else {
      this.log(cmd.FormatReport(result));
    }
    if (!result.Validation.IsValid) {
      this.exit(1);
    }
  }
}
