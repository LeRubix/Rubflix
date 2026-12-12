// Quick local install: builds the unpacked app and copies it over the installed
// copy, skipping the installer and zip (which compress everything, mpv included,
// only for the installer to unpack it again). Use `npm run package` for releases.
// Requires Kudflix to have been installed once with the installer (shortcuts,
// uninstaller). Usage: npm run install:local
const { execFileSync, execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const outDir = path.resolve(root, pkg.build.directories.output);
const unpacked = path.join(outDir, 'win-unpacked');
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'kudflix');
const exeName = `${pkg.build.productName}.exe`;

const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
const started = Date.now();

if (!fs.existsSync(path.join(installDir, exeName))) {
  console.error(`Kudflix isn't installed in ${installDir}. Run "npm run package" and install it once first.`);
  process.exit(1);
}

run('node scripts/check-mpv.cjs');
run('npm run build');
run('npx electron-builder -w --dir -c.mac.identity=null');

// Close the installed app (only that exe, not dev Electron) so its files can be
// replaced. Closing its window, like clicking x, lets it save progress and
// history; taskkill /T refuses here because Electron's helper processes have no window.
const ps = (script) =>
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `${script}; exit 0`], { encoding: 'utf8' }).trim();
const exeBase = path.parse(exeName).name;
const runningHere = `Get-Process '${exeBase}' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${installDir}*' }`;
ps(`${runningHere} | ForEach-Object { [void]$_.CloseMainWindow() }`);
let closed = false;
for (let i = 0; i < 60; i++) {
  if (ps(`@(${runningHere}).Count`) === '0') {
    closed = true;
    break;
  }
  ps('Start-Sleep -Milliseconds 250');
}
if (!closed) {
  console.error('Kudflix did not close within 15s. Close it yourself and run this again.');
  process.exit(1);
}

// /MIR mirrors the build, but keep the files only the NSIS installer adds.
const result = spawn(
  'robocopy',
  [unpacked, installDir, '/MIR', '/XF', 'Uninstall Kudflix.exe', 'app-update.yml', 'elevate.exe', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:5', '/W:1'],
  { stdio: 'inherit' },
);
result.on('exit', (code) => {
  // robocopy: 0-7 are success codes, 8+ are failures.
  if (code >= 8) {
    console.error(`Copy failed (robocopy exit ${code}). Is Kudflix still running?`);
    process.exit(1);
  }
  spawn(path.join(installDir, exeName), [], { detached: true, stdio: 'ignore' }).unref();
  console.log(`Installed ${pkg.version} to ${installDir} in ${Math.round((Date.now() - started) / 1000)}s`);
});
