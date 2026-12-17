import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const key = "test-pixabay-key";
const mock = new URL("../test-fixtures/pixabay.mjs", import.meta.url).href;
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

async function openClient(t, cache, apiKey = key) {
  const client = new Client({ name: "pixabay-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", mock, entry],
    env: { PIXABAY_API_KEY: apiKey, XDG_CACHE_HOME: cache },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(() => client.close());
  await client.connect(transport);
  return { client, logs: () => stderr };
}

async function makeCache(t) {
  const path = await mkdtemp(join(tmpdir(), "pixabay-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("all four tools route valid calls and validate inputs", async (t) => {
  const { client, logs } = await openClient(t, await makeCache(t));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 4);
  for (const { name } of tools) {
    const args = name.endsWith("_by_id") ? { id: "123" } : { q: "red & blue + teal" };
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.path, name.includes("video") ? "/api/videos/" : "/api/");
    assert.equal(data.query, args.q ?? null);
    assert.equal(data.id, args.id ?? null);
  }

  const empty = await client.callTool({ name: "search_images" });
  assert.equal(empty.isError, undefined);
  assert.equal(JSON.parse(empty.content[0].text).query, null);
  for (const request of [
    { name: "get_image_by_id", arguments: { id: " " } },
    { name: "get_video_by_id" },
    { name: "search_images", arguments: { q: "a".repeat(101) } },
    { name: "search_videos", arguments: { per_page: 201 } },
  ]) {
    const result = await client.callTool(request);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Invalid Pixabay arguments/);
  }
  await client.close();
  assert.doesNotMatch(logs(), new RegExp(key));
  assert.equal(logs().match(/fixture upstream call/g)?.length, 5);
});

test("MCP reports upstream failures, a body deadline, and missing configuration", async (t) => {
  const cache = await makeCache(t);
  const { client, logs } = await openClient(t, cache);
  for (const [q, message] of [
    ["503", /HTTP 503/],
    ["429", /rate limit/],
    ["invalid JSON", /invalid JSON/],
    ["stalled body", /within 15 seconds/],
    ["503", /HTTP 503/],
  ]) {
    const result = await client.callTool({ name: "search_images", arguments: { q } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
    assert.doesNotMatch(result.content[0].text, /upstream diagnostic/);
  }
  await client.close();
  assert.doesNotMatch(logs(), /upstream diagnostic/);
  assert.equal(logs().match(/fixture upstream call/g)?.length, 5);

  const missing = await openClient(t, cache, "");
  const result = await missing.client.callTool({ name: "search_images" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /PIXABAY_API_KEY/);
});

test("the 24-hour cache deduplicates calls, survives restart, and expires", async (t) => {
  const cache = await makeCache(t);
  const query = { name: "search_images", arguments: { q: "lakes", order: "latest" } };
  const reordered = { name: "search_images", arguments: { order: "latest", q: "lakes" } };
  const first = await openClient(t, cache);
  const [a, b] = await Promise.all([first.client.callTool(query), first.client.callTool(reordered)]);
  assert.equal(a.isError, undefined);
  assert.deepEqual(a, b);
  await first.client.close();
  assert.equal(first.logs().match(/fixture upstream call/g)?.length, 1);

  const second = await openClient(t, cache);
  assert.deepEqual(await second.client.callTool(query), a);
  assert.doesNotMatch(second.logs(), /fixture upstream call/);

  const cacheRoot = join(cache, "pixabay-mcp-server");
  const [day] = await readdir(cacheRoot);
  const [file] = await readdir(join(cacheRoot, day));
  const expired = new Date(Date.now() - 24 * 60 * 60 * 1000 - 1000);
  await utimes(join(cacheRoot, day, file), expired, expired);

  assert.deepEqual(await second.client.callTool(query), a);
  await second.client.close();
  assert.equal(second.logs().match(/fixture upstream call/g)?.length, 1);
});
