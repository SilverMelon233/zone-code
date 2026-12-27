#!/usr/bin/env bash
# render-homebrew.sh <sign-macos dir> <build-archives dir> <tap dir>: writes Formula zonecode-v2.rb with the
# hashes of the signed macOS and the Linux archives.
. "$(dirname "$0")/lib.sh"

macos=$1 archives=$2 tap=$3
sum() { sha256 "$1" | cut -c1-64; }
base="https://zonecode.ai/files/bin/$ZONECODE_VERSION"
cat > "$tap/zonecode-v2.rb" <<FORMULA
# typed: false
# frozen_string_literal: true

class ZonecodeV2 < Formula
  desc "ZoneCode V2 - the AI coding agent for the terminal"
  homepage "https://github.com/anomalyco/zonecode"
  version "$ZONECODE_VERSION"
  license "MIT"

  depends_on "ripgrep"
  conflicts_with "zonecode", because: "both install an zonecode binary"

  on_macos do
    if Hardware::CPU.arm?
      url "$base/zonecode-darwin-arm64.zip"
      sha256 "$(sum "$macos/zonecode-darwin-arm64.zip")"
    else
      url "$base/zonecode-darwin-x64-baseline.zip"
      sha256 "$(sum "$macos/zonecode-darwin-x64-baseline.zip")"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "$base/zonecode-linux-arm64.tar.gz"
      sha256 "$(sum "$archives/zonecode-linux-arm64.tar.gz")"
    else
      url "$base/zonecode-linux-x64-baseline.tar.gz"
      sha256 "$(sum "$archives/zonecode-linux-x64-baseline.tar.gz")"
    end
  end

  def install
    bin.install "zonecode"
  end
end
FORMULA
cat "$tap/zonecode-v2.rb"
