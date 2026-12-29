/** Whether the workspace tab strip shows while this application is active. */
export type AppShellTabStrip = 'workspace' | 'hidden';

/**
 * An application's own shell chrome. Every key is optional. An omitted key means
 * "stock Explorer for that piece".
 */
export interface AppShellLayout {
  /**
   * ClassFactory key of a BaseAppShellRegion subclass (from @memberjunction/ng-explorer-core)
   * that replaces the stock header. Replacing the header also removes the stock mobile nav
   * drawer, which is reachable only from the stock header. The component must render exactly
   * one banner landmark.
   */
  TopRegion?: string;
  /**
   * ClassFactory key of a BaseAppShellRegion subclass rendered after the main region, for
   * example a phone tab bar or a footer. Must not render a banner or a main landmark.
   */
  BottomRegion?: string;
  /** Default 'workspace'. 'hidden' hides the workspace tab strip. Open tabs are kept. */
  TabStrip?: AppShellTabStrip;
}
