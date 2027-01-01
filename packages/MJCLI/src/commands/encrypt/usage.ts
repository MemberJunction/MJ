import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `encrypt` domain (`mj encrypt usage`). */
export default class EncryptUsage extends DomainUsageCommand {
  static description = 'Show usage, flags, examples, and runtime hints for every `mj encrypt` command.';
  protected Domain = 'encrypt';
}
