import { useEffect, useRef, useState } from "react";
import { api, type TapeResult } from "../api";
import { useMarketOpen } from "../useLive";

/**
 * 체결 탭 — **같은 수량 반복 체결** (2026-12-20, 벤티지가 보여준 책 「HB테크놀러지-5」·「한국토지신탁-6」).
 *
 * 589주·1,354주처럼 애매한 수량이 같은 방향으로 되풀이되면 누군가 큰 주문을 알고리즘으로 쪼개 넣는 중이다.
 * 서버가 이 탭을 연 종목만 틱을 담고(10분마다 다시 물어야 계속 담는다), 무늬를 세서 돌려준다.
 * 목록에서 같은 무늬는 같은 색 테두리 — 책에서 빨간 네모를 친 그 자리다.
 */

const COLORS = ["#e8590c", "#7048e8", "#0ca678", "#d6336c", "#1c7ed6", "#f59f00", "#2b8a3e", "#ae3ec9"];
const colorOf = (g: number) => COLORS[g % COLORS.length];

const hms = (t: string) => `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;

function won(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${(v / 1e8).toFixed(a >= 1e10 ? 0 : 1)}억`;
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString()}만`;
  return `${Math.round(v).toLocaleString()}원`;
}

function gapText(s: number | null): string {
  if (s == null) return "-";
  if (s < 60) return `${s}초`;
  return `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ""}`;
}

const WINS: { v: number | null; label: string }[] = [
  { v: 10, label: "10분" },
  { v: 30, label: "30분" },
  { v: null, label: "담은 전부" },
];

export function TapePanel({ code }: { code: string }) {
  const [win, setWin] = useState<number | null>(30);
  const [minQty, setMinQty] = useState(0);
  const [data, setData] = useState<TapeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const marketOpen = useMarketOpen();
  const gen = useRef(0);

  useEffect(() => {
    const my = ++gen.current;
    setError(null);
    const load = () =>
      api
        .tape(code, win)
        .then((r) => {
          if (gen.current === my) setData(r);
        })
        .catch((e: Error) => {
          if (gen.current === my) setError(e.message);
        });
    void load();
    if (!marketOpen) return;
    const t = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load();
    }, 3000);
    return () => clearInterval(t);
  }, [code, win, marketOpen]);

  useEffect(() => setData(null), [code]);

  if (error && !data) return <div className="error-banner">{error}</div>;
  if (!data) return <div className="page-note">불러오는 중…</div>;

  const recent = minQty > 0 ? data.recent.filter((x) => Math.abs(x.q) >= minQty) : data.recent;
  const strongShare = data.totalValue > 0 ? ((data.buyValue + data.sellValue) / data.totalValue) * 100 : 0;

  return (
    <div className="tape">
      <div className="tape-bar">
        <div className="tape-seg">
          {WINS.map((w) => (
            <button key={w.label} className={win === w.v ? "on" : ""} onClick={() => setWin(w.v)}>
              {w.label}
            </button>
          ))}
        </div>
        <div className="tape-seg">
          {[0, 100, 200].map((q) => (
            <button key={q} className={minQty === q ? "on" : ""} onClick={() => setMinQty(q)}>
              {q === 0 ? "전체" : `${q}주+`}
            </button>
          ))}
        </div>
        <span className="tape-meta">
          {data.from && data.to ? `${hms(data.from)}~${hms(data.to)} · ` : ""}
          {data.ticks.toLocaleString()}건
        </span>
      </div>

      {!data.live && data.collected === 0 && (
        <div className="page-note">장 시간(NXT 포함 08:00~20:00)에 이 탭을 열어 두면 그때부터 체결을 담아요.</div>
      )}

      <div className="tape-grid">
        <section className="tape-groups">
          <div className="tape-sum">
            <span>
              반복 매수 <b className="up">{won(data.buyValue)}</b>
            </span>
            <span>
              반복 매도 <b className="down">{won(data.sellValue)}</b>
            </span>
            <span>
              무늬 <b className="up">매수 {data.buyPatterns}</b> : <b className="down">매도 {data.sellPatterns}</b>
            </span>
            <span className="tape-dim">
              창 전체 {won(data.totalValue)} 중 {strongShare.toFixed(1)}%
            </span>
          </div>
          {data.groups.length === 0 ? (
            <div className="empty">아직 같은 수량이 되풀이된 체결이 없어요.</div>
          ) : (
            <table className="tape-gtable">
              <thead>
                <tr>
                  <th>수량</th>
                  <th>방향</th>
                  <th>횟수</th>
                  <th>금액</th>
                  <th>간격</th>
                  <th>시각</th>
                </tr>
              </thead>
              <tbody>
                {data.groups.map((g, i) => (
                  <tr key={`${g.side}:${g.qty}`} className={g.strong ? "" : "weak"}>
                    <td>
                      <span className="tape-chip" style={{ borderColor: colorOf(i) }}>
                        {g.qty.toLocaleString()}
                      </span>
                    </td>
                    <td className={g.side > 0 ? "up" : "down"}>{g.side > 0 ? "매수" : "매도"}</td>
                    <td>
                      {g.count}번
                      {g.run >= 3 ? <span className="tape-run" title={`연달아 ${g.run}번 — 파파파팍`}> 연{g.run}</span> : null}
                      {g.strong ? "" : <span className="tape-weak"> 약</span>}
                    </td>
                    <td>{won(g.value)}</td>
                    <td title={g.regular ? "간격이 일정 — 시간을 나눠 넣는 무늬" : "간격이 들쭉날쭉 — 몰아치기"}>
                      {gapText(g.gapSec)}
                      {g.regular ? " ⏱" : ""}
                    </td>
                    <td className="tape-dim">
                      {hms(g.first).slice(0, 5)}~{hms(g.last).slice(0, 5)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.bursts.length > 0 && (
            <>
              <div className="tape-sub">
                몰아치기 <span className="tape-dim">· 10초 안에 한쪽으로 쏟아진 체결</span>
              </div>
              <table className="tape-gtable">
                <tbody>
                  {data.bursts.map((b, i) => {
                    const move = b.pFrom > 0 ? ((b.pTo - b.pFrom) / b.pFrom) * 100 : 0;
                    return (
                      <tr key={`${b.from}-${i}`}>
                        <td className="tape-dim">
                          {hms(b.from)}
                          {b.to !== b.from ? `~${hms(b.to).slice(3)}` : ""}
                        </td>
                        <td className={b.side > 0 ? "up" : "down"}>{b.side > 0 ? "매수" : "매도"}</td>
                        <td>
                          <b>{won(b.value)}</b>
                        </td>
                        <td className="tape-dim">{b.count}건</td>
                        <td className={move > 0 ? "up" : move < 0 ? "down" : "tape-dim"}>
                          {b.pFrom.toLocaleString()}→{b.pTo.toLocaleString()}
                          {move !== 0 ? ` (${move > 0 ? "+" : ""}${move.toFixed(1)}%)` : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
          {data.blocks.length > 0 && (
            <>
              <div className="tape-sub">큰 덩어리·걸어가기 <span className="tape-dim">· 보통 한 건 {won(data.medianValue)}</span></div>
              <table className="tape-gtable">
                <tbody>
                  {data.blocks.map((b, i) => (
                    <tr key={`${b.t}-${i}`}>
                      <td className="tape-dim">{hms(b.t)}</td>
                      <td className={b.q > 0 ? "up" : "down"}>{b.q > 0 ? "매수" : "매도"}</td>
                      <td>{Math.abs(b.q).toLocaleString()}주</td>
                      <td>
                        <b>{won(b.value)}</b>
                      </td>
                      <td className="tape-dim">
                        {b.fills > 1 ? (
                          <span className="tape-walk" title={`같은 초에 ${b.fills}건으로 쪼개져 찍힌 한 주문 — 걸어가기`}>
                            {b.fills >= 10 ? "파바박" : "걸어가기"} {b.fills}건{b.levels > 1 ? ` · ${b.levels}칸 ${b.pFrom.toLocaleString()}→${b.p.toLocaleString()}` : ""}
                          </span>
                        ) : null}
                        {b.fills > 1 ? " · " : ""}
                        {b.times > 0 ? `보통의 ${b.times.toLocaleString()}배` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>

        <section className="tape-list">
          <table>
            <thead>
              <tr>
                <th>시간</th>
                <th>체결가</th>
                <th>체결량</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((x, i) => (
                <tr key={`${x.t}-${i}`} className={x.big ? "big" : ""}>
                  <td className="tape-dim">{hms(x.t)}</td>
                  <td>
                    {x.p.toLocaleString()}
                    {x.x === "NXT" ? <span className="tape-nx">N</span> : null}
                  </td>
                  <td className={x.q > 0 ? "up" : "down"}>
                    {x.g !== undefined ? (
                      <span className="tape-chip" style={{ borderColor: colorOf(x.g) }}>
                        {Math.abs(x.q).toLocaleString()}
                      </span>
                    ) : (
                      Math.abs(x.q).toLocaleString()
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <p className="tape-note">
        단주(100의 배수가 아닌 수량 — 260·1,210 도 단주)는 4번, 동그란 수량은 8번 넘게 같은 방향으로 찍히면 잡아요. 같은 수량이 연달아 3번(동그란 수량 4번) 붙어 나오면 금액이 작아도 「연」으로 잡아요(89·89·89, 12·12·12 같은 것). 200주 넘는 단주가 2~3번이면
        「약」으로 흐리게 보여요. 한 건이 보통 체결의 30배·3천만원을 넘으면 「큰 덩어리」로 따로 뽑아요(같은 초에 같은 방향으로 붙어 찍힌 체결은 한 주문으로 묶어요 — 「걸어가기」, 10건 넘게 쏟아지면 금액이 작아도 「파바박」). 10초 안에 한쪽으로 1억 넘게(보통의 60배) 쏟아지면 「몰아치기」 — 매도 몰아치기 땐 받지 않는 게 책의 말이에요. ⏱ 는 간격이 일정한 것(시간 분할 주문)이에요. 누가 넣었는지는 체결에 안 나오니까 장
        마감 뒤 투자자 수급으로 맞춰 봐야 해요. 이 탭을 연 뒤부터 담고, 처음엔 키움 최근 체결 몇십 건을 깔아 둬요.
      </p>
    </div>
  );
}
