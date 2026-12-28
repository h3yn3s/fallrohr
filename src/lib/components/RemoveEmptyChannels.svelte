<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { isEmptyChannel, type ChannelSummary } from '$lib/channel-types';
	import Modal from '$lib/components/Modal.svelte';

	let { channels }: { channels: ChannelSummary[] } = $props();

	const empty = $derived(channels.filter(isEmptyChannel));

	let modal = $state<Modal>();
	// Fixed when the dialog opens, so that only channels shown there are removed
	let listed = $state<ChannelSummary[]>([]);
	let selected = $state<string[]>([]);
	let removing = $state(false);
	let error = $state('');

	function ask() {
		listed = empty;
		selected = empty.map((c) => c.channelId);
		error = '';
		modal?.open();
	}

	async function remove() {
		removing = true;
		error = '';
		try {
			const res = await fetch('/api/channels', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ channelIds: selected })
			});
			if (!res.ok) throw new Error();
			modal?.close();
			await invalidateAll();
		} catch {
			error = 'The channels could not be removed.';
		} finally {
			removing = false;
		}
	}
</script>

{#if empty.length > 0}
	<button class="btn btn-ghost btn-xs" onclick={ask}>Remove empty ({empty.length})</button>
{/if}

<Modal bind:this={modal} boxClass="flex max-w-md flex-col gap-4">
	<h3 class="text-lg font-bold">Remove empty channels</h3>
	<p class="text-sm">
		You are not subscribed to them and they have no downloaded videos. Your watch history stays. A
		channel comes back when you download one of its videos.
	</p>
	<div class="flex flex-col gap-2 rounded-box bg-base-200 p-3 text-sm">
		<label class="flex cursor-pointer items-center gap-3 border-b border-base-300 pb-2">
			<input
				type="checkbox"
				class="checkbox checkbox-sm"
				checked={selected.length === listed.length}
				indeterminate={selected.length > 0 && selected.length < listed.length}
				onchange={(e) => (selected = e.currentTarget.checked ? listed.map((c) => c.channelId) : [])}
			/>
			All
		</label>
		<ul class="flex max-h-60 flex-col gap-2 overflow-auto">
			{#each listed as ch (ch.channelId)}
				<li>
					<label class="flex cursor-pointer items-center gap-3">
						<input
							type="checkbox"
							class="checkbox checkbox-sm"
							value={ch.channelId}
							bind:group={selected}
						/>
						<span class="truncate">{ch.channelName}</span>
					</label>
				</li>
			{/each}
		</ul>
	</div>
	{#if error}
		<div role="alert" class="alert alert-error">{error}</div>
	{/if}
	<div class="flex justify-end gap-2">
		<button class="btn btn-ghost btn-sm" onclick={() => modal?.close()}>Cancel</button>
		<button
			class="btn btn-sm btn-error"
			disabled={removing || selected.length === 0}
			onclick={remove}>Remove {selected.length}</button
		>
	</div>
</Modal>
