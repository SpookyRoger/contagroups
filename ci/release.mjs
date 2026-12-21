// Release validation, archive verification, and Firefox update feed staging.
// The update feed follows the latest release. Every feed entry points to a specific tag.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPO = 'SpookyRoger/contagroups';
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const FEED_URL = `${RELEASES_URL}/latest/download/updates.json`;
export const GECKO_ID = 'tab-pasture@local.invalid';
export const ASSET_NAME = 'contagroups.xpi';
export const MIN_FIREFOX_VERSION = '153.0';

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(version) {
  assert.equal(typeof version, 'string', 'Version must be a string');
  assert.match(version, VERSION_RE, `Invalid version: ${version}`);
  const parts = version.split('.').map(Number);
  assert(parts.every(n => n <= 65535), `Version component exceeds 65535: ${version}`);
  return parts;
}

export function versionOf(tag) {
  assert.equal(typeof tag, 'string', 'Tag must be a string');
  assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, `Invalid release tag: ${tag}`);
  const version = tag.slice(1);
  parseVersion(version);
  return version;
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function validateManifest(manifest) {
  assert.equal(manifest.manifest_version, 3, 'Expected manifest_version 3');
  parseVersion(manifest.version);
  const gecko = manifest.browser_specific_settings?.gecko;
  assert(gecko && typeof gecko === 'object', 'Missing browser_specific_settings.gecko');
  assert.equal(gecko.id, GECKO_ID, `Expected Gecko ID ${GECKO_ID}`);
  assert.equal(gecko.strict_min_version, MIN_FIREFOX_VERSION, `Expected strict_min_version ${MIN_FIREFOX_VERSION}`);
  assert.equal(gecko.update_url, FEED_URL, `Expected update_url ${FEED_URL}`);
  assert.deepEqual(
    gecko.data_collection_permissions?.required,
    ['none'],
    'Expected data_collection_permissions.required to be ["none"]'
  );
  return manifest;
}

export function releaseConfig(manifest, tag, previousTag) {
  validateManifest(manifest);
  const version = versionOf(tag);
  assert.equal(manifest.version, version, `Tag ${tag} does not match manifest version ${manifest.version}`);
  if (previousTag) {
    assert(
      compareVersions(version, versionOf(previousTag)) > 0,
      `The release version (${version}) must be higher than previous release (${previousTag})`
    );
  }
  const update = {
    version,
    update_link: `${RELEASES_URL}/download/${tag}/${ASSET_NAME}`
  };
  return { manifest, version, filename: ASSET_NAME, update };
}

const AMO_TEMP_FILES = new Set(['.amo-upload-uuid', '.web-extension-id']);

export function listSourceFiles(sourceDir = 'extension', { ignoreAmoMetadata = false } = {}) {
  const files = [];
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ignoreAmoMetadata && !prefix && AMO_TEMP_FILES.has(entry.name)) continue;
      assert(!entry.name.startsWith('.'), `Unexpected dotfile in ${sourceDir}: ${prefix}${entry.name}`);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        assert(!rel.endsWith('.md') && !rel.endsWith('.xpi') && !rel.endsWith('.zip'),
          `Unexpected non-extension file in ${sourceDir}: ${rel}`);
        files.push(rel);
      }
    }
  }
  walk(sourceDir, '');
  files.sort();
  assert(files.includes('manifest.json'), `Missing manifest.json in ${sourceDir}`);
  return files;
}

