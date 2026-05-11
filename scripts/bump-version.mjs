#!/usr/bin/env node
// Bumps package.json#version based on how many tracked files changed
// since the last `v*` git tag (or, on the very first run, since HEAD~1).
//
//   - more than PATCH_THRESHOLD files touched -> minor bump (+0.1.0)
//   - 1..PATCH_THRESHOLD files touched         -> patch bump (+0.0.1)
//   - no changes / no git history              -> keep current version
//
// Invoked automatically by pnpm dist:mac / dist:win / dist:linux / dist:all.

import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PATCH_THRESHOLD = 5

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgPath = path.resolve(__dirname, '..', 'package.json')
const pkgRaw = readFileSync(pkgPath, 'utf8')
const pkg = JSON.parse(pkgRaw)

const current = String(pkg.version || '0.0.0')
const segments = current.split('.').map((part) => Number.parseInt(part, 10))
if (segments.length !== 3 || segments.some((n) => Number.isNaN(n))) {
  console.error(`[bump-version] unsupported version "${current}", expected semver MAJOR.MINOR.PATCH`)
  process.exit(1)
}
const [major, minor, patch] = segments

function git(cmd) {
  try {
    return execSync(`git ${cmd}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

function countChangedFiles() {
  // Prefer a real release marker.
  const lastTag = git('describe --tags --abbrev=0 --match "v*"')
  if (lastTag) {
    const diff = git(`diff --name-only ${lastTag}..HEAD`)
    return diff ? diff.split('\n').filter(Boolean).length : 0
  }
  // No previous tag yet — fall back to "since HEAD~1".
  const diff = git('diff --name-only HEAD~1..HEAD')
  return diff ? diff.split('\n').filter(Boolean).length : 0
}

const changedCount = countChangedFiles()

let next
if (changedCount > PATCH_THRESHOLD) {
  next = `${major}.${minor + 1}.0`
} else if (changedCount > 0) {
  next = `${major}.${minor}.${patch + 1}`
} else {
  console.log(`[bump-version] no changes detected, keeping ${current}`)
  process.exit(0)
}

pkg.version = next

// Preserve the file's trailing newline if it had one (npm convention).
const endsWithNewline = pkgRaw.endsWith('\n')
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + (endsWithNewline ? '\n' : ''), 'utf8')

const bumpKind = next.endsWith('.0') ? 'minor (+0.1.0)' : 'patch (+0.0.1)'
console.log(`[bump-version] ${changedCount} files changed -> ${current} -> ${next} [${bumpKind}]`)
