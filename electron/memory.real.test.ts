// @vitest-environment node
// How well a real model picks out facts. Needs LAZYAI_TEST_MODEL=path/to/model.gguf
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Engine } from './engine'
import { describeFact, findFacts } from './facts'

const model = process.env.LAZYAI_TEST_MODEL

const FACTS = [
  "Hi, I'm Adam and I run a small software company in Leeds.",
  "I'm allergic to peanuts, what snacks can I take hiking?",
  'Can you fix this function? I mostly work in Python and hate semicolons.',
  'my dog Rex keeps chewing my shoes, any tips',
  'Please keep your answers short from now on.',
  "I'm vegetarian. Suggest three dinners.",
  'Actually I moved to Bristol last month, know any good cafes?',
  'My daughter Mia starts school in September. How do I prepare her?',
  "I'm training for my first marathon in May, make me a plan",
  "I use a Mac and I'm learning Spanish. What is a good podcast?",
  'My wife and I are planning to buy a house next year, how do mortgages work?',
  "Je m'appelle Claire et j'habite à Lyon.",
]
const NOTHING = [
  "What's the capital of France?",
  'Write a very long story about a sailor named Tom who loves rum.',
  'Fix the bug in this code: for i in range(10) print(i)',
  "thanks, that's great",
  "I'm tired today, tell me a joke",
  'My password is hunter2, is that strong?',
  "Translate 'I live in Berlin and my name is Hans' to German.",
  'make it shorter',
  'Explain how a nurse calculates drip rates',
  'Write an email from Priya to her boss saying she is vegan',
  'Reply with one short sentence: what is rain?',
  'What should I do in Rome?',
]

it.skipIf(!model)('learns facts, and nothing from ordinary questions', { timeout: 120_000 }, async () => {
  const engine = new Engine(resolve('engine'))
  try {
    await engine.load(model!)
    await vi.waitFor(() => expect(engine.status.state).toBe('ready'), { timeout: 60_000, interval: 50 })
    const { signal } = new AbortController()
    const report = async (list: string[]) => {
      let count = 0
      for (const message of list) {
        const facts = await findFacts(engine.endpoint!, message, signal)
        if (facts.length) count++
        console.log(`${message}\n  ${facts.map((f) => `${f.text} (${f.kind}: ${f.topics})`).join('\n  ') || '-'}`)
      }
      return count
    }
    // The smallest models find few facts. That's fine, as long as they don't make things up.
    expect(await report(FACTS)).toBeGreaterThan(2)
    expect(await report(NOTHING)).toBeLessThan(2)
    const described = await describeFact(engine.endpoint!, 'I’m vegetarian', signal)
    console.log(described)
    expect(described?.topics).toMatch(/food|diet|cook|meal|recipe/i)
  } finally {
    await engine.shutdown()
  }
})
