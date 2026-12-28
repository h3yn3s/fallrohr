<script lang="ts">
	import { afterNavigate, invalidateAll } from '$app/navigation';
	import ChannelStatusIcon from '$lib/components/ChannelStatusIcon.svelte';
	import Modal from '$lib/components/Modal.svelte';
	import VideoListItem from '$lib/components/VideoListItem.svelte';
	import { jobs } from '$lib/jobs.svelte';
	import type { SearchResults, VideoHit } from '$lib/search-types';

	let modal = $state<Modal>();
	let inputEl = $state<HTMLInputElement>();
	let q = $state('');
	let results = $state<SearchResults | null>(null);
	let searching = $state(false);
	let watchFilter = $state<'all' | 'unwatched' | 'watched'>('all');
	let debounce: ReturnType<typeof setTimeout> | null = null;
	let requestSeq = 0;

	export function open() {
		modal?.open();
		inputEl?.select();
	}

	async function runSearch() {
		const query = q.trim();
		if (query.length < 2) {
			results = null;
			searching = false;
			return;
		}
		const seq = ++requestSeq;
		searching = true;
		try {
			const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
			if (!res.ok) return;
			const data = await res.json();
			if (seq !== requestSeq) return;
			results = data;
		} catch {
			// keep previous results on network errors
		} finally {
			if (seq === requestSeq) searching = false;
		}
	}

	function onInput() {
		if (debounce) clearTimeout(debounce);
		debounce = setTimeout(runSearch, 250);
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'k' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			open();
		}
	}

	// Close when a result navigates (watch page, channel page)
	afterNavigate(() => modal?.close());

	// Refresh results when a queued download finishes so items flip to downloaded
	const queue = $derived(jobs.queue);
	let seenDoneIds = new Set<number>();

	$effect(() => {
		const newDone = queue.filter((j) => j.status === 'done' && !seenDoneIds.has(j.id));
		if (newDone.length > 0) {
			for (const j of newDone) seenDoneIds.add(j.id);
			invalidateAll();
			runSearch();
		}
	});

	function jobForVideo(videoId: string) {
		return queue.find(
			(j) =>
				j.videoId === videoId &&
				(j.status === 'queued' || j.status === 'metadata' || j.status === 'downloading')
		);
	}

	function download(video: VideoHit) {
		if (!video.url) return;
		fetch(
			`/api/download?url=${encodeURIComponent(video.url)}&videoId=${encodeURIComponent(video.id)}`
		);
	}

	const filteredVideos = $derived(
		(results?.videos ?? []).filter((v) => {
			if (watchFilter === 'watched') return v.watchPercent > 95;
			if (watchFilter === 'unwatched') return v.watchPercent <= 95;
			return true;
		})
	);

	function channelColor(id: string) {
		let hash = 0;
		for (let i = 0; i < id.length; i++) {
			hash = (hash * 31 + id.charCodeAt(i)) | 0;
		}
		const hue = (hash >>> 0) % 360;
		return `hsl(${hue} 55% 45%)`;
	}
</script>

<svelte:window onkeydown={onKeydown} />

<Modal bind:this={modal} boxClass="flex max-h-[85vh] max-w-2xl flex-col gap-3">
	<div class="flex items-center gap-2">
		<input
			bind:this={inputEl}
			type="search"
			placeholder="Search channels, titles and descriptions..."
			class="input w-full input-primary"
			bind:value={q}
			oninput={onInput}
		/>
		{#if searching}
			<span class="loading loading-sm loading-spinner"></span>
		{/if}
	</div>

	{#if results}
		<div class="flex flex-wrap items-center gap-3">
			<div class="filter">
				<input
					class="filter-reset btn btn-sm"
					type="radio"
					name="searchWatchFilter"
					aria-label="All"
					checked={watchFilter === 'all'}
					onchange={() => (watchFilter = 'all')}
				/>
				<input
					class="btn btn-sm"
					type="radio"
					name="searchWatchFilter"
					aria-label="Unwatched"
					checked={watchFilter === 'unwatched'}
					onchange={() => (watchFilter = 'unwatched')}
				/>
				<input
					class="btn btn-sm"
					type="radio"
					name="searchWatchFilter"
					aria-label="Watched"
					checked={watchFilter === 'watched'}
					onchange={() => (watchFilter = 'watched')}
				/>
			</div>
			<span class="text-sm text-base-content/50">
				{results.channels.length} channels · {filteredVideos.length} videos
			</span>
		</div>

		<div class="flex flex-col gap-4 overflow-y-auto">
			{#if results.channels.length === 0 && filteredVideos.length === 0}
				<p class="py-8 text-center text-base-content/50">No results for “{q.trim()}”.</p>
			{/if}

			{#if results.channels.length > 0}
				<section>
					<h3 class="mb-2 text-sm font-semibold text-base-content/60">Channels</h3>
					<div class="flex flex-col gap-1">
						{#each results.channels as ch (ch.channelId)}
							<a
								href="/channels/{encodeURIComponent(ch.channelId)}"
								class="flex items-center gap-3 rounded-lg bg-base-200 px-3 py-2 transition hover:bg-base-300"
							>
								<div class="placeholder avatar">
									<div
										class="flex w-8 items-center justify-center rounded-full text-white"
										style="background-color: {channelColor(ch.channelId)}"
									>
										<span>{ch.channelName.charAt(0).toUpperCase()}</span>
									</div>
								</div>
								<div class="flex min-w-0 flex-1 flex-col">
									<span class="flex items-center gap-1.5">
										<span class="truncate text-sm font-medium">{ch.channelName}</span>
										<ChannelStatusIcon channel={ch} />
									</span>
									<span class="text-xs text-base-content/50">{ch.downloadedCount} downloaded</span>
								</div>
							</a>
						{/each}
					</div>
				</section>
			{/if}

			{#if filteredVideos.length > 0}
				<section>
					<h3 class="mb-2 text-sm font-semibold text-base-content/60">Videos</h3>
					<div class="flex flex-col gap-1">
						{#each filteredVideos as video (video.id)}
							<VideoListItem
								videoId={video.id}
								title={video.title}
								thumbnail={video.thumbnail}
								channelName={video.uploader}
								duration={video.duration}
								downloaded={video.downloaded}
								watchPercent={video.watchPercent}
								downloadJob={jobForVideo(video.id)}
								url={video.url}
								ondownload={() => download(video)}
								uploadDate={video.upload_date}
								uploader={video.uploader}
								badgeText={video.matchedIn === 'description' ? 'desc' : undefined}
							/>
						{/each}
					</div>
				</section>
			{/if}
		</div>
	{:else}
		<p class="py-8 text-center text-sm text-base-content/50">
			Type at least two characters to search channels, video titles and descriptions.
		</p>
	{/if}
</Modal>
