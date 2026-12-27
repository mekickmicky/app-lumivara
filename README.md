# App Lumivara

Multi-account desktop prototype. Farm Point, per-account presets, Auto Dash, and Canvas render reduction are wired to the Farm settings. Auto Farm can return to a saved point and handle town/death recovery. Buff automation has source-level cycle, area/channel gates, rotation, and screen saver flows; real-game validation is pending.

## Current prototype scope

- Electron desktop shell with a vertical account tab list, a top status bar, and right-side function tabs over the selected game area.
- The 50px function rail has its own space beside the game. Opening a function drawer overlays the game without resizing the game WebView.
- One persistent Electron session partition per account ID.
- Per-account page-load status, separate game-client probe status, and a bounded in-memory activity log (up to 80 events per account). A page load alone does not mean the game client is ready.
- One-click low-resource preset for the selected account's in-game settings panel.
- Account metadata (including the latest detected character name and class) stored in the Electron user-data directory.
- Account tabs show the game portrait, level, character name, silver, HP, and SP. See [account tab data](docs/account-tabs.md) for selectors and file ownership.
- Renderer UI hot reload through Vite; main/preload edits restart Electron through the dev script.
- Farm Point is wired to read the current map, coordinates, and channel through an early page-world bridge; points and Buff settings save and restore with the stable account ID. Auto Farm return/recovery uses capability-checked scene navigation APIs and page-state readback.

## Run (macOS development)

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` opens the Electron app and starts Vite at `http://127.0.0.1:5178/`. Press Ctrl+C in the terminal to stop both. UI changes reload through Vite; changes to the Electron main/preload files (`desktop/*.cjs`, `desktop/*.json`) are loaded while the app runs, without closing game pages; the terminal says when a file still needs a restart. Type `r` and press Enter in the terminal to restart the app. How the main process is split up is described at the top of `desktop/main-core.cjs`.

To run the built renderer instead:

```sh
pnpm build
pnpm start
```

To check Electron's account cookie isolation without opening the game:

```sh
pnpm smoke:sessions
```

The smoke test uses a temporary Electron user-data directory and does not access the network or your saved accounts. Packaging signed Windows/macOS installers is a later phase.

## Manual game/session test

1. Run `pnpm dev`, press `+` at the bottom of the left sidebar, and log in to the game with the first test account. If login uses a popup, complete it and confirm the game opens in the new tab.
2. Add another account with `+` and log in with a **different** test account. The tabs use `account-n` until the game exposes a character name and class; then they show the character name and a class icon. Switch between the left tabs and confirm each still shows its own account; use “โหลดใหม่” on each and check both remain logged in.
3. Switch between tabs. Check whether either game disconnects while hidden, whether popups work, and whether both remain responsive. The page-loaded label only confirms document load. The app is wired to report bridge/socket/character observations; they do not prove server acceptance or successful game actions.
4. Stop with Ctrl+C, start `pnpm dev` again, and confirm A and B restore their respective logins. Repeat after closing the app normally if needed.
5. Report the platform, login method, whether A/B stayed separate after reload and restart, any disconnects, and the exact error text or blocked URL if a step fails. Do not send passwords or session cookies.

Switching tabs hides the other game views but keeps their Electron sessions open. On 2026-11-26, the user reported that two separate logins, hidden-tab operation, restart persistence, and recovery after a network interruption all worked. The CLI smoke test validates only Electron cookie separation; OAuth popups and resource usage still need separate checks.

The “เหตุการณ์บัญชี” section records page loading, tab switches, reloads, blocked navigation, and WebView errors in memory for each account. It resets when the app exits and does not record passwords, cookies, or full URLs.

## Low-resource game settings

Select an account, open **ตั้งค่า** inside that account's game page, then open the app's right-side **ตั้งค่า** tab and click **ตั้งค่าเกมประหยัดสุด**. The button applies the preset to the selected account only. If the settings controls are not present in the game page, the app shows an error and leaves the other accounts untouched.

The right-side **ฟาร์ม** tab owns per-account Farm Points, presets, Auto Dash and Canvas settings. Buff has a separate point anchor (with a one-time legacy copy from Farm Point when no Buff point exists), per-account settings and an app-owned controller, but its navigation tab is hidden in the current desktop UI. Auto Farm return/recovery, Dash and Canvas status appear in Farm. See [control layout](docs/control-layout.md) and the [extension feature reference](docs/extension-feature-reference.md).

## Farm and Buff

Farm Point reads the displayed map, X/Y, and channel, then saves the observation or a manually entered point to the selected account. Auto Farm recovery uses scene navigation and readback, without adding farm movement packets. Buff controls include normal loop, anchor travel/tolerance, fixed channel, character rotation and SP sit, party leader channel follow, original-class return, F9 assist marker, first-party map gate, and screen saver. Page reads and socket sends do not prove server acceptance. Neither Farm return nor Buff has been validated against a live game. Use the [Thai Buff test guide](docs/buff-live-test.md) for the manual Buff end-to-end matrix.

### Source validation

Run the source-level checks from the repository root:

```sh
node --test tests/*.test.cjs
pnpm build
```

