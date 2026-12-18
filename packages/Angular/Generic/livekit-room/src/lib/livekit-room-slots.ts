import { Directive } from '@angular/core';

/**
 * Content-projection slots of `<mj-livekit-room>`. Projection itself matches on the attribute alone (Angular's
 * `<ng-content select>`), so a host can use the attributes without importing these directives. Importing the matching
 * directive additionally lets the room *detect* the content (for example to drop the AI Memory tab's built-in empty
 * state), which a host can also signal with the room's `HasMemoryContent` input.
 *
 * | Attribute            | Where it renders                                                                 |
 * |----------------------|----------------------------------------------------------------------------------|
 * | `lkDrawerMemory`     | The right drawer's **AI Memory** tab (notes, decisions, proposed actions).       |
 * | `lkDrawerPeopleAi`   | The right drawer's **People & AI** tab, above the built-in roster (agent tuning). |
 * | `lkMoreMenu`         | The dock's **More** popover: secondary controls and host panels.                 |
 * | `mjLiveKitRoomActionStrip` | Legacy action strip: now rendered inside the **More** popover, never as a second toolbar row. |
 */
@Directive({ selector: '[lkDrawerMemory]', standalone: true })
export class LiveKitDrawerMemoryDirective {}

/** Marks content for the right drawer's People & AI tab. See {@link LiveKitDrawerMemoryDirective} for the slot table. */
@Directive({ selector: '[lkDrawerPeopleAi]', standalone: true })
export class LiveKitDrawerPeopleAiDirective {}

/** Marks content rendered in the dock's More popover. See {@link LiveKitDrawerMemoryDirective}. */
@Directive({ selector: '[lkMoreMenu]', standalone: true })
export class LiveKitMoreMenuDirective {}
