import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseNativeHostQuery, requireIsolatedNativeHost } from '../tools/acceptance/native-host-isolation.mjs';

function disposableHost() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-isolated-host-'));
  const portable = path.join(root, 'portable');
  fs.mkdirSync(portable, { recursive: true });
  const bridge = path.join(portable, 'capture-native-bridge.exe');
  const companion = path.join(portable, 'nobodyworld-capture.exe');
  const manifestPath = path.join(portable, 'native-host.json');
  for (const file of [bridge, companion]) fs.writeFileSync(file, 'synthetic fixture');
  const config = {
    acceptanceRoot: root,
    companionPath: companion,
    edgeUserDataDir: path.join(root, 'EdgeUserData'),
    localAppDataDir: path.join(root, 'LocalAppData'),
    evidenceDir: path.join(root, 'evidence'),
    extensionId: 'a'.repeat(32),
  };
  const manifest = {
    name: 'com.nobodyworld.capture',
    type: 'stdio',
    path: bridge,
    allowed_origins: [`chrome-extension://${config.extensionId}/`],
  };
  const save = () => fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  save();
  return { root, config, manifest, manifestPath, bridge, save };
}

function check(host, overrides = {}) {
  return requireIsolatedNativeHost(host.config, {
    platform: 'win32',
    ownerLocalAppData: path.join(os.tmpdir(), 'nw-normal-owner-profile-fixture'),
    readRegistration: () => host.manifestPath,
    ...overrides,
  });
}

test('HKCU query parser accepts one absolute REG_SZ default and rejects ambiguous/unsafe values', () => {
  const winPath = String.raw`C:\Synthetic Acceptance\portable\native-host.json`;
  const output = `HKEY_CURRENT_USER\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.nobodyworld.capture\r\n    (Default)    REG_SZ    ${winPath}\r\n`;
  assert.equal(parseNativeHostQuery(output), winPath);
  assert.throws(() => parseNativeHostQuery(''), /missing, ambiguous/);
  assert.throws(() => parseNativeHostQuery('    (Default)    REG_EXPAND_SZ    C:\\other.json'), /missing, ambiguous/);
  assert.throws(() => parseNativeHostQuery('    (Default)    REG_SZ    native-host.json'), /missing, ambiguous/);
  assert.throws(() => parseNativeHostQuery(output + `    Another    REG_SZ    ${winPath}\n`), /missing, ambiguous/);
});

