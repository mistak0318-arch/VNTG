import { useEffect, useMemo, useRef, useState } from "react";
import { api, type XrayEvent } from "../api";
import { useMarketOpen } from "../useLive";

/**
 * **X-Ray — 외국계 창구 순간체결** (2026-12-20, 벤티지: 책 「솔고바이오-2」 "xray? 기능이 뭐야? 우리도 구현할 수 있나").
 *
 * 거래원 실시간(0F)의 창구별 누적이 프레임마다 얼마나 늘었나를 서버가 센다. 「몇 시 몇 분, 어느 외국계 창구가, 몇 주」.
 * `code` 가 있으면 종목상세 거래원 탭용(그 종목만, 짧게), 없으면 시세분석의 전 종목 목록이다.
 * 실시간을 물고 있는 종목(관심종목·거래대금 상위 등)만 잡힌다 — 키움 X-Ray 처럼 전 종목은 아니다.
 */

const hms = (t: string) => `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;

function won(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${(v / 1e8).toFixed(a >= 1e10 ? 0 : 1)}억`;
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString()}만`;
  return `${Math.round(v).toLocaleString()}원`;
}

const MINS = [
  { v: 30_000_000, label: "3천만+" },
  { v: 100_000_000, label: "1억+" },
  { v: 500_000_000, label: "5억+" },
];

export function XrayPanel({
  code,
  onSelectStock,
}: {
  code?: string;
  onSelectStock?: (code: string, name: string) => void;
}) {
  const one = Boolean(code);
  const [min, setMin] = useState(one ? 0 : 30_000_000);
  const [side, setSide] = useState<0 | 1 | -1>(0);
  const [data, setData] = useState<{
    live: boolean;
    events: XrayEvent[];
    names: Record<string, string>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const marketOpen = useMarketOpen();
  const gen = useRef(0);
  /*
   * **종목 하나일 땐 접힌다 — 기본 접힘** (2026-12-21 — 벤티지: "보드의 거래원에서 X-Ray 부분 접을 수 있게 해줘 아래가
   * 안보이잖아. 기본 접힘 설정으로 해줘"). 연 상태는 기기에 기억한다. 접혀 있어도 건수는 머리줄에 보인다.
   */
  const [open, setOpen] = useState(
    () => !one || localStorage.getItem("vntg.xray.open") === "1",
  );
  const toggle = () =>
    setOpen((v) => {
      localStorage.setItem("vntg.xray.open", v ? "0" : "1");
      return !v;
    });

  useEffect(() => {
    const my = ++gen.current;
    const load = () =>
      api
        .xray(code, min)
        .then((r) => {
          if (gen.current === my) {
            setData(r);
            setError(null);
          }
        })
        .catch((e: Error) => {
          if (gen.current === my) setError(e.message);
        });
    void load();
    if (!marketOpen) return;
    const t = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load();
    }, 5000);
    return () => clearInterval(t);
  }, [code, min, marketOpen]);

  const events = useMemo(
    () => (data?.events ?? []).filter((e) => side === 0 || e.side === side),
    [data, side],
  );

  /* 전 종목 목록일 때 — 종목별로 모아 순매수 금액 순. 「지금 외국계가 어디로 들어가나」를 한눈에 */
  const byStock = useMemo(() => {
    if (one || !data) return [];
    const m = new Map<
      string,
      {
        code: string;
        buy: number;
        sell: number;
        n: number;
        last: string;
        brokers: Set<string>;
      }
    >();
    for (const e of data.events) {
      const r = m.get(e.code) ?? {
        code: e.code,
        buy: 0,
        sell: 0,
        n: 0,
        last: e.at,
        brokers: new Set<string>(),
      };
      const v = e.qty * e.price;
      if (e.side > 0) r.buy += v;
      else r.sell += v;
      r.n += 1;
      if (e.at > r.last) r.last = e.at;
      if (!e.broker.startsWith("외국계")) r.brokers.add(e.broker);
      m.set(e.code, r);
    }
    return [...m.values()]
      .sort((a, b) => Math.abs(b.buy - b.sell) - Math.abs(a.buy - a.sell))
      .slice(0, 20);
  }, [data, one]);

  if (error && !data) return <div className="error-banner">{error}</div>;
  if (!data) return <div className="page-note">불러오는 중…</div>;

  const nameOf = (c: string) => data.names[c] ?? c;

  return (
    <div className={`xr${one ? " xr-one" : ""}`}>
      <div className="tape-bar">
        {one ? (
          <button
            type="button"
            className="xr-title xr-fold"
            onClick={toggle}
            title={open ? "접기" : "펼치기"}
          >
            {open ? "▾" : "▸"} X-Ray · 외국계 순간체결
          </button>
        ) : null}
        {open && (
          <div className="tape-seg">
            {([0, 1, -1] as const).map((s) => (
              <button
                key={s}
                className={side === s ? "on" : ""}
                onClick={() => setSide(s)}
              >
                {s === 0 ? "전체" : s > 0 ? "매수" : "매도"}
              </button>
            ))}
          </div>
        )}
        {!one && (
          <div className="tape-seg">
            {MINS.map((m) => (
              <button
                key={m.v}
                className={min === m.v ? "on" : ""}
                onClick={() => setMin(m.v)}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
        <span className="tape-meta">{events.length}건</span>
      </div>

      {!open ? null : events.length === 0 ? (
        <div className="empty">
          {data.live
            ? "아직 외국계 창구로 들어온 순간체결이 없어요."
            : "장 시간에 쌓여요 — 서버가 다시 뜨면 비어요(메모리에만 담아요)."}
        </div>
      ) : (
        <div className={one ? "" : "tape-grid"}>
          {!one && (
            <section>
              <div className="tape-sub">종목별 모아보기</div>
              <table className="tape-gtable">
                <thead>
                  <tr>
                    <th>종목</th>
                    <th>매수</th>
                    <th>매도</th>
                    <th>순</th>
                    <th>창구</th>
                  </tr>
                </thead>
                <tbody>
                  {byStock.map((r) => (
                    <tr
                      key={r.code}
                      className="xr-click"
                      onClick={() => onSelectStock?.(r.code, nameOf(r.code))}
                    >
                      <td className="xr-name">{nameOf(r.code)}</td>
                      <td className="up">{won(r.buy)}</td>
                      <td className="down">{won(r.sell)}</td>
                      <td className={r.buy - r.sell >= 0 ? "up" : "down"}>
                        <b>{won(r.buy - r.sell)}</b>
                      </td>
                      <td className="tape-dim xr-brk">
                        {[...r.brokers].slice(0, 2).join("·") || "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          <section className={one ? "" : "tape-list"}>
            {!one && <div className="tape-sub">순간체결 흐름</div>}
            <table className="tape-gtable">
              <thead>
                <tr>
                  <th>시각</th>
                  {!one && <th>종목</th>}
                  <th>창구</th>
                  <th>방향</th>
                  <th>수량</th>
                  <th>금액</th>
                  {one && <th>창구 누적</th>}
                </tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr
                    key={`${e.at}-${e.code}-${e.broker}-${i}`}
                    className={!one ? "xr-click" : ""}
                    onClick={
                      !one
                        ? () => onSelectStock?.(e.code, nameOf(e.code))
                        : undefined
                    }
                  >
                    <td className="tape-dim">{hms(e.at)}</td>
                    {!one && <td className="xr-name">{nameOf(e.code)}</td>}
                    <td
                      className={
                        e.broker.startsWith("외국계") ? "tape-dim" : ""
                      }
                    >
                      {e.broker}
                    </td>
                    <td className={e.side > 0 ? "up" : "down"}>
                      {e.side > 0 ? "매수" : "매도"}
                    </td>
                    <td>{e.qty.toLocaleString()}</td>
                    <td>{e.price > 0 ? won(e.qty * e.price) : "-"}</td>
                    {one && (
                      <td className="tape-dim">
                        {e.cum != null ? e.cum.toLocaleString() : "-"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
      {open && (
        <p className="tape-note">
          거래원 실시간의 창구별 누적이 늘어난 만큼을 그 순간 체결로 봐요(키움
          X-Ray 순간체결량과 같은 셈). 상위 5개 창구 밖 외국계 몫은
          「외국계(상위5 밖)」으로 묶여요. 한 건 500만원 미만은 안 담고,
          실시간을 받는 종목(관심종목·거래대금 상위 등)만 잡혀요. 시각은 신호를
          받은 시각이에요.
        </p>
      )}
    </div>
  );
}
