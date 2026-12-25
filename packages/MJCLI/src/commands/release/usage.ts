import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `release` domain (`mj release usage`). */
export default class ReleaseUsage extends DomainUsageCommand {
  static description = 'Show usage, flags, examples, and runtime hints for every `mj release` command.';
  protected Domain = 'release';
}
