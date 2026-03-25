import { useEffect, useRef, useState } from 'react'
import './App.css'
import requestAndSendOPFS from './opfs'

function App() {
  const [status, setStatus] = useState('idle')
  const [output, setOutput] = useState<string | null>(null)
  const [plotSrc, setPlotSrc] = useState<string | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const [csvName, setCsvName] = useState<string | null>(null)
  const [csvText, setCsvText] = useState<string | null>(null)
  const [opfsMounted, setOpfsMounted] = useState(false)
  const [isMounting, setIsMounting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [lifecycleLog, setLifecycleLog] = useState<string[]>([])

  useEffect(() => {
    const w = new Worker(new URL('./pyodide.worker.ts', import.meta.url), { type: 'module' })
    workerRef.current = w

    w.onmessage = (ev: MessageEvent) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const msg = ev.data as any
      if (msg.type === 'status') {
        setStatus(msg.status ?? msg.message ?? 'status')
      } else if (msg.type === 'opfs') {
        if (msg.status === 'mounted') {
          setOpfsMounted(true)
          setStatus('OPFS mounted')
        } else if (msg.status === 'unsupported') {
          setStatus('OPFS unsupported')
        } else {
          setStatus('OPFS error: ' + (msg.error ?? String(msg)))
        }
      } else if (msg.type === 'lifecycle') {
        const stage = String(msg.stage)
        setStatus(stage)
        setLifecycleLog((l) => [stage, ...l].slice(0, 20))
        if (stage === 'mount-opfs-start') setIsMounting(true)
        if (stage === 'mount-opfs-complete') setIsMounting(false)
      } else if (msg.type === 'RESULT') {
        setStatus('complete')
        setOutput(msg.results ? JSON.stringify(msg.results, null, 2) : 'No results')
        if (msg.plotBase64) setPlotSrc(`data:image/png;base64,${msg.plotBase64}`)
      } else if (msg.type === 'ERROR') {
        setStatus('error: ' + (msg.error ?? String(msg)))
      } else if (msg.type === 'PONG') {
        setStatus('worker:pong')
      } else if (msg.type === 'SAVED') {
        // after saving to OPFS, trigger analysis reading from the saved path
        const path = msg.path as string
        const runScript = `
import pandas as pd
import matplotlib.pyplot as plt

# read from OPFS path
df = pd.read_csv('${path}')
summary = df.describe(include='all').fillna('')
result = {'columns': df.columns.tolist(), 'summary': summary.to_dict()}

plt.figure(figsize=(4,2))
if 'value' in df:
    plt.plot(df['value'], marker='o')
plt.title('CSV Analysis (from OPFS)')
plt.grid(True, alpha=0.3)
`
        setStatus('running-from-opfs')
        setIsSaving(false)
        workerRef.current?.postMessage({ type: 'RUN', pythonCode: runScript })
      }
    }

    w.onerror = (e) => {
      console.error('worker error', e)
      setStatus('worker-error')
    }

    // initialize worker (lazy loading inside worker)
    w.postMessage({ type: 'INIT' })

    return () => {
      w.terminate()
      workerRef.current = null
    }
  }, [])

  const mountOPFS = async () => {
    const w = workerRef.current
    if (!w) return setStatus('no-worker')
    try {
      await requestAndSendOPFS(w)
      setStatus('mounting-opfs')
    } catch (e: unknown) {
      setStatus('opfs-error: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const runDemo = () => {
    const w = workerRef.current
    if (!w) return setStatus('no-worker')
    setStatus('running')
    setOutput(null)
    setPlotSrc(null)

    const script = `
import pandas as pd
import matplotlib.pyplot as plt

df = pd.DataFrame(input_data)
summary = df.describe(include='all')
result = summary.to_dict()

plt.figure(figsize=(4,2))
if 'value' in df:
    plt.plot(df['value'], marker='o')
plt.title('Demo')
plt.grid(True, alpha=0.3)
`;

    const dummy = { id: [1,2,3,4,5], value: [10,25,15,30,45] }
    w.postMessage({ type: 'RUN', pythonCode: script, inputData: dummy })
  }

  const handleFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setCsvName(file.name)
    setCsvText(text)
    setStatus('file-loaded')
    // Auto-mount OPFS when a file is uploaded (if available)
    const w = workerRef.current
    if (!w) return
    if (!opfsMounted) {
      try {
        await requestAndSendOPFS(w)
        setStatus('requesting-opfs')
      } catch (e: unknown) {
        setStatus('opfs-request-failed: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
  }

  const runCsv = () => {
    const w = workerRef.current
    if (!w) return setStatus('no-worker')
    if (!csvText) return setStatus('no-file')
    setStatus('running-csv')
    setOutput(null)
    setPlotSrc(null)

    // save CSV to OPFS first, then worker will emit SAVED and trigger analysis
    const name = csvName ?? 'upload.csv'
    const b64 = btoa(unescape(encodeURIComponent(csvText)))
    setIsSaving(true)
    w.postMessage({ type: 'SAVE_CSV', filename: name, b64 })
  }

  const ping = () => {
    workerRef.current?.postMessage({ type: 'PING' })
    setStatus('ping-sent')
  }

  return (
    <div style={{ padding: 20, maxWidth: 900, margin: '0 auto' }}>
      <h1>Pyodide Worker Demo</h1>
      <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
        <button onClick={mountOPFS}>Mount OPFS</button>
        <button onClick={runDemo}>Run Demo</button>
        <button onClick={ping}>Ping</button>
      </div>

      <div style={{ display: 'flex', gap: 12, marginBottom: 12, alignItems: 'center' }}>
        <input type="file" accept="text/csv" onChange={handleFile} />
        <button onClick={runCsv} disabled={!csvText}>Run CSV</button>
        <div style={{ fontSize: 12, color: '#666' }}>{csvName ?? 'No file'}</div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <strong>Status:</strong> {status}
      </div>

      <div style={{ marginBottom: 12 }}>
        {(isMounting || isSaving) && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>⏳</span>
            <span>{isMounting ? 'Mounting OPFS...' : isSaving ? 'Saving CSV to OPFS...' : ''}</span>
          </div>
        )}
        {lifecycleLog.length > 0 && (
          <div style={{ marginTop: 8, fontSize: 12, color: '#666' }}>
            <strong>Recent events:</strong>
            <div style={{ maxHeight: 120, overflow: 'auto' }}>
              {lifecycleLog.map((ev, i) => (
                <div key={i}>{ev}</div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 16 }}>
        <div style={{ flex: 1 }}>
          <h3>Results</h3>
          <pre style={{ background: '#0b1220', color: '#e6eef8', padding: 12, height: 300, overflow: 'auto' }}>{output ?? 'No results yet'}</pre>
        </div>
        <div style={{ width: 360 }}>
          <h3>Plot</h3>
          {plotSrc ? (
            <img src={plotSrc} alt="plot" style={{ width: '100%', border: '1px solid #ddd' }} />
          ) : (
            <div style={{ height: 300, border: '1px dashed #ccc', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>No plot</div>
          )}
        </div>
      </div>
    </div>
  )
}

export default App
