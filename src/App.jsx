import React, { useState, useEffect, useMemo, useCallback } from "react";

/* ============================================================
   テンバガー投資判断システム v2 — 個人用
   Notion「投資カレンダー」+ 銘柄検討表.xlsx + 保有銘柄管理.xlsx
   の手法を統合実装
   - スクリーニング: テンバガー5条件 × GFSの眼 × テクニカル
   - シナリオ検討: 複数シナリオ × T/2T株価 × 年率換算リターン
   - 資金管理: 2%ルール / ケリー基準 / 損切り・逆指値ライン
   - アセットアロケーション: 構成比 × 最大損失ルール
   ============================================================ */

const C = {
  bg: "#0C1117",
  panel: "#141B26",
  panelLight: "#1B2433",
  line: "#26303F",
  text: "#E9E5DB",
  muted: "#8B94A3",
  up: "#E8503A",      // 日本式: 上昇=朱
  down: "#3A9E7E",    // 下落=緑
  gold: "#D9A441",
  blue: "#5B8DD9",
  purple: "#A06BD4",
};

const fontBody = '"Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif';
const fontNum = '"SF Mono","Roboto Mono",Consolas,monospace';

const num = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? null : n;
};
const yen = (v) => (v === null || v === undefined || isNaN(v) ? "—" : "¥" + Math.round(v).toLocaleString("ja-JP"));
const pct = (v, d = 1) => (v === null || v === undefined || isNaN(v) ? "—" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(d)}%`);

/* ---------- スコアリングエンジン (Notionノートの基準) ---------- */

function scoreTenbagger(c) {
  const items = [
    { label: "低位株 (株価≤500円)", ok: num(c.price) !== null && num(c.price) <= 500 },
    { label: "小型株 (時価総額≤300億円)", ok: num(c.marketCap) !== null && num(c.marketCap) <= 300 },
    { label: "上場5年以内", ok: num(c.yearsListed) !== null && num(c.yearsListed) <= 5 },
    { label: "創業者経営", ok: !!c.founderCEO },
    { label: "自己資本比率≥50%", ok: num(c.equityRatio) !== null && num(c.equityRatio) >= 50 },
  ];
  return { score: items.filter((i) => i.ok).length * 20, items };
}

function scoreValue(c) {
  let s = 0;
  const items = [];
  const per = num(c.per), pg = num(c.profitGrowth), pbr = num(c.pbr), psr = num(c.psr);
  let perPts = 0;
  if (per !== null && per > 0) perPts = per <= 10 ? 30 : per <= 15 ? 22 : per <= 20 ? 12 : per <= 30 ? 5 : 0;
  items.push({ label: `PER ${per ?? "—"}倍 (≤15で割安圏)`, pts: perPts, max: 30 });
  s += perPts;
  let pegPts = 0, pegVal = null;
  if (per !== null && pg !== null && pg > 0) {
    pegVal = per / pg;
    pegPts = pegVal <= 1 ? 30 : pegVal <= 1.5 ? 20 : pegVal <= 2 ? 10 : 0;
  }
  items.push({ label: `PEG ${pegVal !== null ? pegVal.toFixed(2) : "—"} (≤1割安 / ≥2割高)`, pts: pegPts, max: 30 });
  s += pegPts;
  let pbrPts = 0;
  if (pbr !== null && pbr > 0) pbrPts = pbr <= 1 ? 22 : pbr <= 1.5 ? 14 : pbr <= 2.5 ? 6 : 0;
  items.push({ label: `PBR ${pbr ?? "—"}倍 (≤1で解散価値以下)`, pts: pbrPts, max: 22 });
  s += pbrPts;
  let psrPts = 0;
  if (psr !== null && psr > 0) psrPts = psr <= 1 ? 18 : psr <= 2 ? 10 : psr <= 4 ? 4 : 0;
  items.push({ label: `PSR ${psr ?? "—"}倍 (小型成長株は≤2目安)`, pts: psrPts, max: 18 });
  s += psrPts;
  return { score: Math.min(100, s), items };
}

function scoreQuality(c) {
  let s = 0;
  const items = [];
  const roe = num(c.roe), om = num(c.opMargin), sg = num(c.salesGrowth), pg = num(c.profitGrowth);
  let p = roe === null ? 0 : roe >= 15 ? 35 : roe >= 10 ? 25 : roe >= 8 ? 15 : roe > 0 ? 5 : 0;
  items.push({ label: `ROE ${roe ?? "—"}% (≥10%が目安)`, pts: p, max: 35 });
  s += p;
  p = om === null ? 0 : om >= 15 ? 30 : om >= 10 ? 22 : om >= 5 ? 12 : om > 0 ? 4 : 0;
  items.push({ label: `営業利益率 ${om ?? "—"}%`, pts: p, max: 30 });
  s += p;
  p = sg !== null && sg > 0 ? (sg >= 20 ? 15 : sg >= 10 ? 12 : 8) : 0;
  items.push({ label: `増収 (売上成長率 ${sg ?? "—"}%)`, pts: p, max: 15 });
  s += p;
  p = pg !== null && pg > 0 ? (pg >= 30 ? 20 : pg >= 15 ? 15 : 10) : 0;
  items.push({ label: `増益 (利益成長率 ${pg ?? "—"}%)`, pts: p, max: 20 });
  s += p;
  return { score: Math.min(100, s), items };
}

function scoreHealth(c) {
  let s = 0;
  const items = [];
  const eq = num(c.equityRatio), de = num(c.debtEquity), cr = num(c.currentRatio);
  let p = eq === null ? 0 : eq >= 60 ? 40 : eq >= 40 ? 28 : eq >= 20 ? 12 : 0;
  items.push({ label: `自己資本比率 ${eq ?? "—"}% (≥40%で健全)`, pts: p, max: 40 });
  s += p;
  p = de === null ? 0 : de <= 30 ? 30 : de <= 50 ? 20 : de <= 100 ? 10 : 0;
  items.push({ label: `有利子負債/自己資本 ${de ?? "—"}% (≤50%目安)`, pts: p, max: 30 });
  s += p;
  p = cr === null ? 0 : cr >= 200 ? 30 : cr >= 150 ? 20 : cr >= 100 ? 10 : 0;
  items.push({ label: `流動比率 ${cr ?? "—"}% (≥150%目安)`, pts: p, max: 30 });
  s += p;
  return { score: Math.min(100, s), items };
}

function scoreTechnical(c) {
  const items = [
    { label: "株価 > 25日移動平均線", ok: !!c.aboveMA25 },
    { label: "25日線が上向き (上昇トレンド)", ok: !!c.ma25Up },
    { label: "出来高が増加傾向", ok: !!c.volumeUp },
    { label: "新高値圏 (高い銘柄を買う)", ok: !!c.nearHigh },
  ];
  return { score: items.filter((i) => i.ok).length * 25, items };
}

const WEIGHTS = { tenbagger: 0.30, value: 0.20, quality: 0.20, health: 0.15, technical: 0.15 };

function totalScore(c) {
  const t = scoreTenbagger(c), v = scoreValue(c), q = scoreQuality(c), h = scoreHealth(c), te = scoreTechnical(c);
  const total = Math.round(
    t.score * WEIGHTS.tenbagger + v.score * WEIGHTS.value + q.score * WEIGHTS.quality +
    h.score * WEIGHTS.health + te.score * WEIGHTS.technical
  );
  const grade = total >= 80 ? "S" : total >= 65 ? "A" : total >= 50 ? "B" : "C";
  return { total, grade, parts: { tenbagger: t, value: v, quality: q, health: h, technical: te } };
}

/* ---------- 金融工学 ---------- */

// 銘柄検討表の核: T株価 = T-EPS × T-PER, 年利 = (T株価/現在値)^(1/年数) - 1
function scenarioCalc(sc, price) {
  const p = num(price);
  const epsT = num(sc.epsT), perT = num(sc.perT), years = num(sc.years) || 1;
  const eps2T = num(sc.eps2T), per2T = num(sc.per2T);
  const priceT = epsT !== null && perT !== null ? epsT * perT : null;
  const cagrT = priceT !== null && p && p > 0 && priceT > 0 ? Math.pow(priceT / p, 1 / Math.max(years, 0.05)) - 1 : null;
  const price2T = eps2T !== null && per2T !== null ? eps2T * per2T : null;
  const cagr2T = price2T !== null && p && p > 0 && price2T > 0 ? Math.pow(price2T / p, 1 / (Math.max(years, 0.05) + 1)) - 1 : null;
  const epsGrowth = epsT !== null && eps2T !== null && epsT > 0 ? eps2T / epsT - 1 : null;
  return { priceT, cagrT, price2T, cagr2T, epsGrowth };
}

function positionSizing({ capital, riskPct, price, stopPrice }) {
  const cap = num(capital), rp = num(riskPct), p = num(price), sp = num(stopPrice);
  if (!cap || !rp || !p || !sp || sp >= p) return null;
  const riskAmount = cap * (rp / 100);
  const perShareRisk = p - sp;
  const lots = Math.floor(riskAmount / perShareRisk / 100);
  const shares = lots * 100;
  return { riskAmount, perShareRisk, shares, lots, cost: shares * p, capitalPct: cap > 0 ? ((shares * p) / cap) * 100 : 0 };
}

function kellyFraction(winRate, rr) {
  const w = num(winRate), r = num(rr);
  if (w === null || r === null || r <= 0) return null;
  const W = w / 100;
  const f = W - (1 - W) / r;
  return { full: f, half: f / 2 };
}

/* ---------- 永続化 ---------- */

const STORAGE_KEY = "tenbagger-app-state-v2";

async function loadState() {
  try {
    const r = await window.storage.get(STORAGE_KEY);
    return r ? JSON.parse(r.value) : null;
  } catch {
    // v1からの移行
    try {
      const r = await window.storage.get("tenbagger-app-state");
      return r ? JSON.parse(r.value) : null;
    } catch { return null; }
  }
}
async function saveState(state) {
  try { await window.storage.set(STORAGE_KEY, JSON.stringify(state)); } catch (e) { console.error(e); }
}

/* ---------- 共通UI部品 (モジュールレベル定義: フォーカス保持のため) ---------- */

const Panel = ({ children, style }) => (
  <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: 16, ...style }}>
    {children}
  </div>
);

const Label = ({ children }) => (
  <div style={{ fontSize: 11, color: C.muted, letterSpacing: "0.06em", marginBottom: 4 }}>{children}</div>
);

const Input = ({ numeric, style, ...props }) => (
  <input
    {...props}
    style={{
      width: "100%", boxSizing: "border-box", background: C.bg, color: C.text,
      border: `1px solid ${C.line}`, borderRadius: 6, padding: "7px 9px",
      fontSize: 13, fontFamily: numeric ? fontNum : fontBody, outline: "none",
      ...style,
    }}
  />
);

const TextArea = (props) => (
  <textarea
    {...props}
    style={{
      width: "100%", boxSizing: "border-box", background: C.bg, color: C.text,
      border: `1px solid ${C.line}`, borderRadius: 6, padding: 9,
      fontSize: 13, fontFamily: fontBody, resize: "vertical", outline: "none",
    }}
  />
);

const Select = ({ children, ...props }) => (
  <select {...props}
    style={{ width: "100%", background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 6, padding: "7px 8px", fontSize: 13, fontFamily: fontBody }}>
    {children}
  </select>
);

const Check = ({ checked, onChange, label }) => (
  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer", color: checked ? C.text : C.muted, padding: "4px 0" }}>
    <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} style={{ accentColor: C.up, width: 15, height: 15 }} />
    {label}
  </label>
);

const Hanko = ({ grade, size = 52 }) => {
  const col = grade === "S" ? C.up : grade === "A" ? C.gold : grade === "B" ? C.blue : C.muted;
  return (
    <div style={{
      width: size, height: size, borderRadius: "50%", border: `2.5px solid ${col}`,
      display: "flex", alignItems: "center", justifyContent: "center",
      color: col, fontSize: size * 0.46, fontWeight: 800, fontFamily: fontBody,
      transform: "rotate(-8deg)", flexShrink: 0,
      boxShadow: `inset 0 0 0 1.5px ${C.bg}, inset 0 0 0 3px ${col}33`,
    }}>
      {grade}
    </div>
  );
};

const Bar = ({ value, color }) => (
  <div style={{ height: 6, background: C.bg, borderRadius: 3, overflow: "hidden", flex: 1 }}>
    <div style={{ width: `${Math.min(100, Math.max(0, value))}%`, height: "100%", background: color, borderRadius: 3, transition: "width .4s" }} />
  </div>
);

const Metric = ({ label, value, color }) => (
  <div style={{ background: C.bg, borderRadius: 8, padding: "10px 12px", border: `1px solid ${C.line}` }}>
    <div style={{ fontSize: 10.5, color: C.muted, letterSpacing: "0.05em" }}>{label}</div>
    <div style={{ fontFamily: fontNum, fontSize: 16, fontWeight: 700, color: color || C.text, marginTop: 2 }}>{value}</div>
  </div>
);

const SecTitle = ({ children, color }) => (
  <div style={{ fontSize: 13, fontWeight: 700, color: color || C.gold, letterSpacing: "0.08em", marginBottom: 12 }}>{children}</div>
);

const Warn = ({ children }) => (
  <div style={{ background: "#2A1612", border: `1px solid ${C.up}55`, color: C.up, borderRadius: 8, padding: "10px 14px", fontSize: 12.5, marginBottom: 8 }}>⚠ {children}</div>
);

const grid = (min) => ({ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`, gap: 10 });

