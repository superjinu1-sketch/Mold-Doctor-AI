'use client';

// 결과 화면 1층: 조건표 시트(2026-11-30 결과 화면 시각화). 글 대신 눈금자·공정 사이클·램프·세그먼트 막대로
// 보여 준다. 데이터는 AI가 이미 돌려주는 필드만 쓴다(지시문·KB 변경 없음). 숫자를 못 읽는 항목은 글 카드로 둔다.

import { useState, useContext, createContext, type ReactNode, type Ref } from 'react';
import { useLocale } from '@/contexts/LocaleContext';
import { buildGauge, gaugePos, fmtNum, causeLevel, shortCause, type Gauge } from '@/lib/resultVisual';

export interface SheetRec {
  priority?: number;
  parameter: string;
  current: string;
  recommended: string;
  reason?: string;
  expected_result?: string;
  risk?: string;
  interaction_note?: string;
  direction?: 'up' | 'down' | 'same';
}
export interface SheetCause {
  rank: number;
  category: string;
  probability: number;
  description: string;
  verification?: string;
  elimination?: string;
}
type PwStatus = 'ok' | 'warning' | 'critical';
type PwItem = { status: PwStatus; note: string } | undefined;

// PDF 캡처 때 접힌 칸을 펼치려고 부모(DiagnosisResultPanel)의 컨텍스트 값을 prop으로 받는다.
const ForceOpen = createContext(false);

const STAGES = ['material', 'filling', 'packing', 'cooling', 'ejection'] as const;
const STAGE_LAMPS: Record<(typeof STAGES)[number], string[]> = {
  material: ['drying'],
  filling: ['melt_temp', 'injection_speed'],
  packing: ['pack_pressure'],
  cooling: ['mold_temp'],
  ejection: [],
};

const HATCH = 'repeating-linear-gradient(-45deg, var(--warn) 0 4px, var(--warn-bg) 4px 8px)';
// PDF(html2canvas)는 repeating-linear-gradient를 그리지 못해 빈칸이 된다 → 저장 중에는 단색으로.
function useHatch() {
  return useContext(ForceOpen) ? 'var(--warn-border)' : HATCH;
}

function SecHead({ no, title, right }: { no: string; title: string; right?: string }) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <span className="font-mono text-[length:var(--text-label)] font-bold text-on-brand bg-ink px-1.5 rounded-[2px] leading-5">{no}</span>
      <span className="text-[length:var(--text-label)] font-extrabold text-ink tracking-wide">{title}</span>
      {right && <span className="ml-auto text-[length:var(--text-label)] text-faint font-semibold">{right}</span>}
    </div>
  );
}

function edgeShift(pos: number) {
  return pos < 4 ? 'translate-x-0' : pos > 96 ? '-translate-x-full' : '-translate-x-1/2';
}

