import { noteFrame } from "./afterProbe.js";
import { isForeignBroker } from "./foreignBroker.js";
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RealtimeClient, RealtimeFrame } from "./realtimeClient.js";

/**
 * 실시간으로 받은 값을 **쌓아 둔다.**
 *
 * ## 왜 쌓나
 *
 * 화면은 켜졌다 꺼진다. 거래원 시간대별이 쓸모없어진 이유가 그것이다 —
 * 보고 있을 때만 점이 찍히니 장 끝난 뒤엔 같은 값이 몇 줄 남았다.
 * **서버가 하루 종일 물고 쌓아야** 「10시에 누가 사고 있었나」에 답할 수 있다.
 *
 * ## 무엇을 쌓고 무엇을 안 쌓나
 *
 * **다 쌓으면 안 된다.** 체결(`0B`)은 초당 수십 건이라 하루면 수백만 줄이 되는데,
 * 화면이 원하는 건 「지금 값」이지 「모든 틱」이 아니다. 그건 **최신값만** 둔다.
 *
 * 시계열이 필요한 것은 **누적값이 시간에 따라 어떻게 변했나**를 묻는 것들이다 —
 * 프로그램매매(`0w`)와 거래원(`0F`). 이건 30초에 한 점씩 남긴다.
 * 그 정도면 하루 700점 남짓이라 그림이 되면서 파일도 감당된다.
 *
 * ## 파일로 남기는 이유
 *
 * 서버가 다시 뜨면 메모리는 비지만 **흘러간 시간은 안 돌아온다.** 폴링이면 나중에
 * 다시 물어보면 되는데 실시간은 놓치면 끝이다. 그래서 주기적으로 디스크에 적고,
 * 뜰 때 그날 것을 도로 읽는다.
 *
 * 날짜가 바뀌면 새 파일이다 — 하루가 분석의 단위다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, "..", "data", "realtime");
/* 날짜별 **칸 이름만** 담는다 — 값이 아니라 이름이라 몇 KB 다 (2026-11-17) */
const KEYS_FILE = join(DATA_DIR, "dayKeys.json");

/**
 * 시계열로 남길 TR — 나머지는 최신값만.
 *
 * `0B`(체결)는 **안 쌓는다.** 초당 수십 건이라 부피도 문제지만, 무엇보다
 * **키움이 시간별 체결강도를 조회(`ka10046`)로 준다** — 5·20·60분 평균까지 얹어서.
 * 조회로 얻는 걸 실시간으로 또 쌓을 이유가 없다(쌓아 봐야 물고 있던 종목만 남는다).
 */
/*
 * 시계열로 쌓는 것들.
 *
 * `0B`(체결)를 넣었다 — **복기의 뼈대**다. 프로그램과 거래원이 「누가」라면 체결은
 * 「그때 얼마에 얼마나」다. 체결강도(228)가 특히 그렇다. 돈이 몰리는데 강도가 100
 * 아래면 그 돈은 파는 쪽이라는 걸 나중에 되짚을 수 있어야 한다.
 *
 * 호가(`0D`)는 안 넣는다. 30초에 한 번 찍는 호가는 **그 순간의 사진**일 뿐이라
 * 되짚어 볼 값이 못 되는데, 양은 넷 중 제일 많다. 지금처럼 볼 때만 건다.
 */
const SERIES_TYPES = new Set(["0w", "0F", "0B"]);
/**
 * VI 는 **값이 아니라 사건**이다.
 *
 * 30초에 한 점씩 찍으면 그 사이에 걸린 VI 를 통째로 놓친다. 오는 족족 기록한다.
 * 하루 수백 건이라 그래도 감당된다.
 *
 * `1h` 는 종목을 지정해도 **전체 종목**이 온다(문서 명시). 한 번만 걸면 시장 전체다.
 */
const VI_TYPE = "1h";
/** 몇 초에 한 점 */
const SAMPLE_SEC = 30;

/**
 * 시계열에 **남길 FID만.**
 *
 * 예전엔 프레임에 온 걸 통째로 담았다. 6종목일 땐 아무 문제가 없었는데 300종목으로
 * 넓히면 **안 쓰는 칸이 파일의 3할**이다. 거래원 프레임은 창구 이름(141~145·151~155)이
 * 특히 큰데, 화면은 **코드로 찾으므로** 이름을 쓰지 않는다(이름은 조회로 따로 받는다).
 *
 * 지금 화면이 쓰는 것만 남긴다. 나중에 다른 게 필요해지면 여기 한 줄 더하면 되고,
 * 그 전에 지나간 날은 못 되살린다는 것만 알고 있으면 된다.
 */
const KEEP: Record<string, Set<string>> = {
  /*
   * 체결.
   *
   * ## 2026-08-25 장중에 **원본 43개를 눈으로 확인했다**
   *
   * 오래 「확인 못 했다」로 남아 있던 자리다. 삼성전자 프레임을 그대로 열어 값과
   * 맞춰 보고 아래를 추가했다 — **추측이 아니라 실측이다.**
   *
   *   기존  10 현재가 · 12 등락률 · 13 누적거래량 · 20 체결시각 · 228 체결강도
   *
   *   추가  15 체결량(부호가 방향 — 음수면 매도 체결)
   *         14 누적거래대금
   *         16·17·18 시가·고가·저가 — **장중 고저 갱신을 되짚을 수 있다**
   *         290 장구분 — 정규장인지 시간외인지. 이게 있어야 나중에 섞어 읽지 않는다
   *         9081 거래소 — KRX / NXT. 통합으로 물면 어느 쪽 체결인지가 정보다
   *
   * 안 넣은 것: 창구·호가 잔량 계열(1030~1072 등)은 `0F`·`0D` 가 이미 맡고,
   * 시가총액(311)은 조회로 언제든 낼 수 있어 매 프레임 쌓을 값이 아니다.
   *
   * ⚠️ **여기 없는 FID 는 지나간 날을 못 되살린다.** 나중에 필요해지면 그날부터다.
   */
  "0B": new Set([
    "10", "12", "13", "20", "228",
    "14", "15", "16", "17", "18", "290", "9081",
  ]),
  /*
   * 해외 체결(FE) — ⚠️ **문서 기준 후보다** (2026-08-25 등록 탐침만 통과, 프레임 실측 전).
   * 여기 목록은 시계열(series)에 남길 것만 거른다 — `latest` 에는 어차피 전 필드가
   * 남으므로, 미국장이 열리는 밤에 실측해서 이 목록을 확정한다.
   * 10 현재가 · 11 대비 · 12 등락률 · 13 누적거래량 · 20 체결시각 · 228 체결강도 · 290 장구분
   */
  "FE": new Set(["10", "11", "12", "13", "20", "228", "290"]),
  // 프로그램매매: 매도수량·금액 202·204, 매수수량·금액 206·208, 순매수 210·212, 증감 213
  "0w": new Set(["20", "202", "204", "206", "208", "210", "212", "213", "215"]),
  // 거래원: 매도 코드 146~150·수량 161~165·증감 166~170, 매수 코드 156~160·수량 171~175·증감 176~180
  "0F": new Set([
    ...Array.from({ length: 5 }, (_, i) => [
      String(146 + i),
      String(156 + i),
      String(161 + i),
      String(166 + i),
      String(171 + i),
      String(176 + i),
    ]).flat(),
    /*
     * **외국계 합계도 이 프레임에 있었다** (2026-10-15).
     *
     * 벤티지: "프로그램은 화면 안 열어놔도 쌓고 있잖아 얘는 왜?" — 그때 「외국계는
     * 조회에만 있다」고 답했는데 **문서를 보고 한 말**이었다. 세어 보니 `0F` 에 우리가
     * 안 쓰는 칸이 스물일곱 개 오고 있었고(health 「거래원필드」), 번호의 뜻은
     * **값을 맞춰서** 알아냈다 — 거래원 조회가 준 외국계 매도·매수와 같은 칸을 센다
     * (`fxFidProbe`, 59표본 전부 딱 맞음. 근접 0):
     *
     *   261 = 외국계 매도 · 263 = 외국계 매수 · 267 = 외국계 순매수 (단위: 주)
     *
     * 세 칸을 남기면 외국계도 프로그램(`0w`)처럼 **화면과 무관하게 하루 종일** 쌓인다.
     * 262·264·268 은 증감으로 보이는데 안 받는다 — 증감은 앞 점과의 차이로 우리가 낸다.
     */
    "261",
    "263",
    "267",
  ]),
};