/* ---------- 候補入力フォーム ---------- */

const EMPTY = {
  name: "", code: "", price: "", marketCap: "", yearsListed: "", founderCEO: false,
  per: "", pbr: "", psr: "", roe: "", opMargin: "", salesGrowth: "", profitGrowth: "",
  equityRatio: "", debtEquity: "", currentRatio: "",
  aboveMA25: false, ma25Up: false, volumeUp: false, nearHigh: false,
  eps: "", fiscalMonth: "", notionLink: "", memo: "",
};

const FormSec = ({ t, children }) => (
  <div style={{ marginBottom: 16 }}>
    <div style={{ fontSize: 12, fontWeight: 700, color: C.gold, letterSpacing: "0.1em", borderBottom: `1px solid ${C.line}`, paddingBottom: 4, marginBottom: 10 }}>{t}</div>
    {children}
  </div>
);

function CandidateForm({ initial, onSave, onCancel }) {
  const [f, setF] = useState(initial || EMPTY);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const setB = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  return (
    <Panel style={{ marginBottom: 16 }}>
      <FormSec t="銘柄情報">
        <div style={grid(130)}>
          <div><Label>銘柄名 *</Label><Input value={f.name} onChange={set("name")} placeholder="例: テクノアルファ" /></div>
          <div><Label>証券コード</Label><Input value={f.code} onChange={set("code")} placeholder="3089" /></div>
          <div><Label>決算月</Label><Input value={f.fiscalMonth} onChange={set("fiscalMonth")} placeholder="3月" /></div>
          <div><Label>株価 (円)</Label><Input numeric value={f.price} onChange={set("price")} placeholder="480" /></div>
          <div><Label>直近予想EPS (円)</Label><Input numeric value={f.eps} onChange={set("eps")} placeholder="94.1" /></div>
        </div>
      </FormSec>
      <FormSec t="テンバガー適性">
        <div style={grid(130)}>
          <div><Label>時価総額 (億円)</Label><Input numeric value={f.marketCap} onChange={set("marketCap")} placeholder="28" /></div>
          <div><Label>上場からの年数</Label><Input numeric value={f.yearsListed} onChange={set("yearsListed")} placeholder="3" /></div>
        </div>
        <Check checked={f.founderCEO} onChange={setB("founderCEO")} label="創業者が経営している" />
      </FormSec>
      <FormSec t="割安性 / 収益性">
        <div style={grid(130)}>
          <div><Label>PER (倍)</Label><Input numeric value={f.per} onChange={set("per")} /></div>
          <div><Label>PBR (倍)</Label><Input numeric value={f.pbr} onChange={set("pbr")} /></div>
          <div><Label>PSR (倍)</Label><Input numeric value={f.psr} onChange={set("psr")} /></div>
          <div><Label>ROE (%)</Label><Input numeric value={f.roe} onChange={set("roe")} /></div>
          <div><Label>営業利益率 (%)</Label><Input numeric value={f.opMargin} onChange={set("opMargin")} /></div>
          <div><Label>売上成長率 (%)</Label><Input numeric value={f.salesGrowth} onChange={set("salesGrowth")} /></div>
          <div><Label>利益成長率 (%)</Label><Input numeric value={f.profitGrowth} onChange={set("profitGrowth")} placeholder="PEG計算に使用" /></div>
        </div>
      </FormSec>
      <FormSec t="健全性">
        <div style={grid(130)}>
          <div><Label>自己資本比率 (%)</Label><Input numeric value={f.equityRatio} onChange={set("equityRatio")} /></div>
          <div><Label>有利子負債/自己資本 (%)</Label><Input numeric value={f.debtEquity} onChange={set("debtEquity")} /></div>
          <div><Label>流動比率 (%)</Label><Input numeric value={f.currentRatio} onChange={set("currentRatio")} /></div>
        </div>
      </FormSec>
      <FormSec t="テクニカル (チャート確認チェック)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px,1fr))" }}>
          <Check checked={f.aboveMA25} onChange={setB("aboveMA25")} label="株価が25日移動平均線より上" />
          <Check checked={f.ma25Up} onChange={setB("ma25Up")} label="25日線が上向き" />
          <Check checked={f.volumeUp} onChange={setB("volumeUp")} label="出来高が増加傾向" />
          <Check checked={f.nearHigh} onChange={setB("nearHigh")} label="新高値圏にある" />
        </div>
      </FormSec>
      <div style={{ marginBottom: 10 }}>
        <Label>Notion分析ページのリンク (取得根拠として保有時に引き継がれます)</Label>
        <Input value={f.notionLink} onChange={set("notionLink")} placeholder="https://www.notion.so/..." />
      </div>
      <div><Label>メモ (ビジネスモデル・材料など)</Label>
        <TextArea value={f.memo} onChange={set("memo")} rows={2} />
      </div>
      <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
        <button onClick={() => f.name.trim() && onSave(f)}
          style={{ background: C.up, color: "#fff", border: "none", borderRadius: 6, padding: "9px 22px", fontSize: 13, fontWeight: 700, cursor: "pointer", opacity: f.name.trim() ? 1 : 0.4 }}>
          スコアリングして保存
        </button>
        <button onClick={onCancel} style={{ background: "transparent", color: C.muted, border: `1px solid ${C.line}`, borderRadius: 6, padding: "9px 18px", fontSize: 13, cursor: "pointer" }}>
          キャンセル
        </button>
      </div>
    </Panel>
  );
}

