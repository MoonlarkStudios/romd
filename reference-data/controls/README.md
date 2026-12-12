# Controller layouts

[layouts.json](layouts.json) is a versioned catalog of console buttons.
Any client can read it directly. It contains no user settings, emulator
IDs, device bindings or executable code. The server snapshot and database
do not include it.

## Reading schema version 1

1. Look up the canonical ROMD system key in `systems`. Its array gives the
   display order of the groups.
2. Resolve each key in `groups`. Each group has a display label and an
   ordered list of action keys. Resolve the button names in `actions`.
3. Use the pair of system key and action key to look up a runtime input.
   Keep labels and display order independent of input identity. For
   example, `genesis` and `n64` both have a `z` button, with different
   meanings and input IDs.

Use a client adapter to map each supported action to its runtime's input
ID. Keep device assignments, key codes, player shortcuts, runtime defaults
and persistence in the client. See the
[browser player adapter](../../docs/architecture/browser-player.md#console-buttons-and-emulator-inputs).

## Drawing a controller

The [diagrams](diagrams) directory contains a standalone SVG for each
supported system, named after its canonical key. Each uses a 400 by 220
view box. The drawings can be rendered directly with no web dependencies.

Each physical button has one shape with its action key as the SVG ID.
For example, the N64 diagram has separate `cUp`, `stickUp` and `dpadUp`
shapes. To highlight a control, draw that shape again over the artwork
in the same view box. The shape owns its transform and inherits its paint
from its parent so the client can supply a highlight color and outline.
Keep gradients and decorative IDs distinct from action keys.

For continuous motion on the N64, draw `#stickGate` over the resting stick,
then draw `#stickCap` translated by six view-box units times each signed
axis value. Positive X moves right and positive Y moves down. The four
direction shapes remain available for highlighting individual bindings.

Disk commands and emulator shortcuts have no physical target. Leave
the diagram unlit for these actions. The browser's
[diagram tests](../../web/packages/romd-consumer-app/src/components/controls/ControllerDiagram.test.tsx)
verify the targets for each supported system.

## Adding a system

Use a key from the [system catalog](../catalog/systems.json). Reuse groups
with the same actions and order. Add an action key when a button has a
distinct meaning, and keep existing keys stable when revising text.
Add a matching SVG with the physical button IDs.
Update each supporting client's adapter and test the mapping against the
runtime. The browser's [layout tests](../../web/packages/romd-consumer-app/src/controls/emulatorjs/actions.test.ts)
check the shared references and the supported web layouts.
