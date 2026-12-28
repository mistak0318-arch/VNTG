import { useEffect, useRef, useState } from "react";
import { api, normalizeStockCode, type StockSearchResult } from "../api";
import { RECENT_COMPACT, useRecentStocks, type RecentStock } from "../useRecentStocks";
import { useListKeys } from "../useListKeys";

/**
 * 종목 검색칸 — **누르면 최근 본 종목이 먼저 내려온다** (2026-09-04).
 *
 * 벤티지: "커서 올라가면 그 밑에 아래로 해서 최근 조회한 종목 나올 수 있게 해 줄래,
 * 매번 종목명 치기가 귀찮잖아. 다른 데 종목 검색하는 인풋 박스도 포커스되면 밑에
 * 박스 내려오면서 보이게끔."
 *
 * 이 규칙은 원래 **맨 위 종목 바로가기**(`QuickStockSearch`)에만 있었다. 같은 동작을
 * 화면마다 다시 짜면 어디는 되고 어디는 안 되는 상태가 된다 — 그래서 그 동작만 떼어
 * 여기 하나로 두고, 종목을 고르는 자리들이 이걸 쓴다.
 *
 * ## 두 목록을 같이 안 띄운다
 *
 * 아무것도 안 쳤을 때는 **최근 본 종목**, 글자를 치면 그때부터 **검색 결과**가 그 자리를
 * 쓴다. 둘이 같이 뜨면 어느 쪽을 누르는지 헷갈린다(QuickStockSearch 가 정한 규칙 그대로).
 *
 * ## 고르면 최근 목록에 쌓인다
 *
 * 그래야 다음에 열었을 때 바로 있다. 쌓는 곳은 `useRecentStocks` 하나라 어느 화면에서
 * 골랐든 모든 검색칸이 같은 목록을 본다.
 */
