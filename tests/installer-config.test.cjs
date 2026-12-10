const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
test('standard and offline installers differ only by WebView2 distribution', () => {
  const base = JSON.parse(read('src-tauri/tauri.conf.json'));
  const overlay = JSON.parse(read('src-tauri/tauri.offline.conf.json'));
  assert.equal(base.identifier, 'local.supermarkdown');
  assert.deepEqual(base.bundle.windows.webviewInstallMode, {type:'downloadBootstrapper',silent:true});
  assert.deepEqual(overlay, {bundle:{windows:{webviewInstallMode:{type:'offlineInstaller',silent:true}}}});
});
test('all release version sources agree', () => {
  const pkg = JSON.parse(read('package.json'));
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(pkg.version, config.version);
  assert.equal(read('src-tauri/Cargo.toml').match(/^version = "([^"]+)"/m)[1], pkg.version);
  assert.equal(read('src-tauri/Cargo.lock').match(/name = "supermarkdown"\nversion = "([^"]+)"/)[1], pkg.version);
});
