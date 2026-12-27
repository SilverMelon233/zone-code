<p align="center">
  <a href="https://zonecode.ai">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="ZoneCode logo">
    </picture>
  </a>
</p>
<p align="center">Açık kaynaklı yapay zeka kodlama asistanı.</p>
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

### Kurulum

```bash
# YOLO
curl -fsSL https://zonecode.ai/v2/install | bash

# Paket yöneticileri
npm i -g @zonecode/cli@latest      # veya bun/pnpm/yarn
brew install anomalyco/tap/zonecode-v2 # macOS ve Linux (önerilir, her zaman güncel)
brew install zonecode              # macOS ve Linux (resmi brew formülü, daha az güncellenir)
sudo pacman -S zonecode            # Arch Linux (Stable)
paru -S zonecode-beta              # Arch Linux (Latest from AUR)
mise use -g zonecode               # Tüm işletim sistemleri
nix run github:anomalyco/zonecode  # Nix
```

> [!TIP]
> Kurulumdan önce 0.1.x'ten eski sürümleri kaldırın.

### Masaüstü Uygulaması (BETA)

ZoneCode ayrıca masaüstü uygulaması olarak da mevcuttur. [zonecode.ai/download](https://zonecode.ai/download) adresinden indirebilirsiniz.

| Platform              | İndirme                            |
| --------------------- | ---------------------------------- |
| macOS (Apple Silicon) | `zonecode-desktop-mac-arm64.dmg`   |
| macOS (Intel)         | `zonecode-desktop-mac-x64.dmg`     |
| Windows               | `zonecode-desktop-win-x64.exe`     |
| Linux                 | `.deb`, `.rpm` veya AppImage       |

```bash
# macOS (Homebrew)
brew install --cask zonecode-desktop
```

#### Kurulum Dizini (Installation Directory)

Kurulum betiği, ZoneCode'u `$HOME/.zonecode/bin` dizinine kurar.

### Ajanlar

ZoneCode, `Tab` tuşuyla aralarında geçiş yapabileceğiniz iki yerleşik (built-in) ajan içerir.

- **build** - Varsayılan, geliştirme çalışmaları için tam erişimli ajan
- **plan** - Analiz ve kod keşfi için salt okunur ajan
  - Varsayılan olarak dosya düzenlemelerini reddeder
  - Bash komutlarını çalıştırmadan önce izin ister
  - Tanımadığınız kod tabanlarını keşfetmek veya değişiklikleri planlamak için ideal

Ayrıca, karmaşık aramalar ve çok adımlı görevler için bir **genel** alt ajan bulunmaktadır.
Bu dahili olarak kullanılır ve mesajlarda `@general` ile çağrılabilir.

[Ajanlar](https://zonecode.ai/docs/agents) hakkında daha fazla bilgi edinin.

### Dokümantasyon

ZoneCode'u nasıl yapılandıracağınız hakkında daha fazla bilgi için [**dokümantasyonumuza göz atın**](https://zonecode.ai/docs).

### Katkıda Bulunma

ZoneCode'a katkıda bulunmak istiyorsanız, lütfen bir pull request göndermeden önce [katkıda bulunma dokümanlarımızı](./CONTRIBUTING.md) okuyun.

### ZoneCode Üzerine Geliştirme

ZoneCode ile ilgili bir proje üzerinde çalışıyorsanız ve projenizin adının bir parçası olarak "zonecode" kullanıyorsanız (örneğin, "zonecode-dashboard" veya "zonecode-mobile"), lütfen README dosyanıza projenin ZoneCode ekibi tarafından geliştirilmediğini ve bizimle hiçbir şekilde bağlantılı olmadığını belirten bir not ekleyin.

---

**Topluluğumuza katılın** [Discord](https://discord.gg/zonecode) | [X.com](https://x.com/zonecode)
