(function () {
  var SAVE_DIR = '/persistent';
  var SAVE_FILES = ['eeprom.bin', 'pd.ini', 'mpsetups.bin'];
  var DEP_NAME = 'pd-idbfs';

  var gameStarted = false;
  var syncBusy = false;
  var queuedSyncDone = null;
  var importing = false;

  var Module = (window.Module = window.Module || {});

  function warn(msg) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[PerfectDark-WASM] ' + msg);
    }
  }

  function flushSave() {
    if (Module.ccall) Module.ccall('pdBrowserSave', null, [], []);
  }

  function syncFs(populate, done) {
    var cb = done || function () {};
    if (!Module.FS || !Module.FS.syncfs) return cb();

    if (syncBusy) {
      queuedSyncDone = cb;
      return;
    }

    syncBusy = true;
    Module.FS.syncfs(populate, function (err) {
      if (err) warn('save sync failed: ' + err.message);
      syncBusy = false;
      cb();

      if (queuedSyncDone) {
        var nextDone = queuedSyncDone;
        queuedSyncDone = null;
        syncFs(false, nextDone);
      }
    });
  }

  function mountSaves() {
    var fs = Module.FS || window.FS;
    var idbfs = typeof IDBFS !== 'undefined' ? IDBFS : Module.IDBFS || window.IDBFS;
    var hasDep = typeof Module.addRunDependency === 'function';

    if (hasDep) Module.addRunDependency(DEP_NAME);

    function finish() {
      if (hasDep && typeof Module.removeRunDependency === 'function') {
        Module.removeRunDependency(DEP_NAME);
      }
      if (window.pdMarkReady) window.pdMarkReady();
    }

    if (!fs || !idbfs) {
      warn('IndexedDB unavailable. saving will not work.');
      alert('IndexedDB unavailable. saving will not work.');
      return finish();
    }

    try {
      fs.mkdir(SAVE_DIR);
    } catch (_) {}

    try {
      fs.mount(idbfs, { autoPersist: true }, SAVE_DIR);
    } catch (err) {
      warn('IDBFS mount failed: ' + err.message);
      return finish();
    }

    syncFs(true, finish);
  }

  function resumeAudio() {
    var sdl = window.SDL2 || Module.SDL2;
    var ctx = sdl && sdl.audioContext;
    if (ctx && ctx.state === 'suspended' && ctx.resume) {
      ctx.resume().catch(function (err) {
        warn('audio resume failed: ' + err.message);
      });
    }
  }

  function loadZipLib() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'jszip.min.js';
      script.onload = function () { resolve(window.JSZip); };
      script.onerror = function () { reject(new Error('could not load jszip???')); };
      document.head.appendChild(script);
    });
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function onSuspend() {
    if (importing) return;
    if (typeof window.pdSave === 'function') {
      window.pdSave();
    } else {
      syncFs(false);
    }
  }

  Module.preRun = Module.preRun || [];
  Module.preRun.push(mountSaves);

  window.pdStartGame = function () {
    gameStarted = true;
    resumeAudio();
  };

  window.pdResumeAudio = resumeAudio;

  window.pdSave = function () {
    resumeAudio();
    flushSave();
    syncFs(false);
  };

  window.pdExportData = function () {
    flushSave();
    loadZipLib()
      .then(function (JSZip) {
        var zip = new JSZip();
        var count = 0;

        SAVE_FILES.forEach(function (name) {
          try {
            zip.file(name, Module.FS.readFile(SAVE_DIR + '/' + name));
            count++;
          } catch (_) {}
        });

        if (!count) throw new Error('no save data to export');
        return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      })
      .then(function (blob) {
        var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        downloadBlob(blob, 'perfect-dark-save-' + stamp + '.zip');
      })
      .catch(function (err) {
        window.alert('Export failed: ' + err.message);
      });
  };

  window.pdImportData = function () {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';

    input.onchange = function () {
      var file = input.files && input.files[0];
      if (!file) return;

      loadZipLib()
        .then(function (JSZip) {
          return JSZip.loadAsync(file);
        })
        .then(function (zip) {
          var names = SAVE_FILES.filter(function (name) {
            return zip.file(name) !== null;
          });

          if (!names.length) {
            window.alert('That zip does not contain your Perfect Dark save.');
            return null;
          }

          if (!window.confirm('Game needs to restart to load your save. Continue?')) {
            return null;
          }

          return Promise.all(
            names.map(function (name) {
              return zip.file(name).async('uint8array').then(function (bytes) {
                return { name: name, bytes: bytes };
              });
            })
          ).then(function (entries) {
            entries.forEach(function (entry) {
              Module.FS.writeFile(SAVE_DIR + '/' + entry.name, entry.bytes);
            });
            importing = true;
            syncFs(false, function () {
              window.location.reload();
            });
          });
        })
        .catch(function (err) {
          window.alert('Import failed: ' + err.message);
        });
    };

    input.click();
  };

  window.addEventListener('pointerdown', resumeAudio, { passive: true });
  window.addEventListener('keydown', resumeAudio, { passive: true });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') onSuspend();
  });
  window.addEventListener('pagehide', onSuspend, { passive: true });
  window.addEventListener('beforeunload', onSuspend);
})();