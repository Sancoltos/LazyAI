<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { bridge, watchStatus, type ChatSummary, type EngineStatus, type Learned, type StorageStatus } from './lib/api'
  import { Chat } from './lib/chat.svelte'
  import ChatList from './lib/ChatList.svelte'
  import Memory from './lib/Memory.svelte'
  import Models from './lib/Models.svelte'

  type View = 'chat' | 'models' | 'memory'

  let engine = $state<EngineStatus>()
  let chosen = $state<View>('chat')
  let draft = $state('')
  let think = $state(false)
  let scroller: HTMLElement
  let input = $state<HTMLTextAreaElement>()
  // Follow new text unless the reader has scrolled up.
  let follow = true

  let chats = $state<ChatSummary[]>([])
  let storage = $state<StorageStatus>()
  let sidebar = $state(innerWidth >= 760)
  let chat = $state.raw(blank())
  /** The chat being answered, which carries on when another one is opened. */
  let running = $state.raw<Chat>()
  const ready = $derived(engine?.state === 'ready')
  const modelName = $derived(engine && engine.state !== 'none' ? engine.model.replace(/\.gguf$/i, '') : '')
  const firstRun = $derived(engine?.state === 'none' && !chat.messages.length)
  const view = $derived(chosen === 'chat' && firstRun ? 'models' : chosen)
  /** The latest facts picked up, shown under the chat they came from until the next message. */
  let learned = $state.raw<Learned>()

  onMount(() => {
    void watchStatus((s) => (engine = s))
    void bridge().storageStatus().then((s) => (storage = s))
    void refresh()
    bridge().onLearned((l) => {
      learned = l
      if (l.chatId === chat.id) void tick().then(toBottom)
    })
  })

  function blank() {
    return new Chat((drawn) => drawn === chat && tick().then(toBottom), refresh)
  }

  async function refresh() {
    chats = await bridge().chats()
  }

  async function openChat(id: number) {
    if (innerWidth < 760) sidebar = false
    if (id !== chat.id) {
      if (running?.busy && running.id === id) chat = running
      else {
        const opened = blank()
        opened.show(id, await bridge().openChat(id))
        chat = opened
      }
    }
    await show('chat')
  }

  function onDeleted(id: number | null) {
    if (id === null || id === chat.id) chat = blank()
  }

  async function startFresh() {
    await bridge().resetStorage()
    storage = await bridge().storageStatus()
    await refresh()
  }

  $effect(() => {
    if (ready && view === 'chat') input?.focus()
  })

  function toBottom() {
    if (follow) scroller.scrollTop = scroller.scrollHeight
  }

  function onScroll() {
    follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60
  }

  async function show(next: View) {
    chosen = next
    follow = next === 'chat'
    await tick()
    if (follow) toBottom()
    else scroller.scrollTop = 0
  }

  function send() {
    const text = draft.trim()
    if (!text || !ready || chat.busy) return
    draft = ''
    learned = undefined
    follow = true
    running = chat
    void chat.send(text, think)
    void tick().then(toBottom)
  }

  function newChat() {
    if (innerWidth < 760) sidebar = false
    if (chat.messages.length) chat = blank()
    void show('chat')
    input?.focus()
  }

  function openMemory() {
    if (innerWidth < 760) sidebar = false
    void show('memory')
  }

  function retry() {
    running = chat
    void chat.retry(think)
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      send()
    }
  }

  function onEscape() {
    if (chosen !== 'chat') void show('chat')
    else chat.stop()
  }

  async function onClick(e: MouseEvent) {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button.copy')
    if (!button) return
    const code = button.closest('.code')?.querySelector('code')?.textContent ?? ''
    await navigator.clipboard.writeText(code)
    button.textContent = 'Copied'
    setTimeout(() => (button.textContent = 'Copy'), 1500)
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onEscape()} />

