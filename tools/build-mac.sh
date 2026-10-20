#!/bin/sh
# Builds, signs and notarizes the universal macOS app.
# Credentials come from tools/.env.signing (gitignored); copy tools/env.signing.example to create it.
set -e
cd "$(dirname "$0")/.."
ENV_FILE=tools/.env.signing
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy tools/env.signing.example)"; exit 1; }
set -a
. "$ENV_FILE"
set +a
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cd src-tauri
cargo tauri build --target universal-apple-darwin "$@"
