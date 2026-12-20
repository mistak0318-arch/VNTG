import { useEffect, useState } from "react";
import { TopScrollTable } from "./TopScrollTable";
import { removePref, setPref } from "../prefs";
import { fmtAbsNum, fmtNum, signClass, type RawRecord } from "../api";

/**
 * 투자자별 매매동향 표 — **종목 상세와 보드가 같이 쓴다.**
 *
 * ## 왜 다시 짰나
 *
 * 열세 칸을 한 줄로 늘어놓으니 **개인·외국인·기관을 눈으로 못 갈랐다.**
 * 등락률·종가까지 같은 줄에 섞여 있어서 어디부터가 수급인지도 안 보였다.
 * 「보험」과 「외국인」이 같은 굵기로 나란히 있으면, 읽는 사람이 매번 머리로
 * 골라내야 한다 — 표가 할 일을 사람에게 미룬 것이다.
 *
 * 그래서 세 가지를 했다.
 *
 *   1. **묶는다.** 시세 / 큰손 셋 / 기관 속살 / 나머지 — 사이에 굵은 선을 넣는다
 *   2. **크기를 나눈다.** 외국인·기관계가 제일 굵고, 기관 속살이 중간, 나머지는 흐리게
 *   3. **끌 수 있게 한다.** 안 보는 칸을 끄면 표가 좁아진다 — 보드 칸에 넣으면 특히 크다
 *
 * ## 무엇을 기본으로 켜 두나
 *
 * **열세 칸 전부** (2026-09-10 — 벤티지: "투자자 수급 왜 이것밖에 안 나오니. 보험이랑 은행이랑 기타법인이랑
 * 다 어디갔어"). 예전엔 보험·은행·기타금융·국가·기타법인·내외국인을 꺼 두고 톱니에서 켜게 했는데, 꺼져 있는
 * 줄 모르니 「없어졌다」로 읽혔다. 다 켜 두고 안 보는 사람이 끈다. 저장 키를 v2 로 올려 예전 7칸 저장본은 버린다.
 * 고른 것은 **이 기기에** 남고, 상세와 보드가 같은 설정을 쓴다(같은 표니까).
 */

/**
 * 며칠치를 볼지 (2026-08-31 요청 — 「30일밖에 안 되네」).
 *
 * ⚠️ 키움은 한 번 부르면 **100줄**을 준다(실측: 2026-04-03~08-28). 그래서 120까지는
 * 이미 받아 둔 것 안에서 해결되고 **조회가 안 는다.** 240 만 한 쪽 더 받아야 하는데,
 * 그건 `onNeedDays` 로 부모에게 부탁한다 — 표는 자기가 받아오지 않는다.
 */
const PERIOD_OPTIONS = [5, 10, 20, 30, 60, 120, 240];

/** 한국 시각 오늘 — 키움 `dt` 와 같은 YYYYMMDD 꼴. 기기 시간대가 달라도 한국 날짜로 */
function todayYmd(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

/** ka10060(종목별투자자기관별차트요청) 확인된 필드명. 단위: 백만원 */
interface Col {
  key: string;
  label: string;
  /** 어느 묶음인가 */
  group: "big" | "orgn" | "etc";
  /** 얼마나 굵게 볼 것인가 */
  weight: "strong" | "mid" | "dim";
  /** 처음에 켜 둘 것인가 */
  on: boolean;
}

const COLUMNS: Col[] = [
  { key: "ind_invsr", label: "개인", group: "big", weight: "mid", on: true },
  { key: "frgnr_invsr", label: "외국인", group: "big", weight: "strong", on: true },
  { key: "orgn", label: "기관계", group: "big", weight: "strong", on: true },

  { key: "fnnc_invt", label: "금융투자", group: "orgn", weight: "mid", on: true },
  { key: "invtrt", label: "투신", group: "orgn", weight: "mid", on: true },
  { key: "penfnd_etc", label: "연기금등", group: "orgn", weight: "mid", on: true },
  { key: "samo_fund", label: "사모펀드", group: "orgn", weight: "mid", on: true },
  { key: "insrnc", label: "보험", group: "orgn", weight: "dim", on: true },
  { key: "bank", label: "은행", group: "orgn", weight: "dim", on: true },
  { key: "etc_fnnc", label: "기타금융", group: "orgn", weight: "dim", on: true },

  { key: "natn", label: "국가", group: "etc", weight: "dim", on: true },
  { key: "etc_corp", label: "기타법인", group: "etc", weight: "dim", on: true },
  { key: "natfor", label: "내외국인", group: "etc", weight: "dim", on: true },
];

const GROUP_LABEL: Record<Col["group"], string> = {
  big: "큰손",
  orgn: "기관 속살",
  etc: "나머지",
};

const PICK_KEY = "vntg.investor.cols.v2";

function readPick(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PICK_KEY) ?? "null") as unknown;
    if (!Array.isArray(raw)) return COLUMNS.filter((c) => c.on).map((c) => c.key);
    const keys = new Set(COLUMNS.map((c) => c.key));
    const out = raw.filter((k): k is string => typeof k === "string" && keys.has(k));
    return out.length > 0 ? out : COLUMNS.filter((c) => c.on).map((c) => c.key);
  } catch {
    return COLUMNS.filter((c) => c.on).map((c) => c.key);
  }
}

