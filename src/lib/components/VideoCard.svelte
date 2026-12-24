<script lang="ts">
	import { goto } from '$app/navigation';
	import VideoMenu from '$lib/components/VideoMenu.svelte';

	interface Props {
		videoId: string;
		title: string;
		thumbnail: string;
		channelName?: string;
		showChannel?: boolean;
		timeLabel?: string;
		duration?: number;
		downloaded?: boolean;
		watchPercent?: number;
		downloadJob?: { status: string; progress: number } | null;
		url?: string;
		ondownload?: () => void;
		uploadDate?: string;
		uploader?: string;
		badgeText?: string;
	}

	let {
		videoId,
		title,
		thumbnail,
		channelName,
		showChannel = true,
		timeLabel,
		duration = 0,
		downloaded = false,
		watchPercent = 0,
		downloadJob = null,
		url,
		ondownload,
		uploadDate = '',
		uploader = '',
		badgeText
	}: Props = $props();

	function formatDuration(s: number) {
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const sec = Math.floor(s % 60);
		if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
		return `${m}:${String(sec).padStart(2, '0')}`;
	}

	let menuOpen = $state(false);

	const isQueued = $derived(
		!!downloadJob &&
			(downloadJob.status === 'queued' ||
				downloadJob.status === 'metadata' ||
				downloadJob.status === 'downloading')
	);
	const watched = $derived(watchPercent > 95);
	// Not while the menu is open, or the menu would be see-through too
	const dimmed = $derived(!downloaded && !isQueued && !menuOpen);

	function handleClick(e: MouseEvent | KeyboardEvent) {
		if (menuOpen) return;
		e.preventDefault();
		if (downloaded) {
			goto(`/watch/${videoId}`);
		} else {
			ondownload?.();
		}
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	onclick={handleClick}
	onkeydown={(e) => {
		if (e.key === 'Enter' || e.key === ' ') handleClick(e);
	}}
	class="card relative cursor-pointer bg-base-200 transition hover:bg-base-300"
	class:opacity-50={dimmed}
	class:grayscale={dimmed}
	class:z-20={menuOpen}
	role="link"
	tabindex="0"
>
	<figure class="relative aspect-video overflow-hidden">
		<img
			src={downloaded ? `/api/media/${videoId}.jpg` : thumbnail}
			alt={title}
			class="h-full w-full object-cover"
		/>
		{#if isQueued}
			<div
				class="absolute inset-0 bg-black/60 transition-all duration-300"
				style="clip-path: inset(0 0 0 {downloadJob?.progress ?? 0}%)"
			></div>
			<div class="absolute inset-0 flex items-center justify-center">
				{#if downloadJob?.status === 'queued'}
					<span class="badge badge-ghost">Queued</span>
				{:else}
					<span class="loading loading-md loading-spinner text-white"></span>
				{/if}
			</div>
		{/if}
		{#if watched && !isQueued}
			<div class="absolute inset-0 flex items-center justify-center bg-black/40">
				<svg
					class="h-12 w-12 text-white drop-shadow-lg"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
				</svg>
			</div>
		{/if}
		{#if watchPercent > 0 && !watched && !isQueued}
			<div class="absolute bottom-0 left-0 h-1 bg-primary" style="width:{watchPercent}%"></div>
		{/if}
		{#if duration > 0}
			<span
				class="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white"
			>
				{formatDuration(duration)}
			</span>
		{/if}
	</figure>
	<div class="card-body p-3">
		<h3 class="card-title text-sm">
			{title}
			{#if badgeText}<span class="badge badge-sm badge-accent">{badgeText}</span>{/if}
		</h3>
		<div class="flex items-center gap-2 text-xs text-base-content/60">
			{#if showChannel && channelName}<span>{channelName}</span>{/if}
			{#if timeLabel}<span>{timeLabel}</span>{/if}
			{#if isQueued && downloadJob?.status === 'downloading'}
				<span class="ml-auto text-primary">{downloadJob.progress.toFixed(0)}%</span>
			{/if}
		</div>
	</div>

	<VideoMenu
		{videoId}
		{title}
		{uploader}
		{uploadDate}
		{watched}
		{downloaded}
		bind:open={menuOpen}
		class="absolute dropdown-end top-1 right-1"
		buttonClass="btn-circle bg-black/40 text-white btn-sm hover:bg-black/60"
		buttonLabel="Video options"
	>
		{#snippet button()}
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z"
				/>
			</svg>
		{/snippet}
	</VideoMenu>
</div>
