<script lang="ts">
	import 'vidstack/bundle';

	import { onMount } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { dismissable } from '$lib/dismissable';
	import type { MediaPlayerElement } from 'vidstack/elements';

	let { data } = $props();
	const { video } = data;
	let player: MediaPlayerElement;

	const downloadBase = `${video.upload_date}-${video.uploader.replace(/[^a-zA-Z0-9]/g, '_')}-${video.title.replace(/[^a-zA-Z0-9]/g, '_')}-${video.id}`;
	const downloadFilename = `${downloadBase}.mp4`;

	const playerSrc = `/api/media/${video.id}.mp4`;

	// Absolute link another app can stream from, signed when login is on
	const streamPath = $derived(
		data.streamToken ? `${playerSrc}?t=${encodeURIComponent(data.streamToken)}` : playerSrc
	);
	const streamUrl = $derived(`${location.origin}${streamPath}`);
	// Android shows its app picker for video/mp4 (ES Explorer, VLC, ...).
	// Without a matching app, the browser falls back to playing the link itself.
	const isAndroid = /Android/i.test(navigator.userAgent);
	const openWithUrl = $derived(
		`intent://${location.host}${streamPath}#Intent;scheme=${location.protocol.slice(0, -1)};action=android.intent.action.VIEW;type=video/mp4;S.browser_fallback_url=${encodeURIComponent(streamUrl)};end`
	);
	let linkCopied = $state(false);

	async function copyStreamLink() {
		try {
			// Only available on HTTPS or localhost
			await navigator.clipboard.writeText(streamUrl);
		} catch {
			const field = document.createElement('textarea');
			field.value = streamUrl;
			field.style.position = 'fixed';
			field.style.opacity = '0';
			document.body.appendChild(field);
			field.select();
			document.execCommand('copy');
			field.remove();
		}
		linkCopied = true;
		setTimeout(() => (linkCopied = false), 2000);
	}

	let skipSponsors = $state(true);
	let sponsorSegments: [number, number][] = $state([]);
	let segmentsStatus: 'idle' | 'loading' | 'loaded' | 'none' | 'error' = $state('idle');
	let watchProgress = $state(video.watch_progress);

	const watched = $derived(video.duration ? (watchProgress / video.duration) * 100 > 95 : false);

	function formatDuration(s: number) {
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const sec = Math.floor(s % 60);
		if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
		return `${m}:${String(sec).padStart(2, '0')}`;
	}

	function saveProgress() {
		if (!player) return;
		watchProgress = player.currentTime;
		fetch('/api/progress', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id: video.id, time: player.currentTime })
		});
	}

	async function markWatched() {
		await fetch('/api/progress', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id: video.id, markWatched: true })
		});
		watchProgress = video.duration;
		await invalidateAll();
	}

	async function markUnwatched() {
		await fetch('/api/progress', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id: video.id, markUnwatched: true })
		});
		watchProgress = 0;
		await invalidateAll();
	}

	async function deleteLocal() {
		await fetch(`/api/videos/${video.id}`, { method: 'DELETE' });
		goto('/');
	}

	function linkify(text: string): string {
		const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		return escaped.replace(
			/(https?:\/\/[^\s<]+)/g,
			'<a href="$1" target="_blank" rel="noopener noreferrer" class="link link-primary">$1</a>'
		);
	}

	async function fetchSponsorSegments() {
		segmentsStatus = 'loading';
		try {
			const res = await fetch(`/api/sponsorblock/${video.id}`);
			if (res.status === 404) {
				segmentsStatus = 'none';
				return;
			}
			if (!res.ok) {
				segmentsStatus = 'error';
				return;
			}
			const data: { category: string; segment: [number, number] }[] = await res.json();
			sponsorSegments = data.filter((s) => s.category === 'sponsor').map((s) => s.segment);
			segmentsStatus = sponsorSegments.length > 0 ? 'loaded' : 'none';
		} catch {
			segmentsStatus = 'error';
		}
	}

	function handleTimeUpdate() {
		if (!skipSponsors || !player || sponsorSegments.length === 0) return;
		const t = player.currentTime;
		for (const [start, end] of sponsorSegments) {
			if (t >= start && t < end - 0.5) {
				player.currentTime = end;
				break;
			}
		}
	}

	function handleCanPlay() {
		const percent = video.duration ? (video.watch_progress / video.duration) * 100 : 0;
		if (video.watch_progress > 0 && percent <= 95) {
			player.currentTime = video.watch_progress;
		}
	}

	onMount(() => {
		player.addEventListener('time-update', handleTimeUpdate);
		player.addEventListener('pause', saveProgress);
		player.addEventListener('can-play', handleCanPlay, { once: true });

		const interval = setInterval(saveProgress, 5000);
		window.addEventListener('beforeunload', saveProgress);

		fetchSponsorSegments();

		return () => {
			saveProgress();
			clearInterval(interval);
			player?.removeEventListener('time-update', handleTimeUpdate);
			player?.removeEventListener('pause', saveProgress);
			player?.removeEventListener('can-play', handleCanPlay);
			window.removeEventListener('beforeunload', saveProgress);
		};
	});
