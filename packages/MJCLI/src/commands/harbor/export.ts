import { Args, Command, Flags } from '@oclif/core';

export default class HarborExport extends Command {
  static description = 'Export an MJ: Tests Harbor configuration JSON into a new or empty Harbor task bundle directory (does not carry original bundle files).';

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
      description: 'New or empty target directory where the Harbor task bundle will be written (non-empty directories are refused; nothing is deleted)',
      required: true,
    }),
    'network-policy': Flags.string({
      description: 'Override sandbox network policy written to task.toml (none, restricted, allow); defaults to mapping policy or "none"',
      options: ['none', 'restricted', 'allow'],
    }),
  };

  async run(): Promise<void> {
    const { HarborCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(HarborExport);
    const networkPolicy = flags['network-policy'] as 'none' | 'restricted' | 'allow' | undefined;
    const cmd = new HarborCommand();
    const bundle = cmd.Export(
      args.input,
      flags.out,
      networkPolicy !== undefined ? { NetworkPolicy: networkPolicy } : {},
    );
    this.log(`Exported Harbor bundle "${bundle.Manifest.Task.Id}" to ${flags.out}`);
    this.log(`  Digest: ${bundle.TaskDigestSha256}`);
    this.log(`  Files:  ${bundle.Files.length} (${bundle.TotalBytes} bytes)`);
    for (const warning of bundle.Warnings) {
      this.warn(`${warning.Code}: ${warning.Message}`);
    }
  }
}
