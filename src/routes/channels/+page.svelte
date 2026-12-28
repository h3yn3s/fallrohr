<script lang="ts">
	import { fade, slide } from 'svelte/transition';
	import { invalidateAll } from '$app/navigation';
	import type { ChannelSummary } from '$lib/channel-types';
	import { updateChannel } from '$lib/channels';
	import ChannelMenu from '$lib/components/ChannelMenu.svelte';
	import ChannelStatus from '$lib/components/ChannelStatus.svelte';
	import RemoveEmptyChannels from '$lib/components/RemoveEmptyChannels.svelte';
	import { jobs } from '$lib/jobs.svelte';

	let { data } = $props();

	// Kept while the data reloads, so that the list doesn't flash on every change
	let channels = $state<ChannelSummary[] | null>(null);
	$effect(() => {
		data.channels.then((c) => (channels = c));
	});

	let input = $state('');
	let subscribing = $state(false);
	let error = $state('');
	let checking = $state(false);

	const isUrl = $derived(
		/^(https?:\/\/|(www\.|m\.)?youtube\.com\/|youtu\.be\/)/i.test(input.trim())
	);
	const filtered = $derived.by(() => {
		const needle = input.trim().toLowerCase();
		if (!channels || !needle || isUrl) return channels ?? [];
		return channels.filter((c) => c.channelName.toLowerCase().includes(needle));
	});

	const clock = (iso: string) =>
		new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	function channelColor(id: string) {
		let hash = 0;
		for (let i = 0; i < id.length; i++) {
			hash = (hash * 31 + id.charCodeAt(i)) | 0;
		}
		const hue = (hash >>> 0) % 360;
		return `hsl(${hue} 55% 45%)`;
	}

	function details(ch: ChannelSummary) {
		const parts = [`${ch.downloadedCount} downloaded`];
		if (ch.totalCount > ch.downloadedCount) parts.push(`${ch.totalCount} total`);
		if (!ch.feedUrl) parts.push('no feed');
		else if (!ch.subscribedAt) parts.push('added manually');
		else if (ch.lastError) parts.push('feed check failed');
		return parts.join(' · ');
	}

	async function subscribeToUrl() {
		if (!isUrl || subscribing) return;
		subscribing = true;
		error = '';
		const url = input.trim();
		try {
			const res = await fetch('/api/channels', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ url: /^https?:/i.test(url) ? url : `https://${url}` })
			});
			if (res.ok) {
				input = '';
				await invalidateAll();
			} else {
				error = (await res.json()).error ?? 'Failed to subscribe';
			}
		} catch {
			error = 'Request failed';
		} finally {
			subscribing = false;
		}
	}

	async function checkNow() {
		checking = true;
		try {
			await fetch('/api/feeds/check', { method: 'POST' });
			await invalidateAll();
		} finally {
			checking = false;
		}
	}
</script>

<div class="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-8 sm:px-8">
	<h1 class="text-2xl font-bold">Channels</h1>

	<div class="flex gap-2">
		<input
			type="text"
			placeholder="Search, or paste a channel URL to subscribe"
			aria-label="Search, or paste a channel URL to subscribe"
			class="input grow"
			bind:value={input}
			oninput={() => (error = '')}
			onkeydown={(e) => e.key === 'Enter' && subscribeToUrl()}
			disabled={subscribing}
		/>
		{#if isUrl}
			<button class="btn btn-primary" onclick={subscribeToUrl} disabled={subscribing}>
				{#if subscribing}
					<span class="loading loading-sm loading-spinner"></span>
				{/if}
				Subscribe
			</button>
		{/if}
	</div>

	{#if error}
		<div role="alert" class="alert alert-error">{error}</div>
	{/if}

	{#if jobs.feeds}
		{@const running = checking || jobs.feeds.running}
		<div class="flex items-center justify-between gap-3 text-xs text-base-content/60">
			<span>
				{#if running}
					Looking for new videos now
				{:else if jobs.youtube}
					Checks are on hold while YouTube is blocking requests
				{:else}
					{[
						jobs.feeds.lastRunAt && `Last check ${clock(jobs.feeds.lastRunAt)}`,
						jobs.feeds.nextRunAt && `next ${clock(jobs.feeds.nextRunAt)}`
					]
						.filter(Boolean)
						.join(', ')}
				{/if}
			</span>
			<div class="flex shrink-0 text-base-content/80">
				{#if channels}<RemoveEmptyChannels {channels} />{/if}
				<button class="btn btn-ghost btn-xs" onclick={checkNow} disabled={running}>Check now</button
				>
			</div>
		</div>
	{/if}

	{#if !channels}
		<div class="flex justify-center py-12">
			<span class="loading loading-md loading-dots"></span>
		</div>
	{:else}
		<div class="flex flex-col gap-2">
			{#each filtered as ch (ch.channelId)}
				<div
					class="relative flex items-center gap-3 rounded-lg bg-base-200 px-4 py-3 transition hover:bg-base-300"
					transition:slide={{ duration: 250 }}
				>
					<div
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg text-white"
						style="background-color: {channelColor(ch.channelId)}"
						aria-hidden="true"
					>
						{ch.channelName.charAt(0).toUpperCase()}
					</div>
					<div class="flex min-w-0 flex-1 flex-col">
						<div class="flex items-center gap-1">
							<!-- Covers the whole row. The controls come later, so they stay on top -->
							<a
								href="/channels/{encodeURIComponent(ch.channelId)}"
								class="truncate font-medium"
								data-row-link
							>
								<span class="absolute inset-0" aria-hidden="true"></span>
								{ch.channelName}
							</a>
							<ChannelStatus channel={ch} />
						</div>
						<span class="truncate text-xs text-base-content/50">{details(ch)}</span>
					</div>
					<div class="relative flex shrink-0 items-center gap-2">
						{#if ch.subscribedAt}
							<label class="flex cursor-pointer items-center gap-2 text-xs">
								<span class="hidden sm:inline" aria-hidden="true">Auto-download</span>
								<input
									type="checkbox"
									class="toggle toggle-primary toggle-sm"
									aria-label="Download new videos of {ch.channelName} automatically"
									checked={ch.autoDownload ?? false}
									onchange={(e) =>
										updateChannel(ch.channelId, { autoDownload: e.currentTarget.checked })}
								/>
							</label>
						{:else if ch.feedUrl}
							<button
								class="btn btn-ghost btn-sm"
								onclick={() => updateChannel(ch.channelId, { subscribed: true })}
							>
								Subscribe
							</button>
						{/if}
						<ChannelMenu channel={ch} />
					</div>
				</div>
			{/each}
			{#if filtered.length === 0}
				<p
					class="py-12 text-center text-base-content/50"
					transition:fade={{ duration: 50, delay: 250 }}
				>
					{channels.length === 0 ? 'No channels yet.' : 'No channels match your search.'}
				</p>
			{/if}
		</div>
	{/if}
</div>