test('only the disposable registered bridge with one approved extension origin can pass', () => {
  const host = disposableHost();
  try {
    const result = check(host);
    assert.equal(result.isolated, true);
    assert.equal(result.manifestPath, host.manifestPath);
    assert.equal(result.bridgePath, host.bridge);
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('missing and normal-profile HKCU registrations fail closed before any native launch', () => {
  const host = disposableHost();
  try {
    assert.throws(() => check(host, { readRegistration: () => null }), /not the disposable test manifest/);
    assert.throws(() => check(host, { readRegistration: () => path.join(os.tmpdir(), 'normal-owner-host.json') }), /not the disposable test manifest/);
    assert.equal(fs.existsSync(host.bridge), true);
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('registration pointing to the correct path still rejects another bridge binary or extension origin', () => {
  const host = disposableHost();
  try {
    host.manifest.path = path.join(host.root, 'another-bridge.exe');
    host.save();
    assert.throws(() => check(host), /mismatched bridge/);

    host.manifest.path = host.bridge;
    host.manifest.allowed_origins = [`chrome-extension://${'b'.repeat(32)}/`];
    host.save();
    assert.throws(() => check(host), /extension origin/);

    host.manifest.allowed_origins = [`chrome-extension://${host.config.extensionId}/`, `chrome-extension://${'b'.repeat(32)}/`];
    host.save();
    assert.throws(() => check(host), /extension origin/);
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('on-demand startup, missing bridge and physical escape are never treated as isolation', () => {
  const host = disposableHost();
  try {
    const configPath = path.join(host.root, 'portable', 'bridge-config.json');
    fs.writeFileSync(configPath, JSON.stringify({ autoStart: true }), 'utf8');
    assert.throws(() => check(host), /disabled on-demand startup/);
    fs.writeFileSync(configPath, JSON.stringify({ autoStart: false }), 'utf8');
    assert.equal(check(host).isolated, true);

    fs.rmSync(host.bridge);
    assert.throws(() => check(host), /missing\/unreadable/);
    fs.writeFileSync(host.bridge, 'synthetic fixture');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-host-outside-'));
    try {
      const altered = { ...host.config, acceptanceRoot: outside };
      assert.throws(() => requireIsolatedNativeHost(altered, {
        platform: 'win32', ownerLocalAppData: path.join(os.tmpdir(), 'nw-normal-owner-profile-fixture'), readRegistration: () => host.manifestPath,
      }), /disposable portable directory/);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('unknown Windows LOCALAPPDATA fails closed instead of assuming owner isolation', () => {
  const host = disposableHost();
  try {
    assert.throws(() => check(host, { ownerLocalAppData: null }), /LOCALAPPDATA could not be identified/);
    assert.throws(() => check(host, { ownerLocalAppData: 'relative-data' }), /LOCALAPPDATA could not be identified/);
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('acceptance root cannot envelop an ordinary owner profile', () => {
  const host = disposableHost();
  try {
    const owner = path.join(host.root, 'owner');
    const protectedCapture = path.join(owner, 'NobodyWorld', 'Capture');
    const nested = { ...host.config, acceptanceRoot: owner, companionPath: path.join(protectedCapture, 'nobodyworld-capture.exe') };
    assert.throws(() => check({ ...host, config: nested }, { ownerLocalAppData: owner }), /disposable portable directory|overlaps an ordinary owner/);
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('actual driver blocks the current non-disposable HKCU host before launching binaries', () => {
  const host = disposableHost();
  try {
    const checkout = fileURLToPath(new URL('../', import.meta.url));
    const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
    if (!/^[a-f0-9]{40}$/.test(sourceHead)) throw new Error('Missing checkout source SHA.');
    const cfg = {
      ...host.config,
      sourceHead,
      edgePath: path.join(host.root, 'synthetic-edge.exe'),
      captureCliPath: path.join(host.root, 'portable', 'capture-cli.exe'),
      extensionPath: path.join(host.root, 'extension'),
    };
    fs.writeFileSync(cfg.edgePath, 'not executable');
    fs.writeFileSync(cfg.captureCliPath, 'not executable');
    fs.mkdirSync(cfg.extensionPath);
    const configPath = path.join(host.root, 'acceptance-config.json');
    fs.writeFileSync(configPath, JSON.stringify(cfg), 'utf8');
    const driver = fileURLToPath(new URL('../tools/acceptance/run.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [driver, 'lost-reply', '--config', configPath], {
      cwd: checkout, encoding: 'utf8', windowsHide: true, timeout: 12_000,
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /Native Messaging|registration|LOCALAPPDATA|requires Windows/i);
    const evidence = fs.readdirSync(cfg.evidenceDir).filter(name => name.endsWith('.json'));
    assert.equal(evidence.length, 1);
    const result = JSON.parse(fs.readFileSync(path.join(cfg.evidenceDir, evidence[0]), 'utf8'));
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.classification, 'ENVIRONMENT');
    assert.equal(result.sourceHead, sourceHead);
    assert.equal(result.case, 'lost-reply');
  } finally { fs.rmSync(host.root, { recursive: true, force: true }); }
});

test('native-host guard is required before running cases and at every owned process start', () => {
  const root = new URL('../tools/acceptance/', import.meta.url);
  const driver = fs.readFileSync(new URL('run.mjs', root), 'utf8');
  const processes = fs.readFileSync(new URL('processes.mjs', root), 'utf8');
  assert.match(driver, /requireIsolatedNativeHost\(config\);[\s\S]*await cases\[caseName\]\(context\)/);
  assert.match(processes, /startCompanion\(config\)[\s\S]*requireIsolatedNativeHost\(config\);/);
  assert.match(processes, /startEdge\(config,[\s\S]*requireIsolatedNativeHost\(config\);/);
});
