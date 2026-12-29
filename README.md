# Right Click Extension

**Developer tool** · Source under review

Capture selected text and links from a browser context menu through a native bridge.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`apps/extension/manifest.json`](apps/extension/manifest.json).

Inspect the context-menu and active-tab grants. The Edge host registration changes user settings. Keep it separate from building the extension. Check a fictional selection in a test profile.

## Scope and data

The extension uses a native messaging host for desktop communication. Registering it changes user settings. Use fictional selections and a separate browser profile.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the full command list. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run build
```

Build capture-tools before checking desktop packaging. Stage the bridge and service in the desktop binaries directory with the Tauri target suffix. Windows host registration is a separate action.

The `acceptance:installed` runner is absent from this snapshot. Inspect the [extension permissions](apps/extension/manifest.json) before any browser registration. Keep installed-host testing separate from the build above.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
