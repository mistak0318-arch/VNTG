import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

/**
 * 표 칸 너비를 **내가 정한다** — 공통 모듈.
 *
 * ## 왜 필요했나
 *
 * 시세분석·거래상위처럼 열이 열댓 개인 표에서, 보고 싶은 값이 **화면 밖에** 있는 일이
 * 잦다. 종목명 칸이 넓게 잡혀 있으면 회전율·시가총액이 오른쪽으로 밀려 가로로 한참
 * 스크롤해야 한다. 그런데 **어느 칸이 중요한지는 사람마다, 그날 무엇을 보느냐마다 다르다** —
 * 코드가 정해 줄 수 있는 값이 아니다.
 *
 * ## 조작
 *
 * 머리 칸 오른쪽 가장자리를 **끌면** 폭이 바뀐다. 손잡이는 평소엔 안 보이고,
 * 마우스를 올리면 나타난다 — 늘 보이면 표가 지저분해지고 잘못 잡기도 쉽다.
 *
 * ⚠️ **정렬과 싸우지 않게** 한다. 머리 칸을 누르면 정렬이 걸리는 표가 많은데, 손잡이는
 * `stopPropagation` 으로 그 클릭을 막는다. 안 막으면 폭을 줄일 때마다 정렬이 뒤집힌다.
 *
 * ## 어디에 저장하나
 *
 * **서버다**(`/api/settings/columns`). 카드 배치·탭 순서와 같은 층이다 —
 * 「이 표에서 무엇을 넓게 보나」는 그 사람이 표를 읽는 방식이라 기기가 바뀌어도 따라와야 한다.
 * (글자 크기·테마는 반대로 기기마다 달라야 맞아서 로컬이다)
 *
 * ## 쓰는 법
 *
 * ```tsx
 * const cw = useColumnWidths("rank.trade-value");
 * ...
 * <table>
 *   <colgroup>{cols.map((c) => <col key={c.key} style={cw.styleOf(c.key)} />)}</colgroup>
 *   <thead><tr>{cols.map((c) => <th key={c.key}>{c.label}<ColumnGrip cw={cw} k={c.key} /></th>)}</tr></thead>
 * ```
 */

export interface ColumnWidthsApi {
  /**
   * `<col>` 에 넘길 스타일 — 정한 적 없으면 빈 객체(기본 너비).
   *
   * ⚠️ **하나라도 정한 표에서는 안 정한 칸에도 폭을 준다** (2026-09-09 밤 — 벤티지
   * "주포 10일째 칸이 이상하게 나오게 수정해주고"). 폭을 정하면 표가 `table-layout: fixed`
   * 가 되는데, 그 규칙에서 **폭이 없는 칸 하나가 남는 폭을 통째로 먹는다.** 수급 칸을
   * 새로 붙이자 그중 하나(주포 10일)가 화면 절반을 차지했다. 정한 적 없는 칸은
   * `fallbackPx`(기본 84) 로 두면 남는 폭이 모든 칸에 고루 퍼진다.
   */
  styleOf: (key: string, fallbackPx?: number) => { width?: string };
  /** 끌기 시작 */
  begin: (key: string, startX: number, startWidth: number) => void;
  /** 이 칸만 원래대로 — 손잡이 두 번 누르기 */
  clear: (key: string) => void;
  /** 하나라도 정한 적이 있나 — 「원래대로」를 보여줄지 정한다 */
  customized: boolean;
  reset: () => void;
}

/**
 * **이름 칸에는 더 낮은 바닥을 두지 않는다** (2026-10-10 — 벤티지: "얜 이름이 왜 이렇게 떠").
 *
 * 최소가 모든 칸에 똑같이 40px 이었다. 다른 칸은 그래도 된다 — 숫자가 잘리면 그 칸만
 * 못 읽는다. 그런데 **이름 칸이 40px 이 되면 표 전체가 못 읽는 것이 된다.** 순위와 배지가
 * 그 폭을 다 먹어서 이름은 「…」만 남고, 어느 줄이 어느 종목인지 가릴 길이 사라진다.
 * 끌다가 한 번 스치면 그대로 서버에 저장되고 기기를 바꿔도 따라온다.
 *
 * `styleOf` 에서도 올려 준다 — 끌 때만 막으면 **이미 저장된 좁은 값**은 그대로 남는다.
 * 그걸 되돌리려고 사람이 「원래대로」를 찾아 눌러야 하면 고친 것이 아니다.
 */