function trim(type: string, values: Record<string, string>): Record<string, string> {
  const keep = KEEP[type];
  if (!keep) return values;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (keep.has(k)) out[k] = v;
  return out;
}
/** 되짚어 읽은 지난 날 파일을 몇 분 들고 있을지 */
const DAY_CACHE_MS = 10 * 60 * 1000;

export interface ViEvent {
  /** 우리가 받은 시각 HHmmss */
  at: string;
  code: string;
  name: string;
  /** VI발동구분 */
  kind: string;
  /** 정적/동적/동적+정적 */
  apply: string;
  /** VI 발동가격 */
  price: number;
  /** 기준가격 — 정적(1236), 없으면 동적(1237). 둘 다 없으면 0 */
  base: number;
  /**
   * 괴리율/등락률(%) — 정적 괴리율(1238) · 동적 괴리율(1239) · 발동가 등락률(1489) 중 처음 있는 것.
   * 기준가가 없을 때 방향을 정하는 두 번째 단서 (2026-09-03 — 「상방인지 하방인지 표시가 안 되네」).
   */
  gapPct?: number | null;
  market: string;
  firedAt: string;
  /** 채워져 있으면 해제 */
  clearedAt: string;
}

/**
 * VI 의 방향과 발동 % (2026-08-28 — 「상방인지 하방인지 구분이 안 되니 데이터가
 * 의미가 없네」).
 *
 * 발동가가 기준가보다 위면 **급등해서**(상방), 아래면 **급락해서**(하방) 걸린 것이다.
 * 코드값(9068)을 해석하지 않고 **우리가 이미 가진 두 가격의 산수**로 정한다 —
 * 코드표는 추측이 되지만 가격 비교는 사실이다.
 */
export function viDirection(v: ViEvent): { dir: "up" | "down" | null; gap: number | null } {
  if (v.price > 0 && v.base > 0) {
    const gap = Math.round(((v.price - v.base) / v.base) * 1000) / 10;
    return { dir: gap > 0 ? "up" : gap < 0 ? "down" : null, gap };
  }
  /*
   * 기준가가 없으면(동적 VI 가 그랬다 — 2026-09-03 벤티지: "상방인지 하방인지 표시가 안 되네")
   * 괴리율·등락률의 **부호**로 정한다. 그것도 없으면 모른다고 한다 — 지어내지 않는다.
   */
  if (v.gapPct != null && Number.isFinite(v.gapPct) && v.gapPct !== 0) {
    const gap = Math.round(v.gapPct * 10) / 10;
    return { dir: gap > 0 ? "up" : "down", gap };
  }
  return { dir: null, gap: null };
}

/** 알림·타임라인이 같은 말을 쓰게 — 「▲상방 +10.0%」 / 「▼하방 -10.2%」 */
export function viDirText(v: ViEvent): string {
  const { dir, gap } = viDirection(v);
  if (dir === null || gap === null) return "";
  return `${dir === "up" ? "▲상방" : "▼하방"} ${gap > 0 ? "+" : ""}${gap.toFixed(1)}%`;
}

/** X-Ray 한 건 — 외국계 창구로 그 순간 체결된 수량 */
export interface XrayEvent {
  /** 우리가 받은 시각 HHmmss (0F 는 체결시각을 안 준다) */
  at: string;
  code: string;
  broker: string;
  /** 1 매수 · -1 매도 */
  side: 1 | -1;
  /** 그 순간 늘어난 수량(주) */
  qty: number;
  /** 그 창구의 오늘 누적(주). 상위5 밖 몫이면 null */
  cum: number | null;
  /** 그때 현재가 — 모르면 0 */
  price: number;
  /** 외국계 전체 순매수 누적(주, 267) */
  fxNet: number | null;
}

/** 틱 한 건 — 수량 부호가 방향(음수 = 매도 체결) */
export interface TapeTick {
  /** HHmmss */
  t: string;
  p: number;
  q: number;
  /** 누적거래량 — 중복 거르기용. 조회로 깐 것엔 없다 */
  acc?: number;
  /** 거래소(9081) — KRX/NXT */
  x?: string;
}

export interface Point {
  /** HHmmss */
  t: string;
  /** FID → 값 */
  v: Record<string, string>;
}

interface Latest {
  at: number;
  values: Record<string, string>;
}

/** `type:item` → 값 */
type SeriesMap = Record<string, Point[]>;

/** 한국시간 HHmmss */
function hhmmss(now = new Date()): string {
  const k = new Date(now.getTime() + 9 * 3600 * 1000);
  return k.toISOString().slice(11, 19).replace(/:/g, "");
}

/**
 * JSONL 한 덩어리를 시계열로 되돌린다.
 *
 * 한 줄이라도 깨져 있으면 **그 줄만 버린다.** 덧붙이기 방식은 쓰다가 전원이 나가면
 * 마지막 줄이 잘릴 수 있는데, 그것 때문에 하루치를 통째로 못 읽으면 말이 안 된다.
 */
/**
 * (2026-09-10 전수 점검) 그 이름으로 읽고, 없으면 `.gz` 를 풀어 읽는다.
 * 이틀 지난 실시간 파일은 dataRetention 이 gz 로 누르는데 되짚기(`readDay`)가 그걸 못 읽어
 * 「지난 장」이 하루 뒤부터 통째로 비었다. 하루 15MB 짜리라 동기로 풀어도 된다.
 */
async function readMaybeGz(path: string): Promise<string> {
  try {
    return await readFile(path, "utf-8");
  } catch (e) {
    const gz = await readFile(`${path}.gz`).catch(() => null);
    if (!gz) throw e;
    return gunzipSync(gz).toString("utf-8");
  }
}

