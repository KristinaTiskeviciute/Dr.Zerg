# Dr. Zerg — decisions and notes

Changes to the original spec, agreed in planning (2026-10-24).

## Rules decided
- **Capsules:** 9 colorings (IDs 0–8), including red-red, yellow-yellow, blue-blue. Each next ID = previous ID + random 0–15, wrapped into 0–8.
- **Germ height by level** (rows counted from the bottom): levels 0–14 → 10, 15–16 → 11, 17–18 → 12, 19–20 → 13. See `germMaxRows` in `src/config.ts`.
- **Germ placement:** same color never exactly two cells apart in any of the four directions (rules out 3-in-a-row and red–gap–red). If every color is blocked, try the next cell. Colors repeat yellow, red, blue, then random.
- **Garbage count:** one piece per line cleared during a capsule's whole chain, so two lines at once count as 2. Minimum 2 lines, capped at 4. No extra bonus.
- **Garbage-caused clears** don't send garbage back.
- **Separate random streams:** germs, capsules and garbage columns each get their own seeded RNG (`deriveSeed`). Receiving garbage never changes your capsule sequence.
- **Soft drop on the ground locks immediately.** Otherwise a landed capsule locks after `LOCK_DELAY_MS`.
- **Speed ramp:** 8% faster every 10 capsules (`SPEEDUP_FACTOR` 0.92), capped at `MIN_FALL_INTERVAL_MS`, reset each round. Each step plays a rising chime and the Speed label flashes "Med ▲N".
- **Music tempo** follows: +5% per speed-up (max 1.5×), plus an extra +0.2 once any board in play is down to 3 germs or fewer — an approximation of the original's endgame music change.
- **Feel, from the NES data** (drmar.io wiki): sideways auto-repeat 267 ms then every 100 ms (was 170/50 — too twitchy). NES capsule fall starts faster than ours (Low 0.67 s, Med 0.33 s, Hi 0.23 s per row); kept ours slower for now. NES garbage falls at 4 frames/row; ours is deliberately slower by request (220 ms/row; loose halves 200 ms/row).
- **Pause between capsules:** a new capsule spawns at once and is controllable, but hangs at the top for `ENTRY_DELAY_MS` (350 ms) before gravity starts; soft drop skips the hang. Down still held from the last capsule doesn't skip it: the new capsule starts dropping when the hang ends (`SOFT_DROP_CARRY_MS`), unless you let go first; a fresh press drops at once. (Before, a held-over down did nothing until pressed again, which felt like lag at high speed.) (Tried first: a flying toss from the preview — stressful; then a pause where the capsule was visible but not controllable — swallowed early rotations. Both removed.)
- **Sliding into gaps:** a held left/right that's blocked is retried every step (like the NES's charged DAS), so a capsule slips into a side gap the moment it lines up, even with soft drop at high speed. Before, it only retried at the 100 ms repeat rate and could fall past the gap (`src/input/slide.test.ts`).
- **Auto-repeat speeds up with the fall:** NES timings (267 ms, then every 100 ms) at a fall interval of 500 ms or slower, shrinking to 117 ms / 50 ms at the fastest fall (`dasTimings` in `src/input/keyboard.ts`). Fixed NES timings felt too slow when everyone was fast. (2026-12-25: fastest delay 150 → 117 ms, and down held into a new capsule now waits 350 ms shrinking to 200 ms at the fastest fall instead of always 350 (`softDropCarryMs`); Speed Hi felt slow. At Hi's start: auto-repeat after 196 ms (was 211), down after 279 ms (was 350).) Left/right still held when a new capsule appears keeps its pause before the first move (so the new capsule isn't thrown sideways before you see it), but that pause now has its own value (`heldCarryMs`): 267 ms at normal speeds, shrinking quickly with the fall (square root of fastFeel) to about 117 ms at Hi's start, ~63 ms after 10 Hi speed-ups and 50 ms at the fastest fall (tried 83 ms there first: much better than before, but a smidge too long; then 67 ms; now trying 50 ms = 3 steps).
- **Rotating in the top row** works under the neck: the row above the bottle counts as free space, but only in the neck's columns (2–5, `NECK_COLS`). Over the shoulders the bottle is closed, so a capsule can't stick up above a tower at the side (it used to, and you'd top out).
- **Locking with a half in the neck:** the lower half goes in and clears normally; once the board settles, the top half drops in if there's room (and can continue the chain). If there's still no room, you've topped out. (The CPU still avoids these placements entirely.)
- **Garbage warning:** the moment the opponent's chain sends garbage, you hear a two-tone alarm and the queued pieces appear (blinking) as little pills on the bottle's left shoulder, until they drop after your capsule locks. Online: trigger the same when a `garbage` message arrives.
- **Fast garbage** (room/menu setting) also speeds up loose halves falling after a clear when you hold ↓ — same multiplier: 4× (`FAST_GARBAGE_MULTIPLIER`) at normal speeds, rising to 10× (`MAX_FAST_GARBAGE_MULTIPLIER`) at the fastest fall, like auto-repeat (`fastFeel` in config). A ↓ held over from the previous capsule counts here (`StepInput.downHeld`); it's only ignored for steering the new capsule (`src/input/held-down.test.ts`).
- **Juice:** germs show a defeated face and blink before bursting; capsule flashes white on lock; small screen shake on chains (2+) and when garbage lands; germ "squish" and chain sparkle sounds.
- **Controls** (trying out): ← → move, ↑ rotate clockwise, ↓ or Space = soft drop (held), Z/X rotate counter-clockwise/clockwise. No hard drop. Previous try was ↑/↓ both rotating with Space as drop.

## Milestones (revised)
1. ✅ Single-player  2. ✅ Polish feel (ongoing)  3. Vs CPU  4. Relay server + rooms  5. Online versus  6. Deploy  7. Later

## Vs CPU
- `src/core/match.ts`: two boards, shared seed per round (new seed each round), garbage routed to the other board, best of 3 (`ROUNDS_TO_WIN`). Same class will drive online play.
- `src/core/ai.ts`: the CPU searches every reachable resting spot (breadth-first over down/left/right/rotate, so it finds tucks and slide-unders), scores the resulting board (germs cleared, runs through germs, junk on top of germs, mixed-color stacks, height) and, on Normal/Hard, looks one capsule ahead. It then steers the capsule there with key presses at its own pace, re-planning as it falls.
- Skills (`CPU_SKILLS` in config): Easy / Normal / Hard differ in think time, key speed, mistake rate, soft drop, chain building and attack pace.
- Attacking: it values moves that send garbage, recognizes "chain ready" boards (one more half would clear 2+ lines) and builds toward them, and gets more aggressive the longer it goes without attacking (`attackEveryS`: Easy 60 s, Normal 40 s, Hard 25 s). Firing a chain is always worth more than holding it.
- Spawn cells (2026-12-26): a move that leaves the top-row cells where the next capsule appears filled counts as topping out, and filling row 1 of the middle columns costs 4000 (row 3 or higher costs 2000). Before, at level 20 the germs already reach row 3, so every board paid the 2000 and the CPU happily stacked under the spawn: it topped out after 2–5 capsules in half its games. Now it lasts 16+ capsules there (still no clears within 4 min: only 3 free rows). Levels 5 and 10 play the same; at 15/18, CPUs that top out last longer.
- Move search (`explore` in `src/core/ai.ts`) works on plain row/col/orientation numbers, no objects: same order and results as before (checked: identical key presses in 30 full games, identical spot lists and paths), much faster for both the look-ahead and path re-planning. The unit tests went from minutes to ~15 s.
- Panic mode: when capsule pieces (not germs) are within 6 rows of the top, it drops chain building and weighs stack height 5× — survive first.
- Human-ish timing: reaction time varies ±40%, and it sometimes hesitates 0.5–1.5 s (Easy 30%, Normal 8%, Hard never).
- Speed (2026-10-25 retune): all skills soft-drop, including down to the right height before a tuck/slide-under (it used to wait out gravity there — that was most of its time). Average time to clear its own board at Med: Easy ~3.7 min (L5) / ~5.3 min (L10), Normal ~2.1 / ~3.4 min, Hard ~1.2 / ~2.2 min. Hard makes no deliberate mistakes.
- **CPU hitches (2026-12-24; fixes 1 and 2 done).** A CPU picks its whole move in one frame when it gets a new capsule (`choosePlacement`), on the game thread. Measured in Node on a laptop: ~30–40 ms per decision at level 5 (up to ~95 ms for the first one, before the JS engine warms up), ~10 ms at high levels. A frame is 16.7 ms. Felt as stutters and jumps on a laptop, worst at the start of a round: the board is most open (more spots to try), the code is still cold, and every CPU gets its first capsule at the same moment. Cost grows with more opponents and lower CPU level; difficulty barely matters (all skills use look-ahead and the chain check); fall speed doesn't change the cost but makes the catch-up jump more visible.
  - Where the time goes: each candidate spot is played out up to 3 times (`simulate` in the main pass, the look-ahead and the chain check); the chain check (`chainPotential`) clones and resolves the board 24 times for each of the top 40 spots.
  - Fix 1 (planned first): keep each spot's first `simulate` result instead of redoing it; no change in play. Make the chain check cheaper (e.g. skip a column/color drop that has no same-color neighbours). Lowering `CHAIN_CANDIDATES` from 40 to 10 changed the chosen spot in only 0.5% of decisions (12 of 2,478, Hard, levels 3–18), none of which changed garbage sent right away. Still, prefer making the check cheaper over trimming it.
  - Fix 1 done (2026-12-24): each spot's `simulate` result is reused; `chainPotential` skips drops that can't make a run of 4; the move search (`explore`) and `resultKey` use numbers instead of strings. Same key presses as before in 24 full test games. Typical decision at L5 35 → 25 ms, L15 18 → 13 ms, L20 15 → 13 ms; worst spikes roughly halved. Still over a frame, so fix 2 is still needed. In the browser (Edge, 3 Hard CPUs at level 5, 3 × 40 s each): frames over 50 ms 157 → 53, worst frame 200 → 100–167 ms; game clock 100% of real time and CPU pace (~143 capsules/min) unchanged, i.e. not harder, just smoother. What's left: the look-ahead (8 more move searches + scoring, ~2/3 of a decision) and re-planning the path each step (~1 ms).
  - Fix 2 done (2026-12-24): `rank` does the decision's work as a generator; while the CPU thinks, `CpuController.thinkAhead` runs it up to `THINK_SLICE_MS` (3 ms) per step and saves results in an `Analysis` (keyed by spot, kept without the CPU's priorities, checked against a board fingerprint). The decision runs `rank` again at the same moment with the current priorities, mostly as look-ups, so play is unchanged (same key presses as fix 1 in 24 full test games). Slowest step per capsule at L5: Normal 16 → 5 ms (worst 30 → 10), Hard 16 → 6 ms (worst ~30 → ~22: Hard thinks for only 2–5 steps, so some work is left for the decision). Browser, same match as above: worst frame 33 → 17–18 ms (fix 1 was already smooth in that run; laptop conditions vary a lot between runs, compare only within one run). If Hard still stutters: run the decision in a worker (fix 3).
  - Fix 3 (most work): run the CPU in a Web Worker so it can never block drawing.
  - Measure before and after: time `CpuController.poll` per step over a 2-minute game at levels 5/15/20.
