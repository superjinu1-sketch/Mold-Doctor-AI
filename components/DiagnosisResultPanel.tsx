'use client';

import { useState, useRef, useEffect, createContext, useContext, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale } from '@/contexts/LocaleContext';
import { authHeaders } from '@/lib/supabase/authHeader';
import { downscaleImageClient } from '@/lib/clientDownscale';
import { apiFetch } from '@/lib/apiBase';
import { IconMessage, IconCamera, IconCheckSquare, IconNote, IconClipboard } from '@/components/icons';
import { useAuth } from '@/contexts/AuthContext';
import SaveAsWorkStandardModal from '@/components/SaveAsWorkStandardModal';
import ResultSheet from '@/components/ResultSheet';
import { canSaveAsWorkStandard } from '@/lib/diagnoseToLedger';
import { canShareImage, shareElementAsImage } from '@/lib/shareImage';
import { isNativeApp } from '@/lib/platform';
import { remindersSupported, scheduleOutcomeReminder, cancelOutcomeReminder, pendingReminderAt } from '@/lib/outcomeReminder';
import { TEMP_FIELDS, MOLD_TEMP_FIELDS, MACHINE_PARAM_FIELDS, ADV_FIELD_GROUPS, type SettingField } from '@/lib/machineSettingsFields';

// 조치 후 조건 확인 폼이 다루는 세팅 항목(조치 전 입력 폼과 같은 키·같은 라벨).
const AFTER_FIELDS: SettingField[] = [...TEMP_FIELDS, ...MOLD_TEMP_FIELDS, ...MACHINE_PARAM_FIELDS, ...ADV_FIELD_GROUPS.flatMap(g => g.fields)];

interface DiagnosisResult {
  defect_type: { ko: string; en: string };
  defect_phase?: 'filling' | 'packing' | 'cooling' | 'ejection' | 'material';
  severity: 'high' | 'medium' | 'low';
  tier?: 'simple' | 'complex';
  summary: string;
  process_window_check?: {
    melt_temp?: { status: 'ok' | 'warning' | 'critical'; note: string };
    mold_temp?: { status: 'ok' | 'warning' | 'critical'; note: string };
    injection_speed?: { status: 'ok' | 'warning' | 'critical'; note: string };
    pack_pressure?: { status: 'ok' | 'warning' | 'critical'; note: string };
    drying?: { status: 'ok' | 'warning' | 'critical'; note: string };
  };
  causes: {
    rank: number;
    category: string;
    probability: number;
    description: string;
    detail?: string;
    scientific_reasoning?: string;
    evidence?: string;
    elimination?: string;
    verification?: string;
  }[];
  recommendations: {
    priority?: number;
    parameter: string;
    current: string;
    recommended: string;
    reason: string;
    expected_result?: string;
    risk?: string;
    interaction_note?: string;
    direction?: 'up' | 'down' | 'same';
    urgency?: 'now' | 'next_shot' | 'root';
  }[];
  avoid?: string[];
  checklist: string[] | { before_changes: string[]; after_changes: string[]; escalation: string[] };
  top5_actions?: { step: number; action: string; why: string }[];
  resin_specific_notes: string;
  drying_assessment?: string;
  additional_advice?: string;
  mold_analysis?: {
    gate_assessment: string;
    cooling_assessment: string;
    design_risk_factors: string[];
    recommendations: string[];
  };
  raw_response?: string;
  is_demo?: boolean;
  _debug?: {
    model: string;
    input_tokens: number;
    output_tokens: number;
    cache_read: number;
  };
}

function DirectionArrow({ direction }: { direction?: string }) {
  // 방향 화살표는 위험 신호가 아니므로 심각도 색(빨강)을 쓰지 않는다.
  if (direction === 'up') return <span className="text-brand-ink font-bold">↑</span>;
  if (direction === 'down') return <span className="text-brand-ink font-bold">↓</span>;
  return <span className="text-ok font-bold">✓</span>;
}

// PDF 저장 시 모든 섹션을 강제 펼침(캡처 시점에만). 사용자 펼침 상태(각 useState)는 캡처 후 그대로 복원.
const PdfExportContext = createContext(false);

