// The curated model list. Every entry was checked against Hugging Face on 2026-12-27: repo, exact file
// name, byte size, licence, and that no account is needed. Never edit from memory: run
// `node scripts/check-catalog.mjs` after any change and before each release.

export type CatalogModel = {
  id: string
  name: string
  repo: string
  file: string
  quantization: string
  licence: string
  downloadBytes: number
  /** Measured with llama.cpp's llama-fit-params (b13740) at a 16,384-token context, all layers on the GPU. */
  gpuMiB: number
  /** What stays in ordinary memory even then. */
  hostMiB: number
  /** Roughly how much of the model is read for each word written. Far less than its size for mixture-of-experts models. */
  activeMiB: number
}

/** From least to most capable. */
export const CATALOG: CatalogModel[] = [
  {
    id: 'qwen3.5-0.8b',
    name: 'Qwen3.5 0.8B',
    repo: 'unsloth/Qwen3.5-0.8B-GGUF',
    file: 'Qwen3.5-0.8B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 532_517_120,
    gpuMiB: 1217,
    hostMiB: 222,
    activeMiB: 500,
  },
  {
    id: 'qwen3.5-2b',
    name: 'Qwen3.5 2B',
    repo: 'unsloth/Qwen3.5-2B-GGUF',
    file: 'Qwen3.5-2B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 1_280_835_840,
    gpuMiB: 1939,
    hostMiB: 429,
    activeMiB: 1211,
  },
  {
    id: 'qwen3.5-4b',
    name: 'Qwen3.5 4B',
    repo: 'unsloth/Qwen3.5-4B-GGUF',
    file: 'Qwen3.5-4B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 2_740_937_888,
    gpuMiB: 3686,
    hostMiB: 533,
    activeMiB: 2603,
  },
  {
    id: 'qwen3.5-9b',
    name: 'Qwen3.5 9B',
    repo: 'unsloth/Qwen3.5-9B-GGUF',
    file: 'Qwen3.5-9B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 5_680_522_464,
    gpuMiB: 5956,
    hostMiB: 593,
    activeMiB: 4861,
  },
  {
    id: 'gemma-4-12b',
    name: 'Gemma 4 12B',
    repo: 'unsloth/gemma-4-12b-it-GGUF',
    file: 'gemma-4-12b-it-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 7_121_861_440,
    gpuMiB: 8072,
    hostMiB: 587,
    activeMiB: 6776,
  },
  {
    id: 'gpt-oss-20b',
    name: 'gpt-oss 20B',
    repo: 'ggml-org/gpt-oss-20b-GGUF',
    file: 'gpt-oss-20b-MXFP4.gguf',
    quantization: 'MXFP4',
    licence: 'Apache 2.0',
    downloadBytes: 12_109_566_624,
    gpuMiB: 11_783,
    hostMiB: 626,
    activeMiB: 2000,
  },
  {
    id: 'gemma-4-26b-a4b',
    name: 'Gemma 4 26B',
    repo: 'unsloth/gemma-4-26B-A4B-it-GGUF',
    file: 'gemma-4-26B-A4B-it-UD-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 16_947_541_728,
    gpuMiB: 17_318,
    hostMiB: 787,
    activeMiB: 2600,
  },
  {
    id: 'qwen3.8-27b',
    name: 'Qwen3.8 27B',
    repo: 'unsloth/Qwen3.8-27B-GGUF',
    file: 'Qwen3.8-27B-UD-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    licence: 'Apache 2.0',
    downloadBytes: 16_564_259_744,
    gpuMiB: 16_484,
    hostMiB: 738,
    activeMiB: 14_769,
  },
]

/** The page for the exact file, which has an obvious download link. The model's main page doesn't. */
export const pageFor = ({ repo, file }: CatalogModel) => `https://huggingface.co/${repo}/blob/main/${file}`
