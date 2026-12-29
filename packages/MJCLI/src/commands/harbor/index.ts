import { Command } from '@oclif/core';

export default class HarborIndex extends Command {
  static description = 'Inertly validate, import, export, and parse rewards for Harbor task bundles.';

  async run(): Promise<void> {
    this.log('Harbor interop commands (inert — zero untrusted code execution):');
    this.log('  mj harbor validate <path>            - Validate a Harbor bundle directory, .tar, or .tar.gz');
    this.log('  mj harbor import <path>              - Map a validated Harbor bundle to MJ: Tests Configuration');
    this.log('  mj harbor export <json> --out <dir>  - Export an MJ: Tests Harbor mapping into a bundle directory');
    this.log('  mj harbor reward <file>              - Safely parse a reward.json or reward.txt file');
  }
}
