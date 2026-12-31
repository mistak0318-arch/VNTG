import AdmZip from "adm-zip";
import iconv from "iconv-lite";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { recordApiCall } from "./apiUsage.js";
import { dartFetch } from "./dartFetch.js";

/**
 * **DART 공시 본문 읽기** (2026-12-31 — 리버: "제목·링크만 있어서 내용을 설명할 수 없어").
 *
 * OpenDART `document.xml` 에 접수번호를 넣으면 ZIP 이 온다. 풀어서 태그를 떼고 표를 줄글로 바꾼다.
 *
 * ## 실물이 두 가지다 (2026-12-31 여덟 건으로 확인)
 *  - DART 양식(dart3/dart4.xsd): `DOCUMENT-NAME`·`COMPANY-NAME`(AREGCIK=고유번호)·`TITLE`·`TABLE/TR/TD·TH·TE·TU`
 *  - 거래소 수시공시(접수번호 9번째 자리 8·9): 그냥 HTML. 회사 이름은 `<title>회사/제목/…` 에만 있다.
 *    `charset=euc-kr` 이라 적혀 있어도 **실제는 UTF-8** 이다 — 적힌 말 말고 바이트로 가린다.
 *  - 사업보고서는 ZIP 안에 파일이 셋(본문·연결감사·감사)이고 본문만 6MB 다.
 *
 * 공시 원문은 접수번호가 같으면 안 바뀐다(정정은 새 번호로 온다) — 그래서 한 번 받은 것은 디스크에 두고 다시 안 부른다.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, "..", "data", "disclosureBody");
const BASE = "https://opendart.fss.or.kr/api";
/** 글로 바꾸는 규칙이 달라지면 올린다 — 옛 판은 다시 받는다 */
const VERSION = 1;
const PAGE = 15_000;
/** 풀었을 때 이보다 크면 안 푼다 — 미니PC 힙을 지킨다 (가장 큰 사업보고서도 10MB 안쪽) */
const MAX_BYTES = 40 * 1024 * 1024;

interface Saved {
  v: number;
  회사명: string;
  제목: string;
  정정: boolean;
  목차: { 제목: string; offset: number }[];
  본문: string;
}

// ---------------------------------------------------------------- 태그 떼기

