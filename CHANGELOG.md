# Changelog

All notable changes to Vault Spotlight are documented here. This project follows
[Semantic Versioning](https://semver.org/).

## [2.19.0] - 2027-01-01

A hardening and design pass: the launcher and the settings tab were redrawn, and
a long list of smaller problems in search, capture, batch actions and settings
storage were fixed.

### Added

- **Command rows show their hotkey.** Like Obsidian's own command palette, a
  command that has a hotkey shows it at the right edge of its row.
- **Every action in the action palette has its own icon.** Before, they shared one
  bolt (or a sparkle for Pro actions).
- **The footer shows only the keys that apply to the selected row.** Instead of a
  long strip of shortcuts, you see the handful that do something for that row:
  move, Enter, one alternative Enter, actions, save search (once you have typed a
  query) and Tab. The rest are in the full shortcut sheet.
- **Escape steps back one layer.** It closes the action palette or the shortcut
  sheet first, and only then the launcher. Before, Escape closed the whole
  launcher.
- **The shortcut sheet opens with Ctrl/Cmd+/ on keyboards where `/` needs Shift**
  (German, Nordic, French, Spanish and Italian layouts).
- **A note's exact name comes first.** If you type `2024-07` or `today` and a note
  has exactly that name, it now sits above the calculator or date row, so Enter
  opens the note instead of copying a result or creating a daily note.
- **Setting a property keeps numbers and checkboxes as such.** `count=3` is stored
  as a number and `done=true` as a checkbox, not as text. Put the value in quotes
  (`count="3"`) to keep it as text. The prompt says so.

### Changed

- **Result rows, badges, section labels and the selected and checked states were
  redrawn.** Every kind of row now uses one layout. A checked row is fainter than
  the selected row, so it no longer looks more selected than the row you are on,
  and the tick appears as soon as you check a row. Badges that only repeated the
  obvious ("Folder", "Snippet", "Command", "Quick action", the search engine's
  name) are gone, and a Pro badge appears only on actions you cannot use yet.
- **Match reasons only show when they tell you something.** The "Matched
  filename" badge no longer appears on every row. A match found in a note's path
  rather than its name, or in an alias, still says so.
- **The hint line under the search field is shown only while you are new to the
  launcher.** It is one line that starts with the pointer to the full shortcut
  sheet, and afterwards the header is a single row. The shortcut sheet stays
  one click (the keyboard button) or Ctrl/Cmd+/ away.
- **Saved workflows under "Workflows" no longer repeat a "Workflow" badge.** Only
  starter workflows are marked there.
- **The settings tab is rebuilt on Obsidian's own setting rows**, so it looks
  like the rest of Settings in light and dark themes. The Remove button on
  snippets is a plain button now; it was styled as a warning.
- **A license key that is not accepted says so.** The license row reads "Key not
  accepted" and gives the reason, instead of showing the free plan as if nothing
  had been entered.
- **Picking a recent search keeps the mode prefix you have typed.** If the field
  starts with one (for example `>` for content search), choosing a recent search
  keeps it, where it used to drop back to a file search.
- **Closing the launcher returns you to where you were.** Focus goes back to the
  note (and its cursor) you had before opening it, except when Spotlight just
  opened something that should keep focus.
- **The preview scrolls to the match you selected.** In content search it marks
  the selected line's match, where it used to mark the first occurrence of the
  word in the note, or the word in the note's title.
- **Export file names use your local time.** An evening export is no longer named
  for tomorrow.
- **Quick capture and daily notes follow your setup.** With no folder set in
  Obsidian's Daily notes, the daily note is created where "Default location for
  new notes" points, as Daily notes itself would do. Capturing keeps a note's
  Windows (CRLF) line endings and its byte-order mark instead of mixing line
  endings or moving the mark.
- **"Get Pro" always points at the current checkout page.** A copy stored in your
  settings by an earlier release could go stale.

### Fixed

- **A resting mouse pointer no longer steals the selection from the keyboard.**
  When results re-rendered under a pointer you were not moving, the row beneath
  it became selected and Enter opened the wrong note. Selection now follows the
  pointer only when you actually move it.
- **Typing after clicking in the preview or the list goes to the search field.**
  Before, characters typed after clicking the preview pane, dragging the list
  scrollbar or clicking an action row went nowhere.
- **A launcher opened with a search already filled in selects that text**, so
  typing replaces it. Obsidian moved focus away a moment after opening, and the
  selection was lost.
- **Shift+Enter no longer creates a stray note from filter text.** In commands,
  folders, snippets, capture, open tabs, outline, links and headings modes, the
  text you typed only filters that mode's rows, but Shift+Enter created a note
  named after it. It now does nothing there.
- **Enter that confirms an input-method candidate no longer submits the prompt
  dialogs** used by batch actions (Chinese, Japanese and Korean input).
- **A name that contains your query as typed ranks above names that only contain
  the same letters scattered.** The match is also highlighted where the text
  really appears, not on the leftmost scattered letters.
- **Typo-tolerant matching no longer applies to folder paths.** One edit away from
  a folder's name used to match every file inside that folder.
- **Open-tab search includes tabs Obsidian has not loaded yet after a restart.**
  Such tabs used to be missing from open-tab search until you clicked them.
- **Ripgrep content search follows linked folders** (symbolic links and
  junctions) the way Obsidian does, and finds notes with an upper-case `.MD`
  extension. Before, notes inside a linked folder were missing from ripgrep
  results.
- **Turkish dotted capital İ matches and highlights correctly**, in content search
  with and without ripgrep.
- **A note with a "last opened" time in the future no longer outranks
  everything.** A device whose clock ran ahead could give a note an ever-growing
  boost.
- **A search worker that has crashed fails over at once.** The next search used to
  wait out a full timeout on the dead worker before falling back.
- **"next friday" and similar land on the right day for every pair of
  weekdays**, and a week starts on your locale's first day of the week.
- **A bare `3d` or `2w` is no longer read as a date.** It hid notes with names like
  "3D printing" behind a daily-note row. `+3d`, `-2w` and `@3d` still jump.
- **The calculator gives no answer rather than a wrong one.** That covers `20% + 5`,
  which was read as a remainder and answered 0, and misplaced commas (`1,5`
  used to be read as 15). `1,000 + 1` still works, and a very small result
  keeps its digits (`0.0000015` is no longer rounded to `0.000002`).
- **Add tag and Set property no longer damage notes that start with a byte-order
  mark** (files saved by Windows Notepad). They used to add a second properties
  block above the real one. Add tag also uses a `Tags` property however it is
  capitalised, instead of creating a second one.
- **Remove tag reports only the notes it changed.** A note that did not have the
  tag is no longer counted, and nothing is rewritten for it. It also handles a
  `Tags` property in any capitalisation and an empty properties block.
- **Batch move uses an existing folder that differs only in capitalisation** on
  Windows and macOS, where typing `archive` for `Archive` used to fail with
  "already exists".
- **Settings changed on another device are picked up.** When a sync client
  delivers a newer settings file, the running plugin adopts it instead of
  overwriting it with its own next save. A freshly installed device's empty
  settings never replace your workflows, stars or license key.
- **Starring stops at the limit (50 by default) with a notice.** Starring past it
  used to drop your oldest stars without saying so, which is how a batch star
  could wipe hand-picked ones.
- **"Load starters" adds the starter workflows to your list.** It did nothing
  unless your list was empty, and it never adds one you already have.
- **Editing a mode trigger no longer rearranges the other triggers while you
  type.** A clash that existed only halfway through typing (`>` on the way to
  `>>`) no longer changes another trigger or the escape character.

## [2.18.0] - 2026-12-31

A hardening and polish pass: repeated rounds of outside review (Codex, Copilot and a
Claude reviewer) plus a walkthrough in a real vault.

### Fixed

- **Your settings are safe if `data.json` is damaged.** Obsidian's own loader reads
  a corrupt or half-written settings file as "no settings", so the next save
  replaced your workflows, pins, history and license key with defaults. Spotlight
  now keeps an exact copy of the unreadable file next to it and tells you. If the
  file can't be read at all, nothing is saved until you reload. A save that fails
  (full disk, read-only vault, a sync client holding the file) now shows a notice;
  it used to fail silently.
- **Quick capture can't break a note's properties.** Capturing under a heading
  whose name also appeared as a YAML comment in the frontmatter (`# Log`) put the
  text inside the properties block.
- **Batch remove tag only removes real tags.** It now removes exactly the tags
  Obsidian itself recognizes in each note, at the places Obsidian found them. It
  used to also delete the tag inside code blocks (including code in callouts),
  inline code and quoted property values, and strip trailing spaces (Markdown line
  breaks) from every line of the note. Heading links such as `[[#work]]` are left
  alone. It also removes `#Work` when you remove `work`, repeated tags
  (`#work #work`) all go, and `#work,` keeps its comma. A tag followed directly
  by an emoji or accent (`#work🔥`) is a different tag and stays. A note you
  edited a moment ago is handled once Obsidian has re-read it, never by
  guesswork. A tag whose removal would reshape the note (turn the next line into
  a code block, or end a quote or list early) is kept, and a notice says where.
  If the tags property can't be updated, the note's body is put back.
- **Batch actions say exactly which notes they will change, and start empty.**
  With nothing checked, a batch action applies to every result, but the prompt
  only showed a count and came pre-filled ("Archive", "spotlight",
  `status=active`), so one Enter could move or retag 40 notes. The prompt now
  states whether it applies to your checked notes or to all results, and the field
  shows an example instead of a value.
- **Checking results works on a Mac and on touch devices.** macOS keeps Cmd+Space
  for its own Spotlight, so Obsidian never saw it. Cmd+Shift+Space now works too
  (and is what the Mac hints show), and clicking or tapping a row's check box
  checks it.
- **Multi-word content search no longer misses matches under ripgrep.** In a note
  with hundreds of lines containing only one of your words, the one line with all
  of them could be cut off. Ripgrep now asks for lines that contain every word
  (for up to five words; longer searches still use the old method), and words
  that overlap or repeat (`note notebook`, `the the`) match exactly as they do
  without ripgrep.
- **Long paragraphs are fully searchable.** Content search ignored everything past
  the 2,000th character of a line, so a word near the end of a long paragraph
  could not be found. The limit is now 20,000 characters, counted the same way by
  every search engine (ripgrep used to count bytes, so long non-Latin lines
  behaved differently).
- **Fast typing in content search is quicker on big vaults.** An older search could
  cancel a newer one's ripgrep run and show nothing, and each keystroke queued a
  full index scan behind the last. Obsolete searches now stop before they start.
  Searches made through the `vaultSpotlight.search()` API always run.
- **`-2^2` is -4**, as in Raycast, Spotlight, Google and Python. It was 4.
- **Currency results say where the rate came from.** Without your own rates, the
  row now reads "built-in sample rates" instead of "your rates".
- **Shift+Enter in the action palette or recent searches** no longer creates a note
  named after the filter text.
- **A daily-note template that can't be read** no longer produces a blank daily
  note reported as a success. You get a notice, and a failed capture shows the
  text you typed so it isn't lost. Capturing into a daily note that already
  exists doesn't need the template at all.
- **"Save current setup as profile" is replaced** by "Save this search as a
  workflow". Profiles saved the old way couldn't be seen or deleted in settings;
  they are now moved into your workflows (Pro), and Browse no longer lists the
  same saved search twice.
- Empty states tell the truth: the symbols and headings modes no longer say "No
  notes in this vault yet" in a full vault, and an empty folder search no longer
  says to press Enter on a folder.

### Changed

- The "Run action" command is now "Search and run Obsidian actions", because it
  opens commands mode, not the action palette.
- "Prefer starred files" is shown as a Pro setting; starring is Pro and free
  ranking ignores stars.
- Mac hints say Option instead of Alt; the settings text shows Ctrl or Cmd instead
  of "Mod".
- The quick-capture row only mentions an inbox when you have one.
- Screen readers: the results list no longer claims to be multi-select, so the
  highlighted row is no longer announced as "selected" while checked rows are
  announced as not selected.
- Release assets are `main.js`, `manifest.json` and `styles.css` only.

## [2.17.2] - 2026-11-28

Fixes from an outside-model review (Grok, Copilot, Codex).

### Fixed

- **Searching for a word like `nextfriday` no longer opens a daily note.** A date
  modifier glued to a weekday (`nextmonday`, `nextsat`) was read as a date, so the
  daily-note row took the top spot and Enter opened, or created, that daily note
  instead of the file you were looking for. `next friday`, with a space, still jumps.
- **Links mode respects excluded folders.** Every other mode hid them; backlinks
  and outlinks still listed notes inside them.
- **Mod+S in Capture or Snippets no longer saves a file search.** Those modes are
  not searches, so a workflow saved from them replayed the typed text as a file
  search. Spotlight now says so instead of saving.
- **A sticky workflow keeps its scope while you type.** The first keystroke
  dropped the workflow's folder scope and ranking, even though settings marked it
  `sticky`.
- **A command that cannot run says so.** Spotlight closed and nothing happened;
  it now shows a notice.
- The "starter workflows in Browse" hint shows only when Browse actually offers
  them (Pro, before you have saved a workflow of your own).

## [2.17.1] - 2026-11-23

### Fixed

- **Shift+Enter on a "Create …" row creates exactly what the row shows.** Before,
  it fell back to the raw query, so a search like `roadmap #project` that found
  nothing created `roadmap #project.md` while the row (and Enter) created
  `roadmap.md`.
- **Shift+Enter never puts search filters in a new note's name.** When the query
  holds filters (`#tag`, `ext:`, `-word`, or an `in:` that names a nested folder by
  its last segment) and a matching file is selected, Shift+Enter now names the note
  from the plain words only (`Roadmap Retro #project` → `Roadmap Retro.md`). This
  also covers filters in a later `OR` alternative and filters with an invalid or
  empty value (`modified:bogus`, `ext:`), a half-typed prefix such as a trailing
  `in:` (which no longer turns into `… in.md`), and an unknown `is:` value. A filters-only query asks for a name
  instead of creating a note.
- **OR searches naming different folders create in the default location.**
  `in:Projects a OR in:Archive b` used to route the new note into the first
  folder; it now only targets a folder when every alternative names the same one.
- **The "Create …" row appears for OR searches that start with a filter.**
  `#project OR Roadmap` finding nothing now offers to create "Roadmap" (before, no
  row appeared although Shift+Enter would create it).

## [2.17.0] - 2026-11-22

### Added

- **Create notes inside a folder (#14).** After browsing into a folder (Enter on a
  folder in Folders mode), **Shift+Enter** now creates the note in that folder
  instead of Obsidian's default new-note location — and the `in:"…"` filter no longer
  leaks into the filename. The "Create …" row shown when a search inside a folder
  finds nothing targets that folder too. In Folders mode, **Shift+Enter** on a folder
  asks for a name and creates the note there, and the folder's action palette
  (Mod+K) gains **New note here**, **Browse folder**, and **Copy path**.
- **Option to hide keyboard hints (#13).** Settings → Display → *Show keyboard hints*
  hides the shortcut hints under the search field and the footer shortcut chips. The
  keyboard button (or Mod+/) still opens the full shortcut list.

### Changed

- **The modal no longer jumps while you type (#12).** It is now anchored a fixed
  distance from the top of the window and grows downward only, like macOS
  Spotlight, so the search field and first result stay put as the result count
  changes. The offset is tunable via the `--vs-modal-top-offset` CSS variable
  (default `12dvh`). Phones keep Obsidian's own modal positioning.

## [2.16.2] - 2026-11-22

A hardening and polish release. Every fix below was found in an outside code review and
confirmed against the code before it was changed.

### Fixed

- **Quoted phrases work in content search.** `> "launch plan"` used to search for the
  quote marks themselves and matched nothing. It now matches the phrase, and a quoted
  `"OR"` stays a literal word, as the advanced-search docs describe. This applies to
  ripgrep, the background index and the mobile index alike.
- **Content snippets show the match.** A hit past the 160th character of a long line used
  to show the start of the line, with nothing highlighted. The snippet is now a window
  around the match, with ellipses where it's cut. The `snippet` field returned by
  `vaultSpotlight.search()` follows the same rule, so it can now begin or end with `…`.
- **Batch actions touch each note once.** In content mode a note with several matching
  lines appears several times. Tag, property, move and export actions used to write that
  note once per hit, in parallel, and the notice over-counted ("tag added to 15 notes").
  Opening checked results also opened one tab per hit. Each note is now handled once.
- **Mod+Enter opens in the same tab when "Open in new tab by default" is on,** as the
  footer hint says. Before, it opened a new tab like plain Enter.
- **Removed workflows stay removed.** Removing a workflow that came from an older
  version's presets or custom searches no longer brings it back in the launcher, or as a
  command after a restart.
- **Snippets added after a restart no longer share an id** with an existing snippet. A
  shared id made Remove delete both.
- **Quick capture is atomic.** Capture uses Obsidian's atomic read-modify-write, so a sync
  or another plugin writing the note at the same moment can't be overwritten.
- **Capture "prepend" no longer breaks frontmatter** in a note that ends right at the
  closing `---`.
- **Capture under a heading respects longer code fences.** A ```` fence that contains a
  ``` line is no longer cut short, and the capture no longer lands inside the code block.
- **Preview links work in popout windows.** Clicks on `mailto:` and `obsidian://` links
  in the preview are no longer swallowed.
- **Switching or clearing a search profile drops the active workflow's folder scope.**
  Before, results stayed filtered by the old workflow.
- **"Hide inline hints" in the shortcut sheet no longer moves focus** back to the search
  box behind the dialog.
- **Failed opens are reported.** A note that can't be opened (for example, deleted while
  the launcher was open) now shows a notice instead of failing silently. This covers Enter
  and the result context menu.
- **The shortcut sheet shows the right keys.** It shows Ctrl+N / Ctrl+P (not Cmd+N on
  macOS), and its Enter / Mod+Enter labels follow the new-tab setting.
- **`name:` queries are ranked.** `name:roadmap` used to be treated as an unranked browse,
  so the exact match wasn't preferred and nothing was highlighted. Quoted-phrase and
  `path:`-only queries are now labelled as filters.
- **"Ignore diacritics" applies to aliases,** as its description says (alias `Café` matches
  `cafe`).
- **Greek titles ending in Σ match.** Final sigma (ς) and σ now compare equal.
- **Excluded folders behave the same with ripgrep.** Folder names containing `[`, `{`,
  `*`, `?` or `!` are now excluded literally, as they already were without ripgrep.
- **Ripgrep results are never shown under the wrong note.** On macOS, files with accented
  names are no longer dropped from ripgrep results.

### Hardening

- License keys pasted with stray spaces or line breaks (for example, wrapped by a mail
  client) now verify. Verification is still fully offline.
- A hand-edited `data.json` is handled safely: non-text excluded-folder entries are
  dropped (they used to make every search fail), a `null` saved-workflow list still
  migrates, and inherited object names can't be used as frecency keys, unit names or
  currency names (`1 constructor to m` used to return "NaN m").
- `vaultSpotlight.search()` called with something other than text now resolves instead
  of rejecting.
- The live preview frees each rendered note when you move to the next one, and caps
  excerpts of huge single-line notes. Very long canvas cards and base lines are capped
  like Markdown lines, so they can't stall typing.
- Content index builds stop when the plugin unloads or the index is reset. A healthy but
  slow background index on a large vault is no longer retired after a few slow searches.
- "Open in new window" is hidden on mobile. The ripgrep command setting is shown only on
  desktop, where ripgrep can run.

## [2.16.0] - 2026-07-24

### Added

- **Recent searches, on demand (Alt+↓).** Press **Alt+↓** in any mode to replace the
  results with the queries you've run recently — the same gesture that reopens the
  recent list in a browser search box or a SAP field. Press `↵` on one to run it
  again; type to narrow the list to matching past searches (so it doubles as an
  autocomplete over your own history); press Escape to drop back to the live search.
  The shortcut is listed in the in-modal cheatsheet (Mod+/). History stays entirely
  local — nothing leaves your vault.

## [2.15.1] - 2026-07-20

### Fixed

- **Banner notes are selectable again in the Pro preview.** When a highlighted note
  used a banner (via a banner plugin or CSS snippet), the banner was injected as an
  absolutely-positioned element into the rendered preview. Because the preview pane
  wasn't a containing block, the banner escaped it and floated over the header and
  results list — covering the rows and swallowing their clicks, so you couldn't pick
  the note. The preview pane now traps and clips any rendered banner inside itself,
  and caps tall banner/lead images, so the results stay clickable.

## [2.15.0] - 2026-07-19

### Added

- **Home quick actions.** Opening the launcher on an empty query now leads with a
  *Quick actions* row — **Quick capture** (drops you into capture mode to jot a line
  into your daily note or inbox) and **Today's daily note** (opens or creates it) —
  so Spotlight offers something to *do* the moment it opens, not just a list to scroll.
  Capture sits first so a reflexive `↵` on an empty launcher does nothing destructive.
  Toggle it under Settings → *Home quick actions*; the daily-note action follows your
  existing date-jump setting.

## [2.14.0] - 2026-07-18

### Added

- **In-modal keyboard-shortcut overlay.** Press `Cmd/Ctrl+/` (or the new keyboard
  button in the header) to open a full cheatsheet of every shortcut and mode trigger.
  It builds the trigger list from your *live, configured* prefixes, so the whole
  vocabulary stays one keystroke away instead of disappearing from the header hints
  after the first few opens. The overlay also carries a real "Hide inline hints"
  control — finally making the first-run hints genuinely dismissible.

### Changed

- **The search field prompt now tracks the active mode** — Capture mode says "Capture
  to your daily note…", Commands says "Search commands…", and so on, instead of always
  advertising "Search notes, tags, or properties…".
- **Result rows scan more cleanly.** Long badges ellipsise themselves instead of
  squeezing the note title; multi-word state labels ("Recent search", "Create daily
  note") are sentence-case rather than cramped uppercase; content-search rows show the
  parent folder instead of a full path that just restated the title.
- **Clearer selection.** The keyboard-selected row is never out-shouted by a checked
  (multi-select) row, and its icon keeps proper contrast on pale accent colours.
- **A "Create <name>" row is now offered on filtered dead-ends** (e.g. `roadmap
  #project` with no match), not only on plain-text misses.

### Fixed

- The un-starred control now shows a hollow star (a click-to-favourite affordance)
  instead of the slashed "star-off" icon that read as "starring disabled".
- File and heading results now have a stable, deterministic order when scores tie, so
  repeating a similar search no longer reshuffles rows.
- A passive metadata re-index can no longer steal a racing keystroke's selection reset.
- Removed a stray `console` warning emitted on a normal free-tier API call.
- Preview copy button now has a visible keyboard focus ring.

### Performance

- Faster fuzzy matching: the common ASCII case skips the per-character index-map
  allocation on every keystroke (with the full, correct mapping still used for
  accented / non-ASCII text so highlights stay aligned).

## [2.13.0] - 2026-07-14

### Added

- **Live preview: clickable links and a copy menu.** In the Pro preview pane you can
  now act on a result without opening the note first. Links in the previewed body are
  clickable — internal `[[links]]` jump to the target (Cmd/Ctrl-click opens it in a new
  pane), external URLs open in the browser. A copy button in the preview header offers
  "Copy contents", "Copy link to note" (honoring your wikilink/markdown link setting),
  and "Copy path".

## [2.12.1] - 2026-07-13

### Security

- **A working Pro license key was committed to this public repository.**
  `tests/fixtures/test-license.key` held a real, production-signed `vault-spotlight`
  license that verified against the public key shipped in every release. Anyone who
  opened that file on GitHub could paste the string into the plugin and unlock Pro for
  free, permanently. It was found by a security review of a sibling project that had
  inherited the same test-fixture pattern.

  The leaked key is now **revoked by value** (`src/core/revokedLicenses.mjs`), and the
  fixture has been re-minted under a product id the plugin never requests, so it is inert
  twice over.

  **The signing keypair was deliberately NOT rotated.** Rotating it would have revoked Pro
  for every paying customer, since their keys are signed by that same private key. If you
  bought Vault Spotlight Pro, your key is unaffected and needs no action. The only key that
  stops working is the one that was published in this repository.

## [2.12.0] - 2026-07-05

Boolean `OR` search, one unified saved-object model, a smaller bundle, and a
large internal refactor of the modal — all behind a green test gate.

### Changed
- **One saved object.** Workflows, Search profiles, and Custom searches are
  consolidated into a single **Saved workflows** list. Your existing entries are
  migrated automatically on first load (nothing is lost; command hotkeys on
  migrated custom searches keep working), and Settings now shows one list instead
  of three. A profile's file-type/exclude/preview context survives as optional
  per-workflow *scope*. `schemaVersion` is now a real migration marker rather than
  unused groundwork.

### Fixed
- **Ranking controls & match-reason badges are now correctly labeled Free.** They
  have always shipped free (the settings section is ungated and the modal applies
  ranking + match reasons on any tier), but the README table and the Search
  section called them Pro. The docs now match the code.

### Added
- **Boolean `OR` in advanced queries** — `foo OR bar`, `tag:a OR tag:b`,
  `"launch plan" OR kickoff` return the union of either alternative. `OR` must be
  uppercase and unquoted (a lowercase `or` or a quoted `"OR"` stays a literal
  term), and it is honored consistently across the file, content, ripgrep, worker,
  canvas, and base engines. Queries without `OR` behave exactly as before.

### Internal
- **`SpotlightModal` was split into a dumb view plus `SearchController` (query
  execution + result set) and `ModeController` (mode state + activations)**, with
  view-tier DOM helpers. The modal dropped from ~1940 to under 600 lines with no
  behavior change, guarded by the modal harness and five new end-to-end journeys.
- **Added five end-to-end journey tests** (`tests/journeys.test.mjs`) driving the
  real modal through complete flows — save-and-rerun a workflow, the free cap +
  upgrade path, the `Cmd/Ctrl+K` action palette, copy-to-clipboard, and an OR
  content search — instead of more parser unit tests.
- **Feature gating now has one source of truth** (`src/core/featureGates.mjs`).
  The Pro-only mode set, the free workflow cap, and the "what Pro unlocks" copy
  used by the settings blurb and the modal CTA all derive from it, replacing three
  hand-maintained definitions that had drifted apart.
- **Production bundle is now minified** (`main.js` ~339 KB → ~186 KB, ~45%
  smaller). Dev/watch builds stay unminified for debugging. Lazy-loading the
  content/ripgrep path was evaluated and rejected: an Obsidian plugin ships a
  single `main.js`, so code-splitting can't reduce what's on disk, and the heavy
  content work (worker + ripgrep) is already deferred to first use.

## [2.11.4] - 2026-07-05

Make the local gate mirror Obsidian's automated review, so a review failure can't
reach the reviewer (a failed review delists the plugin).

### Internal
- **`npm run lint` now runs `eslint-plugin-obsidianmd` — the exact ruleset
  Obsidian's automated community-plugin review uses** — as a hard gate
  (`eslint . --max-warnings 0`). This catches the review bot's checks locally
  (static-style assignment, problematic settings headings, forbidden HTML
  elements, command naming, etc.) before a release instead of after. Our own
  type-aware rules stay layered on top of the plugin source.
- Added a **manifest-contract test** that locks the manifest checks eslint can't
  lint on the JSON file: the description/name/id must not contain "Obsidian" or
  "plugin", the version must match `package.json`, and it must have a
  `versions.json` entry.

## [2.11.3] - 2026-07-05

Follow-ups from a review of 2.11.2.

### Fixed
- The Pro **preview pane's modal width is now themeable too**: it uses a new
  `--vs-modal-preview-width` variable instead of a hardcoded width, so a theme's
  `--vs-modal-*` overrides apply in preview mode as advertised (previously only
  normal mode honored the variable).

### Internal
- The release workflow now installs **ripgrep**, so the ripgrep search assertions
  run in the tag-time gate (matching PR CI) instead of being skipped.
- Added a **styles-contract test** that locks the modal sizing/scaling invariants
  (themeable size variables, no literal-px font sizes, viewport-safe height/width) so
  a regression the harness can't screenshot still fails CI.

## [2.11.2] - 2026-07-05

Readable, resizable modal on large / high-DPI displays (thanks @OlivierPS, #3).

### Changed
- **The modal's text now scales with your Obsidian "Interface font size."** The type
  ramp is based on Obsidian's `--font-ui-*` variables instead of fixed pixels, so the
  launcher grows with the rest of the app rather than staying tiny on a 14" MacBook /
  Retina display. Fixed-px fallbacks preserve the previous look if a theme drops the
  base variables.
- **Larger, steadier modal.** It's wider on big screens (`clamp(680px, 56vw, 1040px)`)
  and can grow taller (up to `min(80dvh, 760px)`), with a comfortable min-height so it
  no longer resizes jarringly as the result count changes while typing. All three are
  exposed as `--vs-modal-width` / `--vs-modal-min-height` / `--vs-modal-max-height`
  variables, so a theme or CSS snippet can retune the size directly.
- Every remaining hardcoded font size (modal keycaps, the settings Pro pill and a few
  settings rows) now scales with the interface font too.

### Fixed
- A few settings-tab labels referenced the modal-scoped type ramp out of context, so
  their intended font size was silently dropped; they now size correctly.

## [2.11.1] - 2026-07-05

Obsidian community-review compliance fixes.

### Fixed
- Removed the redundant word "Obsidian" from the plugin description (it's implied by
  the plugin directory).
- Renamed the settings "General" section to "Display" (community guidelines advise
  against a generic "General" heading).
- The Undo link in the snippet-removed notice now gets its pointer cursor from a CSS
  class instead of an inline style.
- The input handler tracks IME composition via `compositionstart`/`compositionend`
  events instead of an unnecessary `InputEvent` type assertion.

## [2.11.0] - 2026-07-05

Phase 2 — a product-consolidation pass: present Vault Spotlight as one command
center (**Search / Workflows / Actions**) with Workflows as the center of gravity,
plus a maintainability refactor of the modal. No changes to search results.

### Changed
- **Reframed around three pillars.** The README and store description now lead with
  Search / Workflows / Actions; quick actions (calculator, date jump, capture,
  snippets) and advanced capabilities (profiles, aliases, integrations, API) sit
  below the fold. The pitch reads as one product, not a feature catalog.
- **Workflows are the primary saved object.** In Browse, saved Workflows now sort
  above search profiles and the legacy "Smart collections"; the Settings section is
  named **Workflows**, and profiles are framed as an advanced, optional context a
  workflow can restore.
- **Post-onboarding hints lead with the core.** The persistent footer hints now
  surface Actions (`Cmd/Ctrl+K`) and Workflows (`Cmd/Ctrl+S`) instead of niche mode
  triggers; the escape-literal hint shows only during first-run.

### Fixed
- Corrected now-inaccurate README/store copy (fact-checked against the code): the
  retired custom-search create path, the action palette being free (open/copy/rename)
  with only star/export/batch Pro, and Canvas/PDF/Bases search being Pro-only.

### Internal
- **SpotlightModal decomposition.** The ~2,400-line modal is down ~20% (to ~1,900),
  with its keyboard layer, search result-building, actions palette, and result
  context menu extracted into four focused modules (`keymap`, `resultBuilders`,
  `actionBuilders`, `contextMenu`) — all behavior-preserving and covered by the
  fixture-vault and modal interaction harnesses.
- CI now runs the full gate (typecheck + lint + build + both harnesses, with ripgrep
  installed) on every push to `master` and every PR, not only on a release tag.
- Added recall-boundary test coverage; aligned ripgrep line scoring to the 0-based
  basis the worker/in-process scorers use; documented the per-platform `npm ci`
  requirement for the esbuild-based harnesses.

## [2.10.0] - 2026-07-04

A robustness and polish pass driven by a full multi-agent audit of the plugin.

### Fixed
- **Free users can actually save a workflow now.** `Mod+S` was registered only
  after the Pro gate in the modal, so pressing it did nothing on the free tier even
  though Settings advertised it — the free "save up to two workflows" feature was
  unreachable. `Mod+S` now saves a workflow for every tier (the free limit is
  enforced with an upgrade notice), and it always saves a *workflow* rather than
  falling through to a dead custom-search branch.
- **Content search no longer drops legitimate matches under ripgrep.** The per-file
  match cap was as low as four results, so a dense note could be truncated below the
  requested result count — ripgrep returned fewer matches than the in-process
  fallback for the same query. The cap is now sized to the requested limit.
- **Search results are identical whether or not ripgrep truncates long lines.**
  ripgrep's column cap is aligned to the in-process/worker line cap (2000), so a
  match in columns 501–2000 no longer exists on mobile/fallback yet vanishes with
  ripgrep installed.
- Tie-broken content ordering is now truly engine-independent: ripgrep sorts by the
  same (score, path, line) comparator as the worker and in-process paths, so equal
  scores order identically even when no Canvas/Base results are merged.
- **Rename now works on the free tier.** The action palette locked "Rename" behind
  Pro while the right-click / Alt+Enter menu offered it ungated — the two paths are
  now consistent and rename is free everywhere (it's a basic file operation).
- Content-search result ordering no longer depends on whether ripgrep is installed:
  a Canvas or Base match and a deep-line note match now sort the same way with or
  without `rg`, so Pro/desktop and free/mobile see the same order for a query.
- "Ignore diacritics" now applies to heading, symbol, open-editor, and command
  search too — previously only filename search honored it, so with the setting on,
  `cafe` matched `Café.md` but not a `## Café` heading. All modes now agree.
- The off-thread content index is no longer abandoned for the rest of the session
  after a single slow scan on a very large vault. A transient timeout (a GC/OS pause
  or one heavy scan) now falls back in-process for just that query and keeps the
  worker; it's only retired after several consecutive timeouts.
- A mode-trigger prefix like `!!` no longer becomes silently unreachable when the
  escape character is `!` (the escape is matched first, so it shadowed the trigger).
  The escape character now reconciles against prefix overlaps, not just exact
  matches.
- Adding a search profile right after removing one no longer mints a duplicate id
  (the "Profile N" name reuses a number by list length), so removing, pinning, or
  activating one profile can't act on another.
- `level:` heading filters accept multi-digit levels predictably — `level:10` is
  parsed and clamped (dropping the filter) instead of leaking in as a search word.
- Touch: a scroll-drag that starts on a result no longer activates it and closes the
  launcher before you lift your finger (activation moved from press to click).
- IME: composing CJK text is no longer interrupted by drill-in navigation or the
  Enter-family and Pro shortcuts (`Mod`/`Shift`/`Alt`+Enter, `Mod`+`K`/`D`/`S`/Space).
- A preserved selection (e.g. after a passive background re-index) now stays scrolled
  into view instead of sitting off-screen until the next arrow key.
- Screen readers: result section labels are marked presentational so they're no
  longer exposed as stray, roleless items inside the results listbox.

### Performance
- Content search stays responsive (and uses less memory) on notes containing
  pathologically long machine-generated lines: each indexed line is capped in both
  the off-thread and in-process indexes, mirroring ripgrep's column cap. This most
  helps mobile, where the in-process index is the only content-search path.

### Changed
- Saved-search concepts are being consolidated toward **Workflows**. Creating new
  *custom searches* is retired (it overlapped heavily with workflows and its only
  entry point was broken); existing custom searches keep running as commands and are
  still managed in Settings. `Mod+S` saves a workflow.

### Internal
- **New fixture-vault interaction harness** (`tests/vault-harness.test.mjs`): bundles
  the real search modules and drives them over an on-disk fixture vault — typing
  queries and asserting the actual results (AND semantics, ranking, exclusions,
  diacritic folding, canvas/base, and ripgrep-vs-fallback recall/column/ordering
  parity when `rg` is installed). Unlike the prior source-string checks, it exercises
  production code end-to-end and is verified to fail when a search fix is reverted.
- **New modal interaction harness** (`tests/modal-harness.test.mjs`): runs the real
  `SpotlightModal` over a fake Obsidian DOM/keymap — opening the modal, checking the
  registered shortcuts, typing a query to results, activating with Enter to open a
  note, and saving a workflow end-to-end on the free tier. It is verified to fail
  when the free-workflow-save regression is reintroduced.
- Ripgrep line scoring now uses the same 0-based line basis as the worker/in-process
  scorers (was 1-based), so scores no longer drift by one at every tenth line.
- Repository hygiene: a `.gitattributes` pins line endings to LF so a Windows clone
  can't produce phantom CRLF churn, and `npm run lint` now fails on any ESLint
  warning (`--max-warnings 0`) instead of letting warnings ship green.
- Settings load is hardened further: an oversized `fileFrecency` map is pruned to its
  cap on load, the remaining boolean toggles are coerced against corrupt values, and
  the recent/starred caps are clamped to a sane maximum.
- Popout-window safety: the modal's focus-retry timers/rAF now run on the modal's own
  window.
- Full TypeScript `strict` mode is enabled, plus `noImplicitReturns` and
  `noFallthroughCasesInSwitch`.
- New unit tests cover profile-id de-duplication, escape/prefix reconciliation,
  multi-digit `level:` parsing, and the empty-query matcher contract.

## [2.9.1] - 2026-07-04

Follow-ups from a product critique of 2.9.0.

### Fixed
- The built-in "Follow-ups" and "Meeting notes" starter workflows used Boolean
  `OR`, which the query language does not support (it treated `OR` as a required
  word), so they returned no results. They now use working single-filter queries.

### Changed
- Workflows are genuinely usable on the free tier: you can now save **and re-run**
  up to two of your own workflows from Browse. Previously the 2-workflow free
  allowance existed in code but Browse only ever showed workflows to Pro users, so
  a saved free workflow was invisible. Pro remains unlimited and can load the
  curated starter presets. Settings and the README now state the policy clearly.
- The content-search empty state now notes that every word must appear on the same
  line (line-level AND matching), so results match expectations.

## [2.9.0] - 2026-07-04

A premium-feel polish pass plus a batch of correctness fixes surfaced by a
multi-agent review of the whole plugin.

### Performance
- Content search over vaults with Canvas or Bases files is smooth while typing
  again: each `.canvas`/`.base` file is now parsed once and cached (keyed by
  modified time) instead of being re-parsed on every keystroke.
- Heading search bounds its working set on very large, heading-dense vaults the
  same way content search already does, so a broad query stays responsive.

### Fixed
- The keyboard-shortcut hints in the footer now update immediately after a search
  or a mode switch, instead of continuing to advertise the previously-selected
  item's keys (some of which did nothing) until the first arrow press.
- The Pro preview pane no longer keeps showing the previous note when you switch
  into a mode with no results (e.g. Editors with no open tabs); it clears to
  "Nothing selected" to match the list.
- The Pro preview pane no longer flashes an empty body while arrowing between
  results — the previous note stays visible until the next one has rendered.
- Inline conversions of negative quantities now work (e.g. `-40 c to f`).
- A zero-padded year below 100 in a date jump (e.g. `0050-01-01`) is no longer
  silently shifted into the 1900s.
- Search-result highlights stay correctly aligned for notes containing characters
  whose lowercase form changes length (e.g. the Turkish dotted "İ").
- Two search profiles or workflow presets whose names produce the same id no
  longer share it — so removing or pinning one can't affect the other. Saving a
  workflow whose name collides with an existing one now gets a distinct id.
- Content-search results are now identical whether or not the off-thread index is
  available, via a deterministic tie-break when scores are equal.
- Home / End / Page Up / Page Down and Ctrl+N / Ctrl+P now defer to an active IME
  composition, matching the arrow keys, so composing text is never interrupted.
- The "Search aliases" setting is now shown locked (with an upgrade link) on the
  free tier instead of as an editable field whose contents were ignored.
- A mode-trigger prefix that collides with another trigger now snaps the field
  back to the value that actually took effect and explains why, instead of leaving
  a stale character on screen.
- Vault event listeners can no longer leak if the plugin is disabled during
  Obsidian's initial startup.

### Changed
- The launcher now has a subtle, deliberate entrance (a brief scale + fade), a
  reserved scrollbar gutter so rows don't shift when the list becomes scrollable,
  breathing room around the keyboard-selected row at the scroll edges, and an
  eased mode badge. All motion is disabled under "reduce motion".

## [2.8.1] - 2026-07-04

### Fixed
- Robustness hardening pass:
  - A ripgrep search for a very common word on a large vault no longer silently
    falls back to a slower full-vault scan on every keystroke; the partial
    ripgrep output is used instead, and a larger output buffer makes the overflow
    rarer.
  - If the ripgrep binary is moved or uninstalled while Obsidian is open, the
    plugin now re-discovers it on the next search instead of falling back forever.
  - Opening a content/heading/symbol hit whose file was shortened after indexing
    can no longer place the cursor past the end of the file.
  - Confirming a result whose tab was closed in the background (e.g. by sync) no
    longer fails silently — you get a clear notice instead of an unhandled error.
  - Typing a phrase like "next constructor" no longer produces an invalid date.
  - A corrupt or hand-edited `data.json` (malformed ranking data, unexpected
    types) can no longer crash the plugin on file open or during load.

## [2.8.0] - 2026-07-04

### Performance
- The launcher opens noticeably faster on large vaults: per-file tag/alias/time
  metadata is now built only for the results actually shown, instead of for every
  scored file before trimming to the visible list.
- Smoother keyboard navigation: arrowing through a long result list now restyles
  only the two rows that change (and rebuilds the footer only when the selected
  item's type changes) instead of re-touching every row on each keypress.
- Row hover/click/star/menu handlers are attached once to the list rather than
  re-bound to every row on each keystroke, cutting per-keystroke work.

### Added / Changed
- Content search now highlights the matched terms inside each snippet, so the
  hit reads the same way it already does in filenames and the preview pane.
- The Pro preview pane's empty and error states are now a proper icon + title +
  guidance card (matching the results list) instead of a single faint line.
- Badges, pills, and glyphs that render the accent colour on an accent tint now
  stay legible under pale accent themes (mint, yellow, pale blue).
- A more refined feel: a theme-aware modal shadow that reads on dark backgrounds,
  the selection bar glides with the cursor instead of popping, and the search
  glyph lifts to the accent when the field is focused. Spacing, type, and radius
  now come from one documented token scale.

### Fixed
- Opening a content/heading/symbol result from the right-click menu now scrolls
  the note to the matched line, matching Enter's behaviour.
- Batch star/unstar now reports the number of files it actually changed.
- The action palette can no longer leave the loading skeleton on screen if it
  fails to build.

## [2.7.2] - 2026-07-04

### Changed
- The result and preview panes now use a slim, hover-revealed scrollbar in place
  of the platform default.

### Fixed
- Reaching the top or bottom of the result list or preview no longer scrolls the
  vault behind the modal (scroll is now contained to the pane).

## [2.7.1] - 2026-07-04

### Fixed
- Saving a workflow or profile with `Cmd/Ctrl+S` no longer records it as the
  `files` mode regardless of the mode you were in — the live mode and query are
  now captured correctly.
- Content-search exclude folders are matched case-insensitively by ripgrep too,
  so results no longer differ from the built-in index depending on whether
  ripgrep is installed.
- Files with a future-dated modification time (clock skew or imports) can no
  longer inflate their ranking and pin themselves to the top of results.
- IME composition (e.g. CJK input) is no longer hijacked by result-list
  navigation and activation keys (Arrow/Enter/Tab/Escape).
- Per-file usage data (frecency) can no longer leak between a disable and
  re-enable within the same session.

### Changed
- Internal robustness: contain a failing result action instead of leaving an
  unhandled rejection, kill any in-flight ripgrep process on unload/command
  change, coalesce concurrent ripgrep availability probes, and give id-less
  imported profiles unique ids.

## [2.7.0] - 2026-07-04

### Changed
- Design pass across the launcher for a more polished, high-end feel: the
  keyboard selection now clearly dominates hover, result badges use a calmer,
  meaningful colour system, the loading skeleton mirrors real rows, and the
  empty state and Pro upsell were refreshed. Consistent radius/type scale and a
  single keycap style throughout.
- Settings tab reorganised with clear **License**, **General**, and feature
  sections, one consistent **Pro** badge on gated rows, and locked rows now show
  a lock and an upgrade link instead of an empty control.

### Added
- More keyboard navigation: **Home/End**, **PageUp/PageDown**, and
  **Ctrl+N / Ctrl+P** to move through results; selection now clamps at the ends
  instead of wrapping.
- A seeded query is selected on open, so the first keystroke replaces it.
- Reduced-motion and Windows High Contrast support, per-row screen-reader state,
  and result-count / "no results" announcements.

### Fixed
- Keyboard selection no longer jumps when the mouse rests over the list during
  scrolling, and a background re-index keeps your place instead of resetting to
  the top.
- A slow content search keeps the previous results visible (dimmed) instead of
  flashing to skeletons on every keystroke.
- The action palette is now contextual: calculator/date/capture/snippet rows get
  their own actions, and file-batch operations only appear when results contain
  files. The footer no longer advertises a menu shortcut on rows that have none.
- Batch export / MOC / append-links now report failures instead of failing
  silently, and a few open-file paths gained error handling.

## [2.6.4] - 2026-07-04

### Fixed
- Resolved 34 `@typescript-eslint/no-unsafe-*` findings from the Obsidian plugin
  review. These were type-resolution gaps in the build config rather than unsafe
  runtime code, so behavior is unchanged:
  - Bumped the TypeScript `lib` from ES2016 to ES2020, matching the stdlib APIs
    the code already uses (`Object.values`/`Object.entries`, `Promise.allSettled`,
    `Promise.prototype.finally`). These typed correctly locally only because
    `@types/node` backfilled them; the review environment did not.
  - Routed the `moment` call sites through a callable-typed alias so date
    formatting stays typed even under `esModuleInterop`, where Obsidian's
    `export =` re-export of moment otherwise loses its call signature.

## [2.6.3] - 2026-07-03

### Fixed
- Batch ops no longer risk mutating the wrong files: stale multi-select is pruned
  to the visible results on each search, and batch prompts show the affected count.
- Escape-char / mode-prefix collisions are reconciled live so a settings change
  can't silently disable a search mode.
- Date-jump and quick capture honor the Daily Notes / Periodic Notes template when
  creating a note instead of leaving it blank.
- Diacritic-folded fuzzy matches map highlight indices back to the original string,
  so NFD (macOS) filenames highlight the right characters.
- Pro custom-search commands are registered/revoked on runtime license changes.
- Cleared the drill-prefix timer on close so no search runs against a closed modal.
- WorkerIndex detects a silently-killed worker in ~3s (warm) instead of 15s.

### Changed
- Footer shortcut hints use the platform modifier (Cmd on macOS).
- Stable `aria-live` status node so result counts are announced.
- Use the Platform API instead of `navigator.*` for OS detection.
- Renamed the "Search commands" command to "Run action".

## [2.6.2] - 2026-07-03

### Changed
- Polished keyboard flow and preview.

## [2.6.1] - 2026-07-03

### Changed
- Polished modal UX and capture clarity.

## [2.6.0] - 2026-07-03

### Added
- Delight layer: inline calculator/converter, natural-language date jump, and
  quick capture (Free), plus Pro snippet insertion.

## [2.5.1] - 2026-07-03

### Fixed
- Search robustness, batch-op safety, and modal polish.

[2.6.4]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.6.4
[2.6.3]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.6.3
[2.6.2]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.6.2
[2.6.1]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.6.1
[2.6.0]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.6.0
[2.5.1]: https://github.com/israerusan/obsidian-vault-spotlight/releases/tag/2.5.1
