import { Args, Command, Flags } from '@oclif/core';

export default class HarborReward extends Command {
  static description = 'Safely parse a Harbor reward.json or reward.txt file without executing any code.';

  static examples = [
    '<%= config.bin %> <%= command.id %> ./logs/verifier/reward.json',
    '<%= config.bin %> <%= command.id %> ./logs/verifier/reward.txt --threshold 0.8 --json',
  ];

  static args = {
    file: Args.string({
      description: 'Path to reward.json or reward.txt',
      required: true,
    }),
  };

  static flags = {
    threshold: Flags.string({
      description: 'Optional numeric pass threshold when "passed" is omitted',
    }),
    json: Flags.boolean({
      description: 'Output full JSON parse result',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { HarborCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(HarborReward);
    const passThreshold = flags.threshold !== undefined ? Number(flags.threshold) : undefined;
    if (passThreshold !== undefined && !Number.isFinite(passThreshold)) {
      this.error('Flag --threshold must be a finite number.');
    }
    const outcome = new HarborCommand().ParseReward(args.file, { PassThreshold: passThreshold });
    if (flags.json) {
      this.log(JSON.stringify(outcome, null, 2));
    } else if (outcome.Ok && outcome.Reward) {
      this.log(`Reward (${outcome.Reward.Format}): ${outcome.Reward.Aggregate} [${outcome.Reward.Passed ? 'PASSED' : 'FAILED'}]`);
      for (const [key, score] of Object.entries(outcome.Reward.Subscores)) {
        this.log(`  ${key}: ${score}`);
      }
      for (const warn of outcome.Reward.Warnings) {
        this.warn(warn);
      }
    } else {
      this.error(outcome.Error ?? 'Failed to parse reward file.');
    }
    if (!outcome.Ok) {
      this.exit(1);
    }
  }
}
