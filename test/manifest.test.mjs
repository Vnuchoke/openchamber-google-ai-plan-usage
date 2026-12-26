import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

test('package.json declares a valid OpenChamber quota provider v1 manifest', () => {
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dependencies, undefined, 'runtime dependencies must be omitted');

  const oc = pkg.openchamber;
  assert.ok(oc && typeof oc === 'object', 'openchamber field is required');
  assert.equal(oc.apiVersion, 1);
  assert.equal(oc.engines?.openchamber, '>=2.6.0');

  const panel = oc.contributes?.panel;
  assert.ok(panel && typeof panel === 'object', 'contributes.panel is required');
  assert.equal(panel.id, 'google-ai-plan');
  assert.ok(panel.id.length <= 28, 'panel.id must be <= 28 chars (QUOTA_GUEST_ID_MAX)');
  assert.equal(panel.name, 'Google AI Ultra');
  assert.equal(panel.icon, 'assets/icon.svg');

  const service = oc.contributes?.service;
  assert.ok(service && typeof service === 'object', 'contributes.service is required');
  assert.equal(service.entry, 'service/main.js');
  assert.equal(service.runtime, 'host');
  assert.deepEqual(service.provides, ['quota']);

  const quota = oc.contributes?.quota;
  assert.ok(quota && typeof quota === 'object', 'contributes.quota is required');
  assert.deepEqual(quota.providers, ['google-ai-plan']);
});

test('assets/icon.svg exists and contains a valid SVG root element', () => {
  const iconPath = path.join(rootDir, pkg.openchamber.contributes.panel.icon);
  assert.ok(fs.existsSync(iconPath), 'icon file must exist');
  const svg = fs.readFileSync(iconPath, 'utf8');
  assert.match(svg, /<svg[\s>]/);
  assert.match(svg, /<\/svg>/);
});