function parseJsonl(text: string): { series: SeriesMap; vi: ViEvent[] } {
  const series: SeriesMap = {};
  const vi: ViEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const o = JSON.parse(line) as { k?: string; t?: string; v?: Record<string, string>; vi?: ViEvent };
      if (o.vi) {
        vi.push(o.vi);
      } else if (o.k && o.t && o.v) {
        (series[o.k] ??= []).push({ t: o.t, v: o.v });
      }
    } catch {
      /* 깨진 줄은 건너뛴다 */
    }
  }
  return { series, vi };
}

/**
 * **장 기준 날짜.** 자정이 아니라 **아침 07:50 에** 넘어간다.
 *
 * 자정으로 끊으면 새벽 2시에 복기하려고 열었을 때 **방금 끝난 장이 사라진다** —
 * 날짜만 바뀌었을 뿐 다음 장은 아직 시작도 안 했는데. HTS·MTS 가 전 장 데이터를
 * 다음 날 아침까지 들고 있는 게 그래서다.
 *
 * ## 왜 07:50 인가 (2026-09-09, 벤티지)
 *
 * 처음엔 새벽 6시였다. 그런데 벤티지: "다음 날 오전 7시 50분까지는 전날 장 마감 시세(KRX·NXT
 * 마감)를 잡고 있는다. 그래서 복기를 다음 날 아침까지 가능하도록 만든다."
 *
 * 맞는 자리다. **07:50 은 우리 스케줄러가 실시간에 붙는 바로 그 시각**이고
 * (`realtimeHub.shouldRun`), 새 장의 첫 체결은 NXT 프리마켓이 열리는 **08:00** 부터다.
 * 그 사이 10분이 통째로 여유라, 경계를 여기 두면
 *
 *   · 전날 장이 **아침까지 「오늘」로 남는다** — 복기 화면이 「지난 장」으로 라벨을 바꾸지 않는다
 *   · 새 날의 첫 프레임이 옛 날짜 파일에 섞일 위험이 없다 (첫 틱이 10분 뒤다)
 *
 * 6시로 끊었을 때는 06:00~07:50 사이에 열면 방금 끝난 장이 이미 「지난 장」이었다.
 * 그 두 시간이 정확히 **아침에 복기하는 시간대**다.
 */
/** 하루가 넘어가는 시각 (KST 분). 스케줄러가 붙는 07:50 과 같은 자리 */
const SESSION_ROLL_MIN = 7 * 60 + 50;

function sessionDay(now = new Date()): string {
  /* +9시간(한국) − 07:50(장 기준) = +1시간 10분 뒤 UTC 자정이 경계가 된다 */
  const shiftMin = 9 * 60 - SESSION_ROLL_MIN;
  const k = new Date(now.getTime() + shiftMin * 60 * 1000);
  return k.toISOString().slice(0, 10);
}

export class RealtimeStore {
  private readonly latest = new Map<string, Latest>();
  private series: SeriesMap = {};
  private vi: ViEvent[] = [];
  /** 키별 마지막 샘플 시각(ms) — 30초 간격을 지키는 기준 */
  private readonly sampledAt = new Map<string, number>();
  private day = sessionDay();
  /** 아직 파일에 안 적은 줄들 — 20초마다 덧붙인다 */
  private pending: string[] = [];
  /**
   * **틱 하나하나** — 체결 탭이 보고 있는 종목만 (2026-12-20, 벤티지: 책의 「같은 수량 반복 체결」).
   *
   * 시계열(series)은 30초에 한 점이라 589주·1,354주가 되풀이되는 무늬를 못 담는다. 그렇다고 물고 있는
   * 300종목의 틱을 전부 들면 10월의 OOM 이 다시 온다. **화면이 최근 10분 안에 물어본 종목만** 담고,
   * 종목당 4,000건에서 자른다. 파일로도 안 남긴다 — 「지금 누가 쪼개서 사나」를 보는 용도다.
   */
  private readonly tapeWatch = new Map<string, number>();
  private readonly tapes = new Map<string, TapeTick[]>();
  private static readonly TAPE_TTL_MS = 10 * 60_000;
  private static readonly TAPE_CAP = 4000;

  /**
   * **X-Ray — 외국계 창구 순간체결** (2026-12-20, 벤티지: 책 「솔고바이오-2」 "xray? 기능이 뭐야? 우리도 구현할 수 있나").
   *
   * 거래원 실시간(`0F`)은 상위 5개 창구의 **오늘 누적 수량**과 외국계 합계(261 매도 · 263 매수)를 준다. 프레임마다
   * 직전 값과 빼면 그게 「그 순간 그 창구로 체결된 수량」이다 — 키움 X-Ray 순간체결량이 보여주는 바로 그것.
   * TR 을 하나도 안 쓴다. 실시간을 물고 있는 종목(관심종목·거래대금 상위 등 수백 개)만 잡힌다.
   *
   * 외국계 이름의 창구가 늘면 그 창구 이름으로, 외국계 합계는 늘었는데 상위 5 안 외국계로 설명이 안 되는 몫은
   * 「외국계(상위5 밖)」으로 남긴다. 한 건 500만원 미만은 버린다. 메모리만 — 하루 4,000건.
   */
  private readonly xPrev = new Map<string, { buy: Map<string, number>; sell: Map<string, number>; fb: number; fs: number }>();
  private xray: XrayEvent[] = [];
  private static readonly XRAY_CAP = 4000;
  private static readonly XRAY_MIN = 5_000_000;

  getXray(code?: string, limit = 300): XrayEvent[] {
    const out: XrayEvent[] = [];
    for (let i = this.xray.length - 1; i >= 0 && out.length < limit; i--) {
      if (!code || this.xray[i].code === code) out.push(this.xray[i]);
    }
    return out;
  }

  private takeXray(item: string, v: Record<string, string>): void {
    const n = (x: unknown) => Math.abs(Number(String(x ?? "").replace(/[+,\s]/g, "")));
    const prev = this.xPrev.get(item);
    const buy = new Map(prev?.buy ?? []);
    const sell = new Map(prev?.sell ?? []);
    const names = new Map<string, string>();
    const curBuy: [string, number][] = [];
    const curSell: [string, number][] = [];
    for (let i = 0; i < 5; i++) {
      const sc = String(v[String(146 + i)] ?? "").trim();
      const bc = String(v[String(156 + i)] ?? "").trim();
      const sq = n(v[String(161 + i)]);
      const bq = n(v[String(171 + i)]);
      if (sc && Number.isFinite(sq)) {
        curSell.push([sc, sq]);
        names.set(sc, String(v[String(141 + i)] ?? "").trim());
      }
      if (bc && Number.isFinite(bq)) {
        curBuy.push([bc, bq]);
        names.set(bc, String(v[String(151 + i)] ?? "").trim());
      }
    }
    const fb = n(v["263"]);
    const fs = n(v["261"]);
    const fxRaw = Number(String(v["267"] ?? "").replace(/[+,\s]/g, ""));
    const fxNet = Number.isFinite(fxRaw) && String(v["267"] ?? "").trim() !== "" ? fxRaw : null;
    const price = Math.abs(Number(String(this.latest.get(`0B:${item}`)?.values?.["10"] ?? "").replace(/[+,\s]/g, ""))) || 0;
    const at = hhmmss();

    const emit = (side: 1 | -1, cur: [string, number][], base: Map<string, number>, total: number, prevTotal: number | undefined) => {
      let attributed = 0;
      for (const [code, qty] of cur) {
        const was = base.get(code);
        base.set(code, qty);
        const name = names.get(code) ?? "";
        if (was === undefined || !isForeignBroker(name)) continue;
        const d = qty - was;
        if (d <= 0) continue;
        attributed += d;
        if (price > 0 ? d * price < RealtimeStore.XRAY_MIN : d < 1000) continue;
        this.pushXray({ at, code: item, broker: name.replace(/\s+/g, ""), side, qty: d, cum: qty, price, fxNet });
      }
      if (prevTotal === undefined || !Number.isFinite(total) || !Number.isFinite(prevTotal)) return;
      const rest = total - prevTotal - attributed;
      if (rest > 0 && (price > 0 ? rest * price >= RealtimeStore.XRAY_MIN : rest >= 1000)) {
        this.pushXray({ at, code: item, broker: "외국계(상위5 밖)", side, qty: rest, cum: null, price, fxNet });
      }
    };
    emit(1, curBuy, buy, fb, prev?.fb);
    emit(-1, curSell, sell, fs, prev?.fs);
    this.xPrev.set(item, { buy, sell, fb, fs });
  }