const NAME_KEYS = new Set(["name", "stk_nm"]);
const MIN_PX = 40;
const NAME_MIN_PX = 96;
/*
 * **현재가·등락률에도 바닥** (2026-12-03 — 벤티지 폰: "등락률이 짤려보인다 관심종목 그룹의 etf 에서").
 *
 * 이름 칸과 같은 병이다. 한 번 좁게 끌린 값이 저장돼 등락률 칸이 70px 남짓으로 남았고,
 * 「+10.96%」가 「+10.…」로 잘렸다. 둘은 두 줄(등락률 + 대비 / NXT)이 들어가야 하는 칸이라
 * 84px 아래로는 안 내려가게 한다 — 「+10.96%」·「1,291,000」이 들어가는 폭이다.
 */
const NUM_MIN: Record<string, number> = { cur_prc: 84, flu_rt: 84 };
/*
 * 글자 크기 배수 — **잰 값이다** (2026-12-03, 폰 폭 미리보기에서 canvas 로 실측). 굵은 「+10.96%」·
 * 「+29.99%」가 글자 크기의 4.17배, 「1,291,000」이 4.58배(굵게)였다. 여기에 칸 좌우 여백 16px.
 * 처음엔 7.4배로 잡았다가 등락률이 화면 밖으로 밀려나 줄였다 — 넓히는 게 아니라 **안 잘리게만**.
 */
const NUM_EM: Record<string, number> = { cur_prc: 4.8, flu_rt: 4.4 };
const minOf = (key: string): number => (NAME_KEYS.has(key) ? NAME_MIN_PX : NUM_MIN[key] ?? MIN_PX);