- Garbage placement stays random (spread-out columns), not aimed at tall stacks. "Garbage prefers tall columns" could be an optional room setting later.
- You and the CPU have separate level and speed. Fast garbage is a menu toggle in Vs CPU, on by default (also on by default in new online rooms). Vs CPU is the default menu mode so first-time visitors land on a match, not Solo.

## Online rooms (milestone 4)
- Relay: `server/index.ts` (Cloudflare Worker + Durable Object per room via `partyserver`, location hint `enam`). Room logic in `server/lobby.ts`. Messages in `src/net/protocol.ts`; the server validates everything it receives.
- Rooms: 4-letter codes without I/L/O, created by the client; link `/r/CODE`. Max 2 players; first in is host; host passes on when the host's seat is freed.
- Player id is per browser tab (sessionStorage), so two tabs = two players, and a reload keeps your seat.
- Disconnects: seat kept for `RECONNECT_GRACE_S`, auto-reconnect with backoff, then the seat is freed.
- Lobby: name, your level/speed (per player), Fast garbage (host only, locked once started), ready flags; host starts when both are ready. Server sends seed + relative 3 s countdown.

## Online versus (milestone 5)
- Board snapshots (`src/net/snapshot.ts`): 1 char per cell + falling capsule + next + popping cells + queued garbage + germ count, under 400 bytes; sent at `BOARD_SNAPSHOT_HZ` when changed and at least every 500 ms (doubles as heartbeat). Server checks the shape and relays.
- Garbage: your `garbageOut` → `garbage` message → opponent's queue (warning sound + shoulder preview).
- Results: each client reports `cleared` / `toppedOut` / `forfeit`; the server's first report decides the round. First to 3 round wins (shown as stars) takes the match, like the original — changed from the spec's "best of 3"; next round starts automatically after `ROUND_BREAK_MS` (4 s) with a new seed; match over → room back to the lobby.
- After a match: **Play again** (`playAgain`) marks you ready; the next match starts automatically once both have pressed it (no host Start needed). **Back to lobby** to change settings first.
- Shared pause: P sends `pause`; both boards freeze and hide; resume = 3 s countdown for both.
- No word from the opponent for 2 s → both pause ("Connection problem…"). Your own connection down → "Reconnecting…".
- Opponent disconnects → "Opponent disconnected (15 s)"; back in time → 3 s countdown; not back → they lose the match and their seat is freed.
- Rejoining a room mid-round with no game in the tab (reload) → that round is forfeited; you play from the next round.

