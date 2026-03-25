// Pyodide worker that loads the runtime from CDN and reports lifecycle events.
// Designed to avoid Vite pre-bundling and to make failures observable.

interface PyodideModule {
  loadPyodide?: (config: { indexURL: string }) => Promise<PyodideInterface>;
  default?: {
    loadPyodide?: (config: { indexURL: string }) => Promise<PyodideInterface>;
  };
}

interface PyodideInterface {
  loadPackage: (packages: string[]) => Promise<void>;
  runPythonAsync: (code: string) => Promise<unknown>;
  toPy?: (obj: unknown) => unknown;
  globals: {
    set: (key: string, value: unknown) => void;
    get: (key: string) => unknown;
  };
  mountNativeFS: (mountPoint: string, dirHandle: unknown) => Promise<void>;
  FS: {
    mkdirTree: (path: string) => void;
  };
}

type WorkerMessage =
  | { type: 'INIT'; indexURL?: string; packages?: string[] }
  | { type: 'MOUNT_OPFS'; handle: unknown }
  | { type: 'SAVE_CSV'; filename: string; b64: string }
  | { type: 'RUN'; pythonCode: string; inputData?: unknown }
  | { type: 'PING' }

const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/pyodide.mjs';

let pyodideInstance: PyodideInterface | null = null;
let packagesLoaded = false;

