import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ASSET_NAME,
  FEED_URL,
  GECKO_ID,
  RELEASES_URL,
  releaseConfig,
  validateManifest
} from './release.mjs';

const RELEASE_SCRIPT = fileURLToPath(new URL('./release.mjs', import.meta.url));
const REPO_EXTENSION = fileURLToPath(new URL('../extension', import.meta.url));

function sampleManifest(version = '0.3.1') {
  return {
    manifest_version: 3,
    name: 'Contagroups',
    version,
    description: 'Group Firefox container tabs and drag a fresh new tab into a container group.',
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: '153.0',
        update_url: FEED_URL,
        data_collection_permissions: { required: ['none'] }
      }
    },
    incognito: 'not_allowed',
    permissions: ['tabs', 'tabGroups', 'cookies', 'contextualIdentities', 'storage', 'sessions'],
    background: { scripts: ['background.js'] }
  };
}

test('releaseConfig builds expected update metadata and enforces monotonic versions', () => {
  const { manifest, filename, update } = releaseConfig(sampleManifest('0.3.2'), 'v0.3.2', 'v0.3.1');
  assert.equal(manifest.browser_specific_settings.gecko.id, GECKO_ID);
  assert.equal(manifest.browser_specific_settings.gecko.update_url, FEED_URL);
  assert.equal(filename, ASSET_NAME);
  assert.deepEqual(update, {
    version: '0.3.2',
    update_link: `${RELEASES_URL}/download/v0.3.2/${ASSET_NAME}`
  });

  // First release (no previous tag) and multi-digit version increments are allowed.
  releaseConfig(sampleManifest('0.3.1'), 'v0.3.1', '');
  releaseConfig(sampleManifest('0.10.0'), 'v0.10.0', 'v0.9.9');

  // Invalid tags fail.
  for (const bad of ['v1', 'v01.2.3', 'v0.3.1-beta', 'v65536.0.0', 'v0.3.1/other', '0.3.1']) {
    assert.throws(() => releaseConfig(sampleManifest('0.3.1'), bad));
  }

  // Tag mismatch with manifest version fails.
  assert.throws(() => releaseConfig(sampleManifest('0.3.1'), 'v0.3.2', 'v0.3.0'));

  // Non-increasing versions fail.
  for (const previous of ['v0.3.2', 'v0.3.10', 'v1.0.0']) {
    assert.throws(() => releaseConfig(sampleManifest('0.3.2'), 'v0.3.2', previous));
  }
});

test('validateManifest rejects wrong ID or update URL', () => {
  const wrongId = sampleManifest();
  wrongId.browser_specific_settings.gecko.id = 'wrong@example.invalid';
  assert.throws(() => validateManifest(wrongId));

  const wrongUrl = sampleManifest();
  wrongUrl.browser_specific_settings.gecko.update_url = 'https://example.com/updates.json';
  assert.throws(() => validateManifest(wrongUrl));
});

test('CLI validates, verifies unsigned zip, and stages signed XPI + updates.json', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'contagroups-release-'));
  const exec = (command, args, env = {}) => execFileSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const cli = (action, env = {}) => exec(process.execPath, [RELEASE_SCRIPT, action], env);

  try {
    fs.cpSync(REPO_EXTENSION, path.join(cwd, 'extension'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'web-ext-artifacts'), { recursive: true });

    const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'extension/manifest.json'), 'utf8'));
    const tag = `v${manifest.version}`;

    cli('validate');
    cli('check-tag', { RELEASE_TAG: tag, PREVIOUS_TAG: '' });
    assert.throws(() => cli('check-tag', { RELEASE_TAG: 'v9.9.9', PREVIOUS_TAG: '' }));

    // Build a disposable unsigned zip matching extension/ and verify it.
    execFileSync('zip', ['-qr', path.join(cwd, 'web-ext-artifacts/contagroups-unsigned.zip'), 'manifest.json', 'background.js'], {
      cwd: path.join(cwd, 'extension'),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    cli('verify-unsigned');

    // Extra unexpected files in an unsigned archive must be rejected.
    fs.writeFileSync(path.join(cwd, 'extra.txt'), 'unexpected');
    exec('zip', ['-q', 'web-ext-artifacts/contagroups-unsigned.zip', 'extra.txt']);
    assert.throws(() => cli('verify-unsigned'));
    fs.rmSync(path.join(cwd, 'web-ext-artifacts/contagroups-unsigned.zip'));
    execFileSync('zip', ['-qr', path.join(cwd, 'web-ext-artifacts/contagroups-unsigned.zip'), 'manifest.json', 'background.js'], {
      cwd: path.join(cwd, 'extension'),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Unsigned XPI (no META-INF/mozilla.rsa) must be rejected by publish.
    fs.copyFileSync(
      path.join(cwd, 'web-ext-artifacts/contagroups-unsigned.zip'),
      path.join(cwd, 'web-ext-artifacts/signed.xpi')
    );
    assert.throws(() => cli('publish', { RELEASE_TAG: tag, PREVIOUS_TAG: '' }));

    // Add a fixture signature file, simulate web-ext sign writing .amo-upload-uuid in extension/,
    // and simulate AMO re-serializing manifest.json whitespace during signing.
    fs.writeFileSync(path.join(cwd, 'extension/.amo-upload-uuid'), 'fixture-uuid\n');
    fs.writeFileSync(path.join(cwd, 'manifest.json'), JSON.stringify(manifest));
    fs.mkdirSync(path.join(cwd, 'META-INF'));
    fs.writeFileSync(path.join(cwd, 'META-INF/mozilla.rsa'), 'test fixture only');
    exec('zip', ['-q', 'web-ext-artifacts/signed.xpi', 'manifest.json', 'META-INF/mozilla.rsa']);

    cli('publish', { RELEASE_TAG: tag, PREVIOUS_TAG: '' });

    const stagedXpi = fs.readFileSync(path.join(cwd, 'dist/site', ASSET_NAME));
    const stagedFeed = JSON.parse(fs.readFileSync(path.join(cwd, 'dist/site/updates.json'), 'utf8'));
    const expectedHash = 'sha256:' + createHash('sha256').update(stagedXpi).digest('hex');

    assert.deepEqual(stagedFeed, {
      addons: {
        [GECKO_ID]: {
          updates: [
            {
              version: manifest.version,
              update_link: `${RELEASES_URL}/download/${tag}/${ASSET_NAME}`,
              update_hash: expectedHash
            }
          ]
        }
      }
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
