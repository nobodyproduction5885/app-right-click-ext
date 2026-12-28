# Right Click Extension · Current scope

Capture selected text and links from a browser context menu through a native bridge.

The extension uses a native messaging host for desktop communication. Registering it changes user settings. Use fictional selections and a separate browser profile.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../apps/extension/manifest.json). Compare the observed result with the expected behavior before relying on it.

Build capture-tools before checking desktop packaging. Stage the bridge and service in the desktop binaries directory with the Tauri target suffix. Windows host registration is a separate action.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Test references

- [`tests/artifact.test.mjs`](../tests/artifact.test.mjs)
- [`tests/background.test.mjs`](../tests/background.test.mjs)
- [`tests/database.test.mjs`](../tests/database.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
