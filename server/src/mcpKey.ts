import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * **클로드 연결(MCP) 열쇠** (2026-12-28 — 벤티지: "우리 vntg 를 mcp 로 만들어서 클로드 듀엣에 연결해서").
 *
 * 앱 로그인과 **따로** 간다. 이 열쇠로는 `/mcp` 의 조회 도구만 부를 수 있고, 앱 화면·설정·주문에는 못 들어온다.
 * 파일에는 해시만 남긴다 — 원문은 만들 때 한 번만 보인다. 열쇠가 없으면 `/mcp` 는 아예 닫혀 있다.
 */
const FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "mcpKey.json");

interface KeyFile {
  hash: string;
  createdAt: string;
}
let cache: KeyFile | null | undefined;
/** 마지막으로 쓴 때 — 메모리에만. 부를 때마다 파일을 쓸 일은 아니다 */
let lastUsedAt: string | null = null;
let calls = 0;

const sha = (s: string) => createHash("sha256").update(s).digest();

async function load(): Promise<KeyFile | null> {
  if (cache !== undefined) return cache;
  try {
    const j = JSON.parse(await readFile(FILE, "utf8")) as KeyFile;
    cache = /^[0-9a-f]{64}$/.test(j.hash) ? j : null;
  } catch {
    cache = null;
  }
  return cache;
}

export async function mcpKeyStatus() {
  const k = await load();
  return { exists: k !== null, createdAt: k?.createdAt ?? null, lastUsedAt, calls };
}

/** 새로 만들면 옛 열쇠는 그 자리에서 죽는다 */
export async function createMcpKey(): Promise<string> {
  /* 32바이트 난수라 느린 해시가 필요 없다 — 짐작으로 맞힐 수 있는 길이가 아니다 */
  const key = `vntg_${randomBytes(32).toString("base64url")}`;
  const next: KeyFile = { hash: sha(key).toString("hex"), createdAt: new Date().toISOString() };
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(`${FILE}.tmp`, JSON.stringify(next, null, 2), "utf8");
  await rename(`${FILE}.tmp`, FILE);
  cache = next;
  lastUsedAt = null;
  calls = 0;
  return key;
}

export async function revokeMcpKey(): Promise<void> {
  cache = null;
  await rm(FILE, { force: true });
}

export async function checkMcpKey(given: string): Promise<boolean> {
  const k = await load();
  if (!k || !given || given.length > 200) return false;
  if (!timingSafeEqual(sha(given), Buffer.from(k.hash, "hex"))) return false;
  lastUsedAt = new Date().toISOString();
  calls += 1;
  return true;
}
