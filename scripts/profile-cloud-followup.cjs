'use strict'

const fs = require('node:fs')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { chromium } = require('playwright')
const { sampleProfile, sampleOrigins } = require('./profile-browser.cjs')

const repository = 'bubkoo/bubkoo'
const home = 'https://github.com/bubkoo'
const stableSources = {
  'daily-saying.svg': 'https://bubkoo-server.vercel.app/profile/daily-saying.svg',
  '365dots.svg': 'https://bubkoo-server.vercel.app/profile/365dots.svg',
}
const expectedDate = process.env.PROFILE_EXPECTED_DATE || '2026-12-16'
const recoverySuffix = `?profile-recovery=${expectedDate}`
const allowedSources = Object.fromEntries(Object.entries(stableSources).map(([file, url]) => [
  file, [url, url + recoverySuffix],
]))
const publish = process.argv.includes('--publish')
const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })
const readmePath = '/contents/README.md'
const previewBranch = `codex/profile-image-recovery-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`
const smokeBranch = 'codex/profile-cloud-followup-smoke-v2'
const report = { expectedDate, publish, observations: [] }

function record(fields) {
  report.observations.push(fields)
  fs.writeFileSync('profile-cloud-followup.json', JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(fields))
}

async function github(path, { method = 'GET', data } = {}) {
  assert.ok(process.env.GH_TOKEN, `GitHub credentials are required for ${method} ${path}`)
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  assert.ok(response.ok, `GitHub returned ${response.status} for ${method} ${path}`)
  return response.json()
}

async function review(browser, phase, pageUrl, expectedSources, tries = 4) {
  let consecutive = 0
  let sample
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 12000))
    sample = await sampleProfile(browser, { pageUrl, expectedDate, expectedSources })
    record({ phase, ...sample })
    consecutive = sample.ok ? consecutive + 1 : 0
    if (consecutive === 2) return { ok: true, sample }
  }
  return { ok: false, sample }
}

function replaceSource(readme, source, updated) {
  const exact = `src="${source}"`
  const index = readme.indexOf(exact)
  assert.ok(index >= 0 && readme.lastIndexOf(exact) === index, `README no longer has a unique image source ${source}`)
  return readme.replace(exact, `src="${updated}"`)
}

function saveReadme(branch, sha, readme, message) {
  return github(readmePath, { method: 'PUT', data: {
    branch, sha, message, content: Buffer.from(readme).toString('base64'),
  } })
}

function updatePreviewReadme(original, sources) {
  assert.equal(original.encoding, 'base64')
  const readme = Buffer.from(original.content, 'base64').toString()
  let updated = readme
  for (const [file, source] of Object.entries(stableSources)) {
    if (source !== sources[file]) updated = replaceSource(updated, source, sources[file])
  }
  assert.notEqual(updated, readme)
  return updated
}

async function verifyPreview(browser, branch, original, updated, sources) {
  const preview = await saveReadme(branch, original.sha, updated, 'Verify a fresh GitHub image proxy URL')
  const previewUrl = `https://github.com/${repository}/blob/${preview.commit.sha}/README.md`
  if (!(await review(browser, 'preview', previewUrl, sources)).ok) {
    throw Error('The preview did not show two complete, current images')
  }
}

async function recover(browser, sources) {
  assert.equal(clock.format(new Date()), expectedDate, 'The Beijing date changed during follow-up')
  const master = await github('/git/ref/heads/master')
  const original = await github(`${readmePath}?ref=${master.object.sha}`)
  const updated = updatePreviewReadme(original, sources)
  await github('/git/refs', { method: 'POST', data: { ref: `refs/heads/${previewBranch}`, sha: master.object.sha } })
  await verifyPreview(browser, previewBranch, original, updated, sources)

  const existing = await review(browser, 'confirm-before-publishing', home, stableSources, 2)
  if (existing.ok) return 'recovered-without-changes'
  const latest = await github(`${readmePath}?ref=master`)
  assert.equal(latest.sha, original.sha, 'README changed during validation')
  assert.equal(clock.format(new Date()), expectedDate, 'The Beijing date changed before publication')
  const deployedBlob = createHash('sha1').update(`blob ${Buffer.byteLength(updated)}\0`).update(updated).digest('hex')
  let deployed
  try {
    deployed = await saveReadme('master', original.sha, updated, 'Refresh stale GitHub profile image URLs')
  } catch (error) {
    const current = await github(`${readmePath}?ref=master`)
    if (current.sha !== deployedBlob) throw error
  }
  try {
    record({ phase: 'published', commit: deployed?.commit.sha, blob: deployedBlob })
    if (!(await review(browser, 'production-after-repair', home, sources, 8)).ok) {
      throw Error('The repaired homepage did not pass two fresh browser visits')
    }
    return 'repaired-and-verified'
  } catch (error) {
    const current = await github(`${readmePath}?ref=master`)
    assert.equal(current.sha, deployedBlob, 'README changed after publication and requires review')
    const originalReadme = Buffer.from(original.content, 'base64').toString()
    const reverted = await saveReadme('master', current.sha, originalReadme, 'Restore previous profile image links')
    record({ phase: 'rolled-back', commit: reverted.commit.sha })
    await review(browser, 'production-after-rollback', home, stableSources, 2)
    throw error
  }
}

