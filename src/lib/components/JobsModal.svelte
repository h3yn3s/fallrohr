<script lang="ts">
	import Modal from '$lib/components/Modal.svelte';
	import JobsNow from '$lib/components/JobsNow.svelte';
	import JobsHistory from '$lib/components/JobsHistory.svelte';

	let modal = $state<Modal>();
	let isOpen = $state(false);
	let tab = $state<'now' | 'history'>('now');

	export function open() {
		isOpen = true;
		modal?.open();
	}
</script>

<Modal
	bind:this={modal}
	boxClass="flex max-h-[85vh] max-w-2xl flex-col gap-4"
	onclose={() => (isOpen = false)}
>
	<div class="flex items-center justify-between">
		<h3 class="text-lg font-bold">Jobs</h3>
		<button class="btn btn-ghost btn-sm" onclick={() => modal?.close()}>Close</button>
	</div>
	<div role="tablist" class="tabs-border tabs">
		<button
			role="tab"
			class="tab"
			class:tab-active={tab === 'now'}
			aria-selected={tab === 'now'}
			onclick={() => (tab = 'now')}>Now</button
		>
		<button
			role="tab"
			class="tab"
			class:tab-active={tab === 'history'}
			aria-selected={tab === 'history'}
			onclick={() => (tab = 'history')}>History</button
		>
	</div>

	{#if isOpen}
		{#if tab === 'now'}
			<JobsNow />
		{:else}
			<JobsHistory />
		{/if}
	{/if}
</Modal>
