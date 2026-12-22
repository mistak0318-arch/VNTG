import { Fragment, useEffect, useMemo, useState } from "react";
import { useTabActive } from "../tabActive";
import {
  api,
  type SuperEntry,
  type SuperGradeRow,
  type SuperStats,
} from "../api";
import { SuperDetailSheet } from "../components/SuperDetailSheet";
import { GradeVerdict, verdictOf } from "../components/GradeVerdict";
import { GradeDetailRow } from "../components/GradeDetailRow";
/** 속을 잰 지평과 **같은 칸**의 평균 — 다른 지평끼리 견주면 뜻이 없다 */
function sameAvg(
  d: { horizon: 1 | 5 | 20 | null },
  ex1: { avg: number | null } | undefined,
  ex5: { avg: number | null } | undefined,
  ex20: { avg: number | null } | undefined,
): number | null {
  if (d.horizon === 20) return ex20?.avg ?? null;
  if (d.horizon === 5) return ex5?.avg ?? null;
  if (d.horizon === 1) return ex1?.avg ?? null;
  return null;
}

import { RefreshBar } from "../components/RefreshBar";
import { SortableTh, useSortableTable } from "../useSortableTable";
import { useCardOrder } from "../useCardOrder";
import { OrderResetButton } from "../components/OrderResetButton";
import { useStockFocus } from "../useStockFocus";

/**
 * 슈퍼신호등 대시보드 (2026-08-26) — **이 체계가 정말 돈이 되는지 검증하는 자리.**
 *
 * 신호등 찾기의 슈퍼신호등 탭이 「오늘 뭐가 걸렸나」라면, 여기는 「걸린 것들이
 * 그 뒤로 어떻게 됐나」다. 편입 시점의 점수·가격을 못 박아 두고, 이후의 주가·점수·
 * 수급·시장을 따라가면서 세 가지에 답한다:
 *
 *   ① 지금 추적 중인 종목들은 어떤 상태인가        — 표
 *   ② 편입하면 며칠 뒤 얼마나 벌리나 (체계 검증)     — 요약 카드 + 채점표
 *   ③ 개별 종목은 왜 잘됐고 왜 이탈했나 (복기)      — 상세 시트 (이탈 기록·메모)
 */

const pct = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;

const cls = (v: number | null | undefined): string =>
  v === null || v === undefined ? "" : v >= 0 ? "positive" : "negative";

function GradeCell({
  g,
  base,
}: {
  g: { avg: number | null; n: number };
  /** 「전체」 줄의 같은 칸 — 이 값과의 차이가 이 표의 요점이다 */
  base?: number | null;
}) {
  const diff =
    g.avg !== null && base !== null && base !== undefined && Number.isFinite(base)
      ? g.avg - base
      : null;
  return (
    <td className={`num ${cls(g.avg)}`}>
      {g.avg === null ? (
        <span className="pt-n">-</span>
      ) : (
        <>
          {pct(g.avg)}
          <span className="pt-n"> ({g.n})</span>
          {/*
            **전체 대비**를 같이 적는다 (2026-08-31). 예전엔 절대값만 있어서
            「+0.8% 가 좋은 건가」에 답하려면 전체 줄을 눈으로 찾아 빼야 했다.
            이 표의 물음은 처음부터 「전체보다 나은가」 하나였다.
          */}
          {diff !== null && Math.abs(diff) >= 0.05 && (
            <i className={`gb-diff ${diff > 0 ? "positive" : "negative"}`}>
              {diff > 0 ? "+" : ""}
              {diff.toFixed(1)}
            </i>
          )}
        </>
      )}
    </td>
  );
}

/** 묶음 머리 — 무엇과 무엇을 견주는 구획인지 한 줄로 */
const GRADE_GROUPS: { key: SuperGradeRow["group"]; label: string; hint: string }[] = [
  { key: "base", label: "기준선", hint: "아래 모든 줄을 이 줄에 대고 읽습니다" },
  {
    key: "lists",
    label: "교집합 넓이 — ⚠️ 「넓을수록 좋다」는 기각됐습니다",
    hint:
      "19만 관측 실측: 3곳은 해가 없지만(초과 +1.36 vs 초록만 +1.40) 4곳 +1.33, 5곳 +0.90 으로 좁힐수록 나빠집니다. 여러 목록에 동시에 걸렸다는 건 「이미 뜨거운 자리」라는 뜻이라, 좁힐수록 초입이 걸러지고 늦은 것만 남습니다",
  },
  {
    key: "streak",
    label: "지속성 — 며칠째 걸리나",
    hint:
      "성적이 가장 크게 갈린 축입니다. 19만 관측 실측에서 이틀 연속이 최고였고(초과 +1.97%p) 사흘 이상은 +1.21 로 떨어집니다 — 그래서 무지개 문턱을 사흘에서 이틀로 내렸습니다. 원장도 같은 말을 합니다",
  },
  { key: "score", label: "편입 점수", hint: "신호등 점수가 높을수록 나은가" },
  { key: "universe", label: "어느 목록에서 왔나", hint: "목록마다 값어치가 다를 수 있습니다" },
];

/**
 * 체계 채점표 (2026-08-31 개편 — "이거 접을수 있게 하고 UI 개편 좀 하자").
 *
 * ## 무엇을 고쳤나
 *
 * 열넉 줄이 평평하게 늘어서 있었다. 그러면 **무엇과 무엇을 견주는 표인지가 안
 * 보인다** — 이 표는 원래 「축마다 짝으로 낸」 표인데 그 짝이 눈에 안 들어왔다.
 *
 *   ① 접힌다 — 기본은 접힘. 5일·20일이 아직 안 찬 동안에는 볼 것이 적다
 *   ② 묶음으로 나눈다 — 기준선 / 교집합 넓이 / 지속성 / 점수 / 목록
 *   ③ 빈 열을 안 그린다 — 「- (0)」 이 스물여덟 칸이나 있었다
 *   ④ 전체 대비 차이를 같이 적는다 — 이 표의 물음이 처음부터 그것이었다
 */
