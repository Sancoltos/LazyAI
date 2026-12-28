<script lang="ts">
  import { bridge, type ChatSummary } from './api'
  import { groupByDate } from './dates'

  let {
    chats,
    currentId,
    busyId,
    onOpen,
    onNew,
    onMemory,
    memoryOpen,
    onChanged,
    onDeleted,
  }: {
    chats: ChatSummary[]
    currentId: number | null
    busyId: number | null
    onOpen: (id: number) => void
    onNew: () => void
    onMemory: () => void
    memoryOpen: boolean
    onChanged: () => Promise<void>
    /** Null means every chat. */
    onDeleted: (id: number | null) => void
  } = $props()

  let renaming = $state<number | null>(null)
  let title = $state('')
  /** The chat waiting for a second click, or 'all'. */
  let confirming = $state<number | 'all' | null>(null)
  const groups = $derived(groupByDate(chats))

  function startRename(chat: ChatSummary) {
    renaming = chat.id
    title = chat.title
  }

  async function finishRename() {
    const id = renaming
    renaming = null
    if (id === null || !title.trim()) return
    await bridge().renameChat(id, title)
    await onChanged()
  }

  function onRenameKey(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Enter') void finishRename()
    else if (e.key === 'Escape') renaming = null
  }

  async function remove(id: number) {
    confirming = null
    await bridge().deleteChat(id)
    onDeleted(id)
    await onChanged()
  }

  async function removeAll() {
    confirming = null
    await bridge().deleteAllChats()
    onDeleted(null)
    await onChanged()
  }

  const select = (el: HTMLInputElement) => {
    el.focus()
    el.select()
  }
</script>

<nav aria-label="Chats">
  <button class="plain new" onclick={onNew}>New chat</button>

  <div class="list">
    {#each groups as group (group.label)}
      <h2>{group.label}</h2>
      <ul>
        {#each group.chats as chat (chat.id)}
          <li class={{ current: chat.id === currentId }}>
            {#if renaming === chat.id}
              <input {@attach select} bind:value={title} onkeydown={onRenameKey} onblur={finishRename} maxlength="200" aria-label="Chat name" />
            {:else if confirming === chat.id}
              <span class="ask">Delete this chat?</span>
              <button class="danger" onclick={() => remove(chat.id)}>Delete</button>
              <button onclick={() => (confirming = null)}>Keep</button>
            {:else}
              <button class="open" onclick={() => onOpen(chat.id)} title={chat.title} aria-current={chat.id === currentId}>
                {#if chat.id === busyId}<span class="dot loading"></span>{/if}
                <span class="name">{chat.title}</span>
              </button>
              <span class="actions">
                <button onclick={() => startRename(chat)}>Rename</button>
                <button onclick={() => (confirming = chat.id)}>Delete</button>
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty">Your chats will appear here, encrypted on this computer.</p>
    {/each}
  </div>

  <div class="all">
    {#if confirming === 'all'}
      <span class="ask">Delete every chat?</span>
      <button class="danger" onclick={removeAll}>Delete all</button>
      <button onclick={() => (confirming = null)}>Keep</button>
    {:else}
      <button class="memory-link" onclick={onMemory} aria-current={memoryOpen}>Memory</button>
      {#if chats.length}<button onclick={() => (confirming = 'all')}>Delete all chats</button>{/if}
    {/if}
  </div>
</nav>