export function StockSearchBox({
  placeholder = "종목명 또는 6자리 코드",
  onPick,
  clearOnPick = true,
  autoFocus = false,
  disabled = false,
  note,
  blocked,
  limit = 8,
}: {
  placeholder?: string;
  onPick: (code: string, name: string) => void;
  /** 고른 뒤 입력칸을 비울까. 관심종목 담기처럼 계속 담는 자리는 비우는 게 맞다 */
  clearOnPick?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  /**
   * 줄 끝에 붙일 한마디 — 「이미 담김」처럼. 돌려주면 그 줄은 **못 누른다.**
   * 화면마다 사정이 달라서(관심종목은 중복, 원장은 이미 있는 것) 판단은 부르는 쪽이 한다.
   */
  note?: (code: string, name: string) => string | null;
  /**
   * 그 줄을 **못 누르게 할지** (2026-10-07). 안 주면 예전처럼 `note` 가 있으면 막는다.
   *
   * ⚠️ 원래는 `note` 하나가 「알림」과 「막기」를 겸했다. 그래서 관심종목 화면에서
   * **다른 그룹에 담긴 종목이 전부 회색**이 돼 더 담을 수가 없었다 — 정작 종목 상세의
   * 별표(`WatchAddSheet`)로는 여러 그룹에 담겼으니 같은 앱이 두 말을 한 셈이다.
   * 둘을 갈라 두면 「알려 주되 막지는 않는다」가 된다.
   */
  blocked?: (code: string, name: string) => boolean;
  /** 검색 결과를 몇 줄까지 — 미니창은 검색이 본업이라 길게 편다 (2026-12-28) */
  limit?: number;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<StockSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const recent = useRecentStocks();

  /*
   * ⚠️ **늦게 온 옛 대답이 새 대답을 덮었다** (2026-09-08 — 벤티지 "주문메뉴에서 종목 검색하고
   * 아래에 나오는 검색 결과가 안 나올 때도 있고 이상하네. 딜레이가 있는 듯").
   *
   * 예전엔 요청마다 `setResults` 를 그냥 불렀다. 「하이닉스」를 치면 250ms 마다 요청이 나가는데
   * 응답이 순서대로 온다는 보장이 없다 — 「하이」의 대답이 「하이닉스」의 대답보다 **늦게**
   * 도착하면 맞는 목록이 옛 목록으로 덮이고, 「하」처럼 짧은 글자의 빈 결과가 마지막에 오면
   * 목록이 통째로 사라진다. 그게 「안 나올 때도 있다」의 정체다.
   *
   * 그래서 셋을 고쳤다:
   *   · **번호표**(`seq`) — 마지막으로 보낸 요청의 대답만 화면에 올린다
   *   · **덮지 않는다** — 새 글자를 치는 동안 옛 목록을 지우지 않는다(깜빡임이 사라진다).
   *     실패해도 지우지 않는다 — 한 번 튄 조회 때문에 목록이 비면 안 나온 것처럼 보인다
   *   · **한 번 받은 글자는 기억한다** — 지웠다 다시 치거나 한 글자 지울 때 즉시 뜬다
   */
  const seq = useRef(0);
  const cache = useRef(new Map<string, StockSearchResult[]>());
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    const cached = cache.current.get(q);
    if (cached) {
      setResults(cached);
      setSearching(false);
      return;
    }
    const my = ++seq.current;
    setSearching(true);
    const t = setTimeout(() => {
      void api
        .searchStocks(q)
        .then((r) => {
          const rows = r.results.slice(0, limit);
          cache.current.set(q, rows);
          if (my !== seq.current) return; // 지나간 요청 — 화면은 더 새 글자를 보고 있다
          setResults(rows);
          setSearching(false);
        })
        .catch(() => {
          if (my !== seq.current) return;
          setSearching(false);
        });
    }, 180);
    return () => clearTimeout(t);
  }, [query, limit]);

  /*
   * 바깥을 누르면 닫는다. blur 로 닫으면 **목록의 항목을 누르는 순간**에도 닫혀서
   * 클릭이 먹지 않는다 — 그 버그를 피하려고 문서 클릭을 본다.
   */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function pick(code: string, name: string) {
    const c = normalizeStockCode(code);
    recent.push(c, name);
    setOpen(false);
    setResults([]);
    if (clearOnPick) setQuery("");
    else setQuery(name);
    onPick(c, name);
  }

  /* 드롭다운은 짧게 — 저장 상한이 30 으로 늘어 그대로 펴면 화면을 덮는다 (2026-09-22) */
  const recentShown = recent.recent.slice(0, RECENT_COMPACT);
  const showRecent = open && !query.trim() && recentShown.length > 0;
  const showResults = open && results.length > 0;
  /* 아직 아무것도 못 받았을 때 — 빈 화면은 「없다」로 읽힌다. 「찾는 중」이라고 말한다 */
  const showBusy = open && Boolean(query.trim()) && results.length === 0 && searching;
  /* 정말 받아 봤는데 빈 것만 「없다」고 한다 — 조회 실패를 「없다」로 읽히게 하지 않는다 */
  const showNone = open && !searching && results.length === 0 && cache.current.get(query.trim())?.length === 0;

  /*
   * 최근 목록과 검색 결과가 **동시에는 안 뜨므로** 훅 하나를 같이 쓴다 — 어느 쪽이
   * 떠 있든 지금 보이는 목록(`activeList`)이 그 자리를 채운다. **막힌 줄**(`isBlocked`)은
   * 클릭이 안 되므로 방향키로 짚어 엔터를 눌러도 건너뛴다 — 두 길이 같아야 한다.
   */
  const activeList: (RecentStock | StockSearchResult)[] = showRecent
    ? recentShown
    : showResults
      ? results
      : [];
  /** 막혔나 — `blocked` 가 있으면 그것이, 없으면 예전처럼 `note` 의 유무가 정한다 */
  const isBlocked = (code: string, name: string): boolean =>
    blocked ? blocked(normalizeStockCode(code), name) : Boolean(note?.(normalizeStockCode(code), name));
  const keys = useListKeys(
    activeList,
    (r) => {
      if (isBlocked(r.code, r.name)) return;
      pick(r.code, r.name);
    },
    { itemClass: "ssb-pick", onEscape: () => setOpen(false) },
  );

  return (
    <div className="ssb" ref={boxRef}>
      <input
        className="ord-in ssb-input"
        type="text"
        inputMode="search"
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder}
        value={query}
        /*
         * ⚠️ 치면 다시 연다 (2026-12-14 — 벤티지: "하나 추가하고 다음에 또 추가하려니깐 검색이 안되네").
         * 고르면 `pick` 이 목록을 닫는데 **커서는 칸에 남는다**. 여는 게 onFocus 뿐이라 이어서 치면
         * 포커스가 다시 안 일어나 목록이 영영 닫힌 채였다 — 연달아 담는 자리(전광판 편집·관심종목)가 다 걸렸다.
         */
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        {...keys.inputProps}
      />

      {showRecent && (
        <div className="ssb-drop" role="listbox">
          <div className="ssb-head">
            최근 본 종목
            <button type="button" onClick={() => recent.clear()} title="목록 비우기">
              비우기
            </button>
          </div>
          {/*
            ⚠️ 최근 목록은 `note` 를 아예 안 봤다 — 방향키로는 막히는데 **마우스로는 눌렸다.**
            한 상자가 두 말을 하면 안 된다. 검색 결과와 같은 규칙으로 맞춘다 (2026-10-07).
          */}
          {recentShown.map((r, i) => (
            <div className="ssb-row" key={r.code}>
              <button
                type="button"
                {...keys.itemProps(i)}
                disabled={isBlocked(r.code, r.name)}
                onClick={() => pick(r.code, r.name)}
              >
                <b>{r.name}</b>
                <span>{r.code}</span>
                {note?.(normalizeStockCode(r.code), r.name) && (
                  <small>{note(normalizeStockCode(r.code), r.name)}</small>
                )}
              </button>
              {/* 잘못 눌러 들어간 것을 뺄 길이 없으면 목록이 지저분해진다 */}
              <button
                type="button"
                className="ssb-del"
                onClick={() => recent.remove(r.code)}
                title="이 종목만 목록에서 빼기"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {showBusy && (
        <div className="ssb-drop">
          <div className="ssb-busy">찾는 중…</div>
        </div>
      )}

      {showNone && (
        <div className="ssb-drop">
          <div className="ssb-busy">검색 결과가 없습니다</div>
        </div>
      )}

      {showResults && (
        <div className="ssb-drop" role="listbox">
          {results.map((r, i) => {
            const n = note?.(normalizeStockCode(r.code), r.name) ?? null;
            return (
              <button
                type="button"
                key={r.code}
                disabled={isBlocked(r.code, r.name)}
                onClick={() => pick(r.code, r.name)}
                {...keys.itemProps(i)}
              >
                <b>{r.name}</b>
                <span>{r.code}</span>
                <small>{n ?? r.marketName}</small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