function Ruler({ g }: { g: Gauge }) {
  const { t } = useLocale();
  const hatch = useHatch();
  const pFrom = gaugePos(g, g.from);
  const pTLo = gaugePos(g, g.targetLo);
  const pTHi = gaugePos(g, g.targetHi);
  const pTMid = (pTLo + pTHi) / 2;
  const pC = g.caution ? (gaugePos(g, g.caution.lo) + gaugePos(g, g.caution.hi)) / 2 : null;
  // 라벨 겹침 판정: 글자 수로 폭을 어림한다(눈금 폭 약 260px 기준, 한글 13px·영문 7.5px).
  const w = (s: string) => ([...s].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 13 : 7.5), 0) / 260) * 100;
  const far = (pa: number, a: string, pb: number, b: string) => Math.abs(pa - pb) >= (w(a) + w(b)) / 2 + 2;
  const lNow = t('sheet.current'), lTarget = t('sheet.target'), lCaution = t('sheet.caution');
  const showTarget = far(pTMid, lTarget, pFrom, lNow);
  const showCaution = pC !== null && far(pC, lCaution, pFrom, lNow) && (!showTarget || far(pC, lCaution, pTMid, lTarget));
  return (
    <div className="relative h-[64px] mt-1.5 mx-1" aria-hidden="true">
      <div className="absolute inset-x-0 top-[26px] h-3 bg-surface-sunken border border-border-strong" />
      <div className="absolute top-[26px] h-3 bg-ok" style={{ left: `${pTLo}%`, width: `${Math.max(pTHi - pTLo, 1.5)}%` }} />
      {g.caution && (
        <div className="absolute top-[26px] h-3 border border-warn" style={{ left: `${gaugePos(g, g.caution.lo)}%`, width: `${gaugePos(g, g.caution.hi) - gaugePos(g, g.caution.lo)}%`, background: hatch }} />
      )}
      {g.ticks.map((v) => (
        <div key={v} className="absolute top-[38px] w-px h-1.5 bg-border-strong" style={{ left: `${gaugePos(g, v)}%` }} />
      ))}
      {g.labels.map((l) => {
        const p = gaugePos(g, l.v);
        return (
          <span key={`${l.kind}-${l.v}`} className={`absolute top-[45px] whitespace-nowrap font-mono text-[length:var(--text-label)] tabular-nums ${l.kind === 'from' ? 'text-ink font-bold' : 'text-faint'} ${edgeShift(p)}`} style={{ left: `${p}%` }}>
            {fmtNum(l.v)}
          </span>
        );
      })}
      <div className={`absolute top-0 flex flex-col items-center whitespace-nowrap ${edgeShift(pFrom)}`} style={{ left: `${pFrom}%` }}>
        <span className="text-[length:var(--text-label)] font-extrabold text-muted leading-4">{lNow}</span>
        <span className="block w-0 h-0 border-x-[7px] border-x-transparent border-t-[9px] border-t-ink mt-px" />
      </div>
      {showTarget && (
        <span className={`absolute top-[4px] text-[length:var(--text-label)] font-extrabold text-ok leading-4 whitespace-nowrap ${edgeShift(pTMid)}`} style={{ left: `${pTMid}%` }}>{lTarget}</span>
      )}
      {showCaution && pC !== null && (
        <span className={`absolute top-[4px] text-[length:var(--text-label)] font-extrabold text-warn leading-4 whitespace-nowrap ${edgeShift(pC)}`} style={{ left: `${pC}%` }}>{lCaution}</span>
      )}
    </div>
  );
}

