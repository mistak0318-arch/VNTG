import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSheetBack } from "../useSheetBack";
import { sbColor } from "../signboardColors";

/**
 * **전광판 레이블 팝업** (2026-12-11 — 벤티지: "접힌 상태에서 각 레이블 눌렀을때 팝업으로 그 레이블의
 * 종목들 등락률 현황 보여줄래?").
 *
 * 줄은 **시세분석 목록 줄 그대로** (2026-12-14 — 벤티지: "시세분석의 이런식으로 보여줄 수 있을까?").
 * 그래서 이 팝업은 껍데기만 갖는다 — 시세는 ScreenerPage 의 표 조회가 그 레이블 코드로 받고(10초 + 실시간),
 * 줄은 같은 `liRow` 로 그려 `body` 로 넘어온다. 실시간 점·봉·애프터·거래대금·전일대비·표식이 다 따라온다.
 *
 * 포털로 body 에 붙으므로 표 글자 크기 변수(`--tbl-font`)를 받아 다시 건다.
 */
export function SignboardLabelSheet({
  label,
  pageName,
  color,
  total,
  rates,
  body,
  fontClass,
  fontStyle,
  onClose,
  onOpenInPage,
}: {
  label: string;
  pageName: string;
  color?: string;
  total: number;
  /** 받은 줄의 등락률 — 머리의 평균·상승/하락 수 */
  rates: (number | null)[] | null;
  body: ReactNode | null;
  fontClass?: string;
  fontStyle?: CSSProperties;
  onClose: () => void;
  onOpenInPage: () => void;
}) {
  useSheetBack(true, onClose);
  const rs = (rates ?? []).filter((x): x is number => x != null);
  const avg = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
  const up = rs.filter((x) => x > 0).length;
  const dn = rs.filter((x) => x < 0).length;
  const cls = (x: number | null) => (x == null ? "" : x > 0 ? "up" : x < 0 ? "down" : "");

  return createPortal(
    <div className="overlay" onClick={onClose}>
      <div className={`sheet sbl-sheet ${fontClass ?? ""}`} style={fontStyle} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header" style={{ borderLeft: `5px solid ${sbColor(color).edge}`, paddingLeft: 10 }}>
          <h2>
            {label}
            <span className="sheet-sub">{pageName}</span>
          </h2>
          <button className="close-btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sbl-sum">
          <b className={`sbl-avg ${cls(avg)}`}>{avg == null ? "-" : `${avg > 0 ? "+" : ""}${avg.toFixed(2)}%`}</b>
          <span className="up">▲{up}</span>
          <span className="down">▼{dn}</span>
          <span className="sbl-n">/{total}종목</span>
          <button type="button" className="filter-btn sbl-open" onClick={onOpenInPage} title="그 쪽으로 가서 이 레이블만 펼칩니다">
            이 쪽에서 펼치기
          </button>
        </div>
        {body ?? <div className="sbl-empty">시세를 받는 중…</div>}
      </div>
    </div>,
    document.body,
  );
}
