import { isTradingDate } from "./tradingDay.js";
import type { RoutineCheck, RoutineItem, RoutineLog, RoutineSlot } from "./routineStore.js";

/**
 * 하루 루틴 밑의 **독한 한마디** (2026-12-23 — 벤티지: "나에대한 평가 좀 내려줘라. 아주 독한 말로 …
 * 시나리오 여러개 세워서 아주 정신 차리게 해줘. 잘했으면 잘했다고도 해주고").
 *
 * 지키는 선 셋:
 *   ① **숫자는 전부 체크 기록에서 센다.** 독한 말이 거짓이면 한 번 보고 안 믿는다.
 *   ② **때리는 건 행동이지 사람이 아니다.** 「안 했다」는 말하고 「너는 못난 놈이다」는 말하지 않는다.
 *   ③ **잴 수 없는 날은 안 때린다** — 휴장일, 아직 안 온 날, 아직 시각이 안 된 항목.
 *
 * AI 를 안 부른다. 규칙이 상황을 고르고, 같은 상황이면 날짜로 문장을 돌린다.
 */

export type VerdictMode =
  | "future" | "rest" | "early" | "idle" | "going"
  | "perfectRun" | "perfectBack" | "perfect"
  | "most" | "back" | "half" | "low"
  | "zero" | "zeroFew" | "zeroLong";

export interface RoutineVerdict {
  date: string;
  mode: VerdictMode;
  good: boolean;
  title: string;
  body: string;
  /** 기록에서 센 사실 */
  facts: string[];
  /** 「이대로 가면」 갈래들 */
  scenarios: { name: string; text: string }[];
  /** 지금 할 것 하나 */
  next: string | null;
}

interface Day {
  date: string;
  due: RoutineItem[];
  done: number;
  checks: Record<string, RoutineCheck>;
}

const SLOTS: RoutineSlot[] = ["오전", "오후", "저녁"];
/** 돌아보는 폭(거래일) */
const WINDOW = 20;
/** 한 해 거래일 — 어림수 */
const YEAR_DAYS = 245;
/** 이 시각 전에는 오늘을 성적으로 치지 않는다 */
const DAY_END = "21:00";

const kst = (ms: number): Date => new Date(ms + 9 * 3600_000);
const keyOf = (d: Date): string => d.toISOString().slice(0, 10).replace(/-/g, "");
const dash = (k: string): string => `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`;
const md = (k: string): string => `${Number(k.slice(4, 6))}/${Number(k.slice(6, 8))}`;
const prevKey = (k: string): string => keyOf(new Date(Date.parse(`${dash(k)}T00:00:00Z`) - 86400_000));

