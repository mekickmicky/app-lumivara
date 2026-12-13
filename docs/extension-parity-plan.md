# Extension parity plan for App Lumivara

Updated: 2026-11-26

## Goal and baseline

Move the verified Farm Point, Auto Farm, and Buff behavior from the working tree of `/Users/mekick/Desktop/my-game-helper` into this standalone Electron app. The extension remains the behavioral reference; the app must build and run without imports or runtime reads from that directory. Keep the extension untouched unless separately requested.

The app currently has isolated persistent game sessions and Farm/Buff controls, but its automation IPC rejects all commands and it has no game bridge or Farm/Buff controllers. `pnpm build` and `node --test tests/*.test.cjs` pass as of this plan. This proves only the existing renderer and account UI, not game automation. The extension working tree contains uncommitted changes: inspect the live source files for each feature and record the exact source state used. Do not treat older architecture documents or a clean commit as the current behavior.

The earlier migration did not work like the extension. Its exact failure has not been established. A key difference to investigate is the extension's `page-packet-bridge.js` in the MAIN world at `document_start`, which wraps WebSocket construction, versus the app's post-load `executeJavaScript` reads. Do not assume that adding a late bridge is equivalent.

## Required evidence for every feature

Before editing a feature, trace its entire path through the extension: UI trigger and config; messages and storage; DOM selectors and state reads; page bridge, payload and verified packet mapping if used; timings, retries, cancellation and recovery; post-action confirmation and status reporting. Record exact extension file paths/functions, app implementation paths, behavior retained, differences and unverified dependencies in `docs/extension-feature-reference.md`. Treat extension source and existing tests as evidence of implementation, not proof of successful game operation. Never invent a packet mapping. In particular, map selection stays with the extension's verified UI flow until a mapping is independently established.

## Delivery gates

1. **Reference and diagnostic contract.** Inventory the current extension paths for Farm Point, Auto Farm and Buff. Create the feature reference document. Define per-account readiness and command results (`accountId`, action, phase, success/reason, timestamp) without claiming a page load proves game readiness. State which observations require a user-run game check.
2. **Early game bridge in one account.** Establish a page-world bridge before the game's WebSocket construction, with allowed game origins and a narrow command interface. Probe installation, socket availability and request/response matching using code and nonvisual diagnostics. Handle reload, navigation, timeout, disposal and renderer crash. No Farm/Buff controller should depend on a bridge that has not passed this gate. Copy/adapt only necessary extension code into this repo with attribution.
3. **Farm Point vertical slice.** Read the extension's current map, coordinates and channel using the same selectors and normalization, save the point by stable account ID, read it back, and show a specific failure when the state is unavailable. Verify A/B storage isolation and restore after app restart. Distinguish a saved point from a confirmed in-game location.
4. **Auto Farm vertical slices.** Implement start/stop and live status first; then map selection through the verified game UI, movement and arrival confirmation, channel alignment, death/revive, cancellation and recovery in extension order. Gate each slice on observed state and report unsupported states. Preserve the extension's cleanup of controls and timers.
5. **Buff vertical slices.** Implement normal Buff only after its trigger, skill path, timing and readback are reproduced. Then add area/channel gates, class switching, SP recovery and character rotation with the extension's generation/cancellation and retry behavior. Coordinate conflicting actions with Auto Farm within one account.
6. **Multiple accounts and lifecycle.** Each account owns its session, bridge, config, timers, in-flight requests, controller state and log. Switching the visible account cannot retarget a running action. Verify A/B concurrency, reload, network interruption, stop, app restart, and no duplicate listeners/timers. Do not resume automation automatically without an explicit policy.

## Acceptance for each gate

- `pnpm build` and relevant focused tests pass; tests exercise boundaries, failures and cleanup rather than merely mirroring the implementation.
- The app has no imports, build inputs, or runtime paths into `my-game-helper`.
- `docs/extension-feature-reference.md` identifies source, carried behavior, remaining differences and exact game checks still needed.
- A live game claim is made only after the user reports a manual test. Do not read or capture the user's screen or use screenshots, accessibility snapshots, or computer-use UI inspection. Ask for values or descriptions only when code and command-line evidence cannot establish the result.
- Stop progression at a failing gate, report the observed reason and fix it before layering on more features. Keep the existing login/session workflow working.

## Execution order

Make small reviewable changes in this app repository. First ship gates 1–3, inspect results, then proceed through Auto Farm, Buff and multi-account recovery. After each gate, report modified files, source references, tests run, observed limitations and the next gate. The old extension architecture plan's shared package under the extension repository is a historical design, not a dependency for this app.