For a manual Farm Point check, run `pnpm dev`, log in to account A, read and save a Farm Point, add account B and save a different point, then switch between accounts and restart the app to verify both values stay with their account. For Buff, use the manual matrix in [the extension feature reference](docs/extension-feature-reference.md). Start with a safe test character and verify each status and readback before testing combat actions.

The source tests and production build pass. Electron itself could not be started in this environment (`electron --version` aborts), so neither the bridge nor Buff flows have been verified in a running Electron app or a live game. This is not a claim of live-game success.

Run the account-tab checks from the repository root:

```sh
node --test tests/*.test.cjs
pnpm build
pnpm smoke:sessions
```

The preset uses the lowest options present in the supplied `setting.html`: low visual quality, 30 FPS, skill effects off, other players hidden, damage numbers off, music/sound off, and other optional visual notices off. It sets the game's automatic black-screen battery saver to **1 minute idle** but does not trigger the immediate black-screen button. Settings for login, language, game controls, and account management are not changed. The result reports how many controls were changed, already matched, or were missing/unsupported. Reopen the in-game settings to confirm the game retained them.

## Session behavior

Each account uses `persist:lumivara-account-<id>`. Removing an account removes its profile from the app list but deliberately retains its on-device WebView login data in this prototype. Session deletion needs a separate explicit workflow.

Use the `×` button at the end of an account tab to remove it. Electron asks for confirmation before removing the profile.

The app enables Electron's `backgroundThrottling: false` per game WebView and keeps hidden account views open. This is a feasibility measure, not a guarantee against server disconnects while a tab is hidden, the app is minimized, the device sleeps, or network connectivity is lost.

## Windows x64 portable build

The Windows desktop build targets Windows 10/11 on x64 Intel or AMD systems. It is an unsigned portable ZIP; Windows may show a SmartScreen warning because the app is not code-signed. Extract all files from the ZIP together into a writable folder and launch `Lumivara.exe`. Account profiles and settings are stored under the Windows user profile, independently of the extraction folder.

Build the archive from the repository root with Node.js 22.12 or later and pnpm installed:

```sh
pnpm install --frozen-lockfile
pnpm package:win-x64
```

The command creates `release/Lumivara-0.1.0-win.zip`. Copy or extract that archive on a Windows x64 machine to perform the manual checks below. No installer or publishing step is part of this workflow.

### Windows manual verification matrix

Use a test account and a safe game session. These checks verify visible behavior and persistence; status/readback from the game page is not proof that the game server accepted an action.

| Feature group | Manual check |
| --- | --- |
| Launch and account isolation | Launch the extracted app, add two test accounts, sign in separately, switch tabs, reload each account, and restart the app. Confirm the correct session and account data return to each tab. Remove a test profile and confirm the app’s removal prompt appears. |
| Quick controls and game display | On each Dashboard account card, change Auto Farm and World Boss controls and verify their status updates for that account. Choose a Farm Point preset and try “เดินไปฟาร์ม.” On the game view, click the minimap to walk, apply the low-resource preset in the in-game settings, and resize the app to check the game overlay/layout. Switch accounts and confirm each card keeps its own state. |
| Dashboard and farm meter | Open Dashboard and confirm account cards and farm meter values update. Reset one account’s meter and then all meters. Check warehouse refresh status and verify the displayed count after the storage window is opened and closed. Check the activity log for recent account events. |
| Save Mode | Open Dashboard and confirm eligible inactive accounts enter Save Mode. Select an account and confirm it unlocks. When automation is active, confirm any deferred status is visible. |
| World Boss | Enable World Boss automation and follow its displayed status through a controlled event. Verify it returns to the saved origin and restores prior Auto Farm/range settings where applicable. Also verify Farm range changes wait in the known World Boss area and apply after leaving it. |
| PK Watch | Open each account's in-game job menu once, choose distinct threat/safe classes, and verify the selections are account-specific. Confirm the current disabled class remains selectable while locked, unpaid, soon, and unsupported Novice choices are excluded. In a controlled session, verify watched-name switching by class ID, live class readback after the menu closes, and the safe-class timer after 30 seconds. Confirm Save Mode stays on and selecting the account tab unlocks it. |
| Telegram | Configure a test bot and chat, send the test message, and verify the enabled storage-full and character-death alerts. Do not share the bot token or chat ID in issue reports. |
| Farm | Read and save a Farm Point on account A, save a different point on B, then verify each restores after switching and restart. Check Auto Farm, range, Auto Dash, Canvas, and preset controls individually. |
| Buff | The Buff controller and settings are included in source, but the navigation tab is hidden in the current desktop UI. If the tab is exposed in the build under review, save a Buff Point separately from Farm Point, check presets and start/stop, then confirm configured channel/area/rotation status and readback before trying any game action. |

Record the Windows version, archive name, feature group, observed result, and any exact on-screen error. Do not include passwords, session cookies, or Telegram secrets. The game-facing automation still needs live manual validation; see [the extension feature reference](docs/extension-feature-reference.md), [control layout](docs/control-layout.md), and [the Thai Buff test guide](docs/buff-live-test.md) for additional detail.

## Android

The native Android prototype is in [`android/`](android/README.md). It hosts isolated game WebView profiles, account controls, background mode, and an optional GitHub release check. See the Android guide for setup, release publishing, signing, and manual verification details.
