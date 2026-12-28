<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import type { Channel } from '$lib/channel-types';
	import { updateChannel } from '$lib/channels';
	import ChannelMenu from '$lib/components/ChannelMenu.svelte';
	import ChannelStatus from '$lib/components/ChannelStatus.svelte';
	import VideoCard from '$lib/components/VideoCard.svelte';
	import VideoListItem from '$lib/components/VideoListItem.svelte';
	import { jobs } from '$lib/jobs.svelte';

	let { data } = $props();

	const viewMode = $derived(data.defaultView);

	const queue = $derived(jobs.queue);
	let seenDoneIds = new Set<number>();

	$effect(() => {
		const newDone = queue.filter((j) => j.status === 'done' && !seenDoneIds.has(j.id));
		if (newDone.length > 0) {
			for (const j of newDone) seenDoneIds.add(j.id);
			invalidateAll();
		}
	});

	type ChannelData = Awaited<typeof data.channel>;
	let channel = $state<ChannelData | null>(null);

	$effect(() => {
		data.channel.then((ch) => (channel = ch));
	});

	$effect(() => {
		data.freshChannel.then((ch) => (channel = ch));
	});

	function jobForVideo(videoId: string) {
		return queue.find(
			(j) =>
				j.videoId === videoId &&
				(j.status === 'queued' || j.status === 'metadata' || j.status === 'downloading')
		);
	}

	const keepLimits = [
		{ key: 'keepUnwatched', label: 'Keep unwatched' },
		{ key: 'keepWatched', label: 'Keep watched' }
	] as const;

	/** An empty field uses the default from the settings. */
	function setKeep(ch: Channel, key: 'keepUnwatched' | 'keepWatched', input: HTMLInputElement) {
		const value = input.valueAsNumber;
		if (input.value !== '' && !(Number.isInteger(value) && value >= 0)) {
			input.value = String(ch[key] ?? '');
			return;
		}
		void updateChannel(ch.channelId, { [key]: input.value === '' ? null : value });
	}

	const containerClass = $derived(
		viewMode === 'grid'
			? 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
			: 'flex flex-col gap-1'
	);
</script>

<div class="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8 sm:px-8">
	{#if !channel}
		<div class="h-8 w-48 skeleton"></div>
		<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
			{#each Array(6) as _}
				<div class="flex flex-col gap-2">
					<div class="aspect-video w-full skeleton rounded-lg"></div>
					<div class="h-4 w-3/4 skeleton"></div>
					<div class="h-3 w-1/2 skeleton"></div>
				</div>
			{/each}
		</div>
	{:else}
		<div class="flex items-center gap-3">
			<a href="/channels" class="btn btn-ghost btn-sm" aria-label="Back to channels">
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
				</svg>
			</a>
			<div class="flex min-w-0 flex-1 items-center gap-1">
				<h1 class="truncate text-2xl font-bold">{channel.channelName}</h1>
				{#if channel.info}<ChannelStatus channel={channel.info} />{/if}
			</div>
			{#if channel.info}
				{@const info = channel.info}
				{#if info.feedUrl && !info.subscribedAt}
					<button
						class="btn btn-sm btn-primary"
						onclick={() => updateChannel(info.channelId, { subscribed: true })}
					>
						Subscribe
					</button>
				{/if}
				<ChannelMenu channel={info} onremoved={() => goto('/channels')} />
			{/if}
		</div>

		{#if channel.info?.subscribedAt}
			{@const info = channel.info}
			{@const defaults = channel.defaults}
			<div class="flex flex-col gap-3 rounded-box bg-base-200 p-4 text-sm">
				<label class="flex cursor-pointer items-center justify-between gap-3">
					Download new videos automatically
					<input
						type="checkbox"
						class="toggle toggle-primary toggle-sm"
						checked={info.autoDownload ?? false}
						onchange={(e) =>
							updateChannel(info.channelId, { autoDownload: e.currentTarget.checked })}
					/>
				</label>
				{#if info.autoDownload}
					{#each keepLimits as { key, label } (key)}
						<label class="flex items-center justify-between gap-3">
							{label}
							<input
								type="number"
								min="0"
								class="input input-sm w-32 text-center"
								placeholder="Default ({defaults[key]})"
								value={info[key] ?? ''}
								onchange={(e) => setKeep(info, key, e.currentTarget)}
							/>
						</label>
					{/each}
					<p class="text-xs text-base-content/60">
						The oldest downloads beyond these numbers are deleted after the next check or download.
					</p>
				{/if}
			</div>
		{/if}

		{#if channel.items.length === 0}
			<p class="py-12 text-center text-base-content/50">No videos from this channel.</p>
		{:else}
			<div class={containerClass}>
				{#each channel.items as item (item.videoId)}
					{#if viewMode === 'grid'}
						<VideoCard
							videoId={item.videoId}
							title={item.title}
							thumbnail={item.thumbnail}
							channelName={item.channelName}
							showChannel={false}
							duration={item.duration}
							downloaded={item.downloaded}
							watchPercent={item.watchPercent}
							downloadJob={jobForVideo(item.videoId)}
							url={item.url}
							ondownload={() =>
								fetch(
									`/api/download?url=${encodeURIComponent(item.url)}&videoId=${encodeURIComponent(item.videoId)}`
								)}
							uploadDate={item.uploadDate}
							uploader={item.uploader}
						/>
					{:else}
						<VideoListItem
							videoId={item.videoId}
							title={item.title}
							thumbnail={item.thumbnail}
							channelName={item.channelName}
							showChannel={false}
							duration={item.duration}
							downloaded={item.downloaded}
							watchPercent={item.watchPercent}
							downloadJob={jobForVideo(item.videoId)}
							url={item.url}
							ondownload={() =>
								fetch(
									`/api/download?url=${encodeURIComponent(item.url)}&videoId=${encodeURIComponent(item.videoId)}`
								)}
							uploadDate={item.uploadDate}
							uploader={item.uploader}
						/>
					{/if}
				{/each}
			</div>
		{/if}
	{/if}
</div>