const LINES: Record<VerdictMode, [string, string][]> = {
  future: [["아직 안 온 날이다", "미리 체크할 생각 말고 오늘 칸부터 채워."]],
  rest: [["오늘은 쉬는 날이다", "쉬는 건 죄가 아니다. 다음 장 열리는 날에도 쉬는 게 죄다."]],
  /* 아침 — 0개인 게 당연하다. 오늘은 안 때리고 지난 기록만 들이민다 */
  early: [
    ["오늘은 아직 안 버렸다", "지금 0개인 건 당연하다. 밤에도 0개면 그건 네 탓이다. 첫 줄부터 해."],
    ["새 판이다. 이번엔 다르게 해라", "아침엔 누구나 결심한다. 결심은 됐고 체크로 보여 줘."],
    ["정신 차릴 기회가 하루 더 왔다", "이 기회를 몇 번을 날렸는지 밑에 적어 놨다. 읽고 바로 시작해."],
  ],
  /* 낮부터 저녁까지 아직 0개 */
  idle: [
    ["반나절이 갔는데 아직 0개다", "아직 되돌릴 수 있다. 이따가 한다는 말로 넘긴 날이 전부 빨간 칸이 됐다."],
    ["언제 시작할 건데", "지금까지 0개다. 하루가 안 끝났을 뿐이지 이대로면 또 버린 날이다."],
  ],
  /* 밤 9시 전, 하나라도 했다 */
  going: [
    ["{done}개 했다. 멈추지 마라", "시작한 건 잘했다. 남은 건 {remain}개. 여기서 손 놓으면 늘 하던 그 짓이다."],
    ["손은 댔네. 이제 끝을 내라", "{done}개 했고 {remain}개 남았다. 시작은 누구나 한다. 넌 끝을 못 내서 문제였다."],
  ],
  perfectRun: [
    ["잘했다. {run}일째 다 했다", "이건 운이 아니라 실력이다. 자랑해도 된다. 내일도 하고 나서."],
    ["{run}일 연속 완주. 인정한다", "남들이 결심만 하는 동안 너는 했다. 이 기세를 끊는 것도 너뿐이다."],
  ],
  perfectBack: [
    ["돌아왔구나. 잘했다", "바닥에서 하루를 통째로 채웠다. 제일 어려운 날을 넘겼으니 내일은 핑계가 없다."],
    ["봐라, 하면 되잖아", "못 한 게 아니라 안 한 거였다는 걸 네 손으로 증명했다. 그러니 내일도 해."],
  ],
  perfect: [
    ["다 했다. 잘했다", "군말 없다. 이게 네가 하겠다던 하루다."],
    ["오늘은 깔 게 없다", "한 줄도 안 빠졌다. 내일도 이러면 그때부터 습관이라고 불러 준다."],
  ],
  most: [
    ["한 건 인정한다. 근데 왜 또 끝을 못 내", "{left}개 남기고 손 놨다. 다 와서 놓는 그 버릇이 매매에서 네 돈을 깎아 먹는다."],
    ["잘 가다가 꼭 여기서 퍼진다", "{left}개가 그렇게 어렵냐. 어려운 게 아니라 귀찮은 거다. 귀찮아서 지는 게 제일 창피한 거다."],
  ],
  back: [
    ["{zerosBefore}거래일 버려 놓고 {done}개로 때울 셈이냐", "다시 손댄 것 하나는 잘했다. 거기까지다. {left}개는 오늘도 내팽개쳤다. 이걸로 뿌듯해하면 진짜 답 없다."],
    ["{done}개 하고 생색내지 마라", "{zerosBefore}거래일을 통째로 날린 사람이 할 소리가 아니다. 돌아온 건 인정하는데, {left}개 비워 둔 건 또 도망친 거다."],
  ],
  half: [
    ["반만 할 거면 뭐 하러 시작했냐", "쉬운 것만 골라 찍고 불편한 건 못 본 척했다. 네 돈이 새는 데가 정확히 그 못 본 척한 자리다."],
    ["적당히 하는 놈은 적당히 안 잃는다. 크게 잃는다", "{left}개 비워 놓고 할 만큼 했다고 하지 마라. 시장은 네 사정 안 봐준다."],
  ],
  low: [
    ["한심하다. 이걸 했다고 할 수 있냐", "{total}개 중 {done}개. 네가 정한 규칙을 네가 제일 우습게 안다. 그런 규칙을 시장 앞에서 지킬 리가 없다."],
    ["시늉 좀 그만해", "{done}개 찍고 {left}개 버렸다. 속는 사람은 너 하나뿐이고, 돈 잃는 사람도 너 하나뿐이다."],
    ["정신 차려. 장난하냐", "하겠다고 적은 것도 너고 {left}개를 내팽개친 것도 너다. 탓할 사람이 아무도 없다."],
  ],
  zero: [
    ["0개. 하루를 통째로 쓰레기통에 버렸다", "바빴다는 소리 하지 마라. 폰 볼 시간은 있었고 체크 하나 할 시간은 없었다는 거냐."],
    ["오늘 한 게 아무것도 없다. 창피한 줄 알아라", "이러고 매매 버튼을 눌렀으면 그건 투자가 아니라 돈 버리는 취미다."],
  ],
  zeroFew: [
    ["{zeros}거래일째 0개. 이제 실수라고 하지 마라", "하루는 실수고 {zeros}거래일은 네 선택이다. 부자 되고 싶다는 입하고 노는 손이 따로 논다."],
    ["또 0이다. 지겹지도 않냐", "{zeros}거래일 연속이다. 내일부터 한다는 말, 어제도 했고 그제도 했을 거다. 그 말 이제 아무도 안 믿는다. 너도 안 믿잖아."],
  ],
  zeroLong: [
    ["{zeros}거래일 연속 0개. 슬럼프 같은 소리 하지 마라", "그냥 때려치운 거다. 때려치운 주제에 돈은 벌고 싶고. 아니라고 할 거면 말하지 말고 지금 하나 해."],
    ["{zeros}거래일 동안 손 하나 까딱 안 했다", "네가 노는 동안 네 돈 노리는 놈들은 하루도 안 쉬었다. 준비 안 한 놈 돈이 준비한 놈한테 가는 데가 주식판이다."],
    ["경제적 자유? {zeros}거래일째 빈칸인데?", "꿈은 거창하고 하루는 텅 비었다. 체크 하나 못 하면서 무슨 수로 큰돈을 지키냐. 정신 차려."],
  ],
};