  private pushXray(e: XrayEvent): void {
    this.xray.push(e);
    if (this.xray.length > RealtimeStore.XRAY_CAP) this.xray.splice(0, this.xray.length - RealtimeStore.XRAY_CAP);
  }

  /** 체결 탭이 불렀다 — 이 종목 틱을 10분 더 담는다. 처음이면 true */
  watchTape(item: string): boolean {
    const first = !this.tapeWatch.has(item);
    this.tapeWatch.set(item, Date.now() + RealtimeStore.TAPE_TTL_MS);
    if (first && !this.tapes.has(item)) this.tapes.set(item, []);
    return first;
  }

  getTape(item: string): TapeTick[] {
    return this.tapes.get(item) ?? [];
  }

  /** 키움 조회(`ka10003`)로 받은 최근 체결을 **앞에** 깐다 — 탭을 열자마자 빈 화면이 아니게 */
  seedTape(item: string, older: TapeTick[]): void {
    const cur = this.tapes.get(item) ?? [];
    const firstT = cur.length > 0 ? cur[0].t : "999999";
    const seed = older.filter((x) => x.t < firstT);
    this.tapes.set(item, [...seed, ...cur].slice(-RealtimeStore.TAPE_CAP));
  }

  private takeTape(item: string, v: Record<string, string>): void {
    const until = this.tapeWatch.get(item);
    if (until === undefined) return;
    if (until < Date.now()) {
      this.tapeWatch.delete(item);
      this.tapes.delete(item);
      return;
    }
    const n = (x: unknown) => Number(String(x ?? "").replace(/[+,\s]/g, "")) || 0;
    const t = String(v["20"] ?? "").trim();
    const p = Math.abs(n(v["10"]));
    const q = n(v["15"]);
    if (t.length < 6 || p <= 0 || q === 0) return;
    const acc = n(v["13"]);
    const arr = this.tapes.get(item) ?? [];
    /* 두 연결이 같은 종목을 물면 같은 틱이 두 번 온다 — 누적거래량까지 같으면 버린다 */
    for (let i = arr.length - 1; i >= 0 && i >= arr.length - 12; i--) {
      const o = arr[i];
      if (o.t === t && o.q === q && o.p === p && (o.acc ?? 0) === acc) return;
    }
    arr.push({ t, p, q, acc, x: String(v["9081"] ?? "").trim() || undefined });
    if (arr.length > RealtimeStore.TAPE_CAP) arr.splice(0, arr.length - RealtimeStore.TAPE_CAP);
    this.tapes.set(item, arr);
  }
  /** 되짚어 읽은 지난 날 파일 — 화면이 15초마다 물어도 다시 파싱하지 않게 */
  private readonly dayCache = new Map<string, { at: number; series: SeriesMap }>();
  /**
   * 그 날 파일에 **어떤 칸이 있었나** (2026-11-16). 지난 날은 안 바뀌므로 한 번 읽으면
   * 영원히 맞다. 값보다 훨씬 작아 들고 있어도 싸고, 「이 날엔 없다」를 **파일을 안 열고**
   * 답하게 해 준다 — `/series` 가 열흘치를 통째로 파싱하던 것을 막는 자리다.
   */
  private readonly dayKeys = new Map<string, Set<string>>();
  /** 칸 목록을 파일에 적는 중인가 — 연달아 부르면 한 번으로 묶는다 */
  private keysSaving: NodeJS.Timeout | null = null;

  /**
   * **칸 목록을 파일로 남긴다** (2026-11-17 — 벤티지: "지금 봐봐 느려졌다").
   *
   * 멈춤 기록이 잡은 그 사건이다:
   *
   *     00:11:09  멈춤 7.2초 — 할당: 2,400.8MB realtimeStore.js:206 parseJsonl
   *     00:12:47  루프 최고 242ms · 같은 자리 1MB 미만
   *
   * 백 초 만에 2,400MB 가 1MB 로 떨어졌다 — **재시작 직후의 예열**이었다. 칸 목록이
   * 메모리에만 있어서 서버가 뜰 때마다 비고, 그걸 채우느라 지난 열흘 파일을 다시
   * 통째로 파싱한다. 그 몇 분 동안 루프가 멈추고 한투 줄이 14 까지 밀린다.
   * 오늘 배포를 여섯 번 했으니 벤티지는 그걸 여섯 번 겪었다.
   *
   * 지난 날 파일은 **안 바뀐다.** 그러니 칸 목록도 안 바뀌고, 파일에 적어 두면 재시작을
   * 건너 산다. 크기는 날마다 몇 KB 뿐이다(값이 아니라 이름만 담는다).
   */
  private async saveKeys(): Promise<void> {
    if (this.keysSaving) return;
    /* 되짚기가 열흘을 훑으면 열 번 불린다 — 2초 뒤에 한 번만 적는다 */
    this.keysSaving = setTimeout(() => {
      this.keysSaving = null;
      void (async () => {
        try {
          const obj: Record<string, string[]> = {};
          for (const [day, keys] of this.dayKeys) obj[day] = [...keys];
          await mkdir(DATA_DIR, { recursive: true });
          /* 원자적으로 — 쓰는 중에 죽으면 깨진 파일이 남는다(수급 창고에서 당했다) */
          const tmp = `${KEYS_FILE}.tmp`;
          await writeFile(tmp, JSON.stringify(obj), "utf-8");
          await rename(tmp, KEYS_FILE);
        } catch {
          /* 못 적어도 돈다 — 다음 기동이 다시 읽을 뿐이다 */
        }
      })();
    }, 2000);
    this.keysSaving.unref?.();
  }

