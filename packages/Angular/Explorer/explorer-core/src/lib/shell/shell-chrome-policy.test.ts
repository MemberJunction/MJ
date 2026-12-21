// Angular components in this package are partial-compiled — load the JIT compiler first
// (same convention as the other component suites in this node test environment).
import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { ApplyShellChromePolicy, BaseShellChromePolicy, ShellChromeFlags } from './shell-chrome-policy';
import { ShellComponent } from './shell.component';

/**
 * The shell's chrome policy: Instance Config is the ceiling, a host may narrow it per user.
 * Also pins the user-menu sizing rule, since a menu with no height limit was the reason the
 * bottom items were unreachable in a short window.
 */

const allOn: ShellChromeFlags = {
  searchBar: true, searchPreview: true, notifications: true, appSwitcher: true,
  appSwitcherStyle: 'auto', navBarApps: true, appNav: true, chatOverlay: true,
  activity: true, mobileNavActions: true, tabStrip: true, appConfigure: true,
  shiftClickOpensNewTab: true,
  recordOpenStyle: 'records'
};

class NoSearchPolicy extends BaseShellChromePolicy {
  public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
    return { ...flags, searchBar: false, searchPreview: false };
  }
}

describe('BaseShellChromePolicy', () => {
  it('the default policy changes nothing', () => {
    expect(ApplyShellChromePolicy(allOn, new BaseShellChromePolicy())).toEqual(allOn);
  });

  it('a host policy can narrow the chrome — the knowledge-base search hidden for one tenant', () => {
    const flags = ApplyShellChromePolicy(allOn, new NoSearchPolicy());
    expect(flags.searchBar).toBe(false);
    expect(flags.searchPreview).toBe(false);
    expect(flags.notifications).toBe(true);
    expect(flags.appNav).toBe(true);
  });

  it('a policy cannot widen past Instance Config — true from the policy never re-enables', () => {
    class WidenPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, searchBar: true, notifications: true, appSwitcher: true, appNav: true, chatOverlay: true };
      }
    }
    const ceiling: ShellChromeFlags = { ...allOn, searchBar: false, notifications: false, chatOverlay: false };
    const flags = ApplyShellChromePolicy(ceiling, new WidenPolicy());
    expect(flags.searchBar).toBe(false);
    expect(flags.notifications).toBe(false);
    expect(flags.chatOverlay).toBe(false);
    expect(flags.appSwitcher).toBe(true);
  });

  it('a host policy can hide the floating chat overlay for one audience — a learner portal that owns its own AI surface', () => {
    class NoOverlayPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, chatOverlay: false };
      }
    }
    const flags = ApplyShellChromePolicy(allOn, new NoOverlayPolicy());
    expect(flags.chatOverlay).toBe(false);
    // Only the overlay goes: the rest of the chrome is untouched.
    expect(flags.searchBar).toBe(true);
    expect(flags.notifications).toBe(true);
    expect(flags.appSwitcher).toBe(true);
  });

  it('hiding the app switcher keeps the header app buttons — a two-app product toggling member and admin views', () => {
    class NoSwitcherPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, appSwitcher: false };
      }
    }
    const flags = ApplyShellChromePolicy(allOn, new NoSwitcherPolicy());
    expect(flags.appSwitcher).toBe(false);
    expect(flags.navBarApps).toBe(true);
  });

  it('a host policy can hide the header app buttons on their own', () => {
    class NoNavBarAppsPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, navBarApps: false };
      }
    }
    const flags = ApplyShellChromePolicy(allOn, new NoNavBarAppsPolicy());
    expect(flags.navBarApps).toBe(false);
    expect(flags.appSwitcher).toBe(true);
  });

  it('a policy written before navBarApps existed keeps the header app buttons', () => {
    // A host compiled against the older interface builds its answer without the field; at runtime
    // that is simply a missing key.
    class OlderPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        const answer: ShellChromeFlags = { ...flags, appSwitcher: false };
        Reflect.deleteProperty(answer, 'navBarApps');
        return answer;
      }
    }
    const flags = ApplyShellChromePolicy(allOn, new OlderPolicy());
    expect(flags.appSwitcher).toBe(false);
    expect(flags.navBarApps).toBe(true);
  });

  it('a policy that sets the field to undefined narrows like any other boolean', () => {
    class UnresolvedPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        const answer: ShellChromeFlags = { ...flags };
        // What `flags.navBarApps && this.org?.allowsSwitching` yields while the org is still loading.
        Reflect.set(answer, 'navBarApps', undefined);
        return answer;
      }
    }
    expect(ApplyShellChromePolicy(allOn, new UnresolvedPolicy()).navBarApps).toBe(false);
  });

  it('a policy cannot turn the header app buttons back on past the baseline', () => {
    class WidenNavBarAppsPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, navBarApps: true };
      }
    }
    const flags = ApplyShellChromePolicy({ ...allOn, navBarApps: false }, new WidenNavBarAppsPolicy());
    expect(flags.navBarApps).toBe(false);
  });

  it.each(['activity', 'mobileNavActions', 'tabStrip', 'appConfigure', 'shiftClickOpensNewTab'] as const)(
    '%s is narrow-only, defaults to true when omitted by older policies, and narrows on undefined',
    (flag) => {
      // Narrow to false
      class NarrowPolicy extends BaseShellChromePolicy {
        public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
          return { ...flags, [flag]: false };
        }
      }
      expect(ApplyShellChromePolicy(allOn, new NarrowPolicy())[flag]).toBe(false);

      // Cannot widen back to true when baseline is false
      class WidenPolicy extends BaseShellChromePolicy {
        public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
          return { ...flags, [flag]: true };
        }
      }
      expect(ApplyShellChromePolicy({ ...allOn, [flag]: false }, new WidenPolicy())[flag]).toBe(false);

      // Legacy policy omitting the key keeps baseline true
      class LegacyPolicy extends BaseShellChromePolicy {
        public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
          const answer: ShellChromeFlags = { ...flags };
          Reflect.deleteProperty(answer, flag);
          return answer;
        }
      }
      expect(ApplyShellChromePolicy(allOn, new LegacyPolicy())[flag]).toBe(true);

      // Explicit undefined narrows to false
      class UndefinedPolicy extends BaseShellChromePolicy {
        public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
          const answer: ShellChromeFlags = { ...flags };
          Reflect.set(answer, flag, undefined);
          return answer;
        }
      }
      expect(ApplyShellChromePolicy(allOn, new UndefinedPolicy())[flag]).toBe(false);
    },
  );

  it('recordOpenStyle is not the policy\'s to change; appSwitcherStyle is', () => {
    class StylePolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, recordOpenStyle: 'classic', appSwitcherStyle: 'compact' };
      }
    }
    const flags = ApplyShellChromePolicy(allOn, new StylePolicy());
    expect(flags.recordOpenStyle).toBe('records');
    expect(flags.appSwitcherStyle).toBe('compact');
  });

  it('a throwing host policy leaves the Instance Config chrome unchanged instead of taking the shell down', () => {
    class BrokenPolicy extends BaseShellChromePolicy {
      public override Resolve(): ShellChromeFlags {
        throw new Error('plan lookup failed');
      }
    }
    const ceiling: ShellChromeFlags = { ...allOn, notifications: false };
    expect(() => ApplyShellChromePolicy(ceiling, new BrokenPolicy())).not.toThrow();
    expect(ApplyShellChromePolicy(ceiling, new BrokenPolicy())).toEqual(ceiling);
  });

  it('the policy receives a copy — mutating its argument does not leak into the baseline', () => {
    class MutatingPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        flags.searchBar = false;
        return flags;
      }
    }
    const baseline = { ...allOn };
    ApplyShellChromePolicy(baseline, new MutatingPolicy());
    expect(baseline.searchBar).toBe(true);
  });
});

