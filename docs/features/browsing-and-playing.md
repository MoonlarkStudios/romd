# Browsing and playing

Use the **consumer portal** to browse the library assigned to your account.
Your administrator manages catalog sources, imports, ratings and library
publication in the separate admin portal. If you have no library or an empty
one, ask them to check the [first-library setup](first-library.md#if-the-library-looks-empty).

## Find a game

**Home** shows discovery shelves, including featured collections when the
administrator has attached them. **Browse** opens the searchable library.
Search by a game's name or alternate release name. **Best match** puts exact
names first. You can also sort by title or rating. Use **Filters & view** to
narrow the results by system, genre or release availability, or to switch
between the grid and list. If no games match, an action such as **Search all
systems** removes one filter and keeps your search. Open a title to see its
description, artwork and releases. Open a screenshot to fill the window and
step through images with Left and Right on the keyboard or controller. The
game page also shows nearby games in the curator's order when you open a
collection or choose a game from its featured shelf on **Home**. Back takes
you to the page where you started. Elsewhere, look for related games by genre
or system.

A **title** is the game; a **release** is a particular version, such as a region
or revision. Use the **Releases** tab when you want a specific version. A
catalog entry can exist without the files needed to play it, and availability
can differ between releases of the same title.

## Save games for later

Choose **Play Later** on a game's title page or use its bookmark in **Browse**.
On a desktop Browse grid, hover over a cover or move keyboard focus to it to
reveal the bookmark. Filled bookmarks mark saved games. When you have saved
games, **Play Later** appears on **Home**. Choose **See all**
for the full list, newest additions first.

Your list is private to your account and follows you when you sign in to the
consumer portal in another browser. It can hold games from different systems.
Open any saved title to choose a release, play, or download as usual. The game
stays on your list until you select its filled bookmark in **Browse** or the
full **Play Later** list, or choose **Saved** on the title page. In the full
list, choose **Undo** to restore the game you just removed.

If a title becomes unavailable in your published library, it disappears from
the list. It reappears when your library gives you access again.

## Resume a game

In a supported browser game, open the pause menu and choose **Quit game**,
then **Save & quit**. This replaces a dedicated resume point. The quick slot
and four numbered slots stay separate. If saving fails, the game stays open.
Use **Retry save & quit** to try again or **Keep playing** to go back.

Open the game page again in this browser. **Resume** shows the latest
compatible snapshot, including a quick or numbered save if it is newer.
Choose **Resume game** in the player to restore it. **Start normally** boots
the same version using its usual in-game save. If the browser cannot check
for a snapshot, choose **Check again** to retry before starting. Choose a
different version to check its saves instead. The pause menu's **Saves** panel also lets you load,
download and delete the resume point.

The game page learns about existing snapshots after you run that version
with a resume-capable player. Play history alone cannot restore progress on
another device. Closing a browser tab does not create a resume point.

## Download

Choose **Download** on the title or on the release you want. The browser owns
the actual save, its progress and its download errors. Check your browser's
download list if a save does not appear.

Formats depend on the available stored representations. See
[downloads and exports](downloads-and-exports.md) for original files, RVZ/CHD
choices and administrator exports.

## Player card and account

Select your avatar to open the account menu. Choose **Edit player card** to
preview an avatar, accent and backdrop together. Start from **Presets** or
try **Shuffle**, then adjust individual choices. **Undo** steps back one
change. **Save changes** updates your card on the account. On a controller,
use the shoulder buttons to switch tabs.

**Password & sessions** lists your signed-in devices. Revoke an individual
session to sign out that device. Changing your password signs you out
everywhere and invalidates the app passwords under **Connections**.

## Game cache

When you play in the browser, ROMD keeps up to 2 GB of game files by default.
Playing the same version again can skip the download. You still need to be
online so ROMD can check access. If a game exceeds the limit or the browser
cannot keep the files, ROMD downloads them again when you play.

Open **Account → Game cache** to check usage, choose a **Storage limit** and
apply it, or **Clear cache**. ROMD removes the least recently used files first.
Choose **Off** and **Turn off** to remove cached files and stop keeping new ones.
These controls apply to all accounts using this portal in this browser.
They leave your game saves, save states and downloaded files alone.

ROMD only reuses files for the account that played them. The files stay on
the device after sign-out. On a shared device, anyone with access to the
browser profile could inspect its local storage.

## Play in the browser

Check [playback compatibility](playback-compatibility.md) for the current systems,
file layouts and browser limits.

When the chosen release is supported, **Play Now** opens the browser player.
ROMD checks and prepares the game before showing **Start game**. Starting the
game loads its emulator; supported systems, required firmware, browser
capabilities and available files determine whether playback is offered.

While a game runs, press Esc to pause it and open the ROMD menu. On a
controller, press Select and the top face button together, or press the Home
button. The game
blurs behind the menu, which has **Resume**, **Controls**, **Audio**,
**Saves**, **Full screen** and **Quit game**; move through it with the arrow keys and
Enter, and press Esc to resume. **Controls** opens the key and controller
mappings. **Quit game** asks before it closes the session. If **Save & quit**
is unavailable, save in the game first.

**Audio** shows the current volume and opens a pane beside the menu with
**Volume** and **Mute**. Press Enter or the right arrow to go in, the left and
right arrows to change the volume, and Esc to step back to the menu. Your
browser remembers both settings for every game you play in it.

**Saves** keeps two different things apart:

- **Save states** are snapshots of the exact moment you paused. There is a
  quick slot and four numbered slots, each showing the picture and time it was
  saved. Choosing an empty slot saves to it. Choosing a filled one offers
  **Load**, **Overwrite**, **Download** and **Delete**; loading resumes the
  game at that moment. **Download** gives you a `.state` file, and **Load from
  file** loads one, so you can carry on in another browser. A state only loads
  for the same game on the same emulator version.
- **Game save** is what the game itself saves, like a memory card. It is kept
  automatically. **Download** gives you a file other emulators can use.
  **Insert save file** replaces it with a file of yours and restarts the game,
  as swapping a memory card would. Loading a save state also takes the game's
  own save back to that moment, so each time one is loaded or replaced the
  previous game save is kept, and **Restore previous** puts it back.

Press Select together with the top face button for Menu, the right shoulder
for Quick save, or the left shoulder for Quick load. The shortcut runs as
soon as the buttons overlap. If the browser reports the face or shoulder
button first, the game receives that button until Select takes over. A brief
notice confirms a save or load.

To see the bindings, hold Select for 300 ms without using a shortcut.
While the strip is open it takes over that controller. Release Select to
close it. Tapping Select on its own sends a Select press to the game on release.

A save state made with the emulator's old toolbar appears as **Earlier save
state** and can be loaded or downloaded. The file picker needs a click or a
key press, so choose **Load from file** and **Insert save file** with the
mouse or keyboard.

A controller works in the menu too: the D-pad or left stick moves, the bottom
face button selects, and the right face button goes back one step. Right
opens **Audio**, left and right change the volume there, and Start resumes the
game from anywhere. Browsers only
change full screen after a click or a key press, so choose **Full screen** with
the mouse or keyboard. The controller shortcuts and menu controls need a
controller your browser recognizes with the standard button layout. If yours
isn't recognized, it still plays the game; use Esc and the keyboard for the
menu.

Moving the pointer over the game shows a bar with the game's name, a **Menu**
button and a full-screen button. The bar and the pointer hide again after a
couple of seconds. In full screen, Esc opens the menu in Chrome and Edge; hold
Esc to leave full screen. In Firefox and Safari, Esc leaves full screen and the
menu opens. iPhone has no full-screen option. **Expand player** above the game
fills the browser window instead.

Ship of Harkinian, and any player that predates this menu, keeps the earlier
controls: **Pause**, **Controls** and **Quit** above the game, and the
emulator's own toolbar with its **Fullscreen** button over it.

Browser saves and save states are separate for each account, server installation
and game-file identity. They live in the browser's storage for the player
origin. Another browser, device or player hostname has separate storage.
Download the saves you want to keep from **Saves** before clearing site data or
moving to another browser. Server backups do not capture a household browser's local storage.

If this browser has saves from before account isolation, ROMD offers **Older
shared saves found** before starting the emulator. Those older saves have no
recorded owner. Download a backup, then choose **Copy older saves into my
account** only if they are yours, or **Start with separate saves**. Copying keeps
the originals. It does not replace progress already saved for your account.

To revisit recovery, choose **Recover older saves** on the player's pre-game
screen, before **Start game**. If your account already has progress, the older
files remain downloadable for manual import through the emulator's save tools.
If copying fails, keep the originals and use those downloads; do not clear site
data to retry. Each browser account can deliberately recover its own copy of
the former shared data.

If playback is unavailable, read the reason on the game page. A downloadable
game is not necessarily compatible with the browser player. Native emulator
setup, BIOS requirements and Ottercade's local saves are separate from browser
playback; see the [console README](../../clients/romd_console/README.md).

For operators and contributors: [browser-player architecture](../architecture/browser-player.md)
and [consumer delivery](../architecture/consumer-delivery.md).
