import { NgModule } from '@angular/core';
import { MJPageBodyComponent, MJPageHeaderComponent, MJPageLayoutComponent } from '@memberjunction/ng-ui-components';
import { MessagingBotListComponent } from '@memberjunction/ng-messaging-bots';
import { AgentRelayTeamsResourceComponent } from './AgentRelay/agent-relay-teams-resource.component';
import { AgentRelaySlackResourceComponent } from './AgentRelay/agent-relay-slack-resource.component';

/** AgentRelayDashboardsModule — the Agent Relay app: the Microsoft Teams page and the Slack page. */
@NgModule({
  declarations: [AgentRelayTeamsResourceComponent, AgentRelaySlackResourceComponent],
  imports: [MJPageLayoutComponent, MJPageHeaderComponent, MJPageBodyComponent, MessagingBotListComponent],
  exports: [AgentRelayTeamsResourceComponent, AgentRelaySlackResourceComponent],
})
export class AgentRelayDashboardsModule { }