<div class="app">
{#if sidebar}
  <aside>
    <ChatList
      {chats}
      currentId={view === 'chat' ? chat.id : null}
      busyId={running?.busy ? running.id : null}
      onOpen={openChat}
      onNew={newChat}
      onMemory={openMemory}
      memoryOpen={view === 'memory'}
      onChanged={refresh}
      {onDeleted}
    />
  </aside>
{/if}
<div class="page">
<header>
  <button class="quiet" onclick={() => (sidebar = !sidebar)} aria-expanded={sidebar}>{sidebar ? 'Hide chats' : 'Chats'}</button>
  <button class="quiet" onclick={() => show(view === 'models' ? 'chat' : 'models')} disabled={firstRun && view === 'models'} aria-expanded={view === 'models'} title="Models">
    <span class="dot {engine?.state}"></span>
    <span class="name">{modelName || 'No model'}</span>
  </button>
  {#if chosen !== 'chat' && !(firstRun && view === 'models')}
    <button class="quiet" onclick={() => show('chat')}>Back to chat</button>
  {:else if !sidebar}
    <button class="quiet" onclick={newChat} disabled={!chat.messages.length}>New chat</button>
  {/if}
</header>

{#if storage?.problem}
  <div class="banner" role="alert">
    <span>{storage.problem}</span>
    {#if storage.canReset}
      <button class="plain" onclick={startFresh} title="Your locked chats are kept in a separate file, not deleted.">Start a new list</button>
    {/if}
  </div>
{/if}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<main bind:this={scroller} onscroll={onScroll} onclick={onClick}>
  <div class="column">
    {#if view === 'models'}
      <Models {firstRun} onUse={() => show('chat')} />
    {:else if view === 'memory'}
      <Memory {learned} />
    {:else}
      {#if !chat.messages.length}
        <section class="welcome">
          {#if engine?.state === 'loading'}
            <h1>Getting your model ready</h1>
            <p>The first time can take up to a minute. After that it’s much quicker.</p>
          {:else if ready}
            <h1>What’s on your mind?</h1>
          {/if}
        </section>
      {/if}

      {#each chat.messages as message, i (i)}
        {#if message.role === 'user'}
          <div class="user">{message.content}</div>
          {#if message.memories.length}
            <details class="used">
              <summary>From memory</summary>
              <ul>{#each message.memories as fact, n (n)}<li>{fact}</li>{/each}</ul>
            </details>
          {/if}
        {:else}
          <article class="reply" aria-busy={message.active}>
            {#if message.thinking}
              <details>
                <summary>{message.active && !message.blocks.length ? 'Thinking…' : 'Thoughts'}</summary>
                <div class="thoughts">{message.thinking}</div>
              </details>
            {/if}
            {#each message.blocks as html, n (n)}
              <div class="block">{@html html}</div>
            {/each}
            {#if message.active && !message.blocks.length && !message.thinking}
              <div class="waiting" role="status" aria-label="Waiting for the model"></div>
            {/if}
            {#if message.error}
              <p class="error" role="alert">
                {message.error}
                {#if i === chat.messages.length - 1}
                  <button class="plain" onclick={retry} disabled={!ready}>Try again</button>
                {/if}
              </p>
            {/if}
            {#if message.note}<p class="note">{message.note}</p>{/if}
          </article>
        {/if}
      {/each}

      {#if learned && learned.chatId === chat.id}
        <p class="note learned" role="status">
          Remembered: {learned.texts.join(' ')}
          <button onclick={openMemory}>Change</button>
        </p>
      {/if}

      {#if engine?.state === 'loading' && engine.recovering}
        <p class="note" role="status">The engine stopped unexpectedly. Restarting it…</p>
      {:else if engine?.state === 'failed'}
        <div class="problem" role="alert">
          <p>{engine.message}</p>
          <button class="primary" onclick={() => show('models')}>Choose a model</button>
          <button class="plain" onclick={() => bridge().reloadModel()}>Try again</button>
        </div>
      {:else if engine?.state === 'none'}
        <div class="problem">
          <p>No model is loaded.</p>
          <button class="primary" onclick={() => show('models')}>Choose a model</button>
        </div>
      {/if}
    {/if}
  </div>
</main>

{#if view === 'chat'}
  <footer>
    <form class="composer" onsubmit={(e) => (e.preventDefault(), send())}>
      <textarea
        bind:this={input}
        bind:value={draft}
        onkeydown={onKey}
        rows="1"
        aria-label="Message"
        placeholder={ready ? 'Message' : engine?.state === 'loading' ? 'Loading model…' : 'Choose a model to start'}
        disabled={!ready && !draft}
      ></textarea>
      <button
        type="button"
        class="toggle"
        aria-pressed={think}
        onclick={() => (think = !think)}
        title="Let the model reason first. Slower, often better on hard questions. Not all models support it."
      >
        Think
      </button>
      {#if chat.busy}
        <button type="button" class="primary" onclick={() => chat.stop()}>Stop</button>
      {:else}
        <button type="submit" class="primary" disabled={!ready || !draft.trim()}>Send</button>
      {/if}
    </form>
    <p class="notice">Replies come from the model you chose and may be wrong or inappropriate.</p>
  </footer>
{/if}
</div>
</div>