// 상세 섹션 접이식 카드 (표현 전용, 기본 접힘). 결론 우선 — 상세는 펼쳐서 확인.
function Collapsible({ title, children, defaultOpen = false, accent = false, pdfBlock = false }: { title: string; children: ReactNode; defaultOpen?: boolean; accent?: boolean; pdfBlock?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const forceOpen = useContext(PdfExportContext);
  const isOpen = open || forceOpen;
  return (
    <div {...(pdfBlock ? { 'data-pdf-block': '' } : {})} className={`bg-surface rounded-[var(--radius-card-lg)] border overflow-hidden ${accent ? 'border-[var(--brand-border)]' : 'border-border'}`}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 sm:px-6 py-4 min-h-[var(--touch-min)] text-left hover:bg-surface-sunken transition-colors"
      >
        <span className="text-lg font-bold text-ink">{title}</span>
        <span className="text-faint shrink-0 text-base">{open ? '▲' : '▼'}</span>
      </button>
      {isOpen && <div className="px-4 sm:px-6 pb-5 pt-1">{children}</div>}
    </div>
  );
}

type CauseItem = DiagnosisResult['causes'][number];

// urgency 태그 칩 (now=brand / next_shot=중립 / root=warn). 누락 시 미표시(가드).
function UrgencyChip({ urgency, t }: { urgency?: string; t: (k: string) => string }) {
  if (!urgency) return null;
  const map: Record<string, { label: string; cls: string }> = {
    now:       { label: t('urgency.now'),       cls: 'bg-brand-tint text-brand-ink' },
    next_shot: { label: t('urgency.next_shot'), cls: 'bg-surface-sunken text-muted' },
    root:      { label: t('urgency.root'),      cls: 'bg-[var(--warn-bg)] text-warn' },
  };
  const u = map[urgency];
  if (!u) return null;
  return <span className={`shrink-0 text-[length:var(--text-label)] font-bold px-2 py-0.5 rounded-full ${u.cls}`}>{u.label}</span>;
}

function CauseCard({ cause, defaultOpen = false }: { cause: CauseItem; defaultOpen?: boolean }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(defaultOpen);
  const forceOpen = useContext(PdfExportContext);
  const isOpen = open || forceOpen;

  const rank = cause.rank;
  // 원인 순위는 위험도가 아니라 가능성 순서다. 빨강·주황(심각도 색)을 쓰면 초보가 겁먹고 의미도 뒤섞여서
  // (재평가 박 사원, 규율 5 의미 역전 금지) 브랜드 색 농도로만 순위를 구분한다.
  const accent =
    rank === 1
      ? { num: 'bg-brand text-on-brand', pct: 'text-brand-ink', bar: 'bg-brand', edge: 'border-l-4 border-[var(--brand)]' }
      : rank === 2
      ? { num: 'bg-brand-tint text-brand-ink', pct: 'text-brand-ink', bar: 'bg-[var(--brand-border)]', edge: 'border-l-4 border-[var(--brand-border)]' }
      : { num: 'bg-[var(--border-strong)] text-ink', pct: 'text-muted', bar: 'bg-[var(--border-strong)]', edge: 'border-l-4 border-border' };

  const why = cause.scientific_reasoning || cause.detail;
  // 1순위 카드는 확인법 한 줄(verification, 없으면 elimination)을 항상 보여 준다. 펼친 상세에서 같은 문단을
  // 다시 찍지 않도록 그 항목은 뺀다(2026-11-30 실사용 점검: "Quick check"와 "Field Verification"이 같은 글).
  const tellKey = rank === 1 ? (cause.verification ? 'verification' : cause.elimination ? 'elimination' : null) : null;
  const detail = [
    { key: 'evidence', label: t('result.cause_evidence'), value: cause.evidence },
    { key: 'elimination', label: t('result.cause_elimination'), value: cause.elimination },
    { key: 'verification', label: t('result.cause_verification'), value: cause.verification },
  ].filter((d) => d.value && d.key !== tellKey);

  return (
    <div data-pdf-block className={`bg-surface rounded-xl border border-border ${accent.edge} overflow-hidden`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full text-left px-3 sm:px-4 py-3 min-h-[44px] hover:bg-surface-sunken transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <span className={`shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${accent.num}`}>{rank}</span>
          <span className="flex-1 min-w-0 font-semibold text-ink text-base leading-snug">{cause.description}</span>
          <span className={`shrink-0 text-base font-bold tabular-nums ${accent.pct}`}>{cause.probability}%</span>
          <span className={`shrink-0 text-faint text-sm transition-transform inline-block ${open ? 'rotate-180' : ''}`}>▾</span>
        </div>
        <div className="mt-2 w-full bg-surface-sunken rounded-full h-1.5">
          <div className={`h-1.5 rounded-full ${accent.bar}`} style={{ width: `${cause.probability}%` }} />
        </div>
      </button>
      {/* D — 감별 한 줄(the tell): 1순위에만, 항상 노출 */}
      {rank === 1 && (cause.verification || cause.elimination) && (
        <div className="px-3 sm:px-4 pt-2">
          <p className="text-[length:var(--text-body)] text-brand-ink bg-brand-tint rounded-lg px-2.5 py-1.5 max-w-[68ch]">
            <span className="font-bold">{t('cause.tell_prefix')}</span>{cause.verification || cause.elimination}
          </p>
        </div>
      )}
      {isOpen && (why || detail.length > 0) && (
        <div className="px-3 sm:px-4 pb-4 pt-1 space-y-5">
          {why && <p className="text-[length:var(--text-body)] leading-relaxed text-muted max-w-[68ch]">{why}</p>}
          {detail.map(({ label, value }) => (
            <div key={label}>
              <div className="ui-subhead mb-1.5">{label}</div>
              <p className="text-[length:var(--text-body)] leading-relaxed text-muted max-w-[68ch]">{value}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

function ChatSection({
  chatMessages, chatInput, setChatInput, isChatLoading, chatError,
  freeRemaining, blockRemaining, followupBlock, suggestedQuestions, sendChat, chatBottomRef,
}: {
  chatMessages: ChatMessage[];
  chatInput: string;
  setChatInput: (v: string) => void;
  isChatLoading: boolean;
  chatError: string;
  freeRemaining: number;
  blockRemaining: number;
  followupBlock: 'insufficient' | 'hardcap' | null;
  suggestedQuestions: string[];
  sendChat: (q: string) => void;
  chatBottomRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useLocale();
  const hardBlocked = followupBlock === 'hardcap';
  const badgeText = freeRemaining > 0
    ? t('chat.free_remaining').replace('%d', String(freeRemaining))
    : t('chat.block_remaining').replace('%d', String(blockRemaining));
  // 결과 화면을 짧게: 대화가 없으면 "질문하기" 한 줄 버튼만, 누르면 채팅을 연다.
  const [open, setOpen] = useState(chatMessages.length > 0);
  if (!open && chatMessages.length === 0) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-between gap-3 bg-surface rounded-[var(--radius-card-lg)] border border-border px-4 sm:px-6 min-h-[var(--touch-cta)] text-left hover:bg-surface-sunken transition-colors"
      >
        <span className="flex items-center gap-2 font-bold text-ink text-body">
          <IconMessage size={18} />
          {t('chat.open_cta')}
        </span>
        <span className="text-[length:var(--text-label)] text-faint shrink-0">{badgeText} ›</span>
      </button>
    );
  }
  return (
    <div className="bg-surface rounded-[var(--radius-card-lg)] border border-border overflow-hidden">
      <div className="px-4 sm:px-6 pt-5 pb-3 border-b border-border">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <IconMessage size={18} />
            <span className="font-bold text-ink text-sm sm:text-base">{t('chat.title')}</span>
          </div>
          <span className="text-[length:var(--text-label)] text-faint">{badgeText}</span>
        </div>
      </div>

      {chatMessages.length > 0 && (
        <div className="px-4 sm:px-6 py-4 space-y-3 max-h-80 overflow-y-auto bg-surface-sunken">
          {chatMessages.map((msg, i) => (
            msg.role === 'system' ? (
              <div key={i} className="text-center text-[length:var(--text-label)] text-faint px-2 py-1">{msg.content}</div>
            ) : (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-surface-sunken text-ink rounded-tr-sm'
                    : 'bg-surface text-muted border border-border rounded-tl-sm'
                }`}>
                  {msg.role === 'assistant' && (
                    <div className="text-xs font-bold text-brand-ink mb-1">{t('chat.ai_label')}</div>
                  )}
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </div>
            )
          ))}
          {isChatLoading && (
            <div className="flex justify-start">
              <div className="bg-surface border border-border rounded-2xl rounded-tl-sm px-4 py-3">
                <div className="flex items-center gap-1.5">
                  <div className="w-2 h-2 bg-brand rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                  <div className="w-2 h-2 bg-brand rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                  <div className="w-2 h-2 bg-brand rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                </div>
              </div>
            </div>
          )}
          {chatError && (
            <div className="text-xs text-danger bg-[var(--danger-bg)] rounded-lg px-3 py-2 border border-[var(--danger-border)]">{chatError}</div>
          )}
          <div ref={chatBottomRef} />
        </div>
      )}

      {!hardBlocked && chatMessages.length === 0 && suggestedQuestions.length > 0 && (
        <div className="px-4 sm:px-6 py-3 border-b border-border flex flex-wrap gap-2">
          {suggestedQuestions.slice(0, 3).map((q, i) => (
            <button
              key={i}
              type="button"
              onClick={() => sendChat(q)}
              className="text-[length:var(--text-label)] bg-brand-tint hover:bg-[var(--brand-border)] text-brand-ink px-3.5 py-2.5 rounded-full transition-colors text-left min-h-[44px] flex items-center"
            >
              {q.length > 40 ? q.slice(0, 40) + '…' : q}
            </button>
          ))}
        </div>
      )}

      <div className="px-4 sm:px-6 py-4">
        {followupBlock === 'insufficient' && (
          <div className="mb-3 rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="flex-1 text-warn text-[length:var(--text-body)] leading-snug">{t('chat.insufficient_followup')}</p>
            <Link
              href="/pricing"
              className="shrink-0 inline-flex items-center justify-center min-h-[var(--touch-min)] px-4 rounded-full bg-brand text-on-brand font-bold text-sm hover:bg-brand-ink transition-colors"
            >
              {t('chat.go_pricing')}
            </Link>
          </div>
        )}
        {hardBlocked ? (
          <div className="text-center text-[length:var(--text-body)] text-muted py-2">
            {t('chat.followup_hardcap')}
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              type="text"
              value={chatInput}
              onChange={e => setChatInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(chatInput); } }}
              placeholder={t('chat.placeholder')}
              disabled={isChatLoading}
              className="ui-input flex-1 disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => sendChat(chatInput)}
              disabled={isChatLoading || !chatInput.trim()}
              className="shrink-0 bg-brand hover:bg-brand-ink disabled:bg-surface-sunken disabled:cursor-not-allowed text-on-brand disabled:text-faint px-4 rounded-[var(--radius-cta)] text-body font-bold transition-colors min-h-[48px]"
            >
              {isChatLoading ? '…' : t('chat.send')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

interface FollowUpHistoryItem {
  round: number;
  timestamp: string;
  changeDescription: string;
}

interface Props {
  result: DiagnosisResult;
  onSavePDF: () => void;
  round?: number;
  followUpHistory?: FollowUpHistoryItem[];
  onResolved?: () => void;
  onResolvedWithStatus?: (status: string, memo: string, afterPhoto?: string, afterSettings?: Record<string, string>) => Promise<boolean> | void;
  onStartFollowUp?: () => void;
  onRetryInput?: (section: number) => void;   // 결과 없음 화면: 결과를 비우고 해당 입력 섹션 열기
  onNewEstimate?: () => void;                 // 결과·샘플 끝: 새 불량으로 추정
  resinType?: string;
  machineSettings?: Record<string, unknown>;
  sessionId?: string | null;
  defectPhotos?: string[];   // 분석한 불량 사진 (신선=업로드 base64 / 복원=beforePhoto 1장)
  pdfExporting?: boolean;    // PDF 저장 중: 모든 섹션 강제 펼침
  // D1: 설비 상세 → "이 조건으로 AI 추정" 경로에서만 전달되는 설비 컨텍스트(무마이그레이션).
  machineContext?: { label: string; count: number } | null;
  /** 이 추정의 기록 id(= diagnosis_records.client_id). 앱의 결과 기록 알림에 쓴다. */
  recordId?: string;
}

export default function DiagnosisResultPanel({ result, onSavePDF, round = 1, followUpHistory = [], onResolved, onResolvedWithStatus, onStartFollowUp, onRetryInput, onNewEstimate, resinType, machineSettings, sessionId, defectPhotos = [], pdfExporting = false, machineContext = null, recordId = '' }: Props) {
  const { t, locale } = useLocale();
  const [checkedItems, setCheckedItems] = useState<Set<number>>(new Set());
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [chatError, setChatError] = useState('');
  // 팔로업 종량화(2회 무료 → 이후 5회 묶음당 1크레딧). 서버(add_follow_up) 응답의 free_remaining/block_remaining을
  // 신뢰 원천으로 삼는다 — 첫 메시지 전은 새 세션 가정으로 2/0 낙관 초기화(복원 세션은 첫 응답에서 즉시 보정).
  const [freeRemaining, setFreeRemaining] = useState(2);
  const [blockRemaining, setBlockRemaining] = useState(0);
  const [followupBlock, setFollowupBlock] = useState<'insufficient' | 'hardcap' | null>(null);
  const bundleNoticeShownRef = useRef(false); // "이후 5회 묶음당 1크레딧" 안내 — 세션당 1회만
  const [isDebug, setIsDebug] = useState(false);
  const [showResolvedForm, setShowResolvedForm] = useState(false);
  const [resolvedStatus, setResolvedStatus] = useState('solved');
  const [resolvedMemo, setResolvedMemo] = useState('');
  // 기록 저장 결과: 저장되면 상태를 남겨 보여주고(예전엔 같은 버튼이 다시 나와 저장 여부를 알 수 없었다), 실패하면 알린다.
  const [recordedStatus, setRecordedStatus] = useState<string | null>(null);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordError, setRecordError] = useState(false);
  const [afterPhoto, setAfterPhoto] = useState<string | undefined>(undefined);
  // 조치 후 조건 확인(growth P0): 사용자가 "지금 사출기 조건"이라고 확인한 값만 afterSettings가 된다.
  // AI 권장값은 어디에도 미리 채우지 않는다 — 초기값은 사용자가 처음 입력한 조치 전 값.
  const { user } = useAuth();
  const [afterOpen, setAfterOpen] = useState(false);
  const [afterValues, setAfterValues] = useState<Record<string, string>>({});
  const [afterConfirmed, setAfterConfirmed] = useState(false);
  const [standardCandidate, setStandardCandidate] = useState<{ status: string; afterSettings: Record<string, string>; resolvedAt: string } | null>(null);
  const [standardModalOpen, setStandardModalOpen] = useState(false);
  const [standardSaved, setStandardSaved] = useState(false);
  // 사용자가 조치 전에 실제로 값을 넣었던 항목만 확인 대상(빈 항목은 표시하지 않음).
  // 처음에 비워 둔 칸은 보통 조치와 무관하지만, 건조 조건·수분율은 대책이 되는 경우가 많아 항상 입력할 수 있게 둔다
  // (재평가 이 대리: 수분 0.18→0.07%를 남길 칸이 없었다).
  const ALWAYS_AFTER = ['dryTemp', 'dryTime', 'moistureContent'];
  const filledAfterFields = AFTER_FIELDS.filter(f => {
    if (ALWAYS_AFTER.includes(f.key)) return true;
    const v = machineSettings?.[f.key];
    return typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null && v !== '';
  });
  const afterPhotoRef = useRef<HTMLInputElement>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null); // 이미지 공유 캡처 대상
  const [shareOk, setShareOk] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareMsg, setShareMsg] = useState('');
  useEffect(() => { setShareOk(canShareImage(isNativeApp())); }, []);
  const handleShareImage = async () => {
    if (!sheetRef.current || sharing) return;
    setSharing(true);
    setShareMsg('');
    try {
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const r = await shareElementAsImage(sheetRef.current, {
        filename: `molddoctor-${stamp}.png`,
        title: t('share.title'),
        footer: t('share.footer'),
      });
      if (r === 'downloaded') setShareMsg(t('share.saved'));
    } catch {
      setShareMsg(t('share.failed'));
    } finally {
      setSharing(false);
    }
  };
  // 3a 결과 기록 알림(앱 전용): 다음 날 오전 10시 1회. 권한 창은 버튼을 누른 뒤에만.
  const [remindAt, setRemindAt] = useState<Date | null>(null);
  const [remindMsg, setRemindMsg] = useState('');
  const [remindOk, setRemindOk] = useState(false);
  useEffect(() => {
    // 이미 결과를 기록한 추정(기록에서 다시 연 경우)에는 알림을 권하지 않는다.
    const resolved = !!(result as { resolved?: unknown }).resolved;
    const ok = remindersSupported() && !!recordId && !result.is_demo && !resolved;
    setRemindOk(ok);
    if (ok) void pendingReminderAt(recordId).then(setRemindAt);
  }, [recordId, result]);
  const fmtRemind = (d: Date) => locale === 'en'
    ? `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:00`
    : `${d.getMonth() + 1}/${d.getDate()} 오전 ${d.getHours()}시`;
  const handleRemind = async () => {
    setRemindMsg('');
    const label = [resinType, defectTypeMain].filter(Boolean).join(' ');
    const r = await scheduleOutcomeReminder(recordId, t('remind.notif_title'), t('remind.notif_body').replace('{label}', label));
    if (r.ok) setRemindAt(r.at);
    else setRemindMsg(t(r.reason === 'denied' ? 'remind.denied' : 'remind.failed'));
  };
  const handleRemindCancel = async () => {
    await cancelOutcomeReminder(recordId);
    setRemindAt(null);
  };
  const resolveFormRef = useRef<HTMLDivElement>(null); // A3 가이드 2번 → 해결 기록 폼으로 스크롤

  useEffect(() => {
    setIsDebug(new URLSearchParams(window.location.search).get('debug') === '1');
  }, []);

  useEffect(() => {
    if (chatMessages.length > 0) {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages]);

  const defectTypeKo = result?.defect_type?.ko || (locale === 'en' ? 'Analysis Complete' : '분석 완료');
  const defectTypeEn = result?.defect_type?.en || 'Analysis Complete';
  const defectTypeMain = locale === 'en' ? defectTypeEn : defectTypeKo;
  const defectTypeSub = locale === 'en' ? null : defectTypeEn;
  const severity = result?.severity || 'medium';
  const summary = result?.summary || '';
  const causes = result?.causes || [];
  const recommendations = result?.recommendations || [];
  const checklist = result?.checklist || { before_changes: [], after_changes: [], escalation: [] };
  const processWindow = result?.process_window_check || {};
  const hasRawResponse = !!result?.raw_response;

  const toggleCheck = (i: number) => {
    setCheckedItems(prev => {
      const n = new Set(prev);
      n.has(i) ? n.delete(i) : n.add(i);
      return n;
    });
  };

  const sendChat = async (question: string) => {
    const q = question.trim();
    if (!q || isChatLoading || followupBlock === 'hardcap') return;

    const userMsg: ChatMessage = { role: 'user', content: q };
    setChatMessages(prev => [...prev, userMsg]);
    setChatInput('');
    setChatError('');
    setFollowupBlock(null);
    setIsChatLoading(true);

    try {
      const res = await apiFetch('/api/diagnose-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({
          question: q,
          diagnosisResult: result,
          chatHistory: chatMessages.filter(m => m.role !== 'system'),
          resinType,
          machineSettings,
          locale,
          session_id: sessionId,
        }),
      });

      if (res.status === 401) {
        setChatError(t('auth.login_required'));
        setIsChatLoading(false);
        return;
      }
      if (res.status === 402) {
        const data = await res.json().catch(() => ({} as { code?: string }));
        setFollowupBlock(data.code === 'FOLLOWUP_HARDCAP' ? 'hardcap' : 'insufficient');
        setIsChatLoading(false);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('chat.error'));

      const newMsgs: ChatMessage[] = [{ role: 'assistant', content: data.answer }];
      if (typeof data.free_remaining === 'number') setFreeRemaining(data.free_remaining);
      if (typeof data.block_remaining === 'number') setBlockRemaining(data.block_remaining);
      // 무료 2회 소진 시점(3번째 질문에서 첫 차감) 1회 인라인 안내
      if (data.follow_up_count === 2 && !bundleNoticeShownRef.current) {
        bundleNoticeShownRef.current = true;
        newMsgs.push({ role: 'system', content: t('chat.bundle_notice') });
      }
      setChatMessages(prev => [...prev, ...newMsgs]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : '...');
    } finally {
      setIsChatLoading(false);
    }
  };

  const suggestedQuestions: string[] = [];
  if (recommendations[0]) {
    // 권장값을 함께 넣는다(예전 영어 문구는 "changing to  affect"처럼 값이 빠졌다, 재평가 Sarah).
    suggestedQuestions.push(t('chat.q1').replace('{param}', recommendations[0].parameter).replace('{value}', recommendations[0].recommended || ''));
  }
  if (causes[0]) {
    suggestedQuestions.push(`${causes[0].description}${t('chat.q2')}`);
  }
  suggestedQuestions.push(t('chat.q3'));

  const roundBadge = round === 1
    ? { label: t('result.round1'), cls: 'bg-brand-tint text-brand-ink border border-[var(--brand-border)]' }
    : round === 2
    ? { label: t('result.round2'), cls: 'bg-[var(--warn-bg)] text-warn border border-[var(--warn-border)]' }
    : { label: `${round}${t('result.round_n')}`, cls: 'bg-[var(--danger-bg)] text-danger border border-[var(--danger-border)]' };

  /* Image_Unreadable */
  if (defectTypeEn === 'Image_Unreadable') {
    return (
      <div className="bg-surface-solid border border-[var(--warn-border)] rounded-2xl p-6 sm:p-8 text-center space-y-4">
        <IconCamera size={40} className="mx-auto text-faint" />
        <h2 className="text-lg font-bold text-warn">{t('fallback.unreadable_title')}</h2>
        <p className="text-muted text-base leading-relaxed">
          {t('fallback.unreadable_body')}<br />
          {t('fallback.unreadable_detail')}
        </p>
        <p className="text-muted text-[length:var(--text-body)]">{summary}</p>
        <button type="button" onClick={() => (onRetryInput ? onRetryInput(1) : onResolved?.())}
          className="mx-auto mt-2 flex items-center gap-2 bg-[var(--warn-bg)] hover:bg-[var(--warn-bg)] text-warn border border-[var(--warn-border)] px-5 py-3 rounded-xl text-base font-bold transition-colors min-h-[var(--touch-cta)]">
          {t('fallback.unreadable_btn')}
        </button>
      </div>
    );
  }

  /* No_Defect_Detected */
  if (defectTypeEn === 'No_Defect_Detected') {
    return (
      <div className="bg-surface-solid border border-[var(--brand-border)] rounded-2xl p-6 sm:p-8 text-center space-y-4">
        <IconCheckSquare size={40} className="mx-auto text-ok" />
        <h2 className="text-lg font-bold text-brand-ink">{t('fallback.nodefect_title')}</h2>
        <p className="text-muted text-base leading-relaxed">
          {t('fallback.nodefect_body')}
        </p>
        <p className="text-muted text-[length:var(--text-body)]">{summary}</p>
        <button type="button" onClick={() => (onRetryInput ? onRetryInput(1) : onResolved?.())}
          className="mx-auto mt-2 flex items-center gap-2 bg-brand-tint hover:bg-brand-tint text-brand-ink border border-[var(--brand-border)] px-5 py-3 rounded-xl text-base font-bold transition-colors min-h-[var(--touch-cta)]">
          {t('fallback.nodefect_btn')}
        </button>
      </div>
    );
  }

  /* Insufficient_Input — 이미지 없고 입력 근거 부족 (이미지 관련 멘트 없음) */
  if (defectTypeEn === 'Insufficient_Input') {
    return (
      <div className="bg-surface-solid border border-border rounded-2xl p-6 sm:p-8 text-center space-y-4">
        <IconNote size={40} className="mx-auto text-faint" />
        <h2 className="text-lg font-bold text-ink">
          {locale === 'en' ? 'More Information Needed' : '추가 정보가 필요합니다'}
        </h2>
        <p className="text-muted text-base leading-relaxed">{summary}</p>
        <button
          type="button"
          onClick={() => (onRetryInput ? onRetryInput(3) : window.scrollTo({ top: 0, behavior: 'smooth' }))}
          className="mx-auto mt-2 flex items-center gap-2 bg-brand hover:brightness-90 text-on-brand px-5 py-3 rounded-xl text-base font-bold transition-colors min-h-[var(--touch-cta)]"
        >
          {locale === 'en' ? 'Add Information & Retry' : '정보 입력 후 재시도'}
        </button>
      </div>
    );
  }

  /* Parse failure fallback */
  if (hasRawResponse) {
    const raw = result?.raw_response ?? '';
    const extractStr = (key: string) => {
      const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"([^"]{1,120})"`, 'i'));
      return m ? m[1] : '';
    };
    const extractedSummary = extractStr('summary') || summary || '';
    const extractedCause = (() => {
      const m = raw.match(/"description"\s*:\s*"([^"]{1,80})"/);
      return m ? m[1] : '';
    })();

    return (
      <div className="space-y-4">
        <div className="bg-surface-solid border border-[var(--warn-border)] rounded-2xl p-5 sm:p-6">
          <div className="flex items-center gap-2 mb-4">
            <span className="text-warn text-lg">⚠</span>
            <span className="text-warn font-bold text-sm">{t('fallback.parse_title')}</span>
            <span className={`ml-auto px-2.5 py-0.5 rounded-full text-xs font-bold ${roundBadge.cls}`}>{roundBadge.label}</span>
          </div>

          {defectTypeMain && (
            <div className="mb-3">
              <span className="text-ink font-bold text-lg">{defectTypeMain}</span>
              {defectTypeSub && <span className="text-muted text-sm ml-2">({defectTypeSub})</span>}
            </div>
          )}
          {extractedSummary && (
            <p className="text-muted text-sm bg-surface-sunken rounded-xl px-4 py-3 border border-border mb-3">
              {extractedSummary}
            </p>
          )}
          {extractedCause && (
            <p className="text-muted text-[length:var(--text-body)] px-3">{t('fallback.parse_cause_prefix')}{extractedCause}</p>
          )}

          <p className="text-muted text-[length:var(--text-body)] mt-4">{t('fallback.parse_body')}</p>
        </div>

        <button
          type="button"
          onClick={() => window.location.reload()}
          className="w-full flex items-center justify-center gap-2 bg-brand-tint hover:bg-brand-tint text-brand-ink border border-[var(--brand-border)] px-4 py-3.5 rounded-xl text-sm font-bold transition-colors min-h-[48px]"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {t('fallback.parse_retry')}
        </button>
      </div>
    );
  }

  const processWindowLabelMap: Record<string, string> = {
    melt_temp: t('summary.pw_melt'),
    mold_temp: t('summary.pw_mold'),
    injection_speed: t('summary.pw_speed'),
    pack_pressure: t('summary.pw_pack'),
    drying: t('summary.pw_dry'),
  };

  // 결론 카드용: "지금 할 일" 1~3개를 AI가 정한 priority 순서 그대로 보여준다. 점검(direction 'same':
  // 퍼지·벤트 청소·단위 확인 등)도 포함한다. 예전엔 값이 바뀌는 권고만 골라서 진짜 첫 행동이 빠졌고
  // (페르소나 평가 2026-10-20), 1순위 뒤를 값 변경으로만 채우니 2순위 벤트 청소가 빠졌다(재평가 2026-10-21 김 반장).
  // 금형 수정·재료 교체 같은 근본 조치(urgency 'root')는 "지금 할 일"이 아니라서 뺀다.
  const orderedRecs = [...recommendations].sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const nowRecs = orderedRecs.filter(r => r.urgency !== 'root');
  const topActions = (nowRecs.length > 0 ? nowRecs : orderedRecs).slice(0, 3);
  const pdfSettingsLine = (() => {
    const ms = machineSettings ?? {};
    const tU = ms.tempUnit === 'F' ? '℉' : '℃';
    const pU = typeof ms.pressureUnit === 'string' && ms.pressureUnit ? ms.pressureUnit : 'MPa';
    const unit = (k: string) => (/Temp$/.test(k) ? tU : ['injPressure1', 'holdPressure', 'backPressure'].includes(k) ? pU : '');
    // 건조·실측값을 앞에 둔다(은줄 보고서의 핵심 줄이 뒤로 밀려 잘리지 않게, 재평가 이 대리).
    const FIRST = ['dryTemp', 'dryTime', 'dryerType', 'moistureContent', 'actualCushion', 'actualPeakPressure', 'actualPartWeight'];
    const ordered = [...AFTER_FIELDS].sort((x, y) => (FIRST.includes(x.key) ? 0 : 1) - (FIRST.includes(y.key) ? 0 : 1));
    return ordered
      .filter(f => typeof ms[f.key] === 'string' && (ms[f.key] as string).trim() !== '' && ms[f.key] !== '없음')
      .slice(0, 20)
      .map(f => `${t(f.labelKey)} ${ms[f.key]}${unit(f.key)}`)
      .join(', ');
  })();
  // 시트의 "결과 기록" 버튼 → 아래 기존 기록 폼을 그 상태로 열고 스크롤.
  const openRecord = (status: 'solved' | 'partial' | 'unsolved') => {
    setResolvedStatus(status);
    setShowResolvedForm(true);
    setTimeout(() => resolveFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  return (
    <PdfExportContext.Provider value={pdfExporting}>
    <div className="space-y-5">
      {/* PDF 저장 시에만 넣는 머리말: 날짜·수지·불량·입력 조건. 예전 결과 PDF는 화면 캡처뿐이라
          언제 어떤 조건의 결과인지 남지 않았다(페르소나 평가 이 대리·Sarah). */}
      {pdfExporting && (
        <div data-pdf-block className="bg-surface rounded-2xl p-4 border border-border">
          <div className="text-[length:var(--text-subhead)] font-bold text-ink">{t('pdf.header_title')}</div>
          <div className="text-[length:var(--text-body)] text-muted mt-1">
            {new Date().toLocaleString(locale === 'en' ? 'en-US' : 'ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </div>
          <div className="text-[length:var(--text-body)] text-ink mt-2">
            {t('pdf.header_defect')}: {locale === 'en' ? (result.defect_type?.en || result.defect_type?.ko) : (result.defect_type?.ko || result.defect_type?.en)}
            {resinType ? ` · ${t('pdf.header_resin')}: ${resinType}` : ''}
          </div>
          {pdfSettingsLine && <div className="text-[length:var(--text-body)] text-muted mt-1 break-words">{t('pdf.header_inputs')}: {pdfSettingsLine}</div>}
        </div>
      )}
      {/* Follow-up Timeline */}
      {followUpHistory.length > 0 && (
        <div className="bg-surface rounded-2xl p-4 border border-border overflow-x-auto">
          <div className="text-xs font-bold text-faint uppercase tracking-wider mb-3">{t('timeline.title')}</div>
          <div className="flex items-center gap-2 min-w-max">
            {followUpHistory.map((h, i) => (
              <div key={i} className="flex items-center gap-2">
                <div className="text-center">
                  <div className={`px-2 py-1 rounded-full text-xs font-bold ${h.round === 1 ? 'bg-brand-tint text-brand-ink' : h.round === 2 ? 'bg-[var(--warn-bg)] text-warn' : 'bg-[var(--danger-bg)] text-danger'}`}>
                    {locale === 'ko' ? `${h.round}${t('timeline.round_n')}` : `${t('timeline.round_n')} ${h.round}`}
                  </div>
                  {h.changeDescription && (
                    <div className="text-xs text-faint mt-1 max-w-[100px] truncate" title={h.changeDescription}>
                      {t('timeline.action_prefix')}{h.changeDescription}
                    </div>
                  )}
                </div>
                {i < followUpHistory.length - 1 && <span className="text-faint font-bold">→</span>}
              </div>
            ))}
            <div className="flex items-center gap-2">
              <span className="text-faint font-bold">→</span>
              <div className={`px-2 py-1 rounded-full text-xs font-bold ${roundBadge.cls}`}>{roundBadge.label}</div>
            </div>
          </div>
        </div>
      )}

      {/* 3차+ Expert banner */}
      {round >= 3 && (
        <div className="bg-[var(--danger-bg)] border border-[var(--danger-border)] rounded-2xl p-4 flex items-start gap-3">
          <span className="text-danger text-xl shrink-0">⚠</span>
          <div>
            <p className="font-bold text-danger text-sm">
              {locale === 'ko' ? `${round}${t('banner.repeat_title')}` : t('banner.repeat_title')}
            </p>
            <p className="text-danger/80 text-[length:var(--text-body)] mt-1">{t('banner.repeat_body')}</p>
          </div>
        </div>
      )}

      {/* 결과 1층: 조건표 시트(눈금자·공정 사이클·램프·원인 막대). 예전 요약 카드(글 위주)를 대신한다. */}
      <ResultSheet
        defectMain={defectTypeMain}
        defectSub={defectTypeSub}
        severity={severity}
        round={round}
        tier={result?.tier}
        resinType={resinType}
        summary={summary}
        defectPhase={result?.defect_phase}
        processWindow={processWindow as Record<string, { status: 'ok' | 'warning' | 'critical'; note: string } | undefined>}
        pwLabels={processWindowLabelMap}
        causes={causes}
        actions={topActions}
        onRecord={result.is_demo ? undefined : openRecord}
        forceOpen={pdfExporting}
        sheetRef={sheetRef}
      />
      <div className="flex flex-wrap items-start gap-2">
        <p className="basis-full sm:basis-auto sm:flex-1 text-faint text-[length:var(--text-label)] leading-relaxed max-w-[68ch] pt-1">{t('result.ai_guide_disclaimer')}</p>
        {shareOk && (
          <button
            type="button"
            onClick={handleShareImage}
            disabled={sharing}
            aria-busy={sharing}
            className="shrink-0 flex items-center gap-1.5 border border-border-strong bg-surface text-ink hover:bg-surface-sunken disabled:opacity-60 px-3 rounded-[4px] text-[length:var(--text-body)] font-bold transition-colors min-h-[var(--touch-min)]"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13" />
            </svg>
            {sharing ? t('share.working') : t('share.image_btn')}
          </button>
        )}
        <button
          type="button"
          onClick={onSavePDF}
          className="shrink-0 flex items-center gap-1.5 border border-border-strong bg-surface text-ink hover:bg-surface-sunken px-3 rounded-[4px] text-[length:var(--text-body)] font-bold transition-colors min-h-[var(--touch-min)]"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          {t('summary.pdf_btn')}
        </button>
      </div>
      {shareMsg && <p role="status" className="-mt-2 text-[length:var(--text-body)] text-muted">{shareMsg}</p>}
      {remindOk && (
        remindAt ? (
          <div role="status" className="flex items-center gap-2 border border-[var(--ok-border)] bg-[var(--ok-bg)] rounded-[4px] pl-3 pr-1">
            <span className="min-w-0 flex-1 py-2 text-[length:var(--text-body)] font-bold text-ink">✓ {t('remind.set').replace('{when}', fmtRemind(remindAt))}</span>
            <button type="button" onClick={handleRemindCancel} className="shrink-0 min-h-[var(--touch-min)] px-3 text-[length:var(--text-body)] font-bold text-brand-ink">{t('remind.cancel')}</button>
          </div>
        ) : (
          <div>
            <button
              type="button"
              onClick={handleRemind}
              className="w-full flex items-center justify-center gap-2 min-h-[var(--touch-cta)] rounded-[4px] border-2 border-ink bg-surface text-ink font-extrabold text-[length:var(--text-body)] active:bg-surface-sunken"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 00-4-5.7V5a2 2 0 10-4 0v.3A6 6 0 006 11v3.2a2 2 0 01-.6 1.4L4 17h5m6 0a3 3 0 11-6 0" />
              </svg>
              {t('remind.cta')}
            </button>
            {remindMsg && <p role="status" className="mt-1 text-[length:var(--text-body)] text-muted">{remindMsg}</p>}
          </div>
        )
      )}

      {/* 분석한 불량 사진 (신선=업로드 / 복원=beforePhoto 1장). 값 없으면 미표시 */}
      {defectPhotos.length > 0 && (
        <div data-pdf-block>
          <div className="text-[length:var(--text-label)] font-bold text-faint mb-1.5">{locale === 'en' ? 'Analyzed defect photo' : '분석한 불량 사진'}</div>
          <div className="flex gap-2 flex-wrap">
            {defectPhotos.slice(0, 4).map((p, i) => (
              <img key={i} src={p.startsWith('data:') ? p : `data:image/jpeg;base64,${p}`} alt="" className="w-24 h-24 object-cover rounded-[4px] border border-border" />
            ))}
          </div>
        </div>
      )}

      {/* D1 설비 이력 참고 배지 — 설비 상세에서 넘어온 추정에만, 작업표준 건수를 아는 경우에만.
          DB에 저장하지 않는 화면 컨텍스트라 PDF 블록에도 넣지 않는다. */}
      {machineContext && machineContext.count > 0 && (
        <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-surface-sunken border border-border px-3 py-1 text-label text-muted">
          <IconClipboard size={14} className="text-brand" />
          {t('result.machine_ref').replace('{label}', machineContext.label).replace('{n}', String(machineContext.count))}
        </div>
      )}

      {/* Causes */}
      {causes.length > 0 && (
        <Collapsible title={t('causes.title')}>
          <div className="space-y-3">
            {causes.map((cause) => (
              <CauseCard key={cause.rank} cause={cause} defaultOpen={cause.rank === 1} />
            ))}
          </div>
        </Collapsible>
      )}

      {/* Recommendations */}
      {recommendations.length > 0 && (
        <Collapsible title={t('rec.title')} pdfBlock>
          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-sunken text-faint">
                  <th className="text-left px-4 py-3 font-semibold rounded-l-lg">{t('rec.col_param')}</th>
                  <th className="text-center px-4 py-3 font-semibold">{t('rec.col_current')}</th>
                  <th className="text-center px-4 py-3 font-semibold">{t('rec.col_recommended')}</th>
                  <th className="text-left px-4 py-3 font-semibold rounded-r-lg">{t('rec.col_reason')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {recommendations.map((rec, i) => {
                  const changed = rec.current !== rec.recommended && rec.direction !== 'same';
                  return (
                    <tr key={i} className={changed ? 'bg-warn/5' : ''}>
                      <td className="px-4 py-3 font-medium text-muted">
                        <span className="flex items-center gap-2"><UrgencyChip urgency={rec.urgency} t={t} />{rec.parameter}</span>
                      </td>
                      <td className="px-4 py-3 text-center text-muted">{rec.current || '-'}</td>
                      <td className="px-4 py-3 text-center font-bold text-ink">
                        <span className="flex items-center justify-center gap-1">
                          <DirectionArrow direction={rec.direction} />
                          {rec.recommended}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-muted">{rec.reason}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* Mobile — 한 장 그룹 카드 + 행 구분선(divide-y). urgency 매핑·바인딩 불변, 레이아웃만 행으로.
               PDF: 상위 rec Collapsible의 data-pdf-block(pdfBlock) 1개 유지 → v3 placeBlock 재귀가 행 단위로 분할(행 중간 잘림 방지). */}
          <div className="sm:hidden ui-card p-0 divide-y divide-border">
            {recommendations.map((rec, i) => (
              <div key={i} className="p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <UrgencyChip urgency={rec.urgency} t={t} />
                  <span className="font-semibold text-ink text-body min-w-0 break-words">{rec.parameter}</span>
                </div>
                <div className="flex items-start gap-1.5 mb-1">
                  <span className="text-muted text-body min-w-0 break-words">{rec.current || '-'}</span>
                  <span className="text-faint shrink-0">→</span>
                  <span className="text-brand font-bold text-body flex items-start gap-1 min-w-0 break-words"><DirectionArrow direction={rec.direction} />{rec.recommended}</span>
                </div>
                <p className="text-[length:var(--text-body)] text-muted">{rec.reason}</p>
                {rec.expected_result && <p className="text-[length:var(--text-body)] text-muted bg-brand-tint rounded px-2 py-1 mt-1">{t('rec.expected_prefix')}{rec.expected_result}</p>}
                {rec.interaction_note && <p className="text-[length:var(--text-body)] text-muted bg-surface-sunken rounded px-2 py-1 mt-1">{t('rec.check_prefix')}{rec.interaction_note}</p>}
                {rec.risk && <p className="text-[length:var(--text-body)] text-warn bg-[var(--warn-bg)] rounded px-2 py-1 mt-1">{t('rec.risk_prefix')}{rec.risk}</p>}
              </div>
            ))}
          </div>
        </Collapsible>
      )}

      {/* C — 하지 말 것(안티패턴) 경고: 값 있을 때만 노출(가드) */}
      {Array.isArray(result?.avoid) && result.avoid.length > 0 && (
        <div data-pdf-block className="bg-[var(--warn-bg)] border border-[var(--warn-border)] rounded-2xl p-4">
          <div className="text-sm font-bold text-warn uppercase tracking-wider mb-2">⚠ {t('result.avoid_title')}</div>
          <div className="space-y-1.5">
            {result.avoid.slice(0, 2).map((a, i) => (
              <div key={i} className="flex items-start gap-2 text-base text-muted max-w-[68ch]">
                <span className="shrink-0 text-warn font-bold">✕</span>
                <span>{a}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Checklist */}
      <Collapsible title={t('checklist.title')} pdfBlock>
        {Array.isArray(checklist) ? (
          <div className="space-y-2">
            {(checklist as string[]).map((item, i) => (
              <label key={i} className={`flex items-start gap-3 cursor-pointer px-3 py-2.5 rounded-lg transition-colors min-h-[44px] ${checkedItems.has(i) ? 'bg-brand-tint line-through text-faint' : 'hover:bg-surface-sunken'}`}>
                <input type="checkbox" className="mt-0.5 w-6 h-6 rounded accent-[var(--brand)] shrink-0" checked={checkedItems.has(i)} onChange={() => toggleCheck(i)} />
                <span className="text-base text-muted">{item}</span>
              </label>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            {[
              { key: 'before_changes', label: t('checklist.before'), color: 'text-brand-ink', bg: 'bg-brand-tint', border: 'border-[var(--brand-border)]' },
              { key: 'after_changes', label: t('checklist.after'), color: 'text-brand-ink', bg: 'bg-brand-tint', border: 'border-[var(--brand-border)]' },
              { key: 'escalation', label: t('checklist.escalation'), color: 'text-warn', bg: 'bg-[var(--warn-bg)]', border: 'border-[var(--warn-border)]' },
            ].map(({ key, label, color, bg, border }) => {
              const items = (checklist as Record<string, string[]>)[key] ?? [];
              if (!items.length) return null;
              return (
                <div key={key} className={`rounded-xl p-3 border ${bg} ${border}`}>
                  <div className={`text-xs font-bold uppercase tracking-wider mb-2 ${color}`}>{label}</div>
                  <div className="space-y-1">
                    {items.map((item, i) => (
                      <div key={i} className="flex items-start gap-2 text-base text-muted">
                        <span className={`shrink-0 font-bold ${color}`}>·</span>
                        <span>{item}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Collapsible>

      {/* 심화 정보 (공정윈도우 + 금형분석 + Top5 + 추가노트 묶음) */}
      {(Object.keys(processWindow).length > 0 || result?.mold_analysis || result?.top5_actions?.length || result?.resin_specific_notes || result?.drying_assessment || result?.additional_advice) && (
        <Collapsible title={locale === 'en' ? 'Advanced details' : '심화 정보'}>
          <div className="space-y-5">
            {/* 공정 윈도우 체크 */}
            {Object.keys(processWindow).length > 0 && (
              <section data-pdf-block>
                <h3 className="text-sm font-bold text-ink mb-2">{t('summary.process_check')}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {Object.entries(processWindow).map(([key, val]) => {
                    if (!val) return null;
                    const colorMap = { ok: 'bg-brand-tint border-[var(--brand-border)] text-brand-ink', warning: 'bg-[var(--warn-bg)] border-[var(--warn-border)] text-warn', critical: 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-danger' };
                    const iconMap = { ok: '✓', warning: '⚠', critical: '✕' };
                    const c = colorMap[val.status as keyof typeof colorMap] || colorMap.warning;
                    return (
                      <div key={key} className={`flex items-start gap-2 text-[length:var(--text-body)] p-2 rounded-lg border ${c}`}>
                        <span className="font-bold shrink-0">{iconMap[val.status as keyof typeof iconMap]} {processWindowLabelMap[key] || key}</span>
                        <span>{val.note}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 금형 분석 */}
            {result?.mold_analysis && (
              <section data-pdf-block>
                <h3 className="text-sm font-bold text-ink mb-2">{t('mold.title')}</h3>
                <div className="space-y-3">
                  {result.mold_analysis.gate_assessment && (
                    <div className="bg-brand-tint rounded-xl p-3 border border-[var(--brand-border)]">
                      <div className="text-xs font-bold text-brand-ink uppercase tracking-wider mb-1">{t('mold.gate')}</div>
                      <p className="text-base text-muted max-w-[68ch]">{result.mold_analysis.gate_assessment}</p>
                    </div>
                  )}
                  {result.mold_analysis.cooling_assessment && (
                    <div className="bg-brand-tint rounded-xl p-3 border border-[var(--brand-border)]">
                      <div className="text-xs font-bold text-brand-ink uppercase tracking-wider mb-1">{t('mold.cooling')}</div>
                      <p className="text-base text-muted max-w-[68ch]">{result.mold_analysis.cooling_assessment}</p>
                    </div>
                  )}
                  {(result.mold_analysis.design_risk_factors?.length ?? 0) > 0 && (
                    <div className="bg-[var(--warn-bg)] rounded-xl p-3 border border-[var(--warn-border)]">
                      <div className="text-xs font-bold text-warn uppercase tracking-wider mb-2">{t('mold.risks')}</div>
                      <div className="space-y-1">
                        {result.mold_analysis.design_risk_factors?.map((r, i) => (
                          <div key={i} className="flex items-start gap-2 text-sm text-muted">
                            <span className="shrink-0 text-warn font-bold">!</span>
                            <span>{r}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {(result.mold_analysis.recommendations?.length ?? 0) > 0 && (
                    <div className="bg-brand-tint rounded-xl p-3 border border-[var(--brand-border)]">
                      <div className="text-xs font-bold text-brand-ink/80 uppercase tracking-wider mb-2">{t('mold.suggestions')}</div>
                      <div className="space-y-1">
                        {result.mold_analysis.recommendations?.map((r, i) => (
                          <div key={i} className="flex items-start gap-2 text-sm text-muted">
                            <span className="shrink-0 text-brand-ink font-bold">→</span>
                            <span>{r}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Top 5 Actions */}
            {result?.top5_actions && result.top5_actions.length > 0 && (
              <section data-pdf-block>
                <h3 className="text-sm font-bold text-ink mb-2">{t('top5.title')}</h3>
                <div className="space-y-3">
                  {result.top5_actions.map((item) => {
                    // 순서는 심각도가 아니므로 위험·주의 색을 쓰지 않는다(10/21 원인 순위와 같은 규칙, ui-audit P1-4).
                    const c = item.step === 1
                      ? { ring: 'bg-brand text-on-brand', badge: 'bg-surface-sunken text-ink border-[var(--brand-border)]' }
                      : { ring: 'bg-brand-tint text-brand-ink', badge: 'bg-surface-sunken text-ink border-border' };
                    return (
                      <div key={item.step} className={`flex gap-3 p-3 rounded-xl border ${c.badge}`}>
                        <div className={`shrink-0 w-7 h-7 rounded-full ${c.ring} flex items-center justify-center text-sm font-bold`}>
                          {item.step}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-ink font-semibold text-base leading-snug">{item.action}</p>
                          <p className="text-muted text-[length:var(--text-body)] mt-1">{item.why}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 추가 노트 */}
            {(result?.resin_specific_notes || result?.drying_assessment || result?.additional_advice) && (
              <section data-pdf-block>
                <h3 className="text-sm font-bold text-ink mb-2">{t('notes.section_title')}</h3>
                <div className="space-y-4">
                  {result?.resin_specific_notes && (
                    <div>
                      <h3 className="font-bold text-brand-ink mb-2">{t('notes.resin')}</h3>
                      <p className="text-muted text-base leading-relaxed max-w-[68ch]">{result.resin_specific_notes}</p>
                    </div>
                  )}
                  {result?.drying_assessment && (
                    <div>
                      <h3 className="font-bold text-brand-ink mb-2">{t('notes.drying')}</h3>
                      <p className="text-muted text-base leading-relaxed max-w-[68ch]">{result.drying_assessment}</p>
                    </div>
                  )}
                  {result?.additional_advice && (
                    <div>
                      <h3 className="font-bold text-warn mb-2">{t('notes.advice')}</h3>
                      <p className="text-muted text-base leading-relaxed max-w-[68ch]">{result.additional_advice}</p>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </Collapsible>
      )}

      {result.is_demo ? (
        <div className="rounded-xl border border-[var(--brand-border)] bg-brand-tint p-4 text-center">
          <p className="text-muted text-base">{t('demo.notice')}</p>
          {onNewEstimate && (
            <button type="button" onClick={onNewEstimate} className="ui-cta mt-3 w-full text-body">{t('result.new_estimate')}</button>
          )}
        </div>
      ) : (
        <>
          {/* Follow-up Actions */}
          <div ref={resolveFormRef} className="bg-surface rounded-2xl p-4 sm:p-6 border border-border">
            <div className="text-base font-bold text-muted mb-3">{t('action.prompt')}</div>
            {/* 확인된 조치 후 조건으로 "해결" 기록된 직후 — 결과 화면에서 바로 설비 작업표준 저장(기존 모달 재사용). */}
            {!showResolvedForm && standardCandidate && (
              <div className="mb-3 rounded-xl border border-[var(--ok-border)] bg-[var(--ok-bg)] p-3">
                {standardSaved ? (
                  <div className="flex items-center justify-between gap-2 min-h-[var(--touch-min)]">
                    <span className="text-sm font-semibold text-ok">✓ {t('history.save_ledger_saved_badge')}</span>
                    <Link href="/ledger" className="text-sm font-semibold text-brand-ink shrink-0">{t('history.save_ledger_go_ledger')}</Link>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStandardModalOpen(true)}
                    className="ui-cta w-full text-body"
                  >
                    {t('resolve.save_standard_cta')}
                  </button>
                )}
              </div>
            )}
            {standardModalOpen && standardCandidate && user && (
              <SaveAsWorkStandardModal
                record={{
                  resolved: standardCandidate.status,
                  afterSettings: standardCandidate.afterSettings,
                  defect_type: result.defect_type,
                  beforeResin: resinType,
                  resolvedAt: standardCandidate.resolvedAt,
                }}
                userId={user.id}
                onClose={() => setStandardModalOpen(false)}
                onSaved={() => { setStandardModalOpen(false); setStandardSaved(true); }}
              />
            )}
            {showResolvedForm ? (
              <div className="space-y-3">
                <div className="flex flex-col gap-2">
                  {(['solved', 'partial', 'unsolved'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setResolvedStatus(s)}
                      className={`flex items-center gap-2 px-4 py-3 rounded-xl text-base font-medium border transition-colors min-h-[44px] ${
                        resolvedStatus === s
                          ? 'bg-brand text-on-brand border-brand'
                          : 'bg-surface-sunken text-muted border-border hover:border-[var(--brand-border)]'
                      }`}
                    >
                      {s === 'solved' ? '✓' : s === 'partial' ? '△' : '✗'} {t(`history.${s}`)}
                    </button>
                  ))}
                </div>
                {/* 조치 후 조건 확인(growth P0) — "해결"일 때만. 확인 체크한 값만 저장되고, 체크 없이 저장하면
                    afterSettings가 붙지 않아 작업표준 저장 게이트가 정직하게 닫힌다. */}
                {/* 조치 후 조건 확인: "해결"과 "부분 개선" 모두 입력 가능(보고서에 대책을 남기려고, 재평가 이 대리).
                    작업표준 저장은 canSaveAsWorkStandard가 계속 "완전 해결"만 허용한다. */}
                {(resolvedStatus === 'solved' || resolvedStatus === 'partial') && filledAfterFields.length > 0 && (
                  <div className="rounded-xl border border-border">
                    <button
                      type="button"
                      aria-expanded={afterOpen}
                      onClick={() => {
                        if (!afterOpen && Object.keys(afterValues).length === 0) {
                          setAfterValues(Object.fromEntries(filledAfterFields.map(f => [f.key, String(machineSettings?.[f.key] ?? '')])));
                        }
                        setAfterOpen(v => !v);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-3 min-h-[var(--touch-min)] text-left text-sm font-semibold text-ink"
                    >
                      <span>{t('resolve.after_title')}</span>
                      <span className="text-faint shrink-0">{afterOpen ? '▲' : '▼'}</span>
                    </button>
                    {afterOpen && (
                      <div className="px-3 pb-3 space-y-3">
                        <p className="text-faint text-[length:var(--text-body)]">{t('resolve.after_hint')}</p>
                        <div className="grid grid-cols-2 gap-2">
                          {filledAfterFields.map(f => (
                            <label key={f.key} className="block min-w-0">
                              <span className="block text-[length:var(--text-label)] text-muted mb-1 truncate">{t(f.labelKey)}</span>
                              <input
                                id={`after-${f.key}`}
                                type="text"
                                inputMode="decimal"
                                value={afterValues[f.key] ?? ''}
                                placeholder={f.placeholder}
                                onChange={(e) => setAfterValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                                className="ui-input w-full"
                              />
                            </label>
                          ))}
                        </div>
                        <label className="flex items-center gap-2 text-sm text-ink min-h-[var(--touch-min)] cursor-pointer">
                          <input
                            id="after-confirm"
                            type="checkbox"
                            checked={afterConfirmed}
                            onChange={(e) => setAfterConfirmed(e.target.checked)}
                            className="w-5 h-5 shrink-0"
                          />
                          <span>{t('resolve.after_confirm')}</span>
                        </label>
                      </div>
                    )}
                  </div>
                )}
                <textarea
                  className="w-full bg-surface-sunken border border-border rounded-xl px-3 py-3 text-base text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-brand resize-none"
                  rows={2}
                  placeholder={t('history.memo_placeholder')}
                  value={resolvedMemo}
                  onChange={(e) => setResolvedMemo(e.target.value)}
                />
                {/* 해결 사진 업로드 */}
                <div>
                  <button
                    type="button"
                    onClick={() => afterPhotoRef.current?.click()}
                    className="w-full flex items-center gap-2 bg-surface-sunken border border-border rounded-xl px-3 py-3 text-muted text-sm font-medium hover:border-[var(--brand-border)] transition-colors min-h-[44px]"
                  >
                    <IconCamera size={16} />
                    <span>{afterPhoto ? t('history.after_photo') + ' ✓' : t('history.after_photo_label')}</span>
                  </button>
                  <p className="text-faint text-[length:var(--text-body)] mt-1 px-1">{t('history.after_photo_help')}</p>
                  <input
                    ref={afterPhotoRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const reader = new FileReader();
                      reader.onload = async (ev) => {
                        const b64 = (ev.target?.result as string)?.split(',')[1];
                        if (b64) {
                          const small = await downscaleImageClient(b64, 400);
                          setAfterPhoto(small ?? b64);  // 디코드 실패 시 원본 폴백(해결 사진은 기록·표시용 — 비전 분석 아님)
                        }
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                  {afterPhoto && (
                    <div className="mt-2 relative">
                      <img src={`data:image/jpeg;base64,${afterPhoto}`} alt="" className="w-full max-h-32 object-cover rounded-lg" />
                      <button type="button" onClick={() => setAfterPhoto(undefined)} className="absolute top-1 right-1 bg-surface text-muted rounded-full w-6 h-6 flex items-center justify-center text-xs border border-border before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:w-[var(--touch-min)] before:h-[var(--touch-min)]">×</button>
                    </div>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={recordSaving}
                    onClick={async () => {
                      // 확인 체크한 "해결" 기록만 조치 후 조건을 싣는다. 단위(pressureUnit)는 실제 값이 하나라도
                      // 있을 때만 덧붙인다(단위만으로 게이트가 열리면 안 됨).
                      let afterArg: Record<string, string> | undefined;
                      if ((resolvedStatus === 'solved' || resolvedStatus === 'partial') && afterConfirmed) {
                        const vals = Object.fromEntries(
                          Object.entries(afterValues).map(([k, v]) => [k, v.trim()] as const).filter(([, v]) => v !== ''),
                        );
                        if (Object.keys(vals).length > 0) {
                          const unit = machineSettings?.pressureUnit;
                          afterArg = typeof unit === 'string' && unit ? { ...vals, pressureUnit: unit } : vals;
                          // °F로 입력한 사용자의 값이 작업표준에 ℃로 찍히지 않게 온도 단위도 싣는다(재평가 Mike).
                          if (machineSettings?.tempUnit === 'F') afterArg = { ...afterArg, tempUnit: 'F' };
                        }
                      }
                      setRecordSaving(true);
                      setRecordError(false);
                      const ok = await onResolvedWithStatus?.(resolvedStatus, resolvedMemo, afterPhoto, afterArg);
                      setRecordSaving(false);
                      if (ok === false) { setRecordError(true); return; }
                      setRecordedStatus(resolvedStatus);
                      const canStandard = !!user && canSaveAsWorkStandard({ resolved: resolvedStatus, afterSettings: afterArg });
                      if (canStandard && afterArg) {
                        // 결과 화면에서 바로 작업표준 저장을 열 수 있게 후보를 남긴다(맨 위로 스크롤하지 않음).
                        setStandardCandidate({ status: resolvedStatus, afterSettings: afterArg, resolvedAt: new Date().toISOString() });
                        setStandardSaved(false);
                      }
                      setShowResolvedForm(false);
                      setAfterPhoto(undefined);
                      setResolvedMemo('');
                      setAfterOpen(false);
                      setAfterValues({});
                      setAfterConfirmed(false);
                    }}
                    className="flex-1 bg-brand text-on-brand py-3 rounded-xl font-bold text-base hover:bg-brand-ink transition-colors min-h-[var(--touch-cta)]"
                  >
                    {recordSaving ? t('history.saving') : t('history.save_record')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowResolvedForm(false); setAfterPhoto(undefined); setResolvedMemo(''); }}
                    className="px-5 py-3 rounded-xl border border-border text-muted font-medium hover:bg-surface-sunken transition-colors min-h-[var(--touch-cta)]"
                  >
                    {t('history.cancel')}
                  </button>
                </div>
                {recordError && (
                  <p role="alert" className="text-[length:var(--text-body)] text-danger bg-[var(--danger-bg)] border border-[var(--danger-border)] rounded-lg px-3 py-2">{t('history.save_failed')}</p>
                )}
              </div>
            ) : (
              <>
              {recordedStatus && (
                <div role="status" className="mb-3 flex items-center gap-2 rounded-xl border border-[var(--ok-border)] bg-[var(--ok-bg)] px-3 py-2.5">
                  <span className="text-ok font-bold">✓</span>
                  <span className="text-[length:var(--text-body)] text-ink">{t('history.recorded_as').replace('{status}', t(`history.${recordedStatus}`))}</span>
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => setShowResolvedForm(true)}
                  className="ui-cta flex-1 gap-2 text-body"
                >
                  <span className="text-lg">✓</span>
                  {t('action.resolved')}
                </button>
                <button
                  type="button"
                  onClick={onStartFollowUp}
                  className="flex-1 flex items-center justify-center gap-2 bg-[var(--warn-bg)] hover:bg-[var(--warn-border)] text-warn border border-[var(--warn-border)] px-4 rounded-[var(--radius-cta)] text-body font-bold transition-colors min-h-[var(--touch-cta-lg)]"
                >
                  <span className="text-lg">→</span>
                  {t('action.followup')}
                </button>
              </div>
              </>
            )}
          </div>
          {onNewEstimate && (
            <button type="button" onClick={onNewEstimate} className="w-full min-h-[var(--touch-cta)] rounded-[var(--radius-cta)] border border-border-strong bg-surface text-ink font-semibold text-[length:var(--text-body)] hover:bg-surface-sunken transition-colors">
              {t('result.new_estimate')}
            </button>
          )}
        </>
      )}
      {isDebug && result._debug && (() => {
        const d = result._debug!;
        const isHaiku = d.model.toLowerCase().includes('haiku');
        const priceIn = isHaiku ? 1 : 3;
        const priceOut = isHaiku ? 5 : 15;
        const costUsd = d.input_tokens / 1e6 * priceIn + d.output_tokens / 1e6 * priceOut;
        const costKrw = Math.round(costUsd * 1500);
        return (
          <div className="mt-2 px-3 py-1.5 bg-surface-sunken rounded-lg">
            <span className="font-mono text-faint" style={{ fontSize: '11px' }}>
              tok in={d.input_tokens} out={d.output_tokens} cache={d.cache_read} · {d.model} · ≈₩{costKrw}
            </span>
          </div>
        );
      })()}
      {!result.is_demo && (
        <ChatSection
          chatMessages={chatMessages}
          chatInput={chatInput}
          setChatInput={setChatInput}
          isChatLoading={isChatLoading}
          chatError={chatError}
          freeRemaining={freeRemaining}
          blockRemaining={blockRemaining}
          followupBlock={followupBlock}
          suggestedQuestions={suggestedQuestions}
          sendChat={sendChat}
          chatBottomRef={chatBottomRef}
        />
      )}
    </div>
    </PdfExportContext.Provider>
  );
}