describe('resolution through the ClassFactory (same pattern as BaseUserMenu)', () => {
  it('with nothing registered the shell gets the identity policy', () => {
    const policy = MJGlobal.Instance.ClassFactory.CreateInstance<BaseShellChromePolicy>(BaseShellChromePolicy);
    expect(policy).toBeInstanceOf(BaseShellChromePolicy);
    expect(ApplyShellChromePolicy(allOn, policy!)).toEqual(allOn);
  });

  it('a registered subclass is what the shell gets', () => {
    @RegisterClass(BaseShellChromePolicy)
    class HostPolicy extends BaseShellChromePolicy {
      public override Resolve(flags: ShellChromeFlags): ShellChromeFlags {
        return { ...flags, appNav: false };
      }
    }
    const policy = MJGlobal.Instance.ClassFactory.CreateInstance<BaseShellChromePolicy>(BaseShellChromePolicy);
    expect(policy).toBeInstanceOf(HostPolicy);
    expect(ApplyShellChromePolicy(allOn, policy!).appNav).toBe(false);
  });
});

describe('ShellComponent — the cached flags follow the policy', () => {
  function createShell(): ShellComponent {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    const open = shell as unknown as Record<string, unknown>;
    open['_chromeFlags'] = { ...allOn };
    open['cdr'] = { markForCheck: vi.fn() };
    return shell;
  }

  it('ChromeFlags exposes the resolved set (explorer-app reads the overlay bit through it)', () => {
    const shell = createShell();
    expect(shell.ChromeFlags).toEqual(allOn);
    expect(shell.ChromeFlags.chatOverlay).toBe(true);
  });

  it('Changed drops the cache, syncs ShiftClickOpensNewTab, and asks for a repaint', () => {
    const shell = createShell();
    const open = shell as unknown as Record<string, unknown>;
    const nav = { ShiftClickOpensNewTab: true };
    open['navigationService'] = nav;
    Reflect.set(shell, 'chromePolicy', {
      Resolve: (flags: ShellChromeFlags) => ({ ...flags, shiftClickOpensNewTab: false }),
    });
    Reflect.set(shell, 'authBase', { GetSessionScope: () => undefined });
    Reflect.set(shell, 'shellChromePolicyService', null);
    (shell as unknown as { onChromePolicyChanged(): void }).onChromePolicyChanged();
    expect(open['_chromeFlags']).toBeNull();
    expect(nav.ShiftClickOpensNewTab).toBe(false);
    expect((open['cdr'] as { markForCheck: ReturnType<typeof vi.fn> }).markForCheck).toHaveBeenCalled();
  });
});

