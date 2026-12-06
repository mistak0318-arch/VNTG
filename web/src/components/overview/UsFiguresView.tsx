import { fmtNum, type UsDetail, type UsKiwoomDetailData } from "../../api";

/**
 * **해외 종합 윗부분 — 한눈에** (2026-12-06 — 벤티지: "너는 이게 잘 보일거 같아? 눈에 띄는 정보는
 * 눈에 띄게, 모아서 한눈에 들어오게끔 구성해야지").
 *
 * 전엔 같은 크기 카드 열여섯 개가 다섯 칸 격자로 깔려 있었다. 거래대금 하나만 컸고, 저가·시가·고가와
 * 52주 셋은 숫자 여섯 개를 읽고 머리로 그려야 했다. 이제 세 덩어리다:
 *
 *   ① 자리 — **막대 둘**: 오늘(저가~고가, 시가 눈금) · 52주(저가~고가). 지금 가격이 어디쯤인지가 그림으로.
 *   ② 큰 숫자 넷 — 거래대금 · 거래량(전일比) · 회전율 · 시가총액(원화). 오늘 돈이 얼마나 돌았나.
 *   ③ 작은 표 — PER/PBR · EPS/BPS · 원화 환산 · 프리장 시고저 · 업종 · 매매.
 *
 * 값은 전과 같다(한투 상세 + 키움 세부 한 번) — 배치만 바꿨다.
 */
