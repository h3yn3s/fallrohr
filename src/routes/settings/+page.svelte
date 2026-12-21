<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';

	let { data } = $props();

	const resolutionOptions = [
		{ value: 2160, label: '4K (2160p)' },
		{ value: 1440, label: '1440p' },
		{ value: 1080, label: '1080p' },
		{ value: 720, label: '720p' },
		{ value: 480, label: '480p' },
		{ value: 360, label: '360p' }
	];

	function formatDuration(totalSec: number) {
		const d = Math.floor(totalSec / 86400);
		const h = Math.floor((totalSec % 86400) / 3600);
		const m = Math.floor((totalSec % 3600) / 60);
		const parts: string[] = [];
		if (d > 0) parts.push(`${d}d`);
		if (h > 0) parts.push(`${h}h`);
		parts.push(`${m}m`);
		return parts.join(' ');
	}

	async function updateSetting(key: string, value: number | string | boolean) {
		await fetch('/api/settings', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ [key]: value })
		});
		await invalidateAll();
	}

	let updating = $state(false);
	let updateOutput = $state('');

	const threadOptions = [1, 2, 4];

	const castTargets = [
		{
			value: 'standard',
			label: 'Standard',
			hint: 'Plays H.264 up to 1080p. New downloads are capped at 1080p. VP9, HEVC and AV1 videos are re-encoded.'
		},
		{
			value: 'ultra',
			label: 'Chromecast Ultra',
			hint: 'Also plays VP9 and HEVC up to 4K, so those videos keep their picture untouched. AV1 videos are still re-encoded to H.264 at up to 1080p. For 4K downloads, raise the maximum resolution above.'
		}
	];

	type ConversionStatus = {
		enabled: boolean;
		current: { id: string; title: string; mode: string; progress: number } | null;
		queued: number;
		failed: number;
	};
	let liveConversion: ConversionStatus | null = $state(null);
	let retrying = $state(false);

	// Poll conversion progress while the settings page is open
	onMount(() => {
		const pollTimer = setInterval(async () => {
			try {
				const res = await fetch('/api/convert');
				if (res.ok) liveConversion = await res.json();
			} catch {
				// ignore
			}
		}, 5000);
		return () => clearInterval(pollTimer);
	});

	async function retryFailedConversions() {
		retrying = true;
		try {
			await fetch('/api/convert', { method: 'POST' });
			await invalidateAll();
		} finally {
			retrying = false;
		}
	}

	async function updateYtdlp(channel: 'stable' | 'nightly') {
		updating = true;
		updateOutput = '';
		try {
			const res = await fetch('/api/ytdlp-update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ channel })
			});
			const data = await res.json();
			updateOutput = data.output;
			await invalidateAll();
		} catch {
			updateOutput = 'Request failed';
		} finally {
			updating = false;
		}
	}
</script>