function fmtDt(dt: string): string {
  if (!/^\d{8}$/.test(dt)) return dt || "-";
  return `${dt.slice(2, 4)}/${dt.slice(4, 6)}/${dt.slice(6, 8)}`;
}

/**
 * 그날 등락률. 응답의 flu_rt는 TR마다 배율이 달라서(예: 5.54%가 "554"로 오기도 함)
 * 현재가와 전일대비로 직접 계산한다. 전일종가 = |현재가| - 전일대비.
 */
function changeRate(row: RawRecord): number | null {
  const cur = Math.abs(Number(row.cur_prc));
  const diff = Number(row.pred_pre);
  if (!Number.isFinite(cur) || !Number.isFinite(diff)) return null;
  const base = cur - diff;
  if (base <= 0) return null;
  return (diff / base) * 100;
}

export interface CloseSnap {
  d: string;
  fgn: number | null;
  org: number | null;
  ind: number | null;
  /** 기관 속살·나머지 — 12/18 사진부터 (2026-12-17 — 벤티지: "기관 수급 세부적으로는 안나오나?") */
  fin?: number | null;
  ins?: number | null;
  trust?: number | null;
  bank?: number | null;
  pen?: number | null;
  samo?: number | null;
  natn?: number | null;
  corp?: number | null;
  natfor?: number | null;
  etcFin?: number | null;
}

