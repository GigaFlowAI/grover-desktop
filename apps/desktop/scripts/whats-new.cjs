#!/usr/bin/env node
// what a release changed, in plain words, for the update
// button. Written by hand in build/release-notes.json, published beside the zip as whats-new.json.
//
//   node scripts/whats-new.cjs --tag vX.Y.Z --out <whats-new.json>
//
// A release with no words of its own publishes no file, and the app says it in general words.
// Node builtins only: the release jobs run it with nothing installed.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const FILE = 'whats-new.json'
const SOURCE = path.join(__dirname, '..', 'build', 'release-notes.json')
const TAG = /^v(\d{1,6}\.\d{1,6}\.\d{1,6})$/
/** The app shows no more than this (src/contracts/update.ts). */
const MAX = 12
const CHARS = 200
const USAGE = 'Usage: node scripts/whats-new.cjs --tag vX.Y.Z --out <file>'

/** Why these lines can't be published, or null. */
function problemWith(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return 'needs at least one line'
  if (changes.length > MAX) return `has more than ${MAX} lines`
  for (const c of changes) {
    if (typeof c !== 'string' || c.trim() !== c || c === '') return 'has an empty or untrimmed line'
    if (c.length > CHARS) return `has a line over ${CHARS} characters: ${c.slice(0, 40)}…`
    if (/[\p{Cc}\p{Cf}]/u.test(c)) return 'has a control character'
  }
  return null
}

/** What `whats-new.json` holds for this tag, or null when the release has no words of its own. */
function whatsNewFor(notes, tag) {
  const m = TAG.exec(tag)
  if (!m) throw new Error(`not a release tag: ${tag}`)
  const version = m[1]
  if (!Object.hasOwn(notes, version)) return null
  const problem = problemWith(notes[version])
  if (problem) throw new Error(`build/release-notes.json: ${version} ${problem}`)
  return { version, changes: notes[version] }
}

function parseArgs(argv) {
  const o = { tag: '', out: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') continue
    else if (a === '--tag') o.tag = argv[++i] ?? ''
    else if (a === '--out') o.out = argv[++i] ?? ''
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (!TAG.test(o.tag)) throw new Error(`--tag needs a release tag like v0.2.0\n${USAGE}`)
  if (!o.out) throw new Error(`--out needs a file\n${USAGE}`)
  return o
}

module.exports = { FILE, SOURCE, MAX, CHARS, problemWith, whatsNewFor, parseArgs }

if (require.main === module) {
  try {
    const o = parseArgs(process.argv.slice(2))
    const found = whatsNewFor(JSON.parse(fs.readFileSync(SOURCE, 'utf8')), o.tag)
    if (found) {
      fs.writeFileSync(o.out, `${JSON.stringify(found, null, 2)}\n`)
      console.log(`whats-new: ${o.out}, ${found.changes.length} lines`)
    } else {
      console.log(`::warning::build/release-notes.json says nothing about ${o.tag}`)
    }
  } catch (e) {
    console.error(`whats-new: ${e.message}`)
    process.exit(2)
  }
}
