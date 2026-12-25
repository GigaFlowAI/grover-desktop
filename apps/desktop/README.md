# Grover desktop

The Grover desktop app: a thin Electron shell that loads the Grover web app and lends it this
computer's machine powers, and nothing else: real browser tabs, texts in its own Messages part (on a
Mac), and a terminal (a PTY) that runs the coding agents you have installed, such as Claude Code.
Every screen and every product rule lives in the web app; this app runs processes, moves bytes and
shows native views. Each power is a versioned bridge capability with a defined behaviour in a plain
browser. It talks to Grover only through `@grover/device-protocol`.

The coding-agent session itself (the terminal screen, who may type, when Grover nudges the agent)
runs in the web app; this app only starts the agent in a PTY, from a plan the Grover API hands it
over its own device connection, and moves the bytes.

```sh
pnpm --dir apps/desktop setup      # Electron's binary, once
pnpm --dir apps/desktop test       # unit specs (Node only)
pnpm --dir apps/desktop test:e2e   # Electron specs (xvfb on Linux)
```

## Run it against local dev (Mac)

`pnpm desktop:dev-app` builds `Grover (Dev).app`, installs it in `/Applications` and prints the
next steps. It never opens the app.

| Flavour | Built by                             | Name           | Bundle id                  | Scheme       | Talks only to               |
| ------- | ------------------------------------ | -------------- | -------------------------- | ------------ | --------------------------- |
| dev     | `pnpm desktop:dev-app`               | `Grover (Dev)` | `ai.trygrover.desktop.dev` | `grover-dev` | `http://app.localhost:3000` |
| release | `pnpm desktop:dev-app -- --platform` | `Grover`       | `ai.trygrover.desktop`     | `grover`     | `https://app.trygrover.ai`  |

Each flavour has its icon, the Grover mark in Apple's rounded square: `build/icon.icns` (the app
and its nested texts part) and `build/icon-dev.icns` (the dev build, with an amber band). Both are
generated from the Grover mark by the brand tooling; don't edit them by hand.

The flavour is fixed in the build (`build/flavour.cjs`): a release build refuses any local host and
a dev build refuses the Grover platform. The two live side by side: separate ids, schemes, support
folders and Keychain items. `--platform` gives sign-in and pairing on the Grover platform, but no
texts (use the command-line install for those). The steps below run against a local Grover stack,
which only Grover's own developers have; it is the path for trying texts and browser tabs.

1. Once: a Mac on macOS 14 or later, `pnpm install`, and `scripts/dev-identity.sh` (a local
   "Grover Dev" signing identity, so macOS keeps the app's permissions across rebuilds; without it
   the app is signed ad hoc and you grant them again after each build).
2. Env: the lines local dev needs are local defaults in `.env.example`. For another `--origin` the
   command prints what to set and changes nothing, unless you add `--write-env` (it keeps a backup
   in `.env.before-dev-app`).
3. Start local dev: `task dev:up`.
4. `pnpm desktop:dev-app`, then `open "/Applications/Grover (Dev).app"`. If macOS refuses it the
   first time: right-click it in Finder, Open, Open.
5. Sign in, in the app's window.
6. Connect this Mac: in a browser, sign in at `http://app.localhost:3000/account/connections`, open
   Grover desktop, tap Connect, right-click **Open the Grover desktop app** and Copy Link. In the
   app: **Developer › Pair with a Link from the Clipboard**.
7. Texts (once the Messages part is in the build): turn on texts in the app, grant Full Disk Access
   to the Grover (Dev) app itself when asked (not the part inside it: macOS credits the part's
   access to the app), and click Quit & Reopen if macOS asks. Open Messages first: the first send
   asks to allow Automation ("control Messages") only while Messages is running.
8. Try: "what are my last texts?", a draft text to yourself (tap Send), and a web page Grover opens
   in a tab of the app. Use a test Apple ID for anything you record.
9. Remove it: `scripts/dev-uninstall.sh` (only the dev build's ids), then `task dev:stop`.