## 3–4 players (Vs CPU)
- Menu: Vs CPU → Opponents 1 / 2 / 3. CPUs are named Spike, Buzz, Peep (just "CPU" when there's one). All CPUs share the CPU level/speed/skill settings.
- `Match` handles 2–4 players. Garbage targeting (Dr. Mario 64): the colors of a chain's first clear pick targets — blue → next player in seating order, yellow → two over, red → three over, wrapping and skipping players who are out; two colors in the first clear hit two players. With 2 players it always goes to the other.
- Topping out knocks you out of the round (board greyed with OUT). The round goes to whoever clears first, or the last one standing; simultaneous clears or everyone out at once = draw. First to 3 round wins.
- Layout: one opponent at full size; two at 0.6×, three at 0.5×, side by side. Side panel lists every player's stars and germs.
- **Outbreak mode** (3–4 players, "just for fun"): every chain's garbage goes to all other players still in. Vs CPU menu switch (shown with 2–3 CPUs) and a host-only room setting online; "Outbreak: ON" shows in the side panel. Other name ideas: Pandemic, Germ Storm, Chain Reaction.
- Online rooms take 2–4 players (seat order = join order). The host can start once 2+ are in and everyone is ready.
- Online targeting is done by the server (`src/core/targeting.ts`, shared with Vs CPU): clients send `garbage` with the chain's `firstColors`; the server sends it only to the targeted players.
- Knock-outs online: a `result` of toppedOut/forfeit marks you out (`out` message to everyone); the round ends when someone clears or one player is left (`lastStanding`). Someone gone past the grace period is knocked out and their seat freed; the match continues while 2+ players remain (with 2, the other player wins the match, as before).

## Visuals
- Pixel-art style: 16×16 sprites defined as text grids in `src/render/sprites.ts`, drawn on a small canvas and scaled up with pixelated rendering. Germs: red Spike (horns), yellow Buzz (antenna), blue Peep (three eyes).
- Font: Press Start 2P (SIL Open Font License), loaded from Google Fonts. Falls back to monospace offline.
- Retro page styling: checker background, CRT scanlines, square pixel buttons.

## Game controller
- `src/input/gamepad.ts`: any controller the browser maps to the standard layout (PS5 DualSense, Xbox…). Circle rotate ↻, Cross rotate ↺, D-pad/left stick move, down soft drop, D-pad up rotate ↻, Options pause. Cross/Options press the focused button on menus between rounds. Feeds the same input as the keyboard, so auto-repeat and the "held over from last capsule" rules match.
- Menus with a controller (`src/ui/padnav.ts`), whenever a menu is up (title, lobby, paused, between rounds; never during play): D-pad/stick move to the nearest control in that direction (held: repeats), left/right on a slider changes it by 5%, ✕ presses, ◯ goes back (closes the volume panel / deletes a letter). Create mutes voice. The selection stays outlined while the controller is in use (`body.pad-nav`).
- On-screen keyboard (`src/ui/osk.ts`): ✕ on a text box (your name, room code) opens it. Not for chat (voice covers that).
- Keyboard: ↑/↓ and Enter/Space work on the overlay menus too.
- Rumble (`src/input/rumble.ts`): lock tick, clears (stronger per chain step), garbage warning, garbage landing thump, round win/loss. Toggle button (🎮 Rumble) appears when a controller is connected. Uses the browser's `dual-rumble` effect where supported (Chrome/Edge); Firefox has no rumble.

## Audio
- Sound effects with **ZzFX** and music with **ZzFXM**, both MIT, vendored in `src/audio/` (no npm packages, no audio files). Sound definitions and the test tune are in `src/audio/sounds.ts`.
- Background music added (the spec originally said none). The current tune is a placeholder; a BeepBox export can replace it later.
- Mute (M key or button) and Music on/off buttons on every screen; both remembered in the browser.

## Online design decisions
- **No local 2-player.** Garbage is tested in single-player with the dev-only `9` key (sends yourself 2–4 pieces).
- **Level and speed are per player**, like the original. Same seed for both. Germ layouts match only if the levels match; the capsule sequence always matches.
- **Pause:** either player can pause; both boards freeze and hide; either can resume after a 3 s countdown.
- **Connection trouble:** heartbeat; nothing from the opponent for ~2 s → both boards auto-pause ("Connection problem…"). After `RECONNECT_GRACE_S`, the connected player wins the round.
- **No lockstep.** Each client simulates only its own board on the real clock; network delay only affects when you *see* opponent updates and garbage.
- **Start:** server sends "start in N ms" (relative), not an absolute time.
- **Simultaneous wins:** the server takes the first `result` it receives.
- **Reconnect identity:** random player ID kept in browser storage, sent with `join`. A page reload mid-round forfeits that round.
- **Hosting:** Cloudflare Workers + Durable Objects (via `partyserver`), frontend and relay in one `wrangler deploy`. Location hint: eastern North America.
- **New seed every round** of best-of-3.
- **Server restarts** (every deploy) lose the rooms: they're only in the Durable Object's memory. Everyone reconnects into a fresh, empty room with the same code (no CPUs, no match). A client that's mid-match when that happens goes back to the lobby with a toast instead of hanging (the server would reject the CPUs' boards). Keeping rooms in Durable Object storage would survive it; not done. Avoid deploying while people are playing.
- **Back to lobby between rounds:** a quiet button on the round result (not selected, so a stray ✕ or Enter right after a round can't press it). It ends the match for everyone; the others get a toast ("Amy went back to the lobby"). Not allowed mid-round (the server refuses).
- **One row between the stats columns** (decided, like local matches): your bottle first, labelled "You · Lv · speed", then the others, with the stats at the far edges (no stats between you and the others). Yours stays bigger, as before (same size 1-on-1, the others 0.6× against two, 0.5× against three); with couch guests everyone is the same size. Phones with the touch buttons showing keep their own layouts, since the buttons need the room.

## Touch controls (opt-in)
- Switch in the top bar, shown on touchscreens only, cycles off → buttons → swipe; off by default and remembered: being on a phone doesn't mean someone wants touch controls (decided). Buttons are the main style (swipes didn't feel right to Kris); swipes stay as an option.
- Buttons (`#touch-pad`): ◀ ▼ ▶ bottom-left, ↺ ↻ bottom-right, held like keys through `KeyboardInput.press/release` (◀ ▶ auto-repeat, ▼ held drops, several fingers at once). Portrait phones with buttons: the other bottles go on top, yours below them, buttons at the bottom; landscape phones: the clusters sit at the left and right edges. Board sizes leave room for them (`--pad-h` / `--pad-w`).
- Swipe (`src/input/touch.ts`, rules in `Gesture`, tested): drag sideways = one column per 1.1 cells of finger travel (first 1.3), keeps pushing into gaps; tap = rotate (left half ↺, right half ↻); drag down and hold = soft drop; sideways drift while dropping is ignored. Taps on buttons/menus/chat are never gestures.
- While on in a game: ⏸ button in the top bar, and the page doesn't scroll/zoom/select under your finger. Narrow screens show the top bar as icons.

