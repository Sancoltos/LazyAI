// Asks the model for lasting facts in one message, then checks its answer. Small models restate requests
// and invent things, so nothing is kept unless it can be traced to the user's own words.
import { stream } from './chat'
import type { Endpoint } from './http'
import type { MemoryKind } from './types'

export type Fact = { text: string; kind: MemoryKind; topics: string }
type Found = { quote: string; fact: string; kind: MemoryKind; topics: string[] }

const KINDS = ['name', 'replies', 'other']
const KIND_HELP = '"name" for their own name, "replies" for how they want every reply written, otherwise "other"'
const TOPIC_HELP = 'single words for subjects where this would be useful, including broader ones'

const FIND = `You keep an assistant's notes about its user. Read one message and note the lasting facts it reveals about the user.
Look at every part of the message. People often mention a fact on the way to asking for something else: note the fact, not the request.
Worth noting: their name, home, job, family, pets, health, diet, hobbies, skills, tools, long-term projects, firm likes and dislikes, and how they want replies written.
Not worth noting: what they are asking for, general knowledge, passing moods, passwords, and anything about people in a story or in text to be edited or translated.
For each fact give:
- quote: the user's exact words that show it
- fact: one short sentence starting with "The user"
- kind: ${KIND_HELP}
- topics: ${TOPIC_HELP}
If there is nothing to note, return an empty list.`

const example = (message: string, ...facts: [quote: string, fact: string, kind: MemoryKind, topics: string][]) => [
  { role: 'user', content: message },
  {
    role: 'assistant',
    content: JSON.stringify({ facts: facts.map(([quote, fact, kind, topics]) => ({ quote, fact, kind, topics: topics.split(' ') })) }),
  },
]
// Without these, a 4B model misses most facts that are mentioned inside a request.
const EXAMPLES = [
  ...example("I'm a nurse on night shifts, what's a good way to fall asleep in the day?", [
    "I'm a nurse on night shifts",
    'The user is a nurse who works night shifts.',
    'other',
    'work job sleep health schedule hospital',
  ]),
  ...example('What is the tallest mountain in Europe?'),
  ...example(
    "our cat Biscuit won't eat her food. also always give me metric units",
    ['our cat Biscuit', 'The user has a cat called Biscuit.', 'other', 'pets cat animals vet home'],
    ['always give me metric units', 'The user wants metric units in replies.', 'replies', 'units measurements cooking distance weight'],
  ),
  ...example('Write a poem about a pilot called Sam who hates flying'),
  ...example('i cant eat gluten so find me a bread recipe', [
    'i cant eat gluten',
    'The user cannot eat gluten.',
    'other',
    'food diet cooking recipes restaurants baking',
  ]),
  ...example('Can you check the grammar in this: "My name is Olga and I live in Kyiv."'),
]

const TOPICS = { type: 'array', minItems: 3, maxItems: 8, items: { type: 'string', maxLength: 24 } }
const object = (properties: object) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const FOUND = object({
  facts: {
    type: 'array',
    maxItems: 4,
    items: object({
      quote: { type: 'string', maxLength: 200 },
      fact: { type: 'string', maxLength: 160 },
      kind: { enum: KINDS },
      topics: TOPICS,
    }),
  },
})

export async function findFacts(endpoint: Endpoint, message: string, signal: AbortSignal): Promise<Fact[]> {
  const text = excerpt(message, 1500)
  const messages = [{ role: 'system', content: FIND }, ...EXAMPLES, { role: 'user', content: text }]
  const answer = await askForJson(endpoint, messages, FOUND, signal)
  return checkFacts(answer?.facts, text)
}

/** Works out where a fact the user wrote themselves would be useful. */
export async function describeFact(endpoint: Endpoint, text: string, signal: AbortSignal): Promise<Omit<Fact, 'text'> | null> {
  const prompt = `Here is a fact about the user of an assistant:\n${text}\n\nGive:\n- kind: ${KIND_HELP}\n- topics: ${TOPIC_HELP}`
  const answer = await askForJson(endpoint, [{ role: 'user', content: prompt }], object({ kind: { enum: KINDS }, topics: TOPICS }), signal)
  return answer && { kind: answer.kind, topics: answer.topics.join(' ') }
}

async function askForJson(endpoint: Endpoint, messages: object[], schema: object, signal: AbortSignal): Promise<any> {
  const body = {
    messages,
    temperature: 0,
    max_tokens: 500,
    reasoning_effort: 'none',
    response_format: { type: 'json_schema', json_schema: { name: 'answer', schema } },
    // The engine only notices that we've hung up when it has something to send. Otherwise it checks once
    // a second, which would hold up the user's next message.
    return_progress: true,
  }
  let text = ''
  await stream(endpoint, body, signal, (event) => event.type === 'text' && (text += event.text))
  try {
    return JSON.parse(text)
  } catch {
    return null // Refused, or cut short.
  }
}

