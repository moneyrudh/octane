// Helpers for adapter tests: a fake `fetch` that replays a recorded response.
// Only test files import this.

import { readFileSync } from "node:fs";
import type { FetchFn } from "./http";

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

export interface FakeFetch {
  fetch: FetchFn;
  /** What the adapter sent, in order. */
  calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[];
}

export interface FakeResponse {
  status?: number;
  headers?: Record<string, string>;
  body: string;
  /** Bytes per network chunk. Small odd sizes cut lines and characters in half, as a real network can. */
  chunkSize?: number;
  /** Stop sending after this many bytes and keep the connection open, like a stalled server. */
  stallAfter?: number;
}

export function fakeFetch(response: FakeResponse): FakeFetch {
  const calls: FakeFetch["calls"] = [];

  const fetch: FetchFn = (input, init) => {
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
    });

    const signal = init?.signal;
    const bytes = new TextEncoder().encode(response.body);
    const chunkSize = response.chunkSize ?? 7;
    let sent = 0;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // A real fetch fails the body read when the request is aborted.
        signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
      pull(controller) {
        if (response.stallAfter !== undefined && sent >= response.stallAfter) {
          return new Promise<void>(() => undefined); // never resolves: no more data, no close
        }
        if (sent >= bytes.length) return controller.close();
        controller.enqueue(bytes.slice(sent, sent + chunkSize));
        sent += chunkSize;
      },
    });

    return Promise.resolve(new Response(stream, { status: response.status ?? 200, headers: response.headers }));
  };

  return { fetch, calls };
}