export function useColumnWidths(scope: string): ColumnWidthsApi {
  const [all, setAll] = useState<Record<string, Record<string, number>>>({});
  const [mine, setMine] = useState<Record<string, number>>({});
  const drag = useRef<{ key: string; x: number; w: number } | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .columnWidths()
      .then((o) => {
        if (!alive) return;
        setAll(o);
        setMine(o[scope] ?? {});
      })
      .catch(() => {
        /* 못 읽으면 기본 너비 — 표가 사라지진 않는다 */
      });
    return () => {
      alive = false;
    };
  }, [scope]);

  /*
   * 끄는 동안에는 **저장하지 않는다.** 1px 마다 서버로 보내면 한 번 끌 때 수백 번이다.
   * 손을 떼는 순간 한 번만 올린다.
   */
  const write = useCallback(
    (next: Record<string, number>, persist: boolean) => {
      setMine(next);
      if (!persist) return;
      const merged = { ...all, [scope]: next };
      setAll(merged);
      void api.columnWidthsSave(merged).catch(() => {
        /* 서버에 못 올려도 이번 화면에는 적용돼 있다 */
      });
    },
    [all, scope],
  );

  const begin = useCallback(
    (key: string, startX: number, startWidth: number) => {
      drag.current = { key, x: startX, w: startWidth };
      /*
       * ⚠️ **시작하는 순간 현재 폭을 박아 넣는다** (2026-08-25, 아이디어노트 4).
       *
       * 「드래그해도 안 바뀐다」는 말이 나왔다. 원인: `table-layout: fixed` 는
       * `customized`(정한 폭이 하나라도 있나)일 때만 붙는데, **처음 끄는 순간에는
       * 아직 아무 폭도 없어서** auto 레이아웃이 `<col>` 폭을 참고만 하고 무시했다 —
       * 손은 움직이는데 표가 그대로였다.
       *
       * 시작할 때 지금 폭을 그대로 넣으면 그 즉시 fixed 로 넘어가고,
       * 첫 픽셀부터 손을 따라온다.
       */
      setMine((prev) => (prev[key] ? prev : { ...prev, [key]: Math.round(startWidth) }));

      const move = (e: PointerEvent) => {
        const d = drag.current;
        if (!d) return;
        /* 서버와 같은 한계. 이름 칸만 더 높다 — 위 `minOf` 주석 참고 */
        const w = Math.min(600, Math.max(minOf(d.key), Math.round(d.w + (e.clientX - d.x))));
        setMine((prev) => ({ ...prev, [d.key]: w }));
      };
      const up = () => {
        const d = drag.current;
        drag.current = null;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        document.body.classList.remove("col-resizing");
        if (!d) return;
        // 마지막 값만 올린다
        setMine((prev) => {
          write(prev, true);
          return prev;
        });
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      /*
       * ⚠️ **cancel 도 up 이다** (2026-08-25 — 폰 드래그 후속).
       * 폰에서 브라우저가 제스처를 스크롤로 가져가기로 하면 pointerup 대신
       * **pointercancel** 이 온다. 안 받으면 리스너가 걸린 채 남고, 그때까지
       * 끌어 둔 폭도 저장이 안 된다 — 「끌었는데 안 먹었다」의 한 갈래다.
       */
      window.addEventListener("pointercancel", up);
      /* 끄는 동안 글자가 선택되면 표가 파랗게 물든다 */
      document.body.classList.add("col-resizing");
    },
    [write],
  );

  const reset = useCallback(() => {
    setMine({});
    const merged = { ...all };
    delete merged[scope];
    setAll(merged);
    void api.columnWidthsSave(merged).catch(() => undefined);
  }, [all, scope]);

  const clear = useCallback(
    (key: string) => {
      setMine((prev) => {
        const next = { ...prev };
        delete next[key];
        write(next, true);
        return next;
      });
    },
    [write],
  );

  /*
   * 숫자 칸 바닥은 **글자 크기도 따라간다** (2026-12-03). px 로만 박으면 앱 글자 크기(가+)나
   * 기기 글꼴 배율이 커진 폰에서 다시 모자란다 — 미리보기(기본 글자)에선 70px 에도 안 잘렸는데
   * 벤티지 폰에선 잘렸다. 표에는 전용 글자 크기(`--tbl-font`, 표 머리의 가−/가+)가 따로 있어서
   * rem 만으로도 모자란다 — **표 글자 크기 × 배수 + 여백**과 저장값(84px 바닥) 중 큰 쪽.
   */
  const widthOf = (key: string, px: number): string =>
    NUM_EM[key]
      ? `max(${Math.max(minOf(key), px)}px, calc(var(--tbl-font, 0.78rem) * ${NUM_EM[key]} + 16px))`
      : `${Math.max(minOf(key), px)}px`;
  return {
    styleOf: (key: string, fallbackPx?: number) =>
      mine[key]
        ? /* 예전에 저장된 너무 좁은 값도 여기서 올려 준다 */
          { width: widthOf(key, mine[key]) }
        : Object.keys(mine).length > 0
          ? /* 이름 칸은 어느 표든 넓어야 한다 — 부르는 쪽이 안 정했을 때의 기본 */
            { width: widthOf(key, fallbackPx ?? (key === "name" || key === "stk_nm" ? 170 : 84)) }
          : {},
    begin,
    clear,
    customized: Object.keys(mine).length > 0,
    reset,
  };
}

/**
 * 머리 칸 오른쪽 가장자리의 손잡이.
 *
 * `<th>` 안에 넣는다 — `position: relative` 인 `<th>` 기준으로 오른쪽 끝에 붙는다.
 * 두 번 누르면 그 칸만 원래대로 돌아간다(한 칸만 잘못 끌었을 때 전부 되돌릴 이유는 없다).
 */