/* ---------- スクリーニングタブ ---------- */

function ScreeningTab({ candidates, setCandidates, onAnalyze }) {
  const [editing, setEditing] = useState(null);
  const [expanded, setExpanded] = useState(null);

  const save = (f) => {
    if (editing === "new") setCandidates([...candidates, { ...f, id: Date.now().toString() }]);
    else setCandidates(candidates.map((c) => (c.id === editing ? { ...f, id: editing } : c)));
    setEditing(null);
  };

  const sorted = useMemo(
    () => [...candidates].map((c) => ({ c, s: totalScore(c) })).sort((a, b) => b.s.total - a.s.total),
    [candidates]
  );

  const partMeta = [
    ["tenbagger", "テンバガー適性", C.up],
    ["value", "割安性", C.gold],
    ["quality", "収益性", C.blue],
    ["health", "健全性", C.down],
    ["technical", "テクニカル", C.purple],
  ];

  return (
    <div>
      {editing !== null ? (
        <CandidateForm
          initial={editing === "new" ? null : candidates.find((c) => c.id === editing)}
          onSave={save} onCancel={() => setEditing(null)}
        />
      ) : (
        <button onClick={() => setEditing("new")}
          style={{ background: C.panelLight, color: C.text, border: `1px dashed ${C.muted}`, borderRadius: 8, padding: "11px 20px", fontSize: 13, cursor: "pointer", width: "100%", marginBottom: 16 }}>
          ＋ 候補銘柄を追加 (四季報・証券会社スクリーナーの数値を転記)
        </button>
      )}

      {sorted.length === 0 && editing === null && (
        <Panel style={{ textAlign: "center", color: C.muted, fontSize: 13, padding: 32 }}>
          候補銘柄がまだありません。ニュース・四季報・スクリーニングで見つけた銘柄を追加すると、
          <br />テンバガー条件×GFSの眼(割安性・収益性・健全性)×テクニカルで自動採点します。
        </Panel>
      )}

      {sorted.map(({ c, s }) => (
        <Panel key={c.id} style={{ marginBottom: 10, padding: 0, overflow: "hidden" }}>
          <div onClick={() => setExpanded(expanded === c.id ? null : c.id)}
            style={{ display: "flex", alignItems: "center", gap: 14, padding: 14, cursor: "pointer" }}>
            <Hanko grade={s.grade} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 15, fontWeight: 700 }}>{c.name}</span>
                {c.code && <span style={{ fontSize: 12, color: C.muted, fontFamily: fontNum }}>{c.code}</span>}
                {c.price && <span style={{ fontSize: 12, color: C.muted, fontFamily: fontNum }}>¥{c.price}</span>}
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 7, alignItems: "center" }}>
                {partMeta.map(([k, , col]) => <Bar key={k} value={s.parts[k].score} color={col} />)}
                <span style={{ fontFamily: fontNum, fontSize: 17, fontWeight: 700, color: s.total >= 65 ? C.up : C.text, marginLeft: 6 }}>{s.total}</span>
              </div>
            </div>
          </div>
          {expanded === c.id && (
            <div style={{ borderTop: `1px solid ${C.line}`, padding: 14, background: C.bg }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(230px,1fr))", gap: 14 }}>
                {partMeta.map(([k, label, col]) => (
                  <div key={k}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: col, marginBottom: 6 }}>
                      {label} <span style={{ fontFamily: fontNum }}>{s.parts[k].score}</span><span style={{ color: C.muted }}>/100</span>
                    </div>
                    {s.parts[k].items.map((it, i) => (
                      <div key={i} style={{ fontSize: 11.5, color: ("ok" in it ? it.ok : it.pts > 0) ? C.text : C.muted, padding: "2px 0", display: "flex", gap: 6 }}>
                        <span style={{ color: ("ok" in it ? it.ok : it.pts > 0) ? C.down : C.line }}>{"ok" in it ? (it.ok ? "✓" : "✗") : `${it.pts}/${it.max}`}</span>
                        <span>{it.label}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
              {c.memo && <div style={{ fontSize: 12, color: C.muted, marginTop: 12, whiteSpace: "pre-wrap" }}>📝 {c.memo}</div>}
              {c.notionLink && <a href={c.notionLink} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: C.blue, display: "inline-block", marginTop: 6 }}>Notion分析ページ ↗</a>}
              <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                <button onClick={() => onAnalyze(c.id)} style={{ background: C.gold, color: "#1a1408", border: "none", borderRadius: 6, padding: "8px 18px", fontSize: 12.5, fontWeight: 700, cursor: "pointer" }}>
                  シナリオ検討へ →
                </button>
                <button onClick={() => setEditing(c.id)} style={{ background: "transparent", color: C.text, border: `1px solid ${C.line}`, borderRadius: 6, padding: "8px 14px", fontSize: 12.5, cursor: "pointer" }}>編集</button>
                <button onClick={() => setCandidates(candidates.filter((x) => x.id !== c.id))} style={{ background: "transparent", color: C.muted, border: `1px solid ${C.line}`, borderRadius: 6, padding: "8px 14px", fontSize: 12.5, cursor: "pointer" }}>削除</button>
              </div>
            </div>
          )}
        </Panel>
      ))}
    </div>
  );
}