</script>

<div class="mx-auto max-w-5xl px-4 py-8 sm:px-8">
	<a href="/" class="btn mb-4 btn-ghost btn-sm">&larr; Back</a>

	<media-player
		class="player rounded-lg"
		title={video.title}
		src={playerSrc}
		poster="/api/media/{video.id}.jpg"
		playsinline
		bind:this={player}
	>
		<media-provider></media-provider>
		<media-video-layout></media-video-layout>
	</media-player>

	<div class="mt-3 flex flex-wrap items-center gap-2">
		<details class="dropdown" {@attach dismissable}>
			<summary class="btn btn-ghost btn-sm">
				Actions
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
				</svg>
			</summary>
			<ul class="dropdown-content menu z-30 w-52 rounded-box border bg-base-100 p-1 shadow-lg">
				<li>
					{#if watched}
						<button onclick={markUnwatched}>Mark unwatched</button>
					{:else}
						<button onclick={markWatched}>Mark watched</button>
					{/if}
				</li>
				<li>
					<a
						href="https://www.youtube.com/watch?v={video.id}"
						target="_blank"
						rel="noopener noreferrer"
					>
						Watch on YouTube
					</a>
				</li>
				<li>
					<a href="/api/media/{video.id}.mp4?download={encodeURIComponent(downloadFilename)}">
						Download mp4
					</a>
				</li>
				{#if isAndroid}
					<li>
						<a href={openWithUrl} onclick={saveProgress}>Open with…</a>
					</li>
				{/if}
				<li>
					<button onclick={copyStreamLink}>
						{linkCopied ? 'Link copied' : 'Copy stream link'}
					</button>
				</li>
				<li class="mt-1 border-t border-base-300 pt-1">
					<button class="text-error" onclick={deleteLocal}>Delete local file</button>
				</li>
			</ul>
		</details>
		<div class="ml-auto">
			<div
				class="tooltip tooltip-bottom"
				data-tip={sponsorSegments.length > 0
					? sponsorSegments
							.map(
								([s, e], i) =>
									`#${(i + 1).toString().padStart(2, '0')}: ${formatDuration(s)} – ${formatDuration(e)}`
							)
							.join(', ')
					: segmentsStatus === 'none'
						? 'No sponsor segments found'
						: 'SponsorBlock'}
			>
				<label class="flex cursor-pointer items-center gap-2">
					<span
						class="text-sm {skipSponsors && segmentsStatus === 'loaded'
							? 'text-success'
							: 'text-base-content/60'}"
					>
						{#if segmentsStatus === 'loading'}
							<span class="loading loading-xs loading-dots"></span>
						{:else if segmentsStatus === 'none'}
							No sponsors
						{:else if segmentsStatus === 'error'}
							SB error
						{:else}
							Skip sponsors{sponsorSegments.length > 0 ? ` (${sponsorSegments.length})` : ''}
						{/if}
					</span>
					<input
						type="checkbox"
						class="toggle toggle-sm toggle-success"
						bind:checked={skipSponsors}
						disabled={segmentsStatus !== 'loaded'}
					/>
				</label>
			</div>
		</div>
	</div>

	<div class="card mt-3 bg-base-100">
		<div class="card-body gap-3 p-4">
			<div>
				<h1 class="card-title text-lg">{video.title}</h1>
				<div class="mt-1 flex flex-wrap items-center gap-2">
					<span class="badge badge-ghost badge-sm">{video.uploader}</span>
					<span class="badge badge-ghost badge-sm">{video.resolution}</span>
					<span class="badge badge-ghost badge-sm">{formatDuration(video.duration)}</span>
				</div>
			</div>

			{#if video.description}
				<div class="divider my-0"></div>
				<pre class="text-sm whitespace-pre-wrap text-base-content/70">{@html linkify(
						video.description
					)}</pre>
			{/if}
		</div>
	</div>
</div>

<style>
	.player {
		aspect-ratio: 16 / 9;
		width: 100%;
		overflow: hidden;
	}
</style>
