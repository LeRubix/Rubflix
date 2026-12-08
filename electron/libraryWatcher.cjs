const chokidar = require('chokidar');
const fs = require('fs');
const path = require('path');

const DEBOUNCE_MS = 2000;
// Auto-sync only adds and removes titles, so only video files matter. Everything
// else (subtitles, artwork, partial downloads) is ignored so it can't trigger a rescan.
const VIDEO_FILE = /\.(mp4|mkv|avi|mov|webm|m4v)$/i;
const SKIPPED_DIR = /^(\.|\$recycle\.bin$|system volume information$)/i;

class LibraryWatcher {
  constructor(onChange, onPathsRemoved) {
    this.onChange = onChange;
    this.onPathsRemoved = onPathsRemoved;
    this.watcher = null;
    this.debounceTimer = null;
  }

  updateFolders(folders = []) {
    this.stop();
    const valid = [...new Set(folders.filter((f) => f && fs.existsSync(f)))];
    if (valid.length === 0) return;

    this.watcher = chokidar.watch(valid, {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 100 },
      ignored: (p, stats) => {
        const base = path.basename(p);
        if (base.startsWith('.')) return true;
        if (!stats) return false; // type not known yet; chokidar asks again with stats
        return stats.isDirectory() ? SKIPPED_DIR.test(base) : !VIDEO_FILE.test(base);
      },
    });

    const notify = () => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.onChange();
      }, DEBOUNCE_MS);
    };

    const notifyRemoved = (removedPath) => {
      if (this.onPathsRemoved && removedPath) {
        this.onPathsRemoved([removedPath]);
      }
      notify();
    };

    // A new folder only matters once files land in it ('add'); edits to an existing
    // file don't change the library's paths, so 'change' isn't watched either.
    this.watcher.on('add', notify);
    this.watcher.on('unlink', notifyRemoved);
    this.watcher.on('unlinkDir', notifyRemoved);
  }

  stop() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}

module.exports = { LibraryWatcher };
