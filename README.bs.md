<p align="center">
  <a href="https://zonecode.ai">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="ZoneCode logo">
    </picture>
  </a>
</p>
<p align="center">ZoneCode je open source AI agent za programiranje.</p>
<p align="center">
  <a href="https://zonecode.ai/discord"><img alt="Discord" src="https://img.shields.io/discord/1391832426048651334?style=flat-square&label=discord" /></a>
  <a href="https://www.npmjs.com/package/@zonecode/cli"><img alt="npm" src="https://img.shields.io/npm/v/@zonecode/cli?style=flat-square" /></a>
  <a href="https://github.com/anomalyco/zonecode/actions/workflows/release.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/anomalyco/zonecode/release.yml?style=flat-square&branch=dev" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

[![ZoneCode Terminal UI](services/site/public/v1/docs/assets/lander/screenshot.png)](https://zonecode.ai)

---

### Instalacija

```bash
# YOLO
curl -fsSL https://zonecode.ai/v2/install | bash

# Package manageri
npm i -g @zonecode/cli@latest      # ili bun/pnpm/yarn
brew install anomalyco/tap/zonecode-v2 # macOS i Linux (preporučeno, uvijek ažurno)
brew install zonecode              # macOS i Linux (zvanična brew formula, rjeđe se ažurira)
sudo pacman -S zonecode            # Arch Linux (Stable)
paru -S zonecode-beta              # Arch Linux (Latest from AUR)
mise use -g zonecode               # Bilo koji OS
nix run github:anomalyco/zonecode  # Nix
```

> [!TIP]
> Ukloni verzije starije od 0.1.x prije instalacije.

### Desktop aplikacija (BETA)

ZoneCode je dostupan i kao desktop aplikacija. Preuzmi je sa [zonecode.ai/download](https://zonecode.ai/download).

| Platforma             | Preuzimanje                        |
| --------------------- | ---------------------------------- |
| macOS (Apple Silicon) | `zonecode-desktop-mac-arm64.dmg`   |
| macOS (Intel)         | `zonecode-desktop-mac-x64.dmg`     |
| Windows               | `zonecode-desktop-win-x64.exe`     |
| Linux                 | `.deb`, `.rpm`, ili AppImage       |

```bash
# macOS (Homebrew)
brew install --cask zonecode-desktop
```

#### Instalacijski direktorij

Instalacijska skripta instalira ZoneCode u `$HOME/.zonecode/bin`.

### Agenti

ZoneCode uključuje dva ugrađena agenta između kojih možeš prebacivati tasterom `Tab`.

- **build** - Podrazumijevani agent sa punim pristupom za razvoj
- **plan** - Agent samo za čitanje za analizu i istraživanje koda
  - Podrazumijevano zabranjuje izmjene datoteka
  - Traži dozvolu prije pokretanja bash komandi
  - Idealan za istraživanje nepoznatih codebase-ova ili planiranje izmjena

Uključen je i **general** pod-agent za složene pretrage i višekoračne zadatke.
Koristi se interno i može se pozvati pomoću `@general` u porukama.

Saznaj više o [agentima](https://zonecode.ai/docs/agents).

### Dokumentacija

Za više informacija o konfiguraciji ZoneCode-a, [**pogledaj dokumentaciju**](https://zonecode.ai/docs).

### Doprinosi

Ako želiš doprinositi ZoneCode-u, pročitaj [upute za doprinošenje](./CONTRIBUTING.md) prije slanja pull requesta.

### Gradnja na ZoneCode-u

Ako radiš na projektu koji je povezan s ZoneCode-om i koristi "zonecode" kao dio naziva, npr. "zonecode-dashboard" ili "zonecode-mobile", dodaj napomenu u svoj README da projekat nije napravio ZoneCode tim i da nije povezan s nama.

---

**Pridruži se našoj zajednici** [Discord](https://discord.gg/zonecode) | [X.com](https://x.com/zonecode)