export function InvestorTrendTable({
  rows,
  onNeedDays,
  closeSnap,
}: {
  rows: RawRecord[];
  /** 오늘 15:55 사진 — 있으면 오늘 줄 밑에 「장마감 뒤」 칸 (2026-12-17) */
  closeSnap?: CloseSnap | null;
  /** 갖고 있는 줄보다 긴 기간을 골랐을 때 부모에게 더 받아 달라고 한다 (선택) */
  onNeedDays?: (days: number) => void;
}) {
  /** 일별 목록을 몇 줄까지 볼지. 합계는 아래에서 네 기간을 한꺼번에 보여준다 */
  /* 기본 10일 (2026-09-10 — 벤티지 "수급 표시 기본 10일로 해줘"). 바꾸면 기억한다 */
  const [period, setPeriod] = useState(() => {
    try {
      const n = Number(localStorage.getItem("vntg.investor.period"));
      return PERIOD_OPTIONS.includes(n) ? n : 10;
    } catch {
      return 10;
    }
  });
  const [picked, setPicked] = useState<string[]>(readPick);
  const [gear, setGear] = useState(false);
  const visible = rows.slice(0, period);

  useEffect(() => {
    try {
      setPref(PICK_KEY, JSON.stringify(picked));
    } catch {
      /* 저장 못 해도 이번 세션에는 쓴다 */
    }
  }, [picked]);

  const cols = COLUMNS.filter((c) => picked.includes(c.key));

  if (rows.length === 0) {
    return <div className="empty">투자자별 매매동향 데이터 없음</div>;
  }

  /*
   * 5·10·20·60일 합계를 **한 번에** 보여준다.
   *
   * 수급은 **기간을 견주는 게 본체**다. "5일은 사는데 20일은 파는" 상태가 그 반대와
   * 완전히 다른 뜻이라, 하나씩 바꿔 가며 보게 하면 머릿속에서 이어 붙여야 한다.
   *
   * 데이터가 모자란 기간은 실제 일수를 적는다 — 60일을 요구했는데 40일뿐이면
   * "60일 합계"라고 부르면 안 된다.
   */
  const SUM_PERIODS = [5, 10, 20, 60];
  const summaries = SUM_PERIODS.map((p) => {
    const slice = rows.slice(0, p);
    const t: Record<string, number> = {};
    for (const col of cols) {
      t[col.key] = slice.reduce((sum, r) => sum + (Number(r[col.key]) || 0), 0);
    }
    return { label: p, days: slice.length, totals: t };
  }).filter((x) => x.days > 0);

  /** 묶음이 바뀌는 첫 칸에 굵은 선을 준다 — 그게 구분자다 */
  const isFirstOfGroup = (i: number) => i === 0 || cols[i - 1].group !== cols[i].group;
  const cls = (c: Col, i: number) =>
    `itr-${c.weight}${isFirstOfGroup(i) ? " itr-sep" : ""}`;

  return (
    <div>
      <div className="table-toolbar">
        <label htmlFor="investor-period">일별 표시</label>
        <select
          id="investor-period"
          value={period}
          onChange={(e) => {
            const p = Number(e.target.value);
            setPeriod(p);
            try {
              localStorage.setItem("vntg.investor.period", String(p));
            } catch {
              /* 저장 못 해도 이번 화면에서는 바뀐다 */
            }
            /* 갖고 있는 것보다 길면 더 받아 달라고 한다 — 없으면 있는 만큼만 보여준다 */
            if (p > rows.length) onNeedDays?.(p);
          }}
        >
          {PERIOD_OPTIONS.map((p) => (
            <option key={p} value={p}>
              {p}일
            </option>
          ))}
        </select>
        {/*
          받아 온 것이 고른 기간보다 짧으면 **말해 준다.** 조용히 적게 보여 주면
          「240일인데 왜 100줄이지」를 알 길이 없다.
        */}
        {period > rows.length && rows.length > 0 && (
          <span className="pt-n">받아 온 것은 {rows.length}일치입니다</span>
        )}
        <button
          className={`filter-btn ${gear ? "active" : ""}`}
          onClick={() => setGear((v) => !v)}
          title="보여줄 투자자 고르기"
        >
          ⚙ 칸 {cols.length}
        </button>
      </div>

      {gear && (
        <div className="itr-gear">
          {(["big", "orgn", "etc"] as const).map((g) => (
            <div className="itr-gear-row" key={g}>
              <span className="itr-gear-t">{GROUP_LABEL[g]}</span>
              {COLUMNS.filter((c) => c.group === g).map((c) => (
                <button
                  key={c.key}
                  className={`filter-btn ${picked.includes(c.key) ? "active" : ""}`}
                  onClick={() =>
                    setPicked((p) =>
                      p.includes(c.key) ? p.filter((x) => x !== c.key) : [...p, c.key],
                    )
                  }
                >
                  {c.label}
                </button>
              ))}
            </div>
          ))}
          <div className="table-note">
            끄면 표가 좁아집니다 — 보드 칸에 넣었을 때 특히 큽니다. 고른 것은 이 기기에
            남고 <b>종목 상세와 보드가 같은 설정</b>을 씁니다.
          </div>
        </div>
      )}

      {/*
        표 **위에도** 가로 스크롤 바 (2026-09-09 — 벤티지: "종목상세의 투자자수급 이부분도
        윗부분에 좌우 스크롤 달리게 해줘. PC로는 옆으로 가는게 불편해서").

        열이 열한 칸이라 기타법인까지 보려면 옆으로 밀어야 하는데, 브라우저 스크롤 바는
        표 **바닥**에만 붙는다 — 스무 줄짜리 표에서는 바닥까지 내려가야 잡을 수 있었다.
        시황 대시보드의 지수 상세가 같은 이유로 쓰는 `TopScrollTable` 을 그대로 쓴다.
      */}
      <TopScrollTable>
        <table className="data-table itr">
          <thead>
            {/* 묶음 이름을 한 줄 위에 — 어디부터가 수급인지 보이게 */}
            <tr className="itr-groups">
              <th className="sticky-col" />
              <th colSpan={2}>시세</th>
              {(["big", "orgn", "etc"] as const).map((g) => {
                const n = cols.filter((c) => c.group === g).length;
                return n === 0 ? null : (
                  <th key={g} colSpan={n} className="itr-sep">
                    {GROUP_LABEL[g]}
                  </th>
                );
              })}
            </tr>
            <tr>
              <th className="sticky-col">일자</th>
              <th>등락률</th>
              <th>종가</th>
              {cols.map((c, i) => (
                <th key={c.key} className={cls(c, i)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summaries.map((sm) => (
              <tr className="totals-row" key={sm.label}>
                <td className="sticky-col">
                  최근 {sm.label}일
                  {sm.days < sm.label && <span className="pt-n"> (실제 {sm.days}일)</span>}
                </td>
                <td>-</td>
                <td>-</td>
                {cols.map((c, i) => (
                  <td key={c.key} className={`${signClass(sm.totals[c.key])} ${cls(c, i)}`}>
                    {fmtNum(sm.totals[c.key])}
                  </td>
                ))}
              </tr>
            ))}
            {visible.map((r, i) => {
              const rate = changeRate(r);
              /*
               * **맨 위 날짜 줄을 강조한다** (2026-12-03 — 벤티지: "오늘 칸 강조 좀 해줘 위에랑
               * 아래랑 헷갈린다"). 합계 넷(파란 띠)과 날짜 줄이 같은 모양이라 맨 위 날짜가 합계의
               * 다섯째 줄처럼 읽혔다. 강조색(주황)으로 갈라 색만 봐도 갈리게 한다.
               * 꼬리표는 그날이 정말 오늘일 때만 「오늘」 — 밤·주말엔 「최근」이다(거짓말 안 하게).
               */
              const latest = i === 0;
              const dt = String(r.dt ?? "");
              const isToday = latest && dt === todayYmd();
              const row = (
                <tr key={i} className={latest ? "itr-latest" : undefined}>
                  <td className="sticky-col">
                    {fmtDt(dt)}
                    {latest && <span className="itr-latest-tag">{isToday ? "오늘" : "최근"}</span>}
                  </td>
                  <td className={signClass(rate)}>
                    {rate === null ? "-" : `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`}
                  </td>
                  <td className={signClass(r.pred_pre)}>{fmtAbsNum(r.cur_prc)}</td>
                  {cols.map((c, j) => (
                    <td key={c.key} className={`${signClass(r[c.key])} ${cls(c, j)}`}>
                      {fmtNum(r[c.key])}
                    </td>
                  ))}
                </tr>
              );
              /*
               * **장마감 뒤 칸** (2026-12-17 — 벤티지: "오늘 투자자수급에 아래 한칸 추가해서 정규장 끝나고 …
               * 위에는 통합인거고. 그럼 장외에 외국인 수급이 확 들어왔는지 아닌지 알 수 있잖아").
               * 위 줄(통합, 지금) − 15:55 사진. 15:55 이후 NXT 애프터·KRX 시간외에서 들어온 몫이다.
               */
              const snapKey: Record<string, keyof CloseSnap> = {
                ind_invsr: "ind", frgnr_invsr: "fgn", orgn: "org",
                fnnc_invt: "fin", insrnc: "ins", invtrt: "trust", bank: "bank", penfnd_etc: "pen",
                samo_fund: "samo", natn: "natn", etc_corp: "corp", natfor: "natfor", etc_fnnc: "etcFin",
              };
              const after =
                /* 「오늘」만 보이던 것을 맨 위 줄이면 보이게 (2026-12-21 — 벤티지: "밑에 한칸 더 빼고 정규장외 표시하라고 한 부분 왜 안나오냐").
                   자정·주말엔 맨 위가 「최근」이라 통째로 숨었다. 사진 날짜(closeSnap.d)가 그 줄 날짜와 같으면 된다 */
                latest && closeSnap && closeSnap.d === dt ? (
                  <tr key="after" className="itr-after">
                    <td className="sticky-col" title="위 줄(통합·지금) − 15:55 에 받아 둔 값 · NXT 애프터와 시간외에서 들어온 몫">
                      └ 정규장외
                    </td>
                    <td />
                    <td />
                    {cols.map((c, j) => {
                      const k = snapKey[c.key];
                      const base = k ? ((closeSnap[k] as number | null | undefined) ?? null) : null;
                      const v = k && base !== null && r[c.key] !== undefined ? (Number(String(r[c.key]).replace(/[+,]/g, "")) || 0) - base : null;
                      return (
                        <td key={c.key} className={`${v === null ? "" : signClass(v)} ${cls(c, j)}`}>
                          {v === null ? "" : `${v > 0 ? "+" : ""}${fmtNum(v)}`}
                        </td>
                      );
                    })}
                  </tr>
                ) : null;
              return after ? [row, after] : row;
            })}
          </tbody>
        </table>
      </TopScrollTable>
      {/* 설명줄은 상자 **밖**이다 — 안에 두면 표를 옆으로 밀 때 같이 밀려 안 읽힌다 */}
      <div className="table-note">
        단위: 백만원 · 순매수(+, 빨강) · 순매도(−, 파랑) · <b>외국인·기관계</b>가 가장 굵고
        기관 속살(금융투자·투신·연기금·사모펀드)이 그다음입니다.
      </div>
    </div>
  );
}
