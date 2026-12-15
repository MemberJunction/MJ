/**
 * @fileoverview React root lifecycle management for preventing memory leaks
 * @module @memberjunction/react-runtime/runtime
 */

import { resourceManager } from '../utilities/resource-manager';
import { RuntimeHook, RootHookContext } from './runtime-hooks';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ManagedReactRoot {
  id: string;
  root: any; // React root instance
  container: HTMLElement;
  isRendering: boolean;
  lastRenderTime?: Date;
  componentId?: string;
}

/**
 * Manages React root instances to prevent memory leaks and ensure proper cleanup.
 * Handles safe rendering and unmounting with protection against concurrent operations.
 *
 * Supports a pluggable hook system so host environments (Angular, Vue, etc.) and
 * library integrations can inject behavior at key lifecycle points without coupling
 * the generic runtime to specific libraries or frameworks.
 */
export class ReactRootManager {
  private roots = new Map<string, ManagedReactRoot>();
  private renderingRoots = new Set<string>();
  private unmountQueue = new Map<string, () => void>();
  private hooks: RuntimeHook[] = [];
  private firstRootCreated = false;

  /**
   * Register a runtime hook to be called at lifecycle points.
   * Hooks execute in registration order.
   * @param hook - The hook to register
   */
  RegisterHook(hook: RuntimeHook): void {
    this.hooks.push(hook);
  }

  /**
   * Remove a previously registered hook by name.
   * @param hookName - The name of the hook to remove
   * @returns true if a hook was found and removed
   */
  RemoveHook(hookName: string): boolean {
    const index = this.hooks.findIndex(h => h.name === hookName);
    if (index >= 0) {
      this.hooks.splice(index, 1);
      return true;
    }
    return false;
  }
    
  /**
   * Create a new managed React root
   * @param container - The DOM container element
   * @param createRootFn - Function to create the React root (e.g., ReactDOM.createRoot)
   * @param componentId - Optional component ID for resource tracking
   * @returns The root ID for future operations
   */
  CreateRoot(
    container: HTMLElement,
    createRootFn: (container: HTMLElement) => any,
    componentId?: string
  ): string {
    const rootId = `react-root-${Date.now()}-${Math.random()}`;
    const root = createRootFn(container);
    
    const managedRoot: ManagedReactRoot = {
      id: rootId,
      root,
      container,
      isRendering: false,
      componentId
    };
    
    this.roots.set(rootId, managedRoot);
    
    // Register with resource manager if component ID provided
    if (componentId) {
      resourceManager.registerReactRoot(
        componentId,
        root,
        () => this.UnmountRoot(rootId)
      );
    }

    // Invoke hooks
    const hookContext: RootHookContext = { rootId, container, componentId };

    if (!this.firstRootCreated) {
      this.firstRootCreated = true;
      this.invokeHooks('OnFirstRootCreated', hookContext);
    }

    this.invokeHooks('OnRootCreated', hookContext);
    
    return rootId;
  }

  /** @deprecated Use {@link CreateRoot}. */
  createRoot(
    container: HTMLElement,
    createRootFn: (container: HTMLElement) => any,
    componentId?: string
  ): string {
    return this.CreateRoot(container, createRootFn, componentId);
  }
  
  /**
   * Safely render content to a React root
   * @param rootId - The root ID
   * @param element - React element to render
   * @param onComplete - Optional callback when render completes
   */
  render(
    rootId: string,
    element: any,
    onComplete?: () => void
  ): void {
    const managedRoot = this.roots.get(rootId);
    if (!managedRoot) {
      console.warn(`React root ${rootId} not found`);
      return;
    }
    
    // Don't render if we're already unmounting
    if (this.unmountQueue.has(rootId)) {
      console.warn(`React root ${rootId} is being unmounted, skipping render`);
      return;
    }
    
    // Mark as rendering
    managedRoot.isRendering = true;
    this.renderingRoots.add(rootId);
    
    try {
      managedRoot.root.render(element);
      managedRoot.lastRenderTime = new Date();
      
      // Use microtask to ensure React has completed its work
      Promise.resolve().then(() => {
        managedRoot.isRendering = false;
        this.renderingRoots.delete(rootId);
        
        // Process any pending unmount
        const pendingUnmount = this.unmountQueue.get(rootId);
        if (pendingUnmount) {
          this.unmountQueue.delete(rootId);
          pendingUnmount();
        }
        
        if (onComplete) {
          onComplete();
        }
      });
    } catch (error) {
      // Clean up rendering state on error
      managedRoot.isRendering = false;
      this.renderingRoots.delete(rootId);
      throw error;
    }
  }
  
