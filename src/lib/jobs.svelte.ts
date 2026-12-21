// Live state of all background work, fed by the server's event stream
import type { ConversionStatus, FeedCheckStatus, QueueJob, YoutubeBlock } from '$lib/job-types';

const MAX_LOG_LINES = 200;

export const jobs = $state<{
	queue: QueueJob[];
	logs: Record<number, string[]>;
	conversion: ConversionStatus | null;
	feeds: FeedCheckStatus | null;
	/** Set while YouTube downloads are on hold */
	youtube: YoutubeBlock | null;
	/** Goes up whenever the history has a new entry */
	activityVersion: number;
}>({ queue: [], logs: {}, conversion: null, feeds: null, youtube: null, activityVersion: 0 });

/** Keep the state up to date, reconnecting when needed. Returns a stop function. */
export function connectJobs(): () => void {
	let es: EventSource | null = null;
	let reconnect: ReturnType<typeof setTimeout> | null = null;
	let alive = true;

	function connect() {
		if (!alive) return;
		es = new EventSource('/api/download');
		es.addEventListener('queue', (e) => (jobs.queue = JSON.parse(e.data)));
		es.addEventListener('update', (e) => {
			const job: QueueJob = JSON.parse(e.data);
			jobs.queue = jobs.queue.map((j) => (j.id === job.id ? job : j));
		});
		es.addEventListener('logs', (e) => (jobs.logs = JSON.parse(e.data)));
		es.addEventListener('log', (e) => {
			const { id, lines } = JSON.parse(e.data);
			jobs.logs[id] = (jobs.logs[id] ?? []).concat(lines).slice(-MAX_LOG_LINES);
		});
		es.addEventListener('conversion', (e) => (jobs.conversion = JSON.parse(e.data)));
		es.addEventListener('feeds', (e) => (jobs.feeds = JSON.parse(e.data)));
		es.addEventListener('youtube', (e) => (jobs.youtube = JSON.parse(e.data)));
		es.addEventListener('activity', () => jobs.activityVersion++);
		es.addEventListener('error', () => {
			es?.close();
			es = null;
			if (alive) reconnect = setTimeout(connect, 3000);
		});
	}
	connect();

	return () => {
		alive = false;
		if (reconnect) clearTimeout(reconnect);
		es?.close();
	};
}

export async function conversionAction(action: string, id?: string) {
	await fetch('/api/convert', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ action, id })
	});
}
