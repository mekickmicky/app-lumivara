# App Lumivara

Multi-account desktop prototype. The Farm/Buff controls remain in the UI, while their App runtime has been removed.

## Current prototype scope

- Electron desktop shell with a vertical account tab list, a top status bar, and right-side function tabs over the selected game area.
- The 50px function rail has its own space beside the game. Opening a function drawer overlays the game without resizing the game WebView.
- One persistent Electron session partition per account ID.
- Per-account page-load status and a bounded in-memory activity log (up to 80 events per account).
- One-click low-resource preset for the selected account's in-game settings panel.
- Account metadata (including the latest detected character name and class) stored in the Electron user-data directory.
- Account tabs show the game portrait, level, character name, silver, HP, and SP. See [account tab data](docs/account-tabs.md) for selectors and file ownership.
- Renderer UI hot reload through Vite; main/preload edits restart Electron through the dev script.
- Farm/Buff UI panels are retained, but their App controllers, game DOM adapter, packet bridge, and runtime are removed.

## Run (macOS development)

```sh
cd app-lumivara
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` opens the Electron app and starts Vite at `http://127.0.0.1:5178/`. Press Ctrl+C in the terminal to stop both. UI changes reload through Vite; changes to the Electron main/preload files restart Electron.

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
3. Switch between the tabs for several minutes. Check whether either game disconnects while its tab is hidden, whether popups work, and whether both remain responsive. The “หน้าเกมพร้อม” status only means the page loaded; it does not prove login or game connectivity.
4. Stop with Ctrl+C, start `pnpm dev` again, and confirm A and B restore their respective logins. Repeat after closing the app normally if needed.
5. Report the platform, login method, whether A/B stayed separate after reload and restart, any disconnects, and the exact error text or blocked URL if a step fails. Do not send passwords or session cookies.

Switching tabs hides the other game views but keeps their Electron sessions open. On 2026-11-26, the user reported that two separate logins, hidden-tab operation, restart persistence, and recovery after a network interruption all worked. The CLI smoke test validates only Electron cookie separation; OAuth popups and resource usage still need separate checks.

The “เหตุการณ์บัญชี” section records page loading, tab switches, reloads, blocked navigation, and WebView errors in memory for each account. It resets when the app exits and does not record passwords, cookies, or full URLs. “หน้าเกมพร้อม” means the game page loaded; it does not verify the game's WebSocket or server status.

## Low-resource game settings

Select an account, open **ตั้งค่า** inside that account's game page, then open the app's right-side **ตั้งค่า** tab and click **ตั้งค่าเกมประหยัดสุด**. The button applies the preset to the selected account only. If the settings controls are not present in the game page, the app shows an error and leaves the other accounts untouched.

The right-side **จุด**, **ฟาร์ม**, and **บัพ** tabs remain in the UI. Their Buff/Farm runtime and packet/DOM integration have been removed; activating those controls reports that the system is unavailable. See [control layout](../docs/app-lumivara-control-layout.md).

## Farm and Buff

The Farm Point, Auto Farm, and Buff panels are retained as requested, but their App runtime has been removed. The controls do not read or save game positions, run Farm recovery, click Buff skills, or send game packets. This does not affect the browser extension's Buff and Farm features.

Run the account-tab checks from the repository root:

```sh
node --test app-lumivara/tests/account-tab-data.test.cjs app-lumivara/tests/drawer-layout.test.cjs tests/buff-character-rotation-controller.test.cjs
pnpm build
cd app-lumivara
pnpm build
pnpm smoke:sessions
```

The preset uses the lowest options present in the supplied `setting.html`: low visual quality, 30 FPS, skill effects off, other players hidden, damage numbers off, music/sound off, and other optional visual notices off. It sets the game's automatic black-screen battery saver to **1 minute idle** but does not trigger the immediate black-screen button. Settings for login, language, game controls, and account management are not changed. The result reports how many controls were changed, already matched, or were missing/unsupported. Reopen the in-game settings to confirm the game retained them.

## Session behavior

Each account uses `persist:lumivara-account-<id>`. Removing an account removes its profile from the app list but deliberately retains its on-device WebView login data in this prototype. Session deletion needs a separate explicit workflow.

Use the `×` button at the end of an account tab to remove it. Electron asks for confirmation before removing the profile.

The app enables Electron's `backgroundThrottling: false` per game WebView and keeps hidden account views open. This is a feasibility measure, not a guarantee against server disconnects while a tab is hidden, the app is minimized, the device sleeps, or network connectivity is lost.

## Android

Android is not scaffolded in this desktop spike. Phase 1 will first confirm that the game can run in Android WebView with isolated concurrent sessions and a restricted bridge. The shared core will be kept JavaScript-only so the Android shell can reuse it.
