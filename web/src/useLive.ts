import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useTabActive } from "./tabActive";
import { useLockPaused } from "./lockPause";

/**
 * 조용한 백그라운드 갱신.
 *
 * 윈도우 HTS처럼 화면 앞에서는 아무 일도 없는 듯이 값만 바뀌어야 한다.
 * 기존 `useSection` 은 갱신할 때마다 `loading = true` 로 만들어 **화면이 깜빡였다.**
 * 여기서는 첫 조회만 로딩을 띄우고, 이후 갱신은 조용히 값만 갈아끼운다.
 *
 * 돌지 말아야 할 때는 확실히 멈춘다:
 *   - **장이 안 열렸을 때** — 값이 안 바뀌는데 부를 이유가 없다 (초당 5회 제한도 아껴야 한다)
 *   - **탭이 백그라운드일 때** — 보지도 않는 화면 때문에 호출이 나가면 안 된다
 *   - **인앱 탭이 숨어 있을 때** (2026-08-27) — 탭 상한을 없애면서 열린 페이지가 전부
 *     마운트된 채 산다. 게이트가 없으면 열어 둔 탭 수만큼 폴링이 배가된다
 *   - 이전 요청이 아직 안 끝났을 때 — 느린 응답이 쌓이면 순서가 뒤집힌다
 */

/*
 * **지금 체결이 도는가** — 모든 훅 인스턴스가 폴링 하나를 나눠 쓴다 (2026-08-27).
 *
 * 예전엔 인스턴스마다 따로 1분 폴링을 돌렸다. useLive·useAutoRefresh 를 쓰는
 * 컴포넌트가 수십 개 마운트되면 /api/market/status 가 분당 수십 번 나갔다 —
 * 값은 어차피 전부 같은데. 모듈 하나가 돌고 구독자에게 나눠 준다.
 *
 * NXT 참고: 정규장(state==="open")만 보면 08:00~09:00·15:30~20:00 프리·애프터에
 * 폴링이 멈춘다 — 서버가 주는 live 는 NXT 시간외를 포함한다.
 */
let moOpen = false;
let moTimer: ReturnType<typeof setInterval> | null = null;
const moSubs = new Set<(v: boolean) => void>();

function moCheck(): void {
  api
    .marketStatus()
    // 옛 서버는 live 를 안 준다 — 그때는 예전처럼 정규장만 본다
    .then((s) => {
      moOpen = s.live ?? s.state === "open";
      for (const fn of moSubs) fn(moOpen);
    })
    .catch(() => undefined); // 상태를 못 받으면 폴링하지 않는 쪽(기존 값 유지)이 안전하다
}

export function useMarketOpen(): boolean {
  const [open, setOpen] = useState(moOpen);

  useEffect(() => {
    moSubs.add(setOpen);
    setOpen(moOpen);
    if (!moTimer) {
      moCheck();
      moTimer = setInterval(moCheck, 60_000);
    }
    return () => {
      moSubs.delete(setOpen);
      if (moSubs.size === 0 && moTimer) {
        clearInterval(moTimer);
        moTimer = null;
      }
    };
  }, []);

  return open;
}

export interface LiveResult<T> {
  data: T | null;
  /** 첫 조회 중일 때만 true. 백그라운드 갱신 중에는 false를 유지한다 */
  loading: boolean;
  error: string | null;
  /** 마지막으로 값이 갱신된 시각 */
  updatedAt: number | null;
  refresh: () => void;
}

/**
 * @param fetcher 값을 가져오는 함수. 참조가 매 렌더 바뀌어도 되도록 ref 로 잡는다.
 * @param deps    이 값들이 바뀌면 처음부터 다시 조회한다 (종목이 바뀐 경우 등)
 * @param intervalMs 갱신 주기. 장중에만 돈다.
 */