export function ColumnGrip({ cw, k }: { cw: ColumnWidthsApi; k: string }) {
  /*
   * ⚠️ **스크롤 차단은 네이티브 non-passive 로 걸어야 한다** (2026-08-25 — 폰 후속).
   *
   * 「PC 는 되는데 폰은 아무리 끌어도 안 된다」의 원인. CSS `touch-action: none` 을
   * 믿고 있었는데, 표가 가로 스크롤 컨테이너 안이라 브라우저가 제스처를 스크롤로
   * 가져가는 경우가 남았다. `touchstart` 에서 `preventDefault()` 를 부르는 게 확실한
   * 차단인데 — **React 는 touch 리스너를 passive 로 붙인다.** passive 리스너의
   * preventDefault 는 조용히 무시된다(콘솔 경고만 나고 스크롤은 그대로 시작된다).
   * 그래서 React 를 거치지 않고 ref 로 직접, `{ passive: false }` 로 붙인다.
   */
  const ref = useRef<HTMLSpanElement>(null);
  /**
   * **누른 자리와 시각** — 끈 것과 그냥 누른 것을 가른다 (2026-09-11).
   *
   * 벤티지: "표에서 쌍끌이 누르면 쌍끌이애들이 위로 와야되는데 … 표가 작동을 안하는듯".
   *
   * 손잡이는 머리 칸을 덮고 앉아 `pointerdown` 에서 `preventDefault` + `stopPropagation`
   * 을 해서 **머리 칸의 정렬 클릭을 통째로 먹는다.** 폰(coarse)에서는 손잡이가 22px 에
   * 오른쪽으로 6px 더 나와 있어서, 「쌍끌이」처럼 **좁은 칸은 누를 수 있는 자리가 거의 다
   * 손잡이**다 — 아무리 눌러도 정렬이 안 걸린다.
   *
   * 끌기는 그대로 두고, **안 움직인 누름은 정렬로 넘긴다.** 5px 안·400ms 안이면 머리 칸을
   * 대신 눌러 준다. 좁은 칸 전부가 같이 풀린다.
   */
  const down = useRef<{ x: number; y: number; t: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const block = (e: TouchEvent) => e.preventDefault();
    el.addEventListener("touchstart", block, { passive: false });
    return () => el.removeEventListener("touchstart", block);
  }, []);

  return (
    <span
      ref={ref}
      className="col-grip"
      role="separator"
      aria-label="칸 너비 조절"
      title="끌어서 칸 너비 조절"
      /*
        머리 칸(th)이 열 순서 드래그로 draggable 일 수 있다 — 손잡이에서 시작된
        끌기가 열 이동으로 새면 폭을 조절하려다 열이 옮겨진다. 여기서 자른다.
      */
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        // 머리 칸을 누르면 정렬이 걸리는 표가 많다 — 손잡이는 그 클릭을 막는다
        e.preventDefault();
        e.stopPropagation();
        /*
         * ⚠️ **포인터를 붙잡는다** (2026-08-25, 아이디어노트 4).
         *
         * 폰에서 드래그가 안 됐다. 표가 가로 스크롤 컨테이너(`data-table-wrap`) 안에
         * 있어서, 손가락을 끌면 **브라우저가 그 제스처를 스크롤로 가져가** pointermove 가
         * 우리한테 안 왔다. `touch-action: none` 만으로는 부족했다 — capture 를 걸어야
         * 이후의 move/up 이 손잡이로 온다.
         *
         * ⚠️ try/catch 다 — `?.` 가 아니라. capture 는 **실패할 수 있는 호출**이고
         * (활성 포인터가 아니면 NotFoundError 를 던진다), 여기서 던지면 아래
         * `begin()` 이 통째로 안 돌아 「드래그가 안 된다」가 됐다. capture 는
         * 스크롤 방지용 보강일 뿐이라, 실패해도 드래그 자체는 시작해야 한다.
         */
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* capture 실패 — 데스크톱 마우스는 capture 없이도 잘 끌린다 */
        }
        const th = (e.target as HTMLElement).closest("th");
        down.current = { x: e.clientX, y: e.clientY, t: Date.now() };
        cw.begin(k, e.clientX, th?.getBoundingClientRect().width ?? 100);
      }}
      onPointerUp={(e) => {
        const d = down.current;
        down.current = null;
        if (!d) return;
        const moved = Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y);
        /* 안 움직였으면 끈 게 아니라 **누른** 것이다 — 머리 칸의 정렬로 넘긴다 (위 주석) */
        if (moved < 5 && Date.now() - d.t < 400) {
          (e.currentTarget as HTMLElement).closest("th")?.click();
        }
      }}
      onPointerCancel={() => {
        down.current = null;
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        cw.clear(k);
      }}
    />
  );
}
