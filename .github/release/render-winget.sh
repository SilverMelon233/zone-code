#!/usr/bin/env bash
# render-winget.sh <sign-windows dir> <sign-desktop-windows-installer dir> <out dir>: writes the WinGet manifests for
# Anomaly.ZoneCode and Anomaly.ZoneCode.Desktop. Submission to microsoft/winget-pkgs is paused until the packages
# are accepted, so the workflow only uploads them.
. "$(dirname "$0")/lib.sh"

cli=$1 desktop=$2 out=$3
sum() { sha256 "$1" | cut -c1-64 | tr a-f A-F; }
base="https://zonecode.ai/files/bin/$ZONECODE_VERSION"
date=$(date -u +%F)
header() {
  printf '# yaml-language-server: $schema=https://aka.ms/winget-manifest.%s.1.12.0.schema.json\n\nPackageIdentifier: %s\nPackageVersion: %s\n' \
    "$2" "$1" "$ZONECODE_VERSION"
}
footer() { printf 'ManifestType: %s\nManifestVersion: 1.12.0\n' "$1"; }
manifests() {
  local id=$1 name=$2 description=$3 moniker=$4
  shift 4
  mkdir -p "$out/$id"
  { header "$id" version; echo "DefaultLocale: en-US"; footer version; } > "$out/$id/$id.yaml"
  { header "$id" installer; printf '%s\n' "$@" "ReleaseDate: $date"; footer installer; } > "$out/$id/$id.installer.yaml"
  {
    header "$id" defaultLocale
    printf '%s\n' "PackageLocale: en-US" "Publisher: ZoneCode" "PublisherUrl: https://anoma.ly/" \
      "PublisherSupportUrl: https://github.com/anomalyco/zonecode/issues" "PrivacyUrl: https://zonecode.ai/legal/privacy-policy" \
      "PackageName: $name" "PackageUrl: https://zonecode.ai/" "License: MIT" "LicenseUrl: https://github.com/anomalyco/zonecode/blob/HEAD/LICENSE" \
      "ShortDescription: $description" "Moniker: $moniker" "Tags:" "- ai" "- coding-agent" "- developer-tools" \
      "Documentations:" "- DocumentLabel: Docs" "  DocumentUrl: https://zonecode.ai/docs"
    footer defaultLocale
  } > "$out/$id/$id.locale.en-US.yaml"
}

manifests Anomaly.ZoneCode "ZoneCode CLI" "The open source AI coding agent for the terminal." zonecode \
  "InstallerType: zip" "NestedInstallerType: portable" "NestedInstallerFiles:" \
  "- RelativeFilePath: zonecode.exe" "  PortableCommandAlias: zonecode" "Commands:" "- zonecode" "Installers:" \
  "- Architecture: x64" "  InstallerUrl: $base/zonecode-windows-x64-baseline.zip" "  InstallerSha256: $(sum "$cli/zonecode-windows-x64-baseline.zip")" \
  "- Architecture: arm64" "  InstallerUrl: $base/zonecode-windows-arm64.zip" "  InstallerSha256: $(sum "$cli/zonecode-windows-arm64.zip")"

# The display name and uninstall key match what zonecode-rune-setup registers for ai.zonecode.desktop.
manifests Anomaly.ZoneCode.Desktop "ZoneCode" "The open source AI coding agent as a desktop app." zonecode-desktop \
  "InstallerType: exe" "Scope: user" "UpgradeBehavior: install" "ProductCode: ai.zonecode.desktop" \
  "InstallerSwitches:" "  Silent: --silent" "  SilentWithProgress: --silent" "  InstallLocation: --dir \"<INSTALLPATH>\"" \
  "Protocols:" "- zonecode" "Installers:" \
  "- Architecture: x64" "  InstallerUrl: $base/zonecode-desktop-win-x64.exe" "  InstallerSha256: $(sum "$desktop/zonecode-desktop-win-x64.exe")" \
  "- Architecture: arm64" "  InstallerUrl: $base/zonecode-desktop-win-arm64.exe" "  InstallerSha256: $(sum "$desktop/zonecode-desktop-win-arm64.exe")"
tail -n +1 "$out"/*/*
