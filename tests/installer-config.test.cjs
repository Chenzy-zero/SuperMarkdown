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
function lockedAppVersion(text) {
  const match = text.match(/^name = "supermarkdown"\r?\nversion = "([^"\r\n]+)"\r?$/m);
  assert.ok(match, 'Cargo.lock does not contain the supermarkdown package/version');
  return match[1];
}
test('Cargo.lock version lookup handles both LF and CRLF checkouts', () => {
  const lock = read('src-tauri/Cargo.lock');
  const lf = lock.replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.equal(lockedAppVersion(lf), JSON.parse(read('package.json')).version);
  assert.equal(lockedAppVersion(crlf), lockedAppVersion(lf));
  assert.equal(lockedAppVersion('[[package]]\r\nname = "supermarkdown"\r\nversion = "9.9.9"\r\n'), '9.9.9');
  assert.throws(() => lockedAppVersion('name = "other"\r\nversion = "1.0.1"\r\n'), /does not contain/);
});
test('all release version sources agree', () => {
  const pkg = JSON.parse(read('package.json'));
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(pkg.version, config.version);
  assert.equal(read('src-tauri/Cargo.toml').match(/^version = "([^"]+)"/m)[1], pkg.version);
  assert.equal(lockedAppVersion(read('src-tauri/Cargo.lock')), pkg.version);
});