/** 진짜 태그로 볼 이름 — 본문에 `<SK>` 처럼 적힌 글자를 태그로 알고 지우지 않게 */
const KNOWN = new Set(
  ("DOCUMENT BODY COVER SUMMARY EXTRACTION CORRECTION LIBRARY PART TITLE P PGBRK SPAN A IMAGE IMG TABLE COLGROUP COL TBODY THEAD TFOOT TR TD TH TE TU " +
    "HTML HEAD META LINK STYLE SCRIPT DIV BR HR B I U S EM STRONG FONT CENTER PRE UL OL LI H1 H2 H3 H4 H5 H6 SUP SUB INPUT LABEL FORM CAPTION NOBR INSERTION").split(" "),
);
const TOKEN = /<!--[\s\S]*?-->|<[?!][^>]*>|<\/?([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/g;
const SKIP = new Set(["SUMMARY", "STYLE", "SCRIPT", "HEAD", "COLGROUP"]);
const CELL = new Set(["TD", "TH", "TE", "TU"]);
const BLOCK = new Set(["P", "DIV", "BR", "LI", "TR", "HR", "PRE", "IMG", "IMG-CAPTION", "H1", "H2", "H3", "H4", "H5", "H6", "PGBRK", "CAPTION"]);
const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " ", cr: "\n" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== "#") return ENT[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

interface Cell {
  text: string;
  cs: number;
  rs: number;
}
interface Table {
  rows: Cell[][];
  cell: Cell | null;
}

/** 옆으로 합친 칸은 「←」, 아래로 합친 칸은 「〃」 — 칸 자리가 안 밀리게 채운다 */
function tableText(t: Table): string {
  const grid: string[][] = [];
  const hang: { left: number }[] = [];
  for (const row of t.rows) {
    const out: string[] = [];
    let c = 0;
    const fill = () => {
      while (hang[c]?.left > 0) {
        hang[c].left -= 1;
        out[c] = "〃";
        c += 1;
      }
    };
    for (const cell of row) {
      fill();
      for (let k = 0; k < cell.cs; k += 1) {
        out[c] = k === 0 ? cell.text : "←";
        hang[c] = { left: cell.rs - 1 };
        c += 1;
      }
    }
    fill();
    for (let k = 0; k < out.length; k += 1) out[k] ??= "";
    grid.push(out);
  }
  const width = Math.max(0, ...grid.map((r) => r.length));
  /* 어느 줄에서도 제 글자가 없는 칸은 모양 잡기용이라 뺀다 */
  const keep: number[] = [];
  for (let c = 0; c < width; c += 1) if (grid.some((r) => r[c] && r[c] !== "←" && r[c] !== "〃")) keep.push(c);
  const lines: string[] = [];
  for (const r of grid) {
    const cells = keep.map((c) => r[c] ?? "");
    while (cells.length > 1 && (cells.at(-1) === "←" || cells.at(-1) === "")) cells.pop();
    if (cells.some((x) => x && x !== "←" && x !== "〃")) lines.push(cells.join(" | "));
  }
  return lines.join("\n");
}

const attrNum = (attrs: string, name: string): number => {
  const v = Number(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, "i").exec(attrs)?.[1] ?? 1);
  return Math.min(Math.max(v || 1, 1), 500);
};
const squeeze = (s: string) => s.replace(/[ \t\r\f\v\u00a0\u3000]+/g, " ");

/** 원문 하나 → 글. `heads` 는 목차에 오를 제목(DART 양식의 TITLE) */
export function toText(src: string): { text: string; heads: { 제목: string; offset: number }[] } {
  const parts: string[] = [];
  let len = 0;
  const heads: { 제목: string; offset: number }[] = [];
  const tables: Table[] = [];
  let skip: string | null = null;
  let title: string | null = null;
  const add = (s: string) => {
    parts.push(s);
    len += s.length;
  };
  /** 줄바꿈을 둘까지만 — 빈 문단이 수천 개다 */
  let nl = 2;
  const put = (raw: string) => {
    if (title !== null) {
      title += raw;
      return;
    }
    const cell = tables.at(-1);
    if (cell) {
      if (cell.cell) cell.cell.text += raw;
      else if (raw.trim()) (cell.rows.at(-1) ?? (cell.rows.push([]), cell.rows[0])).push({ text: raw.trim(), cs: 1, rs: 1 });
      return;
    }
    for (const piece of squeeze(raw).split(/(\n)/)) {
      if (piece === "\n") {
        if (nl < 2) add("\n");
        nl += 1;
      } else if (piece.trim()) {
        add(nl > 0 ? piece.trimStart() : piece);
        nl = 0;
      }
    }
  };
  const closeCell = () => {
    const t = tables.at(-1);
    if (!t?.cell) return;
    t.cell.text = squeeze(t.cell.text).split("\n").map((x) => x.trim()).filter(Boolean).join(" / ").replace(/\|/g, "｜");
    t.cell = null;
  };
  const text = (raw: string) => {
    if (raw && !skip) put(decodeEntities(raw.replace(/\s*\r?\n\s*/g, " ")));
  };

  let at = 0;
  for (const m of src.matchAll(TOKEN)) {
    const name = m[1]?.toUpperCase();
    /* 모르는 이름이고 속성도 없고 붙임표도 없으면 글자다 */
    if (name && !KNOWN.has(name) && !name.includes("-") && !name.includes(":") && !m[2].includes("=")) continue;
    text(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (!name) continue;
    const end = m[0][1] === "/";
    const self = m[0].endsWith("/>");
    if (skip) {
      if (end && name === skip) skip = null;
      continue;
    }
    if (!end && !self && (SKIP.has(name) || name === "DOCUMENT-NAME" || name === "FORMULA-VERSION" || name === "COMPANY-NAME")) {
      skip = name;
      continue;
    }
    if (name === "TABLE") {
      if (!end) {
        if (tables.length === 0) put("\n");
        tables.push({ rows: [], cell: null });
      } else if (tables.length > 0) {
        closeCell();
        const t = tableText(tables.pop()!);
        put("\n");
        if (tables.length > 0) put(t);
        else if (t) {
          add(`${t}\n`);
          nl = 1;
          put("\n");
        }
      }
    } else if (name === "TR") {
      const t = tables.at(-1);
      closeCell();
      if (t && !end) t.rows.push([]);
      else if (!t) put("\n");
    } else if (CELL.has(name)) {
      const t = tables.at(-1);
      closeCell();
      if (t && !end) {
        if (t.rows.length === 0) t.rows.push([]);
        t.cell = { text: "", cs: attrNum(m[2], "colspan"), rs: attrNum(m[2], "rowspan") };
        t.rows.at(-1)!.push(t.cell);
      } else if (!t) put(" ");
    } else if (name === "TITLE" || name === "COVER-TITLE") {
      if (!end) title = "";
      else if (title !== null) {
        const h = squeeze(title).replace(/\n/g, " ").trim();
        title = null;
        if (h && tables.length === 0) {
          put("\n");
          put("\n");
          heads.push({ 제목: h, offset: len });
          put(`■ ${h}\n`);
        } else if (h) put(h);
      }
    } else if (name === "IMG" && !end) put("\n[그림] ");
    else if (BLOCK.has(name)) put("\n");
  }
  text(src.slice(at));
  while (tables.length > 0) {
    closeCell();
    const t = tableText(tables.pop()!);
    put(tables.length > 0 ? t : `\n${t}\n`);
  }
  return { text: parts.join("").trimEnd(), heads };
}

/** 적힌 charset 은 안 믿는다 — UTF-8 로 온전히 읽히면 UTF-8, 아니면 옛 한글(CP949) */
function decode(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    const loose = buf.toString("utf-8");
    const bad = (loose.match(/\ufffd/g) ?? []).length;
    /* 글자 몇 개만 깨진 UTF-8 을 통째로 CP949 로 읽으면 전부 깨진다 */
    return bad * 200 < loose.length ? loose : iconv.decode(buf, "cp949");
  }
}

const plain = (s: string | undefined) => squeeze(decodeEntities((s ?? "").replace(/<[^>]*>/g, ""))).trim();

// ---------------------------------------------------------------- 받기

function whyNot(buf: Buffer, no: string): Error {
  const t = buf.toString("utf-8").slice(0, 600);
  const status = /<status>\s*([^<]*)<\/status>/.exec(t)?.[1]?.trim() ?? "";
  const msg = plain(/<message>\s*([\s\S]*?)<\/message>/.exec(t)?.[1]);
  const say: Record<string, string> = {
    "013": `DART 에 접수번호 ${no} 의 원문이 없습니다. 번호를 다시 확인해 주세요. 방금 접수된 공시면 원문이 조금 늦게 올라올 수 있습니다`,
    "014": `접수번호 ${no} 는 DART 가 원문 파일을 주지 않는 공시입니다. 원문 링크로 봐야 합니다`,
    "020": "오늘 쓸 수 있는 DART 조회 한도를 다 썼습니다. 내일 다시 부르세요",
    "800": "DART 가 시스템 점검 중입니다. 잠시 뒤 다시 부르세요",
    "010": "DART 인증키가 등록되지 않은 키라고 합니다. 벤티지에게 키 확인을 부탁하세요",
    "011": "DART 인증키를 쓸 수 없다고 합니다. 벤티지에게 키 확인을 부탁하세요",
    "901": "DART 인증키가 만료됐습니다. 벤티지에게 갱신을 부탁하세요",
  };
  return new Error(say[status] ?? `DART 가 원문을 주지 않았습니다 — ${msg || "까닭을 적지 않음"}${status ? ` (${status})` : ""}`);
}

/** 정식 제목([기재정정] 이 붙은 것)과 회사 이름 — 원문 안에는 정정 꼬리표가 없다. 못 받아도 본문은 준다 */
async function listTitle(key: string, corp: string, no: string): Promise<{ 회사명: string; 제목: string } | null> {
  try {
    const day = no.slice(0, 8);
    const res = await dartFetch(`${BASE}/list.json?crtfc_key=${key}&corp_code=${corp}&bgn_de=${day}&end_de=${day}&page_count=100`);
    const j = (await res.json()) as { status?: string; list?: Record<string, string>[] };
    void recordApiCall("dart", "list.json", j.status === "000" || j.status === "013" ? "ok" : "failed");
    const hit = j.list?.find((x) => x.rcept_no === no);
    return hit ? { 회사명: (hit.corp_name ?? "").trim(), 제목: squeeze(hit.report_nm ?? "").trim() } : null;
  } catch {
    void recordApiCall("dart", "list.json", "failed");
    return null;
  }
}

async function download(no: string): Promise<Saved> {
  const key = process.env.DART_API_KEY?.trim();
  if (!key) throw new Error("서버에 DART 인증키(DART_API_KEY)가 없습니다. 벤티지에게 OpenDART 키 발급을 부탁하세요");
  const res = await dartFetch(`${BASE}/document.xml?crtfc_key=${key}&rcept_no=${no}`);
  const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  const zipped = buf?.subarray(0, 2).toString("latin1") === "PK";
  void recordApiCall("dart", "document.xml", zipped ? "ok" : "failed");
  if (!buf) throw new Error(`DART 원문 조회 실패: HTTP ${res.status}`);
  if (!zipped) throw whyNot(buf, no);

  const files = new AdmZip(buf).getEntries().filter((e) => !e.isDirectory && /\.(xml|html?)$/i.test(e.entryName));
  if (files.length === 0) throw new Error("원문 묶음에 읽을 수 있는 글 파일이 없습니다. 원문 링크로 봐야 합니다");
  const size = files.reduce((s, e) => s + e.header.size, 0);
  if (size > MAX_BYTES) throw new Error(`원문이 너무 큽니다 (${Math.round(size / 1048576)}MB). 원문 링크로 봐야 합니다`);
  /* 본문(`번호.xml`)이 먼저, 첨부(`번호_00760.xml`)가 뒤 */
  files.sort((a, b) => a.entryName.length - b.entryName.length || a.entryName.localeCompare(b.entryName));

  let 본문 = "";
  let 회사명 = "";
  let 제목 = "";
  let 정정 = false;
  const 목차: Saved["목차"] = [];
  for (const [i, f] of files.entries()) {
    const src = decode(f.getData());
    const doc = plain(/<DOCUMENT-NAME[^>]*>([\s\S]*?)<\/DOCUMENT-NAME>/i.exec(src)?.[1]);
    if (i === 0) {
      const co = /<COMPANY-NAME([^>]*)>([\s\S]*?)<\/COMPANY-NAME>/i.exec(src);
      /* 거래소 공시: <title>회사/제목/(날짜)제목</title> */
      const tt = plain(/<title>([\s\S]*?)<\/title>/i.exec(co ? "" : src)?.[1]).split("/");
      회사명 = plain(co?.[2]) || (tt.length > 1 ? tt[0].trim() : "");
      제목 = doc || (tt.length > 1 ? tt[1] : tt[0]).trim();
      정정 = /<CORRECTION[\s>]/.test(src) || /정정신고\s*\(보고\)/.test(src.slice(0, 12_000));
      const corp = /AREGCIK="(\d{8})"/.exec(co?.[1] ?? "")?.[1];
      const l = corp ? await listTitle(key, corp, no) : null;
      if (l) {
        회사명 = l.회사명 || 회사명;
        제목 = l.제목 || 제목;
        정정 ||= /^\[[^\]]*정정/.test(제목);
      }
    } else {
      본문 += "\n\n";
      목차.push({ 제목: `첨부: ${doc || f.entryName}`, offset: 본문.length });
      본문 += `■■ 첨부: ${doc || f.entryName}\n\n`;
    }
    const t = toText(src);
    목차.push(...t.heads.map((h) => ({ 제목: h.제목, offset: h.offset + 본문.length })));
    본문 += t.text;
  }
  if (!본문.trim()) throw new Error("원문에 글이 없습니다(그림·PDF 뿐일 수 있음). 원문 링크로 봐야 합니다");
  return { v: VERSION, 회사명, 제목, 정정, 목차, 본문 };
}

const pending = new Map<string, Promise<Saved>>();
/** 이어 읽기는 같은 것을 거푸 부른다 — 마지막 하나만 들고 있는다 */
let last: { no: string; d: Saved } | null = null;

async function load(no: string): Promise<{ d: Saved; saved: boolean }> {
  if (last?.no === no) return { d: last.d, saved: true };
  const file = join(DIR, `${no}.json.gz`);
  try {
    const d = JSON.parse(gunzipSync(await readFile(file)).toString("utf-8")) as Saved;
    if (d.v === VERSION && d.본문) {
      last = { no, d };
      return { d, saved: true };
    }
  } catch {
    /* 없거나 깨졌으면 새로 받는다 */
  }
  let p = pending.get(no);
  if (!p) {
    p = download(no)
      .then(async (d) => {
        last = { no, d };
        try {
          await mkdir(DIR, { recursive: true });
          await writeFile(`${file}.tmp`, gzipSync(JSON.stringify(d)));
          await rename(`${file}.tmp`, file);
        } catch (e) {
          console.warn(`[공시본문] ${no} 저장 못 함: ${(e as Error).message}`);
        }
        return d;
      })
      .finally(() => pending.delete(no));
    pending.set(no, p);
  }
  return { d: await p, saved: false };
}

export async function readDisclosure(no: string, offset: number) {
  if (!/^20\d{12}$/.test(no)) throw new Error("rcept_no 는 접수번호 14자리 숫자입니다 (stock_news 공시 칸의 rcept_no)");
  const url = `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}`;
  let got: Awaited<ReturnType<typeof load>>;
  try {
    got = await load(no);
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : "원문을 읽지 못했습니다"} · 원문: ${url}`);
  }
  const { d, saved } = got;
  const total = d.본문.length;
  if (offset >= total) throw new Error(`offset ${offset} 은 끝을 넘었습니다. 전체 길이는 ${total} 입니다`);
  let end = Math.min(offset + PAGE, total);
  if (end < total) {
    /* 표 한 줄이 두 토막 나지 않게 줄 끝에서 자른다 */
    const nl = d.본문.lastIndexOf("\n", end);
    if (nl > offset + PAGE / 2) end = nl + 1;
  }
  return {
    회사명: d.회사명 || "원문에 회사 이름이 안 적혀 있음",
    공시제목: d.제목 || "원문에 제목이 안 적혀 있음",
    접수일: `${no.slice(0, 4)}-${no.slice(4, 6)}-${no.slice(6, 8)}`,
    rcept_no: no,
    정정공시: d.정정,
    원문링크: url,
    전체길이_글자: total,
    offset,
    다음offset: end < total ? end : null,
    표읽는법: "칸은 | 로 나눔 · ← 왼쪽 칸과 합친 칸 · 〃 윗줄 칸과 합친 칸 · 칸 안 줄바꿈은 /",
    /* 긴 보고서는 필요한 곳으로 바로 건너뛰라고 첫 쪽에만 */
    목차: offset === 0 && total > PAGE ? d.목차 : undefined,
    저장본: saved,
    본문: d.본문.slice(offset, end),
  };
}
