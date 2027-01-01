import { INTERNAL_HEADER, internalPass } from "./auth.js";

/**
 * **서버 안에서 우리 화면이 쓰는 길(`/api/...`)을 그대로 부른다** (2027-01-01 — `mcpTools` 에서 떼어 냄).
 * 클로드 도구와 리포트 화면 박제가 같이 쓴다. 화면과 같은 길이라 숫자가 어긋날 수 없고 캐시·과부하 관문도 똑같이 거친다.
 */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Any = any;

const base = () => process.env.MCP_SELF_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 4000}`;

export async function get(path: string, ms = 45_000): Promise<Any> {
  const r = await fetch(`${base()}/api${path}`, {
    headers: { [INTERNAL_HEADER]: internalPass },
    signal: AbortSignal.timeout(ms),
  });
  const j = (await r.json().catch(() => null)) as Any;
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `조회 실패 (${r.status})`);
  return j;
}
/** 곁들이는 값 — 하나가 실패해도 나머지는 준다. 대신 **왜 비었는지 남긴다** */
export async function soft(path: string, ms?: number): Promise<Any> {
  try {
    return await get(path, ms);
  } catch (e) {
    return { _실패: e instanceof Error ? e.message : "조회 실패" };
  }
}
