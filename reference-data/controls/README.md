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

## Adding a system

Use a key from the [system catalog](../catalog/systems.json). Reuse groups
with the same actions and order. Add an action key when a button has a
distinct meaning, and keep existing keys stable when revising text.
Update each supporting client's adapter and test the mapping against the
runtime. The browser's [layout tests](../../web/packages/romd-consumer-app/src/controls/emulatorjs/actions.test.ts)
check the shared references and the supported web layouts.
