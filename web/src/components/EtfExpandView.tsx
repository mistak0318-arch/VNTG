import { useCallback, useEffect, useState } from "react";
import { api, fmtNum, type EtfExpand } from "../api";
import { WatchStar } from "../useWatchedCodes";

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

  const load = useCallback(() => {
    setBusy(true);
    setErr("");
    api
      .etfExpand(group)
      .then(setD)
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  }, [group]);

  useEffect(() => {
    load();
  }, [load]);

  if (err) return <div className="error-banner">펼치지 못했습니다 — {err}</div>;
  if (!d) return <div className="empty">ETF 구성종목을 받는 중…</div>;
  if (d.etfs.length === 0) {
    return (
      <div className="page-note">
        {d.empty ?? `「${group}」 그룹이 비어 있습니다.`} 종목 검색에서 ETF 를 찾아 이 그룹에 담으면
        여기에 편입 종목이 펼쳐집니다.
      </div>
    );
  }

  return (
    <div className="etx">
      <div className="etx-bar">
        <span className="pt-n">
          {d.etfs.length}개 ETF · 구성종목은 <b>상위 10종목</b>(비중 순)입니다 — 전량이 아닙니다
        </span>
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
        포털은 쓰지 않는다. 이 화면은 `.sheet` 안이 아니라 `container-type` 에 갇히지
        않는다(2026-11-30 에 당한 것은 시트 쪽이었다).
      */}
      <button
        type="button"
        className={`etx-fab${busy ? " busy" : ""}`}
        onClick={load}
        disabled={busy}
        title={busy ? "받는 중…" : "ETF 구성종목·시세 새로고침"}
        aria-label="ETF 구성종목 새로고침"
      >
        ↻
      </button>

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

          {e.error && <div className="page-note etx-err">{e.error}</div>}

          {/*
            **값이 없는 줄은 왜 없는지 말한다** (2026-12-02 — 벤티지: "등락률이 어떤 건
            나오고 어떤건 안나오고"). 「RISE …채권혼합50」의 국고채·통안채가 전부 `-` 였다.
            버그가 아니라 **우리가 주식 시세만 받는다**는 뜻인데, 그냥 `-` 만 넷 떠 있으면
            고장으로 보인다. 몇 줄이 그런지 세어 적는다.
          */}
          {(() => {
            const none = e.items.filter((c) => c.price === null).length;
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
                  <th className="num">현재가</th>
                  <th className="num">등락률</th>
                  <th className="num">거래대금(억)</th>
                </tr>
              </thead>
              <tbody>
                {e.items.map((c) => (
                  <tr key={c.code} className="clickable-row" onClick={() => onSelectStock?.(c.code, c.name)}>
                    <td className="sticky-col">
                      <WatchStar code={c.code} />
                      {c.name}
                    </td>
                    <td className="num etx-w">{c.weight === null ? "-" : `${c.weight.toFixed(1)}%`}</td>
                    <td className="num">{c.price === null ? "-" : fmtNum(c.price)}</td>
                    <td className={`num ${cls(c.rate)}`}>{pct(c.rate)}</td>
                    <td className="num pt-n">{c.tv === null ? "-" : fmtNum(c.tv)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}

      <div className="table-note">{d.note}</div>
    </div>
  );
}
