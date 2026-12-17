import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const timeout = AbortSignal.timeout;
AbortSignal.timeout = (milliseconds) => {
  if (milliseconds !== 15_000) return timeout(milliseconds);
  return timeout(100);
};

globalThis.fetch = async (url, { signal }) => {
  assert.equal(url.origin, "https://pixabay.com");
  assert.equal(url.searchParams.get("key"), process.env.PIXABAY_API_KEY);
  assert.ok(signal instanceof AbortSignal);
  console.error("fixture upstream call");
  const query = url.searchParams.get("q");
  if (query === "503" || query === "429") {
    return new Response("upstream diagnostic", { status: Number(query) });
  }
  if (query === "invalid JSON") return new Response("upstream diagnostic");
  if (query === "stalled body") {
    return {
      ok: true,
      json: () => delay(1000, null, { signal }),
    };
  }
  return Response.json({ path: url.pathname, query, id: url.searchParams.get("id") });
};