  /** 뜰 때 한 번 — 있으면 예열이 통째로 사라진다 */
  private async loadKeys(): Promise<void> {
    try {
      const obj = JSON.parse(await readFile(KEYS_FILE, "utf-8")) as Record<string, string[]>;
      for (const [day, keys] of Object.entries(obj)) {
        if (Array.isArray(keys)) this.dayKeys.set(day, new Set(keys));
      }
    } catch {
      /* 없으면 예전처럼 읽어 가며 채운다 */
    }
  }
  /** 같은 날을 동시에 여럿이 읽지 않게 — 도는 읽기를 공유한다 */
  private readonly dayReads = new Map<string, Promise<SeriesMap | null>>();

  constructor(private readonly client: RealtimeClient) {}

  async start(): Promise<void> {
    /* 칸 목록이 먼저다 — 이게 있으면 되짚기가 지난 파일을 안 연다(예열이 사라진다) */
    await this.loadKeys();
    await this.load();
    this.client.onFrame((f) => this.take(f));
    // 흘러간 시간은 안 돌아온다 — 자주 적되 바뀐 게 있을 때만
    setInterval(() => void this.save(), 20_000);
  }

  /**
   * 두 번째 연결의 프레임도 **같은 저장소로** (2026-08-25 이중 연결).
   * 키 형식(`type:item`)이 같아 그대로 합쳐진다 — 화면·`/latest`·SSE 는
   * 어느 소켓에서 온 값인지 몰라도 된다. 저장소가 둘이면 그때부터 갈라진다.
   */
  attach(other: RealtimeClient): void {
    other.onFrame((f) => this.take(f));
  }

  /**
   * 오늘 파일. **JSONL** — 한 줄에 이벤트 하나다.
   *
   * ⚠️ 예전엔 `{day}.json` 에 **통째로 다시 썼다.** 20초마다 전체를 `JSON.stringify`
   * 해서 파일을 갈아엎는 구조라 쓰는 시간이 **종목 수에 정비례**했다 — 300종목 0.5초,
   * 2800종목이면 4.4초를 20초마다 물었다. 그래서 구독 종목을 300 으로 묶어 뒀었다.
   *
   * 덧붙이기로 바꾸면 **그 20초 동안 실제로 온 것만** 적는다. 천 종목이든 삼백 종목이든
   * 한 번에 적는 건 수십 KB다. 종목 수 상한이 저장 때문에 정해질 이유가 없어졌다.
   */
  private file(day = this.day): string {
    return join(DATA_DIR, `${day}.jsonl`);
  }

  /** 예전 형식(통째로 쓴 JSON) — 되짚을 때 아직 읽어야 한다 */
  private legacyFile(day = this.day): string {
    return join(DATA_DIR, `${day}.json`);
  }

  private async load(): Promise<void> {
    /* 오늘 것이 JSONL 로 있으면 그걸 읽는다 */
    try {
      const parsed = parseJsonl(await readFile(this.file(), "utf-8"));
      this.series = parsed.series;
      this.vi = parsed.vi;
      return;
    } catch {
      /* 없으면 아래 예전 형식을 본다 — 서버를 올린 날 하루는 섞여 있을 수 있다 */
    }
    try {
      const raw = JSON.parse(await readFile(this.legacyFile(), "utf-8")) as {
        series?: SeriesMap;
        vi?: ViEvent[];
      };
      // 더 예전 파일은 시계열만 담겨 있었다 — 그 모양도 읽는다
      this.series = raw.series ?? (raw as unknown as SeriesMap);
      this.vi = raw.vi ?? [];
      /*
       * 읽어 들인 것을 JSONL 로 한 번 옮겨 적는다. 안 그러면 오늘 새로 온 것만
       * 덧붙여져서 **아침에 쌓은 게 통째로 사라진 것처럼** 보인다.
       */
      const lines: string[] = [];
      for (const [k, pts] of Object.entries(this.series)) {
        for (const p of pts) lines.push(JSON.stringify({ k, t: p.t, v: p.v }) + "\n");
      }
      for (const e of this.vi) lines.push(JSON.stringify({ vi: e }) + "\n");
      if (lines.length > 0) {
        await mkdir(DATA_DIR, { recursive: true });
        await writeFile(this.file(), lines.join(""), "utf-8");
      }
    } catch {
      this.series = {};
      this.vi = [];
    }
  }

  /**
   * 쌓인 줄을 **덧붙인다.**
   *
   * 실패하면 줄을 도로 앞에 되돌린다 — 다음 차례에 다시 적으려는 것이다. 그냥 버리면
   * 디스크가 잠깐 막힌 사이의 수급이 조용히 사라진다.
   */
  private async save(): Promise<void> {
    if (this.pending.length === 0) return;
    const chunk = this.pending;
    this.pending = [];
    /*
     * (2026-09-10 전수 점검) 파일 이름은 **await 전에** 잡는다. 날짜 넘김에서 `take()` 가 `save()` 를
     * 부른 직후 `this.day` 를 바꾸는데, mkdir 을 기다리는 사이 그게 바뀌면 어제 마지막 덩어리가
     * 오늘 파일 머리에 적혔다.
     */
    const file = this.file();
    try {
      await mkdir(DATA_DIR, { recursive: true });
      await appendFile(file, chunk.join(""), "utf-8");
    } catch {
      this.pending = chunk.concat(this.pending);
    }
  }

  /** 프레임 하나를 받아 넣는다 */
  /**
   * **다른 소켓에서 온 값도 여기로** (2026-09-08 — 해외 실시간을 한투 웹소켓으로 받으면서).
   *
   * 키움 프레임 모양(`REAL`)으로 감싸 같은 길로 보낸다. 저장소가 둘이면 그때부터 값이
   * 갈린다 — 이중 연결 때 이미 정한 원칙이라(`attach`) 해외도 같은 자리를 쓴다.
   * 화면은 `FE:<심볼>` 한 열쇠만 보면 되고, 어느 소켓에서 왔는지는 몰라도 된다.
   */
  takeExternal(type: string, item: string, values: Record<string, string>): void {
    /*
     * ⚠️ **`take()` 를 부르지 않는다** (2026-09-08 재검토).
     *
     * `take()` 는 맨 앞에서 「날짜가 넘어갔나」를 보고 넘어갔으면 **국내 시계열을 저장하고
     * 비운다.** 그런데 해외는 한국 자정에 한창 돌아가므로, 그대로 두면 **해외 체결 한 건이
     * 국내 저장소의 날짜 넘김을 대신 일으킨다.** 국내 실시간 구조에 영향을 주면 안 된다는
     * 원칙(벤티지)과 정면으로 어긋난다.
     *
     * 해외 값이 필요한 것은 **최신값 한 칸**뿐이다(FE 는 시계열 타입도 아니다). 그것만 넣는다.
     */
    this.latest.set(`${type}:${item}`, { at: Date.now(), values });
    /*
     * ⚠️ **SSE 에도 알려야 한다** (2026-09-08).
     *
     * `/api/realtime/stream` 은 키움 클라이언트의 `onFrame` 을 듣는다. 밖에서 들어온 값은
     * 그 길을 안 지나므로, 스트림을 쓰는 화면은 **붙을 때의 첫 값만 받고 그대로 얼었다** —
     * 해외 표를 읽기 전용(SSE)으로 바꾸자마자 「화면이 안 바뀐다」가 됐다.
     *
     * 국내 경로는 손대지 않는다 — 여기(밖에서 온 값)에서만 부른다. 듣는 이가 없으면 공짜다.
     */
    if (this.externalListeners.size === 0) return;
    for (const fn of this.externalListeners) {
      try {
        fn(`${type}:${item}`, Date.now(), values);
      } catch {
        /* 듣는 쪽 하나가 터져도 저장은 이미 끝났다 */
      }
    }
  }