## Local matches (same screen)
- Menu → Local → setup screen (`src/ui/local.ts`): each person presses ✕ on their controller to join (or "Join with keyboard", one keyboard player at most), CPUs fill seats, everyone sets level/speed. 2–4 seats, at least one person. People sit first (P1 gets the main bottle), named P1–P4; CPUs named after the germs.
- Plays as a `Match` like Vs CPU (same session kind, `local: true`): each person seat has its own `KeyboardInput`, fed only by their controller (`GamepadInput.route`); controllers that didn't join drive nothing. Any controller can pause and work the menus. Rumble goes to each player's own controller.
- Everyone equal on screen: every bottle the same size, all the bottles together in one row with the stats columns at the far edges; on portrait phones two stacked or 2×2 (three or four), with the stats columns underneath. No touch controls in local matches (everyone has a controller or the keyboard), even with the touch switch on. The countdown, pause and results cover the whole screen, not P1's bottle. No two players on one keyboard (decided).

## CPU players in online rooms
- The host adds CPUs in the lobby (seats count toward the 4); each has its own skill, level and speed. CPUs are always ready, named after the germs.
- The server never simulates: each round it gives every CPU to one of the people in the room, spreading them evenly (`assignCpus`, fewest first). That browser plays it in a Web Worker (`src/net/cpu-worker.ts`), so it keeps going in a background tab, and sends its board/garbage/result `as` the CPU (the server checks `playsFor`). Garbage aimed at a CPU goes to its runner with `to`.
- CPUs wait whenever the round is held for everyone (pause, away, quiet, result) but keep playing if their runner's own board is over.
- Someone leaves for good: the CPUs they were playing are knocked out for that round, and go to someone else next round. A rejoin mid-round forfeits your CPUs along with you. Only CPUs left = empty room.