/* ---------- シナリオ検討 (銘柄検討表のエッセンス) ---------- */

const EMPTY_SCENARIO = { name: "", years: "1", epsT: "", perT: "", eps2T: "", per2T: "", confidence: "？", verdict: "-" };

const CONF_COLOR = { 高: C.up, 中: C.gold, 低: C.muted, "？": C.muted };
const VERDICT_COLOR = { "◯": C.up, "△": C.gold, "-": C.muted, "✗": C.muted };

function ScenarioRow({ sc, price, onChange, onRemove }) {
  const r = scenarioCalc(sc, price);
  const set = (k) => (e) => onChange({ ...sc, [k]: e.target.value });
  const cagrColor = (v) => (v === null ? C.text : v >= 0.15 ? C.up : v >= 0 ? C.gold : C.down);
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 8, padding: 12, marginBottom: 10 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 10 }}>
        <div style={{ flex: "2 1 200px" }}>
          <Label>シナリオ名称 (例: 会社予想通り / 成長鈍化 / EPS○円止まり)</Label>
          <Input value={sc.name} onChange={set("name")} placeholder="会社予想通り成長" />
        </div>
        <div style={{ flex: "0 1 100px" }}>
          <Label>節目まで (年)</Label>
          <Input numeric value={sc.years} onChange={set("years")} />
        </div>
        <div style={{ flex: "0 1 90px" }}>
          <Label>自信度</Label>
          <Select value={sc.confidence} onChange={set("confidence")}>
            <option>高</option><option>中</option><option>低</option><option>？</option>
          </Select>
        </div>
        <div style={{ flex: "0 1 90px" }}>
          <Label>購入是非</Label>
          <Select value={sc.verdict} onChange={set("verdict")}>
            <option>◯</option><option>△</option><option>-</option><option>✗</option>
          </Select>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(105px,1fr))", gap: 8 }}>
        <div><Label>T-EPS (円)</Label><Input numeric value={sc.epsT} onChange={set("epsT")} /></div>
        <div><Label>T-PER (倍)</Label><Input numeric value={sc.perT} onChange={set("perT")} /></div>
        <Metric label="T株価" value={r.priceT !== null ? yen(r.priceT) : "—"} color={C.gold} />
        <Metric label="T-年利 (CAGR)" value={pct(r.cagrT)} color={r.cagrT === null ? C.text : r.cagrT >= 0.15 ? C.up : r.cagrT >= 0 ? C.gold : C.down} />
        <div><Label>2T-EPS (円)</Label><Input numeric value={sc.eps2T} onChange={set("eps2T")} /></div>
        <div><Label>2T-PER (倍)</Label><Input numeric value={sc.per2T} onChange={set("per2T")} /></div>
        <Metric label="2T株価" value={r.price2T !== null ? yen(r.price2T) : "—"} />
        <Metric label="2T-年利" value={pct(r.cagr2T)} color={cagrColor(r.cagr2T)} />
      </div>
      {r.epsGrowth !== null && (
        <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>
          T→2T EPS成長率: <span style={{ fontFamily: fontNum, color: r.epsGrowth > 0 ? C.up : C.down }}>{pct(r.epsGrowth)}</span>
        </div>
      )}
      <button onClick={onRemove} style={{ background: "transparent", color: C.muted, border: "none", fontSize: 11.5, cursor: "pointer", marginTop: 8, padding: 0 }}>
        × このシナリオを削除
      </button>
    </div>
  );
}