  /** 밖에서 들어온 값(해외 실시간)을 흘려 받는다 — SSE 가 쓴다 */
  private readonly externalListeners = new Set<(key: string, at: number, values: Record<string, string>) => void>();
  onExternal(fn: (key: string, at: number, values: Record<string, string>) => void): () => void {
    this.externalListeners.add(fn);
    return () => this.externalListeners.delete(fn);
  }

  private take(f: RealtimeFrame): void {
    if (f.trnm !== "REAL" || !Array.isArray(f.data)) return;

    // 날짜가 넘어가면 새 파일로 — 하루가 분석의 단위다
    const today = sessionDay();
    if (today !== this.day) {
      void this.save();
      this.day = today;
      this.series = {};
      this.vi = [];
      this.pending = [];
      this.sampledAt.clear();
      this.tapes.clear();
      this.tapeWatch.clear();
      this.xPrev.clear();
      this.xray = [];
    }

    for (const d of f.data) {
      const type = d.type;
      /*
       * ⚠️ **거래소 접미(`_AL`/`_NX`)를 떼고 저장한다** (2026-08-31).
       *
       * NXT 시간대(프리 08:00~08:50 · 애프터 15:40~20:00)에 체결을 받으려면 통합
       * 코드(`005930_AL`)로 구독해야 한다 — 실측으로 확인했다(08:42 NXT 프리마켓,
       * `_AL` 프레임 도착 · KRX 단독은 안 옴 · 구독 거절 없음).
       *
       * 그런데 그러면 키가 `0B:005930_AL` 이 되어 **화면이 찾는 `0B:005930` 과
       * 안 맞는다.** 화면 수십 곳을 고치는 대신 **들어올 때 한 번 떼면** 나머지가
       * 전부 그대로 동작한다. 어느 거래소에서 온 체결인지는 값 안의 `9081` 필드에
       * 들어 있으므로 정보를 잃지도 않는다.
       */
      const item = String(d.item ?? "").replace(/_(AL|NX)$/i, "");
      const values = d.values;
      if (!type || !item || !values) continue;

      const key = `${type}:${item}`;
      this.latest.set(key, { at: Date.now(), values });
      if (type === "0B" && this.tapeWatch.size > 0) this.takeTape(item, values);
      if (type === "0F") {
        try {
          this.takeXray(item, values);
        } catch {
          /* X-Ray 는 곁가지 — 시세 저장을 멈추면 안 된다 */
        }
      }
      /*
       * 애프터마켓 관측창 (2026-09-14) — 거래소·장구분 **분류 값과 개수만** 센다. 종목코드는 안 넘긴다.
       * 셈이 터져도 시세 수신이 멈추면 안 되므로 감싼다.
       */
      try {
        noteFrame(type, values);
      } catch {
        /* 관측은 곁가지다 */
      }

      if (type === VI_TYPE) {
        this.takeVi(values);
        continue;
      }

      if (!SERIES_TYPES.has(type)) continue;

      /*
       * 30초에 한 점. 매 프레임을 남기면 하루에 수십만 줄이 되는데,
       * **그림으로 볼 때 30초보다 촘촘할 이유가 없다.**
       */
      const now = Date.now();
      const last = this.sampledAt.get(key) ?? 0;
      if (now - last < SAMPLE_SEC * 1000) continue;
      this.sampledAt.set(key, now);

      const arr = (this.series[key] ??= []);
      /*
       * 시각은 **프레임이 주면 그걸, 없으면 우리 시계**를 쓴다.
       *
       * 체결(`0B`)·프로그램매매(`0w`)는 체결시각(FID 20)을 주는데
       * **거래원(`0F`)은 안 준다.** 그걸 모르고 `values["20"]` 만 쓰면
       * 시각이 빈 점만 쌓여서 그림을 못 그린다.
       */
      const point = { t: values["20"] || hhmmss(), v: trim(type, values) };
      arr.push(point);
      /* 메모리에 넣은 그 줄을 그대로 적을 목록에도 넣는다 */
      this.pending.push(JSON.stringify({ k: key, t: point.t, v: point.v }) + "\n");
    }
  }

  /**
   * VI 한 건.
   *
   * 발동과 해제가 **같은 TR 로** 온다 — `VI해제시각`(1224)이 채워져 있으면 해제다.
   * 같은 종목이 하루에 여러 번 걸리므로 종목 기준으로 덮어쓰면 안 되고, 줄줄이 쌓는다.
   */
  private takeVi(v: Record<string, string>): void {
    const raw = String(v["9001"] ?? "").trim();
    if (!raw) return;
    /*
     * **거래소마다 한 번씩 온다.** 같은 VI 가 `094480` 과 `094480_AL` 로 두 줄 들어온다 —
     * 그대로 쌓으면 화면에 모든 VI 가 두 번씩 보인다.
     * 접미사를 떼고, 같은 종목·같은 시각·같은 상태면 한 번만 남긴다.
     */
    const code = raw.replace(/^A/, "").replace(/_(AL|NX)$/i, "");
    const fired = String(v["1223"] ?? "").trim();
    const cleared = String(v["1224"] ?? "").trim();
    const last = this.vi[this.vi.length - 1];
    if (last && last.code === code && last.firedAt === fired && last.clearedAt === cleared) return;
    this.vi.push({
      at: hhmmss(),
      code,
      name: String(v["302"] ?? "").trim(),
      kind: String(v["9068"] ?? "").trim(),
      apply: String(v["1225"] ?? "").trim(),
      price: Number(v["1221"]) || 0,
      /* 정적 기준가(1236)가 비면 동적 기준가(1237) — 동적 VI 는 정적 칸이 0 으로 온다 */
      base: Number(v["1236"]) || Number(v["1237"]) || 0,
      gapPct: (() => {
        for (const f of ["1238", "1239", "1489"]) {
          const n = Number(String(v[f] ?? "").replace(/[,\s]/g, ""));
          if (Number.isFinite(n) && n !== 0) return n;
        }
        return null;
      })(),
      market: String(v["9008"] ?? "").trim(),
      firedAt: fired,
      clearedAt: cleared,
    });
    // 하루치만 — 오래된 것부터 버린다
    if (this.vi.length > 3000) this.vi.splice(0, this.vi.length - 3000);
    this.pending.push(JSON.stringify({ vi: this.vi[this.vi.length - 1] }) + "\n");
  }

  /** 오늘 걸린 VI — 최근 것부터 */
  getVi(limit = 100): ViEvent[] {
    return this.vi.slice(-limit).reverse();
  }

  /** 지금 값 */
  getLatest(type: string, item: string): Latest | null {
    return this.latest.get(`${type}:${item}`) ?? null;
  }

