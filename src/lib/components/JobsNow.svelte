<script lang="ts">
	import { onMount } from 'svelte';
	import { formatBytes, formatSeconds } from '$lib/format';
	import { conversionAction, jobs } from '$lib/jobs.svelte';
	import type { ConversionLists, ConversionVideo } from '$lib/job-types';

	const conv = $derived(jobs.conversion);
	const downloads = $derived(
		jobs.queue.filter((j) => j.status !== 'done' && j.status !== 'cancelled')
	);
	const activeDownloads = $derived(downloads.filter((j) => j.status !== 'error'));

	// Relative times ("running for 5m") move on without new events
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 5000);
		return () => clearInterval(timer);
	});

	const since = (iso: string) => formatSeconds((now - Date.parse(iso)) / 1000);
	const clock = (iso: string) =>
		new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	// --- Conversions ---
	let lists = $state<ConversionLists>({ queue: [], failed: [], skipped: [] });
	const waitingCount = $derived(conv ? conv.queuedAudio + conv.queuedFull : 0);
	// Changes when a video moves from one list to another, not on mere progress
	const listsKey = $derived(
		conv ? [conv.current?.id, waitingCount, conv.failed, conv.skipped].join() : ''
	);

	async function loadLists() {
		try {
			const res = await fetch('/api/convert');
			if (res.ok) lists = await res.json();
		} catch {
			// the next event tries again
		}
	}

	$effect(() => {
		void listsKey;
		void loadLists();
	});

	async function act(action: string, id?: string) {
		await conversionAction(action, id);
		await loadLists();
	}

	// Rough: assumes the waiting videos convert as fast as the current one
	const queueEta = $derived(
		conv?.current?.mode === 'full' && conv.current.speed > 0 && conv.queuedFull > 0
			? conv.queuedFullDurationSec / conv.current.speed + (conv.current.etaSec ?? 0)
			: null
	);

	// --- Downloads ---
	const statusLabels: Record<string, string> = {
		queued: 'Waiting',
		metadata: 'Fetching info',
		downloading: 'Downloading',
		error: 'Failed'
	};

	async function cancelDownload(id?: number) {
		await fetch(`/api/download${id === undefined ? '' : `?id=${id}`}`, { method: 'DELETE' });
	}

	async function retryYoutube() {
		await fetch('/api/youtube/resume', { method: 'POST' });
	}

	/** Keep a log scrolled to its end unless the user scrolled up */
	function follow(el: HTMLElement, lines: string[]) {
		let atEnd = true;
		const onScroll = () => (atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 16);
		const toEnd = () =>
			requestAnimationFrame(() => {
				if (atEnd) el.scrollTop = el.scrollHeight;
			});
		el.addEventListener('scroll', onScroll);
		toEnd();
		void lines;
		return { update: toEnd, destroy: () => el.removeEventListener('scroll', onScroll) };
	}

	// --- Channel check ---
	async function checkChannels() {
		await fetch('/api/feeds/check', { method: 'POST' });
	}
</script>