function DecisionTab({ candidates, plans, setPlans, settings, onExecute }) {
  const [selId, setSelId] = useState(candidates[0]?.id || null);
  useEffect(() => {
    if (selId && !candidates.find((x) => x.id === selId)) setSelId(candidates[0]?.id || null);
  }, [candidates, selId]);

  const c = candidates.find((x) => x.id === selId);
  const plan = (selId && plans[selId]) || { scenarios: [], stopPrice: "", downScenario: "", exitRule: "", winRate: "50" };
  const setPlan = (p) => setPlans({ ...plans, [selId]: p });
  const setP = (k) => (e) => setPlan({ ...plan, [k]: e.target.value });

  if (candidates.length === 0)
    return <Panel style={{ textAlign: "center", color: C.muted, padding: 32, fontSize: 13 }}>先にスクリーニングタブで候補銘柄を追加してください。</Panel>;

  const price = c ? num(c.price) : null;
  const scenarios = plan.scenarios || [];

  // 採用シナリオ: 購入是非◯のうちT-年利が最も保守的(最小)なもの → 損切り計算用の目標
  const okScenarios = scenarios.map((s) => ({ s, r: scenarioCalc(s, c?.price) })).filter((x) => x.s.verdict === "◯" && x.r.priceT !== null);
  const best = okScenarios.length > 0 ? okScenarios.reduce((a, b) => ((a.r.cagrT ?? -9) < (b.r.cagrT ?? -9) ? a : b)) : null;
  const targetPrice = best ? best.r.priceT : null;

  const stop = num(plan.stopPrice);
  const rr = price && stop !== null && targetPrice !== null && price > stop ? (targetPrice - price) / (price - stop) : null;
  const sizing = c ? positionSizing({ capital: settings.capital, riskPct: settings.riskPct, price: c.price, stopPrice: plan.stopPrice }) : null;
  const kelly = rr !== null ? kellyFraction(plan.winRate, rr) : null;

  // 損切りライン参考値 (保有銘柄管理: 取得価額の5%/10%)
  const stop5 = price ? price * 0.95 : null;
  const stop10 = price ? price * 0.90 : null;

  const gateOK = okScenarios.length > 0 && plan.downScenario.trim() && plan.exitRule.trim() && stop !== null;

  return (
    <div>
      <Panel style={{ marginBottom: 12 }}>
        <Label>検討する銘柄</Label>
        <Select value={selId || ""} onChange={(e) => setSelId(e.target.value)}>
          {candidates.map((x) => <option key={x.id} value={x.id}>{x.name} {x.code && `(${x.code})`}</option>)}
        </Select>
      </Panel>

      {c && (
        <>
          <Panel style={{ marginBottom: 12 }}>
            <SecTitle>① シナリオ検討表 — 複数シナリオで年率リターンを試算</SecTitle>
            <div style={{ fontSize: 11.5, color: C.muted, marginBottom: 10 }}>
              現在株価 <span style={{ fontFamily: fontNum, color: C.text }}>¥{c.price || "—"}</span> ・
              T株価 = T-EPS × T-PER ・ 年利 = (T株価÷現在値)^(1/年数) − 1
            </div>
            {scenarios.map((sc, i) => (
              <ScenarioRow key={i} sc={sc} price={c.price}
                onChange={(v) => setPlan({ ...plan, scenarios: scenarios.map((x, j) => (j === i ? v : x)) })}
                onRemove={() => setPlan({ ...plan, scenarios: scenarios.filter((_, j) => j !== i) })}
              />
            ))}
            <button onClick={() => setPlan({ ...plan, scenarios: [...scenarios, { ...EMPTY_SCENARIO }] })}
              style={{ background: C.panelLight, color: C.text, border: `1px dashed ${C.muted}`, borderRadius: 6, padding: "9px 16px", fontSize: 12.5, cursor: "pointer", width: "100%" }}>
              ＋ シナリオを追加 (強気・標準・弱気の3本を推奨)
            </button>
            {scenarios.length > 0 && (
              <div style={{ marginTop: 12, fontSize: 12, color: C.muted }}>
                {okScenarios.length > 0 ? (
                  <span>採用 (購入是非◯の最も保守的なシナリオ): <span style={{ color: C.text, fontWeight: 700 }}>{best.s.name || "無名シナリオ"}</span> → 目標株価 <span style={{ fontFamily: fontNum, color: C.gold }}>{yen(targetPrice)}</span> / 年利 <span style={{ fontFamily: fontNum, color: C.up }}>{pct(best.r.cagrT)}</span> <span style={{ color: CONF_COLOR[best.s.confidence] }}>[自信度{best.s.confidence}]</span></span>
                ) : (
                  <span>購入是非「◯」のシナリオがまだありません。納得できるシナリオに◯を付けると判断に進めます。</span>
                )}
              </div>
            )}
          </Panel>

          <Panel style={{ marginBottom: 12 }}>
            <SecTitle>② 下落シナリオの言語化 + 損切りライン (記入しないと登録できません)</SecTitle>
            <div style={grid(140)}>
              <div><Label>損切りライン (円)</Label><Input numeric value={plan.stopPrice} onChange={setP("stopPrice")} placeholder={stop5 ? `${Math.round(stop5)}` : ""} /></div>
              <Metric label="参考: −5%ライン" value={stop5 !== null ? yen(stop5) : "—"} />
              <Metric label="参考: −10%ライン" value={stop10 !== null ? yen(stop10) : "—"} />
              <Metric label="リスクリワード比" value={rr !== null ? `1 : ${rr.toFixed(2)}` : "—"} color={rr >= 2 ? C.up : C.text} />
            </div>
            {rr !== null && rr < 2 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>⚠ R/Rが1:2未満。損切りラインか採用シナリオを見直す余地があります。</div>}
            <div style={{ marginTop: 12 }}>
              <Label>予想外に下落するとしたら、いつ・どこまでを想定するか</Label>
              <TextArea value={plan.downScenario} onChange={setP("downScenario")} rows={2} />
            </div>
            <div style={{ marginTop: 10 }}>
              <Label>下落した場合、何を見て継続/売却を判断するか (撤退基準)</Label>
              <TextArea value={plan.exitRule} onChange={setP("exitRule")} rows={2} />
            </div>
          </Panel>

          <Panel style={{ marginBottom: 12 }}>
            <SecTitle>③ ポジションサイジング (2%ルール × ケリー基準)</SecTitle>
            <div style={{ ...grid(140), marginBottom: 12 }}>
              <Metric label={`許容リスク (資産の${settings.riskPct}%)`} value={sizing ? yen(sizing.riskAmount) : "—"} />
              <Metric label="推奨株数 (単元100株)" value={sizing ? `${sizing.shares.toLocaleString()}株` : "—"} color={C.gold} />
              <Metric label="必要資金" value={sizing ? yen(sizing.cost) : "—"} />
              <Metric label="資産に占める比率" value={sizing ? `${sizing.capitalPct.toFixed(1)}%` : "—"} color={sizing && sizing.capitalPct > 25 ? C.up : C.text} />
            </div>
            <div style={grid(140)}>
              <div><Label>想定勝率 (%)</Label><Input numeric value={plan.winRate} onChange={setP("winRate")} /></div>
              <Metric label="ケリー基準 (理論最適)" value={kelly ? `${(kelly.full * 100).toFixed(1)}%` : "—"} />
              <Metric label="ハーフケリー (実用推奨)" value={kelly ? `${(kelly.half * 100).toFixed(1)}%` : "—"} color={C.blue} />
            </div>
            {kelly && kelly.full <= 0 && <div style={{ fontSize: 11.5, color: C.up, marginTop: 8 }}>⚠ ケリー値がマイナス = この勝率・R/Rでは期待値が負。見送りを検討。</div>}
            {sizing && sizing.capitalPct > 25 && <div style={{ fontSize: 11.5, color: C.up, marginTop: 8 }}>⚠ 1銘柄で資産の25%超。分散投資の原則に反します。</div>}
          </Panel>

          <button disabled={!gateOK} onClick={() => gateOK && onExecute(c, plan, targetPrice, best)}
            style={{
              width: "100%", padding: 13, borderRadius: 8, border: "none", fontSize: 14, fontWeight: 700,
              cursor: gateOK ? "pointer" : "not-allowed",
              background: gateOK ? C.up : C.panelLight, color: gateOK ? "#fff" : C.muted,
            }}>
            {gateOK ? "投資判断を登録してポートフォリオへ" : "①で◯シナリオ、②で下落シナリオ・撤退基準・損切りラインを記入すると登録できます"}
          </button>
        </>
      )}
    </div>
  );
}

