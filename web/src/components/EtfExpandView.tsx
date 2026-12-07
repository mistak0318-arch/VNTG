import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { api, fmtNum, type EtfExpand } from "../api";
import { WatchStar } from "../useWatchedCodes";
import { useFabDrag } from "../useFabDrag";
import { splitEtfPages } from "../etfPages";
import { YahooChartSheet, type ChartTarget } from "./overview/YahooChartSheet";

/**
 * **ETF 펼치기** (2026-12-02 — 벤티지: "관심종목에 etf 펼치기 … etf 추가하면 etf 편입
 * 종목들 아래에 쭉 나열해 줄 수 있나? 내가 키움에서 이런식으로 종목을 보고있거든").
 *
 * 키움 관심종목의 그 모양을 그대로 옮긴다 — **노란 띠**에 「반도체 (TIGER 반도체TOP10)」,
 * 그 아래로 삼성전자·SK하이닉스… 가 현재가·등락률·거래대금과 함께 쭉.
 *
 * ## 왜 띠가 노란가
 *
 * 벤티지가 그렇게 쓰고 있어서다. 이 앱에서 색은 보통 **등락**이 쓰는 자리라 함부로 못
 * 쓰는데, 이 띠는 **값이 아니라 칸막이**다 — 숫자가 아니므로 빨강·파랑과 안 싸운다.
 * 노랑은 테마에도 안 쓰고 있어서 이 화면에서 「여기서 묶음이 바뀐다」는 뜻으로만 읽힌다.
 *
 * ## 전량이 아니다
 *
 * 구성종목은 **네이버 상위 10종목**(비중 순)이다. 「이 ETF 를 사면 사실상 무엇을
 * 사는 건가」에는 충분하지만 전체가 아니므로, 화면이 그렇게 적는다. 없는 것을 다
 * 있는 척하면 안 된다.
 */

function pct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}
function cls(v: number | null): string {
  if (v === null || !Number.isFinite(v) || v === 0) return "";
  return v > 0 ? "up" : "down";
}

/**
 * **ETF 펼치기는 그룹마다 따로 기억한다** (2026-12-07 — 벤티지: "ETF 펼치기는 모든 관심 종목에서").
 * 어느 그룹에서든 펼칠 수 있게 되면서, 켠 상태를 한 값으로 두면 ETF 그룹에서 켠 것이 종목 그룹까지
 * 펼쳐 버린다. 켠 그룹 이름들을 한 자루에 담는다. 관심종목 화면과 시세분석이 **같은 자루**를 본다.
 */
export const ETF_OPEN_KEY = "vntg.etfOpenGroups";
export function etfOpenGroups(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(ETF_OPEN_KEY) ?? "null");
    if (Array.isArray(raw)) return new Set(raw.filter((x): x is string => typeof x === "string"));
    /* 옛 저장(한 값)에서 옮긴다 — 그땐 ETF 그룹 하나뿐이었다 */
    return localStorage.getItem("vntg.watch.etfExpand") === "1" || localStorage.getItem("vntg.scr.etfOpen") === "1"
      ? new Set(["ETF"])
      : new Set();
  } catch {
    return new Set();
  }
}
export function setEtfOpenGroup(group: string, on: boolean): Set<string> {
  const s = etfOpenGroups();
  if (on) s.add(group);
  else s.delete(group);
  try {
    localStorage.setItem(ETF_OPEN_KEY, JSON.stringify([...s]));
  } catch {
    /* 못 적어도 이번 화면에서는 그대로 */
  }
  return s;
}

