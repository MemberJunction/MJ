import { Command } from '@oclif/core';

export default class ReleaseIndex extends Command {
  static description = 'Deterministic release preparation commands driven by mj-release.json or mj-app.json.';

  async run(): Promise<void> {
    this.log('MemberJunction release commands:');
    this.log('  mj release metadata-migration [--dry-run] [--dir <path>] [--app-schema <schema>] [--json]');
    this.log('  mj release usage');
  }
}