async function smoke(browser) {
  assert.equal(process.env.GITHUB_REPOSITORY, repository)
  assert.equal(process.env.GITHUB_REF, `refs/heads/${smokeBranch}`)
  const live = await review(browser, 'production', home)
  assert.ok(live.ok, 'The live homepage did not pass the preflight')
  const original = await github(`${readmePath}?ref=${encodeURIComponent(smokeBranch)}`)
  const sources = Object.fromEntries(Object.entries(stableSources).map(([file, url]) => [
    file, `${url}?profile-recovery-smoke=${expectedDate}`,
  ]))
  const direct = await sampleOrigins(browser, { expectedDate, sources })
  record({ phase: 'candidate-origin', ...direct })
  assert.ok(direct.ok, 'The preview origins failed validation')
  await verifyPreview(browser, smokeBranch, original, updatePreviewReadme(original, sources), sources)
  return 'cloud-preview-preflight-passed'
}

async function main() {
  assert.equal(clock.format(new Date()), expectedDate, 'Follow-up ran outside the intended Beijing date')
  if (publish) {
    assert.equal(expectedDate, '2026-12-16', 'Publication is limited to the requested verification date')
    assert.equal(process.env.GITHUB_REPOSITORY, repository)
    assert.equal(process.env.GITHUB_REF, 'refs/heads/codex/profile-cloud-followup-2026-12-16')
    assert.equal(process.env.GITHUB_EVENT_NAME, 'push')
  }
  const firstReport = './first/profile-midnight-report.json'
  if (fs.existsSync(firstReport)) {
    const first = JSON.parse(fs.readFileSync(firstReport, 'utf8'))
    record({ phase: 'first-visit', requiredDate: first.expectedDate, startedNearMidnight: first.startedNearMidnight,
      firstVisitPassed: first.firstVisitPassed, visit: first.attempts?.[0] })
  } else record({ phase: 'first-visit', result: 'artifact-unavailable' })

  const { GH_TOKEN: _, ...browserEnv } = process.env
  const browser = await chromium.launch({
    env: browserEnv, executablePath: process.env.PROFILE_CHROMIUM_EXECUTABLE || undefined,
  })
  try {
    if (process.argv.includes('--smoke')) return await smoke(browser)
    const initial = await review(browser, 'production', home, allowedSources)
    if (initial.ok) return 'verified-without-changes'

    const failed = initial.sample.images?.filter(image => !image.ok)
    assert.ok(failed?.length, 'The homepage could not be inspected; no image-specific repair was attempted')
    const candidateSources = { ...stableSources }
    for (const image of failed) {
      assert.equal(image.canonicalSrc, stableSources[image.file], 'The homepage no longer uses the expected image link')
      candidateSources[image.file] += recoverySuffix
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const direct = await sampleOrigins(browser, { sources: candidateSources, expectedDate })
      record({ phase: 'candidate-origin', ...direct })
      if (direct.ok) return publish ? recover(browser, candidateSources) : 'candidate-origin-verified-read-only'
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 60000))
        if ((await review(browser, 'production-retry', home, allowedSources, 2)).ok) return 'recovered-without-changes'
      }
    }
    throw Error('The Vercel origin is still unavailable or serving incomplete content')
  } finally {
    await browser.close()
  }
}

main().then(result => record({ phase: 'result', result })).catch(error => {
  record({ phase: 'result', result: 'unresolved', error: error.message })
  process.exitCode = 1
})
