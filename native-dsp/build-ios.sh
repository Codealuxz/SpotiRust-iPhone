#!/bin/sh
# Construit SpotiRustDSP.xcframework (iPhone + simulateur) pour le projet Xcode.
set -eu
cd "$(dirname "$0")"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export IPHONEOS_DEPLOYMENT_TARGET=15.0
# Xcode ne lit pas le bitcode du LLVM de Rust, plus récent que le sien.
export RUSTFLAGS="-C embed-bitcode=no"
cargo build --release --lib --target aarch64-apple-ios
cargo build --release --lib --target aarch64-apple-ios-sim
OUT=../ios/App/SpotiRustDSP.xcframework
rm -rf "$OUT"
xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/libspotirust_dsp.a -headers include \
  -library target/aarch64-apple-ios-sim/release/libspotirust_dsp.a -headers include \
  -output "$OUT"
