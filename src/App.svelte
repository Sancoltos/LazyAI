<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { pickModel, watchStatus, type EngineStatus } from './lib/api'
  import { Chat } from './lib/chat.svelte'

  let engine = $state<EngineStatus>({ state: 'none' })
  let draft = $state('')
  let think = $state(false)
  let picking = $state(false)
  let scroller: HTMLElement
  let input = $state<HTMLTextAreaElement>()
  // Follow new text unless the reader has scrolled up.
  let follow = true

  const chat = new Chat(() => tick().then(toBottom))
  const ready = $derived(engine.state === 'ready')
  const modelName = $derived(engine.state === 'none' ? '' : engine.model.replace(/\.gguf$/i, ''))

  onMount(() => void watchStatus((s) => (engine = s)))

  $effect(() => {
    if (ready) input?.focus()
  })

  function toBottom() {
    if (follow) scroller.scrollTop = scroller.scrollHeight
  }

  function onScroll() {
    follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60
  }

  async function pick() {
    picking = true
    try {
      await pickModel()
    } finally {
      picking = false
    }
  }

  function send() {
    const text = draft.trim()
    if (!text || !ready || chat.busy) return
    draft = ''
    follow = true
    void chat.send(text, think)
    void tick().then(toBottom)
  }

  function newChat() {
    chat.clear()
    input?.focus()
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      send()
    }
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

<svelte:window onkeydown={(e) => e.key === 'Escape' && chat.stop()} />

<header>
  <button class="quiet" onclick={pick} disabled={picking} title="Choose a different model">
    <span class="dot {engine.state}"></span>
    <span class="name">{modelName || 'No model'}</span>
  </button>
  <button class="quiet" onclick={newChat} disabled={!chat.messages.length}>New chat</button>
</header>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<main bind:this={scroller} onscroll={onScroll} onclick={onClick}>
  <div class="column">
    {#if !chat.messages.length}
      <section class="welcome">
        {#if engine.state === 'none'}
          <h1>Private by design</h1>
          <p>Everything you type stays on this computer. Choose a GGUF model file to start.</p>
          <button class="primary" onclick={pick} disabled={picking}>Choose model file</button>
        {:else if engine.state === 'loading'}
          <h1>Getting your model ready</h1>
          <p>The first time can take up to a minute. After that it’s much quicker.</p>
        {:else if engine.state === 'ready'}
          <h1>What’s on your mind?</h1>
        {/if}
      </section>
    {/if}

    {#each chat.messages as message, i (i)}
      {#if message.role === 'user'}
        <div class="user">{message.content}</div>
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
          {#if message.error}<p class="error" role="alert">{message.error}</p>{/if}
          {#if message.note}<p class="note">{message.note}</p>{/if}
        </article>
      {/if}
    {/each}

    {#if engine.state === 'failed'}
      <div class="problem" role="alert">
        <p>{engine.message}</p>
        <button class="primary" onclick={pick} disabled={picking}>Choose model file</button>
      </div>
    {/if}
  </div>
</main>

<footer>
  <form class="composer" onsubmit={(e) => (e.preventDefault(), send())}>
    <textarea
      bind:this={input}
      bind:value={draft}
      onkeydown={onKey}
      rows="1"
      aria-label="Message"
      placeholder={ready ? 'Message' : engine.state === 'loading' ? 'Loading model…' : 'Choose a model to start'}
      disabled={!ready}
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
</footer>
