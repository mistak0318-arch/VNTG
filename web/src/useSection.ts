import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SectionResult } from "./api";
import { useTabActive } from "./tabActive";

/**
 * 시황 섹션 하나를 조회하고 주기적으로 갱신한다.
 * 실제 키움·야후 호출량은 **서버 캐시가 통제**하므로, 여기서는 그 캐시만 폴링한다.
 * 섹션마다 독립적으로 로딩·에러를 관리해서 한 섹션 실패가 다른 섹션을 막지 않는다.
 *
 * ## 깜빡임을 없앤 방법
 *
 * 예전엔 **폴링할 때마다** `setLoading(true)` 를 했다. 카드가 그때마다 내용을
 * 스켈레톤으로 갈아치우니 주기마다 화면이 번쩍였다 — 값을 읽는 중에 사라지면
 * 그게 곧 방해다.
 *
 * 이제 **첫 조회에만** 로딩을 띄운다. 그 뒤로는 값만 조용히 갈아끼운다.
 * 실패해도 화면의 기존 값을 지우지 않는다 — 한 번 못 받았다고 있던 숫자를
 * 없애는 건 안 보여주는 것보다 나쁘다.
 *
 * 보지 않는 탭에서는 멈춘다. 우리 서버를 두들기는 것도 서버가 외부를 부를 빌미가 된다.
 * 숨은 인앱 탭도 마찬가지다(2026-08-27) — 탭 상한이 없어지며 열린 페이지가 전부
 * 마운트된 채 살아서, 게이트가 없으면 열어 둔 탭 수만큼 폴링이 배가된다.
 */
/**
 * 시황 섹션 하나를 물어본다.
 *
 * ⚠️ **서버 캐시보다 빨리 물어봐야 소용없다** (2026-08-31 점검).
 *
 * 실측에서 여덟 섹션 중 **일곱**이 그랬다 — 화면은 20초마다 묻는데 서버는 60초마다만
 * 새 값을 만드니 **체감은 60초**고 요청만 세 배였다. 화면 코드에 20초라고 적혀 있어
 * 「왜 이렇게 느리지」의 원인이 됐다.
 *
 * 이제 서버가 응답에 제 주기(`ttlMs`)를 실어 준다. 여기서 **둘 중 느린 쪽**을 쓴다 —
 * 주기를 정하는 곳이 서버 한 곳으로 모이고, 화면은 짧게 적어도 헛돌지 않는다.
 * 화면이 일부러 **더 느리게** 두고 싶은 경우(뒤쪽 카드 등)는 그대로 존중한다.
 */
