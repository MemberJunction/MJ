import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `harbor` domain (`mj harbor usage`). */
export default class HarborUsage extends DomainUsageCommand {
    static description = 'Show usage, flags, examples, and safety hints for every `mj harbor` command.';
    protected Domain = 'harbor';
}
