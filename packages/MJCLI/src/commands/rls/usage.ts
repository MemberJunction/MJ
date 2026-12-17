import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `rls` domain (`mj rls usage`). */
export default class RlsUsage extends DomainUsageCommand {
  static description = 'Show usage, flags, examples, and runtime hints for every `mj rls` command.';
  protected Domain = 'rls';
}
