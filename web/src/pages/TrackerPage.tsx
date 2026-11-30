import { useCallback, useEffect, useState } from "react";
import { api, type BasketJob, type BasketReport, type BasketStat } from "../api";

/**
 * 추적기 — **바구니별 성적을 나란히** (2026-11-30).
 *
 * 벤티지: "쌍끌이 종목, 주포 올+, 외국인 올+, 슈퍼신호등, 신호등 80점 이상 … 각
 * 항목들의 상승률 분석할 수 있는 메뉴 … 과연 어떤 데이터가 검증이 가능한지 보자고"
 *
 * 이 화면이 답하는 물음은 하나다 — **「아무거나 산 것보다 나은가」.**
 * 그래서 모든 숫자가 **같은 날 전체 평균을 뺀 값**이고, 맨 윗줄이 그 기준선(전체)이다.
 * 절대 상승률로 줄을 세우면 장이 좋은 날에 많이 걸리는 조건이 실력으로 둔갑한다.
 */

const GROUPS: BasketStat["group"][] = ["수급", "신호등", "교집합", "기타"];
const GROUP_NOTE: Record<BasketStat["group"], string> = {
  수급: "누가 사들였나 — 원장의 일별 순매수로 판정합니다",
  신호등: "오늘 설정으로 **과거를 다시 채점**한 값입니다 (설정을 바꾸면 이 줄도 바뀝니다)",
  교집합: "둘을 겹쳤을 때 — 이 화면의 진짜 물음입니다",
  기타: "흔히 쓰는 조건들. 되는지 안 되는지 같은 자로 재 봅니다",
};

/** 초과수익 칸 — 0 을 기준으로 색이 갈린다 */
function Exc({ v }: { v: number | null }) {
  if (v === null) return <td className="num tk-na">-</td>;
  const cls = v > 0.3 ? "up" : v < -0.3 ? "dn" : "flat";
  return (
    <td className={`num tk-e ${cls}`}>
      {v > 0 ? "+" : ""}
      {v.toFixed(2)}
    </td>
  );
}

