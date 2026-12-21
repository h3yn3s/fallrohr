<script lang="ts">
	import { formatBytes } from '$lib/format';
	import { jobs } from '$lib/jobs.svelte';
	import type { ActivityEntry, ActivityPage, ActivityType } from '$lib/job-types';

	const typeLabels: Record<ActivityType, string> = {
		download: 'Download',
		conversion: 'Conversion',
		cleanup: 'Removed',
		feeds: 'Channel check',
		system: 'System'
	};

	const PAGE_SIZE = 50;
	let type = $state<ActivityType | ''>('');
	let routine = $state(false);
	let data = $state<ActivityPage | null>(null);
	let failed = $state(false);
	// Guards against an older, slower response overwriting a newer one
	let requestId = 0;

	async function load(before?: string) {
		const id = ++requestId;
		const params = new URLSearchParams();
		if (type) params.set('type', type);
		if (routine) params.set('routine', '1');
		if (before) params.set('before', before);
		// A refresh keeps the pages that are already open
		const open = data?.entries.length ?? 0;
		params.set('limit', String(before ? PAGE_SIZE : Math.max(PAGE_SIZE, Math.min(open, 200))));
		try {
			const res = await fetch(`/api/activity?${params}`);
			if (!res.ok) throw new Error();
			const page: ActivityPage = await res.json();
			if (id !== requestId) return;
			data = before && data ? { ...page, entries: [...data.entries, ...page.entries] } : page;
			failed = false;
		} catch {
			if (id === requestId) failed = true;
		}
	}

	// Several entries often arrive at once (e.g. a cleanup), so wait a moment
	$effect(() => {
		void [jobs.activityVersion, type, routine];
		const timer = setTimeout(() => void load(), 150);
		return () => clearTimeout(timer);
	});

	const days = $derived.by(() => {
		const groups: { day: string; entries: ActivityEntry[] }[] = [];
		for (const e of data?.entries ?? []) {
			const day = new Date(e.endedAt ?? e.at).toLocaleDateString([], {
				weekday: 'long',
				day: 'numeric',
				month: 'long'
			});
			if (groups.at(-1)?.day !== day) groups.push({ day, entries: [] });
			groups.at(-1)!.entries.push(e);
		}
		return groups;
	});

	const clock = (iso: string) =>
		new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	// Facts may hold ISO timestamps, shown in the browser's time zone
	const factValue = (value: string) =>
		/^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value).toLocaleString() : value;
</script>

{#if data}
	{@const s = data.summary}
	<p class="text-sm">
		<span class="font-semibold">Last 24 hours:</span>
		{s.downloaded} downloaded, {s.converted} converted, {s.removed} removed,
		<span class:text-error={s.failed > 0}>{s.failed} failed</span>. Disk use {s.diskDelta < 0
			? 'down'
			: 'up'}
		{formatBytes(Math.abs(s.diskDelta))}.
	</p>
{/if}

<div class="flex flex-wrap items-center gap-4">
	<select class="select w-44 select-sm" aria-label="Show" bind:value={type}>
		<option value="">Everything</option>
		<option value="download">Downloads</option>
		<option value="conversion">Conversions</option>
		<option value="cleanup">Removed videos</option>
		<option value="feeds">Channel checks</option>
		<option value="system">System</option>
	</select>
	<label class="flex cursor-pointer items-center gap-2 text-sm">
		<input type="checkbox" class="checkbox checkbox-sm" bind:checked={routine} />
		Include checks that found nothing to do
	</label>
</div>

{#if failed}
	<div role="alert" class="alert alert-error">The history could not be loaded.</div>
{:else if !data}
	<span class="loading mx-auto loading-spinner"></span>
{:else if data.entries.length === 0}
	<p class="py-4 text-center text-sm text-base-content/60">Nothing recorded yet.</p>
{/if}

{#each days as group (group.day)}
	<section class="flex flex-col gap-1">
		<h4 class="text-sm font-semibold">{group.day}</h4>
		{#each group.entries as e (e.id)}
			<details class="collapse-arrow collapse bg-base-200">
				<summary class="collapse-title min-h-0 py-2 pl-3">
					<div class="flex items-baseline gap-2 text-xs text-base-content/60">
						<span>{clock(e.endedAt ?? e.at)}</span>
						<span>{typeLabels[e.type]}</span>
						{#if e.status === 'failed'}
							<span class="badge badge-xs badge-error">Failed</span>
						{:else if e.status === 'cancelled'}
							<span class="badge badge-ghost badge-xs">Cancelled</span>
						{:else if e.status === 'interrupted'}
							<span class="badge badge-xs badge-warning">Interrupted</span>
						{/if}
					</div>
					<div class="truncate text-sm font-medium">{e.title}</div>
					{#if e.summary}
						<div class="line-clamp-2 text-xs text-base-content/70">{e.summary}</div>
					{/if}
				</summary>
				<div class="collapse-content flex flex-col gap-2 text-xs">
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
						{#if e.source}
							<dt class="text-base-content/60">Triggered by</dt>
							<dd>{e.source}</dd>
						{/if}
						<dt class="text-base-content/60">Started</dt>
						<dd>{new Date(e.at).toLocaleString()}</dd>
						{#each e.facts ?? [] as [label, value], i (i)}
							<dt class="text-base-content/60">{label}</dt>
							<dd class="break-words">{factValue(value)}</dd>
						{/each}
					</dl>
					{#if e.log?.length}
						<pre
							class="max-h-40 overflow-auto rounded bg-base-100 p-2 break-all whitespace-pre-wrap">{e.log.join(
								'\n'
							)}</pre>
					{/if}
				</div>
			</details>
		{/each}
	</section>
{/each}

{#if data?.hasMore}
	<button class="btn btn-sm" onclick={() => load(data?.entries.at(-1)?.id)}>Show older</button>
{/if}
