import { Type } from '@angular/core';
import { LogError } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { AppShellLayout, BaseApplication } from '@memberjunction/ng-base-application';
import { BaseAppShellRegion } from './app-shell-region';

/** An application's layout with its region keys turned into component classes. */
export interface ResolvedAppShellLayout {
  TopRegionType: Type<BaseAppShellRegion> | null;
  BottomRegionType: Type<BaseAppShellRegion> | null;
  TabStripHidden: boolean;
}

/** Stock Explorer: no regions, workspace tab strip. */
export const STOCK_APP_SHELL_LAYOUT: Readonly<ResolvedAppShellLayout> = {
  TopRegionType: null,
  BottomRegionType: null,
  TabStripHidden: false,
};

/**
 * Asks the application for its shell layout and resolves each region key through ClassFactory.
 * Application code must never take the shell down: a hook that throws means stock chrome, and
 * a key with no registration means stock for that piece. Both are logged with the application
 * name so the cause is findable.
 */
export async function ResolveAppShellLayout(app: BaseApplication | null): Promise<ResolvedAppShellLayout> {
  if (!app) {
    return { ...STOCK_APP_SHELL_LAYOUT };
  }
  let layout: AppShellLayout | null;
  try {
    layout = await app.GetShellLayout();
  } catch (error) {
    LogError(`Application "${app.Name}": GetShellLayout threw; using the stock shell. ${error instanceof Error ? error.message : String(error)}`);
    return { ...STOCK_APP_SHELL_LAYOUT };
  }
  if (!layout) {
    return { ...STOCK_APP_SHELL_LAYOUT };
  }
  const [topRegionType, bottomRegionType] = await Promise.all([
    resolveRegion(app, 'TopRegion', layout.TopRegion),
    resolveRegion(app, 'BottomRegion', layout.BottomRegion),
  ]);
  return {
    TopRegionType: topRegionType,
    BottomRegionType: bottomRegionType,
    TabStripHidden: layout.TabStrip === 'hidden',
  };
}

async function resolveRegion(
  app: BaseApplication,
  slot: 'TopRegion' | 'BottomRegion',
  key: string | undefined
): Promise<Type<BaseAppShellRegion> | null> {
  if (!key) {
    return null;
  }
  const registration = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseAppShellRegion, key);
  if (!registration?.SubClass) {
    LogError(`Application "${app.Name}": ${slot} key "${key}" has no BaseAppShellRegion registration; using the stock shell for that region.`);
    return null;
  }
  return registration.SubClass;
}