## Couch guests (mixed local + online)
- In an online room any browser can add couch guests: extra people on that screen, each with their own controller. To the server a guest is a seat with `guestOf` = the browser's player id; it reuses the CPU path (`as` on board/garbage/result, checked by `playsFor`; garbage for a guest goes to its browser with `to`). Unlike a CPU, a guest always stays with its browser.
- Guests are always ready, here/away exactly when their browser is, and leave with it (knocked out for the round, seats freed). A browser with guests counts as that busy when CPUs are shared out. Count toward the 4 seats. Lobby only to add/change/remove, and only by their own browser.
- Decided: join by pressing ✕ in the online lobby on a controller not in use (like the local setup); names default to "<name> 2", editable (on-screen keyboard on a controller); the browser's main player keeps the keyboard and any controller that isn't a guest's; no touch controls; same everyone-equal layout as local matches. Phones: guests can only be added in landscape (portrait says to turn the phone); turning to portrait mid-match falls back to the local portrait layout, smaller but intact.
- Lobby (`src/ui/lobby.ts`): each browser remembers which controller each of its guests plays with. Your own controller is the one you came into the room with, or the first one you move around the lobby with; any other controller pressing ✕ adds a guest named `<your name> 2`. Your guests' rows have a name box (on-screen keyboard on a controller), level, speed and remove; others see them with a COUCH tag and whose screen they're on. Guests left over after a reload (no controller any more) are removed. A hint shows while there's a spare controller and a free seat.
- Playing: an online session has a `guests` list (empty in most rooms, so every loop over it does nothing). Each guest has their own `Game`, `KeyboardInput` fed only by their controller (other controllers and the keyboard drive you), rumble on their controller (yours goes only to your own controller then), boards/garbage/results sent `as` them, and garbage `to` them lands on their board. The small bottles are your guests first, then the opponents (`oppSlot`). The round is only 'over' for this screen once you and all your guests are done. With guests, the screen uses the local everyone-equal layout and names everyone (no "You"), and there are no touch controls.
- Built in phases: server and messages, lobby, playing (all done); layout polish and more online test coverage as needed.

