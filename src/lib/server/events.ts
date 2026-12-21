// Fan-out of live events to all connected browsers (SSE)

type Listener = (event: string, data: string) => void;

const listeners: Set<Listener> = new Set();

export function subscribe(listener: Listener): () => void {
	listeners.add(listener);
	console.log(`[sse] client connected (${listeners.size} total)`);
	return () => {
		if (!listeners.delete(listener)) return;
		console.log(`[sse] client disconnected (${listeners.size} remaining)`);
	};
}

export function emit(event: string, payload: unknown) {
	if (listeners.size === 0) return;
	const data = JSON.stringify(payload);
	const t0 = performance.now();
	let failed = 0;
	for (const listener of listeners) {
		try {
			listener(event, data);
		} catch {
			listeners.delete(listener);
			failed++;
		}
	}
	const ms = (performance.now() - t0).toFixed(1);
	if (parseFloat(ms) > 5 || failed > 0) {
		console.log(`[sse] emit ${event} to ${listeners.size} clients took ${ms}ms (${failed} failed)`);
	}
}
