import { useEffect, useState } from "react";

/**
 * **이 값이 언제 것인가** (2026-12-03 — 벤티지: "갱신 느려가지고 오해할 수 있는 포인트가 생기거든 …
 * 갱신이 안 됐을 때 화면에 보여줄 수 있는 방법도").
 *
 * 여태 카드 머리에 「12:24:31」만 적었다. 지금 시각과 머리로 빼 봐야 늦었는지 안다 — 그러니 아무도
 * 안 뺀다. 그래서 **「n초 전」을 적고, 늦으면 색을 바꾼다.**
 *
 *   · 기준은 그 값이 **원래 몇 초마다 새로 오나**(`everyMs`)에서 나온다. 5초마다 오는 지수가 30초
 *     묵은 것과 2분마다 오는 순위가 30초 묵은 것은 다른 일이다. 세 번 놓치면 노랑, 여섯 번이면 빨강.
 *     주기를 모르면 색을 안 칠한다 — 틀린 경보는 경보를 안 보게 만든다.
 *   · **갱신이 실패하면 숨기지 않는다.** 옛 값은 그대로 두되(지우면 더 나쁘다) 「갱신 실패」를 단다.
 *   · `source` 는 **출처가 찍어 준 시각**(야후 체결 시각 등) — 「우리가 늦게 받았나」와 「원래 늦게
 *     주나」는 다른 문제라 따로 적는다. 해외 프리장이 느린 건 대개 뒤쪽이다.
 */

/* 시계 하나를 나눠 쓴다 — 카드 스물다섯 장이 저마다 setInterval 을 돌리지 않게 */
const subs = new Set<(n: number) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    subs.add(setNow);
    if (!timer) timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const n = Date.now();
      for (const f of subs) f(n);
    }, 1000);
    return () => {
      subs.delete(setNow);
      if (subs.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return now;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초 전`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}

/* 「12:43:49」로 고정 — toLocaleTimeString 은 기기에 따라 「12시 43분 49초」가 되어 폰 머리를 다 먹었다 */
const hms = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export function Freshness({
  at,
  everyMs,
  failedAt,
  source,
  compact = false,
  loading = false,
}: {
  /** 값이 만들어진 시각(ms) — 서버가 그 값을 받은 때 */
  at: number | null | undefined;
  /** 원래 몇 ms 마다 새로 오나. 없으면 색을 안 칠한다 */
  everyMs?: number;
  /** 마지막 갱신이 실패한 시각 — `at` 보다 뒤면 「갱신 실패」 */
  failedAt?: number | null;
  /** 출처가 찍어 준 시각 — 「야후 체결」 등 */
  source?: { label: string; at: number | null | undefined; warnMs?: number } | null;
  /** 좁은 자리 — 시각을 빼고 「n초 전」만 */
  compact?: boolean;
  /** 지금 받는 중 */
  loading?: boolean;
}) {
  const now = useNow();
  if (!at && !failedAt) return null;
  const age = at ? now - at : null;
  const failed = !!failedAt && (!at || failedAt > at);
  let level: "" | "warn" | "bad" = "";
  if (age !== null && everyMs && everyMs > 0) {
    if (age > Math.max(everyMs * 6, 90_000)) level = "bad";
    else if (age > Math.max(everyMs * 3, 30_000)) level = "warn";
  }
  if (failed && level === "") level = "warn";
  const srcAge = source?.at ? now - source.at : null;
  const srcWarn = srcAge !== null && srcAge > (source?.warnMs ?? 10 * 60_000);
  const title =
    (at ? `이 값은 ${hms(at)} 에 받은 것입니다 (${ago(now - at)})` : "아직 값을 못 받았습니다") +
    (everyMs ? ` · 원래 ${Math.round(everyMs / 1000)}초마다 새로 옵니다` : "") +
    (failed ? ` · ${hms(failedAt!)} 갱신이 실패해 옛 값을 보여주는 중` : "") +
    (source?.at ? ` · ${source.label} 시각 ${hms(source.at)} — 출처가 원래 이만큼 늦게 줍니다` : "");
  return (
    <span className={`fresh ${level}${loading ? " loading" : ""}`} title={title}>
      {failed && <b className="fresh-fail">⚠ 갱신 실패 · </b>}
      {at && !compact && <span className="fresh-t">{hms(at)}</span>}
      {age !== null && <span className="fresh-ago">{compact ? ago(age) : ` · ${ago(age)}`}</span>}
      {source?.at && srcAge !== null && (
        <span className={`fresh-src${srcWarn ? " warn" : ""}`}>
          {" "}
          · {source.label} {ago(srcAge)}
        </span>
      )}
    </span>
  );
}
