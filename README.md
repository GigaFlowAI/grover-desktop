<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/grover-logo-dark.svg">
    <img alt="Grover" src=".github/assets/grover-logo-light.svg" width="120">
  </picture>
</p>

<h1 align="center">Grover desktop</h1>

The source of the Grover desktop app for Mac: the one app that gives Grover real browser tabs on
your computer and lets Grover read and send your texts from your own Mac. Anyone can
read, build and audit exactly what runs on their machine and what it can reach.

> **A read-only mirror.** This repository is exported one way from the private repository where
> Grover is built; changes land there first. Issues are welcome, and pull requests are read and
> ported with credit: see [Contributing](#contributing).

```text
Grover desktop app (this repository)              the Grover platform (not in this repository)
┌──────────────────────────────────────────┐
│ apps/desktop          Electron shell: the │  device socket, versioned
│                       web app, tabs, menu │◄──────────────────────────► app.trygrover.ai
│ packages/local-imessage  texts on your    │  packages/device-protocol
│                       Mac (Messages part) │
└──────────────────────────────────────────┘
```

| Folder                     | What it is                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `apps/desktop`             | The Electron app. It shows the Grover web app and runs the browser tabs Grover works in.                      |
| `packages/local-imessage`  | The texts part: reads Messages on your Mac and sends only the drafts you approve, each at most once.          |
| `packages/device-protocol` | The versioned contract between the app and the Grover platform (pairing, device socket frames, capabilities). |

The app talks to the Grover platform only through `packages/device-protocol` and by loading the
web app. The server, its prompts and its models are not part of this repository.

## Install on your Mac

On a Mac with macOS 14 or later (Apple silicon or Intel):

1. Download **[Grover-mac.dmg](https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/Grover-mac.dmg)**
   (the latest [release](https://github.com/GigaFlowAI/grover-desktop/releases/latest)).
2. Open it and drag **Grover** onto **Applications**.
3. Open Grover from Applications and sign in with your Grover account.

Grover keeps itself up to date: when a new version is downloaded it asks to restart (Restart Now,
or Later: it updates the next time it opens). Then tap **Connect this Mac**, **Turn on texts**,
and give **"Grover"** (the app itself) Full Disk Access in System Settings › Privacy & Security:
drag the tile from the setup screen into the list, and click Quit & Reopen if macOS asks.

The dmg comes only with a release signed with Apple's Developer ID and notarized by Apple. Each
release lists the SHA-256 of its files (`Grover-mac.dmg.sha256`, `Grover-mac.zip.sha256`) and,
while this repository is public, their build provenance
(`gh attestation verify Grover-mac.dmg -R GigaFlowAI/grover-desktop`).

### From Terminal (developers, or a release with no dmg)

```sh
curl -fsSL https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/install.sh | sh
```

```text
download Grover-mac.zip (latest release, curl) ─► check its SHA-256
  ─► Apple-signed release: codesign --verify (one Apple team, app and texts part) ─► spctl: notarized ─► /Applications/Grover.app
  ─► release not signed by Apple: make "Grover Local" (first time only) ─► pin it in the texts part ─► sign inside out ─► codesign --verify ─► /Applications/Grover.app
```

| Step              | What happens                                                                                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Download          | `Grover-mac.zip` from this repository's latest [release](https://github.com/GigaFlowAI/grover-desktop/releases) (or `--version vX.Y.Z`'s), with curl, checked against its `Grover-mac.zip.sha256`. No GitHub account needed.                                      |
| Apple-signed      | A release signed with Apple's Developer ID is checked as it is: the app and its texts part signed by the same Apple team (`codesign --verify`), and notarized by Apple (`spctl`). Nothing is signed on your Mac.                                                  |
| Not Apple-signed  | The first time only, a certificate that exists only on your Mac, "Grover Local", is made in your login keychain (macOS asks for your password once). Its hash is pinned in the texts part and the app is signed with it, inside out, and checked with `codesign`. |
| Install           | Into `/Applications` (quit Grover first when updating). Nothing is opened, and you never type a password for Grover here: you sign in inside the app.                                                                                                             |
| Update            | An Apple-signed Grover updates itself. Otherwise run the same command again: the signer stays the same, so the Full Disk Access and Automation you gave "Grover" stay. An Apple-signed Grover is never replaced by a build that isn't.                            |
| From Grover Local | The first Apple-signed install over a "Grover Local" one: the signer changes, so macOS forgets the old permissions. The installer resets them, removes "Grover Local", and tells you to give Full Disk Access and Automation again and turn texts back on.        |
| Uninstall         | `curl -fsSL https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/install.sh \| sh -s -- --uninstall`                                                                                                                                             |

Moving from a "Grover Local" install to an Apple-signed release: use the command, or quit Grover and
drag the dmg's Grover over it. Either way the old signer's permissions and identity are cleaned up
once (with the dmg, when Grover first opens). Texts need an Apple-signed release on recent
macOS: macOS starts a login item only when it is signed by an Apple-issued Developer ID, so on a
"Grover Local" install the texts part may not start.

## Build and test

You need Node.js 22.5 or later and pnpm. One command runs every check (typecheck, tests, the
installer's syntax), the same one the `check` workflow runs:

```sh
pnpm install
pnpm check
```

The Mac app itself builds only on a Mac with Xcode (Swift, `lipo`, `codesign`):

```sh
node apps/desktop/scripts/release-app.cjs     # apps/desktop/dist/release/Grover-mac.zip, universal, ad hoc
# Install that build. The installer takes only Grover's own Apple team, and yours isn't signed by it:
sed 's/^TEAM_PIN=.*/TEAM_PIN=""/' install.sh | GROVER_INSTALL_BASE=file://$PWD/apps/desktop/dist/release sh
```

The `release` workflow does the same on a GitHub-hosted Mac for each release tag and publishes the
zip, its SHA-256 and `install.sh` as a GitHub Release. Once the repository variable `APPLE_TEAM_ID`
is set, its `sign` job signs the app with that team's Developer ID (hardened runtime, inside out),
notarizes it with Apple and staples the ticket; `install.sh` takes only that team's builds
(`apps/desktop/scripts/sign-release.cjs`), in the
protected `release` environment (deployable only from release tags, with a required reviewer) that
holds the certificate and the notary key; an unsigned build
is then never published.

## Security

Please report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes, not in a public
issue.

## Contributing

This repository is a **read-only mirror**. Grover is built in a private repository, and the code
here is exported from it one way: each export is one commit whose `Exported-From` trailer names
the source commit, and releases are tagged `vX.Y.Z`.

- **Issues are welcome.** Bug reports, questions and ideas all help.
- **Forks are welcome**, under the license below.
- **Pull requests are read, not merged here.** When we take a change, a maintainer ports it into
  the source repository with you credited as a co-author, and it reaches this repository with the
  next export. We then close the pull request with a link to that export.

## License

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Trademarks

The license covers the code only. "Grover" and the Grover logos are trademarks of GigaFlowAI and
are not licensed for use; a fork you distribute needs its own name and icon.
