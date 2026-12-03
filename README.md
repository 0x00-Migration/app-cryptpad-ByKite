# CryptPad for Dopame OS (WIP — Migration Scaffold)

- **Upstream**: [cryptpad/cryptpad](https://github.com/cryptpad/cryptpad) (targeting `2026.5.1` single-process architecture per Star Hunter migration guide)
- **License**: AGPL-3.0
- **Status**: Initialized repository scaffold to lock Star Hunter claim slot. Migration work in progress.

## Planned Migration Scope
1. Run CryptPad `2026.5.1` single-process WebSocket/file backend inside Dopame runtime with persistent data stored under the app data directory (pure JS `tweetnacl` fallback).
2. Configure `origin` / `sandboxOrigin` for `http://acde.local`, replace `window.open` tab launches with in-window navigation or `acde:open`, and replace `confirm()` / `prompt()` with in-page accessible dialogs.
3. Ensure full semantic tree coverage and `acde:actions` (`>=3` core actions) for Dopame OS system agent operation.
4. Add 4 practical enhancements and automated two-pass `*.e2e.ts` persistence/stability tests.