function readArchiveEntries(archivePath) {
  const out = execFileSync('unzip', ['-Z1', archivePath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return out
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.endsWith('/'));
}

function readArchiveFile(archivePath, entry) {
  return execFileSync('unzip', ['-p', archivePath, entry], {
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1 << 28
  });
}

export function verifyArchive(archivePath, sourceDir = 'extension', { signed = false } = {}) {
  const entries = readArchiveEntries(archivePath);
  const metaEntries = entries.filter(e => e.startsWith('META-INF/'));
  const contentEntries = entries.filter(e => !e.startsWith('META-INF/')).sort();

  if (signed) {
    assert(metaEntries.includes('META-INF/mozilla.rsa'), 'Missing META-INF/mozilla.rsa signature');
    // Sanity check only. Firefox verifies Mozilla's signature upon installation.
    assert(readArchiveFile(archivePath, 'META-INF/mozilla.rsa').length > 0, 'Empty META-INF/mozilla.rsa signature');
  } else {
    assert.equal(metaEntries.length, 0, `Unexpected META-INF entries in unsigned archive: ${metaEntries.join(', ')}`);
  }

  const expectedFiles = listSourceFiles(sourceDir, { ignoreAmoMetadata: signed });
  assert.deepEqual(contentEntries, expectedFiles, 'Archive contents do not match extension source directory');

  for (const rel of expectedFiles) {
    const actual = readArchiveFile(archivePath, rel);
    const expected = fs.readFileSync(path.join(sourceDir, rel));
    if (signed && rel === 'manifest.json') {
      // Mozilla AMO may re-serialize manifest.json whitespace during signing.
      assert.deepEqual(
        JSON.parse(actual.toString('utf8')),
        JSON.parse(expected.toString('utf8')),
        'Signed archive manifest.json differs from source'
      );
    } else {
      assert(actual.equals(expected), `Archive entry differs from source: ${rel}`);
    }
  }

  const archivedManifest = JSON.parse(readArchiveFile(archivePath, 'manifest.json').toString('utf8'));
  validateManifest(archivedManifest);
  return archivedManifest;
}

function readManifest(sourceDir = 'extension') {
  return JSON.parse(fs.readFileSync(path.join(sourceDir, 'manifest.json'), 'utf8'));
}

function findSingleArtifact(artifactsDir, ext) {
  assert(fs.existsSync(artifactsDir), `Artifacts directory not found: ${artifactsDir}`);
  const matches = fs.readdirSync(artifactsDir).filter(f => f.endsWith(ext));
  assert.equal(matches.length, 1, `Expected exactly one ${ext} file in ${artifactsDir}, found ${matches.length}`);
  return path.join(artifactsDir, matches[0]);
}

export function run(action, {
  tag = process.env.RELEASE_TAG,
  previousTag = process.env.PREVIOUS_TAG,
  sourceDir = 'extension',
  artifactsDir = 'web-ext-artifacts',
  siteDir = 'dist/site'
} = {}) {
  if (action === 'validate') {
    const manifest = readManifest(sourceDir);
    validateManifest(manifest);
    const files = listSourceFiles(sourceDir);
    console.log(`Validated ${sourceDir}/manifest.json (v${manifest.version}, ${GECKO_ID}) and ${files.length} source files`);
    return;
  }

  if (action === 'verify-unsigned') {
    const zipPath = findSingleArtifact(artifactsDir, '.zip');
    const manifest = verifyArchive(zipPath, sourceDir, { signed: false });
    console.log(`Verified unsigned archive ${zipPath} (v${manifest.version})`);
    return;
  }

  if (action === 'check-tag') {
    const manifest = readManifest(sourceDir);
    const { version } = releaseConfig(manifest, tag, previousTag);
    console.log(`Verified release tag ${tag} (v${version}) against manifest and previous tag ${previousTag || '(none)'}`);
    return;
  }

  if (action === 'publish') {
    const manifest = readManifest(sourceDir);
    const { filename, update } = releaseConfig(manifest, tag, previousTag);
    const xpiPath = findSingleArtifact(artifactsDir, '.xpi');
    verifyArchive(xpiPath, sourceDir, { signed: true });

    const xpiBytes = fs.readFileSync(xpiPath);
    const updateHash = 'sha256:' + createHash('sha256').update(xpiBytes).digest('hex');

    fs.rmSync(siteDir, { recursive: true, force: true });
    fs.mkdirSync(siteDir, { recursive: true });
    fs.copyFileSync(xpiPath, path.join(siteDir, filename), fs.constants.COPYFILE_EXCL);

    const feed = {
      addons: {
        [GECKO_ID]: {
          updates: [{ ...update, update_hash: updateHash }]
        }
      }
    };
    fs.writeFileSync(path.join(siteDir, 'updates.json'), JSON.stringify(feed, null, 2) + '\n');
    console.log(`Staged ${path.join(siteDir, filename)} and ${path.join(siteDir, 'updates.json')} (${updateHash})`);
    return;
  }

  throw new Error(`Unknown action: ${action}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  run(process.argv[2]);
}
