<script lang="ts">
  import { onMount } from 'svelte'
  import { bridge, type LinkedModel, type Suggestion, type Suggestions } from './api'

  let { firstRun, onUse }: { firstRun: boolean; onUse: () => void } = $props()

  let linked = $state<LinkedModel[]>([])
  let found = $state<Suggestions>()
  let opened = $state('')
  let problem = $state('')
  let picking = $state(false)

  const LABELS = { best: 'Best fit', smaller: 'Smaller and faster', larger: 'Larger and smarter' }
  const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`
  const gib = (mib: number) => `${Math.round(mib / 1024)} GB`
  const hasFile = (s: Suggestion) => linked.some((m) => `${m.name}.gguf`.toLowerCase() === s.file.toLowerCase())

  const refresh = async () => (linked = await bridge().linkedModels())

  onMount(() => {
    void refresh()
    void bridge().suggestions().then((s) => (found = s))
  })

  async function add() {
    problem = ''
    picking = true
    const result = await bridge().addModel()
    picking = false
    if (result.problem) problem = result.problem
    else if (result.added) onUse()
  }

  async function use(id: string) {
    onUse()
    await bridge().useModel(id)
  }

  async function forget(id: string) {
    await bridge().forgetModel(id)
    await refresh()
  }

  function open(s: Suggestion) {
    opened = s.id
    void bridge().openModelPage(s.id)
  }
</script>

<section class="panel models">
  {#if firstRun}
    <h1>Private by design</h1>
    <p class="lead">
      Everything you type stays on this computer. To start, download a model below, then choose the file. If you already
      have a GGUF model, choose it now.
    </p>
  {:else}
    <h1>Models</h1>
  {/if}

  {#if linked.length}
    <ul class="linked">
      {#each linked as model (model.id)}
        <li>
          <div>
            <strong>{model.name}</strong>
            <span class="meta">{model.bytes === null ? 'File not found' : gb(model.bytes)}</span>
          </div>
          <button class="quiet" onclick={() => forget(model.id)} title="Remove from this list. The file isn’t deleted.">
            Remove
          </button>
          {#if model.current}
            <span class="tag">In use</span>
          {:else}
            <button class="plain" onclick={() => use(model.id)} disabled={model.bytes === null}>Use</button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <button class="primary" onclick={add} disabled={picking}>Choose model file</button>
  {#if problem}<p class="error" role="alert">{problem}</p>{/if}

  <h2>Suggested for this computer</h2>
  {#if found}
    <p class="meta">
      {found.hardware.gpu
        ? `${found.hardware.gpu.name}, ${gib(found.hardware.gpu.memoryMiB)}${found.hardware.gpu.sharesRam ? ' shared' : ' graphics memory'}`
        : found.hardware.cpu} ·
      {gib(found.hardware.ramMiB)} RAM{found.hardware.diskFreeMiB === null ? '' : ` · ${gib(found.hardware.diskFreeMiB)} disk space free`}.
      Checked on this computer and never sent anywhere.
    </p>
    {#if found.note}<p>{found.note}</p>{/if}
    <ul class="cards">
      {#each found.list as s (s.id)}
        <li class={{ best: s.kind === 'best' }}>
          <div class="card-text">
            <span class="tag">{LABELS[s.kind]}</span>
            <strong>{s.name}</strong>
            <p>{s.reason}</p>
            <span class="meta">
              {gb(s.downloadBytes)} download · about {gb(s.memoryMiB * 1024 * 1024)} memory · {s.quantization} · {s.licence}
            </span>
            {#if opened === s.id}
              <p class="next" role="status">
                Opened in your browser. Click <b>download</b> on that page. When it’s finished, come back and choose
                <b>{s.file}</b>.
              </p>
            {/if}
          </div>
          {#if hasFile(s)}
            <span class="tag">Added</span>
          {:else}
            <button class="plain" onclick={() => open(s)}>Get it</button>
          {/if}
        </li>
      {/each}
    </ul>
    <p class="meta">
      “Get it” opens the model’s page on huggingface.co in your browser. Like any website, Hugging Face will see your IP
      address.
    </p>
  {:else}
    <p class="meta" role="status">Checking your hardware…</p>
  {/if}
</section>