function GradeBoard({ rows, hidden }: { rows: SuperGradeRow[]; hidden: number }) {
  /* 펼쳐 둔 구간 하나 — 여럿 열면 표가 다시 길어진다 */
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("vntg.sd.grade") === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem("vntg.sd.grade", v ? "0" : "1");
      } catch {
        /* 못 적으면 다음에 또 접혀 있을 뿐 */
      }
      return !v;
    });
  };

  /*
   * **정렬** (2026-09-05) — 벤티지: "거기 표에 정렬 기능이 없다, 추가."
   *
   * ⚠️ 이 표는 **묶음으로 나뉘어 있다**(기준선·교집합·지속성·점수·목록). 정렬을 걸면
   * 그 묶음이 깨진다 — 그런데 그게 맞다. 「어느 구간이 제일 나았나」를 물을 때는 묶음이
   * 오히려 방해다. 그래서 **정렬 중에는 평평하게 펴고**, 정렬을 풀면(머리를 세 번 누르면)
   * 묶음이 돌아온다. 어느 쪽인지 표 아래 한 줄이 말해 준다.
   */
  const gSort = useSortableTable(rows);
  const flat = gSort.sortKey !== null && gSort.sortDir !== null;

  const base = rows.find((r) => r.group === "base");
  /*
   * 결론 카드 (2026-09-16 밤) — 표본이 찬 가장 긴 구간으로 견준다: 20일이 있으면 20일, 없으면 5일, 그것도 없으면 1일.
   * 「전체보다 나은 줄」과 「읽어도 되나」를 표 위에 세 줄로. 표는 표본 30 미만 흐리게 · +1%p 굵게만 한다.
   */
  const hKey: "d1" | "d5" | "d20" = rows.some((r) => r.d20.n > 0) ? "d20" : rows.some((r) => r.d5.n > 0) ? "d5" : "d1";
  const verdict = verdictOf(
    rows
      .filter((r) => r.group !== "score" && r.group !== "regime")
      .map((r) => ({
        label: r.label,
        base: r.group === "base",
        n: r[hKey].n,
        avg: r[hKey].avg,
        win: hKey === "d20" ? (r.win20?.rate ?? null) : hKey === "d1" ? (r.win1?.rate ?? null) : null,
      })),
    hKey === "d20" ? "20일 뒤" : hKey === "d5" ? "5일 뒤" : "1일 뒤",
  );
  const hasExcess = rows.some((r) => (r.ex20?.n ?? 0) > 0);
  /*
   * **아직 안 찬 열은 안 그린다.** 5일·20일이 전부 0건이면 「- (0)」 이 스물여덟 칸
   * 생기고, 그 사이에서 실제 값을 찾아야 한다. 없는 건 없다고 아래 한 줄로 적는다.
   */
  const cols = ([1, 5, 20] as const)
    .map((d) => ({
      d,
      key: `d${d}` as "d1" | "d5" | "d20",
    }))
    .filter((c) => rows.some((r) => r[c.key].n > 0));
  const pending = ([1, 5, 20] as const).filter((d) => !cols.some((c) => c.d === d));

  return (
    <section className="card sd-grade">
      <button className="gb-head" onClick={toggle}>
        <span className="gb-caret">{open ? "▾" : "▸"}</span>
        <b>체계 채점표</b>
        <span className="pt-n">
          편입 후 평균 수익률 — ⚠️ 「교집합이 넓을수록 좋다」는 실측에서 기각됐습니다
        </span>
        {!open && base && base.d1.n > 0 && (
          <span className="gb-peek">
            전체 <b className={cls(base.d1.avg)}>{pct(base.d1.avg)}</b>{" "}
            <span className="pt-n">(1일 · {base.d1.n}건)</span>
          </span>
        )}
      </button>

      {open && (
        <>
          <GradeVerdict v={verdict} hasExcess={hasExcess} what="슈퍼신호등" />
          <div className="data-table-wrap">
            <table className="data-table gb-table">
              <thead>
                <tr>
                  <SortableTh columnKey="label" label="구간" accessor={(r) => r.label} sort={gSort} />
                  {cols.map((c) => (
                    <SortableTh
                      key={c.d}
                      columnKey={c.key}
                      label={`${c.d}일 뒤`}
                      /* 못 잰 것은 가장 작게 — 안 찬 구간이 1등처럼 보이면 안 된다 */
                      accessor={(r) => r[c.key].avg ?? -Infinity}
                      sort={gSort}
                      className="num"
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {flat &&
                  gSort.sorted.map((r) => (
                    <Fragment key={r.label}>
                      <tr
                        className={`${r.group === "base" ? "gb-base" : ""}${
                          r.d1.n > 0 && r.d1.n < 5 ? " gb-thin" : ""
                        }${verdict.emphasis[r.label] ? ` gv-${verdict.emphasis[r.label]}` : ""} gd-click${openRow === r.label ? " on" : ""}`}
                        onClick={() => setOpenRow((v) => (v === r.label ? null : r.label))}
                        title="눌러서 이 구간의 속을 봅니다 — 분포·중앙값·손익비"
                      >
                        <td>
                          <span className="gd-caret">{openRow === r.label ? "▾" : "▸"}</span>
                          {r.label}
                        </td>
                        {cols.map((c) => (
                          <GradeCell
                            key={c.d}
                            g={r[c.key]}
                            base={r.group === "base" ? null : (base?.[c.key].avg ?? null)}
                          />
                        ))}
                      </tr>
                      {openRow === r.label && r.detail && (
                        <GradeDetailRow
                          detail={r.detail}
                          avgSame={sameAvg(r.detail, r.ex1, r.ex5, r.ex20)}
                          span={cols.length + 1}
                        />
                      )}
                    </Fragment>
                  ))}
                {!flat &&
                  GRADE_GROUPS.map((g) => {
                  const list = rows.filter((r) => r.group === g.key);
                  if (list.length === 0) return null;
                  return (
                    <Fragment key={g.key}>
                      {g.key !== "base" && (
                        <tr className="gb-sep">
                          <td colSpan={cols.length + 1}>
                            <b>{g.label}</b>
                            <span className="pt-n"> — {g.hint}</span>
                          </td>
                        </tr>
                      )}
                      {list.map((r) => {
                        /*
                         * 전체와 똑같은 줄은 **서버가 이미 뺐다** — 편입 규칙이 이미
                         * 요구하는 조건이라 편입분 전부가 만족해서 영영 안 갈린다.
                         * 몇 줄을 뺐는지는 `gradeHidden` 으로 와서 아래에 적는다.
                         */
                        return (
                        <Fragment key={r.label}>
                        {/*
                          줄을 누르면 **속**이 펼쳐진다 (2026-09-04) — 분포·중앙값·
                          손익비·시장 이긴 비율. 신호등 분석 채점표와 **같은 조각**을 쓰고
                          서버 셈도 한 곳이다(`gradeStats`). 두 원장을 견주는 표라
                          자가 다르면 비교가 거짓이 된다.
                        */}
                        <tr
                          className={`${r.group === "base" ? "gb-base" : ""}${
                            /* 표본이 적은 줄은 흐리게 — 숨기지는 않는다 */
                            r.d1.n > 0 && r.d1.n < 5 ? " gb-thin" : ""
                          }${verdict.emphasis[r.label] ? ` gv-${verdict.emphasis[r.label]}` : ""} gd-click${openRow === r.label ? " on" : ""}`}
                          onClick={() => setOpenRow((v) => (v === r.label ? null : r.label))}
                          title="눌러서 이 구간의 속을 봅니다 — 분포·중앙값·손익비"
                        >
                          <td>
                            <span className="gd-caret">{openRow === r.label ? "▾" : "▸"}</span>
                            {r.label}
                          </td>
                          {cols.map((c) => (
                            <GradeCell
                              key={c.d}
                              g={r[c.key]}
                              base={r.group === "base" ? null : (base?.[c.key].avg ?? null)}
                            />
                          ))}
                        </tr>
                        {openRow === r.label && r.detail && (
                          <GradeDetailRow
                            detail={r.detail}
                            avgSame={sameAvg(r.detail, r.ex1, r.ex5, r.ex20)}
                            span={cols.length + 1}
                          />
                        )}
                        </Fragment>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* 지금 묶음이 살아 있나 아닌가 — 안 적으면 「묶음이 왜 사라졌지」가 된다 */}
          <p className="pt-n">
            {flat
              ? "정렬 중이라 묶음(기준선·교집합·지속성…)을 폈습니다 — 머리를 한 번 더 누르면 원래 순서로 돌아갑니다."
              : "머리를 누르면 정렬합니다 (내림 → 오름 → 원래). 정렬하면 묶음이 잠시 펴집니다."}
          </p>
          <p className="sim-warn">
            ⚠️ <b>지금은 이 표로 판단하지 마세요.</b> 편입분이 {base?.d1.n ?? 0}건뿐이고{" "}
            {pending.length > 0 && (
              <>
                <b>{pending.join("·")}일 뒤 열이 아직 안 찼습니다</b> — 그만큼 시간이 지난
                편입분이 없어서 열 자체를 안 그렸습니다.{" "}
              </>
            )}
            하루짜리 수익률 스무 건으로는 아무것도 증명되지 않습니다.
            <br />
            <b>기준을 고치려면 설정 &gt; 시뮬레이터를 보세요</b> — 거기는 19만 관측입니다.
            이 표는 그것과 역할이 다릅니다: 시뮬레이터는 <b>가상 채점</b>이고, 여기는{" "}
            <b>실제로 담은 것</b>의 성적입니다. 그 차이는 값어치가 있지만, 표본이 차야 뜻이
            생깁니다.
          </p>
          <p className="pt-n sd-hint">
            괄호는 <b>표본 수</b>, 작은 숫자는 <b>전체 대비 차이(%p)</b>입니다. 이 표의
            물음은 「이 줄이 전체보다 나은가」 하나입니다.
            <br />
            {hidden > 0 && (
              <>
                <b>{hidden}줄은 뺐습니다</b> — 편입 규칙이 이미 그 조건을 요구해서 편입분
                전부가 만족하는 줄입니다(값이 전체와 똑같습니다). 문턱을 낮추면 갈리기
                시작하고, 그때 저절로 다시 나옵니다.
                <br />
              </>
            )}
            지금까지 실제로 갈린 축은 <b>지속성</b> 하나입니다(하루만 걸림 ↔ 이틀 이상 반복).
            무지개 등급을 거기 둔 이유입니다.
          </p>
        </>
      )}
    </section>
  );
}

/**
 * 표의 열 정의 (2026-08-31 — "열이 꽤 많아졌으니 강조할 부분들이 강조해서
 * 표시해야 눈에 띌듯. 그리고 표 순서도 변경가능하게").
 *
 * 열을 JSX 로 흩어 두면 **순서를 바꿀 수가 없다** — 머리와 몸이 같은 순서여야
 * 하는데 둘이 따로 적혀 있으면 한쪽만 옮겨져 표가 어긋난다. 배열 하나로 두고
 * 머리·몸이 같은 배열을 돈다.
 *
 * `emph` 는 **눈이 먼저 가야 하는 열**이다. 열다섯 개가 같은 무게로 있으면
 * 아무것도 안 보인다 — 성적(편입 대비·지수 대비)과 지금 상태(당일)만 굵게 둔다.
 */
interface Ctx {
  crossOnly: boolean;
  daily: NonNullable<SuperEntry["daily"]>;
  nowScore: number | null;
  scoreDelta: number | null;
}

interface Col {
  key: string;
  label: string;
  hint?: string;
  /** 눈이 먼저 가야 하는 열 — 굵게, 배경으로 살짝 띄운다 */
  emph?: boolean;
  /** 숫자 열 — 오른쪽 정렬 */
  num?: boolean;
  sortable?: boolean;
  accessor?: (e: SuperEntry) => string | number;
  cell: (e: SuperEntry, x: Ctx) => React.ReactNode;
  /** 값에 따라 색을 입힌다 (등락) */
  tone?: (e: SuperEntry) => number | null | undefined;
}

const COLS: Col[] = [
  {
    key: "state",
    label: "상태",
    accessor: (e) => (e.active !== false ? 1 : 0),
    cell: (e) => (e.active !== false ? "🟢" : "⛔"),
  },
  {
    key: "name",
    label: "종목",
    accessor: (e) => e.name,
    cell: (e) => (
      <>
        <b>{e.name}</b>{" "}
        {/* 어느 그룹에서 온 종목인지 — 🌟 슈퍼 원장 · ⚡ 교차 그룹 */}
        {e.groupTags?.includes("super") && <span title="슈퍼신호등 원장 (교집합 편입)">🌟</span>}
        {e.groupTags?.includes("cross") && (
          <span title="교차 — 슈퍼신호등이면서 그날 주도주 태그도 달린 종목 (주도주 ∩ 슈퍼)">⚡</span>
        )}{" "}
        <span className="pt-n">{e.code}</span>
      </>
    ),
  },
  {
    key: "added",
    label: "편입일",
    accessor: (e) => e.addedDate,
    cell: (e) => (
      <>
        {e.addedDate.slice(5)}
        {/* 오늘 편입 — 첫날에만 붙는다 */}
        {e.isNew && (
          <span className="ss-new" title="오늘 편입됐습니다">
            N
          </span>
        )}
      </>
    ),
  },
  {
    key: "seen",
    label: "반복",
    hint: "교집합에 걸린 날이 몇 번인가 — 편입 후 며칠과는 다른 값입니다",
    num: true,
    accessor: (e) => e.seenCount,
    cell: (e, x) => (x.crossOnly ? "-" : `${e.seenCount}일`),
  },
  {
    key: "dsince",
    label: "경과",
    hint: "편입일로부터 며칠 — 편입 당일은 0일",
    num: true,
    accessor: (e) => e.daysSince ?? 0,
    cell: (e) => `${e.daysSince ?? 0}일`,
  },
  {
    key: "lists",
    label: "목록",
    num: true,
    accessor: (e) => e.lists.length,
    cell: (e, x) => (x.crossOnly ? "-" : `${e.lists.length}곳`),
  },
  {
    key: "score",
    label: "점수",
    num: true,
    accessor: (e) => e.score,
    cell: (e, x) =>
      x.crossOnly ? (
        "-"
      ) : (
        <>
          {e.score}
          {x.scoreDelta !== null && x.scoreDelta !== 0 && (
            <i className={x.scoreDelta > 0 ? "positive" : "negative"}> →{x.nowScore}</i>
          )}
        </>
      ),
  },
  {
    /*
     * **편입가** (2026-09-02) — 신호등 분석 표에는 있는데 여기만 없었다.
     * 「지금 얼마인가」만 있고 「얼마에 담았나」가 없으면 편입 대비 %가
     * 어디서 나온 숫자인지 확인할 길이 없다.
     */
    key: "addedPrice",
    label: "편입가",
    num: true,
    accessor: (e) => e.addedPrice ?? -1,
    cell: (e) => (e.addedPrice ? e.addedPrice.toLocaleString("ko-KR") : "-"),
  },
  {
    key: "price",
    label: "현재가",
    num: true,
    accessor: (e) => e.price ?? -1,
    cell: (e) => (e.price ? e.price.toLocaleString("ko-KR") : "-"),
  },
  {
    key: "today",
    label: "당일",
    num: true,
    emph: true,
    accessor: (e) => e.changeRate ?? -9999,
    tone: (e) => e.changeRate,
    cell: (e) => pct(e.changeRate),
  },
  {
    key: "theme",
    label: "무리",
    hint: "든 네이버 테마 중 오늘 가장 강한 것 — 식으면 이탈이 가깝다",
    accessor: (e) => e.theme?.changeRate ?? -9999,
    cell: (e) =>
      e.theme ? (
        <>
          <span className="sd-theme-name">{e.theme.name}</span>{" "}
          <b className={cls(e.theme.changeRate)}>{pct(e.theme.changeRate)}</b>
          {e.theme.streak >= 2 && <i className="lens-streak">{e.theme.streak}일↑</i>}
        </>
      ) : (
        "-"
      ),
  },
  {
    key: "etfBack",
    label: "ETF 뒷배",
    hint: "테마로 담은 상위 3 ETF 의 오늘 평균 (신호등 뒷배와 같은 규칙)",
    num: true,
    accessor: (e) => e.etfBack?.rate ?? -9999,
    tone: (e) => e.etfBack?.rate,
    cell: (e) => (e.etfBack ? pct(e.etfBack.rate) : "-"),
  },
  {
    key: "since",
    label: "편입 대비",
    num: true,
    emph: true,
    accessor: (e) => e.sinceAdded ?? -9999,
    tone: (e) => e.sinceAdded,
    cell: (e) => pct(e.sinceAdded),
  },
  {
    key: "d1",
    label: "+1일",
    num: true,
    accessor: (e) => e.returns?.d1 ?? -9999,
    tone: (e) => e.returns?.d1,
    cell: (e) => pct(e.returns?.d1),
  },
  {
    key: "d5",
    label: "+5일",
    num: true,
    accessor: (e) => e.returns?.d5 ?? -9999,
    tone: (e) => e.returns?.d5,
    cell: (e) => pct(e.returns?.d5),
  },
  {
    key: "d20",
    label: "+20일",
    num: true,
    accessor: (e) => e.returns?.d20 ?? -9999,
    tone: (e) => e.returns?.d20,
    cell: (e) => pct(e.returns?.d20),
  },
  /*
   * **지수 대비** (2026-08-31) — 이 열이 없으면 위의 +1/+5/+20 은 뜻이 없다.
   * 「+1일 -0.13%」가 나쁜 건지는 그날 시장을 알아야 답할 수 있다. 강조한다.
   */
  {
    key: "ex1",
    label: "지수 대비 +1",
    hint: "같은 날짜 코스피 수익률을 뺀 값(%p) — 「남보다 나았나」",
    num: true,
    emph: true,
    accessor: (e) => e.excess?.d1 ?? -9999,
    tone: (e) => e.excess?.d1,
    cell: (e) => pp(e.excess?.d1),
  },
  {
    key: "ex5",
    label: "지수 대비 +5",
    hint: "같은 날짜 코스피 수익률을 뺀 값(%p)",
    num: true,
    accessor: (e) => e.excess?.d5 ?? -9999,
    tone: (e) => e.excess?.d5,
    cell: (e) => pp(e.excess?.d5),
  },
  {
    key: "ex20",
    label: "지수 대비 +20",
    hint: "같은 날짜 코스피 수익률을 뺀 값(%p)",
    num: true,
    accessor: (e) => e.excess?.d20 ?? -9999,
    tone: (e) => e.excess?.d20,
    cell: (e) => pp(e.excess?.d20),
  },
  /*
   * **이탈 후** — 이탈 규칙이 맞았는지 재는 유일한 길이다.
   * 부호는 이탈한 사람 관점: 양수면 「나오고 나서 올랐다(아까웠다)」.
   * 그래서 색을 **뒤집는다** — 올랐으면 빨강이 아니라 아쉬움이다.
   */
  {
    key: "ax5",
    label: "이탈 후 +5",
    hint: "이탈일 종가 대비 — 양수면 나오고 나서 올랐다는 뜻(이탈이 일렀다)",
    num: true,
    accessor: (e) => e.afterExit?.d5 ?? -9999,
    cell: (e) =>
      e.afterExit?.d5 == null ? (
        "-"
      ) : (
        <span className={e.afterExit.d5 > 0 ? "negative" : "positive"}>{pct(e.afterExit.d5)}</span>
      ),
  },
  {
    key: "ax20",
    label: "이탈 후 +20",
    hint: "이탈일 종가 대비 — 양수면 나오고 나서 올랐다는 뜻(이탈이 일렀다)",
    num: true,
    accessor: (e) => e.afterExit?.d20 ?? -9999,
    cell: (e) =>
      e.afterExit?.d20 == null ? (
        "-"
      ) : (
        <span className={e.afterExit.d20 > 0 ? "negative" : "positive"}>{pct(e.afterExit.d20)}</span>
      ),
  },
  {
    /*
     * **장세** (2026-09-02) — 편입일의 시장 상태. 신호등 분석과 같은 칸이다.
     *
     * 폭이 좁은 날의 초록은 실측에서 시장에 -2.15%p 졌다. 그런 날 담은
     * 종목인지 아닌지는 성적을 읽을 때 먼저 보게 되는 값이다.
     *
     * 두 글자로 적고 폭·신고가는 툴팁에 둔다 — 「정상 (폭 57.1%)」이 줄마다
     * 되풀이되면 칸만 넓게 먹고 아무것도 안 알려 준다.
     */
    key: "regime",
    label: "장세",
    sortable: false,
    cell: (e) => (
      <span
        className={`lt-regime ${e.regime?.weak ? "negative" : ""}`}
        title={
          e.regime
            ? `편입일 시장 폭 ${e.regime.breadth ?? "-"}% · 신고가 ${e.regime.newHigh ?? "-"}${
                e.regime.weak ? " — 폭이 좁은 날의 초록은 실측에서 시장에 -2.15%p 졌습니다" : ""
              }`
            : "편입일 장세를 못 읽었습니다"
        }
      >
        {e.regime ? (e.regime.weak ? "약함" : "정상") : "-"}
      </span>
    ),
  },
  {
    key: "note",
    label: "메모",
    sortable: false,
    cell: (e) => (
      <>
        {(e.exits ?? []).length > 0 && "⛔"}
        {e.note && "📝"}
      </>
    ),
  },
];

/** 칸의 클래스 — 숫자·강조·등락색을 한자리에서 정한다 */
function cellCls(c: Col, e: SuperEntry): string {
  const bits: string[] = [];
  if (c.num) bits.push("num");
  if (c.emph) bits.push("sd-emph");
  if (c.key === "name") bits.push("sticky-col");
  if (c.key === "theme") bits.push("sd-theme-cell");
  if (c.key === "note") bits.push("sd-note-cell");
  if (c.tone) {
    const v = c.tone(e);
    if (v !== null && v !== undefined && Number.isFinite(v)) bits.push(cls(v));
  }
  return bits.join(" ");
}

/** %p — 초과수익은 퍼센트포인트다. %와 섞이면 둘 다 못 읽는다 */
function pp(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%p`;
}

export function SuperDashboardPage({
  onSelectStock,
}: {
  onSelectStock: (code: string, name: string) => void;
}) {
  const [entries, setEntries] = useState<SuperEntry[]>([]);
  const [grade, setGrade] = useState<SuperGradeRow[]>([]);
  /** 전체와 값이 똑같아 서버가 뺀 줄 수 — 조용히 사라지면 「안 재나?」로 읽힌다 */
  const [gradeHidden, setGradeHidden] = useState(0);
  const [stats, setStats] = useState<SuperStats | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ code: string; name: string } | null>(null);
  const [showExited, setShowExited] = useState(true);
  /*
   * 창 연동 (2026-08-27 — 「슈퍼신호등에서 종목 클릭하면 보드판에 반영이 안 되네」).
   * 종목 고르는 길은 원래 App.onSelectStock 하나로 모이는데, 이 표의 행 클릭은
   * 슈퍼 전용 시트를 열려고 그 길을 안 지난다 — 그래서 연동 전파만 따로 얹는다.
   * StockDetail 모달은 안 띄운다(이 화면의 본체는 슈퍼 상세 시트다). 연동이
   * 꺼져 있으면 publish 가 스스로 아무 일도 하지 않는다.
   */
  const { publish } = useStockFocus();

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const r = await api.signalSuper();
      setEntries(r.entries);
      setGrade(r.grade);
      setGradeHidden(r.gradeHidden ?? 0);
      setStats(r.stats);
      setLastRun(r.lastRunDate);
    } catch (e) {
      setError(e instanceof Error ? e.message : "불러오기 실패");
    } finally {
      setLoading(false);
    }
  }

  /**
   * 원장에서 뺀다 (2026-09-01) — 벤티지: "내가 봐서 시가총액이 너무 적거나
   * 거래대금 너무 적은건 지워버리게."
   *
   * 이탈과 다르다. 이탈은 「걸렸었는데 벗어났다」는 기록이라 남기고, 삭제는
   * 「애초에 볼 게 아니었다」라 진짜로 뺀다 — 못 사는 종목이 원장에 남으면
   * 살 수 없었던 수익률이 섞여 성적 평균을 오염시킨다.
   */
  function remove(code: string, name: string) {
    if (
      !window.confirm(
        `${name} 을(를) 원장에서 뺍니다.

관심종목의 자동 그룹에서도 같이 빠집니다. 되돌릴 수 없습니다.`,
      )
    )
      return;
    void api
      .signalSuperRemove(code)
      .then(() => load())
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "삭제 실패"));
  }

  useEffect(() => {
    void load();
  }, []);

  /*
   * **현재가·당일이 최대 10분 묵던 것** (2026-09-21 — 벤티지: "슈퍼신호등 당일시세랑 해당종목 현재가랑 싱크가
   * 맞지 않음").
   *
   * 서버가 두 칸을 **마켓 스냅샷**에서 붙여 주는데 그 캐시가 장중 10분이다(`marketSnapshot.INTRADAY_TTL_MS`).
   * 두 칸끼리는 맞지만 **둘 다 같이 늙어서**, 종목을 눌러 상세로 들어가면 거기 실시간가와 눈에 띄게 어긋났다.
   *
   * 이 화면은 다른 목록 화면(시세분석·거래상위)과 달리 실시간 덮기가 아예 없었다. 그렇다고 실시간을 걸기도
   * 애매하다 — 구독 정원(175)은 **관심종목 + 거래대금 상위**로 차 있어서 슈퍼 종목이 들 수도, 안 들 수도 있다.
   * 줄마다 신선도가 다르면 오히려 못 믿는다. 그래서 **모든 줄에 고르게** 묶음 시세(ka10095 통합가, 서버 60초
   * 캐시)를 30초마다 얹는다 — 조회는 50종목당 한 번이다.
   */
  const [live, setLive] = useState<Record<string, { price: number; changeRate: number }>>({});
  const tabActive = useTabActive();
  useEffect(() => {
    const codes = [...new Set(entries.filter((e) => e.active !== false).map((e) => e.code))].filter((c) => /^\d{6}$/.test(c));
    if (codes.length === 0) return;
    let alive = true;
    const pull = () => {
      /*
       * ⚠️ `document.visibilityState` 로는 **모자란다** (2026-09-21 회귀 점검). 이 앱은 열린 인앱 탭을
       * 언마운트하지 않으므로, 슈퍼신호등을 한 번 열어 두면 다른 화면을 보는 내내 30초마다 키움을 때렸다.
       * 브라우저 탭이 앞에 있는 한 `visibilityState` 는 계속 "visible" 이다 — 인앱 탭 얘기가 아니다.
       * 다른 폴러(useSection·useRealtime)와 같은 손잡이(`useTabActive`)를 쓴다.
       */
      if (!tabActive || document.visibilityState !== "visible") return;
      api
        .marketQuotes(codes)
        .then((r) => alive && setLive(r.quotes))
        .catch(() => undefined);
    };
    pull();
    const t = window.setInterval(pull, 30_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [entries, tabActive]);

  /* 얹기 — 값이 온 종목만 갈아끼운다. 안 온 종목은 스냅샷 값 그대로(빈 칸으로 만들지 않는다) */
  const fresh = useMemo(
    () =>
      entries.map((e) => {
        const q = live[e.code];
        if (!q) return e;
        /*
         * **「편입 후」도 같이 고쳐야 한다** (2026-09-21 회귀 점검). 현재가·당일만 새 값으로 갈면
         * 편입 대비 수익률은 서버가 **같은 스냅샷 가격**으로 만든 10분 묵은 값이라, 고치려던 어긋남이
         * 옆 칸으로 옮겨 갈 뿐이다. 같은 가격에서 다시 낸다.
         */
        const sinceAdded = e.addedPrice > 0 ? ((q.price - e.addedPrice) / e.addedPrice) * 100 : e.sinceAdded;
        return { ...e, price: q.price, changeRate: q.changeRate, sinceAdded };
      }),
    [entries, live],
  );

  const visible = showExited ? fresh : fresh.filter((e) => e.active !== false);
  /*
   * 기본 정렬 = **지금 점수 높은 순** (2026-08-27 사용자 지정 "점수높은순으로").
   * 점수는 일별 기록의 마지막(오늘 자)이 있으면 그걸, 없으면 편입 점수를 쓴다 —
   * 지금 센 놈이 위로 오는 게 보는 목적에 맞다. 추적 중이 이탈보다 먼저다.
   * 머리 클릭 정렬은 이 위에 얹힌다(3번째 클릭 「원래 순서」= 이 순서).
   */
  const nowScoreOf = (e: SuperEntry): number => {
    const daily = e.daily ?? [];
    return daily.length > 0 ? daily[daily.length - 1].score : e.score;
  };
  const ranked = [...visible].sort((a, b) => {
    const act = Number(b.active !== false) - Number(a.active !== false);
    if (act !== 0) return act;
    return nowScoreOf(b) - nowScoreOf(a);
  });
  /*
   * 열 순서는 **사용자가 바꾼다** (2026-08-31 — "나중에 보는 우선순위가
   * 달라질 수도 있으니깐"). 시세분석 표와 같은 훅·같은 저장소(서버, 기기 공유).
   * ⚠️ 머리와 몸이 **같은 배열**을 돌아야 한다 — 따로 적으면 한쪽만 옮겨져 표가 어긋난다.
   */
  /*
   * ## **신호등 분석 표와 같은 차례** (2026-09-02)
   *
   * 벤티지: "슈퍼신호등도 일반 신호등이랑 표 똑같이 만들자" / "이거 신호등
   * 분석이랑 동일하게 맞추라니깐 이미 클릭하면 나오는 대시보드에 차트 녹였잖아"
   *
   * 두 원장은 편입 규칙만 다르고 보는 것이 똑같다. 표가 다르면 눈이 매번
   * 다시 적응해야 하고, 같은 값을 다른 이름으로 부르면(「테마」 vs 「무리」)
   * 두 화면을 견줄 수가 없다.
   *
   * **COLS 배열은 안 건드리고 기본 차례만 여기서 정한다** — 배열을 옮기면
   * 셀 정의까지 통째로 움직여서 실수가 나기 쉽다. 저장해 둔 순서가 있으면
   * 그게 이긴다(사람이 끌어 놓은 것이 우선이다).
   *
   * 앞쪽 열여덟은 신호등 분석과 **같은 순서·같은 이름**이고, 뒤쪽 다섯
   * (지수대비 +1·+5 · 이탈 후 +5·+20 · 메모)은 슈퍼 원장에만 있는 값이다.
   *
   * ⚠️ 「점수 흐름」·「주가 흐름」 스파크라인은 뺐다 — 행을 누르면 열리는 시트에
   * **두 곡선을 겹쳐** 그리므로(점수 왼쪽 축, 주가 오른쪽 축) 표에서 따로 볼
   * 이유가 없어졌다. 오히려 떨어져 있으면 시점을 눈으로 맞춰야 했다.
   */
  const DEFAULT_COL_ORDER = [
    "state",
    "name",
    "lists",
    "score",
    "seen",
    "dsince",
    "added",
    "addedPrice",
    "price",
    "today",
    "since",
    "theme",
    "etfBack",
    "d1",
    "d5",
    "d20",
    "ex20",
    "regime",
    /* 여기부터는 슈퍼 원장에만 있는 것 */
    "ex1",
    "ex5",
    "ax5",
    "ax20",
    "note",
  ];
  const colOrder = useCardOrder("super.cols", DEFAULT_COL_ORDER);
  const orderedCols = [...COLS].sort((a, b) => colOrder.orderOf(a.key) - colOrder.orderOf(b.key));

  const sort = useSortableTable(ranked);

  /* 승률 카드의 게이지 — 50% 가 동전 던지기 선이다 */
  const winBar = (w: { rate: number | null; n: number }) => (
    <div className="sd-win">
      <div className="sd-win-bar">
        <span style={{ width: `${w.rate ?? 0}%` }} />
        <i className="sd-win-half" />
      </div>
      <b>{w.rate === null ? "-" : `${w.rate.toFixed(0)}%`}</b>
      <span className="pt-n">{w.n}건</span>
    </div>
  );

  return (
    <div>
      <RefreshBar onRefresh={load} loading={loading} />
      {error && <div className="error-banner">{error}</div>}

      <p className="page-note">
        매일 15:45, <b>일곱 목록에서 각각 상위 500종목</b>을 받아 그중{" "}
        <b>3곳 이상에 동시에 걸린 종목</b>을 추리고, 그 안에서 <b>J레이더 A(진입)·B(대기)</b>인 것을
        편입해 따라갑니다. 편입 시점을
        못 박아 두고 이후 주가·점수·수급·시장을 기록합니다 — <b>슈퍼신호등 체계 자체를
        검증하는 자리</b>입니다. {lastRun && <>마지막 편입 실행 {lastRun}.</>}
      </p>

      {/* ── 요약 카드 ─────────────────────────────────── */}
      {stats && (
        <div className="sd-cards">
          <div className="sd-card">
            <span className="sd-card-label">추적 중</span>
            <b className="sd-card-big">{stats.activeCount}</b>
            <span className="pt-n">오늘 신규 {stats.todayAdded}</span>
          </div>
          <div className="sd-card">
            <span className="sd-card-label">이탈</span>
            <b className="sd-card-big">{stats.exitedCount}</b>
            <span className="pt-n">기록은 남습니다</span>
          </div>
          <div className="sd-card">
            <span className="sd-card-label">5일 뒤 승률</span>
            {winBar(stats.win.d5)}
          </div>
          <div className="sd-card">
            <span className="sd-card-label">20일 뒤 승률</span>
            {winBar(stats.win.d20)}
          </div>
          {(stats.best || stats.worst) && (
            <div className="sd-card">
              <span className="sd-card-label">20일 최고 / 최악</span>
              <span className="sd-card-line">
                {stats.best && (
                  <>
                    <b className="positive">{pct(stats.best.v)}</b> {stats.best.name}
                  </>
                )}
              </span>
              <span className="sd-card-line">
                {stats.worst && (
                  <>
                    <b className="negative">{pct(stats.worst.v)}</b> {stats.worst.name}
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── 체계 채점표 ───────────────────────────────── */}
      {grade.length > 0 && <GradeBoard rows={grade} hidden={gradeHidden} />}

      {/* ── 종목 표 ──────────────────────────────────── */}
      <div className="filter-row">
        <button className={`filter-btn ${showExited ? "active" : ""}`} onClick={() => setShowExited((v) => !v)}>
          이탈 포함 {showExited ? "켬" : "끔"}
        </button>
        {/* 열을 드래그로 옮길 수 있으면 되돌릴 수도 있어야 한다 (2026-09-01) */}
        <OrderResetButton order={colOrder} what="열 순서" />
        <span className="pt-n">행을 누르면 흐름 상세(주가·점수·수급·이탈 기록)가 열립니다</span>
      </div>

      {entries.length === 0 && !loading && (
        <div className="empty">
          아직 편입된 종목이 없습니다 — 평일 15:45 에 자동으로 뽑습니다. 신호등 찾기 &gt;
          슈퍼신호등 탭에서 「지금 돌리기」로 바로 돌릴 수도 있습니다.
        </div>
      )}

      {visible.length > 0 && (
        <div className="data-table-wrap">
          <table className="data-table sd-table">
            <thead>
              <tr>
                {orderedCols.map((c) =>
                  c.sortable === false ? (
                    <th
                      key={c.key}
                      className={c.emph ? "sd-emph" : undefined}
                      title={c.hint}
                      {...colOrder.drag.props(c.key)}
                    >
                      {c.label}
                    </th>
                  ) : (
                    <SortableTh
                      key={c.key}
                      columnKey={c.key}
                      label={c.label}
                      accessor={c.accessor!}
                      sort={sort}
                      className={`${c.emph ? "sd-emph " : ""}${colOrder.drag.cls(c.key)}`}
                      thProps={{ title: c.hint, ...colOrder.drag.props(c.key) }}
                    />
                  ),
                )}
                {/*
                  삭제 열은 **드래그 밖**이다 (2026-09-01). 열 순서를 바꿔도 늘
                  맨 끝에 있어야 손이 기억한다 — 지우는 단추가 자리를 옮겨 다니면
                  잘못 누른다.
                */}
                <th title="원장에서 뺍니다">삭제</th>
              </tr>
            </thead>
            <tbody>
              {sort.sorted.map((e) => {
                const daily = e.daily ?? [];
                const nowScore = daily.length > 0 ? daily[daily.length - 1].score : null;
                const scoreDelta = nowScore !== null ? nowScore - e.score : null;
                /* 교차 그룹에서만 온 줄 — 슈퍼 원장(점수·이탈 체계)이 없어 관찰만 한다 */
                const crossOnly = e.groupTags != null && !e.groupTags.includes("super");
                return (
                  <tr
                    key={e.code}
                    className={`sd-row${e.active === false ? " exited" : ""}`}
                    onClick={() => {
                      /* 교차 전용은 슈퍼 상세가 없다 — 종목 상세(연동 포함)로 */
                      if (crossOnly) onSelectStock(e.code, e.name);
                      else {
                        setDetail({ code: e.code, name: e.name });
                        publish(e.code, e.name);
                      }
                    }}
                  >
                    {/*
                      **종목명 칸만 종목 상세로** (2026-09-06).

                      벤티지: "종목 누르면 종목상세가 안 들어가져." 이 앱의 다른 종목
                      목록은 전부 행을 누르면 종목 상세가 뜨는데, 이 화면과 신호등
                      분석 둘만 제 상세 시트를 연다. 시트가 이 화면의 본체라 그건
                      그대로 두되, 종목 상세로 가는 길이 시트 안 아이콘 하나뿐이라
                      **못 찾는 게 당연했다.**

                      종목 이름을 누르면 그 종목이 나오는 것은 이 앱 어디서나 참이어야
                      하는 규칙이다. 나머지 칸은 여전히 슈퍼 이야기라 시트로 간다.
                    */}
                    {orderedCols.map((c) => (
                      <td
                        key={c.key}
                        className={`${cellCls(c, e)}${c.key === "name" ? " stk-cell" : ""}`}
                        title={
                          c.key === "name"
                            ? "종목 상세 — 다른 칸을 누르면 슈퍼 상세입니다"
                            : undefined
                        }
                        onClick={
                          c.key === "name"
                            ? (ev) => {
                                ev.stopPropagation();
                                onSelectStock(e.code, e.name);
                              }
                            : undefined
                        }
                      >
                        {c.cell(e, { crossOnly, daily, nowScore, scoreDelta })}
                      </td>
                    ))}
                    {/* 시가총액·거래대금이 너무 적어 애초에 볼 게 아니었던 종목을 뺀다 */}
                    <td className="lt-del">
                      <button
                        className="sd-del"
                        title="원장에서 뺍니다 — 관심종목의 자동 그룹에서도 같이 빠집니다"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          remove(e.code, e.name);
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {detail && (
        <SuperDetailSheet
          code={detail.code}
          name={detail.name}
          onClose={() => setDetail(null)}
          onOpenStock={onSelectStock}
          onChanged={() => void load()}
        />
      )}
    </div>
  );
}
