import { Agent, request, type IncomingMessage } from 'node:http'

/** Where to reach the running engine. The key is new for every launch. */
export type Endpoint = { port: number; key: string }

// Node's HTTP client follows no redirects, and an agent of our own ignores any proxy settings,
// so these requests can only ever reach this computer.
const agent = new Agent({ keepAlive: false })

export function call(
  { port, key }: Endpoint,
  method: 'GET' | 'POST',
  path: string,
  { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        agent,
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          ...(data && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }),
        },
      },
      resolve,
    )
    req.on('error', reject)
    req.end(data)
  })
}

export async function readAll(res: IncomingMessage): Promise<string> {
  res.setEncoding('utf8')
  let text = ''
  for await (const chunk of res) text += chunk
  return text
}
