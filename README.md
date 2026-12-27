# Right Click Extension

Capture selected text and links from the browser context menu.

## Source overview

The workspace includes `apps/`, `packages/`, `crates/`, `tests/`, `schemas/`, `examples/`.

See `package.json`, `Cargo.toml` for dependencies and toolchain settings.

This source snapshot is under review. Some assets, datasets and local configuration may be absent. The checks below cover selected components. Full runtime behavior remains unverified.

## Local data

Keep personal workspaces, browser profiles, credentials, backups and exports outside this checkout. Use fictional test inputs. Review changes in a separate copy before sharing. Ignore rules cannot protect tracked files.


## Source checks

- Build capture-tools with Cargo first. Stage the native bridge and service in the desktop binaries directory with the Tauri target suffix before checking the desktop workspace.
- Install dependencies with npm ci --ignore-scripts and run npm run build.
- Check Rust with cargo check --locked --manifest-path Cargo.toml after preparing any desktop resources. This does not produce an installer.

## License

Source-available evaluation. See the root license file for the applicable terms. Third-party material retains its own terms.