export function TrackerPage() {
  const [report, setReport] = useState<BasketReport | null>(null);
  const [job, setJob] = useState<BasketJob | null>(null);
  /** 표본이 그 뒤로 새로 쌓였나 — 그러면 다시 잴 거리가 있다는 뜻 */
  const [stale, setStale] = useState(false);
  const [err, setErr] = useState("");
  const [sort, setSort] = useState<"e20" | "e10" | "e5" | "e1" | "perDay" | "win20">("e20");

  const load = useCallback(async () => {
    try {
      setErr("");
      const got = await api.basketReport();
      setReport(got.report);
      setStale(got.stale);
      setJob(got.job);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "불러오지 못했습니다");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /* 재는 동안만 짧게 물어본다 — 끝나면 멈춘다 */
  useEffect(() => {
    if (job?.status !== "running") return;
    const t = setInterval(() => {
      void api
        .basketJob()
        .then((j) => {
          setJob(j);
          if (j.status !== "running") void load();
        })
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [job?.status, load]);

  async function run(force: boolean) {
    try {
      setErr("");
      const got = await api.basketRun(force);
      setJob(got.job);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "다시 재지 못했습니다");
    }
  }

  const all = report?.baskets.find((b) => b.key === "all") ?? null;
  /** 가장 좋은 바구니 — 하루 5개는 걸려야 실전에서 쓸 수 있다 */
  const best = report
    ? [...report.baskets]
        .filter((b) => b.key !== "all" && b.perDay >= 5 && b.e20 !== null)
        .sort((a, b) => (b.e20 ?? 0) - (a.e20 ?? 0))[0]
    : null;

  return (
    <div className="tk-page">
      <div className="tk-head">
        <h2>추적기</h2>
        <span className="tk-sub">
          조건마다 바구니를 만들고, 그 뒤 성적을 <b>같은 자</b>로 잽니다.
        </span>
        <span className="tk-spacer" />
        <button className="tk-btn-g" onClick={() => void run(false)} disabled={job?.status === "running"}>
          {job?.status === "running" ? "재는 중…" : "다시 재기"}
        </button>
      </div>

      {err && <div className="error-banner">{err}</div>}

      {/*
        장중에 50MB 를 저절로 읽지 않는다 — **누르는 건 사람**이다.
        새로 쌓였다는 것만 알리고, 언제 돌릴지는 화면을 보는 사람이 정한다.
      */}
      {stale && report && job?.status !== "running" && (
        <div className="page-note tk-stale">
          표본이 그 뒤로 <b>새로 쌓였습니다</b> — 「다시 재기」를 누르면 최근 날짜까지 넣어 다시 셉니다.
          (장중에는 서버가 무거워지니 <b>마감 뒤</b>를 권합니다)
        </div>
      )}

      {job && job.status !== "idle" && (
        <div className="page-note tk-job">
          {job.status === "running" ? "표본을 훑는 중입니다 — 50MB라 한참 걸립니다." : job.msg}
        </div>
      )}

      {!report && (
        <div className="page-note">
          아직 잰 적이 없습니다. <b>다시 재기</b>를 누르면 표본을 훑어 바구니별 성적을 냅니다.
        </div>
      )}

      {report && (
        <>
          <div className="tk-meta">
            <span>
              <b>{report.n.toLocaleString("ko-KR")}</b> 관측
            </span>
            <span>{report.codeCount.toLocaleString("ko-KR")}종목</span>
            <span>
              {report.from.slice(4, 6)}/{report.from.slice(6, 8)} ~ {report.to.slice(4, 6)}/{report.to.slice(6, 8)} ({report.days}거래일)
            </span>
            <span className="tk-dim">잰 때 {new Date(report.builtAt).toLocaleString("ko-KR")}</span>
          </div>

          {/*
            맨 위에 결론 한 줄. 표만 주면 열다섯 줄을 눈으로 훑어야 하는데,
            이 화면을 여는 이유는 「그래서 뭘 보면 되냐」이기 때문이다.
          */}
          {best && (
            <div className="tk-verdict">
              <span className="tk-v-icon">{best.icon}</span>
              <div>
                <b>{best.label}</b> 이(가) 가장 낫습니다 — 20일 초과수익 <b className="up">+{best.e20?.toFixed(2)}%</b>,
                하루 <b>{best.perDay}개</b>, 승률 {best.win20?.toFixed(1)}%.
                <div className="tk-v-sub">
                  하루 5개 미만으로 걸리는 바구니는 뺐습니다 — 성적이 좋아도 <b>살 것이 없으면</b> 쓸 수 없습니다.
                </div>
              </div>
            </div>
          )}

          <div className="tk-legend">
            <b>초과수익</b>은 그 종목 수익률에서 <b>같은 날 전체 평균</b>을 뺀 값입니다. <b>0 이면 아무거나 산 것과
            같다</b>는 뜻이고, 그것이 이 화면이 답하는 물음입니다. 매수는 신호 다음 날 <b>시가</b>, 매도는 N거래일 뒤
            <b> 종가</b>입니다. 승률·MFE·MAE 는 초과가 아니라 <b>그대로의 값</b>입니다 — 장을 탑니다.
            {all && (
              <>
                {" "}
                기준선인 전체 승률은 <b>{all.win20?.toFixed(1)}%</b>, 최대하락 <b>{all.mae?.toFixed(1)}%</b> 였습니다.
              </>
            )}
          </div>

          {GROUPS.map((g) => {
            const rows = report.baskets.filter((b) => b.group === g && b.key !== "all");
            if (rows.length === 0) return null;
            const sorted = [...rows].sort((a, b) => (b[sort] ?? -999) - (a[sort] ?? -999));
            return (
              <section key={g} className="card tk-card">
                <div className="tk-g-head">
                  <strong>{g}</strong>
                  <span className="tk-g-note">{GROUP_NOTE[g]}</span>
                </div>
                <div className="tk-wrap">
                  <table className="tk-table">
                    <thead>
                      <tr>
                        <th className="tk-th-l">바구니</th>
                        <th className="tk-th-n" onClick={() => setSort("perDay")} title="하루 평균 몇 개 걸렸나">
                          하루
                        </th>
                        <th className="tk-th-n">표본</th>
                        <th className="tk-th-n tk-sep" onClick={() => setSort("e1")}>1일</th>
                        <th className="tk-th-n" onClick={() => setSort("e5")}>5일</th>
                        <th className="tk-th-n" onClick={() => setSort("e10")}>10일</th>
                        <th className={`tk-th-n${sort === "e20" ? " on" : ""}`} onClick={() => setSort("e20")}>20일</th>
                        <th className="tk-th-n tk-sep" onClick={() => setSort("win20")}>승률</th>
                        <th className="tk-th-n" title="보유 중 최대 상승 평균">최대↑</th>
                        <th className="tk-th-n" title="보유 중 최대 하락 평균 — 손절을 어디 둘지의 재료">최대↓</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* 기준선을 **각 표 맨 위에** 다시 깐다 — 스크롤해 내려가면 비교 대상을 잊는다 */}
                      {all && (
                        <tr className="tk-base">
                          <td className="tk-l">
                            <span className="tk-ic">{all.icon}</span>
                            <span className="tk-lb">{all.label}</span>
                            <span className="tk-desc">기준선</span>
                          </td>
                          <td className="num">{all.perDay}</td>
                          <td className="num tk-dim">{all.n.toLocaleString("ko-KR")}</td>
                          <td className="num tk-sep tk-na">0.00</td>
                          <td className="num tk-na">0.00</td>
                          <td className="num tk-na">0.00</td>
                          <td className="num tk-na">0.00</td>
                          <td className="num tk-sep">{all.win20?.toFixed(1)}%</td>
                          <td className="num up">{all.mfe?.toFixed(1)}</td>
                          <td className="num dn">{all.mae?.toFixed(1)}</td>
                        </tr>
                      )}
                      {sorted.map((b) => (
                        <tr key={b.key} className={b.e20 !== null && b.e20 < 0 ? "tk-bad" : ""}>
                          <td className="tk-l">
                            <span className="tk-ic">{b.icon}</span>
                            <span className="tk-lb">{b.label}</span>
                            <span className="tk-desc">{b.desc}</span>
                          </td>
                          <td className="num" title={`${report.days}거래일 동안 ${b.n.toLocaleString("ko-KR")}관측`}>
                            {b.perDay}
                          </td>
                          <td className="num tk-dim">{b.n.toLocaleString("ko-KR")}</td>
                          <Exc v={b.e1} />
                          <Exc v={b.e5} />
                          <Exc v={b.e10} />
                          <Exc v={b.e20} />
                          <td className="num tk-sep">{b.win20 === null ? "-" : `${b.win20.toFixed(1)}%`}</td>
                          <td className="num up">{b.mfe?.toFixed(1) ?? "-"}</td>
                          <td className="num dn">{b.mae?.toFixed(1) ?? "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}

          <div className="page-note tk-foot">
            <b>이 표가 답하지 못하는 것.</b> ① 표본은 신호 다음 날 시가에 사서 <b>손절 없이</b> 들고 간 성적입니다 —
            최대↓ 칸이 그 사이 얼마나 아팠는지를 말해 줍니다. ② 기간이 <b>{report.from.slice(0, 4)}년 봄~가을</b>
            한 구간뿐이라, 다른 장세에서도 같을지는 아직 모릅니다. ③ 주포(투신·연기금·사모)는 표본에 <b>5·20일</b> 두
            칸만 있어 쌍끌이가 시세분석 표(여섯 칸)보다 아주 조금 넓습니다. ④ 슈퍼신호등은 편입 원장이 따로 있어
            아직 이 표에 없습니다 — 다음에 붙입니다.
          </div>
        </>
      )}
    </div>
  );
}
