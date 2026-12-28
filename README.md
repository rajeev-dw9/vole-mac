<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png"><img alt="Vole for Mac. Free up space. See what goes before it goes." src="docs/images/banner-light.png"></picture>
</p>

<p align="center">
  <a href="https://github.com/rajeev-dw9/vole-mac/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/rajeev-dw9/vole-mac?include_prereleases&color=1D4F91"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-1D4F91"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%2013%2B-1D4F91">
  <a href="https://github.com/rajeev-dw9/vole-mac/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/rajeev-dw9/vole-mac?color=1D4F91"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#why-it-is-built-carefully">Safety</a> ·
  <a href="docs/usage.md">Full guide</a> ·
  <a href="https://github.com/rajeev-dw9/vole">Vole for Linux</a>
</p>

Caches, old installers, Xcode leftovers, `node_modules` from three laptops ago. Your Mac says "storage almost full" but not what to do about it.

**Vole shows what is using the space, says in plain words what happens if each thing goes, and removes only the areas you ticked.** Free, open source, and it runs entirely on your own Mac.

> [!WARNING]
> **Early preview: this edition was built on Linux and has not been run on a Mac by its authors.** The app is tested against a stand-in engine, and the engine only as far as Linux allows. Have a backup, use the scans and `--dry-run` first, and read the list before you remove anything. [Be one of the first to try it](#be-one-of-the-first).

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/clean-confirm-dark.png"><img alt="Clean: the confirmation, with what goes and how large it is" src="docs/images/clean-confirm-light.png"></picture>

<sub>All pictures show made-up data.</sub>

## Why Vole

- **No mystery "junk".** Every area says what happens next: "Pages load slower the first time. Sign-ins and history stay."
- **You always see the list first.** Scans change nothing, and the page itself never deletes: changes run in Terminal, where you can watch them.
- **Careful defaults.** Areas that hold more than caches start unticked, and their row says what would be lost.
- **Private.** No account, no ads, no tracking. The page is served by your own Mac to your own browser.
- **Free for good.** GPL-3.0, every line is here.

## Install

Requires macOS 13 or newer, on Apple silicon or Intel.

1. Download [**Vole-2.0.0-macos.zip**](https://github.com/rajeev-dw9/vole-mac/releases/download/v2.0.0/Vole-2.0.0-macos.zip), open it and drag **Vole** to Applications.
2. Open it. macOS stops it the first time, because the app is not signed with a paid Apple developer certificate. On macOS 15 or newer, go to **System Settings > Privacy & Security** and click **Open Anyway**. On macOS 13 or 14, Control-click the app and choose **Open**.
3. Vole opens as a page in your browser. Press **Scan**: it only looks.

The zip has a "READ ME FIRST" file with more help.

## What it does

<table>
<tr>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/clean-review-dark.png"><img alt="Clean: every area with what happens if it goes" src="docs/images/clean-review-light.png"></picture>

**Clean with your eyes open.** Browsers, apps, developer tools and device backups, each with its size and what you would lose.

</td>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/analyze-folder-dark.png"><img alt="Analyze: a folder with its largest items" src="docs/images/analyze-folder-light.png"></picture>

**See what fills the disk.** Any folder as a list or a map, with its largest files. Open anything in Finder.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/purge-review-dark.png"><img alt="Build output: DerivedData, target and node_modules" src="docs/images/purge-review-light.png"></picture>

**Clear old build output.** `DerivedData`, `target`, `node_modules`, `.venv` and more. Recent projects start without a tick.

</td>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/installers-review-dark.png"><img alt="Installers: old disk images and packages" src="docs/images/installers-review-light.png"></picture>

**Find forgotten installers.** The `.dmg`, `.pkg` and `.zip` files still sitting in Downloads.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/status-dark.png"><img alt="Status: processor, memory, disks and battery" src="docs/images/status-light.png"></picture>

**Know what needs attention.** Processor, memory, disks, network, battery and temperature, with the answer in the headline.

</td>
<td width="50%" valign="top">

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/history-dark.png"><img alt="History: what each run removed" src="docs/images/history-light.png"></picture>

**A record of everything.** Every run and the files it removed, moved to the Trash or left alone.

</td>
</tr>
</table>

Vole also **uninstalls apps** with their support files, runs **maintenance** tasks, and has a complete [`vole` command](docs/usage.md#commands) for the terminal. These only look:

```bash
vole clean --dry-run     # what could go, nothing removed
vole analyze ~/Library   # what is filling the disk
vole status              # how the Mac is doing
```

## Why it is built carefully

A cleaner deletes things, so it should have to earn that.

- **You confirm before anything is removed.** Vole will not start a clean without a preview from the last 15 minutes.
- **Uninstalled apps go to the Trash.** An app installed by Homebrew is removed by Homebrew, for good. Clean, build output and installers are removed for good too, and the page says so.
- **When Vole cannot prove an item is safe, it leaves it alone.** System locations and shared files are protected.
- **Everything is logged** in `~/Library/Logs/vole`, and the History page reads it back.

The rules in full are in the [guide](docs/usage.md#safety-rules-in-detail).

## Be one of the first

This edition needs people with Macs more than anything else. Ten minutes helps:

1. Open Vole and look at **Status**, **Analyze** and a **Clean** scan. None of these change anything.
2. [Open an issue](https://github.com/rajeev-dw9/vole-mac/issues) with your macOS version, your Mac model, and what worked or did not. "It all worked" is just as useful.

**Like the idea? [Give it a star](https://github.com/rajeev-dw9/vole-mac).** That is how other people, and other testers, find it. To work on the code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and license

Vole is an unofficial fork of [Mole CLI (macOS)](https://github.com/tw93/Mole) by tw93 and contributors, whose engine it builds on. The app and its design are Vole's own. It is an independent project, not affiliated with or endorsed by the Mole project; [NOTICE](NOTICE) lists what changed. Please report Vole problems here, not there.

[GPL-3.0](LICENSE).
