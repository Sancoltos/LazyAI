<script lang="ts">
  import { onMount } from 'svelte'
  import { bridge, type MemoryState } from './api'

  /** `learned` changes when facts are picked up, which is when to look again. */
  let { learned }: { learned: unknown } = $props()

  let memory = $state<MemoryState>()
  let fresh = $state('')
  let editing = $state<number | null>(null)
  let wording = $state('')
  let confirming = $state(false)

  const refresh = async () => (memory = await bridge().memory())

  onMount(() => void refresh())
  $effect(() => {
    if (learned) void refresh()
  })

  async function toggle() {
    await bridge().setMemoryEnabled(!memory!.enabled)
    await refresh()
  }

  async function add() {
    const text = fresh.trim()
    if (!text) return
    fresh = ''
    await bridge().addMemory(text)
    await refresh()
  }

  async function finishEdit() {
    const id = editing
    editing = null
    const before = memory?.list.find((m) => m.id === id)?.text
    if (id === null || !wording.trim() || wording.trim() === before) return
    await bridge().editMemory(id, wording)
    await refresh()
  }

  function onEditKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    e.stopPropagation()
    if (e.key === 'Escape') editing = null
    else if (!e.isComposing) void finishEdit()
  }

  async function remove(id: number) {
    await bridge().deleteMemory(id)
    await refresh()
  }

  async function removeAll() {
    confirming = false
    await bridge().deleteAllMemories()
    await refresh()
  }
</script>

<section class="panel memory">
  <h1>Memory</h1>
  <p class="lead">
    Your model picks out lasting facts from what you type, such as your name or what you do, and uses them in later chats
    when they’re relevant. They’re encrypted and never leave this computer.
  </p>

  {#if memory}
    <button class="switch" role="switch" aria-checked={memory.enabled} onclick={toggle}>
      <span class="track"></span>
      {memory.enabled ? 'Memory is on' : 'Memory is off. Nothing is learned or used.'}
    </button>

    <form onsubmit={(e) => (e.preventDefault(), add())}>
      <input bind:value={fresh} maxlength="300" aria-label="Something to remember" placeholder="Add something, such as “I’m vegetarian”" />
      <button class="plain" disabled={!fresh.trim()}>Add</button>
    </form>

    {#if memory.list.length}
      <ul class="linked">
        {#each memory.list as { id, text } (id)}
          <li>
            {#if editing === id}
              <!-- svelte-ignore a11y_autofocus -->
              <input autofocus bind:value={wording} onkeydown={onEditKey} onblur={finishEdit} maxlength="300" aria-label="Edit this fact" />
            {:else}
              <div>{text}</div>
              <button class="quiet" onclick={() => ((editing = id), (wording = text))}>Edit</button>
              <button class="quiet" onclick={() => remove(id)}>Delete</button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if confirming}
        <span>Forget everything?</span>
        <button class="plain" onclick={removeAll}>Forget</button>
        <button class="quiet" onclick={() => (confirming = false)}>Keep</button>
      {:else}
        <button class="quiet" onclick={() => (confirming = true)}>Forget everything</button>
      {/if}
      <p class="meta">Deleting a chat doesn’t delete what was learned from it, and deleting a fact doesn’t change your chats.</p>
    {:else}
      <p class="meta">Nothing remembered yet.</p>
    {/if}
  {/if}
</section>