/* ---------- ポートフォリオ + アセットアロケーション ---------- */

const ASSET_TYPES = ["国内株式", "米国株式", "投資信託", "金ETF", "その他"];
const TYPE_COLOR = { 国内株式: C.up, 米国株式: C.blue, 投資信託: C.gold, 金ETF: "#C9B458", その他: C.purple };

function PositionCard({ p, onChange, onSell, onDelete }) {
  const set = (k) => (e) => onChange({ ...p, [k]: e.target.value });
  const entry = num(p.entryPrice), cur = num(p.currentPrice), sh = num(p.shares) || 0;
  const mv = cur !== null ? cur * sh : null;
  const pl = entry !== null && cur !== null ? (cur - entry) * sh : null;
  const plPct = entry && cur !== null ? (cur - entry) / entry : null;
  const stop5 = entry !== null ? entry * 0.95 : null;
  const stop10 = entry !== null ? entry * 0.90 : null;
  const sellT = num(p.sellTarget);
  const planPL = sellT !== null && entry !== null ? (sellT - entry) * sh : null;
  const hitStop5 = cur !== null && stop5 !== null && cur <= stop5;
  const hitStop10 = cur !== null && stop10 !== null && cur <= stop10;

  return (
    <Panel style={{ marginBottom: 10, borderColor: hitStop10 ? C.up : C.line }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 14, fontWeight: 700 }}>{p.name}</span>
          <span style={{ color: C.muted, fontFamily: fontNum, fontSize: 12 }}>{p.code}</span>
          <span style={{ fontSize: 10.5, color: TYPE_COLOR[p.assetType] || C.muted, border: `1px solid ${TYPE_COLOR[p.assetType] || C.line}`, borderRadius: 4, padding: "1px 6px" }}>{p.assetType}</span>
          {p.sizeClass && <span style={{ fontSize: 10.5, color: C.muted }}>{p.sizeClass}型</span>}
          {p.styleClass && <span style={{ fontSize: 10.5, color: p.styleClass === "グロース" ? C.up : C.blue }}>{p.styleClass}</span>}
        </div>
        {pl !== null && (
          <div style={{ fontFamily: fontNum, fontSize: 16, fontWeight: 700, color: pl >= 0 ? C.up : C.down }}>
            {pl >= 0 ? "+" : ""}{yen(pl)} ({pct(plPct)})
          </div>
        )}
      </div>

      <div style={{ ...grid(105), marginTop: 10 }}>
        <div><Label>株数/口数</Label><Input numeric value={p.shares} onChange={set("shares")} /></div>
        <div><Label>平均取得価額</Label><Input numeric value={p.entryPrice} onChange={set("entryPrice")} /></div>
        <div><Label>現在値</Label><Input numeric value={p.currentPrice} onChange={set("currentPrice")} /></div>
        <div><Label>売却予定株価</Label><Input numeric value={p.sellTarget} onChange={set("sellTarget")} /></div>
        <Metric label="時価評価額" value={mv !== null ? yen(mv) : "—"} />
        <Metric label="売却予定損益" value={planPL !== null ? yen(planPL) : "—"} color={planPL > 0 ? C.up : C.text} />
        <Metric label="損切りライン −5%" value={stop5 !== null ? yen(stop5) : "—"} color={hitStop5 ? C.up : C.text} />
        <Metric label="損切りライン −10%" value={stop10 !== null ? yen(stop10) : "—"} color={hitStop10 ? C.up : C.text} />
      </div>

      {hitStop10 ? <div style={{ fontSize: 12, color: C.up, marginTop: 10, fontWeight: 700 }}>⚠ −10%ライン到達。含み損は現実 — ルール通り売却を実行する局面です。</div>
        : hitStop5 ? <div style={{ fontSize: 12, color: C.gold, marginTop: 10 }}>⚠ −5%ライン到達。撤退基準を確認してください。</div> : null}

      {p.exitRule && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>撤退基準: {p.exitRule}</div>}
      {p.notionLink && <a href={p.notionLink} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, color: C.blue, display: "inline-block", marginTop: 4 }}>取得根拠 (Notion) ↗</a>}

      <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
        <Input numeric value={p.sellPriceInput || ""} onChange={set("sellPriceInput")} placeholder="売却株価" style={{ width: 110 }} />
        <button onClick={() => num(p.sellPriceInput) !== null && onSell(p, num(p.sellPriceInput))}
          style={{ background: C.down, color: "#fff", border: "none", borderRadius: 6, padding: "8px 16px", fontSize: 12.5, fontWeight: 700, cursor: "pointer" }}>
          売却を記録
        </button>
        <button onClick={onDelete} style={{ background: "transparent", color: C.muted, border: `1px solid ${C.line}`, borderRadius: 6, padding: "8px 12px", fontSize: 11.5, cursor: "pointer", marginLeft: "auto" }}>
          削除
        </button>
      </div>
    </Panel>
  );
}

