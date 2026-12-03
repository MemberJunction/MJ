import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `teams` domain (`mj teams usage`). */
export default class TeamsUsage extends DomainUsageCommand {
  static description = 'Show usage, flags, examples, and runtime hints for every `mj teams` command.';
  protected Domain = 'teams';
}
