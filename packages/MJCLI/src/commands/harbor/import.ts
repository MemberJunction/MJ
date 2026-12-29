import { Args, Command, Flags } from '@oclif/core';

export default class HarborImport extends Command {
  static description = 'Inertly import a Harbor task bundle into an MJ: Tests Configuration mapping JSON (zero execution).';

  static examples = [
    '<%= config.bin %> <%= command.id %> ./my-harbor-task',
    '<%= config.bin %> <%= command.id %> ./task.tar.gz --out ./mj-test-mapping.json',
    '<%= config.bin %> <%= command.id %> ./my-harbor-task --include-previews --json',
  ];

  static args = {
    path: Args.string({
      description: 'Path to a Harbor bundle directory, .tar, or .tar.gz archive',
      required: true,
    }),
  };

  static flags = {
    out: Flags.string({
      char: 'o',
      description: 'Write the resulting MJ: Tests mapping JSON to this file path',
    }),
    'include-previews': Flags.boolean({
      description: 'Include truncated UTF-8 text previews for bundle files',
      default: false,
    }),
    'require-pinned-image': Flags.boolean({
      description: 'Fail import if sandbox.image is not pinned with @sha256:<64-hex>',
      default: false,
    }),
    'require-air-gapped': Flags.boolean({
      description: 'Fail import if sandbox.network_policy is not "none"',
      default: false,
    }),
    json: Flags.boolean({
      description: 'Output full JSON import result',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { HarborCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(HarborImport);
    const cmd = new HarborCommand();
    const result = cmd.Import(args.path, {
      OutputPath: flags.out,
      IncludePreviews: flags['include-previews'],
      RequirePinnedImage: flags['require-pinned-image'],
      RequireAirGappedNetwork: flags['require-air-gapped'],
    });
    if (flags.json) {
      this.log(JSON.stringify(result, null, 2));
    } else {
      this.log(cmd.FormatReport(result));
      if (flags.out && result.Validation.IsValid) {
        this.log(`Wrote MJ: Tests mapping to ${flags.out}`);
      }
    }
    if (!result.Validation.IsValid) {
      this.exit(1);
    }
  }
}
