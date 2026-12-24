/**
 * NgTrees Module for @memberjunction/ng-trees
 *
 * Provides tree and tree dropdown components for hierarchical entity selection,
 * delegating pure tree presentation to L1A <mj-tree-view> (@memberjunction/ng-tree-view).
 */

import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { TreeViewComponent } from '@memberjunction/ng-tree-view';

// Components
import { TreeComponent } from './tree/tree.component';
import { TreeDropdownComponent } from './tree-dropdown/tree-dropdown.component';

@NgModule({
    declarations: [
        TreeComponent,
        TreeDropdownComponent
    ],
    imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        MJEmptyStateComponent,
        TreeViewComponent
    ],
    exports: [
        TreeComponent,
        TreeDropdownComponent
    ]
})
export class NgTreesModule { }