export function useSection<T>(name: string, intervalMs: number) {
  const [result, setResult] = useState<SectionResult<T> | null>(null);
  /** 서버가 알려준 제 주기 — 받기 전에는 화면이 적은 값을 쓴다 */
  const [serverTtl, setServerTtl] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
   * **값이 있어도 실패는 적는다** (2026-12-03 — 벤티지: "갱신이 안 됐을 때 화면에 보여줄 수 있는 방법").
   * 아래 `catch` 는 값이 있으면 화면을 안 건드린다 — 옛 값을 지우지 않는 건 맞는데, **실패한 사실까지
   * 삼켰다.** 그래서 갱신이 몇 분째 안 돼도 화면은 멀쩡해 보였다. 지우지 않고 「갱신 실패」만 단다.
   */
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const cancelledRef = useRef(false);
  const tabActive = useTabActive();
  /** 요청이 겹치지 않게 — 느린 응답이 쌓이면 순서가 뒤집힌다 */
  const inFlight = useRef(false);
  /** 값을 한 번이라도 받았나. 로딩 표시를 띄울지 정하는 기준 */
  const hasData = useRef(false);
  /*
   * **낡은 값을 받으면 곧 한 번 더 묻는다** (2026-10-14 — 벤티지: "미국지수나 야간선물
   * 한번씩 들어가서 볼 때 새로고침 두세 번은 해야 현재 시간이 적용돼서 받아오는데").
   *
   * 서버는 **낡은 값을 먼저 주고 뒤에서 갱신한다**(`getSection` 의 stale-while-revalidate).
   * 화면이 빈 채로 기다리지 않게 하려는 것이라 그 자체는 맞다. 그런데 화면은 그 응답을
   * 받고 **제 주기만큼(30초) 다시 안 묻는다** — 서버가 1~2초 뒤에 새 값을 다 만들어
   * 놓아도 그게 화면에 오지 않는다. 그래서 사람이 ↻ 를 눌러 **대신 물어 주고** 있었다.
   * 두세 번 눌러야 했던 까닭이 이것이다.
   *
   * 응답에 `stale` 이 서 있으면 「지금 만드는 중」이라는 뜻이므로, 잠깐 뒤에 한 번 더
   * 묻는다. 폴링을 당기는 것이 아니다 — **낡았을 때만** 몇 번, 그것도 점점 뜸하게.
   * 새 값이 오면 세던 수를 지운다.
   */
  const staleTries = useRef(0);
  const staleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /*
   * **사람이 누른 ↻ 는 삼키지 않는다** (2026-10-14 — 벤티지: "요기 새로고침 버튼 작동 안 함").
   *
   * `load` 의 첫 줄이 `if (inFlight.current) return` 이다 — 요청이 날아가는 중이면 **아무 일도
   * 안 하고 돌아간다.** 주기 갱신끼리 겹치는 걸 막으려던 것이고 거기까진 맞다. 그런데 **사람이
   * 누른 것까지** 같이 삼켰다. 누른 사람에게는 버튼이 고장 난 것과 구별되지 않는다.
   *
   * 원래도 있던 결함인데 오늘 내가 넣은 「낡으면 한 번 더 묻기」가 날아가는 창을 늘려서
   * 자주 걸리게 됐다. 겹치면 **기억해 뒀다가 끝나는 대로 한 번 돌린다** — 버림이 아니라 미룸이다.
   */
  const queuedForce = useRef(false);

  /** @param silent 로딩 표시를 건드리지 않는다 (주기 갱신) */
  const load = useCallback(
    async (silent = false, fresh = false) => {
      if (inFlight.current) {
        /* 사람이 누른 것이면 기억해 둔다 — 지금 날아가는 것이 끝나면 바로 돌린다 */
        if (fresh) queuedForce.current = true;
        return;
      }
      inFlight.current = true;
      // 값이 이미 있으면 조용히 — 있는 걸 지우고 스켈레톤을 띄울 이유가 없다
      if (!silent && !hasData.current) setLoading(true);
      try {
        const res = await api.overviewSection<T>(name, fresh);
        if (cancelledRef.current) return;
        setResult(res);
        if (typeof res.ttlMs === "number" && res.ttlMs > 0) setServerTtl(res.ttlMs);
        hasData.current = res.data !== null;
        setError(res.error);
        /* 서버가 옛 값과 함께 오류를 실어 보냈으면 그것도 실패다 — 값은 그대로 두고 표시만 */
        setFailedAt(res.error ? Date.now() : null);
        if (staleTimer.current) {
          clearTimeout(staleTimer.current);
          staleTimer.current = null;
        }
        if (res.stale && staleTries.current < 3) {
          /* 1.2 → 2.4 → 4.8초. 서버가 뒤에서 만드는 데 보통 1~2초다 */
          const wait = 1200 * 2 ** staleTries.current;
          staleTries.current += 1;
          staleTimer.current = setTimeout(() => {
            staleTimer.current = null;
            void load(true);
          }, wait);
        } else if (!res.stale) {
          staleTries.current = 0;
        }
      } catch (err) {
        if (cancelledRef.current) return;
        // 주기 갱신이 한 번 실패했다고 화면의 기존 값을 지우지 않는다
        if (!hasData.current) setError(err instanceof Error ? err.message : "알 수 없는 오류");
        /* …다만 실패했다는 건 남긴다 — 카드 머리에 「⚠ 갱신 실패」가 뜬다 */
        setFailedAt(Date.now());
      } finally {
        inFlight.current = false;
        if (!cancelledRef.current) setLoading(false);
        if (queuedForce.current && !cancelledRef.current) {
          queuedForce.current = false;
          void load(true, true);
        }
      }
    },
    [name],
  );

  /* 섹션이 바뀔 때만 처음부터 — 탭을 오간 것 때문에 스켈레톤이 다시 뜨면 안 된다 */
  useEffect(() => {
    hasData.current = false;
  }, [load]);

  useEffect(() => {
    cancelledRef.current = false;
    // 숨은 인앱 탭은 첫 조회도 미룬다 — 탭을 여는 순간 이 effect 가 다시 돌며 받는다
    if (!tabActive) return;
    void load();

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      /* 서버 주기와 화면 주기 중 **느린 쪽** — 빨리 물어도 값이 안 바뀐다 */
      const every = Math.max(intervalMs, serverTtl);
      if (!timer) timer = setInterval(() => void load(true), every);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        // 돌아왔을 때 오래된 값을 그대로 두지 않는다
        void load(true);
        start();
      } else {
        stop();
      }
    };

    onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelledRef.current = true;
      stop();
      if (staleTimer.current) {
        clearTimeout(staleTimer.current);
        staleTimer.current = null;
      }
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, intervalMs, tabActive, serverTtl]);

  return {
    data: result?.data ?? null,
    updatedAt: result?.updatedAt ?? null,
    loading,
    error,
    /** 마지막 갱신이 실패한 시각 — 값이 있어도 (2026-12-03) */
    failedAt,
    /** 원래 몇 ms 마다 새로 오나 — 신선도 색의 기준 (화면 주기와 서버 주기 중 느린 쪽) */
    everyMs: Math.max(intervalMs, serverTtl),
    /** 수동 새로고침 — 카드 ↻. 서버 캐시도 건너뛰고 지금 받는다 (2026-09-17) */
    refresh: () => load(true, true),
  };
}
