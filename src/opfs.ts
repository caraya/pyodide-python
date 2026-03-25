export async function requestAndSendOPFS(worker: Worker): Promise<void> {
  const nav = navigator as any
  if (!nav?.storage || typeof nav.storage.getDirectory !== 'function') {
    throw new Error('OPFS not available in this browser')
  }

  const dirHandle = await nav.storage.getDirectory()
  // Send the handle to the worker; structured clone should transfer the handle
  worker.postMessage({ type: 'MOUNT_OPFS', handle: dirHandle })
}

export default requestAndSendOPFS
