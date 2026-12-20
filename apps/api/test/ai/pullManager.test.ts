import http from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { _resetPulls, _setRetryDelays, cancelPull, getPull, startPull } from "../../src/ai/pullManager";

/** A fake Ollama /api/pull: in "flaky" mode the first request drops mid-download, later ones finish. */
let server: http.Server;
let base = "";
let requests = 0;
let mode: "flaky" | "badtag" | "slow" = "flaky";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url !== "/api/pull") return res.writeHead(404).end();
    requests++;
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const send = (o: unknown) => res.write(JSON.stringify(o) + "\n");
    if (mode === "badtag") {
      send({ status: "pulling manifest" });
      send({ error: "pull model manifest: file does not exist" });
      return res.end();
    }
    send({ status: "pulling manifest" });
    send({ status: "pulling sha256:aaaa", digest: "sha256:aaaa", total: 1000, completed: 0 });
    send({ status: "pulling sha256:aaaa", digest: "sha256:aaaa", total: 1000, completed: 400 });
    if (mode === "slow") return; // keeps the connection open until cancelled
    if (requests === 1) return res.destroy(); // network drop mid-download
    send({ status: "pulling sha256:aaaa", digest: "sha256:aaaa", total: 1000, completed: 1000 });
    send({ status: "pulling sha256:bbbb", digest: "sha256:bbbb", total: 100, completed: 100 });
    send({ status: "verifying sha256 digest" });
    send({ status: "writing manifest" });
    send({ status: "success" });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  _setRetryDelays([50, 50, 50, 50]);
});

afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});

beforeEach(() => {
  _resetPulls();
  requests = 0;
});

async function until(id: string, states: string[], ms = 8000) {
  const t = Date.now();
  for (;;) {
    const p = getPull(id)!;
    if (states.includes(p.state)) return p;
    if (Date.now() - t > ms) throw new Error(`still ${p.state}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("model pull manager", () => {
  it("retries after a dropped connection and completes, with progress per layer and a log", async () => {
    mode = "flaky";
    const started = startPull("qwen2.5:1.5b", base);
    expect(startPull("qwen2.5:1.5b", base).id).toBe(started.id); // one pull per model at a time
    const done = await until(started.id, ["COMPLETED", "FAILED"]);
    expect(done.state).toBe("COMPLETED");
    expect(done.attempt).toBe(2);
    expect(done.percent).toBe(100);
    expect(done.totalBytes).toBe(1100);
    expect(done.layers.map((l) => l.digest)).toEqual(["sha256:aaaa", "sha256:bbbb"]);
    const text = done.logs.map((l) => l.message).join("\n");
    expect(text).toMatch(/Network error: .*Retrying in/);
    expect(text).toMatch(/Attempt 2\/5: resuming/);
    expect(text).toMatch(/Verifying the downloaded files/);
    expect(text).toMatch(/qwen2\.5:1\.5b installed/);
  });

  it("a wrong model tag fails at once without retrying", async () => {
    mode = "badtag";
    const p = startPull("qwen3.8-max", base);
    const done = await until(p.id, ["COMPLETED", "FAILED"]);
    expect(done.state).toBe("FAILED");
    expect(requests).toBe(1);
    expect(done.error).toMatch(/file does not exist/);
  });

  it("an unreachable runtime is retried, then reported", async () => {
    const p = startPull("llama3.2:1b", "http://127.0.0.1:1");
    const done = await until(p.id, ["FAILED"]);
    expect(done.attempt).toBe(5);
    expect(done.error).toMatch(/could not reach the Ollama runtime/);
  });

  it("can be cancelled mid-download", async () => {
    mode = "slow";
    const p = startPull("llama3.2:1b", base);
    await until(p.id, ["RUNNING"]);
    await new Promise((r) => setTimeout(r, 200));
    expect(getPull(p.id)!.percent).toBe(40);
    cancelPull(p.id);
    const done = await until(p.id, ["CANCELLED"]);
    expect(done.logs.at(-1)!.message).toMatch(/cancelled/i);
  });
});