  /**
   * Safely unmount a React root
   * @param rootId - The root ID
   * @param force - Force unmount even if rendering
   */
  UnmountRoot(rootId: string, force: boolean = false): Promise<void> {
    return new Promise((resolve) => {
      const managedRoot = this.roots.get(rootId);
      if (!managedRoot) {
        resolve();
        return;
      }
      
      const performUnmount = () => {
        try {
          managedRoot.root.unmount();
          this.roots.delete(rootId);
          this.renderingRoots.delete(rootId);
          
          // Clean up container to ensure no dangling references
          if (managedRoot.container) {
            // Clear React's internal references
            delete (managedRoot.container as any)._reactRootContainer;
            // Clear the container content without replacing the node
            managedRoot.container.innerHTML = '';
          }
          
          this.invokeHooks('OnRootUnmounted', rootId);
          
          resolve();
        } catch (error) {
          console.error(`Error unmounting React root ${rootId}:`, error);
          // Still clean up our tracking even if unmount failed
          this.roots.delete(rootId);
          this.renderingRoots.delete(rootId);
          resolve();
        }
      };
      
      // If not rendering or force unmount, unmount immediately
      if (!managedRoot.isRendering || force) {
        performUnmount();
      } else {
        // Queue unmount for after rendering completes
        this.unmountQueue.set(rootId, () => {
          performUnmount();
        });
      }
    });
  }

  /** @deprecated Use {@link UnmountRoot}. */
  unmountRoot(rootId: string, force: boolean = false): Promise<void> {
    return this.UnmountRoot(rootId, force);
  }
  
  /**
   * Unmount all roots associated with a component
   * @param componentId - The component ID
   */
  async UnmountComponentRoots(componentId: string): Promise<void> {
    const rootIds: string[] = [];
    
    for (const [rootId, managedRoot] of this.roots) {
      if (managedRoot.componentId === componentId) {
        rootIds.push(rootId);
      }
    }
    
    await Promise.all(rootIds.map(id => this.UnmountRoot(id)));
  }

  /** @deprecated Use {@link UnmountComponentRoots}. */
  async unmountComponentRoots(componentId: string): Promise<void> {
    return this.UnmountComponentRoots(componentId);
  }
  
  /**
   * Check if a root is currently rendering
   * @param rootId - The root ID
   * @returns true if rendering
   */
  IsRendering(rootId: string): boolean {
    return this.renderingRoots.has(rootId);
  }

  /** @deprecated Use {@link IsRendering}. */
  isRendering(rootId: string): boolean {
    return this.IsRendering(rootId);
  }
  
  /**
   * Get statistics about managed roots
   */
  GetStats(): {
    totalRoots: number;
    renderingRoots: number;
    pendingUnmounts: number;
  } {
    return {
      totalRoots: this.roots.size,
      renderingRoots: this.renderingRoots.size,
      pendingUnmounts: this.unmountQueue.size
    };
  }

  /** @deprecated Use {@link GetStats}. */
  getStats(): {
    totalRoots: number;
    renderingRoots: number;
    pendingUnmounts: number;
  } {
    return this.GetStats();
  }

  /**
   * Clean up all roots (for testing or shutdown)
   */
  async Cleanup(): Promise<void> {
    // Invoke cleanup hooks before unmounting roots
    this.invokeHooks('OnCleanup');

    const allRootIds = Array.from(this.roots.keys());
    await Promise.all(allRootIds.map(id => this.UnmountRoot(id, true)));

    // Reset state so hooks fire again if runtime is re-initialized
    this.firstRootCreated = false;
  }

  /** @deprecated Use {@link Cleanup}. */
  async cleanup(): Promise<void> {
    return this.Cleanup();
  }

  /**
   * Safely invoke a lifecycle method on all registered hooks.
   * Errors in individual hooks are caught and logged so one
   * misbehaving hook cannot break the runtime.
   */
  private invokeHooks(method: keyof RuntimeHook, arg?: RootHookContext | string): void {
    for (const hook of this.hooks) {
      const fn = hook[method];
      if (typeof fn === 'function') {
        try {
          (fn as Function).call(hook, arg);
        } catch (error) {
          console.error(`Error in runtime hook "${hook.name}" during ${method}:`, error);
        }
      }
    }
  }
}

// Singleton instance
export const reactRootManager = new ReactRootManager();  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