export function EtfExpandView({
  group,
  onSelectStock,
}: {
  group: string;
  onSelectStock?: (code: string, name: string) => void;
}) {
  const [d, setD] = useState<EtfExpand | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  /* 미국 구성종목은 해외종목 시트로 연다 (2026-12-07) */
  const [usChart, setUsChart] = useState<ChartTarget | null>(null);

  /*
   * **두 번에 나눠 받는다** (2026-12-04 — ETF 39개에서 「키움이 20초 안에 응답하지 않았다 (ka10095)」).
   * ① 그룹 전체의 **구성종목만**(키움 0회, 네이버 6시간 캐시) → 쪽을 나눈다(`splitEtfPages`, 200종목씩).
   * ② **지금 쪽의 ETF 만** 시세까지 → ka10095 네 번 안. 쪽을 넘기면 그 쪽만 다시 받는다.
   */
  const [sk, setSk] = useState<EtfExpand | null>(null);
  const [page, setPage] = useState(0);
  useEffect(() => {
    let alive = true;
    setSk(null);
    setD(null);
    setPage(0);
    setErr("");
    api
      .etfExpand(group, false)
      .then((r) => alive && setSk(r))
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [group]);
  const pages = useMemo(() => (sk ? splitEtfPages(sk.etfs) : null), [sk]);
  const pageAt = pages ? Math.min(page, Math.max(0, pages.length - 1)) : 0;
  const pageCodes = pages?.[pageAt]?.map((e) => e.code).join(",") ?? "";

  const load = useCallback(() => {
    if (!pageCodes) return;
    setBusy(true);
    setErr("");
    api
      .etfExpand(group, true, pageCodes.split(","))
      .then(setD)
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  }, [group, pageCodes]);

  useEffect(() => {
    load();
  }, [load]);

  const pager = (bottom: boolean) =>
    pages && pages.length > 1 ? (
      <span className={`scr-etf-pages${bottom ? " bottom" : ""}`}>
        {pages.map((pg, k) => (
          <button
            key={k}
            type="button"
            className={`filter-btn${k === pageAt ? " active" : ""}`}
            onClick={() => {
              setPage(k);
              if (bottom) window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            title={`${k + 1}쪽 — ${pg.map((e) => e.name).join(" · ")}`}
          >
            {k + 1}쪽
          </button>
        ))}
      </span>
    ) : null;

  /*
   * 끌어 옮기기 — **아래 `if` 들보다 위에 있어야 한다.** 훅은 렌더마다 같은 수로 불려야
   * 하는데, 빈 그룹이면 아래에서 일찍 돌아가 버린다.
   *
   * 받는 중에는 눌러도 아무 일도 안 하게 막는다 — `disabled` 로 막으면 **끄는 것까지**
   * 막힌다(포인터 이벤트가 안 온다).
   */
  const fab = useFabDrag("vntg.etx.fabPos", () => {
    if (!busy) load();
  });

  if (err) return <div className="error-banner">펼치지 못했습니다 — {err}</div>;
  if (sk && sk.etfs.length === 0) {
    return (
      <div className="page-note">
        {sk.empty ?? `「${group}」 그룹에 담긴 ETF 가 없습니다.`} 종목 검색에서 ETF 를 찾아 이 그룹에 담으면
        여기에 편입 종목이 펼쳐집니다 — 그룹 안의 일반 종목은 펼치기에서 빠집니다.
      </div>
    );
  }
  if (!d) return <div className="empty">ETF 구성종목을 받는 중…</div>;
  const totalEtfs = sk?.etfs.length ?? d.etfs.length;

  return (
    <div className="etx">
      <div className="etx-bar">
        <span className="pt-n">
          {totalEtfs}개 ETF{pages && pages.length > 1 ? ` · ${pageAt + 1}/${pages.length}쪽` : ""}
          {busy ? " · 받는 중…" : ""} · 구성종목은 <b>상위 10종목</b>(비중 순)입니다 — 전량이 아닙니다
        </span>
        {/*
          **제자리로** — 꾹 누르기를 끌기 시작에 쓰면서 길게 누르기가 비지 않았다.
          자주 쓰는 것이 아니므로 위쪽에 둔다(단추를 옮겨 둔 동안에만 보인다).
        */}
        {pager(false)}
        {fab.moved && (
          <button type="button" className="filter-btn etx-reset" onClick={fab.reset}>
            ↻ 단추 제자리로
          </button>
        )}
      </div>

      {/*
        **새로고침은 오른쪽 아래로** (2026-12-02 — 벤티지: "스크롤 내릴때 새로고침 버튼이
        맨 위에 있어서 불편한데").

        ETF 38개가 쭉 펼쳐지는 화면이라 맨 위로 되감아야 누를 수 있었다. 값이 멈춰
        있는 화면이므로 **누르는 일이 잦다** — 손가락 자리에 있어야 한다.

        ## 구석에 바로 놓지 않는다

        오른쪽 아래 구석은 비어 있지 않다. 데스크톱은 시스 도우미(`.sys-fab`)가 쓰고,
        폰에서는 **메뉴 버튼(`.corner-toggle`)이 끌려서 올 수 있도록 네 모서리를 비워
        둔다**(2026-09-03). 그래서 한 칸 위에 쌓는다 — 자세한 좌표는 `.etx-fab` 주석에.

        `z-index` 는 시스(60)보다 **아래인 59** — 시스 패널이 열리면 그쪽이 덮어야 한다.

        ## 포털로 내보낸다 (2026-12-02 두 번째 — 벤티지: "잘린다")

        폰에서 **단추의 오른쪽 절반이 화면 밖으로 나갔다.** `right: 1rem` 인데 가장자리에
        걸렸다는 것은 `position: fixed` 가 뷰포트가 아니라 **어느 조상을 기준으로 잡혔다**는
        뜻이다 — 11/30 에 시트에서 당한 것과 같은 종류다(`container-type`·`transform`·
        `contain`·`filter` 중 무엇이든 조상에 있으면 fixed 를 가둔다).

        데스크톱 에뮬레이터에서는 재현되지 않아 범인을 못 짚었다. 그래서 **범인을 찾는
        대신 갇힐 자리를 없앴다** — `body` 로 내보내면 어떤 조상이 무엇을 걸든 상관없다.

        ## 끌어서 옮긴다

        자리를 `localStorage` 에 **비율로** 적는다(`useFabDrag`). 겹치거나 가리는 자리는
        벤티지가 직접 옮긴다 — 시스도 2026-09-03 에 같은 이유로 그렇게 했다.
      */}
      {createPortal(
        <button
          ref={fab.ref}
          type="button"
          className={`etx-fab${busy ? " busy" : ""}${fab.dragging ? " dragging" : ""}`}
          style={fab.style}
          {...fab.handlers}
          /* 끌고 난 직후의 `click` 은 `useFabDrag` 가 걸러 낸다 — 여기선 받지 않는다 */
          aria-busy={busy}
          title={busy ? "받는 중…" : "ETF 구성종목·시세 새로고침 (꾹 눌러서 끌면 자리를 옮깁니다)"}
          aria-label="ETF 구성종목 새로고침"
        >
          ↻
        </button>,
        document.body,
      )}

      {d.etfs.map((e) => (
        <section key={e.code} className="etx-blk">
          {/* 노란 띠 — 값이 아니라 칸막이다 (위 주석) */}
          <div className="etx-head">
            <button
              type="button"
              className="etx-head-name"
              onClick={() => onSelectStock?.(e.code, e.name)}
              title={[e.issuer, e.baseIndex, e.fee !== null ? `총보수 ${e.fee}%` : null].filter(Boolean).join(" · ")}
            >
              {e.name}
            </button>
            {e.rate !== null && (
              <span className={`etx-head-rate ${cls(e.rate)}`}>
                {pct(e.rate)}
                {e.price !== null && <i> {fmtNum(e.price)}</i>}
              </span>
            )}
          </div>

          {/*
            **띠 밑 한 줄** (2026-12-02 — 벤티지: "이 칸이 안 맞네 … 다른 정보로 채워든가").
            운용사·기초지수·총보수·괴리는 서버가 이미 보내 주는데 `title` 툴팁에만 숨어
            있었다. 폰에서는 안 보이는 자리다 — 꺼내 놓는다.
          */}
          {(() => {
            const bits = [
              e.issuer,
              e.baseIndex,
              e.fee !== null ? `보수 ${e.fee}%` : null,
              e.deviation !== null ? `괴리 ${e.deviation > 0 ? "+" : ""}${e.deviation.toFixed(2)}%` : null,
              e.tv !== null ? `거래대금 ${fmtNum(e.tv)}억` : null,
            ].filter(Boolean);
            return bits.length > 0 ? <div className="etx-meta">{bits.join(" · ")}</div> : null;
          })()}

          {e.error && <div className="page-note etx-err">{e.error}</div>}

          {/*
            **값이 없는 줄은 왜 없는지 말한다** (2026-12-02 — 벤티지: "등락률이 어떤 건
            나오고 어떤건 안나오고"). 「RISE …채권혼합50」의 국고채·통안채가 전부 `-` 였다.
            버그가 아니라 **우리가 주식 시세만 받는다**는 뜻인데, 그냥 `-` 만 넷 떠 있으면
            고장으로 보인다. 몇 줄이 그런지 세어 적는다.
          */}
          {(() => {
            const none = e.items.filter((c) => c.price === null && !c.us).length;
            return none > 0 ? (
              <div className="table-note etx-none">
                {none}종목은 값이 비어 있습니다 — <b>채권·현금성 자산</b>입니다. 우리는 주식
                시세만 받으므로 이 줄들은 현재가·등락률이 없습니다.
              </div>
            ) : null;
          })()}

          {e.items.length > 0 && (
            <table className="data-table etx-table">
              <thead>
                <tr>
                  <th className="sticky-col">종목명</th>
                  <th className="num">비중</th>
                  <th className="num">등락률</th>
                  <th className="num">현재가</th>
                  <th className="num">거래대금(억)</th>
                </tr>
              </thead>
              <tbody>
                {e.items.map((c) => (
                  <tr
                    key={c.code}
                    className="clickable-row"
                    onClick={() =>
                      c.us
                        ? setUsChart({ kind: "usStock", symbol: c.code, label: c.name, hintRate: c.rate })
                        : onSelectStock?.(c.code, c.name)
                    }
                  >
                    <td className="sticky-col" title={c.us ? `${c.code} · ${c.name}` : c.name}>
                      <span className="etx-row-name">
                        {c.us ? <span className="etx-us" title="미국 종목 — 시세는 야후(달러)">🇺🇸</span> : <WatchStar code={c.code} />}
                        <span className="etx-nm">{c.us ? c.code : c.name}</span>
                      </span>
                    </td>
                    <td className="num etx-w">{c.weight === null ? "-" : `${c.weight.toFixed(1)}%`}</td>
                    <td className={`num ${cls(c.rate)}`}>{pct(c.rate)}</td>
                    <td className="num">
                      {c.price === null ? "-" : <b className={`scr-px ${cls(c.rate)}`}>{c.us ? `$${c.price.toFixed(2)}` : fmtNum(c.price)}</b>}
                    </td>
                    <td className="num pt-n">{c.tv === null ? "-" : fmtNum(c.tv)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}

      {pager(true)}
      <div className="table-note">{d.note}</div>
      {usChart && createPortal(<YahooChartSheet target={usChart} onClose={() => setUsChart(null)} />, document.body)}
    </div>
  );
}
