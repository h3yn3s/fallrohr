<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import type { Channel } from '$lib/channel-types';
	import { updateChannel } from '$lib/channels';
	import Modal from '$lib/components/Modal.svelte';
	import { dismissable } from '$lib/dismissable';
	import { formatBytes } from '$lib/format';

	interface Props {
		channel: Channel;
		/** Runs after removing the channel, instead of reloading the page's data */
		onremoved?: () => void;
	}

	let { channel, onremoved }: Props = $props();

	let open = $state(false);
	let modal = $state<Modal>();
	let content = $state<{ videos: number; bytes: number } | null>(null);
	let removing = $state(false);
	let error = $state('');

	const api = $derived(`/api/channels/${encodeURIComponent(channel.channelId)}`);

	function setSubscribed(subscribed: boolean) {
		open = false;
		void updateChannel(channel.channelId, { subscribed });
	}

	async function askRemove() {
		open = false;
		content = null;
		error = '';
		modal?.open();
		try {
			const res = await fetch(api);
			if (!res.ok) throw new Error();
			content = await res.json();
		} catch {
			error = 'Could not check what would be deleted.';
		}
	}

	async function remove() {
		removing = true;
		error = '';
		try {
			const res = await fetch(api, { method: 'DELETE' });
			if (!res.ok) throw new Error();
			modal?.close();
			if (onremoved) onremoved();
			else await invalidateAll();
		} catch {
			error = 'The channel could not be removed.';
		} finally {
			removing = false;
		}
	}
</script>

<details class="dropdown dropdown-end" bind:open {@attach dismissable}>
	<summary class="btn btn-circle btn-ghost btn-sm" aria-label="Menu for {channel.channelName}">
		<svg class="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
			<circle cx="12" cy="5" r="1.5" />
			<circle cx="12" cy="12" r="1.5" />
			<circle cx="12" cy="19" r="1.5" />
		</svg>
	</summary>
	<ul class="dropdown-content menu z-30 w-60 rounded-box border bg-base-100 p-1 shadow-lg">
		{#if channel.feedUrl}
			<li>
				<a
					href="https://www.youtube.com/channel/{channel.channelId}"
					target="_blank"
					rel="noopener noreferrer"
					onclick={() => (open = false)}
				>
					Open on YouTube
				</a>
			</li>
			<li>
				{#if channel.subscribedAt}
					<button onclick={() => setSubscribed(false)}>Unsubscribe, keep videos</button>
				{:else}
					<button onclick={() => setSubscribed(true)}>Subscribe</button>
				{/if}
			</li>
		{/if}
		<li class={channel.feedUrl ? 'mt-1 border-t border-base-300 pt-1' : ''}>
			<button class="text-error" onclick={askRemove}>Remove channel and videos…</button>
		</li>
	</ul>
</details>

<Modal bind:this={modal} boxClass="flex max-w-md flex-col gap-4">
	<h3 class="text-lg font-bold">Remove {channel.channelName}?</h3>
	{#if content}
		<p class="text-sm">
			{#if content.videos > 0}
				This deletes {content.videos}
				{content.videos === 1 ? 'video' : 'videos'} ({formatBytes(content.bytes)}) and the channel's
				watch history.
			{:else}
				The channel has no downloaded videos. Its watch history is deleted.
			{/if}
			This can't be undone.
		</p>
	{:else if !error}
		<span class="loading loading-sm loading-dots"></span>
	{/if}
	{#if error}
		<div role="alert" class="alert alert-error">{error}</div>
	{/if}
	<div class="flex justify-end gap-2">
		<button class="btn btn-ghost btn-sm" onclick={() => modal?.close()}>Cancel</button>
		<button class="btn btn-sm btn-error" disabled={!content || removing} onclick={remove}>
			Remove
		</button>
	</div>
</Modal>