<div class="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-8 sm:px-8">
	<h1 class="text-2xl font-bold">Settings</h1>

	{#await data.page}
		<div class="stats w-full stats-horizontal shadow">
			{#each Array(5) as _}
				<div class="stat">
					<div class="h-3 w-16 skeleton"></div>
					<div class="mt-1 h-6 w-12 skeleton"></div>
					<div class="mt-1 h-3 w-24 skeleton"></div>
				</div>
			{/each}
		</div>
		<div class="flex flex-col gap-4">
			<div class="h-5 w-32 skeleton"></div>
			<div class="flex gap-2">
				{#each Array(4) as _}
					<div class="h-8 w-20 skeleton"></div>
				{/each}
			</div>
		</div>
	{:then { appVersion, settings, stats, ytdlpVersion, conversion, failedConversions }}
		{@const conv = liveConversion ?? conversion}
		<h2 class="text-lg font-bold">Statistics</h2>
		<div class="stats w-full stats-horizontal shadow">
			<div class="stat">
				<div class="stat-title">Library size</div>
				<div class="stat-value text-lg">
					{stats.librarySizeGB < 0.01 ? '<0.01' : stats.librarySizeGB.toFixed(2)} GB
				</div>
				<div class="stat-desc">.mp4 files on disk</div>
			</div>
			<div class="stat">
				<div class="stat-title">In feed</div>
				<div class="stat-value text-lg">{stats.feedCount}</div>
				<div class="stat-desc">videos from subscriptions</div>
			</div>
			<div class="stat">
				<div class="stat-title">Downloaded</div>
				<div class="stat-value text-lg">{stats.downloaded}</div>
				<div class="stat-desc">videos stored locally</div>
			</div>
			<div class="stat">
				<div class="stat-title">Time watched</div>
				<div class="stat-value text-lg">{formatDuration(stats.totalWatchedSec)}</div>
				<div class="stat-desc">total viewing time</div>
			</div>
			<div class="stat">
				<div class="stat-title">Queued up</div>
				<div class="stat-value text-lg">{formatDuration(stats.unwatchedDurationSec)}</div>
				<div class="stat-desc">unwatched content on disk</div>
			</div>
			<div class="stat">
				<div class="stat-title">Cast-ready</div>
				<div class="stat-value text-lg">{stats.castReady} / {stats.downloaded}</div>
				<div class="stat-desc">Chromecast-compatible files</div>
			</div>
		</div>

		<div class="divider"></div>
		<h2 class="text-lg font-bold">Settings</h2>

		<section class="flex flex-col gap-4">
			<div>
				<h3 class="font-semibold">Appearance</h3>
				<p class="text-sm text-base-content/60">Default view mode for video lists.</p>
			</div>
			<div class="flex flex-wrap gap-2">
				<button
					class="btn btn-sm"
					class:btn-primary={settings.defaultView === 'grid'}
					class:btn-ghost={settings.defaultView !== 'grid'}
					onclick={() => updateSetting('defaultView', 'grid')}
				>
					Grid
				</button>
				<button
					class="btn btn-sm"
					class:btn-primary={settings.defaultView === 'list'}
					class:btn-ghost={settings.defaultView !== 'list'}
					onclick={() => updateSetting('defaultView', 'list')}
				>
					List
				</button>
			</div>
		</section>

		<section class="flex flex-col gap-4">
			<div>
				<h3 class="font-semibold">Downloads</h3>
				<p class="text-sm text-base-content/60">Maximum resolution target for new downloads.</p>
			</div>
			<div class="flex flex-wrap gap-2">
				{#each resolutionOptions as opt}
					<button
						class="btn btn-sm"
						class:btn-primary={settings.maxResolution === opt.value}
						class:btn-ghost={settings.maxResolution !== opt.value}
						onclick={() => updateSetting('maxResolution', opt.value)}
					>
						{opt.label}
					</button>
				{/each}
			</div>
		</section>

		<section class="flex flex-col gap-4">
			<div>
				<h3 class="font-semibold">Chromecast compatibility</h3>
				<p class="text-sm text-base-content/60">
					Makes every downloaded video play on your Chromecast. New downloads prefer formats it
					plays directly, so usually nothing needs converting. Other videos are re-encoded in the
					background, one at a time at the lowest CPU priority, and replace the original. Opus audio
					is converted to AAC without touching the picture. Re-encoding can take a long time on
					small machines; videos stay playable meanwhile.
				</p>
			</div>
			<label class="flex cursor-pointer items-center justify-between">
				<span class="text-sm">Convert videos for Chromecast</span>
				<input
					type="checkbox"
					class="toggle toggle-primary toggle-sm"
					checked={settings.castConversion}
					onchange={() => updateSetting('castConversion', !settings.castConversion)}
				/>
			</label>
			<div>
				<p class="mb-2 text-sm">Chromecast model</p>
				<div class="flex flex-wrap gap-2">
					{#each castTargets as t}
						<button
							class="btn btn-sm"
							class:btn-primary={settings.castTarget === t.value}
							class:btn-ghost={settings.castTarget !== t.value}
							onclick={() => updateSetting('castTarget', t.value)}
						>
							{t.label}
						</button>
					{/each}
				</div>
				<p class="mt-1 text-xs text-base-content/50">
					{castTargets.find((t) => t.value === settings.castTarget)?.hint}
					Changing this checks all videos again.
				</p>
			</div>
			<div>
				<p class="mb-2 text-sm">CPU threads for re-encoding</p>
				<div class="flex flex-wrap gap-2">
					{#each threadOptions as n}
						<button
							class="btn btn-sm"
							class:btn-primary={settings.conversionThreads === n}
							class:btn-ghost={settings.conversionThreads !== n}
							onclick={() => updateSetting('conversionThreads', n)}
						>
							{n}
						</button>
					{/each}
				</div>
				<p class="mt-1 text-xs text-base-content/50">Applies from the next video.</p>
			</div>
			{#if conv.enabled}
				<div class="flex flex-col gap-2 rounded-box bg-base-200 p-3 text-sm">
					{#if conv.current}
						<div class="flex items-center justify-between gap-2">
							<span class="truncate">
								{conv.current.mode === 'audio' ? 'Fixing audio' : 'Re-encoding'}:
								{conv.current.title}
							</span>
							<span class="shrink-0 text-base-content/60">{conv.current.progress}%</span>
						</div>
						<progress
							class="progress w-full progress-primary"
							value={conv.current.progress}
							max="100"
						></progress>
					{:else}
						<span class="text-base-content/60">No conversion running.</span>
					{/if}
					{#if conv.queued > 0}
						<span class="text-base-content/60">{conv.queued} waiting</span>
					{/if}
				</div>
			{/if}
			{#if failedConversions.length > 0}
				<div class="flex flex-col gap-2">
					<div class="flex items-center justify-between">
						<span class="text-sm text-error">{failedConversions.length} failed</span>
						<button
							class="btn btn-ghost btn-xs"
							disabled={retrying}
							onclick={retryFailedConversions}
						>
							Retry
						</button>
					</div>
					<ul class="max-h-32 overflow-auto text-xs text-base-content/60">
						{#each failedConversions as f}
							<li class="truncate" title={f.error}>{f.title}</li>
						{/each}
					</ul>
				</div>
			{/if}
		</section>

		<section class="flex flex-col gap-4">
			<div>
				<h3 class="font-semibold">Auto-cleanup</h3>
				<p class="text-sm text-base-content/60">
					Per auto-download channel, how many videos to keep locally. Oldest are removed first.
				</p>
			</div>
			<div class="flex flex-col gap-3">
				<label class="flex items-center justify-between">
					<span class="text-sm">Keep unwatched</span>
					<input
						type="number"
						class="input input-sm w-20 text-center"
						min="0"
						value={settings.keepUnwatched}
						onchange={(e) => updateSetting('keepUnwatched', parseInt(e.currentTarget.value) || 0)}
					/>
				</label>
				<label class="flex items-center justify-between">
					<span class="text-sm">Keep watched</span>
					<input
						type="number"
						class="input input-sm w-20 text-center"
						min="0"
						value={settings.keepWatched}
						onchange={(e) => updateSetting('keepWatched', parseInt(e.currentTarget.value) || 0)}
					/>
				</label>
			</div>
		</section>

		<div class="divider"></div>

		<section class="flex flex-col gap-3">
			<div>
				<h3 class="font-semibold">yt-dlp</h3>
				<p class="text-sm text-base-content/60">Current version: {ytdlpVersion}</p>
			</div>
			<div class="flex flex-wrap gap-2">
				<button
					class="btn btn-sm btn-secondary"
					disabled={updating}
					onclick={() => updateYtdlp('stable')}
				>
					{#if updating}
						<span class="loading loading-xs loading-spinner"></span>
					{/if}
					Update yt-dlp
				</button>
				<button
					class="btn btn-outline btn-sm btn-secondary"
					disabled={updating}
					onclick={() => updateYtdlp('nightly')}
				>
					{#if updating}
						<span class="loading loading-xs loading-spinner"></span>
					{/if}
					Switch to nightly
				</button>
			</div>
			{#if updateOutput}
				<pre class="max-h-32 overflow-auto rounded bg-base-200 p-3 text-xs">{updateOutput}</pre>
			{/if}
		</section>

		<div class="divider"></div>
		<p class="text-sm text-base-content/60">fallrohr v{appVersion}</p>
	{/await}
</div>