export function UsFiguresView({ d, kw }: { d: UsDetail; kw: UsKiwoomDetailData | null }) {
  const s = kw && !kw.unsupported ? kw.summary : null;
  const b = kw && !kw.unsupported ? kw.book : null;
  const px = d.price;
  const base = d.base;
  const pctOf = (v: number | null, ref: number | null) => (v === null || !ref ? null : ((v - ref) / ref) * 100);
  const pctTxt = (p: number | null) => (p === null ? "" : `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`);
  const pcls = (p: number | null) => (p === null || p === 0 ? "" : p > 0 ? "positive" : "negative");
  const num = (v: number | null) => (v === null ? "-" : v >= 1000 ? fmtNum(v) : String(v));
  const ymd = (x: string) => (/^\d{8}$/.test(x) ? `${x.slice(2, 4)}.${x.slice(4, 6)}.${x.slice(6, 8)}` : x);

  /* 막대 위 자리(%) — 0 이 왼쪽 끝 */
  const at = (v: number | null, lo: number | null, hi: number | null) =>
    v === null || lo === null || hi === null || hi <= lo ? null : Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));

  const lo52 = s?.week52.low ?? d.low52;
  const hi52 = s?.week52.high ?? d.high52;
  const pos52 = at(px, lo52, hi52);
  const dayLo = d.low !== null && px !== null ? Math.min(d.low, px) : d.low;
  const dayHi = d.high !== null && px !== null ? Math.max(d.high, px) : d.high;
  const posDay = at(px, dayLo, dayHi);
  const posOpen = at(d.open, dayLo, dayHi);

  const volRatio = d.volume !== null && d.prevVolume ? d.volume / d.prevVolume : null;
  const amt = b?.tradeValue != null ? b.tradeValue / 100_000 : null; // 천 달러 → 억 달러
  const capWon = d.marketCap !== null && d.fxRate ? (d.marketCap * d.fxRate) / 1e8 : null;

  const pre = s?.pre;
  const preRef = s?.baseClose ?? null;
  const hasPre = pre && (pre.open !== null || pre.high !== null || pre.low !== null);

  return (
    <div className="usf">
      {/* ① 자리 — 막대 둘 */}
      <div className="usf-bars">
        {posDay !== null && (
          <div className="usf-bar">
            <div className="usf-bar-h">
              <b>오늘</b>
              <span className="pt-n">시가 {num(d.open)} <em className={pcls(pctOf(d.open, base))}>{pctTxt(pctOf(d.open, base))}</em></span>
            </div>
            <div className="usf-track">
              {posOpen !== null && <i className="usf-open" style={{ left: `${posOpen}%` }} title="시가" />}
              <i className={`usf-dot ${pcls(pctOf(px, base))}`} style={{ left: `${posDay}%` }} />
            </div>
            <div className="usf-bar-f">
              <span>
                저 <b>{num(d.low)}</b> <em className={pcls(pctOf(d.low, base))}>{pctTxt(pctOf(d.low, base))}</em>
              </span>
              <span>
                고 <b>{num(d.high)}</b> <em className={pcls(pctOf(d.high, base))}>{pctTxt(pctOf(d.high, base))}</em>
              </span>
            </div>
          </div>
        )}
        {pos52 !== null && (
          <div className="usf-bar">
            <div className="usf-bar-h">
              <b>52주</b>
              <span className="usf-pos">
                지금 <b>{pos52.toFixed(0)}%</b> 자리
              </span>
            </div>
            <div className="usf-track y52">
              <i className="usf-dot" style={{ left: `${pos52}%` }} />
            </div>
            <div className="usf-bar-f">
              <span>
                저 <b>{num(lo52)}</b>
                {s?.week52.lowDate ? <i className="pt-n"> {ymd(s.week52.lowDate)}</i> : null}
                {s?.week52.lowGap != null && <em className="positive"> +{s.week52.lowGap.toFixed(1)}%</em>}
              </span>
              <span>
                고 <b>{num(hi52)}</b>
                {s?.week52.highDate ? <i className="pt-n"> {ymd(s.week52.highDate)}</i> : null}
                {s?.week52.highGap != null && <em className="negative"> {s.week52.highGap.toFixed(1)}%</em>}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ② 큰 숫자 넷 */}
      <div className="usf-big">
        <div className="usf-tile lead">
          <span>거래대금</span>
          <b>{amt === null ? "-" : `${fmtNum(Math.round(amt))}억 $`}</b>
        </div>
        <div className="usf-tile">
          <span>거래량</span>
          <b>{d.volume === null ? "-" : fmtNum(d.volume)}</b>
          {volRatio !== null && <small className={volRatio >= 1 ? "positive" : ""}>전일比 {volRatio.toFixed(2)}배</small>}
        </div>
        <div className="usf-tile">
          <span>회전율</span>
          <b>{b?.turnover == null ? "-" : `${b.turnover.toFixed(2)}%`}</b>
        </div>
        <div className="usf-tile">
          <span>시가총액</span>
          <b>{capWon === null ? (d.marketCap === null ? "-" : `${(d.marketCap / 1e9).toFixed(1)}B $`) : capWon >= 10_000 ? `${fmtNum(Math.round(capWon / 10_000))}조원` : `${fmtNum(Math.round(capWon))}억원`}</b>
          {d.marketCap !== null && capWon !== null && <small>{(d.marketCap / 1e9).toFixed(1)}B {d.currency}</small>}
        </div>
      </div>

      {/* ③ 작은 표 */}
      <dl className="usf-kv">
        {(d.per !== null || d.pbr !== null) && (
          <div>
            <dt>PER / PBR</dt>
            <dd>
              {d.per ?? "-"} / {d.pbr ?? "-"}
            </dd>
          </div>
        )}
        {(d.eps !== null || d.bps !== null) && (
          <div>
            <dt>EPS / BPS</dt>
            <dd>
              {d.eps ?? "-"} / {d.bps ?? "-"}
            </dd>
          </div>
        )}
        {d.wonPrice !== null && (
          <div>
            <dt>원화 환산</dt>
            <dd>
              {d.wonPrice.toLocaleString("ko-KR")}원{d.fxRate ? <i className="pt-n"> 환율 {d.fxRate}</i> : null}
            </dd>
          </div>
        )}
        {hasPre && pre && (
          <div>
            <dt>프리장 시·고·저</dt>
            <dd>
              {/* 값만 한 줄로 — 전일 종가 대비 % 는 마우스(title)로. 셋 다 붙이면 폰에서 세 줄이 된다 */}
              {[pre.open, pre.high, pre.low].map((v, i) => (
                <span key={i} title={v !== null && preRef ? `정규장 종가 대비 ${pctTxt(pctOf(v, preRef))}` : undefined}>
                  {i > 0 && " / "}
                  {num(v)}
                </span>
              ))}
              {pre.high !== null && preRef ? (
                <em className={pcls(pctOf(pre.high, preRef))}> 고 {pctTxt(pctOf(pre.high, preRef))}</em>
              ) : null}
            </dd>
          </div>
        )}
        {(d.sector || s?.sectorSm || s?.sectorLg) && (
          <div>
            <dt>업종</dt>
            <dd>
              {d.sector || s?.sectorSm}
              {s?.sectorLg ? <i className="pt-n"> · 키움 {s.sectorLg}</i> : null}
            </dd>
          </div>
        )}
        {d.tradable && (
          <div>
            <dt>매매</dt>
            <dd>{d.tradable}</dd>
          </div>
        )}
      </dl>
      <div className="usf-note">한국투자증권·키움 해외 시세 · 재무제표·외국인/기관 수급은 해외 종목엔 없습니다</div>
    </div>
  );
}
