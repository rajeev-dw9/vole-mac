// Preview jobs (/api/preview/{kind}). One store per kind, shared by the page
// that shows the job and by the sidebar, which shows how far a scan on another
// page has come.
import { api } from './api.js';

const stores = new Map();

class JobStore {
  constructor(kind) {
    this.kind = kind;
    this.status = { kind, state: 'idle', seen: 0, total: 0 };
    this.listeners = new Set();
    this.timer = null;
    this.loaded = false;
    this.asking = false;
    // What Terminal was last asked to do with this result, so coming back to
    // the page still shows it (set by flow.js).
    this.handed = null;
    // {id, why}: a result the server would not take a confirmation for.
    this.refused = null;
    this.starts = 0;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this.status);
  }

  setStatus(status) {
    if (status && typeof status === 'object' && typeof status.state === 'string') this.status = status;
    this.loaded = true;
    this.emit();
    if (this.status.state === 'running') this.poll();
    else this.stopPolling();
  }

  fail(err) {
    this.stopPolling();
    this.status = { kind: this.kind, state: 'failed', error: err.message, seen: 0, total: 0 };
    this.emit();
  }

  poll() {
    if (this.timer !== null) return;
    this.timer = setInterval(async () => {
      if (this.asking) return; // a slow answer must not pile up requests
      this.asking = true;
      try {
        const status = await api.get(`/api/preview/${this.kind}`);
        if (this.timer !== null) this.setStatus(status);
      } catch (err) {
        // -1: one lost request; the scan itself is still running.
        if (err.status !== -1) this.fail(err);
      } finally {
        this.asking = false;
      }
    }, 400);
  }

  stopPolling() {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
  }

  async refresh() {
    const before = this.starts;
    try {
      const status = await api.get(`/api/preview/${this.kind}`);
      // A scan that was started meanwhile: this answer is from before it.
      if (before === this.starts) this.setStatus(status);
    } catch { /* reported by api.js */ }
  }

  async start() {
    this.starts += 1;
    this.handed = null;
    this.status = { kind: this.kind, state: 'running', seen: 0, total: 0 };
    this.emit();
    try {
      this.setStatus(await api.post(`/api/preview/${this.kind}/start`));
    } catch (err) {
      // -1: the answer was lost, the scan may well have begun. Ask.
      if (err.status === -1) this.poll();
      else this.fail(err);
    }
  }

  async cancel() {
    try { this.setStatus(await api.post(`/api/preview/${this.kind}/cancel`)); } catch { /* ignore */ }
  }
}

export function job(kind) {
  if (!stores.has(kind)) stores.set(kind, new JobStore(kind));
  return stores.get(kind);
}
