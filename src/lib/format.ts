export function formatBytes(bytes: number): string {
	const abs = Math.abs(bytes);
	if (abs >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
	if (abs >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return `${Math.round(bytes / 1024)} KB`;
}

export function formatSeconds(totalSec: number): string {
	const sec = Math.max(0, Math.round(totalSec));
	const d = Math.floor(sec / 86400);
	const h = Math.floor((sec % 86400) / 3600);
	const m = Math.floor((sec % 3600) / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	if (m > 0) return `${m}m ${sec % 60}s`;
	return `${sec}s`;
}