function HazardNote({ children }: { children: ReactNode }) {
  const hatch = useHatch();
  return (
    <p className="flex items-start gap-1.5 text-[length:var(--text-body)] font-bold text-warn">
      <span className="shrink-0 w-3.5 h-3.5 mt-[5px] border border-warn" style={{ background: hatch }} aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function ActionRow({ rec, index }: { rec: SheetRec; index: number }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const forceOpen = useContext(ForceOpen);
  const g = buildGauge(rec.current, rec.recommended, rec.risk, rec.direction);
  const isCheck = !g && (rec.direction === 'same' || rec.current === rec.recommended);
  const range = (lo: number, hi: number) => (lo === hi ? fmtNum(lo) : `${fmtNum(lo)}~${fmtNum(hi)}`);
  const details = [
    rec.reason && { k: 'reason', v: rec.reason, pre: '' },
    rec.expected_result && { k: 'exp', v: rec.expected_result, pre: t('rec.expected_prefix') },
    rec.interaction_note && { k: 'chk', v: rec.interaction_note, pre: t('rec.check_prefix') },
    // 눈금자 밑에 주의 문구를 이미 보였으면 다시 쓰지 않는다
    rec.risk && !(g && !g.caution) && { k: 'risk', v: rec.risk, pre: t('rec.risk_prefix') },
  ].filter(Boolean) as { k: string; v: string; pre: string }[];

  return (
    <div className="grid grid-cols-[40px_1fr] gap-3 py-3.5 border-t border-border first:border-t-0 first:pt-0.5">
      <div className={`w-10 h-10 rounded-[4px] flex items-center justify-center font-mono font-extrabold text-xl text-on-brand ${index === 0 ? 'bg-ink' : 'bg-brand'}`}>{index + 1}</div>
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <span className="text-[length:var(--text-subhead)] font-extrabold text-ink leading-snug pt-2 min-w-0 break-words">{rec.parameter}</span>
          {details.length > 0 && (
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="shrink-0 min-h-[var(--touch-min)] min-w-[var(--touch-min)] px-2.5 rounded-[4px] border border-border-strong bg-surface text-[length:var(--text-body)] font-bold text-brand-ink"
            >
              {t('sheet.why')}
            </button>
          )}
        </div>

        {g ? (
          <>
            <div className="flex items-baseline flex-wrap gap-x-2 font-mono tabular-nums mt-1">
              <span className="text-xl font-bold text-faint">{fmtNum(g.from)}</span>
              <span className="text-lg font-black text-brand">→</span>
              <span className="text-[30px] leading-tight font-extrabold text-ink tracking-tight">{range(g.targetLo, g.targetHi)}</span>
              {g.unit && <span className="text-[length:var(--text-body)] font-bold text-muted">{g.unit}</span>}
            </div>
            <Ruler g={g} />
            {g.caution ? (
              <HazardNote>
                {t('sheet.caution_zone')
                  .replace('{range}', `${range(g.caution.lo, g.caution.hi)}${g.unit ? ` ${g.unit}` : ''}`)
                  .replace('{rec}', range(g.recLo, g.recHi))}
              </HazardNote>
            ) : rec.risk ? (
              <HazardNote>{rec.risk}</HazardNote>
            ) : null}
          </>
        ) : (
          <div className="mt-1 space-y-0.5">
            <p className="text-[length:var(--text-body)] font-bold text-ink break-words">{rec.recommended}</p>
            {!isCheck && rec.current && rec.current !== '-' && (
              <p className="text-[length:var(--text-body)] text-muted break-words">{t('sheet.current')}: {rec.current}</p>
            )}
          </div>
        )}

        {(open || forceOpen) && details.length > 0 && (
          <div className="mt-2 space-y-1.5 bg-surface-sunken border-l-[3px] border-brand px-3 py-2">
            {details.map((d) => (
              <p key={d.k} className="text-[length:var(--text-body)] text-muted max-w-[68ch]">
                {d.pre && <span className="font-bold text-ink">{d.pre}</span>}{d.v}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function catKey(category: string): 'material' | 'machine' | 'mold' | 'method' | null {
  const c = (category || '').toLowerCase();
  if (/material|재료|원료|수지/.test(c)) return 'material';
  if (/machine|설비|기계|사출기/.test(c)) return 'machine';
  if (/mold|mould|금형/.test(c)) return 'mold';
  if (/method|방법|조건|공정|process/.test(c)) return 'method';
  return null;
}

function CauseRow({ cause }: { cause: SheetCause }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const forceOpen = useContext(ForceOpen);
  const lv = causeLevel(cause.probability);
  const filled = lv === 'high' ? 4 : lv === 'mid' ? 2 : 1;
  const ck = catKey(cause.category);
  const check = cause.verification || cause.elimination;
  return (
    <div className="py-3 border-t border-border first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2.5">
        <span className="shrink-0 min-w-[26px] h-[26px] px-1 flex items-center justify-center border-[1.5px] border-ink rounded-[3px] font-mono text-[length:var(--text-label)] font-extrabold text-ink">
          {ck ? t(`sheet.cat_${ck}`) : '·'}
        </span>
        <span className="flex-1 min-w-0 text-[length:var(--text-body)] font-extrabold text-ink leading-snug break-words">{shortCause(cause.description)}</span>
        <span className="shrink-0 flex gap-[3px]" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className={`w-3 h-[18px] border ${i < filled ? 'bg-ink border-ink' : 'bg-surface-sunken border-border-strong'}`} />
          ))}
        </span>
        <span className="shrink-0 min-w-[2.75rem] whitespace-nowrap text-right text-[length:var(--text-label)] font-extrabold text-ink">{t(`sheet.lv_${lv}`)}</span>
      </div>
      {check && (
        <>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="ml-9 min-h-[var(--touch-min)] text-[length:var(--text-body)] font-bold text-brand-ink"
          >
            {t('sheet.how')} {open ? '▴' : '›'}
          </button>
          {(open || forceOpen) && (
            <p className="ml-9 mt-0.5 bg-surface-sunken border-l-[3px] border-brand px-3 py-2 text-[length:var(--text-body)] text-muted max-w-[68ch]">{check}</p>
          )}
        </>
      )}
    </div>
  );
}

export default function ResultSheet({
  defectMain, defectSub, severity, round, tier, resinType, summary, defectPhase,
  processWindow, pwLabels, causes, actions, onRecord, forceOpen = false, sheetRef,
}: {
  defectMain: string;
  defectSub: string | null;
  severity: string;
  round: number;
  tier?: string;
  resinType?: string;
  summary: string;
  defectPhase?: string;
  processWindow: Record<string, PwItem>;
  pwLabels: Record<string, string>;
  causes: SheetCause[];
  actions: SheetRec[];
  onRecord?: (status: 'solved' | 'partial' | 'unsolved') => void;
  forceOpen?: boolean;
  /** 이미지 공유 캡처 대상(시트 전체). 04 결과 기록은 data-share-skip으로 빠진다. */
  sheetRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useLocale();
  const sortedCauses = [...causes].sort((a, b) => a.rank - b.rank).slice(0, 4);
  const headline = shortCause(sortedCauses[0]?.description) || summary;
  const sev = severity === 'high' ? { k: 'result.severity_high', cls: 'border-danger text-danger bg-[var(--danger-bg)]' }
    : severity === 'low' ? { k: 'result.severity_low', cls: 'border-brand-ink text-brand-ink bg-brand-tint' }
    : { k: 'result.severity_medium', cls: 'border-warn text-warn bg-[var(--warn-bg)]' };

  const phase = STAGES.includes(defectPhase as (typeof STAGES)[number]) ? defectPhase : null;
  const pwKeys = Object.keys(processWindow).filter((k) => processWindow[k]);
  const flagged = pwKeys.filter((k) => processWindow[k]?.status !== 'ok');
  const showCycle = !!phase || pwKeys.length > 0;
  const lampCls = (s?: PwStatus) => (s === 'critical' ? 'bg-danger border-[var(--danger-border)]' : s === 'warning' ? 'bg-warn border-[var(--warn-border)]' : 'bg-ok border-[var(--ok-border)]');
  const meta = [resinType, t('sheet.round').replace('{n}', String(round)), tier === 'complex' ? t('sheet.complex') : null].filter(Boolean) as string[];
  let sec = 0;
  const no = () => String(++sec).padStart(2, '0');

  return (
    <ForceOpen.Provider value={forceOpen}>
    <div ref={sheetRef} className="bg-surface border border-border-strong rounded-[6px] overflow-hidden">
      {/* 판정 */}
      <div data-pdf-block className="p-3.5 pb-4">
        {meta.length > 0 && (
          <div className="flex font-mono text-[length:var(--text-label)] text-faint border-b border-dashed border-border-strong pb-2 mb-2.5">
            {meta.map((m, i) => (
              <span key={i} className={`min-w-0 truncate ${i > 0 ? 'border-l border-border pl-2 ml-2' : ''}`}>{m}</span>
            ))}
          </div>
        )}
        <div className="flex items-start gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[length:var(--text-body)] font-bold text-muted">
              {defectMain}{defectSub && <span className="font-medium text-faint ml-1.5">{defectSub}</span>}
            </div>
            {sortedCauses[0] && <div className="text-[length:var(--text-label)] font-bold text-faint mt-1">{t('sheet.top_label')}</div>}
            <h2 className="text-[length:var(--text-h2)] leading-tight font-black text-ink mt-0.5 break-words">
              <span className="border-b-4 border-[var(--warn-border)]">{headline}</span>
            </h2>
          </div>
          <span className={`shrink-0 border-2 rounded-[3px] px-2 py-0.5 text-[length:var(--text-label)] font-black ${sev.cls}`}>{t(sev.k)}</span>
        </div>
        {summary && summary !== headline && <p className="mt-2 text-[length:var(--text-body)] text-muted max-w-[68ch]">{summary}</p>}
        <p className="mt-1.5 text-[length:var(--text-label)] text-faint font-semibold">{t('sheet.basis')}</p>
      </div>

      {/* 01 지금 할 일 */}
      {actions.length > 0 && (
        <div data-pdf-block className="border-t border-border-strong p-3.5 pb-4">
          <SecHead no={no()} title={t('sheet.s1')} right={actions.length > 1 ? t('sheet.s1_r') : undefined} />
          {actions.map((rec, i) => <ActionRow key={i} rec={rec} index={i} />)}
          {actions.length > 1 && (
            <p className="mt-1 bg-surface-sunken border-l-[3px] border-ink px-2.5 py-2 text-[length:var(--text-body)] text-muted">{t('conclusion.one_at_a_time')}</p>
          )}
        </div>
      )}

      {/* 02 공정 위치 + 셋팅 램프 */}
      {showCycle && (
        <div data-pdf-block className="border-t border-border-strong p-3.5 pb-4">
          <SecHead no={no()} title={t('sheet.s2')} right={pwKeys.length > 0 ? t('sheet.s2_r') : undefined} />
          <div className="grid grid-cols-5 border border-border-strong">
            {STAGES.map((st) => {
              const on = st === phase;
              const lamps = STAGE_LAMPS[st].filter((k) => processWindow[k]);
              return (
                <div key={st} className={`min-h-[88px] border-l border-border-strong first:border-l-0 ${on ? 'bg-[var(--warn-bg)] outline outline-[3px] -outline-offset-[3px] outline-warn' : ''}`}>
                  <div className={`text-center text-[length:var(--text-label)] font-extrabold py-1.5 border-b border-border-strong ${on ? 'bg-warn text-on-brand' : 'bg-surface-sunken text-muted'}`}>{t(`sheet.stage_${st}`)}</div>
                  <div className="flex flex-col gap-1.5 px-1 py-2">
                    {lamps.map((k) => {
                      const s = processWindow[k]?.status;
                      return (
                        <span key={k} className={`flex items-start gap-[3px] text-[length:var(--text-label)] font-bold leading-tight ${s === 'critical' ? 'text-danger' : s === 'warning' ? 'text-warn' : 'text-muted'}`}>
                          <span className={`shrink-0 w-2.5 h-2.5 mt-[3px] rounded-full border-2 ${lampCls(s)}`} aria-hidden="true" />
                          <span className="min-w-0 break-keep [overflow-wrap:normal]">{t(`sheet.lamp_${k}`)}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {pwKeys.length > 0 && (
            <div className="mt-2.5 space-y-1">
              {flagged.length === 0 ? (
                <p className="text-[length:var(--text-body)] text-muted">{t('sheet.all_ok')}</p>
              ) : (
                flagged.map((k) => {
                  const it = processWindow[k];
                  return (
                    <p key={k} className="flex items-start gap-1.5 text-[length:var(--text-body)] text-muted">
                      <span className={`shrink-0 w-3 h-3 mt-[6px] rounded-full border-2 ${lampCls(it?.status)}`} aria-hidden="true" />
                      <span className="min-w-0"><b className="text-ink">{pwLabels[k] || k}</b>{it?.note ? ` · ${it.note}` : ` · ${t(it?.status === 'critical' ? 'sheet.lamp_bad' : 'sheet.lamp_warn')}`}</span>
                    </p>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* 03 원인 후보 */}
      {sortedCauses.length > 0 && (
        <div data-pdf-block className="border-t border-border-strong p-3.5 pb-3">
          <SecHead no={no()} title={t('sheet.s3')} right={t('sheet.s3_r')} />
          {sortedCauses.map((c) => <CauseRow key={c.rank} cause={c} />)}
        </div>
      )}

      {/* 04 결과 기록 — 기존 기록 폼을 해당 상태로 연다 */}
      {onRecord && (
        <div id="sheet-record" data-share-skip className="border-t border-border-strong p-3.5 pb-4 scroll-mt-20">
          <SecHead no={no()} title={t('sheet.s4')} />
          <p className="text-[length:var(--text-subhead)] font-extrabold text-ink mb-3">{t('sheet.s4_q')}</p>
          <div className="grid grid-cols-3 border-2 border-ink rounded-[4px] overflow-hidden">
            {([
              ['solved', '▲', 'text-ok'],
              ['partial', '△', 'text-muted'],
              ['unsolved', '=', 'text-danger'],
            ] as const).map(([s, mark, cls], i) => (
              <button
                key={s}
                type="button"
                onClick={() => onRecord(s)}
                className={`min-h-[68px] px-1 flex flex-col items-center justify-center gap-0.5 bg-surface font-extrabold text-[length:var(--text-body)] ${cls} ${i > 0 ? 'border-l-2 border-ink' : ''} active:bg-surface-sunken`}
              >
                <span className="font-mono text-xl leading-none" aria-hidden="true">{mark}</span>
                {t(`history.${s}`)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
    </ForceOpen.Provider>
  );
}
