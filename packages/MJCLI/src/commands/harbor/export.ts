import { Args, Command, Flags } from '@oclif/core';

export default class HarborExport extends Command {
  static description = 'Export an MJ: Tests Harbor configuration JSON into a deterministic, path-safe Harbor task bundle directory.';

  static examples = [
    '<%= config.bin %> <%= command.id %> ./mj-test-mapping.json --out ./exported-bundle',
    '<%= config.bin %> <%= command.id %> ./mj-test-mapping.json --out ./exported-bundle --network-policy none',
  ];

  static args = {
    input: Args.string({
      description: 'JSON file containing Name and Configuration.harbor metadata',
      required: true,
    }),
  };

  static flags = {
    out: Flags.string({
      char: 'o',
      description: 'Target directory where the Harbor task bundle will be written',
      required: true,
    }),
    'network-policy': Flags.string({
      description: 'Sandbox network policy written to task.toml (none, restricted, allow)',
      options: ['none', 'restricted', 'allow'],
      default: 'none',
    }),
  };

  async run(): Promise<void> {
    const { HarborCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(HarborExport);
    const networkPolicy = flags['network-policy'] as 'none' | 'restricted' | 'allow';
    const cmd = new HarborCommand();
    const bundle = cmd.Export(args.input, flags.out, {
      NetworkPolicy: networkPolicy,
    });
    this.log(`Exported Harbor bundle "${bundle.Manifest.Task.Id}" to ${flags.out}`);
    this.log(`  Digest: ${bundle.TaskDigestSha256}`);
    this.log(`  Files:  ${bundle.Files.length} (${bundle.TotalBytes} bytes)`);
  }
}