async function importPyodideModule(): Promise<PyodideModule> {
  try {
    self.postMessage({ type: 'lifecycle', stage: 'import-start', url: PYODIDE_CDN });
    const mod = await import(/* @vite-ignore */ PYODIDE_CDN);
    self.postMessage({ type: 'lifecycle', stage: 'import-complete' });
    return mod as PyodideModule;
  } catch (err) {
    self.postMessage({ type: 'lifecycle', stage: 'import-failed', error: String(err) });
    try {
      self.postMessage({ type: 'lifecycle', stage: 'import-fallback-start' });
      const resp = await fetch(PYODIDE_CDN, { mode: 'cors' });
      if (!resp.ok) throw new Error(`fetch failed ${resp.status}`);
      const text = await resp.text();
      const blob = new Blob([text], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        const mod = await import(/* @vite-ignore */ url);
        self.postMessage({ type: 'lifecycle', stage: 'import-fallback-complete' });
        return mod as PyodideModule;
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e2) {
      self.postMessage({ type: 'ERROR', error: 'All import attempts failed: ' + String(e2) });
      throw e2;
    }
  }
}

async function initPyodide(indexURL = 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/') {
  if (pyodideInstance) return pyodideInstance;
  self.postMessage({ type: 'status', status: 'loading', message: 'Initializing Pyodide module' });
  const mod = await importPyodideModule();
  const loadFn = mod?.loadPyodide ?? mod?.default?.loadPyodide;
  if (!loadFn) {
    const msg = 'loadPyodide function not found on module';
    self.postMessage({ type: 'ERROR', error: msg });
    throw new Error(msg);
  }

  self.postMessage({ type: 'lifecycle', stage: 'loadpyodide-start' });
  pyodideInstance = await loadFn({ indexURL });
  self.postMessage({ type: 'lifecycle', stage: 'loadpyodide-complete' });
  self.postMessage({ type: 'status', status: 'ready' });
  return pyodideInstance;
}

async function ensurePackages(pkgs: string[] = ['numpy', 'pandas', 'matplotlib']) {
  const py = await initPyodide();
  if (packagesLoaded) return;
  for (const p of pkgs) {
    try {
      self.postMessage({ type: 'lifecycle', stage: 'load-package-start', package: p });
      await py.loadPackage([p]);
      self.postMessage({ type: 'lifecycle', stage: 'load-package-complete', package: p });
    } catch (e) {
      self.postMessage({ type: 'ERROR', error: `Failed to load package ${p}: ${String(e)}` });
      throw e;
    }
  }
  packagesLoaded = true;
  try {
    await py.runPythonAsync(`
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import base64
from io import BytesIO

def get_plot_base64():
    buf = BytesIO()
    plt.savefig(buf, format='png', bbox_inches='tight')
    buf.seek(0)
    img = base64.b64encode(buf.read()).decode('utf-8')
    plt.clf()
    plt.close()
    return img
    `);
  } catch (e) {
    self.postMessage({ type: 'lifecycle', stage: 'plot-helper-failed', error: String(e) });
  }
}

async function mountOPFS(handle: unknown) {
  const py = await initPyodide();
  try {
    self.postMessage({ type: 'lifecycle', stage: 'mount-opfs-start' });
    if (typeof py.mountNativeFS === 'function') {
      try { py.FS.mkdirTree('/mnt/opfs'); } catch { /* ignore */ }
      await py.mountNativeFS('/mnt/opfs', handle);
      self.postMessage({ type: 'lifecycle', stage: 'mount-opfs-complete' });
      self.postMessage({ type: 'opfs', status: 'mounted' });
    } else {
      self.postMessage({ type: 'opfs', status: 'unsupported' });
    }
  } catch (e) {
    self.postMessage({ type: 'opfs', status: 'error', error: String(e) });
    self.postMessage({ type: 'ERROR', error: 'OPFS mount failed: ' + String(e) });
  }
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as WorkerMessage & Record<string, unknown>;
  try {
    if (msg.type === 'SAVE_CSV') {
      try {
        const py = await initPyodide();
        try { py.FS.mkdirTree('/mnt/opfs'); } catch { /* ignore */ }
        py.globals.set('___b64_csv', msg.b64);
        const target = `/mnt/opfs/${msg.filename}`;
        const pyCode = `import base64\nopen('${target}','wb').write(base64.b64decode(___b64_csv))`;
        await py.runPythonAsync(pyCode);
        self.postMessage({ type: 'SAVED', filename: msg.filename, path: target });
      } catch (e) {
        self.postMessage({ type: 'ERROR', error: 'SAVE_FAILED: ' + String(e) });
      }
      return;
    }

    if (msg.type === 'PING') {
      self.postMessage({ type: 'PONG' });
      return;
    }

    if (msg.type === 'INIT') {
      await initPyodide(msg.indexURL);
      if (msg.packages) await ensurePackages(msg.packages);
      return;
    }

    if (msg.type === 'MOUNT_OPFS') {
      await mountOPFS(msg.handle);
      return;
    }

    if (msg.type === 'RUN') {
      try {
        const py = await initPyodide();
        await ensurePackages();

        if (msg.inputData !== undefined) {
          try {
            const pyData = py.toPy ? py.toPy(msg.inputData) : msg.inputData;
            py.globals.set('input_data', pyData);
          } catch (e) {
            self.postMessage({ type: 'lifecycle', stage: 'data-inject-failed', error: String(e) });
          }
        }

        self.postMessage({ type: 'lifecycle', stage: 'execution-start' });
        await py.runPythonAsync(msg.pythonCode);
        self.postMessage({ type: 'lifecycle', stage: 'execution-complete' });

        let results = null;
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const r = py.globals.get('result') as any;
          if (r && typeof r.toJs === 'function') {
            results = r.toJs({ dict_converter: Object.fromEntries });
          } else {
            results = r;
          }
        } catch {
          // ignore
        }

        let plotBase64 = null;
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const f = py.globals.get('get_plot_base64') as any;
          if (f && typeof f === 'function') {
            plotBase64 = f();
          }
        } catch {
          // ignore
        }

        self.postMessage({ type: 'RESULT', results, plotBase64 });
      } catch (e) {
        self.postMessage({ type: 'ERROR', error: String(e) });
      }
    }
  } catch (err) {
    self.postMessage({ type: 'ERROR', error: 'Worker error: ' + String(err) });
  }
};
