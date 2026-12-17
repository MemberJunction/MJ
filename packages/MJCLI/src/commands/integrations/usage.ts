import { DomainUsageCommand } from '../../lib/domain-usage-command.js';

/** Tier-2 usage for the `integrations` domain (`mj integrations usage`). */
export default class IntegrationsUsage extends DomainUsageCommand {
    static description = 'Show usage, flags, examples, and runtime hints for every `mj integrations` command.';
    protected Domain = 'integrations';
}