{#snippet videoList(title: string, videos: ConversionVideo[], actions: [string, string][])}
	<details class="collapse-arrow collapse bg-base-100">
		<summary class="collapse-title min-h-0 py-2 text-sm">{title}</summary>
		<ul class="collapse-content flex flex-col gap-2 text-sm">
			{#each videos as v (v.id)}
				<li class="flex items-center gap-2">
					<div class="min-w-0 flex-1">
						<div class="truncate">{v.title}</div>
						<div class="text-xs text-base-content/60">
							{#if v.error}
								<span class="line-clamp-2">{v.error}</span>
							{:else}
								{v.plan === 'audio' ? 'Audio fix' : v.plan === 'full' ? 'Full re-encode' : ''}
								{v.plan ? '· ' : ''}{formatSeconds(v.duration)} long{v.size
									? ` · ${formatBytes(v.size)}`
									: ''}{v.reason ? ` · ${v.reason}` : ''}
							{/if}
						</div>
					</div>
					{#each actions as [label, action] (action)}
						<button class="btn btn-ghost btn-xs" onclick={() => act(action, v.id)}>{label}</button>
					{/each}
				</li>
			{/each}
		</ul>
	</details>
{/snippet}

{#if conv}
	<section class="flex flex-col gap-3 rounded-box bg-base-200 p-4">
		<div class="flex items-center justify-between gap-2">
			<h4 class="font-semibold">Chromecast conversion</h4>
			{#if conv.current || waitingCount > 0 || conv.paused}
				<button class="btn btn-sm" onclick={() => act(conv.paused ? 'resume' : 'pause')}>
					{conv.paused ? 'Resume' : 'Pause'}
				</button>
			{/if}
		</div>

		{#if !conv.enabled}
			<p class="text-sm text-base-content/60">
				Automatic conversion is switched off in the settings. You can still convert a single video
				from its menu.
			</p>
		{/if}
		{#if conv.enabled || conv.current || conv.checking > 0 || waitingCount > 0}
			{#if conv.current}
				<div class="flex flex-col gap-1">
					<div class="flex items-center gap-2">
						<span class="min-w-0 flex-1 truncate text-sm font-medium">{conv.current.title}</span>
						<button class="btn btn-ghost btn-xs" onclick={() => act('skip', conv.current?.id)}>
							Skip
						</button>
					</div>
					<progress
						class="progress w-full progress-primary"
						value={conv.current.progress}
						max="100"
						aria-label="Conversion progress"
					></progress>
					<div class="text-sm">
						{conv.current.progress}%
						{#if conv.paused}
							· paused
						{:else}
							{#if conv.current.etaSec !== null}
								· about {formatSeconds(conv.current.etaSec)} left
							{/if}
							{#if conv.current.speed > 0}
								· {conv.current.speed.toFixed(1)}x playback speed
							{/if}
						{/if}
					</div>
					<div class="text-xs text-base-content/60">
						{conv.current.mode === 'audio' ? 'Audio fix, video stays as it is' : 'Full re-encode'}:
						{conv.current.reason}. Source: {conv.current.from}. Started {clock(
							conv.current.startedAt
						)}, {since(conv.current.startedAt)} ago.
					</div>
				</div>
			{:else if conv.paused}
				<p class="text-sm text-base-content/60">Paused.</p>
			{:else if conv.checking === 0 && waitingCount === 0}
				<p class="text-sm text-base-content/60">Nothing to convert.</p>
			{/if}

			{#if conv.checking > 0}
				<p class="flex items-center gap-2 text-sm">
					<span class="loading loading-xs loading-spinner"></span>
					Checking which videos need converting, {conv.checking} to go
				</p>
			{/if}
			{#if waitingCount > 0}
				<p class="text-sm">
					Waiting: {conv.queuedFull} full {conv.queuedFull === 1 ? 're-encode' : 're-encodes'},
					{conv.queuedAudio} quick audio {conv.queuedAudio === 1 ? 'fix' : 'fixes'}, {formatBytes(
						conv.queuedBytes
					)} in total.
					{#if queueEta !== null && !conv.paused}
						Roughly {formatSeconds(queueEta)} until everything is done.
					{/if}
				</p>
				{@render videoList(`${waitingCount} waiting`, lists.queue, [
					['Do next', 'next'],
					['Skip', 'skip']
				])}
			{/if}
		{/if}
		{#if conv.enabled && conv.watched > 0}
			<p class="text-xs text-base-content/60">
				{conv.watched} watched {conv.watched === 1 ? 'video is' : 'videos are'} left out. You can still
				convert one from its menu.
			</p>
		{/if}
		{#if conv.failed > 0}
			{@render videoList(`${conv.failed} failed`, lists.failed, [
				['Retry', 'convert'],
				['Skip', 'skip']
			])}
		{/if}
		{#if conv.skipped > 0}
			{@render videoList(`${conv.skipped} skipped`, lists.skipped, [['Convert', 'convert']])}
		{/if}
	</section>
{/if}

<section class="flex flex-col gap-3 rounded-box bg-base-200 p-4">
	<div class="flex items-center justify-between">
		<h4 class="font-semibold">Downloads</h4>
		{#if activeDownloads.length > 1}
			<button class="btn text-error btn-ghost btn-xs" onclick={() => cancelDownload()}>
				Cancel all
			</button>
		{/if}
	</div>
	{#if jobs.youtube}
		<div role="alert" class="alert alert-warning">
			<div class="min-w-0">
				<p class="font-medium">YouTube is blocking requests</p>
				<p class="text-sm">
					YouTube downloads and scheduled channel checks are on hold and continue by themselves in {formatSeconds(
						(Date.parse(jobs.youtube.until) - now) / 1000
					)}. Trying sooner can prolong the block.
				</p>
			</div>
			<button class="btn whitespace-nowrap btn-sm" onclick={retryYoutube}>Try now</button>
		</div>
	{/if}
	{#if downloads.length === 0}
		<p class="text-sm text-base-content/60">No active downloads.</p>
	{/if}
	{#each downloads as job (job.id)}
		<div class="flex flex-col gap-1">
			<div class="flex items-center gap-2">
				<span class="min-w-0 flex-1 truncate text-sm font-medium">{job.title ?? job.videoUrl}</span>
				{#if job.status === 'metadata' || job.status === 'downloading'}
					<span class="loading loading-xs loading-spinner"></span>
				{:else if job.status === 'error'}
					<span class="badge badge-sm badge-error">Failed</span>
				{/if}
				<button class="btn btn-ghost btn-xs" onclick={() => cancelDownload(job.id)}>
					{job.status === 'error' ? 'Dismiss' : 'Cancel'}
				</button>
			</div>
			{#if job.status === 'metadata' || job.status === 'downloading'}
				<progress
					class="progress w-full progress-primary"
					value={job.progress}
					max="100"
					aria-label="Download progress"
				></progress>
			{/if}
			<div class="text-xs text-base-content/60">
				{statusLabels[job.status]}
				{#if job.status === 'downloading'}
					{job.progress.toFixed(0)}%{job.speed ? ` · ${job.speed}` : ''}{job.eta
						? ` · ${job.eta} left`
						: ''}
				{/if}
				· {job.source} · added {since(job.queuedAt)} ago
			</div>
			{#if jobs.logs[job.id]?.length}
				<details class="collapse-arrow collapse bg-base-100" open={job.status === 'error'}>
					<summary class="collapse-title min-h-0 py-2 text-xs">Output</summary>
					<div class="collapse-content">
						<pre
							use:follow={jobs.logs[job.id]}
							class="max-h-40 overflow-y-auto text-xs break-all whitespace-pre-wrap">{jobs.logs[
								job.id
							].join('\n')}</pre>
					</div>
				</details>
			{/if}
		</div>
	{/each}
</section>

{#if jobs.feeds}
	<section class="flex items-center justify-between gap-3 rounded-box bg-base-200 p-4">
		<div>
			<h4 class="font-semibold">Channel check</h4>
			<p class="text-sm text-base-content/60">
				{#if jobs.feeds.running}
					Looking for new videos now.
				{:else if jobs.youtube}
					On hold while YouTube is blocking requests.
				{:else}
					{jobs.feeds.lastRunAt ? `Last at ${clock(jobs.feeds.lastRunAt)}. ` : ''}{jobs.feeds
						.nextRunAt
						? `Next at ${clock(jobs.feeds.nextRunAt)}.`
						: ''}
				{/if}
			</p>
		</div>
		<button class="btn btn-sm" disabled={jobs.feeds.running} onclick={checkChannels}>
			{#if jobs.feeds.running}
				<span class="loading loading-xs loading-spinner"></span>
			{/if}
			Check now
		</button>
	</section>
{/if}