## Chat and emotes (online)
- A tab docked at the right edge in online rooms (lobby and matches); collapsible, remembered per browser, with an unread count while collapsed. The page keeps room for it (`--chat-room`), except in narrow windows where it covers the game.
- Always readable, but typing and emotes only work outside of play: lobby, pause, result screens. While anyone's playing the text box and emotes are disabled.
- `T` starts typing, Enter sends, Esc stops typing. While typing, game keys and shortcuts (P, M, Z, X, Space…) go to the text box (`isTyping` in src/ui/chat.ts).
- 8 emotes (`EMOTES` in src/net/protocol.ts), sent by index; keys 1–8 or the buttons. They pop up big over the sender's bottle (or the lobby).
- The server keeps the last 30 lines (sent on join/rejoin) and limits each player to a burst of 5 messages, then 1/s (server/chat.ts). Text is shown with textContent only.
- After a round ends the boards stay visible for ROUND_END_LINGER_MS (2 s) before the result covers them; the online break between rounds went from 4 s to 6 s to keep the same time on the result screen.

## Voice chat (online)
- WebRTC, one direct audio connection per pair of players in voice (up to 3 each); the room server only passes the setup messages along (`rtc`, checked by `isRtcSignal`). The player with the smaller id makes the call. Audio never goes through the room server.
- Join from the chat tab; works in the lobby and during matches. Mute: the button, V, or Create on a controller. No mic permission → listen only.
- `/api/ice` gives the browser its network servers: STUN only by default (works when two players can connect directly, most home networks). With a Cloudflare TURN key set as secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, it adds relay credentials (6 h) for players who can't. TURN: 1,000 GB/month free, then $0.05/GB; voice is ~20 MB per hour per stream.
- Players see each other's IP addresses on direct connections (fine among friends). Game sounds can leak into an open mic: headphones recommended.
- Leaving voice / dropping clears your voice flag on the server; after a reconnect the client turns it back on.

## Later (not scheduled)
- **Flash mode** (from Dr. Mario 64): germs mixed with 3 flashing ones, one per color; first to clear all 3 wins. Good for short online rounds — could be a room setting.
- **3–4 players with color targeting** (from Dr. Mario 64): the color of your first clear in a combo picks the target. Blue → next player right, yellow → 2 right, red → 3 right, wrapping; two colors at once hit two players; retired players skipped.
- **Team Battle stock** (Dr. Mario 64): attacks to a teammate are stored (up to 4) and boost the next attack.
- **Marathon** (single-player): a germ row rises every 20 s; chains pause the timer.
- **Score Attack** mode (no garbage).
- **Levels 21–23** (up to 96 germs, as in Dr. Mario 64 Classic).
- Rebindable keys, mobile touch controls.
- Snapshot rate 20 Hz if the opponent's board feels too delayed.
- The name "Zerg" is a Blizzard trademark — fine among friends, reconsider if Dr. Zerg goes public.
- Cheap keyboards can drop keys when many are held; that's hardware ghosting, not the game.
