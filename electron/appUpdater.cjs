// Downloads a Kudflix release installer from GitHub, checks it, and runs it.
const { app, net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = 'LeRubix/Rubflix';
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const VERSION_RE = /^v?\d+\.\d+\.\d+[0-9A-Za-z.-]*$/;
const INSTALLER_RE = /^Kudflix[ .]Setup[ .].+\.exe$/i;

let downloading = null; // Promise while a download runs
let ready = null; // { version, file } once an installer is downloaded and checked

function updateDir() {
  return path.join(app.getPath('temp'), 'kudflix-update');
}

/** The release's installer: from the GitHub API (with size and SHA-256), else the usual file name. */
async function findInstaller(version) {
  try {
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(version)}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.ok) {
      const data = await res.json();
      const asset = (data.assets || []).find((a) => INSTALLER_RE.test(a.name || ''));
      if (asset && typeof asset.browser_download_url === 'string' && asset.browser_download_url.startsWith(DOWNLOAD_PREFIX)) {
        const digest = typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest) ? asset.digest.slice(7).toLowerCase() : null;
        return { url: asset.browser_download_url, name: asset.name, size: Number(asset.size) || null, sha256: digest };
      }
    }
  } catch {
    // fall back to the usual name
  }
  const name = `Kudflix.Setup.${version}.exe`;
  return { url: `${DOWNLOAD_PREFIX}${encodeURIComponent(version)}/${name}`, name, size: null, sha256: null };
}

async function downloadUpdate(version, onProgress) {
  if (!app.isPackaged) throw new Error('Updates can only be installed from the installed app.');
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error('Invalid version.');
  if (ready && ready.version === version && fs.existsSync(ready.file)) return ready;
  if (downloading) return downloading;

  downloading = (async () => {
    const info = await findInstaller(version);
    const dir = updateDir();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, path.basename(info.name).replace(/[^\w.-]/g, '_'));
    const partial = `${file}.part`;

    const res = await net.fetch(info.url);
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = info.size || Number(res.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(partial);
    let received = 0;
    let lastSent = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        received += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        const now = Date.now();
        if (now - lastSent > 200) {
          lastSent = now;
          onProgress?.({ received, total });
        }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
    onProgress?.({ received, total });

    if (info.size && received !== info.size) throw new Error('The download was incomplete.');
    if (info.sha256 && hash.digest('hex') !== info.sha256) throw new Error("The download didn't match the release's checksum.");
    fs.renameSync(partial, file);
    ready = { version, file };
    return ready;
  })();

  try {
    return await downloading;
  } catch (err) {
    fs.rmSync(updateDir(), { recursive: true, force: true });
    throw err;
  } finally {
    downloading = null;
  }
}

/** Runs the downloaded installer silently (it reopens Kudflix when done) and quits. */
function installUpdate() {
  if (!ready || !fs.existsSync(ready.file)) throw new Error('No update has been downloaded.');
  const child = spawn(ready.file, ['/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  setTimeout(() => app.quit(), 300);
}

module.exports = { downloadUpdate, installUpdate };
