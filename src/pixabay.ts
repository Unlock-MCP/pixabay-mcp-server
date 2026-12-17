import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const cacheLifetime = 24 * 60 * 60 * 1000;
const cacheDirectory = join(
  process.env.XDG_CACHE_HOME || process.env.LOCALAPPDATA || join(homedir(), ".cache"),
  "pixabay-mcp-server",
);
const pending = new Map<string, Promise<string>>();
let lastPrunedDay: string | undefined;

export async function searchPixabay(url: URL): Promise<string> {
  const key = createHash("sha256").update(url.href).digest("hex");
  let request = pending.get(key);
  if (!request) {
    request = readOrFetch(url, key).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  return request;
}

async function readOrFetch(url: URL, key: string): Promise<string> {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(now - cacheLifetime).toISOString().slice(0, 10);

  try {
    for (const day of [today, yesterday]) {
      const file = join(cacheDirectory, day, key);
      const entry = await stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (entry && now - entry.mtimeMs < cacheLifetime) {
        return await readFile(file, "utf8");
      }
    }
    await mkdir(join(cacheDirectory, today), { recursive: true, mode: 0o700 });
  } catch {
    throw new Error("Could not read the Pixabay response cache");
  }

  if (lastPrunedDay !== today) {
    lastPrunedDay = today;
    void pruneCache(yesterday).catch(() => { lastPrunedDay = undefined; });
  }

  const text = await fetchPixabay(url);
  const directory = join(cacheDirectory, new Date().toISOString().slice(0, 10));
  const file = join(directory, key);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
    throw new Error("Could not save the Pixabay response cache");
  }

  return text;
}

async function fetchPixabay(url: URL): Promise<string> {
  const signal = AbortSignal.timeout(15_000);
  let status: number | undefined;
  try {
    const response = await fetch(url, { signal, redirect: "error" });
    if (response.ok) return JSON.stringify(await response.json());
    status = response.status;
    await response.body?.cancel();
  } catch {
    if (signal.aborted) throw new Error("Pixabay did not respond within 15 seconds");
  }

  // Fetch errors can include the request URL, which contains the API key.
  if (status === 429) throw new Error("Pixabay rate limit reached. Try again shortly.");
  if (status) throw new Error(`Pixabay returned HTTP ${status}`);
  throw new Error("Pixabay request failed or returned invalid JSON");
}

async function pruneCache(yesterday: string): Promise<void> {
  for (const name of await readdir(cacheDirectory)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < yesterday) {
      await rm(join(cacheDirectory, name), { recursive: true, force: true });
    }
  }
}