  /**
   * **무슨 필드가 실제로 오나** (2026-10-15).
   *
   * 벤티지: "프로그램은 화면 안 열어놔도 쌓고 있잖아, 얘는 왜?" — 외국계 합계는
   * 조회(`ka10040`)에만 있다고 **문서를 보고** 답했는데, 거래원 실시간(`0F`) 프레임에
   * 그 숫자가 같이 실려 오는지는 **한 번도 재 본 적이 없다.** 우리는 창구 다섯 칸만
   * 골라 저장하므로(`KEEP`), 와도 그 자리에서 버려진다 — 그래서 로그를 뒤져도 안 나온다.
   *
   * `latest` 는 거르지 않은 **원본 프레임**을 들고 있다. 거기서 **FID 번호와 몇 종목에서
   * 봤는지만** 센다. 값도 종목코드도 안 싣는다 — 이건 health.json 으로 나가는 숫자다.
   *
   * 와 있으면 FID 두 개 더 받는 것만으로 외국계도 프로그램처럼 전 종목 공짜로 쌓인다.
   * 안 와 있으면 그때 「조회뿐」이 **실측된 사실**이 된다. 어느 쪽이든 답이 남는다.
   */
  surveyFids(type: string, maxItems = 20): { 종목수: number; 필드: Record<string, number>; 모르는필드: string[] } {
    const seen: Record<string, number> = {};
    let items = 0;
    for (const [key, v] of this.latest) {
      if (!key.startsWith(`${type}:`)) continue;
      if (items >= maxItems) break;
      items += 1;
      for (const k of Object.keys(v.values ?? {})) seen[k] = (seen[k] ?? 0) + 1;
    }
    const known = KEEP[type];
    return {
      종목수: items,
      필드: seen,
      /* 우리가 안 챙기는 번호 — 여기에 새 번호가 뜨면 그게 「더 받을 수 있는 것」이다 */
      모르는필드: known ? Object.keys(seen).filter((k) => !known.has(k)).sort((a, b) => Number(a) - Number(b)) : [],
    };
  }

  /**
   * **KRX 체결만** — 분석·알림용 (2026-08-31).
   *
   * 실시간을 통합(`_AL`)으로 구독하면서 프레임에 **NXT 체결이 섞인다.** 시세를
   * 보여 주는 데는 그게 맞다(그 시각에 실제로 거래되는 값이다). 그러나 **손절
   * 감시·체결강도 급변 같은 판정에는 쓰면 안 된다** — NXT 는 호가가 얇아 작은
   * 주문 하나로 값이 튀고, 그 한 틱에 알림이 헛울린다.
   *
   * 「표시·현황은 통합, 분석·이력은 KRX」라는 이 앱의 원칙을 실시간에도 적용한다.
   * 거래소는 값 안의 `9081` 필드가 알려 준다(실측: "KRX" / "NXT").
   */
  getLatestKrx(type: string, item: string): Latest | null {
    const v = this.latest.get(`${type}:${item}`);
    if (!v) return null;
    const venue = String(v.values?.["9081"] ?? "").toUpperCase();
    /* 거래소를 안 알려 주는 프레임은 예전처럼 받는다 — 모른다고 버리면 다 버린다 */
    return venue === "NXT" ? null : v;
  }

  /** 하루치 시계열 */
  getSeries(type: string, item: string): Point[] {
    return this.series[`${type}:${item}`] ?? [];
  }

  /**
   * **지난 장 것도 볼 수 있게.**
   *
   * ## 왜 필요한가
   *
   * 실시간은 「오늘」만 쌓는다. 그러면 **토요일에 열면 통째로 빈칸**이고, 자정을 넘겨
   * 새벽에 복기해도 빈칸이다. 정작 그때가 차분히 들여다보는 시간인데.
   *
   * 그래서 오늘 것이 없으면 **파일이 남아 있는 가장 최근 장으로** 되짚는다.
   * 토요일·일요일이면 금요일, 연휴면 그 앞 영업일이다 — 「영업일 계산」을 따로 하지
   * 않는다. 파일이 있는 날이 곧 장이 선 날이라 그게 더 정확하다(임시공휴일도 맞는다).
   *
   * ## 언제 오늘 것을 쓰나
   *
   * 점이 **둘 이상**이면 오늘 것을 쓴다. 하나뿐이면 그림이 안 되므로 지난 장을 보여준다 —
   * 9시 1분이면 자연히 오늘로 넘어온다.
   *
   * 읽은 파일은 잠깐 들고 있는다. 화면이 15초마다 묻는데 매번 몇 MB 를 파싱할 이유가 없다.
   */
  async getSeriesOrLast(
    type: string,
    item: string,
  ): Promise<{ points: Point[]; day: string; stale: boolean }> {
    const today = this.getSeries(type, item);
    if (today.length >= 2) return { points: today, day: this.day, stale: false };

    const key = `${type}:${item}`;
    for (const day of await this.pastDays()) {
      /*
       * **그 날에 이 칸이 있는지 먼저 본다** (2026-11-16).
       *
       * 여태 날마다 파일을 **통째로 파싱**해서 칸 하나를 꺼냈다. 한 번도 쌓인 적 없는
       * 종목(새로 누른 것·ETF)을 열면 **열흘치를 전부 파싱하고 빈손**으로 끝난다.
       * 길목 기록에 `/series` 가 평균 15.5초 · **최대 210초**로 찍힌 자리다.
       *
       * 칸 이름만 모아 두면(`dayKeys`) 없는 날은 **파일을 안 읽고** 건너뛴다. 지난 날
       * 파일은 안 바뀌므로 이 목록은 한 번 만들면 영원히 맞다.
       */
      const known = this.dayKeys.get(day);
      if (known && !known.has(key)) continue;
      /*
       * **한 칸만 뽑는다** (2026-11-17). 멈춤 기록이 두 번 연달아 같은 자리를 짚었다 —
       * `parseJsonl` 이 1분에 1,842MB · 2,400MB. 되짚기는 **칸 하나**가 필요한데 그
       * 함수는 그 날의 **모든 칸의 모든 점**을 맵으로 만든다. 하루 파일이 수백 MB 라
       * 그게 통째로 메모리에 선다.
       *
       * `scanDay` 는 줄을 훑으며 **찾는 칸만** `JSON.parse` 한다(칸 이름은 정규식으로
       * 집는다). 덤으로 그 날의 칸 목록이 같이 나오므로, 다음부터는 위의 `known` 이
       * 이 날을 아예 건너뛴다.
       */
      const hit = await this.scanDay(day, key);
      if (hit && hit.length >= 2) return { points: hit, day, stale: true };
    }
    return { points: today, day: this.day, stale: false };
  }

