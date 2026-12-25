import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HierarchyCanvasComponent } from '@memberjunction/ng-hierarchy-canvas';
import { HierarchyTreeComponent } from './components/hierarchy-tree.component';

/**
 * NgModule wrapper for L2A `@memberjunction/ng-hierarchy-tree`.
 */
@NgModule({
  imports: [CommonModule, HierarchyCanvasComponent, HierarchyTreeComponent],
  exports: [HierarchyTreeComponent],
})
export class HierarchyTreeModule {}
