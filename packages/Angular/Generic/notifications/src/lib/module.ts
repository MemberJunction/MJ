import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { OSNotificationPermissionBannerComponent } from './os-notification-permission-banner.component';

@NgModule({
  declarations: [
  ],
  imports: [
    CommonModule,
    OSNotificationPermissionBannerComponent
  ],
  exports: [
    OSNotificationPermissionBannerComponent
  ]
})
export class MJNotificationsModule { }