  /**
   * **지난 날 파일에서 칸 하나만 뽑는다** (2026-11-17).
   *
   * 되짚기가 쓰는 유일한 읽기다. 예전에는 `parseJsonl` 로 **그 날 전체**를 맵으로
   * 만들었는데, 하루 파일이 수백 MB 라 그게 통째로 메모리에 섰다 — 멈춤 기록이 두 번
   * 연달아 같은 자리를 짚었다(1분에 1,842MB · 2,400MB, 루프 7.2초 멈춤).
   *
   * 여기서는 줄을 훑으며 **찾는 칸만** `JSON.parse` 한다. 칸 이름은 정규식으로 집는다 —
   * 모든 줄을 파싱하지 않으려는 것이 요점이다.
   *
   * 덤으로 **그 날의 칸 목록**이 나온다. 그걸 간직하면(`dayKeys`) 다음부터 이 날은
   * 파일을 아예 안 연다.
   */
  private async scanDay(day: string, key: string): Promise<Point[] | null> {
    let text: string;
    try {
      text = await readMaybeGz(this.file(day));
    } catch {
      try {
        /* 예전 형식(통째로 쓴 JSON)은 줄 단위가 아니라 통째로 읽을 수밖에 없다 */
        const raw = JSON.parse(await readMaybeGz(this.legacyFile(day))) as { series?: SeriesMap };
        const series = raw.series ?? (raw as unknown as SeriesMap);
        this.dayKeys.set(day, new Set(Object.keys(series)));
        void this.saveKeys();
        return series[key] ?? null;
      } catch {
        /* 그 날은 파일이 없다 — 빈 목록으로 기억해 다음에 안 연다 */
        this.dayKeys.set(day, new Set());
        void this.saveKeys();
        return null;
      }
    }

    const keys = new Set<string>();
    const points: Point[] = [];
    /* `"k":"0B:005930"` 에서 칸 이름만 — 줄마다 JSON.parse 하지 않으려는 것이다 */
    const K = /"k":"([^"]+)"/;
    let i = 0;
    while (i < text.length) {
      let j = text.indexOf("\n", i);
      if (j < 0) j = text.length;
      if (j > i) {
        const line = text.slice(i, j);
        const m = K.exec(line);
        if (m) {
          keys.add(m[1]);
          if (m[1] === key) {
            try {
              const o = JSON.parse(line) as { t?: string; v?: Record<string, string> };
              if (o.t && o.v) points.push({ t: o.t, v: o.v });
            } catch {
              /* 깨진 줄은 건너뛴다 */
            }
          }
        }
      }
      i = j + 1;
    }
    this.dayKeys.set(day, keys);
    void this.saveKeys();
    return points.length > 0 ? points : null;
  }

  /** 오늘보다 앞선 날짜 파일 — 최근 것부터. 열흘까지만 되짚는다 */
  private async pastDays(): Promise<string[]> {
    try {
      const names = await readdir(DATA_DIR);
      return names
        // 새 형식(.jsonl)과 예전 형식(.json)을 다 본다 — 바꾼 날은 섞여 있다
        // (2026-09-10 전수 점검) 이틀 지나면 `.gz` 로 눌린다(dataRetention) — 그것도 같은 날짜 파일이다
        .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl?(\.gz)?$/.test(n))
        .map((n) => n.slice(0, 10))
        .filter((d, i, arr) => d < this.day && arr.indexOf(d) === i)
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 10);
    } catch {
      return [];
    }
  }

  /**
   * 지난 날 파일 하나를 읽는다 — **같은 날을 동시에 여럿이 읽지 않게** 묶어서.
   *
   * 화면 여럿이 같은 순간에 되짚기를 하면 예전에는 **각자 같은 파일을 파싱**했다.
   * 보드를 세 창에 띄우면 그게 세 배다. 도는 읽기를 공유한다.
   */
  private async readDay(day: string): Promise<SeriesMap | null> {
    const hit = this.dayCache.get(day);
    if (hit && Date.now() - hit.at < DAY_CACHE_MS) {
      /* LRU — 쓴 것을 맨 뒤로 보낸다 */
      this.dayCache.delete(day);
      this.dayCache.set(day, hit);
      return hit.series;
    }
    const sharing = this.dayReads.get(day);
    if (sharing) return sharing;
    const p = this.loadDay(day).finally(() => this.dayReads.delete(day));
    this.dayReads.set(day, p);
    return p;
  }

  private async loadDay(day: string): Promise<SeriesMap | null> {
    /* 새 형식 먼저 */
    try {
      const series = parseJsonl(await readMaybeGz(this.file(day))).series;
      this.remember(day, series);
      return series;
    } catch {
      /* 없으면 예전 형식 */
    }
    try {
      const raw = JSON.parse(await readMaybeGz(this.legacyFile(day))) as {
        series?: SeriesMap;
      };
      const series = raw.series ?? (raw as unknown as SeriesMap);
      this.remember(day, series);
      return series;
    } catch {
      /*
       * 파일이 아예 없는 날도 **기억한다** — 빈 칸 목록을 넣어 두면 다음부터 그 날은
       * `getSeriesOrLast` 가 건너뛴다. 없는 파일을 열흘 내내 다시 열지 않는다.
       */
      this.dayKeys.set(day, new Set());
      return null;
    }
  }

  /**
   * 읽은 날을 간직한다 — **칸 이름은 영원히, 값은 몇 개만.**
   *
   * ⚠️ 예전에는 `if (size > 3) clear()` 로 **통째로 버렸다.** 되짚기가 열흘을 훑으므로
   * 네 번째 날에서 앞의 셋이 다 날아가고, 다음 요청이 또 처음부터 읽었다. 캐시가 있으나
   * 마나였다. 이제 **가장 오래 안 쓴 것 하나씩** 내보낸다.
   *
   * 칸 이름(`dayKeys`)은 값보다 훨씬 작고 지난 날은 안 바뀌므로 그냥 들고 있는다 —
   * 이게 「없는 날은 파일을 안 읽는다」를 가능하게 하는 자리다.
   */
  private remember(day: string, series: SeriesMap): void {
    this.dayKeys.set(day, new Set(Object.keys(series)));
    void this.saveKeys();
    this.dayCache.set(day, { at: Date.now(), series });
    while (this.dayCache.size > 3) {
      const oldest = this.dayCache.keys().next().value;
      if (oldest === undefined) break;
      this.dayCache.delete(oldest);
    }
  }

  /** 무엇이 쌓이고 있나 — 진단용 */
  get summary(): { key: string; points: number }[] {
    return Object.entries(this.series).map(([key, pts]) => ({ key, points: pts.length }));
  }

  /**
   * 한눈에 보는 상태 — **진단은 짧아야 쓴다.**
   *
   * 종목이 천 개면 `summary` 는 삼천 줄이라 터미널에서 못 읽는다. 「어느 날짜를 들고
   * 있나 · 몇 종목 · 몇 점 · 아직 못 적은 게 있나」 네 가지면 대개 판가름이 난다.
   */
  get health(): {
    day: string;
    keys: number;
    points: number;
    pending: number;
    types: Record<string, number>;
  } {
    const types: Record<string, number> = {};
    let points = 0;
    for (const [key, pts] of Object.entries(this.series)) {
      points += pts.length;
      const t = key.split(":")[0];
      types[t] = (types[t] ?? 0) + 1;
    }
    return {
      day: this.day,
      keys: Object.keys(this.series).length,
      points,
      pending: this.pending.length,
      types,
    };
  }
}