/** 그날 해야 했던 항목. 만든 당일은 체크가 있을 때만 센다 — 밤에 만들어 놓고 그날을 0점으로 치면 억울하다 */
function dayAt(date: string, items: RoutineItem[], log: RoutineLog): Day {
  const checks = log[date] ?? {};
  const dow = new Date(`${dash(date)}T00:00:00Z`).getUTCDay();
  const due = items.filter((it) => {
    const ok = Boolean(checks[it.id]?.done);
    if (!ok && keyOf(kst(Date.parse(it.createdAt))) >= date) return false;
    if (it.archived && !ok) return false;
    return it.days.length === 0 || it.days.includes(dow);
  });
  return { date, due, done: due.filter((it) => checks[it.id]?.done).length, checks };
}

export function buildVerdict(date: string, items: RoutineItem[], log: RoutineLog, nowMs = Date.now()): RoutineVerdict {
  const now = kst(nowMs);
  const today = keyOf(now);
  const hhmm = now.toISOString().slice(11, 16);
  const isToday = date === today;
  const seed = Number(date.slice(4, 6)) * 31 + Number(date.slice(6, 8));

  /* 돌아볼 날들 — 최근 것부터. 휴장일은 뭐라도 한 날만 센다 */
  const past: Day[] = [];
  const first = items.reduce((m, it) => {
    const k = keyOf(kst(Date.parse(it.createdAt)));
    return k < m ? k : m;
  }, date);
  for (let k = prevKey(date); k >= first && past.length < WINDOW; k = prevKey(k)) {
    const d = dayAt(k, items, log);
    if (d.due.length === 0 || (d.done === 0 && !isTradingDate(dash(k)))) continue;
    past.push(d);
  }

  const cur = dayAt(date, items, log);
  const undone = cur.due.filter((it) => !cur.checks[it.id]?.done);
  /* 오늘은 **시각이 지난 것만** 밀린 것이다. 시각 없는 항목은 밤 9시부터 센다 */
  const overdue = isToday ? undone.filter((it) => (it.at ?? "21:00") <= hhmm) : undone;
  const judged = cur.done + overdue.length;
  const rate = judged > 0 ? cur.done / judged : 0;
  const complete = cur.due.length > 0 && undone.length === 0;

  let zerosBefore = 0;
  while (zerosBefore < past.length && past[zerosBefore].done === 0) zerosBefore += 1;
  let runBefore = 0;
  while (runBefore < past.length && past[runBefore].done >= past[runBefore].due.length) runBefore += 1;
  const zeros = zerosBefore + 1;

  let mode: VerdictMode;
  if (date > today) mode = "future";
  else if (cur.due.length === 0 || (cur.done === 0 && !isTradingDate(dash(date)))) mode = "rest";
  else if (complete) mode = runBefore >= 1 ? "perfectRun" : zerosBefore >= 2 ? "perfectBack" : "perfect";
  /*
   * **하루가 안 끝났으면 하루를 판정하지 않는다** (2026-12-24 07:55 에 「하루를 통째로 버렸다」가 떴다 —
   * 벤티지: "아침 시간엔 0개인게 당연한거 아니냐"). 06:00 리포트 시각이 지났다고 그날을 망친 게 아니다.
   */
  else if (isToday && hhmm < DAY_END) mode = cur.done > 0 ? "going" : hhmm < "13:00" ? "early" : "idle";
  else if (cur.done === 0) mode = zeros >= 5 ? "zeroLong" : zeros >= 2 ? "zeroFew" : "zero";
  else if (rate >= 0.6) mode = "most";
  else if (zerosBefore >= 2) mode = "back";
  else mode = rate >= 0.4 ? "half" : "low";

  const fill = (s: string): string =>
    s
      .replace(/\{run\}/g, String(runBefore + 1))
      .replace(/\{zeros\}/g, String(zeros))
      .replace(/\{zerosBefore\}/g, String(zerosBefore))
      .replace(/\{done\}/g, String(cur.done))
      .replace(/\{left\}/g, String(isToday ? overdue.length : undone.length))
      .replace(/\{remain\}/g, String(undone.length))
      .replace(/\{total\}/g, String(cur.due.length));
  const [title, body] = LINES[mode][seed % LINES[mode].length];
  const good = mode.startsWith("perfect");
  const out: RoutineVerdict = { date, mode, good, title: fill(title), body: fill(body), facts: [], scenarios: [], next: null };
  if (mode === "future") return out;

  /* ---- 사실 ---- */
  /* 아침엔 오늘 대신 **직전 거래일**을 들이민다 */
  if (mode === "early" && past.length > 0) {
    const y = past[0];
    out.facts.push(
      y.done >= y.due.length
        ? `지난 거래일(${md(y.date)})은 다 했다. 잘했다. 오늘도 그대로 해라.`
        : `지난 거래일(${md(y.date)})은 ${y.due.length}개 중 ${y.done}개로 끝냈다. 오늘도 그럴 거냐.`,
    );
  }
  /* 오늘이 아직 안 끝났으면 오늘을 성적에 안 넣는다(다 했으면 넣는다) */
  const span = mode === "rest" || (isToday && !complete) ? past : [cur, ...past].slice(0, WINDOW);
  const n = span.length;
  const zeroDays = span.filter((d) => d.done === 0).length;
  const fullDays = span.filter((d) => d.done >= d.due.length).length;
  if (n >= 3) {
    out.facts.push(
      zeroDays === 0
        ? `최근 ${n}거래일 동안 빈 날이 하루도 없다. 이건 잘한 거다.`
        : `최근 ${n}거래일 중 ${zeroDays}일을 그냥 날렸다. 다 한 날은 ${fullDays}일.`,
    );
  }

  /* 칸마다 — 제일 버려진 칸 */
  const slotStat = SLOTS.map((slot) => {
    let due = 0;
    let done = 0;
    for (const d of span) for (const it of d.due) if (it.slot === slot) {
      due += 1;
      if (d.checks[it.id]?.done) done += 1;
    }
    return { slot, due, done, rate: due > 0 ? done / due : 1 };
  }).filter((s) => s.due > 0);
  const worst = [...slotStat].sort((a, b) => a.rate - b.rate)[0];
  if (n >= 3 && worst && worst.rate < 0.5) {
    out.facts.push(
      worst.done === 0
        ? `${worst.slot} 할 일은 ${n}거래일 동안 단 한 번도 안 했다. ${worst.due}번 기회가 있었고 ${worst.due}번 다 버렸다.`
        : `제일 도망 다닌 건 ${worst.slot}. ${worst.due}번 중 ${worst.done}번 했다. ${worst.due - worst.done}번 도망쳤다.`,
    );
  }

  /* 체크한 시각이 말해 주는 것 */
  const ticks = cur.due
    .filter((it) => cur.checks[it.id]?.done && cur.checks[it.id].at)
    .map((it) => ({ it, ms: Date.parse(cur.checks[it.id].at) }))
    .filter((t) => Number.isFinite(t.ms))
    .sort((a, b) => a.ms - b.ms);
  const dawn = ticks.filter((t) => {
    const k = kst(t.ms);
    return keyOf(k) === date && k.getUTCHours() < 5 && (t.it.at ?? "") >= "06:00";
  });
  const later = ticks.filter((t) => keyOf(kst(t.ms)) > date);
  let burst = 0;
  for (let i = 0; i < ticks.length; i += 1) {
    let j = i;
    while (j + 1 < ticks.length && ticks[j + 1].ms - ticks[i].ms <= 30_000) j += 1;
    burst = Math.max(burst, j - i + 1);
  }
  if (dawn.length > 0) {
    out.facts.push(
      `「${dawn[0].it.label}」 ${dawn[0].it.at} 일정인데 ${kst(dawn[0].ms).toISOString().slice(11, 16)}에 체크했다. 전날 몫이면 전날 칸에 찍고, 아니면 하지도 않고 찍은 거다. 기록까지 속이면 진짜 끝이다.`,
    );
  } else if (later.length > 0) {
    out.facts.push(`${later.length}개는 날짜가 지나서 찍었다. 했으면 그 자리에서 찍어라.`);
  } else if (burst >= 3) {
    out.facts.push(`${burst}개를 30초 안에 몰아서 찍었다. 했다는 기록인지 눌렀다는 기록인지는 너만 안다.`);
  }

  /* ---- 시나리오 ---- */
  if (n >= 3) {
    const perYear = (c: number): number => Math.round((c / n) * YEAR_DAYS);
    const avg = span.reduce((s, d) => s + d.done / d.due.length, 0) / n;
    if (zeroDays === 0 && avg >= 0.8) {
      out.scenarios.push(
        { name: "이대로 가면", text: `1년이면 ${perYear(fullDays)}일을 다 채운다. 이 정도 하는 사람 드물다.` },
        { name: "하루 봐주면", text: "하루가 이틀 되고 이틀이 0이 된다. 무너지는 건 늘 「오늘만」에서 시작한다." },
        { name: "끝까지 밀면", text: "잘하고 있을 때가 제일 위험하다. 여기서 안 풀어지면 그때부터는 누가 안 시켜도 돌아간다." },
      );
    } else {
      const missed = Math.round((1 - avg) * 100);
      out.scenarios.push({
        name: "이대로 가면",
        text:
          zeroDays > 0
            ? `1년 ${YEAR_DAYS}거래일 중 ${perYear(zeroDays)}일을 또 날린다. 내년 이맘때도 똑같은 계좌, 똑같은 후회로 이 빨간 글씨를 읽고 있을 거다. 나이만 한 살 더 먹고.`
            : `해야 할 일의 ${missed}%를 1년 내내 빼먹는다. 내년 이맘때도 똑같은 자리에서 똑같은 후회 한다. 나이만 한 살 더 먹고.`,
      });
      out.scenarios.push({
        name: "또 넘기면",
        text: "빈손으로 다음 장을 연다. 오르는 거 보고 급하게 따라 사고, 왜 샀는지 모르니 손절도 못 한다. 그 돈은 준비한 놈 주머니로 간다.",
      });
      if (worst) {
        out.scenarios.push({
          name: `${worst.slot} 하나만 하면`,
          text: `하루 한 줄씩만 해도 1년이면 ${YEAR_DAYS}번이다. 최근 ${n}거래일은 ${worst.done}번이었다. 하루 한 줄도 못 하겠으면 큰돈 얘기는 꺼내지도 마라.`,
        });
      }
      out.scenarios.push({
        name: "내일부터 다 하면",
        text: `10거래일만 채워도 최근 ${n}거래일에 다 한 날 ${fullDays}일을 ${fullDays >= 10 ? "이어 간다" : "넘어선다"}. 2주다. 2주도 못 버티면 능력이 아니라 의지가 없는 거다.`,
      });
    }
  }

  /* ---- 지금 할 것 하나 — 제일 버려진 칸에서 ---- */
  if (isToday && undone.length > 0 && mode !== "rest") {
    const pool = overdue.length > 0 ? overdue : undone;
    const pick = (overdue.length > 0 ? pool.find((it) => it.slot === worst?.slot) : undefined) ?? pool[0];
    out.next = `변명 말고 지금 이거 하나 해: ${pick.label}`;
  }
  return out;
}
