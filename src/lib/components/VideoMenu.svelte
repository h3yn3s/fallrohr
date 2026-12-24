<script lang="ts">
	import type { Snippet } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import ConvertMenuItem from '$lib/components/ConvertMenuItem.svelte';
	import StreamLinkMenuItems from '$lib/components/StreamLinkMenuItems.svelte';
	import { dismissable } from '$lib/dismissable';

	interface Props {
		videoId: string;
		title: string;
		uploader?: string;
		uploadDate?: string;
		watched: boolean;
		downloaded: boolean;
		/** Set while the video is playing: converting replaces the file under the player */
		playing?: boolean;
		open?: boolean;
		class?: string;
		buttonClass: string;
		buttonLabel?: string;
		button: Snippet;
		onwatchedchange?: (watched: boolean) => void;
		/** Runs after deleting the file, instead of reloading the page's data */
		ondeleted?: () => void;
		onopenwith?: () => void;
	}

	let {
		videoId,
		title,
		uploader,
		uploadDate,
		watched,
		downloaded,
		playing = false,
		open = $bindable(false),
		class: className = '',
		buttonClass,
		buttonLabel,
		button,
		onwatchedchange,
		ondeleted,
		onopenwith
	}: Props = $props();

	const clean = (text: string) => text.replace(/[^a-zA-Z0-9]/g, '_');
	const downloadFilename = $derived(
		`${uploadDate || 'unknown'}-${clean(uploader || 'unknown')}-${clean(title)}-${videoId}.mp4`
	);

	function close() {
		open = false;
	}

	async function setWatched(value: boolean) {
		close();
		await fetch('/api/progress', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id: videoId, [value ? 'markWatched' : 'markUnwatched']: true })
		});
		onwatchedchange?.(value);
		await invalidateAll();
	}

	async function deleteLocal() {
		close();
		await fetch(`/api/videos/${videoId}`, { method: 'DELETE' });
		if (ondeleted) ondeleted();
		else await invalidateAll();
	}
</script>

<!-- Clicks and keys stop here, so they don't open the video card around the menu -->
<details class="dropdown {className}" bind:open {@attach dismissable}>
	<summary
		class="btn btn-ghost {buttonClass}"
		aria-label={buttonLabel}
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => e.stopPropagation()}
	>
		{@render button()}
	</summary>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<ul
		class="dropdown-content menu z-30 w-56 rounded-box border bg-base-100 p-1 shadow-lg"
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => e.stopPropagation()}
	>
		{#if open}
			<li>
				<button onclick={() => setWatched(!watched)}>
					{watched ? 'Mark unwatched' : 'Mark watched'}
				</button>
			</li>
			<li>
				<a
					href="https://www.youtube.com/watch?v={videoId}"
					target="_blank"
					rel="noopener noreferrer"
					onclick={close}
				>
					Watch on YouTube
				</a>
			</li>
			{#if downloaded}
				<li>
					<a
						href="/api/media/{videoId}.mp4?download={encodeURIComponent(downloadFilename)}"
						onclick={close}
					>
						Download mp4
					</a>
				</li>
				<StreamLinkMenuItems {videoId} {onopenwith} />
				{#if !playing}
					<ConvertMenuItem {videoId} />
				{/if}
				<li class="mt-1 border-t border-base-300 pt-1">
					<button class="text-error" onclick={deleteLocal}>Delete local file</button>
				</li>
			{/if}
		{/if}
	</ul>
</details>