export function useLive<T>(
  fetcher: () => Promise<T>,
  deps: unknown[],
  intervalMs = 5000,
): LiveResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const marketOpen = useMarketOpen();
  const tabActive = useTabActive(); // 숨은 인앱 탭에서는 주기 갱신을 통째로 놓는다
  /* 잠겨 있으면(Ctrl+Q) 폴링도 놓는다 (2026-09-09 재검토) — 「잠그면 트래픽이 멎는다」가 실시간에만 걸려 있었다 */
  const lockPaused = useLockPaused();
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  /**
   * ⚠️ **옛 종목의 응답이 새 종목 화면에 앉던 버그** (2026-12-01).
   *
   * 벤티지 캡처: 종목발굴에서 「클로봇 25,550」인데 가격표는 **98,700 / 전일 93,100**,
   * KRX 저·시·고는 25,000~27,450. 한 화면에 **두 종목 값**이 섞여 있었다.
   *
   * 까닭은 `cancelled` 가 **참조 하나를 돌려 쓰는 boolean** 이었다는 것이다. 방향키로
   * A → B 를 넘길 때 이런 일이 벌어졌다:
   *
   *   ① A 요청이 날아가 있다 (`inFlight = true`)
   *   ② B 로 바뀐다 → 치움(cleanup)이 `cancelled = true`,
   *      곧바로 새 효과가 **`cancelled = false` 로 되돌린다**
   *   ③ `run` 은 `inFlight` 를 보고 **그냥 돌아간다** — B 는 아무도 안 부른다
   *   ④ A 응답이 온다. `cancelled` 는 ②에서 false 가 되었으므로 **A 가 앉는다**
   *
   * 게다가 ③ 때문에 B 요청이 아예 없어서, **장이 닫힌 밤에는 주기 갱신도 안 돌아**
   * 그 틀린 값이 그대로 남는다. 캡처가 00:40 이었던 이유다.
   *
   * 고치는 법은 둘이다.
   *   • `cancelled` 를 **세대 번호**(`gen`)로 바꾼다 — 자기 세대가 아니면 앉지 않는다.
   *     boolean 은 되돌릴 수 있지만 올라간 번호는 못 되돌린다.
   *   • 겹친 요청을 **버리지 않고 미뤄 둔다**(`queued`) — 끝나면 곧바로 다시 부른다.
   */
  const inFlight = useRef(false);
  /** 지금 유효한 세대. 대상이 바뀔 때마다 올라간다 */
  const gen = useRef(0);
  /** 겹쳐서 못 보낸 요청이 있었나 — 끝나는 대로 보낸다 */
  const queued = useRef(false);
  /** 언마운트 뒤에는 아무것도 앉히지 않는다 */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** @param silent true면 로딩 표시를 건드리지 않는다 (백그라운드 갱신) */
  const run = useRef(async (silent: boolean) => {
    if (inFlight.current) {
      /*
       * **대상이 바뀐 요청만** 미뤄 둔다(`!silent`). 여기서 버리면 바뀐 대상을 아무도
       * 안 받는다 — 그게 이 버그의 절반이었다.
       *
       * 주기 갱신(`silent`)은 그냥 버린다. 지금 날아가 있는 것이 어차피 새 값을 들고
       * 오고, 미뤄 두면 끝나자마자 한 번 더 불러 조회 수만 는다.
       */
      if (!silent) queued.current = true;
      return;
    }
    inFlight.current = true;
    const my = gen.current;
    if (!silent) setLoading(true);
    try {
      const next = await fetcherRef.current();
      if (my !== gen.current || !mounted.current) return;
      setData(next);
      setUpdatedAt(Date.now());
      setError(null);
    } catch (err) {
      if (my !== gen.current || !mounted.current) return;
      // 백그라운드 갱신이 한 번 실패했다고 화면의 기존 값을 지우지는 않는다
      if (!silent) setError(err instanceof Error ? err.message : "조회 실패");
    } finally {
      inFlight.current = false;
      if (my === gen.current && mounted.current && !silent) setLoading(false);
      if (queued.current && mounted.current) {
        queued.current = false;
        /* 밀렸던 것은 **지금 세대**로 다시. 화면이 비어 있으니 조용히 받지 않는다 */
        void run.current(false);
      }
    }
  });

  // 대상이 바뀌면 처음부터
  useEffect(() => {
    gen.current += 1;
    queued.current = false;
    setLoading(true);
    setData(null);
    void run.current(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // 장중 + 탭이 보일 때만 주기 갱신 (숨은 인앱 탭도 제외 — 돌아오면 즉시 한 번 받는다)
  useEffect(() => {
    if (!marketOpen || intervalMs <= 0 || !tabActive || lockPaused) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(() => void run.current(true), intervalMs);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        // 돌아왔을 때 오래된 값을 그대로 두지 않는다
        void run.current(true);
        start();
      } else {
        stop();
      }
    };

    onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [marketOpen, intervalMs, tabActive, lockPaused]);

  return { data, loading, error, updatedAt, refresh: () => void run.current(false) };
}