function PortfolioTab({ positions, setPositions, closed, setClosed, settings, setSettings }) {
  const [showAdd, setShowAdd] = useState(false);
  const [nf, setNf] = useState({ name: "", code: "", assetType: "国内株式", sizeClass: "", styleClass: "", shares: "", entryPrice: "", sellTarget: "", notionLink: "" });

  const cap = num(settings.capital) || 0;
  const mvByType = {};
  let totalMV = 0;
  positions.forEach((p) => {
    const mv = (num(p.currentPrice) ?? num(p.entryPrice) ?? 0) * (num(p.shares) || 0);
    mvByType[p.assetType] = (mvByType[p.assetType] || 0) + mv;
    totalMV += mv;
  });
  const cash = Math.max(0, cap - totalMV);
  const totalAssets = totalMV + cash;
  const cashPct = totalAssets > 0 ? cash / totalAssets : 1;

  const realizedPL = closed.reduce((a, x) => a + (x.pl || 0), 0);

  const warnings = [];
  if (cap > 0 && cashPct < 0.2) warnings.push("現金比率が20%未満 — フルインベストメントは『大半の投資家が犯す間違い』第1条。");
  const typeCount = Object.keys(mvByType).filter((k) => mvByType[k] > 0).length;
  if (totalMV > 0 && typeCount <= 1) warnings.push("資産が1種別に集中。プロダクト分散(株・投信・金など)を検討。");

  const upd = (id, v) => setPositions(positions.map((p) => (p.id === id ? v : p)));
  const sell = (p, sellPrice) => {
    const entry = num(p.entryPrice) || 0, sh = num(p.shares) || 0;
    setClosed([{ id: Date.now().toString(), name: p.name, code: p.code, shares: sh, entryPrice: entry, sellPrice, pl: (sellPrice - entry) * sh, date: new Date().toISOString().slice(0, 10) }, ...closed]);
    setPositions(positions.filter((x) => x.id !== p.id));
  };

  const setNF = (k) => (e) => setNf((s) => ({ ...s, [k]: e.target.value }));

  return (
    <div>
      {/* 資産設定 + アセットアロケーション */}
      <Panel style={{ marginBottom: 12 }}>
        <SecTitle>アセットアロケーション</SecTitle>
        <div style={{ ...grid(150), marginBottom: 12 }}>
          <div><Label>運用資産総額 (現金含む・円)</Label><Input numeric value={settings.capital} onChange={(e) => setSettings({ ...settings, capital: e.target.value })} placeholder="6000000" /></div>
          <div><Label>1トレード許容リスク (%)</Label><Input numeric value={settings.riskPct} onChange={(e) => setSettings({ ...settings, riskPct: e.target.value })} /></div>
          <Metric label="最大損失ルール目安 (5%)" value={totalAssets > 0 ? yen(totalAssets * 0.05) : "—"} />
          <Metric label="最大損失ルール目安 (10%)" value={totalAssets > 0 ? yen(totalAssets * 0.10) : "—"} color={C.up} />
        </div>
        {totalAssets > 0 && (
          <div>
            {[["現金", cash, C.down], ...ASSET_TYPES.map((t) => [t, mvByType[t] || 0, TYPE_COLOR[t]])].filter(([, v]) => v > 0).map(([label, v, col]) => (
              <div key={label} style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 0" }}>
                <span style={{ fontSize: 12, width: 70, color: C.text }}>{label}</span>
                <Bar value={(v / totalAssets) * 100} color={col} />
                <span style={{ fontFamily: fontNum, fontSize: 12, width: 130, textAlign: "right", color: C.text }}>{yen(v)} <span style={{ color: C.muted }}>({((v / totalAssets) * 100).toFixed(1)}%)</span></span>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {warnings.map((w, i) => <Warn key={i}>{w}</Warn>)}

      {/* 保有ポジション */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "16px 0 10px" }}>
        <SecTitle color={C.text}>保有ポジション ({positions.length})</SecTitle>
        <button onClick={() => setShowAdd(!showAdd)}
          style={{ background: C.panelLight, color: C.text, border: `1px solid ${C.line}`, borderRadius: 6, padding: "7px 14px", fontSize: 12, cursor: "pointer" }}>
          {showAdd ? "閉じる" : "＋ 手動追加 (投信・金ETF等)"}
        </button>
      </div>

      {showAdd && (
        <Panel style={{ marginBottom: 12 }}>
          <div style={grid(130)}>
            <div><Label>名称 *</Label><Input value={nf.name} onChange={setNF("name")} /></div>
            <div><Label>コード</Label><Input value={nf.code} onChange={setNF("code")} /></div>
            <div><Label>種別</Label>
              <Select value={nf.assetType} onChange={setNF("assetType")}>
                {ASSET_TYPES.map((t) => <option key={t}>{t}</option>)}
              </Select>
            </div>
            <div><Label>大きさ</Label>
              <Select value={nf.sizeClass} onChange={setNF("sizeClass")}>
                <option value="">—</option><option>大</option><option>中</option><option>小</option>
              </Select>
            </div>
            <div><Label>区分</Label>
              <Select value={nf.styleClass} onChange={setNF("styleClass")}>
                <option value="">—</option><option>グロース</option><option>バリュー</option>
              </Select>
            </div>
            <div><Label>株数/口数</Label><Input numeric value={nf.shares} onChange={setNF("shares")} /></div>
            <div><Label>平均取得価額</Label><Input numeric value={nf.entryPrice} onChange={setNF("entryPrice")} /></div>
            <div><Label>売却予定株価</Label><Input numeric value={nf.sellTarget} onChange={setNF("sellTarget")} /></div>
          </div>
          <div style={{ marginTop: 10 }}><Label>取得根拠リンク (Notion)</Label><Input value={nf.notionLink} onChange={setNF("notionLink")} /></div>
          <button onClick={() => {
            if (!nf.name.trim()) return;
            setPositions([...positions, { ...nf, id: Date.now().toString(), currentPrice: nf.entryPrice }]);
            setNf({ name: "", code: "", assetType: "国内株式", sizeClass: "", styleClass: "", shares: "", entryPrice: "", sellTarget: "", notionLink: "" });
            setShowAdd(false);
          }}
            style={{ background: C.up, color: "#fff", border: "none", borderRadius: 6, padding: "9px 20px", fontSize: 13, fontWeight: 700, cursor: "pointer", marginTop: 12 }}>
            追加
          </button>
        </Panel>
      )}

      {positions.length === 0 ? (
        <Panel style={{ textAlign: "center", color: C.muted, padding: 28, fontSize: 13 }}>
          保有ポジションはありません。シナリオ検討から判断を登録するか、手動追加してください。
        </Panel>
      ) : positions.map((p) => (
        <PositionCard key={p.id} p={p}
          onChange={(v) => upd(p.id, v)}
          onSell={sell}
          onDelete={() => setPositions(positions.filter((x) => x.id !== p.id))}
        />
      ))}

      {/* 売却記録 */}
      {closed.length > 0 && (
        <Panel style={{ marginTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <SecTitle color={C.text}>売却記録</SecTitle>
            <div style={{ fontFamily: fontNum, fontSize: 14, fontWeight: 700, color: realizedPL >= 0 ? C.up : C.down }}>
              実現損益合計 {realizedPL >= 0 ? "+" : ""}{yen(realizedPL)}
            </div>
          </div>
          {closed.map((x) => (
            <div key={x.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "6px 0", borderBottom: `1px solid ${C.line}`, gap: 8, flexWrap: "wrap" }}>
              <span>{x.date} {x.name} <span style={{ color: C.muted, fontFamily: fontNum }}>{x.code}</span></span>
              <span style={{ fontFamily: fontNum, color: C.muted }}>{x.shares}株 {yen(x.entryPrice)}→{yen(x.sellPrice)}</span>
              <span style={{ fontFamily: fontNum, fontWeight: 700, color: x.pl >= 0 ? C.up : C.down }}>{x.pl >= 0 ? "+" : ""}{yen(x.pl)}</span>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}

/* ---------- ルールタブ ---------- */

const RULES = [
  ["資金管理", [
    "フルインベストメント禁止 — 現金比率を常に確保する",
    "プロダクト(株・投信・金など)・時期・時間の三方向に分散する",
    "最大損失ルール: 総資産の5%/10%を意識し、1トレードのリスクは2%以内",
    "信用取引で身の丈を超えない (現物中心)",
  ]],
  ["銘柄選定", [
    "下がった銘柄を『安い』と思わない — 新高値銘柄を買い、新安値銘柄を避ける",
    "上昇トレンドは継続しやすい (株価>移動平均線 & 線が上向き)",
    "テンバガー条件: 低位×小型×上場5年以内×創業者経営×高自己資本",
  ]],
  ["シナリオ検討", [
    "1銘柄に複数シナリオ(強気・標準・弱気)を立て、年率換算リターンで比較する",
    "T株価 = T-EPS × 想定PER。2T(翌期)まで二段階で見る",
    "自信度と購入是非を明示し、◯シナリオの中で最も保守的な数字を採用する",
    "PEG≤1で割安、≥2で割高",
  ]],
  ["保有・売却", [
    "含み益は『ないもの』、含み損は『現実』として扱う",
    "損切りライン(取得価額−5%/−10%)を取得時に決め、到達したら機械的に実行する",
    "含み損の大きい銘柄ほど売却対象、含み益銘柄は継続保有",
    "ナンピン買い禁止 — 買い増すなら含み益銘柄",
    "取得根拠(Notion分析リンク)を必ず残し、売却時に検証する",
  ]],
];

function RulesTab() {
  return (
    <div>
      {RULES.map(([t, items]) => (
        <Panel key={t} style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.gold, letterSpacing: "0.1em", marginBottom: 10 }}>{t}</div>
          {items.map((r, i) => (
            <div key={i} style={{ fontSize: 13, padding: "5px 0", borderBottom: i < items.length - 1 ? `1px solid ${C.line}` : "none", color: C.text }}>{r}</div>
          ))}
        </Panel>
      ))}
      <div style={{ fontSize: 11, color: C.muted, textAlign: "center", padding: "8px 0 20px" }}>
        本アプリは過去の学習ノートと検討表を整理した個人用の判断支援ツールであり、投資助言ではありません。最終判断はご自身で。
      </div>
    </div>
  );
}

/* ---------- メイン ---------- */

export default function App() {
  const [tab, setTab] = useState("screen");
  const [candidates, setCandidates] = useState([]);
  const [plans, setPlans] = useState({});
  const [positions, setPositions] = useState([]);
  const [closed, setClosed] = useState([]);
  const [settings, setSettings] = useState({ capital: "", riskPct: "2" });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    loadState().then((s) => {
      if (s) {
        setCandidates(s.candidates || []);
        setPlans(s.plans || {});
        setPositions((s.positions || []).map((p) => ({ assetType: "国内株式", ...p })));
        setClosed(s.closed || []);
        setSettings(s.settings || { capital: "", riskPct: "2" });
      }
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (loaded) saveState({ candidates, plans, positions, closed, settings });
  }, [candidates, plans, positions, closed, settings, loaded]);

  const executePlan = useCallback((c, plan, targetPrice, best) => {
    setPositions((ps) => [...ps, {
      id: Date.now().toString(), name: c.name, code: c.code,
      assetType: "国内株式",
      sizeClass: num(c.marketCap) !== null ? (num(c.marketCap) <= 300 ? "小" : num(c.marketCap) <= 3000 ? "中" : "大") : "",
      styleClass: "",
      shares: "", entryPrice: c.price, currentPrice: c.price,
      sellTarget: targetPrice !== null ? Math.round(targetPrice) : "",
      exitRule: `${plan.exitRule}${best?.s?.name ? ` / 採用シナリオ: ${best.s.name}` : ""}`,
      notionLink: c.notionLink || "",
    }]);
    setTab("portfolio");
  }, []);

  const tabs = [
    ["screen", "スクリーニング"],
    ["decision", "シナリオ検討"],
    ["portfolio", "ポートフォリオ"],
    ["rules", "投資ルール"],
  ];

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: fontBody, padding: "0 0 40px" }}>
      <div style={{ maxWidth: 860, margin: "0 auto", padding: "20px 14px 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 4 }}>
          <Hanko grade="判" size={44} />
          <div>
            <div style={{ fontSize: 19, fontWeight: 800, letterSpacing: "0.04em" }}>テンバガー投資判断システム</div>
            <div style={{ fontSize: 11, color: C.muted, letterSpacing: "0.06em" }}>スクリーニング × シナリオ年利試算 × 資金管理 — 投資カレンダー / 銘柄検討表 / 保有銘柄管理を統合</div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 4, margin: "16px 0", borderBottom: `1px solid ${C.line}`, overflowX: "auto" }}>
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)}
              style={{
                background: "transparent", border: "none", cursor: "pointer", whiteSpace: "nowrap",
                padding: "9px 14px", fontSize: 13, fontWeight: tab === k ? 700 : 400,
                color: tab === k ? C.text : C.muted, fontFamily: fontBody,
                borderBottom: tab === k ? `2px solid ${C.up}` : "2px solid transparent",
              }}>
              {label}
            </button>
          ))}
        </div>

        {!loaded ? (
          <div style={{ textAlign: "center", color: C.muted, padding: 40, fontSize: 13 }}>読み込み中…</div>
        ) : tab === "screen" ? (
          <ScreeningTab candidates={candidates} setCandidates={setCandidates} onAnalyze={() => setTab("decision")} />
        ) : tab === "decision" ? (
          <DecisionTab candidates={candidates} plans={plans} setPlans={setPlans} settings={settings} onExecute={executePlan} />
        ) : tab === "portfolio" ? (
          <PortfolioTab positions={positions} setPositions={setPositions} closed={closed} setClosed={setClosed} settings={settings} setSettings={setSettings} />
        ) : (
          <RulesTab />
        )}
      </div>
    </div>
  );
}