describe('ShellComponent — a hidden search bar has no keyboard back door', () => {
  function createShell(searchBar: boolean): ShellComponent {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    const open = shell as unknown as Record<string, unknown>;
    open['_chromeFlags'] = { ...allOn, searchBar };
    open['omnibarPalette'] = { Open: vi.fn() };
    return shell;
  }

  it('OpenOmnibar does nothing while search is hidden — Ctrl/Cmd+K and Cmd+/ route here', () => {
    const shell = createShell(false);
    shell.OpenOmnibar('');
    expect(((shell as unknown as Record<string, unknown>)['omnibarPalette'] as { Open: ReturnType<typeof vi.fn> }).Open).not.toHaveBeenCalled();
  });

  it('OpenOmnibar still opens the palette when search is shown', () => {
    const shell = createShell(true);
    shell.OpenOmnibar('q');
    expect(((shell as unknown as Record<string, unknown>)['omnibarPalette'] as { Open: ReturnType<typeof vi.fn> }).Open).toHaveBeenCalledWith('q');
  });

  it('the palette itself is only rendered with the search bar', () => {
    const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');
    const at = html.indexOf('<mj-omnibar-palette');
    const guard = html.lastIndexOf('@if (ShowSearchBar)', at);
    expect(guard).toBeGreaterThan(-1);
    expect(html.slice(guard, at)).not.toMatch(/\n\}\n/); // no closing brace between the guard and the palette
  });
});

describe('ShellComponent — the command palette search row', () => {
  function createShell(searchBar: boolean): { shell: ShellComponent; openSearch: ReturnType<typeof vi.fn> } {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    const openSearch = vi.fn();
    const open = shell as unknown as Record<string, unknown>;
    open['_chromeFlags'] = { ...allOn, searchBar };
    open['navigationService'] = { OpenSearch: openSearch };
    return { shell, openSearch };
  }

  it('opens Search Results for the palette query while search is shown', () => {
    const { shell, openSearch } = createShell(true);
    shell.OnCommandPaletteSearch('invoices');
    expect(openSearch).toHaveBeenCalledWith('invoices');
  });

  it('does nothing while search is hidden', () => {
    const { shell, openSearch } = createShell(false);
    shell.OnCommandPaletteSearch('invoices');
    expect(openSearch).not.toHaveBeenCalled();
  });

  it('the palette gets the search gate and the shell handles its search request', () => {
    const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');
    const start = html.indexOf('<mj-command-palette');
    const tag = html.slice(start, html.indexOf('>', start));
    expect(tag).toContain('[ShowSearch]="ShowSearchBar"');
    expect(tag).toContain('(KnowledgeSearchRequested)="OnCommandPaletteSearch($event)"');
  });
});

describe('the user menu fits the viewport', () => {
  const css = readFileSync(join(__dirname, 'shell.component.css'), 'utf8');
  const block = css.slice(css.indexOf('.user-context-menu {'), css.indexOf('}', css.indexOf('.user-context-menu {')));

  it('is capped to what is left below the header and scrolls instead of clipping', () => {
    expect(block).toMatch(/max-height:\s*calc\(100dvh - 60px/);
    expect(block).toMatch(/max-height:\s*calc\(100vh - 60px/);   // fallback for browsers without dvh
    expect(block).toMatch(/overflow-y:\s*auto/);
    expect(block).not.toMatch(/overflow:\s*hidden/);
  });

  it('never runs wider than the viewport', () => {
    expect(block).toMatch(/max-width:\s*min\(360px, calc\(100vw/);
  });
});

describe('ShellComponent — activity, mobileNavActions, tabStrip, appConfigure DOM gates', () => {
  const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');

  it('gates activity, mobileNavActions, tabStrip, and appConfigure in shell.component.html', () => {
    expect(html).toContain('@if (ShowActivity && activityItems.length > 0)');
    expect(html).toContain('@if (ShowMobileNavActions)');
    expect(html).toContain('[class.tabs-visible]="tabBarVisible && ShowTabStrip && !IsMeetImmersiveMode"');
    expect(html).toContain('[class.hide-tab-bar]="!tabBarVisible || !ShowTabStrip || TabStripHidden || IsMeetImmersiveMode"');
    expect(html).toContain('[ShowConfigure]="ShowAppConfigure"');
  });

  it('exposes getters mirroring the resolved ChromeFlags', () => {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, '_chromeFlags', {
      ...allOn,
      activity: false,
      mobileNavActions: false,
      tabStrip: false,
      appConfigure: false,
    });
    expect(shell.ShowActivity).toBe(false);
    expect(shell.ShowMobileNavActions).toBe(false);
    expect(shell.ShowTabStrip).toBe(false);
    expect(shell.ShowAppConfigure).toBe(false);
  });
});
