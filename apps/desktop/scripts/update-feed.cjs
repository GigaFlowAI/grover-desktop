#!/usr/bin/env node
// the Mac app's download and update addresses on
// the public repository's GitHub Releases, and the update feed the sign job publishes with a
// signed release. Electron's own autoUpdater (Squirrel.Mac) reads the feed in its JSON
// form: the newest version and the zip to install, which is always this release's own zip.
//
//   node scripts/update-feed.cjs --tag vX.Y.Z --repo <owner/name> --out <releases.json>
//
// Every release file has a stable name, so `releases/latest/download/<name>` is the release
// marked Latest. Node builtins only: the sign job runs it with nothing installed.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

/** The release's files: stable names, the same in every release. */
const FILES = Object.freeze({
  zip: 'Grover-mac.zip',
  dmg: 'Grover-mac.dmg',
  feed: 'releases.json',
  installer: 'install.sh',
})

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const TAG = /^v(\d+\.\d+\.\d+)$/
const USAGE = 'Usage: node scripts/update-feed.cjs --tag vX.Y.Z --repo <owner/name> --out <file>'

/** A file of the release marked Latest. */
function latestUrl(repo, file) {
  if (!REPO.test(repo)) throw new Error(`not a repository: ${repo}`)
  return `https://github.com/${repo}/releases/latest/download/${file}`
}

/** A file of one release, by its tag. */
function releaseUrl(repo, tag, file) {
  if (!REPO.test(repo)) throw new Error(`not a repository: ${repo}`)
  if (!TAG.test(tag)) throw new Error(`not a release tag: ${tag}`)
  return `https://github.com/${repo}/releases/download/${tag}/${file}`
}

/** where an app checks for updates: the Latest release's feed. */
const feedUrl = (repo) => latestUrl(repo, FILES.feed)

/**
 * the feed in Squirrel.Mac's JSON form. Squirrel compares `currentRelease` with the app's
 * own CFBundleVersion and, when they differ, installs that release's `updateTo.url`: this tag's
 * zip, never the moving `latest` one, so the file it installs is the one this feed was made with.
 */
function feedFor({ tag, repo, date }) {
  const m = TAG.exec(tag)
  if (!m) throw new Error(`not a release tag: ${tag}`)
  const version = m[1]
  return {
    currentRelease: version,
    releases: [
      {
        version,
        updateTo: {
          version,
          name: `Grover ${tag}`,
          notes: `https://github.com/${repo}/releases/tag/${tag}`,
          pub_date: date.toISOString(),
          url: releaseUrl(repo, tag, FILES.zip),
        },
      },
    ],
  }
}

function parseArgs(argv) {
  const o = { tag: '', repo: '', out: '', help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') continue
    else if (a === '--tag') o.tag = argv[++i] ?? ''
    else if (a === '--repo') o.repo = argv[++i] ?? ''
    else if (a === '--out') o.out = argv[++i] ?? ''
    else if (a === '--help' || a === '-h') o.help = true
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (o.help) return o
  if (!TAG.test(o.tag)) throw new Error(`--tag needs a release tag like v0.2.0\n${USAGE}`)
  if (!REPO.test(o.repo)) throw new Error(`--repo needs owner/name\n${USAGE}`)
  if (!o.out) throw new Error(`--out needs a file\n${USAGE}`)
  return o
}

module.exports = { FILES, USAGE, latestUrl, releaseUrl, feedUrl, feedFor, parseArgs }

if (require.main === module) {
  try {
    const o = parseArgs(process.argv.slice(2))
    if (o.help) {
      console.log(USAGE)
      process.exit(0)
    }
    const feed = feedFor({ tag: o.tag, repo: o.repo, date: new Date() })
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true })
    fs.writeFileSync(o.out, `${JSON.stringify(feed, null, 2)}\n`)
    console.log(`update-feed: ${o.out} → ${feed.releases[0].updateTo.url}`)
  } catch (e) {
    console.error(`update-feed: ${e.message}`)
    process.exit(2)
  }
}
