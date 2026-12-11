import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { useSheetBack } from "../useSheetBack";
import { useTabActive } from "../tabActive";

/**
 * **전광판 레이블 팝업** (2026-12-11 — 벤티지: "접힌 상태에서 각 레이블 눌렀을때 팝업으로 그 레이블의
 * 종목들 등락률 현황 보여줄래?").
 *
 * 모두 접힌 한 판에서 타일을 누르면 뜬다. 다른 쪽 레이블 종목은 화면에 시세가 없으므로 **그 레이블 코드만**
 * 전광판 표 길(`rank("signboard", codes)`)로 받는다 — ka10095 50개씩이라 보통 1회. 열려 있는 동안 10초마다.
 * 「이 쪽에서 펼치기」는 예전 타일 동작(그 쪽으로 가서 이 레이블만 편다)이다.
 */
type Row = { code: string; name: string; price: number | null; rate: number | null; tv: number | null };

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[+,]/g, ""));
  return Number.isFinite(n) ? n : null;
};

export function SignboardLabelSheet({
  label,
  pageName,
  codes,
  onClose,
  onSelectStock,
  onOpenInPage,
}: {
  label: string;
  pageName: string;
  codes: string[];
  onClose: () => void;
  onSelectStock?: (code: string, name: string) => void;
  onOpenInPage: () => void;
}) {
  useSheetBack(true, onClose);
  const tabActive = useTabActive();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = codes.join(",");

  useEffect(() => {
    if (!tabActive || !key) return;
    let alive = true;
    const pull = () =>
      void api
        .rank("signboard", "000", "3", 200, undefined, false, key.split(","))
        .then((r) => {
          if (!alive) return;
          setErr(null);
          setRows(
            r.rows.map((x) => ({
              code: x.code,
              name: x.name,
              price: num(x.cur_prc) == null ? null : Math.abs(num(x.cur_prc)!),
              rate: num(x.flu_rt),
              tv: typeof x.tv === "number" ? x.tv : null,
            })),
          );
        })
        .catch((e: Error) => alive && setErr(e.message));
    pull();
    const t = setInterval(pull, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [key, tabActive]);

  const sorted = rows ? [...rows].sort((a, b) => (b.rate ?? -999) - (a.rate ?? -999)) : null;
  const rates = (rows ?? []).map((r) => r.rate).filter((x): x is number => x != null);
  const avg = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  const up = rates.filter((x) => x > 0).length;
  const dn = rates.filter((x) => x < 0).length;
  const maxAbs = Math.max(1, ...rates.map((x) => Math.abs(x)));
  const cls = (x: number | null) => (x == null ? "" : x > 0 ? "up" : x < 0 ? "down" : "");
  const pct = (x: number | null) => (x == null ? "-" : `${x > 0 ? "+" : ""}${x.toFixed(2)}%`);

  return createPortal(
    <div className="overlay" onClick={onClose}>
      <div className="sheet sbl-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2>
            {label}
            <span className="sheet-sub">{pageName}</span>
          </h2>
          <button className="close-btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sbl-sum">
          <b className={`sbl-avg ${cls(avg)}`}>{pct(avg)}</b>
          <span className="up">▲{up}</span>
          <span className="down">▼{dn}</span>
          <span className="sbl-n">/{codes.length}종목</span>
          <button type="button" className="filter-btn sbl-open" onClick={onOpenInPage} title="그 쪽으로 가서 이 레이블만 펼칩니다">
            이 쪽에서 펼치기
          </button>
        </div>
        {!sorted && !err && <div className="sbl-empty">시세를 받는 중…</div>}
        {err && !sorted && <div className="sbl-empty">못 받았습니다 — {err}</div>}
        {sorted && (
          <ul className="sbl-list">
            {sorted.map((r) => (
              <li key={r.code}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectStock?.(r.code, r.name);
                    onClose();
                  }}
                >
                  <span className="sbl-nm">{r.name}</span>
                  <span className="sbl-px num">{r.price == null ? "-" : r.price.toLocaleString()}</span>
                  <span className="sbl-tv num">{r.tv == null ? "" : r.tv >= 10_000 ? `${(r.tv / 10_000).toFixed(1)}조` : `${Math.round(r.tv).toLocaleString()}억`}</span>
                  <b className={`sbl-rt num ${cls(r.rate)}`}>{pct(r.rate)}</b>
                  <i className={`sbl-bar ${cls(r.rate)}`} style={{ width: `${r.rate == null ? 0 : (Math.abs(r.rate) / maxAbs) * 100}%` }} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}