/** The start and end of a long message, which is where people talk about themselves. */
export function excerpt(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length / 2)}\n…\n${text.slice(-length / 2)}`
}

/** Lower case words with single spaces, and a space at each end so whole words can be looked for. */
const plain = (text: string) => ` ${words(text).join(' ')} `
export const words = (text: string) => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

const ENGLISH = /\b(the|an?|is|are|and|of|to|for|in|with|my|what|how|please|can|you)\b/i
const ABOUT_ME = /\b(i|im|i['’]?m|ive|my|mine|we|our|call me)\b/i
const LASTING = /\b(always|never|from now on|in future|going forward|every|all|prefer|like|love|hate|dislike|keep|stop|don['’]?t)\b/i
const REQUEST =
  /\b(ask(s|ed|ing)?|request(s|ed|ing)?|recommendations?|suggestions?|explanations?|advice|wants? to know|wonder(s|ing)?|inquir\w+|look(s|ing) for|seek(s|ing)?|(wants?|needs?) (help|information|an?|some)|would like (an?|some|to know))\b/i
const FICTION = /\b(character|protagonist|fictional|story about|poem about)\b/i
const SECRET =
  /\b(pass ?(word|code|phrase)|pin (code|number)|api key|secret key|private key|access token|credit card|card number|cvv|iban|social security|ssn)\b|\d(?:[ -]?\d){6,}|(?=\S*\d)(?=\S*[a-z])\S{20,}/i

export function checkFacts(found: Found[] | undefined, message: string): Fact[] {
  // Code and quoted passages are usually someone else's words.
  const own = message.replace(/```[\s\S]*?(```|$)/g, '\n').replace(/"[^"]{12,}"|“[^”]{12,}”|(?<!\p{L})'[^'\n]{12,}'(?!\p{L})/gu, '\n')
  const ownPlain = plain(own)
  const sentences = own.split(/[.!?\n]+/)
  const english = ENGLISH.test(own)

  return (found ?? []).flatMap(({ quote, fact, kind, topics }) => {
    const said = plain(quote)
    const text = fact.trim()
    if (said.trim().length < 3 || !ownPlain.includes(said)) return []
    if (!/^the user\b/i.test(text) || REQUEST.test(text) || FICTION.test(text) || SECRET.test(text) || SECRET.test(quote)) return []
    // Names and numbers must come from the message.
    const names = text.slice(8).match(/\p{Lu}[\p{L}\p{N}]*|\p{N}+/gu) ?? []
    if (names.some((name) => !plain(message).includes(plain(name)) && name !== 'I')) return []
    if (english) {
      if (kind === 'replies' ? !LASTING.test(quote) : !sentences.some((s) => ABOUT_ME.test(s) && overlaps(plain(s), said))) return []
    }
    return [{ text, kind, topics: topics.join(' ') }]
  })
}

/** Whether a quote is in, or runs across, a sentence. */
const overlaps = (sentence: string, quote: string) => sentence.includes(quote) || (sentence.length > 4 && quote.includes(sentence))

const FILLER = new Set(
  `a an the and or but if so of to in on at by for from with about into over as is am are was were be been being do does did done
  have has had having can could will would shall should may might must i im ive me my mine we us our you your yours he she it its
  they them their this that these those there here what which who whom whose when where why how user users called named name not no
  s t m d ll re ve don isn just very really too also then than now some any all more most much many please thanks thank ok okay yes
  hi hello hey want wants need needs like likes make get give go know think tell say see use good best great nice new thing things
  way help let lets one two something anything write explain show find best tips idea ideas`.split(/\s+/),
)

/** The words worth searching for. */
export const keywords = (text: string) => [...new Set(words(text).filter((w) => w.length > 1 && !FILLER.has(w)))]

// Words that make each other's facts relevant, for when the model's topics miss one. Longer words also
// match their other endings ("cook" covers "cooking").
const RELATED = [
  'food cook eat meal recipe diet dinner lunch breakfast snack restaurant bake baking ingredient vegetarian vegan allergy allergies allergic',
  'work job career business office boss colleague company profession interview salary cv resume',
  'home house city town live lives location local nearby neighbourhood neighborhood residence weather',
  'family wife husband partner married son daughter child children kid kids parent mother father mum mom dad brother sister',
  'pet pets dog cat puppy kitten animal vet',
  'health medical doctor illness allergy allergies medicine medication symptom condition',
  'fitness exercise workout gym running run marathon training sport',
  'code coding programming program software developer function script',
  'travel trip holiday vacation flight hotel abroad visit',
  'hobby hobbies interests weekend gift present',
].map((group) => group.split(' '))

/** Adds related words to a search, so "what should I eat?" finds "vegetarian". */
export function broaden(terms: string[]): string[] {
  const matches = (term: string, word: string) => term === word || (word.length > 3 && term.startsWith(word))
  return [...new Set([...terms, ...RELATED.filter((group) => group.some((w) => terms.some((t) => matches(t, w)))).flat()])]
}

/** The words that carry a fact's meaning, cut short so "works" and "working" match. */
const gist = (text: string) =>
  new Set(words(text).filter((w) => !FILLER.has(w) || ['not', 'no', 'like', 'likes', 'want', 'wants'].includes(w)).map((w) => w.slice(0, 4)))

/** How a new fact relates to one already known. */
export function compare(fresh: string, known: string): 'same' | 'fuller' | 'different' {
  const [a, b] = [gist(fresh), gist(known)]
  if (!a.size || !b.size) return fresh === known ? 'same' : 'different'
  if ([...a].every((w) => b.has(w))) return 'same'
  return [...b].every((w) => a.has(w)) ? 'fuller' : 'different'
}
