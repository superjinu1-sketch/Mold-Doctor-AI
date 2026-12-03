'use client';

import { useState, useRef, useCallback, useEffect, Suspense, type ReactNode } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import DiagnosisResultPanel from '@/components/DiagnosisResultPanel';
import DiagnoseProgress from '@/components/DiagnoseProgress';
import PhotoInputTrigger, { type PhotoInputTriggerHandle } from '@/components/PhotoInputTrigger';
import { hapticImpactLight, hapticSuccess } from '@/lib/haptics';
import AuthModal from '@/components/AuthModal';
import { useLocale } from '@/contexts/LocaleContext';
import { useAuth } from '@/contexts/AuthContext';
import { authHeaders } from '@/lib/supabase/authHeader';
import { downscaleImageClient, safeLocalStorageSet } from '@/lib/clientDownscale';
import { apiFetch } from '@/lib/apiBase';
import { saveDiagnosisRecord, updateResolution, fetchRecentInputs, type HistoryRecord } from '@/lib/history-sync';
import { REUSE_SS_KEY, recentSources, machineSources, type ReuseSource, type ReusableInput } from '@/lib/reuseInputs';
import { listMachinesWithCurrent } from '@/lib/ledger';
import { OPEN_RECORD_SS_KEY, cancelOutcomeReminder } from '@/lib/outcomeReminder';
import { savePdf } from '@/lib/nativeFile';
import { ADV_SETTING_KEYS } from '@/lib/machineSettingsFields';
import { SAMPLE_DEMO_RESULT, SAMPLE_DEMO_RESULT_EN } from '@/lib/sample-demo';
import { replaceDraftPhotos, loadDraftPhotos, clearDraftPhotos } from '@/lib/draftPhotoStore';
import { IconClipboard, IconCamera } from '@/components/icons';
import { SAMPLE_CASES } from '@/lib/sampleCase';
import { checkUnits, type UnitIssue } from '@/lib/unitCheck';
import { useCoarsePointer } from '@/lib/useCoarsePointer';
import { requestInAppReviewIfEligible } from '@/lib/inAppReview';
import OutcomeNudge from '@/components/OutcomeNudge';
import { getGuideDefectById } from '@/lib/defectGuide';
import { setAuthReturn, clearAuthReturn } from '@/lib/authReturn';

// --- Types ---
interface ImageFile {
  id: string;
  file: File;
  preview: string;
  base64: string;
  mediaType: string;
}

interface ActionTaken {
  recommendation: string;
  done: boolean;
  result: string;
}

interface FollowUpHistoryItem {
  round: number;
  timestamp: string;
  changeDescription: string;
}

interface DiagnosisResult {
  defect_type: { ko: string; en: string };
  defect_phase?: 'filling' | 'packing' | 'cooling' | 'material';
  severity: 'high' | 'medium' | 'low';
  tier?: 'simple' | 'complex';
  round?: number;
  summary: string;
  beforePhoto?: string;   // 복원 레코드의 불량 사진 썸네일(raw base64)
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
}

// --- Helpers ---
function parseAIResponse(rawText: string) {
  let text = rawText.trim();

  // backtick 제거
  text = text.replace(/```json\s*/gi, '').replace(/```\s*/gi, '');

  // JSON 앞뒤의 설명 텍스트 제거 — { 부터 } 까지만 추출
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.substring(firstBrace, lastBrace + 1);
  }

  // JSON 내부 줄바꿈을 이스케이프 (문자열 값 안의 실제 줄바꿈)
  text = text.replace(/(?<=:\s*"[^"]*)\n(?=[^"]*")/g, '\\n');

  try {
    return JSON.parse(text);
  } catch {
    try {
      const lines = text.split('\n').map(l => l.trim()).join(' ');
      return JSON.parse(lines);
    } catch {
      return {
        defect_type: { ko: '분석 완료', en: 'Analysis Complete' },
        defect_phase: 'unknown',
        severity: 'medium',
        summary: 'AI가 구조화된 형식 대신 텍스트로 응답했습니다.',
        raw_response: rawText,
        causes: [],
        recommendations: [],
        checklist: { before_changes: [], after_changes: [], escalation: [] },
      };
    }
  }
}

// --- Constants (values stay in Korean for API compatibility) ---
// 셋팅값 용어 풀이 항목(messages의 glossary.<key>.term / .def)
const GLOSSARY_KEYS = ['zone', 'inj_pressure', 'hold_pressure', 'hold_time', 'inj_speed', 'vp', 'metering', 'cushion', 'back_pressure', 'suckback', 'cool_time'] as const;

const DEFECT_TYPES = [
  '미성형 (Short Shot)', '플래시 (Flash)', '싱크마크 (Sink Mark)', '웰드라인 (Weld Line)',
  '버닝/가스마크 (Burn Mark)', '은줄 (Silver Streak)', '변색 (Discoloration)', '크랙 (Crack)',
  '휨/변형 (Warpage)', '기포 (Void/Bubble)', '젯팅 (Jetting)', '흑점 (Black Specks)', '기타 (직접 입력)',
];

// 입력 화면 버튼용 짧은 이름 키(form.dshort.*). 값 자체(DEFECT_TYPES 문자열)는 서버·KB 연결용이라 그대로 둔다.
const DEFECT_SHORT: Record<string, string> = {
  '미성형 (Short Shot)': 'short_shot', '플래시 (Flash)': 'flash', '싱크마크 (Sink Mark)': 'sink', '웰드라인 (Weld Line)': 'weld',
  '버닝/가스마크 (Burn Mark)': 'burn', '은줄 (Silver Streak)': 'silver', '변색 (Discoloration)': 'discolor', '크랙 (Crack)': 'crack',
  '휨/변형 (Warpage)': 'warp', '기포 (Void/Bubble)': 'void', '젯팅 (Jetting)': 'jetting', '흑점 (Black Specks)': 'specks',
};

// 불량 가이드 slug(lib/defectGuide.ts id) → 폼 불량 유형. 폼 목록에 있는 12종만 직접 매핑한다.
const GUIDE_SLUG_TO_DEFECT: Record<string, string> = {
  'short-shot': '미성형 (Short Shot)',
  'flash': '플래시 (Flash)',
  'sink-mark': '싱크마크 (Sink Mark)',
  'weld-line': '웰드라인 (Weld Line)',
  'burn-mark': '버닝/가스마크 (Burn Mark)',
  'silver-streak': '은줄 (Silver Streak)',
  'discoloration': '변색 (Discoloration)',
  'crack': '크랙 (Crack)',
  'warpage': '휨/변형 (Warpage)',
  'void': '기포 (Void/Bubble)',
  'jetting': '젯팅 (Jetting)',
  'black-specks': '흑점 (Black Specks)',
};

const DEFECT_KEY_MAP: Record<string, string> = {
  '미성형 (Short Shot)': 'defect.short_shot',
  '플래시 (Flash)': 'defect.flash',
  '싱크마크 (Sink Mark)': 'defect.sink_mark',
  '웰드라인 (Weld Line)': 'defect.weld_line',
  '버닝/가스마크 (Burn Mark)': 'defect.burn_mark',
  '은줄 (Silver Streak)': 'defect.silver_streak',
  '변색 (Discoloration)': 'defect.discoloration',
  '크랙 (Crack)': 'defect.crack',
  '휨/변형 (Warpage)': 'defect.warpage',
  '기포 (Void/Bubble)': 'defect.void',
  '젯팅 (Jetting)': 'defect.jetting',
  '흑점 (Black Specks)': 'defect.black_specks',
  '기타 (직접 입력)': 'defect.custom',
};

// English display labels for resin options that have Korean annotations
// Values (keys) stay Korean for API compatibility; only the <option> display changes
const RESIN_OPTION_EN_LABEL: Record<string, string> = {
  'POM(아세탈)': 'POM (Acetal)',
  'PI(폴리이미드)': 'PI (Polyimide)',
  'PMMA(아크릴)': 'PMMA (Acrylic)',
};

const RESIN_OPTIONS = [
  { group: '폴리아미드 (나일론)', groupKey: 'resin.group.polyamide', options: ['PA6', 'PA66', 'PA46', 'PA410', 'PA4T', 'PA6T', 'PA9T', 'PA10T', 'PA12T', 'PA12', 'PA610', 'PA612', 'PA1010', 'PA6/66', 'MXD6'] },
  { group: '폴리에스터', groupKey: 'resin.group.polyester', options: ['PBT', 'PET', 'PCT', 'PEN'] },
  { group: '엔지니어링 플라스틱 기타', groupKey: 'resin.group.engineering', options: ['PC', 'POM(아세탈)', 'PPE/PPO', 'm-PPE'] },
  { group: '슈퍼 엔지니어링 플라스틱', groupKey: 'resin.group.super_eng', options: ['PPS', 'LCP', 'PEEK', 'PEI', 'PAI', 'PI(폴리이미드)', 'PSU', 'PPSU', 'PES', 'PTFE', 'FEP', 'PFA', 'ETFE'] },
  { group: '범용 플라스틱', groupKey: 'resin.group.commodity', options: ['PP', 'PE(HDPE)', 'PE(LDPE)', 'PE(LLDPE)', 'PS', 'ABS', 'SAN', 'ASA', 'PMMA(아크릴)', 'PVC'] },
  { group: '블렌드/알로이', groupKey: 'resin.group.blend', options: ['PC/ABS', 'PC/PBT', 'PA/ABS', 'PA/PP', 'PPE/PA', 'PBT/ABS'] },
  { group: '엘라스토머/TPE', groupKey: 'resin.group.elastomer', options: ['TPU', 'TPE', 'TPC', 'TPA', 'TPEE', 'TPV', 'TPO'] },
  { group: '기타', groupKey: 'resin.group.other', options: ['기타 (직접 입력)'] },
];

// 폼 상태 방어선 — 리마운트/새로고침/토큰 리프레시뿐 아니라 프로세스 킬(전화 수신 등)에도 살아남게
// sessionStorage(v1) → localStorage(v2, call-interruption-data-loss-fix-v1 Part B)로 이관.
// FORM_SS_KEY는 기존 세션에 남아있을 수 있는 v1 draft를 1회 승계하는 마이그레이션 전용 — 더 이상 쓰지 않는다.
const FORM_SS_KEY = 'molddoctor_form_v1';
const FORM_LS_KEY = 'molddoctor_diagnose_draft_v2';
const FORM_DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // 24h — 지나면 복원하지 않고 정리
// 로그인 게이트에서 막힌 제출을 로그인 직후 이어서 실행(app-simplify-renovation-v1). OAuth 왕복 후에도
// 같은 탭·WebView면 sessionStorage가 남는다. 로그인 없이 창을 닫으면 지운다. 10분 지나면 무시.
const PENDING_SUBMIT_KEY = 'molddoctor_pending_submit';
const PENDING_SUBMIT_TTL_MS = 10 * 60 * 1000;

// 섹션 끝 "다음 단계" 버튼 — 아코디언이 스스로 넘어가지 않아 다음 섹션을 찾아 여는 단계가 막혔다(2026-11-30 실사용 점검).
// 폼 섹션 아코디언 (표현 전용). 한 번에 하나 펼침 + 완료 시 ✓.
function FormSection({ step, title, open, complete, optional = false, fixed = false, tag, tagLabels = { required: '', optional: '' }, onToggle, children }: {
  step: number; title: string; open: boolean; complete: boolean; optional?: boolean; fixed?: boolean;
  tag?: 'required' | 'optional'; tagLabels?: { required: string; optional: string }; onToggle: () => void; children: ReactNode;
}) {
  // fixed: 조건표 시트의 한 칸(2026-11-30 입력 화면 개편). 접지 않고, 머리는 01·02·03 번호와 필수/선택 표시.
  if (fixed) {
    return (
      <section id={`form-step-${step}`} className="border-t border-border-strong first:border-t-0 px-3.5 sm:px-5 pt-3.5 pb-4 scroll-mt-20">
        <div className="flex items-center gap-2 mb-3">
          <span className="font-mono text-[length:var(--text-label)] font-bold text-on-brand bg-ink px-1.5 rounded-[2px] leading-5">{String(step).padStart(2, '0')}</span>
          <h2 className="text-[length:var(--text-body)] font-black text-ink">{title}</h2>
          {tag && <span className={`text-[length:var(--text-label)] font-extrabold ${tag === 'required' ? 'text-warn' : 'text-faint'}`}>{tag === 'required' ? tagLabels.required : tagLabels.optional}</span>}
          {complete && <span className="ml-auto text-[length:var(--text-label)] font-extrabold text-ok" aria-label="done">✓</span>}
        </div>
        {children}
      </section>
    );
  }
  return (
    <section id={`form-step-${step}`} className="bg-surface rounded-[var(--radius-card-lg)] border border-border overflow-hidden scroll-mt-20">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center gap-3 px-4 sm:px-6 py-4 min-h-[var(--touch-min)] text-left hover:bg-surface-sunken transition-colors"
      >
        <span className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[length:var(--text-label)] font-bold tabular-nums ${complete ? 'bg-ok text-on-brand' : optional ? 'bg-surface-sunken text-muted' : 'bg-brand text-on-brand'}`}>
          {complete ? '✓' : step}
        </span>
        <span className="text-[length:var(--text-subhead)] font-bold text-ink flex-1 min-w-0">{title}</span>
        <span className="text-faint shrink-0 text-base">{open ? '▲' : '▼'}</span>
      </button>
      {open && <div className="px-4 sm:px-6 pb-6">{children}</div>}
    </section>
  );
}

// 샘플 데모 판정용 이미지 식별자 — 샘플 자체는 사진을 제공하지 않으므로(loadSample 참조)
// "이미지 없음"이 기준값이다. 파일명+크기+lastModified 조합으로 원본 바이너리 해싱 없이
// "샘플 로드 후 사진만 교체" 우회를 currentSnapshot 비교에서 잡아낸다(v13-backlog-bundle-v1 D항).
const imageIdentity = (imgs: ImageFile[]) =>
  imgs.map(img => `${img.file.name}|${img.file.size}|${img.file.lastModified}`).join(',');

// --- Main Diagnose Content ---
function DiagnoseContent() {
  const searchParams = useSearchParams();
  const { t, locale } = useLocale();
  const { user, setCredits, credits } = useAuth();
  const router = useRouter();
  // 휴대폰에선 "드래그"·"Ctrl+V" 안내를 카메라/앨범 카피로 바꾼다(UX audit C4).
  const coarse = useCoarsePointer();

  const [images, setImages] = useState<ImageFile[]>([]);
  const [defectType, setDefectType] = useState('');
  const [customDefect, setCustomDefect] = useState('');
  const [defectDescription, setDefectDescription] = useState('');
  const [aiSuggested, setAiSuggested] = useState(false);   // 불량유형 AI 제안 배지
  const [isClassifying, setIsClassifying] = useState(false);
  const [classifyError, setClassifyError] = useState(false);   // AI 자동추정 시스템 오류(키 한도/네트워크 등) 표시
  const [classifyNeedsLogin, setClassifyNeedsLogin] = useState(false);   // 비로그인 401 — 오류가 아니라 로그인 안내
  // 진단 필수 게이트용 — 확정된 불량유형(기타는 직접 입력값)
  const effectiveDefectType = (defectType === '기타 (직접 입력)' ? customDefect.trim() : defectType);
  const [resinType, setResinType] = useState('');
  const [customResin, setCustomResin] = useState('');
  const [filler, setFiller] = useState('없음');
  const [fillerContent, setFillerContent] = useState('');
  const [flameRetardant, setFlameRetardant] = useState('없음');
  const [flameRetardantThickness, setFlameRetardantThickness] = useState('미입력');
  const [flameRetardantType, setFlameRetardantType] = useState('해당없음');
  const [resinDetail, setResinDetail] = useState('');
  const [resinGrade, setResinGrade] = useState('');
  // 그레이드 자동 입력 (resolve-grade) + 라벨 사진 OCR (extract-grade)
  const [gradeBusy, setGradeBusy] = useState(false);
  const [gradeImgBusy, setGradeImgBusy] = useState(false);
  const [gradeStatus, setGradeStatus] = useState<{ tone: 'brand' | 'warn'; text: string } | null>(null);
  const [manualResinOpen, setManualResinOpen] = useState(false);
  const [descChipsAll, setDescChipsAll] = useState(false);
  const [unitsOpen, setUnitsOpen] = useState(false);
  const [openSection, setOpenSection] = useState<number | null>(1);
  // 한 화면 폼(2026-11-30): 수지 전체 목록·그레이드 칸·"더 입력하기"는 접어 둔다.
  const [resinListOpen, setResinListOpen] = useState(false);
  const [resinMoreOpen, setResinMoreOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [recentResins, setRecentResins] = useState<string[]>([]);
  useEffect(() => {
    try {
      const hist = JSON.parse(localStorage.getItem('diagnoseHistory') || '[]') as { beforeResin?: string; is_demo?: boolean }[];
      const known = new Set(RESIN_OPTIONS.flatMap((g) => g.options));
      const seen: string[] = [];
      for (const h of hist) {
        const r = h?.beforeResin;
        if (!h?.is_demo && r && known.has(r) && r !== '기타 (직접 입력)' && !seen.includes(r)) seen.push(r);
        if (seen.length >= 3) break;
      }
      setRecentResins(seen);
    } catch { /* ignore */ }
  }, []);
  const [authOpen, setAuthOpen] = useState(false);
  // 이 화면에서 로그인 창을 열 때는 항상 복귀 경로를 함께 기억한다(로그인 후 홈이 아닌 이 화면으로).
  const openLogin = () => { setAuthReturn('/diagnose'); setAuthOpen(true); };
  // 섹션을 열고 그 섹션 머리로 스크롤(다음 단계 버튼·필수 항목 안내 공용).
  const goToSection = (n: number) => {
    setOpenSection(n);
    if (n === 4) setMoreOpen(true);
    setTimeout(() => document.getElementById(`form-step-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  // 온도 입력 단위(°C/°F). 서버가 °F를 °C로 환산해 분석한다. 미국 사용자용(페르소나 평가 2026-10-20 Mike).
  // 선택은 이 기기에 기억한다(정적 내보내기 하이드레이션 불일치를 피하려고 마운트 후 읽는다).
  const [tempUnit, setTempUnitState] = useState<'C' | 'F'>('C');
  useEffect(() => {
    try { if (localStorage.getItem('molddoctor_temp_unit') === 'F') setTempUnitState('F'); } catch { /* ignore */ }
    // 압력 단위도 기억한다. 잊고 기본값(bar)으로 두면 1800 psi가 1800 bar로 들어간다(재평가 Mike).
    try {
      const pu = localStorage.getItem('molddoctor_pressure_unit');
      if (pu === 'bar' || pu === 'MPa' || pu === 'psi' || pu === 'kgf/cm2') setSettings(prev => (prev.pressureUnit ? { ...prev, pressureUnit: pu } : prev));
    } catch { /* ignore */ }
  }, []);
  const setTempUnit = (u: 'C' | 'F') => {
    setTempUnitState(u);
    try { localStorage.setItem('molddoctor_temp_unit', u); } catch { /* ignore */ }
  };
  const [settings, setSettings] = useState({
    nozzleTemp: '', zone1Temp: '', zone2Temp: '', zone3Temp: '', zone4Temp: '',
    moldTempFixed: '', moldTempMoving: '',
    injPressure1: '', holdPressure: '',
    injSpeed1: '', injSpeed2: '',
    holdTime: '', coolTime: '', injTime: '',
    metering: '', cushion: '', backPressure: '', screwRpm: '', clampForce: '',
    pressureUnit: 'bar',
  });
  const [moldType, setMoldType] = useState('');
  const [gateType, setGateType] = useState('');
  const [cavities, setCavities] = useState('');
  const [runnerType, setRunnerType] = useState('');
  const [weight, setWeight] = useState('');
  const [wallThicknessMin, setWallThicknessMin] = useState('');
  const [wallThicknessMax, setWallThicknessMax] = useState('');
  const [productNotes, setProductNotes] = useState('');

  const [isLoading, setIsLoading] = useState(false);
  const [progressVisible, setProgressVisible] = useState(false); // isLoading 파생 표시 전용 — 상태 머신 무접촉
  const [result, setResult] = useState<DiagnosisResult | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [demoSnapshot, setDemoSnapshot] = useState<string | null>(null);
  // 유료 추정 직전 입력 점검(estimate-reliability-audit): 예시 세팅값이 그대로 남았거나(실측 21건 중 4건),
  // 세팅값이 하나도 없으면(21건 중 6건) 크레딧을 쓰기 전에 화면 안에서 한 번 알린다.
  const [sampleSettingsSnap, setSampleSettingsSnap] = useState<string | null>(null);
  const [preflightWarn, setPreflightWarn] = useState<'sample' | 'empty' | 'units' | null>(null);
  const [unitIssues, setUnitIssues] = useState<UnitIssue[]>([]);
  const preflightAcceptedRef = useRef(false);
  const preflightRef = useRef<HTMLDivElement>(null);
  // D1: /ledger 설비 상세 → "이 조건으로 AI 추정" 경로에서만 채워지는 설비 컨텍스트.
  // 이 경로가 아니면 null이라 결과에 배지가 뜨지 않는다(없는 이력 주장 금지). DB 저장 없음.
  const [estimateContext, setEstimateContext] = useState<{ label: string; count: number } | null>(null);
  // D1 하드닝: 배지는 "프리필로 만들어진 바로 그 결과 1건"에만 붙어야 한다. 제출 성공 시점에
  // 위 pending 컨텍스트를 이쪽으로 옮기고 pending은 비운다 → 이후 손수정 재제출·신규 추정에는
  // 스테일 배지가 남지 않는다.
  const [resultMachineContext, setResultMachineContext] = useState<{ label: string; count: number } | null>(null);
  const [historyCount, setHistoryCount] = useState(0);
  const [error, setError] = useState('');
  // 필수 항목 누락은 페이지 맨 아래 공용 오류 상자가 아니라 해당 입력칸 바로 아래에 보인다.
  const [fieldError, setFieldError] = useState<'defect' | 'resin' | null>(null);
  // 임시저장(텍스트+사진) 복원이 끝났는지 — 로그인 후 이어서 제출할 때 사진이 빠지지 않게 기다린다.
  const [draftReady, setDraftReady] = useState(false);

  // Follow-up state
  const [round, setRound] = useState(1);
  const [diagnosisId, setDiagnosisId] = useState<string>('');
  const [showFollowUpForm, setShowFollowUpForm] = useState(false);
  const [followUpActions, setFollowUpActions] = useState<ActionTaken[]>([]);
  const [followUpChange, setFollowUpChange] = useState('');
  const [followUpNotes, setFollowUpNotes] = useState('');
  const [followUpImages, setFollowUpImages] = useState<ImageFile[]>([]);
  const [followUpHistory, setFollowUpHistory] = useState<FollowUpHistoryItem[]>([]);
  const [previousDiagnosis, setPreviousDiagnosis] = useState<{ causes: DiagnosisResult['causes']; recommendations: DiagnosisResult['recommendations'] } | null>(null);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advSettings, setAdvSettings] = useState({
    vpTransferPos: '', vpTransferPressure: '',
    preInjectDecompDist: '', preInjectDecompSpeed: '', postMeterDecompDist: '',
    actualFillTime: '', actualPeakPressure: '', actualCushion: '', actualCycleTime: '', actualPartWeight: '',
    dryTemp: '', dryTime: '', dryerType: '없음', moistureContent: '',
    hrManifoldTemp: '', hrNozzle1Temp: '', hrNozzle2Temp: '', hrNozzle3Temp: '', hrNozzle4Temp: '', valveGate: '없음',
    regrindRatio: '', colorType: '없음', mbRatio: '',
    machineModel: '', screwDiameter: '', maxClampForce: '', maxInjPressure: '',
    heatingMethod: '',
  });
  const [moldDrawings, setMoldDrawings] = useState<ImageFile[]>([]);
  const [isDraggingDrawing, setIsDraggingDrawing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isDraggingSettings, setIsDraggingSettings] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [isExtractingSettings, setIsExtractingSettings] = useState(false);
  const [extractMsg, setExtractMsg] = useState('');
  const [extractedFields, setExtractedFields] = useState<Set<string>>(new Set());
  const [settingsImages, setSettingsImages] = useState<{ id: string; preview: string }[]>([]);  // 셋팅 OCR 멀티 썸네일
  const fileInputRef = useRef<PhotoInputTriggerHandle>(null);
  const settingsImageRef = useRef<PhotoInputTriggerHandle>(null);
  const gradeImageRef = useRef<PhotoInputTriggerHandle>(null);
  const moldDrawingInputRef = useRef<PhotoInputTriggerHandle>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const followUpFormRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  // 지난 조건으로 시작(2026-11-30 재방문 개선): 작업표준 설비·최근 추정 → 칩 한 번으로 수지·셋팅·금형/제품을 채운다.
  // 불량 유형·증상·사진은 매번 다르므로 건드리지 않는다. 채운 뒤 "되돌리기"로 바로 원래 입력으로 돌아갈 수 있다.
  const [reuseSources, setReuseSources] = useState<ReuseSource[]>([]);
  const [reuseApplied, setReuseApplied] = useState<{ title: string; undo: () => void } | null>(null);
  useEffect(() => {
    let alive = true;
    const demoSummaries = [SAMPLE_DEMO_RESULT.summary, SAMPLE_DEMO_RESULT_EN.summary];
    let local: Record<string, unknown>[] = [];
    try { local = JSON.parse(localStorage.getItem('diagnoseHistory') || '[]'); } catch { /* ignore */ }
    // 로그아웃 상태에서는 칩을 보이지 않는다(공용 기기 프라이버시 — '지난 기록' 배너·마이페이지와 같은 원칙).
    if (!user) { setReuseSources([]); return () => { alive = false; }; }
    const recentLocal = recentSources(local, locale, { demoSummaries });
    setReuseSources(recentLocal);
    (async () => {
      const [machines, server] = await Promise.all([listMachinesWithCurrent(user.id), fetchRecentInputs(user.id, 15)]);
      if (!alive) return;
      // 서버 기록 + 이 기기에만 있는 기록(예전 로컬 전용)을 합쳐 최신순으로. 같은 id는 서버 것을 쓴다.
      const seenIds = new Set((server ?? []).map((r) => String(r.id)));
      const merged = [...(server ?? []), ...local.filter((r) => !seenIds.has(String(r.id)))]
        .sort((a, b) => String(b.timestamp ?? '').localeCompare(String(a.timestamp ?? '')));
      const recents = recentSources(merged, locale, { demoSummaries });
      setReuseSources([...machineSources(machines, ADV_SETTING_KEYS, 3), ...recents].slice(0, 5));
    })().catch(() => { /* 조회 실패 — 로컬 기록만 */ });
    return () => { alive = false; };
  }, [user, locale]);
  const applyReuse = (title: string, input: ReusableInput) => {
    const snap = {
      resinType, customResin, filler, fillerContent, flameRetardant, flameRetardantThickness, flameRetardantType,
      resinDetail, resinGrade, settings, advSettings, tempUnit,
      moldType, gateType, cavities, runnerType, weight, wallThicknessMin, wallThicknessMax, productNotes,
    };
    if (input.resinType) {
      const isPreset = RESIN_OPTIONS.some(g => g.options.includes(input.resinType!));
      if (isPreset) { setResinType(input.resinType); setCustomResin(''); }
      else { setResinType('기타 (직접 입력)'); setCustomResin(input.resinType); }
    }
    // 출처 조건으로 통째로 바꾼다: 출처에 없는 칸은 기본값으로 비워, 이전 설비의 충전재·금형 값이 섞이지 않게 한다.
    const ri = input.resinInfo ?? {};
    setFiller(ri.filler || '없음');
    setFillerContent(ri.fillerContent || '');
    setFlameRetardant(ri.flameRetardant || '없음');
    setFlameRetardantThickness(ri.flameRetardantThickness || '미입력');
    setFlameRetardantType(ri.flameRetardantType || '해당없음');
    setResinDetail(ri.resinDetail || '');
    setResinGrade(ri.resinGrade || '');
    // 셋팅은 섞지 않고 통째로 바꾼다(다른 설비 값이 남으면 엉뚱한 조합이 된다). 압력 단위는 출처 값 우선.
    setSettings(prev => {
      const next = { ...prev };
      for (const k of Object.keys(next) as (keyof typeof next)[]) if (k !== 'pressureUnit') next[k] = '';
      return { ...next, ...(input.settings ?? {}) } as typeof prev;
    });
    setAdvSettings(prev => {
      const next = { ...prev };
      for (const k of Object.keys(next) as (keyof typeof next)[]) next[k] = (k === 'dryerType' || k === 'valveGate' || k === 'colorType') ? '없음' : '';
      return { ...next, ...(input.advSettings ?? {}) } as typeof prev;
    });
    setTempUnit(input.tempUnit ?? 'C'); // 단위가 없는 출처 값은 °C로 저장된 것
    const mi = input.moldInfo ?? {};
    setMoldType(mi.moldType || '');
    setGateType(mi.gateType || '');
    setCavities(mi.cavities || '');
    setRunnerType(mi.runnerType || '');
    const pi = input.productInfo ?? {};
    setWeight(pi.weight || '');
    setWallThicknessMin(pi.wallThicknessMin || '');
    setWallThicknessMax(pi.wallThicknessMax || '');
    setProductNotes(pi.notes || '');
    setExtractedFields(new Set());
    setFieldError(null);
    setReuseApplied({
      title,
      undo: () => {
        setResinType(snap.resinType); setCustomResin(snap.customResin);
        setFiller(snap.filler); setFillerContent(snap.fillerContent);
        setFlameRetardant(snap.flameRetardant); setFlameRetardantThickness(snap.flameRetardantThickness);
        setFlameRetardantType(snap.flameRetardantType); setResinDetail(snap.resinDetail); setResinGrade(snap.resinGrade);
        setSettings(snap.settings); setAdvSettings(snap.advSettings); setTempUnit(snap.tempUnit);
        setMoldType(snap.moldType); setGateType(snap.gateType); setCavities(snap.cavities); setRunnerType(snap.runnerType);
        setWeight(snap.weight); setWallThicknessMin(snap.wallThicknessMin); setWallThicknessMax(snap.wallThicknessMax);
        setProductNotes(snap.productNotes);
        setReuseApplied(null);
      },
    });
  };
  // #54: 이력 복원 뷰에서는 draft 자동저장을 중단한다. 복원으로 세팅된 폼 값이
  // FORM_LS_KEY에 재저장되어 이후 "새 추정" 진입 시 유령 로드되는 역류 오염 방지.
  // 리마운트 시 자연 초기화. (트레이드오프: 복원 뷰에서의 수기 수정은 draft 미보호 — 허용)
  const isRestoreViewRef = useRef(false);
  const progressCardRef = useRef<HTMLDivElement>(null);
  const customDefectInputRef = useRef<HTMLInputElement>(null);

  // Computed label arrays (use t() — must be inside component)
  const machineParams = [
    { key: 'injPressure1', label: t('step3.inj_pressure'), placeholder: settings.pressureUnit || 'MPa' },
    { key: 'holdPressure', label: t('step3.hold_pressure'), placeholder: settings.pressureUnit || 'MPa' },
    { key: 'injSpeed1', label: t('step3.inj_speed1'), placeholder: '%' },
    { key: 'injSpeed2', label: t('step3.inj_speed2'), placeholder: '%' },
    { key: 'holdTime', label: t('step3.hold_time'), placeholder: 'sec' },
    { key: 'coolTime', label: t('step3.cool_time'), placeholder: 'sec' },
    { key: 'injTime', label: t('step3.inj_time'), placeholder: 'sec' },
    { key: 'metering', label: t('step3.metering'), placeholder: 'mm' },
    { key: 'cushion', label: t('step3.cushion'), placeholder: 'mm' },
    { key: 'backPressure', label: t('step3.back_pressure'), placeholder: settings.pressureUnit || 'MPa' },
    { key: 'screwRpm', label: t('step3.screw_rpm'), placeholder: 'rpm' },
    { key: 'clampForce', label: t('step3.clamp'), placeholder: 'ton' },
  ];

  const tempZones = [
    { key: 'nozzleTemp', label: t('step3.nozzle') },
    { key: 'zone1Temp', label: t('step3.zone1') },
    { key: 'zone2Temp', label: t('step3.zone2') },
    { key: 'zone3Temp', label: t('step3.zone3') },
    { key: 'zone4Temp', label: t('step3.zone4') },
  ];

  const moldTempFields = [
    { key: 'moldTempFixed', label: t('step3.fixed') },
    { key: 'moldTempMoving', label: t('step3.moving') },
  ];

  // 한 화면 폼의 핵심 셋팅 8칸. 서버 점검(사출압·보압 비율, 쿠션)과 KB가 가장 자주 쓰는 값 위주.
  // 나머지(실린더 존·가동측·계량·배압·회전수·형체력 등)는 "더 입력하기"에 그대로 있다.
  const KEY_SETTING_KEYS = ['nozzleTemp', 'moldTempFixed', 'injPressure1', 'holdPressure', 'injSpeed1', 'holdTime', 'coolTime', 'cushion'];
  const tempPh = tempUnit === 'F' ? '℉' : '℃';
  const keyFields = KEY_SETTING_KEYS.map((key) => {
    const unit = key === 'nozzleTemp' || key === 'moldTempFixed' ? tempPh : (machineParams.find((f) => f.key === key)?.placeholder ?? '');
    return { key, label: t(`form.k_${key}`), placeholder: unit };
  });
  const COMMON_RESINS = ['PP', 'ABS', 'PC', 'PA66', 'PA6', 'POM(아세탈)', 'PBT', 'PC/ABS'];
  // 최근 수지 칩도 로그인했을 때만(공용 기기 프라이버시).
  const resinChips = Array.from(new Set([...(user ? recentResins : []), ...COMMON_RESINS])).slice(0, 8);
  const resinLabel = (opt: string) => (opt === '기타 (직접 입력)' ? t('resin.custom_option') : locale === 'en' ? (RESIN_OPTION_EN_LABEL[opt] ?? opt) : opt);
  const showResinList = resinListOpen || (!!resinType && !resinChips.includes(resinType));

  const fillerOptions: [string, string][] = [
    ['없음', 'filler.none'],
    ['GF(유리섬유)', 'filler.gf'],
    ['CF(탄소섬유)', 'filler.cf'],
    ['GF+CF', 'filler.gfcf'],
    ['미네랄', 'filler.mineral'],
    ['탈크', 'filler.talc'],
    ['GB(유리비드)', 'filler.gb'],
    ['기타', 'filler.other'],
  ];

  const frTypeOptions: [string, string][] = [
    ['해당없음', 'step2.fr_none'],
    ['할로겐', 'step2.fr_halogen'],
    ['할로겐프리', 'step2.fr_hf'],
    ['적인계', 'step2.fr_phosphorus'],
    ['멜라민계', 'step2.fr_melamine'],
  ];

  const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve((e.target?.result as string).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  // 축소본(base64)을 extract-settings로 보내 settings에 누적 병합. 반환: {filled, status}
  const extractFromScaled = async (scaled: string): Promise<{ filled: number; status: number }> => {
    const res = await apiFetch('/api/extract-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify({ image: { data: scaled, mediaType: 'image/jpeg' } }),
    });
    if (!res.ok) return { filled: 0, status: res.status };
    const extracted = await res.json();
    const filledKeys: string[] = [];
    // 화면 온도 단위(°F 사출기)는 상태 갱신 함수 밖에서 반영한다.
    if (extracted.tempUnit === 'F' || extracted.tempUnit === 'C') setTempUnit(extracted.tempUnit);
    setSettings(prev => {
      const updated = { ...prev };
      for (const key of Object.keys(extracted)) {
        if (key === 'pressureUnit') continue; // 유효값 가드 후 아래에서 처리
        if (key in updated && extracted[key]) {
          (updated as Record<string, string>)[key] = extracted[key];
          filledKeys.push(key);
        }
      }
      if (extracted.pressureUnit && ['bar', 'MPa', 'kgf/cm2', 'psi'].includes(extracted.pressureUnit)) {
        updated.pressureUnit = extracted.pressureUnit;
      }
      return updated;
    });
    setExtractedFields(prev => new Set([...prev, ...filledKeys])); // 멀티 누적
    return { filled: filledKeys.length, status: 200 };
  };

  // 셋팅 OCR 멀티 업로드(최대 5장): 각 장 즉시 다운스케일(413 방지) + OCR → settings 누적. 부분추출 허용.
  const addSettingsImages = async (files: FileList | File[]) => {
    const arr = Array.from(files).filter(f => f.type.startsWith('image/'));
    if (arr.length === 0) return;
    setIsExtractingSettings(true);
    setExtractMsg('');
    let totalFilled = 0;
    let lastErrStatus = 0;
    let decodeFailed = false;
    for (const file of arr) {
      let full = false;
      setSettingsImages(prev => { full = prev.length >= 5; return prev; });
      if (full) break;
      try {
        const raw = await fileToBase64(file);
        // OCR용: 긴 변 1800px / JPEG 0.82 — 숫자 판독 충분 + base64 1MB 이하(Vercel 413 방지)
        const scaled = await downscaleImageClient(raw, 1800, 0.82, file.type);
        if (scaled == null) { decodeFailed = true; continue; }  // HEIC 등 디코드 실패 → 스킵 + 안내
        setSettingsImages(prev => prev.length >= 5 ? prev : [...prev, { id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, preview: `data:image/jpeg;base64,${scaled}` }]);
        const r = await extractFromScaled(scaled);
        if (r.status === 200) totalFilled += r.filled;
        else lastErrStatus = r.status;
      } catch {
        lastErrStatus = -1;
      }
    }
    setIsExtractingSettings(false);
    if (totalFilled > 0) setExtractMsg(`✓ ${totalFilled}${t('msg.extracted')}`);
    else if (decodeFailed) setExtractMsg(t('img.decode_failed'));
    else if (lastErrStatus === 413) setExtractMsg(t('err.extract_413'));
    else if (lastErrStatus === 422) setExtractMsg(t('err.extract_422'));
    else if (lastErrStatus === 401) { setExtractMsg(t('err.extract_login')); openLogin(); }  // 사진 탓이 아니라 로그인 필요
    else if (lastErrStatus) setExtractMsg(t('err.extract_fail'));
  };

  const removeSettingsImage = (id: string) => {
    // 사진만 목록에서 제거 — 이미 채워진 settings 값은 유지(사용자가 직접 수정·삭제)
    setSettingsImages(prev => prev.filter(s => s.id !== id));
  };

  // Pre-select defect type from URL param
  useEffect(() => {
    // 가이드 CTA는 영문 slug(?defect=short-shot)로 넘어온다. 예전엔 한글로 시작하는 목록과 startsWith로
    // 비교해 24종 모두 프리필이 실패했다. 폼 목록에 있는 11종은 직접, 나머지는 "기타"+가이드 표시명.
    const defectParam = searchParams.get('defect');
    if (defectParam) {
      const direct = GUIDE_SLUG_TO_DEFECT[defectParam];
      const guide = getGuideDefectById(defectParam);
      if (direct) {
        setDefectType(direct);
      } else if (guide) {
        setDefectType('기타 (직접 입력)');
        setCustomDefect(`${guide.nameKo} (${guide.nameEn})`);
      } else {
        const matched = DEFECT_TYPES.find(d => d.startsWith(defectParam));
        if (matched) setDefectType(matched);
      }
    }
  }, [searchParams]);

  // Pre-select resin from URL param (수지 라이브러리 CTA → /diagnose 프리필)
  useEffect(() => {
    const resinParam = searchParams.get('resin');
    if (resinParam) {
      const isPreset = RESIN_OPTIONS.some(g => g.options.includes(resinParam));
      if (isPreset) setResinType(resinParam);
      else { setResinType('기타 (직접 입력)'); setCustomResin(resinParam); }
    }
  }, [searchParams]);

  // 히스토리 카운트 — 로그인 상태에서만 읽고 노출한다(공용 기기 프라이버시). 로컬 사본은
  // 로그아웃 후에도 남으므로 user가 없으면 아예 0으로 둔다. user 확정 시 재평가되도록
  // 아래 마운트 effect와 분리했다 — 그쪽은 폼 draft 복원이 들어 있어 재실행되면 안 된다.
  useEffect(() => {
    if (!user) { setHistoryCount(0); return; }
    try {
      const raw = localStorage.getItem('diagnoseHistory');
      const history = JSON.parse(raw || '[]');
      setHistoryCount(history.length);
    } catch { /* ignore */ }
  }, [user]);

  // sessionStorage 복원 (history 페이지에서 "다시 보기" 클릭 시) + 폼 draft 복원(Part B)
  useEffect(() => {
    let isRecordRestore = false;
    try {
      const restore = sessionStorage.getItem('molddoctor_restore');
      if (restore) {
        sessionStorage.removeItem('molddoctor_restore');
        const record = JSON.parse(restore);
        isRecordRestore = true;
        isRestoreViewRef.current = true;
        setResult(record);
        setSessionId(record.session_id ?? null);
        // 복원한 기록에 조치 결과를 남길 수 있도록 기록 id(= diagnosis_records.client_id)를 잡아둔다.
        // 이게 비어 있으면 handleResolvedWithStatus가 대상을 못 찾아 "저장"이 조용히 버려졌다.
        if (record.id) setDiagnosisId(String(record.id));
        const bi = record.beforeInput;
        if (bi) {
          if (bi.defectType) {
            if (DEFECT_TYPES.includes(bi.defectType)) setDefectType(bi.defectType);
            else { setDefectType('기타 (직접 입력)'); setCustomDefect(bi.defectType); }
          }
          if (bi.defectDescription) setDefectDescription(bi.defectDescription);
          const ri = bi.resinInfo || {};
          if (ri.resinType) {
            const isPresetResin = RESIN_OPTIONS.some(g => g.options.includes(ri.resinType));
            if (isPresetResin) setResinType(ri.resinType);
            else { setResinType('기타 (직접 입력)'); setCustomResin(ri.resinType); }
          }
          if (ri.filler) setFiller(ri.filler);
          if (ri.fillerContent) setFillerContent(ri.fillerContent);
          if (ri.flameRetardant) setFlameRetardant(ri.flameRetardant);
          if (ri.flameRetardantThickness) setFlameRetardantThickness(ri.flameRetardantThickness);
          if (ri.flameRetardantType) setFlameRetardantType(ri.flameRetardantType);
          if (ri.resinDetail) setResinDetail(ri.resinDetail);
          if (ri.resinGrade) setResinGrade(ri.resinGrade);
          if (bi.settings) setSettings(prev => ({ ...prev, ...bi.settings }));
          if (bi.tempUnit === 'F' || bi.tempUnit === 'C') setTempUnit(bi.tempUnit);
          if (bi.advSettings) setAdvSettings(prev => ({ ...prev, ...bi.advSettings }));
          const mi = bi.moldInfo || {};
          if (mi.moldType) setMoldType(mi.moldType);
          if (mi.gateType) setGateType(mi.gateType);
          if (mi.cavities) setCavities(mi.cavities);
          if (mi.runnerType) setRunnerType(mi.runnerType);
          const pi = bi.productInfo || {};
          if (pi.weight) setWeight(pi.weight);
          if (pi.wallThicknessMin) setWallThicknessMin(pi.wallThicknessMin);
          if (pi.wallThicknessMax) setWallThicknessMax(pi.wallThicknessMax);
          if (pi.notes) setProductNotes(pi.notes);
        }
        // 결과 기록 알림에서 열렸으면 "04 결과 기록"으로 바로 간다.
        let toRecord = false;
        try { toRecord = sessionStorage.getItem(OPEN_RECORD_SS_KEY) === '1'; sessionStorage.removeItem(OPEN_RECORD_SS_KEY); } catch { /* ignore */ }
        setTimeout(() => {
          const target = toRecord ? document.getElementById('sheet-record') : null;
          (target ?? resultRef.current)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, toRecord ? 400 : 150);
      }
    } catch { /* ignore */ }
    // 폼 입력 복원 (리마운트/새로고침/토큰 리프레시·프로세스 킬 방어선, Part B — sessionStorage(v1)에
    // localStorage(v2)+TTL+사진(IndexedDB)까지 확장). 옛 v1 draft가 세션에 남아있으면 1회만 승계 후 제거.
    let restoredPhotosSkipped = isRecordRestore;
    try {
      const legacy = sessionStorage.getItem(FORM_SS_KEY);
      if (legacy && !localStorage.getItem(FORM_LS_KEY)) {
        const parsed = JSON.parse(legacy);
        safeLocalStorageSet(FORM_LS_KEY, JSON.stringify({ ...parsed, savedAt: Date.now() }));
      }
      sessionStorage.removeItem(FORM_SS_KEY);
    } catch { /* ignore */ }
    try {
      const savedForm = localStorage.getItem(FORM_LS_KEY);
      if (savedForm) {
        const f = JSON.parse(savedForm);
        const isExpired = typeof f.savedAt === 'number' && (Date.now() - f.savedAt > FORM_DRAFT_TTL_MS);
        if (isExpired) {
          localStorage.removeItem(FORM_LS_KEY);
          void clearDraftPhotos();
          restoredPhotosSkipped = true;
        } else if (!isRecordRestore) {
          if (f.defectType) setDefectType(f.defectType);
          if (f.customDefect) setCustomDefect(f.customDefect);
          if (f.defectDescription) setDefectDescription(f.defectDescription);
          if (f.resinType) setResinType(f.resinType);
          if (f.customResin) setCustomResin(f.customResin);
          if (f.filler) setFiller(f.filler);
          if (f.fillerContent) setFillerContent(f.fillerContent);
          if (f.flameRetardant) setFlameRetardant(f.flameRetardant);
          if (f.flameRetardantThickness) setFlameRetardantThickness(f.flameRetardantThickness);
          if (f.flameRetardantType) setFlameRetardantType(f.flameRetardantType);
          if (f.resinDetail) setResinDetail(f.resinDetail);
          if (f.resinGrade) setResinGrade(f.resinGrade);
          if (f.settings) setSettings(prev => ({ ...prev, ...f.settings }));
          if (f.advSettings) setAdvSettings(prev => ({ ...prev, ...f.advSettings }));
          if (f.moldType) setMoldType(f.moldType);
          if (f.gateType) setGateType(f.gateType);
          if (f.cavities) setCavities(f.cavities);
          if (f.runnerType) setRunnerType(f.runnerType);
          if (f.weight) setWeight(f.weight);
          if (f.wallThicknessMin) setWallThicknessMin(f.wallThicknessMin);
          if (f.wallThicknessMax) setWallThicknessMax(f.wallThicknessMax);
          if (f.productNotes) setProductNotes(f.productNotes);
        }
      }
    } catch { /* ignore */ }
    // 사진 draft 복원(Part B) — IndexedDB는 비동기라 별도로 처리. #54와 동일하게 복원 뷰
    // (molddoctor_restore)·TTL 만료 시에는 건드리지 않는다. 실패(시크릿 모드 등)는 조용히 무시
    // — 텍스트 draft만 살아있으면 된다.
    if (!restoredPhotosSkipped) {
      (async () => {
        try {
          const photos = await loadDraftPhotos();
          const toImageFile = async (p: { id: string; blob: Blob; mediaType: string }): Promise<ImageFile> => {
            const file = p.blob instanceof File ? p.blob : new File([p.blob], `draft-${p.id}.jpg`, { type: p.mediaType });
            const base64 = await fileToBase64(file);
            return { id: p.id, file, preview: `data:${p.mediaType};base64,${base64}`, base64, mediaType: p.mediaType };
          };
          const imgs = await Promise.all(photos.filter(p => p.kind === 'image').slice(0, 5).map(toImageFile));
          const drawings = await Promise.all(photos.filter(p => p.kind === 'drawing').slice(0, 3).map(toImageFile));
          if (imgs.length > 0) setImages(imgs);
          if (drawings.length > 0) setMoldDrawings(drawings);
        } catch { /* ignore */ }
        setDraftReady(true);
      })();
    } else {
      setDraftReady(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 작업표준 저장소(/ledger)에서 "[이 조건으로 AI 추정]" 클릭 시 프리필. molddoctor_restore와 달리
  // result/sessionId는 건드리지 않는다 — 완료된 결과 화면이 아니라 신규 추정 입력 폼을 그대로
  // 채워서 사용자가 검토 후 직접 제출하게 한다.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('molddoctor_ledger_prefill');
      if (!raw) return;
      sessionStorage.removeItem('molddoctor_ledger_prefill');
      const data = JSON.parse(raw);
      if (data.machineId) {
        setEstimateContext({ label: data.machineLabel || '', count: Number(data.standardCount) || 0 });
      }
      if (data.resinType) {
        const isPresetResin = RESIN_OPTIONS.some(g => g.options.includes(data.resinType));
        if (isPresetResin) setResinType(data.resinType);
        else { setResinType('기타 (직접 입력)'); setCustomResin(data.customResin || data.resinType); }
      }
      if (data.settings) setSettings(prev => ({ ...prev, ...data.settings }));
      if (data.advSettings) setAdvSettings(prev => ({ ...prev, ...data.advSettings }));
      if (data.photo?.base64) {
        const byteChars = atob(data.photo.base64);
        const byteNumbers = new Array(byteChars.length);
        for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
        const blob = new Blob([new Uint8Array(byteNumbers)], { type: data.photo.mediaType || 'image/jpeg' });
        const file = new File([blob], 'ledger-condition.jpg', { type: data.photo.mediaType || 'image/jpeg' });
        const id = `ledger-${Date.now()}`;
        setImages(prev => [...prev, {
          id, file,
          preview: `data:${data.photo.mediaType || 'image/jpeg'};base64,${data.photo.base64}`,
          base64: data.photo.base64,
          mediaType: data.photo.mediaType || 'image/jpeg',
        }].slice(0, 5));
      }
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 기록 화면 "이 조건으로 새로 추정" → 입력만 채운 새 폼(결과는 열지 않는다). 위 draft 복원보다 뒤에 둬서 이 값이 이긴다.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(REUSE_SS_KEY);
      if (!raw) return;
      sessionStorage.removeItem(REUSE_SS_KEY);
      const data = JSON.parse(raw) as { title?: string; input?: ReusableInput };
      if (data.input) applyReuse(data.title || '', data.input);
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 폼 상태를 localStorage에 디바운스 저장 (내용이 있을 때만) — 소실 방어선(Part B: 프로세스 킬도 방어).
  // 사진은 같은 디바운스로 IndexedDB에 통째로 스냅샷 저장(삭제된 사진이 안 남게 매번 clear 후 재기록).
  useEffect(() => {
    if (isRestoreViewRef.current) return;  // #54: 복원 뷰는 draft 저장 금지(역류 오염 방지)
    // 사진만 먼저 첨부하고 텍스트는 아직 안 쓴 경우도 저장 대상 — 사진 단독 소실을 막는다(Part B).
    const hasContent = !!(defectType || customDefect || defectDescription || resinType || images.length > 0 || moldDrawings.length > 0);
    if (!hasContent) return;
    const handle = setTimeout(() => {
      try {
        safeLocalStorageSet(FORM_LS_KEY, JSON.stringify({
          defectType, customDefect, defectDescription, resinType, customResin,
          filler, fillerContent, flameRetardant, flameRetardantThickness, flameRetardantType,
          resinDetail, resinGrade, settings, advSettings,
          moldType, gateType, cavities, runnerType,
          weight, wallThicknessMin, wallThicknessMax, productNotes,
          savedAt: Date.now(),
        }));
      } catch { /* quota/직렬화 실패 무시 */ }
      void replaceDraftPhotos([
        ...images.map((img, i) => ({ id: img.id, kind: 'image' as const, order: i, mediaType: img.mediaType, blob: img.file })),
        ...moldDrawings.map((img, i) => ({ id: img.id, kind: 'drawing' as const, order: i, mediaType: img.mediaType, blob: img.file })),
      ]);
    }, 400);
    return () => clearTimeout(handle);
  }, [defectType, customDefect, defectDescription, resinType, customResin,
      filler, fillerContent, flameRetardant, flameRetardantThickness, flameRetardantType,
      resinDetail, resinGrade, settings, advSettings,
      moldType, gateType, cavities, runnerType,
      weight, wallThicknessMin, wallThicknessMax, productNotes,
      images, moldDrawings]);

  // 수기 수지 필드(충전재·난연 등): 기본 접힘. 복원·샘플·자동채움으로 실제 값이 들어왔을 때만 펼친다.
  // 예전엔 수지만 골라도 펼쳐져 대부분 필요 없는 칸 5개가 늘어났다(2026-11-30 실사용 점검).
  useEffect(() => {
    if ((filler && filler !== '없음') || fillerContent || (flameRetardant && flameRetardant !== '없음') || resinDetail) {
      setManualResinOpen(true);
    }
  }, [filler, fillerContent, flameRetardant, resinDetail]);

  // '기타 (직접 입력)' 선택 시 입력 칸으로 자동 포커스
  useEffect(() => {
    if (defectType === '기타 (직접 입력)') customDefectInputRef.current?.focus();
  }, [defectType]);

  // 진단 진행 카드 표시 — isLoading을 관찰만 함(상태 머신 자체는 무접촉). 카드가 결과 도착 시
  // 100%까지 채운 뒤 스스로 닫히도록(onExitComplete) isLoading이 꺼진 뒤에도 잠깐 더 유지.
  useEffect(() => {
    if (isLoading) {
      setProgressVisible(true);
      setTimeout(() => progressCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
    }
  }, [isLoading]);

  // 그레이드명 → resolve-grade 자동 입력. 응답 enum을 폼 setter에 그대로 set(환각0: null이면 미채움).
  const handleAutoFillGrade = async () => {
    const grade = resinGrade.trim();
    if (!grade || gradeBusy) return;
    setGradeBusy(true);
    setGradeStatus(null);
    try {
      const res = await apiFetch('/api/resolve-grade', {
        method: 'POST',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ grade }),
      });
      if (res.status === 401) {
        openLogin();
        setManualResinOpen(true);
        setGradeStatus({ tone: 'warn', text: t('grade.err_unauth') });
        return;
      }
      if (res.status === 429) {
        setManualResinOpen(true);
        setGradeStatus({ tone: 'warn', text: t('grade.err_rate') });
        return;
      }
      if (!res.ok) {
        setManualResinOpen(true);
        setGradeStatus({ tone: 'warn', text: t('grade.err_fail') });
        return;
      }
      const data = await res.json();
      applyResolved(data); // null(미상)이면 환각0 처리
    } catch {
      setManualResinOpen(true);
      setGradeStatus({ tone: 'warn', text: t('grade.err_fail') });
    } finally {
      setGradeBusy(false);
    }
  };

  // resolve 결과를 폼에 적용 (작업1·작업3 공용). resinType=null이면 자동채움 금지(환각0).
  const applyResolved = (data: {
    resinType?: string | null; filler?: string; fillerContent?: string;
    flameRetardant?: string; flameRetardantType?: string; confidence?: string;
  } | null) => {
    if (!data || data.resinType == null) {
      setManualResinOpen(true);
      setGradeStatus({ tone: 'warn', text: t('grade.err_unknown') });
      return;
    }
    // enum 1:1 set. flameRetardantThickness·resinDetail·customResin 미손상.
    setResinType(data.resinType);
    if (typeof data.filler === 'string') setFiller(data.filler);
    setFillerContent(typeof data.fillerContent === 'string' ? data.fillerContent : '');
    if (typeof data.flameRetardant === 'string') setFlameRetardant(data.flameRetardant);
    if (typeof data.flameRetardantType === 'string') setFlameRetardantType(data.flameRetardantType);
    setManualResinOpen(true);
    setGradeStatus(data.confidence === 'low'
      ? { tone: 'warn', text: t('grade.warn_low') }
      : { tone: 'brand', text: t('grade.filled') });
  };

  // 포대 라벨 사진 OCR → 그레이드명 인식 + 자동채움 (extract-grade)
  const handleLabelImage = async (file: File) => {
    if (!file.type.startsWith('image/') || gradeImgBusy) return;
    setGradeImgBusy(true);
    setGradeStatus(null);
    try {
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve((e.target?.result as string).split(',')[1]);
        reader.readAsDataURL(file);
      });
      const res = await apiFetch('/api/extract-grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ image: { data: base64, mediaType: file.type } }),
      });
      if (res.status === 401) { openLogin(); setManualResinOpen(true); setGradeStatus({ tone: 'warn', text: t('grade.err_unauth') }); return; }
      if (res.status === 429) { setManualResinOpen(true); setGradeStatus({ tone: 'warn', text: t('grade.err_rate') }); return; }
      if (res.status === 413 || res.status === 415) { setGradeStatus({ tone: 'warn', text: t('grade.err_image') }); return; }
      if (!res.ok) { setGradeStatus({ tone: 'warn', text: t('grade.err_fail') }); return; }
      const data = await res.json(); // { ocr, resolved, cached }
      const gname = typeof data?.ocr?.gradeName === 'string' ? data.ocr.gradeName : '';
      if (gname) setResinGrade(gname); // 인식한 그레이드명 표시
      if (data?.resolved && data.resolved.resinType != null) {
        applyResolved(data.resolved);
      } else if (gname) {
        setManualResinOpen(true);
        setGradeStatus({ tone: 'warn', text: t('grade.err_unknown') });
      } else {
        setManualResinOpen(true);
        setGradeStatus({ tone: 'warn', text: t('grade.err_photo') });
      }
    } catch {
      setGradeStatus({ tone: 'warn', text: t('grade.err_fail') });
    } finally {
      setGradeImgBusy(false);
    }
  };

  const processFile = useCallback(async (file: File): Promise<ImageFile | null> => {
    if (!file.type.startsWith('image/')) return null;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        const dataUrl = e.target?.result as string;
        const rawBase64 = dataUrl.split(',')[1];
        const scaled = await downscaleImageClient(rawBase64, 1568, 0.82, file.type);
        if (scaled == null) { setError(t('img.decode_failed')); resolve(null); return; }  // HEIC 등 디코드 실패 → 오라벨 전송 대신 거부+안내
        resolve({
          id: Math.random().toString(36).slice(2),
          file,
          preview: `data:image/jpeg;base64,${scaled}`,
          base64: scaled,
          mediaType: 'image/jpeg',
        });
      };
      reader.readAsDataURL(file);
    });
  }, [t]);

  // 금형 도면 PDF 전용 처리 — 다운스케일 금지(이미지 아님). preview:''가 기존 PDF 칩 UI를 트리거.
  const processDrawingPdf = useCallback(async (file: File): Promise<ImageFile | null> => {
    if (file.type !== 'application/pdf') return null;
    const MAX_DRAWING_PDF = 2.5 * 1024 * 1024;   // 2.5MB (base64 ~1.37배 팽창 → 서버 413 페이로드 천장 4.4MB 정합, 도면+사진 동시 여유)
    if (file.size > MAX_DRAWING_PDF) {
      setError(locale === 'en'
        ? 'The drawing PDF is too large (max 2.5MB). Please compress and attach again.'
        : '도면 PDF가 너무 큽니다 (최대 2.5MB). 파일을 줄여 다시 첨부해주세요.');
      return null;
    }
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        const rawBase64 = dataUrl?.split(',')[1] ?? '';
        if (!rawBase64) { resolve(null); return; }
        resolve({
          id: Math.random().toString(36).slice(2),
          file,
          preview: '',
          base64: rawBase64,
          mediaType: 'application/pdf',
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }, [locale]);

  const addMoldDrawings = useCallback(async (files: FileList | File[]) => {
    const all = Array.from(files);
    const accepted = all.filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (accepted.length < all.length) setError(t('step4.drawing_unsupported'));   // CAD 등 미지원 파일 거부 안내(무음 폐기 금지)
    const processed = await Promise.all(
      accepted.map(f => f.type === 'application/pdf' ? processDrawingPdf(f) : processFile(f))
    );
    const valid = processed.filter(Boolean) as ImageFile[];
    setMoldDrawings(prev => [...prev, ...valid].slice(0, 3));
  }, [processFile, processDrawingPdf, t]);

  // 사진→불량유형 AI 제안(보조 기능: 크레딧 무차감)
  // 무검출은 조용히 무시, 단 시스템 오류(키 한도/네트워크)는 사용자에게 표시
  const classifyDefect = useCallback(async (img: ImageFile) => {
    setIsClassifying(true);
    setClassifyError(false);
    setClassifyNeedsLogin(false);
    try {
      const res = await apiFetch('/api/classify-defect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ image: { data: img.base64, mediaType: img.mediaType } }),
      });
      if (res.status === 401) {
        // 비로그인 — 시스템 오류가 아니므로 "일시적으로 할 수 없다"가 아니라 로그인 안내를 띄운다.
        setClassifyNeedsLogin(true);
        return;
      }
      if (!res.ok) {
        // 시스템 오류(예: 400 usage limit, 429, 5xx) — 조용히 삼키지 말고 표시
        console.warn('[classify-defect] non-ok status:', res.status);
        setClassifyError(true);
        return;
      }
      const data = await res.json();
      const en = typeof data?.defect_type?.en === 'string' ? data.defect_type.en.trim() : '';
      if (!en || data?.confidence === 'low') return;   // 무검출/저신뢰 = 정상 무시(오류 아님)
      const matched = DEFECT_TYPES.find(d => d.includes(en));
      if (matched) { setDefectType(matched); setAiSuggested(true); }
    } catch (e) {
      console.warn('[classify-defect] request failed:', e);
      setClassifyError(true);
    } finally {
      setIsClassifying(false);
    }
  }, []);

  const addImages = useCallback(async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    const processed = await Promise.all(fileArray.map(processFile));
    const valid = processed.filter(Boolean) as ImageFile[];
    setImages(prev => [...prev, ...valid].slice(0, 5));
    if (valid.length > 0) void hapticImpactLight();
    // 유형 미선택 상태에서 첫 사진이면 AI 제안 호출(사용자 선택은 존중)
    if (valid.length > 0 && !defectType) void classifyDefect(valid[0]);
  }, [processFile, defectType, classifyDefect]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    addImages(e.dataTransfer.files);
  }, [addImages]);

  const handlePaste = useCallback((e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length === 0) return;
    if (openSection === 3) addSettingsImages(imageFiles); // 셋팅 OCR (멀티 누적) — Step3 열림 시
    else addImages(imageFiles);                            // 불량 (기존)
  }, [addImages, openSection, addSettingsImages]);

  useEffect(() => {
    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [handlePaste]);

  const setSetting = (key: string, value: string) => {
    setSettings(prev => ({ ...prev, [key]: value }));
    setExtractedFields(prev => { const n = new Set(prev); n.delete(key); return n; });
  };
  const setAdvSetting = (key: string, value: string) => {
    setAdvSettings(prev => ({ ...prev, [key]: value }));
  };

  const loadSample = (idx: number) => {
    const d = SAMPLE_CASES[idx];
    setDefectType(d.defectType);
    setDefectDescription(locale === 'en' ? d.defectDescriptionEn : d.defectDescription);
    setResinType(d.resinType);
    setFiller(d.filler);
    setFillerContent(d.fillerContent);
    setFlameRetardant(d.flameRetardant);
    setFlameRetardantThickness(d.flameRetardantThickness);
    setFlameRetardantType(d.flameRetardantType);
    setResinDetail(d.resinDetail);
    setResinGrade(d.resinGrade);
    setSettings({
      nozzleTemp: d.nozzleTemp, zone1Temp: d.zone1Temp,
      zone2Temp: d.zone2Temp, zone3Temp: d.zone3Temp, zone4Temp: d.zone4Temp,
      moldTempFixed: d.moldTempFixed, moldTempMoving: d.moldTempMoving,
      injPressure1: d.injPressure1, holdPressure: d.holdPressure,
      injSpeed1: d.injSpeed1, injSpeed2: d.injSpeed2,
      holdTime: d.holdTime, coolTime: d.coolTime, injTime: d.injTime,
      metering: d.metering, cushion: d.cushion, backPressure: d.backPressure,
      screwRpm: d.screwRpm, clampForce: d.clampForce,
      pressureUnit: d.pressureUnit ?? 'bar',
    });
    setMoldType(d.moldType);
    setGateType(d.gateType);
    setCavities(d.cavities);
    setRunnerType(d.runnerType);
    setWeight(d.weight);
    setWallThicknessMin(d.wallThicknessMin);
    setWallThicknessMax(d.wallThicknessMax);
    // 샘플은 사진을 제공하지 않는다 — 로드 전 이미 올라와 있던 사진이 있으면 데모 기준값에
    // 그대로 박혀 무로그인 사용자가 서버 판정(images 없어야 함)에서 401을 맞는 사고가 났었다.
    // 반드시 비운다(D항 엣지케이스 실측). setState는 비동기라 images/moldDrawings state를 그대로
    // imageIdentity에 넘기면 리셋 전 값을 읽으므로, 기준값은 imageIdentity([])로 명시한다.
    setImages([]);
    setMoldDrawings([]);
    // 샘플 로드는 폼을 통째로 갈아엎으므로 설비에서 넘어온 컨텍스트는 더 이상 유효하지 않다(D1).
    setEstimateContext(null);
    setSampleSettingsSnap(JSON.stringify({ nozzleTemp: d.nozzleTemp, zone1Temp: d.zone1Temp, zone2Temp: d.zone2Temp, moldTempFixed: d.moldTempFixed, injPressure1: d.injPressure1, holdPressure: d.holdPressure, injSpeed1: d.injSpeed1, holdTime: d.holdTime, coolTime: d.coolTime }));
    setPreflightWarn(null);
    setDemoSnapshot(JSON.stringify({
      defectType: d.defectType, resinType: d.resinType,
      nozzleTemp: d.nozzleTemp, zone1Temp: d.zone1Temp, zone2Temp: d.zone2Temp,
      moldTempFixed: d.moldTempFixed, injPressure1: d.injPressure1, holdPressure: d.holdPressure,
      injSpeed1: d.injSpeed1, holdTime: d.holdTime, coolTime: d.coolTime,
      images: imageIdentity([]),
    }));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 샘플 데모 판정 스냅샷 — 제출 시 isDemo 판정과 하단 바 안내 문구가 같은 기준을 쓴다.
  const buildSnapshot = () => JSON.stringify({
    defectType, resinType,
    nozzleTemp: settings.nozzleTemp, zone1Temp: settings.zone1Temp, zone2Temp: settings.zone2Temp,
    moldTempFixed: settings.moldTempFixed, injPressure1: settings.injPressure1, holdPressure: settings.holdPressure,
    injSpeed1: settings.injSpeed1, holdTime: settings.holdTime, coolTime: settings.coolTime,
    // 샘플 로드 후 사진만 교체하는 우회 차단 — 이미지가 달라지면 스냅샷도 달라져 isDemo가 false로 떨어진다.
    images: imageIdentity(images),
  });
  const demoReady = demoSnapshot !== null && buildSnapshot() === demoSnapshot;

  const handleDiagnose = async () => {
    // 검증 실패 시 조용한 무반응 금지 — 해당 입력칸 아래에 안내하고 그 섹션으로 스크롤
    // 필수: 불량 정보(유형·설명·이미지 중 최소 1개). 섹션1 입력 소실 시 빈 채로 제출되어 오진되는 것을 차단.
    const effectiveDefect = defectType === '기타 (직접 입력)' ? customDefect : defectType;
    if (!effectiveDefect && !defectDescription.trim() && images.length === 0) {
      setFieldError('defect');
      goToSection(1);
      return;
    }
    const effectiveResin = resinType === '기타 (직접 입력)' ? customResin : resinType;
    if (!effectiveResin) {
      setFieldError('resin');
      goToSection(2);
      return;
    }
    setFieldError(null);
    const currentSnapshot = buildSnapshot();
    const isDemo = demoSnapshot !== null && currentSnapshot === demoSnapshot;

    // 단위 착오 점검(모든 라운드, 로그인 확인보다 먼저: 크레딧과 무관하고 로그인 전에 바로잡는 편이 낫다). 10·11월 기록 17건 중 6건이 °F를 °C로, psi를 bar로, kgf/cm²를 MPa로 넣은 값이었다.
    if (!isDemo && !preflightAcceptedRef.current) {
      const issues = checkUnits(settings, tempUnit, settings.pressureUnit);
      if (issues.length) {
        setUnitIssues(issues);
        setPreflightWarn('units');
        setTimeout(() => preflightRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
        return;
      }
    }
    if (!user && !isDemo) {
      // 구글로 바로 보내지 않고 로그인 창(구글·애플·이메일)을 연다. 로그인 후엔 이 화면으로 돌아오고,
      // 입력하던 내용은 폼 임시저장(Part B)이 복원한다.
      setError(t('auth.login_required'));
      try { sessionStorage.setItem(PENDING_SUBMIT_KEY, String(Date.now())); } catch { /* 저장 불가 — 로그인 후 다시 누르면 된다 */ }
      openLogin();
      return;
    }
    // 유료 첫 추정에서만 점검(데모·후속 라운드 제외). "그대로 추정"을 누르면 한 번 통과시킨다.
    if (!isDemo && round === 1 && !preflightAcceptedRef.current) {
      const currentSettingsSnap = JSON.stringify({ nozzleTemp: settings.nozzleTemp, zone1Temp: settings.zone1Temp, zone2Temp: settings.zone2Temp, moldTempFixed: settings.moldTempFixed, injPressure1: settings.injPressure1, holdPressure: settings.holdPressure, injSpeed1: settings.injSpeed1, holdTime: settings.holdTime, coolTime: settings.coolTime });
      const hasAnySetting = Object.entries(settings).some(([k, v]) => k !== 'pressureUnit' && String(v).trim() !== '');
      // 세션 스냅샷뿐 아니라 예시 값 자체와도 비교한다 — 새로고침·재방문으로 임시저장이 복원되면 스냅샷이 비어
      // 경고가 빠졌다(10월 가입자 U7: PC/ABS를 PA66 예시의 노즐 285°C로 판정).
      const isSampleSnap = (sampleSettingsSnap !== null && currentSettingsSnap === sampleSettingsSnap)
        || SAMPLE_CASES.some(d => JSON.stringify({ nozzleTemp: d.nozzleTemp, zone1Temp: d.zone1Temp, zone2Temp: d.zone2Temp, moldTempFixed: d.moldTempFixed, injPressure1: d.injPressure1, holdPressure: d.holdPressure, injSpeed1: d.injSpeed1, holdTime: d.holdTime, coolTime: d.coolTime }) === currentSettingsSnap);
      const warn = isSampleSnap ? 'sample' : (!hasAnySetting ? 'empty' : null);
      if (warn) {
        setPreflightWarn(warn);
        setTimeout(() => preflightRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
        return;
      }
    }
    preflightAcceptedRef.current = false;
    setPreflightWarn(null);
    setIsLoading(true);
    setError('');
    setResult(null);
    void hapticImpactLight();

    try {
      // 요청 전 id 선발급(call-interruption-data-loss-fix-v1 Part A) — 서버가 정상 성공 시
      // 이 id로 diagnosis_records를 선제 upsert하므로, 응답 수신 후 클라가 만드는 record.id도
      // 동일 값을 써야 onConflict(user_id, client_id)로 자연 병합된다(중복 0).
      const clientId = crypto.randomUUID();
      const isFollowUp = round > 1 && previousDiagnosis !== null;
      const payload = {
        client_id: clientId,
        defectType: defectType === '기타 (직접 입력)' ? customDefect : defectType,
        // 사진 자동 분류가 채운 값인지 알린다. 서버는 'ai'일 때 사진 전체와 설명으로 유형 후보를 다시 확인한다.
        defectTypeSource: aiSuggested && defectType ? 'ai' : 'user',
        defectDescription,
        resinInfo: {
          resinType: resinType === '기타 (직접 입력)' ? customResin : resinType,
          filler, fillerContent, flameRetardant, flameRetardantThickness, flameRetardantType, resinDetail, resinGrade,
        },
        settings,
        advSettings,
        pressureUnit: settings.pressureUnit,
        tempUnit,
        moldInfo: { moldType, gateType, cavities, runnerType },
        productInfo: { weight, wallThicknessMin, wallThicknessMax, notes: productNotes },
        // 서버 한도는 5장(초과 시 413). 후속 라운드에서 기존+새 사진이 5장을 넘으면 가장 오래된 것부터 뺀다.
        images: [...images, ...followUpImages].slice(-5).map(img => ({ data: img.base64, mediaType: img.mediaType })),
        moldDrawings: moldDrawings.map(img => ({ data: img.base64, mediaType: img.mediaType })),
        locale,
        ...(isFollowUp && {
          isFollowUp: true,
          round,
          previousDiagnosis,
          actionsTaken: followUpActions,
          changeDescription: followUpChange + (followUpNotes ? `\n${followUpNotes}` : ''),
        }),
      };

      const res = await apiFetch('/api/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(isDemo ? {} : await authHeaders()) },
        body: JSON.stringify({ ...payload, isDemo }),
      });

      if (!isDemo) {
        if (res.status === 401) { setError(t('auth.login_required')); openLogin(); return; }
        if (res.status === 402) { setError(t('credit.insufficient')); router.push('/pricing'); return; }
      }
      if (!res.ok) {
        let errMsg = t('err.estimate_fail');
        try { const err = await res.json(); errMsg = err.error || errMsg; } catch { /* ignore */ }
        throw new Error(errMsg);
      }

      const diagnosisTier = (res.headers.get('X-Diagnosis-Tier') || 'simple') as 'simple' | 'complex';
      const diagnosisRound = Number(res.headers.get('X-Diagnosis-Round') || round);
      const newSessionId = res.headers.get('X-Session-Id');   // 데모는 null
      setSessionId(newSessionId);   // 데모면 null → 팔로업 비활성
      const creditHeader = res.headers.get('X-Credit-Balance');
      if (creditHeader !== null) setCredits(Number(creditHeader));

      const data = await res.json();
      data.tier = diagnosisTier;
      data.round = diagnosisRound;
      if (newSessionId) data.session_id = newSessionId;
      setResult(data);
      setResultMachineContext(estimateContext);   // D1: 이 결과 1건에만 배지 고정
      setEstimateContext(null);                   // pending 소진 → 다음 제출엔 안 따라붙음
      void hapticSuccess();
      setShowFollowUpForm(false);
      // 추정 성공 → 폼 방어선 스냅샷 클리어 (다음 방문 시 stale 복원 방지, 사진도 함께).
      // 결과 없음(판독 불가·불량 미검출·정보 부족)·파싱 실패 응답이면 지우지 않는다. 재시도할 때
      // 입력이 남아 있어야 하는데, 예전엔 여기서 지워져 "다시 추정하기"가 빈 폼이 됐다.
      const noResultType = ['Image_Unreadable', 'No_Defect_Detected', 'Insufficient_Input'].includes(data?.defect_type?.en);
      if (!noResultType && !data?.raw_response) {
        try { localStorage.removeItem(FORM_LS_KEY); } catch { /* ignore */ }
        void clearDraftPhotos();
      }

      if (round > 1) {
        setFollowUpHistory(prev => [
          ...prev.filter(h => h.round < diagnosisRound),
          { round: diagnosisRound - 1, timestamp: new Date().toISOString(), changeDescription: followUpChange },
        ]);
      }

      setDiagnosisId(clientId);
      // 예시(데모) 결과는 기록에 넣지 않는다. 넣으면 다음 방문에 "지난 추정 결과는?" 카드가 예시를 묻는다.
      if (!isDemo) try {
        const raw = typeof window !== 'undefined' ? localStorage.getItem('diagnoseHistory') : null;
        const history = JSON.parse(raw || '[]');
        // 썸네일을 저장 전에 생성해 record에 포함 → 로컬·클라우드 저장이 사진과 원자적.
        // (기존: 초기 저장엔 사진 없이 올린 뒤 비동기 patch로만 클라우드에 추가 → race/이탈로 유실)
        const beforePhoto = images.length > 0
          ? await downscaleImageClient(images[0].base64, 400, 0.75, images[0].mediaType)
          : null;
        const record = {
          ...data,
          timestamp: new Date().toISOString(),
          id: clientId,
          ...(beforePhoto ? { beforePhoto } : {}),
          round: diagnosisRound,
          kbVersion: data.kbVersion,
          promptVersion: data.promptVersion,
          beforeResin: resinType === '기타 (직접 입력)' ? customResin : resinType,
          beforeSettings: { ...settings },
          beforeInput: {
            defectType: defectType === '기타 (직접 입력)' ? customDefect : defectType,
            defectDescription,
            resinInfo: {
              resinType: resinType === '기타 (직접 입력)' ? customResin : resinType,
              filler, fillerContent, flameRetardant, flameRetardantThickness, flameRetardantType, resinDetail, resinGrade,
            },
            settings: { ...settings },
            advSettings: { ...advSettings },
            pressureUnit: settings.pressureUnit,
            tempUnit,
            moldInfo: { moldType, gateType, cavities, runnerType },
            productInfo: { weight, wallThicknessMin, wallThicknessMax, notes: productNotes },
            locale,
          },
        };
        history.unshift(record);
        const trimmed = history.slice(0, 20);
        if (!safeLocalStorageSet('diagnoseHistory', JSON.stringify(trimmed))) {
          // QuotaExceeded: retry without images
          trimmed.forEach((r: Record<string, unknown>) => { delete r.beforePhoto; delete r.afterPhoto; });
          safeLocalStorageSet('diagnoseHistory', JSON.stringify(trimmed));
        }
        // 서버 동기화 (로그인 시) — record.beforePhoto 포함되어 before_photo가 원자적으로 저장됨. localStorage는 폴백.
        if (user) { void saveDiagnosisRecord(record as unknown as HistoryRecord, user.id); }
      } catch { /* ignore */ }

      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    } catch (err) {
      const isNetworkErr = err instanceof TypeError || (err instanceof Error && /fetch/i.test(err.message));
      setError(isNetworkErr ? t('err.network') : (err instanceof Error ? err.message : t('err.estimate_error')));
    } finally {
      setIsLoading(false);
    }
  };

  // 로그인 게이트에서 막혔던 제출을 로그인 직후 이어서 실행 — 사용자가 "시작"을 두 번 누르지 않게 한다.
  // 임시저장 복원(사진 포함)이 끝난 뒤에만 실행하고, 단위·빈 셋팅 점검은 handleDiagnose 안에서 그대로 거친다.
  useEffect(() => {
    if (!user || !draftReady || result || isLoading) return;
    let at = 0;
    try {
      at = Number(sessionStorage.getItem(PENDING_SUBMIT_KEY) || 0);
      sessionStorage.removeItem(PENDING_SUBMIT_KEY);
    } catch { return; }
    if (!at || Date.now() - at > PENDING_SUBMIT_TTL_MS) return;
    setError('');
    void handleDiagnose();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, draftReady]);

  // 로그인 없이 로그인 창을 닫으면 대기 중인 제출을 취소한다(나중에 따로 로그인했을 때 갑자기 제출되지 않게).
  const userRef = useRef(user);
  userRef.current = user;
  const handleAuthClose = () => {
    setAuthOpen(false);
    setTimeout(() => {
      if (!userRef.current) {
        try { sessionStorage.removeItem(PENDING_SUBMIT_KEY); } catch { /* ignore */ }
        clearAuthReturn(); // 로그인 없이 닫았으면 복귀 경로도 지운다(다음 로그인에 엉뚱한 화면으로 가지 않게)
      }
    }, 1500);
  };

  const handleSavePDF = async () => {
    if (!result) return;
    // 모든 섹션 강제 펼침 후 캡처 (finally에서 반드시 해제 → 사용자 펼침 상태 복원)
    setPdfExporting(true);
    // React 리렌더 + 레이아웃 반영 대기(2프레임)
    await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    try {
      const { default: html2canvas } = await import('html2canvas-pro');
      const { jsPDF } = await import('jspdf');
      const el = resultRef.current;
      if (!el) return;
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const M = 6;                         // 여백(mm)
      const GAP = 4;                       // 블록 간 간격(mm)
      const imgW = pageW - M * 2;
      const pageAvail = pageH - M * 2;     // 한 페이지 가용 높이
      let y = M;

      const placeBlock = async (node: HTMLElement): Promise<void> => {
        const canvas = await html2canvas(node, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
        if (!canvas.width || !canvas.height) return;
        const imgH = (canvas.height * imgW) / canvas.width;

        // (a) 한 페이지에 드는 블록: 남은 공간에 안 들어가면 새 페이지 → 통째 배치
        if (imgH <= pageAvail) {
          if (y + imgH > pageH - M) { pdf.addPage(); y = M; }
          pdf.addImage(canvas.toDataURL('image/png'), 'PNG', M, y, imgW, imgH);
          y += imgH + GAP;
          return;
        }

        // (b) 페이지보다 큰 블록: 직계 자식으로 재귀 분할(픽셀 슬라이싱 회피)
        const kids = Array.from(node.children).filter(
          (c): c is HTMLElement => c instanceof HTMLElement && c.offsetHeight > 0
        );
        if (kids.length > 1) {
          for (const kid of kids) await placeBlock(kid);
          return;
        }

        // (c) 더 못 쪼개는 단일 거대 블록(희귀): 최후의 픽셀 슬라이싱
        if (y > M) { pdf.addPage(); y = M; }
        const data = canvas.toDataURL('image/png');
        let pos = M;
        let left = imgH;
        pdf.addImage(data, 'PNG', M, pos, imgW, imgH);
        left -= (pageH - M - pos);
        while (left > 0) {
          pdf.addPage();
          pos = M - (imgH - left);
          pdf.addImage(data, 'PNG', M, pos, imgW, imgH);
          left -= (pageH - M * 2);
        }
        pdf.addPage();
        y = M;
      };

      // 마커가 하나도 없으면 기존 단일 캡처 폴백(안전)
      const blocks = Array.from(el.querySelectorAll<HTMLElement>('[data-pdf-block]'));
      const target: HTMLElement[] = blocks.length ? blocks : [el];
      for (const block of target) await placeBlock(block);

      await savePdf(pdf, `mold-doctor-${result.defect_type.en.replace(/\s/g, '-')}-${Date.now()}.pdf`, t('share.pdf_title')); // 앱은 공유 창
    } catch (e) {
      console.error('PDF save failed:', e);
      alert(t('err.pdf_error'));
    } finally {
      setPdfExporting(false);
    }
  };

  const handleResolved = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // afterSettings는 결과 패널에서 사용자가 "지금 사출기 조건"으로 확인한 값만 들어온다(growth P0).
  // 예전에는 조치 전 입력 폼(settings)을 그대로 복사해, 불량을 만든 조건이 작업표준이 될 수 있었다.
  const handleResolvedWithStatus = async (status: string, memo: string, afterPhoto?: string, afterSettings?: Record<string, string>): Promise<boolean> => {
    if (!diagnosisId) return false;
    void cancelOutcomeReminder(diagnosisId); // 기록했으면 다음 날 알림은 필요 없다
    let savedLocally = false;
    const resolvedAt = new Date().toISOString();
    try {
      const raw = typeof window !== 'undefined' ? localStorage.getItem('diagnoseHistory') : null;
      const history = JSON.parse(raw || '[]');
      const idx = history.findIndex((h: { id: string }) => h.id === diagnosisId);
      if (idx !== -1) {
        history[idx].resolved = status;
        history[idx].resolvedAt = resolvedAt;
        if (memo) history[idx].resolvedMemo = memo;
        if (afterSettings) history[idx].afterSettings = afterSettings;
        if (afterPhoto) history[idx].afterPhoto = afterPhoto;
        if (!safeLocalStorageSet('diagnoseHistory', JSON.stringify(history))) {
          // QuotaExceeded: 사진 없이 재시도
          if (afterPhoto) delete history[idx].afterPhoto;
          safeLocalStorageSet('diagnoseHistory', JSON.stringify(history));
        }
        setHistoryCount(history.length);
        savedLocally = true;
      }
    } catch { /* ignore */ }
    // 서버 동기화(로그인 시)는 로컬 사본 유무와 무관하게 한다. 다른 기기·로그아웃 후 복원한 기록은
    // 로컬에 없지만 서버에는 있으므로, 로컬 조건에 묶여 있으면 기록이 서버에도 남지 않았다.
    let savedServer = false;
    if (user) {
      savedServer = await updateResolution(diagnosisId, user.id, {
        resolved: status,
        resolvedAt,
        ...(memo ? { resolvedMemo: memo } : {}),
        ...(afterSettings ? { afterSettings } : {}),
        ...(afterPhoto ? { afterPhoto } : {}),
      });
    }
    // 인앱 리뷰 요청(in-app-review-v1) — 작업표준 저장 등 위 로직 완료 후, "완전 해결"(만족 확인)일 때만.
    // 부분개선·미해결에서는 호출하지 않는다(불만족 사용자에게 리뷰 요청은 역효과). 웹·30일 가드·실패
    // 무시는 requestInAppReviewIfEligible 내부에서 처리 — 실패해도 이 흐름에 영향 없음.
    if (status === 'solved') void requestInAppReviewIfEligible();
    return user ? savedServer : savedLocally;
  };

  // 결과 없음 화면에서 "다시 입력": 결과를 비우고 해당 입력 섹션을 연다(하단 제출 바가 다시 보인다).
  const handleRetryInput = (section: number) => {
    setResult(null);
    setOpenSection(section);
    setTimeout(() => window.scrollTo({ top: 0, behavior: 'smooth' }), 50);
  };

  // 결과·샘플 끝 "새 불량으로 추정": 입력을 비운 새 폼으로 시작한다.
  const handleNewEstimate = () => {
    try { localStorage.removeItem(FORM_LS_KEY); } catch { /* ignore */ }
    void clearDraftPhotos().finally(() => {
      // 같은 페이지를 쿼리 없이 다시 연다(복원·딥링크 프리필이 다시 걸리지 않게). 앱 로컬 번들 경로도 유지된다.
      window.location.replace(window.location.pathname);
    });
  };

  const handleStartFollowUp = () => {
    if (!result) return;
    const actions: ActionTaken[] = result.recommendations.map(rec => ({
      recommendation: `${rec.parameter}: ${rec.current} → ${rec.recommended}`,
      done: false,
      result: '',
    }));
    setPreviousDiagnosis({ causes: result.causes, recommendations: result.recommendations });
    setFollowUpActions(actions);
    setFollowUpChange('');
    setFollowUpNotes('');
    setFollowUpImages([]);
    setShowFollowUpForm(true);
    setRound(prev => prev + 1);
    setTimeout(() => followUpFormRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
  };

  const handleFollowUpSubmit = async () => {
    await handleDiagnose();
  };

  const addFollowUpImages = useCallback(async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    const processed = await Promise.all(fileArray.map(processFile));
    const valid = processed.filter(Boolean) as ImageFile[];
    setFollowUpImages(prev => [...prev, ...valid].slice(0, 5));
  }, [processFile]);

  const inputCls = "ui-input";
  const labelCls = "ui-label";
  const selectCls = "ui-input ui-select";
  // "더 입력하기" 안에 들어간 값 개수(접혀 있어도 입력값이 있다는 걸 보여 준다).
  const moreCount =
    Object.entries(settings).filter(([k, v]) => k !== 'pressureUnit' && !KEY_SETTING_KEYS.includes(k) && String(v ?? '').trim() !== '').length
    + Object.values(advSettings).filter((v) => { const x = String(v ?? '').trim(); return x !== '' && x !== '없음'; }).length
    + [moldType, gateType, cavities, runnerType, weight, wallThicknessMin, wallThicknessMax, productNotes].filter((v) => String(v ?? '').trim() !== '').length
    + moldDrawings.length;
  const settingInputCls = (key: string) => extractedFields.has(key)
    ? "w-full bg-brand-tint border border-[var(--brand-border)] rounded-lg px-3 py-3 text-base text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-brand focus:border-[var(--brand-border)] min-h-[var(--touch-min)]"
    : "w-full bg-surface-sunken border border-border rounded-lg px-3 py-3 text-base text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-brand focus:border-[var(--brand-border)] min-h-[var(--touch-min)]";

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-4 py-6 sm:py-8">
      <div className="max-w-3xl mx-auto mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[length:var(--text-h2)] sm:text-3xl font-black text-ink leading-tight">{t('diagnose.title')}</h1>
          <p className="hidden sm:block text-muted text-base mt-1">{t('diagnose.subtitle')}</p>
        </div>
        {!result && SAMPLE_CASES.length === 1 && (
          <button
            type="button"
            onClick={() => loadSample(0)}
            title={`${SAMPLE_CASES[0].label} · ${t(SAMPLE_CASES[0].defectTypeKey)}`}
            className="shrink-0 min-h-[var(--touch-min)] px-3 rounded-[4px] border border-dashed border-border-strong bg-surface text-[length:var(--text-body)] font-bold text-brand-ink hover:bg-brand-tint"
          >
            {t('form.try_example')} ›
          </button>
        )}
      </div>

      {/* 지난 기록 진입점 — 로그인 상태에서 1건 이상 있을 때만 노출(공용 기기 프라이버시) */}
      {user && historyCount > 0 && (
        <div className="mb-4 flex items-center justify-between bg-brand-tint border border-[var(--brand-border)] rounded-xl px-4 py-3">
          <span className="text-brand-ink text-sm font-semibold flex items-center gap-1.5">
            <IconClipboard size={16} className="shrink-0" /> {t('history.recent_n')} {historyCount}{locale === 'en' ? '' : '건'}
          </span>
          <Link href="/history"
            className="text-brand-ink text-sm font-bold hover:underline min-h-[44px] flex items-center">
            {t('history.view_all')} →
          </Link>
        </div>
      )}

      {/* Sample cases (여러 개일 때만 카드로) */}
      {SAMPLE_CASES.length > 1 && (
      <div className="mb-6 bg-surface border border-border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <svg className="w-4 h-4 text-brand-ink/60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <span className="text-faint font-semibold text-sm">{t('diagnose.sample_title')}</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 sm:flex-wrap sm:overflow-visible sm:mx-0 sm:px-0">
          {SAMPLE_CASES.map((c, i) => (
            <button
              key={i}
              type="button"
              onClick={() => loadSample(i)}
              className="shrink-0 bg-surface-sunken hover:bg-brand-tint text-muted hover:text-brand-ink border border-border hover:border-[var(--brand-border)] px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap min-h-[44px] flex items-center"
            >
              {c.label} · {t(c.defectTypeKey)}
            </button>
          ))}
        </div>
      </div>
      )}

      {!result && <div className="max-w-3xl mx-auto mb-4"><OutcomeNudge /></div>}

      {/* 지난 조건으로 시작 — 작업표준 설비·최근 추정 칩. 누르면 수지·셋팅·금형/제품만 채운다. */}
      {!result && (reuseApplied || reuseSources.length > 0) && (
        <div className="max-w-3xl mx-auto mb-3">
          {reuseApplied ? (
            <div role="status" className="flex items-center gap-2 border border-[var(--ok-border)] bg-[var(--ok-bg)] rounded-[4px] pl-3 pr-1">
              <span className="min-w-0 flex-1 py-2 text-[length:var(--text-body)] text-ink">
                <b className="font-extrabold">✓ {t('reuse.applied').replace('{name}', reuseApplied.title)}</b>
                <span className="text-muted"> · {t('reuse.applied_hint')}</span>
              </span>
              <button
                type="button"
                onClick={reuseApplied.undo}
                className="shrink-0 min-h-[var(--touch-min)] px-3 text-[length:var(--text-body)] font-bold text-brand-ink"
              >
                {t('reuse.undo')}
              </button>
            </div>
          ) : (
            <>
              <div className="text-[length:var(--text-label)] font-extrabold text-muted mb-1.5">{t('reuse.title')}</div>
              <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
                {reuseSources.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => applyReuse(src.title, src.input)}
                    className="shrink-0 max-w-[220px] min-h-[56px] text-left px-3 py-1.5 rounded-[4px] border border-border-strong bg-surface hover:bg-brand-tint hover:border-[var(--brand-border)] transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <span className={`shrink-0 font-mono text-[length:var(--text-label)] font-bold px-1 rounded-[2px] leading-5 ${src.kind === 'machine' ? 'bg-ink text-on-brand' : 'bg-surface-sunken text-muted border border-border'}`}>
                        {t(src.kind === 'machine' ? 'reuse.tag_machine' : 'reuse.tag_recent')}
                      </span>
                      <span className="truncate text-[length:var(--text-body)] font-extrabold text-ink">{src.title}</span>
                    </span>
                    <span className="block truncate text-[length:var(--text-label)] text-faint font-semibold mt-0.5">
                      {[src.sub, t('reuse.filled_n').replace('{n}', String(src.filled))].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className={`space-y-4 ${!result ? 'pb-40 sm:pb-28' : ''}`}>
        {/* 입력 조건표 시트: 01 불량 · 02 수지 · 03 셋팅 · 더 입력하기 */}
        <div className="max-w-3xl mx-auto bg-surface border border-border-strong rounded-[6px]">
        {/* STEP 1: Defect Info */}
        <FormSection step={1} title={t('form.s1')} open={openSection === 1} fixed tag="required" tagLabels={{ required: t('form.tag_required'), optional: t('form.tag_optional') }}
          complete={!!(defectType || customDefect || defectDescription || images.length)}
          onToggle={() => setOpenSection(s => (s === 1 ? null : 1))}>

          {/* 불량 사진: 큰 버튼 하나. 드래그·Ctrl+V도 그대로 받는다. */}
          <div className="mb-4">
            <div
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
            >
              <button
                type="button"
                onClick={() => fileInputRef.current?.open()}
                className={`w-full min-h-[56px] rounded-[4px] flex items-center justify-center gap-2 text-[length:var(--text-subhead)] font-extrabold text-on-brand transition-colors ${isDragging ? 'bg-brand' : 'bg-ink hover:bg-brand-ink'}`}
              >
                <IconCamera size={22} /> {images.length > 0 ? t('form.photo_add') : t('form.photo_btn')}
              </button>
            </div>
            <PhotoInputTrigger
              ref={fileInputRef}
              accept="image/*"
              multiple
              onFiles={(files) => addImages(files)}
            />
            <p className="text-center text-[length:var(--text-label)] text-faint mt-1.5">{coarse ? t('form.photo_hint') : t('form.photo_hint_desktop')}</p>
            {images.length > 0 && (
              <div className="flex gap-3 mt-3 flex-wrap">
                {images.map((img) => (
                  <div key={img.id} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.preview} alt={t('step1.photo_alt')} className="w-20 h-20 object-cover rounded-lg border border-border" />
                    <button
                      type="button"
                      onClick={() => setImages(prev => prev.filter(i => i.id !== img.id))}
                      className="absolute -top-2 -right-2 bg-danger text-ink rounded-full w-5 h-5 flex items-center justify-center text-xs before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:w-[var(--touch-min)] before:h-[var(--touch-min)]"
                      aria-label={t('step1.photo_del')}
                    >×</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Defect type — 선택사항(AI가 사진 판단). 기본 접힘 + 펼치면 컴팩트 2열 */}
          <div className="mb-4">
            <label className={labelCls}>{t('form.type_label')}</label>

            {isClassifying && (
              <div className="flex items-center gap-2 mb-2 text-muted text-sm">
                <svg className="animate-spin w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                </svg>
                {t('step1.classifying')}
              </div>
            )}
            {aiSuggested && defectType && (
              <div className="mb-2 text-[length:var(--text-label)] font-medium text-brand-ink bg-brand-tint border border-[var(--brand-border)] rounded-lg px-3 py-1.5">
                {t('step1.ai_suggested')}
              </div>
            )}
            {classifyError && (
              <div className="mb-2 text-[length:var(--text-body)] font-medium text-warn bg-[var(--warn-bg)] border border-[var(--warn-border)] rounded-lg px-3 py-1.5">
                {t('step1.classify_error')}
              </div>
            )}
            {classifyNeedsLogin && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 text-[length:var(--text-body)] font-medium text-brand-ink bg-brand-tint border border-[var(--brand-border)] rounded-lg px-3 py-1">
                <span className="py-1.5">{t('step1.classify_login')}</span>
                <button type="button" onClick={openLogin} className="font-bold underline underline-offset-2 min-h-[var(--touch-min)] shrink-0">
                  {t('auth.login')}
                </button>
              </div>
            )}

            {/* 12종을 한 번에 보인다(예전엔 "불량유형 직접 선택" 버튼 뒤에 숨어 있었다). */}
            <div className="grid grid-cols-4 gap-1.5">
              {DEFECT_TYPES.filter((d) => d !== '기타 (직접 입력)').map((type) => {
                const on = defectType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={on}
                    title={t(DEFECT_KEY_MAP[type] || type)}
                    onClick={() => { setDefectType(on ? '' : type); setAiSuggested(false); setClassifyError(false); }}
                    className={`relative min-h-[var(--touch-min)] px-1 rounded-[4px] border text-[length:var(--text-body)] font-bold leading-tight transition-colors ${on ? 'bg-brand text-on-brand border-brand' : 'bg-surface text-ink border-border-strong hover:border-[var(--brand-border)]'}`}
                  >
                    {t(`form.dshort.${DEFECT_SHORT[type] ?? 'other'}`)}
                    {on && aiSuggested && (
                      <span className="absolute -top-2 right-0.5 px-1 rounded-[3px] bg-brand-tint text-brand-ink border border-[var(--brand-border)] text-[11px] font-extrabold leading-4">AI</span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-pressed={defectType === '기타 (직접 입력)'}
              onClick={() => { setDefectType('기타 (직접 입력)'); setAiSuggested(false); setTimeout(() => customDefectInputRef.current?.focus(), 50); }}
              className={`mt-1 min-h-[var(--touch-min)] text-[length:var(--text-body)] font-bold ${defectType === '기타 (직접 입력)' ? 'text-ink underline underline-offset-2' : 'text-brand-ink'}`}
            >
              {t('form.defect_other')} ›
            </button>

            {defectType === '기타 (직접 입력)' && (
              <>
                <input
                  ref={customDefectInputRef}
                  type="text"
                  className={`${inputCls} mt-2 ${customDefect.trim() === '' ? 'border border-[var(--warn-border)]' : ''}`}
                  placeholder={t('step1.type_custom')}
                  value={customDefect}
                  onChange={(e) => setCustomDefect(e.target.value)}
                />
                {customDefect.trim() === '' && (
                  <p className="mt-1 text-[length:var(--text-label)] text-warn">{t('step1.type_custom_required')}</p>
                )}
              </>
            )}
          </div>

          {/* Description */}
          <div>
            <label className={labelCls}>{t('form.desc_label')}</label>
            <textarea
              rows={1}
              className={`${inputCls} min-h-[48px] resize-none overflow-hidden`}
              placeholder={t('form.desc_placeholder')}
              value={defectDescription}
              onChange={(e) => {
                setDefectDescription(e.target.value);
                const el = e.currentTarget; el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`;
              }}
            />
            {/* 설명 빠른 입력: 자주 쓰는 3개 먼저, 나머지는 "더보기" */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(descChipsAll ? [1, 2, 6, 3, 4, 5] : [1, 2, 6]).map((n) => {
                const phrase = t(`step1.desc_chip_${n}`);
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setDefectDescription(prev => (prev.includes(phrase) ? prev : (prev.trim() ? `${prev.trim()}, ${phrase}` : phrase)))}
                    className="min-h-[var(--touch-min)] px-2.5 rounded-[4px] border border-border bg-surface text-muted text-[length:var(--text-body)] hover:border-[var(--brand-border)] hover:text-brand-ink transition-colors"
                  >
                    + {phrase}
                  </button>
                );
              })}
              {!descChipsAll && (
                <button type="button" onClick={() => setDescChipsAll(true)} className="min-h-[var(--touch-min)] px-2 text-[length:var(--text-body)] font-bold text-brand-ink">
                  {t('form.more_chips')}
                </button>
              )}
            </div>
            {fieldError === 'defect' && !effectiveDefectType && !defectDescription.trim() && images.length === 0 && (
              <p role="alert" className="mt-2 text-[length:var(--text-body)] text-danger">{t('err.defect_required')}</p>
            )}
          </div>
        </FormSection>

        {/* STEP 2: Resin Info */}
        <FormSection step={2} title={t('form.s2')} open={openSection === 2} fixed tag="required" tagLabels={{ required: t('form.tag_required'), optional: t('form.tag_optional') }}
          complete={!!(resinType || customResin)}
          onToggle={() => setOpenSection(s => (s === 2 ? null : 2))}>
          {/* 필수 수지 선택: 항상 보이게(예전엔 "그레이드명이 없나요?" 링크 뒤에 숨어 있었다, 페르소나 평가 2026-10-20 김 반장) */}
          <div className="mb-4">
            <div className="flex flex-wrap gap-1.5 mb-2">
              {resinChips.map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={resinType === r}
                  onClick={() => { setResinType(r); setResinListOpen(false); }}
                  className={`min-h-[var(--touch-min)] px-3 rounded-[4px] border text-[length:var(--text-body)] font-bold transition-colors ${resinType === r ? 'bg-brand text-on-brand border-brand' : 'bg-surface text-ink border-border-strong hover:border-[var(--brand-border)]'}`}
                >
                  {resinLabel(r).replace(/\s*\(.*\)$/, '')}
                </button>
              ))}
              <button
                type="button"
                aria-expanded={showResinList}
                onClick={() => setResinListOpen((o) => !o)}
                className="min-h-[var(--touch-min)] px-3 rounded-[4px] border border-dashed border-border-strong bg-surface text-brand-ink text-[length:var(--text-body)] font-bold"
              >
                {t('form.resin_more')} {showResinList ? '▴' : '▾'}
              </button>
            </div>
            {showResinList && (
              <select
                className={selectCls}
                value={resinType}
                onChange={(e) => setResinType(e.target.value)}
              >
                <option value="">{t('step2.resin_placeholder')}</option>
                {RESIN_OPTIONS.map(group => (
                  <optgroup key={group.group} label={t(group.groupKey)}>
                    {group.options.map(opt => (
                      <option key={opt} value={opt}>
                        {opt === '기타 (직접 입력)'
                          ? t('resin.custom_option')
                          : locale === 'en'
                            ? (RESIN_OPTION_EN_LABEL[opt] ?? opt)
                            : opt}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
            {resinType === '기타 (직접 입력)' && (
              <input type="text" className={`${inputCls} mt-2`} placeholder={t('step2.resin_custom')} value={customResin} onChange={(e) => setCustomResin(e.target.value)} />
            )}
            {fieldError === 'resin' && !(resinType === '기타 (직접 입력)' ? customResin.trim() : resinType) && (
              <p role="alert" className="mt-2 text-[length:var(--text-body)] text-danger">{t('err.resin_required')}</p>
            )}
          </div>
          <button
            type="button"
            aria-expanded={resinMoreOpen || !!resinGrade.trim() || manualResinOpen}
            onClick={() => setResinMoreOpen((o) => !o)}
            className="w-full text-left min-h-[var(--touch-min)] flex items-center gap-1 text-[length:var(--text-body)] font-semibold text-brand-ink"
          >
            {t('form.resin_detail_toggle')} {(resinMoreOpen || !!resinGrade.trim() || manualResinOpen) ? '▴' : '▾'}
          </button>
          {(resinMoreOpen || !!resinGrade.trim() || manualResinOpen) && (
            <div className="mt-2">
          {/* 포대 라벨 사진 자동 입력 */}
          <button
            type="button"
            onClick={() => gradeImageRef.current?.open()}
            disabled={gradeImgBusy}
            className="w-full mb-3 flex items-center justify-center gap-2 min-h-[var(--touch-cta)] rounded-xl border border-border-strong bg-surface-sunken text-ink font-semibold text-body hover:bg-surface disabled:opacity-50 transition-colors"
          >
            {gradeImgBusy ? t('grade.photo_busy') : <><IconCamera size={18} /> {t('grade.label_button')}</>}
          </button>
          <PhotoInputTrigger
            ref={gradeImageRef}
            accept="image/*"
            onFiles={(files) => files[0] && handleLabelImage(files[0])}
          />

          {/* 그레이드명 우선 입력 + 자동 입력(추정) */}
          <div className="mb-4">
            <label className={labelCls}>{t('step2.grade_label')}</label>
            <div className="flex gap-2">
              <input
                type="text"
                className={`${inputCls} flex-1`}
                placeholder={t('step2.grade_placeholder')}
                value={resinGrade}
                onChange={(e) => setResinGrade(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAutoFillGrade(); } }}
              />
              <button
                type="button"
                onClick={handleAutoFillGrade}
                disabled={gradeBusy || !resinGrade.trim()}
                className="shrink-0 min-h-[var(--touch-cta)] px-4 rounded-xl bg-brand text-on-brand font-bold text-sm hover:bg-brand-ink disabled:opacity-50 transition-colors"
              >
                {gradeBusy ? t('grade.busy') : t('grade.autofill')}
              </button>
            </div>
            {gradeStatus && (
              <div className={`mt-2 rounded-xl px-3 py-2 text-body ${gradeStatus.tone === 'brand'
                ? 'bg-brand-tint text-brand-ink border border-[var(--brand-border)]'
                : 'bg-[var(--warn-bg)] text-warn border border-[var(--warn-border)]'}`}>
                {gradeStatus.text}
              </div>
            )}
          </div>

          {/* 수기 입력 그룹 — 기본 접힘, 토글·자동채움·임시저장값이면 펼침 */}
          {!manualResinOpen ? (
            <button
              type="button"
              onClick={() => setManualResinOpen(true)}
              className="w-full text-left text-body text-brand hover:text-brand-ink min-h-[var(--touch-min)] flex items-center gap-1"
            >
              {t('grade.manual_toggle')}
            </button>
          ) : (
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>{t('step2.filler_label')}</label>
                <select className={selectCls} value={filler} onChange={(e) => setFiller(e.target.value)}>
                  {fillerOptions.map(([val, key]) => <option key={val} value={val}>{t(key)}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>{t('step2.filler_pct')}</label>
                <input type="text" inputMode="decimal" className={inputCls} placeholder={t('step2.filler_placeholder')} value={fillerContent} onChange={(e) => setFillerContent(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>{t('step2.fr_label')}</label>
                <select className={selectCls} value={flameRetardant} onChange={(e) => setFlameRetardant(e.target.value)}>
                  {['없음', 'UL94 V-0', 'UL94 V-1', 'UL94 V-2', 'UL94 HB', 'UL94 5VA', 'UL94 5VB'].map(val => (
                    <option key={val} value={val}>{val === '없음' ? t('common.none') : val}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>{t('step2.fr_thickness')}</label>
                <select className={selectCls} value={flameRetardantThickness} onChange={(e) => setFlameRetardantThickness(e.target.value)}>
                  {['미입력', '0.4', '0.75', '0.8', '1.0', '1.5', '1.6', '2.0', '3.0', '3.2'].map(val => (
                    <option key={val} value={val}>{val === '미입력' ? t('step2.fr_thickness_default') : val}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>{t('step2.fr_type')}</label>
                <select className={selectCls} value={flameRetardantType} onChange={(e) => setFlameRetardantType(e.target.value)}>
                  {frTypeOptions.map(([val, key]) => <option key={val} value={val}>{t(key)}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>{t('step2.detail_label')}</label>
                <input type="text" className={inputCls} placeholder={t('step2.detail_placeholder')} value={resinDetail} onChange={(e) => setResinDetail(e.target.value)} />
              </div>
            </div>
          )}
            </div>
          )}
        </FormSection>

        {/* STEP 3: Machine Settings */}
        <FormSection step={3} title={t('form.s3')} open={openSection === 3} fixed tag="optional" tagLabels={{ required: t('form.tag_required'), optional: t('form.tag_optional') }}
          complete={!!(settings.nozzleTemp || settings.zone1Temp || settings.injPressure1 || settings.holdPressure || settings.injSpeed1)}
          onToggle={() => setOpenSection(s => (s === 3 ? null : 3))}>

          {/* 셋팅 사진 자동 입력 + 단위 */}
          <div className="mb-3">
            {/* 불량 업로더와 동일한 점선 드래그박스 — 클릭/드래그/Ctrl+V/카메라. 현장 발견성 위해 brand 톤 강조 */}
            <div className="flex gap-1.5">
              <div
                className="flex-1 min-w-0"
                onDragOver={(e) => { e.preventDefault(); if (!isExtractingSettings && settingsImages.length < 5) setIsDraggingSettings(true); }}
                onDragLeave={() => setIsDraggingSettings(false)}
                onDrop={(e) => { e.preventDefault(); setIsDraggingSettings(false); if (!isExtractingSettings && settingsImages.length < 5 && e.dataTransfer.files.length) addSettingsImages(e.dataTransfer.files); }}
              >
                <button
                  type="button"
                  disabled={isExtractingSettings || settingsImages.length >= 5}
                  onClick={() => settingsImageRef.current?.open()}
                  className={`w-full min-h-[var(--touch-min)] px-2 rounded-[4px] border-[1.5px] border-brand flex items-center justify-center gap-1.5 text-[length:var(--text-body)] font-extrabold text-brand-ink transition-colors disabled:opacity-70 ${isDraggingSettings ? 'bg-brand-tint' : 'bg-brand-tint hover:bg-[var(--brand-border)]'}`}
                >
                  {isExtractingSettings ? (
                    <>
                      <svg className="animate-spin w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                      </svg>
                      {t('step3.camera_loading')}
                    </>
                  ) : (
                    <><IconCamera size={18} /> {t('form.ocr_btn')}</>
                  )}
                </button>
              </div>
              <button
                type="button"
                aria-expanded={unitsOpen}
                onClick={() => setUnitsOpen((o) => !o)}
                className="shrink-0 min-h-[var(--touch-min)] px-2.5 rounded-[4px] border border-border-strong bg-surface font-mono text-[length:var(--text-label)] font-bold text-muted"
              >
                {tempUnit === 'F' ? '℉' : '℃'}·{settings.pressureUnit === 'kgf/cm2' ? 'kgf' : (settings.pressureUnit || 'MPa')} {unitsOpen ? '▴' : '▾'}
              </button>
            </div>
            <PhotoInputTrigger
              ref={settingsImageRef}
              accept="image/*"
              multiple
              onFiles={(files) => { if (files.length) addSettingsImages(files); }}
            />
            {/* 셋팅 사진 썸네일(멀티) — × 삭제 / 재촬영=추가 업로드 */}
            {settingsImages.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {settingsImages.map((s) => (
                  <div key={s.id} className="relative">
                    <img src={s.preview} alt="" className="w-16 h-16 object-cover rounded-lg border border-border" />
                    <button
                      type="button"
                      onClick={() => removeSettingsImage(s.id)}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-ink text-on-brand text-xs font-bold flex items-center justify-center before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:w-[var(--touch-min)] before:h-[var(--touch-min)]"
                      aria-label={t('step3.photo_remove')}
                    >×</button>
                  </div>
                ))}
              </div>
            )}
            {extractMsg && (
              <div className={`mt-2 text-sm px-4 py-3 rounded-xl flex items-start gap-2 ${extractMsg.startsWith('✓') ? 'bg-brand-tint border border-[var(--brand-border)] text-brand-ink' : 'bg-[var(--danger-bg)] border border-[var(--danger-border)] text-danger'}`}>
                <span className="shrink-0 mt-0.5">{extractMsg.startsWith('✓') ? '✓' : '!'}</span>
                <span>{extractMsg.startsWith('✓') ? extractMsg.slice(2) : extractMsg}</span>
              </div>
            )}
            {extractedFields.size > 0 && (
              <p className="mt-1.5 text-xs text-brand-ink/60 text-center">{t('step3.extracted_hint')}</p>
            )}
          </div>
          <div className="space-y-3">
            {unitsOpen && (
              <div className="space-y-2 rounded-[4px] border border-border bg-surface-sunken p-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-faint text-sm">{t('step3.temp_unit')}</span>
              {(['C', 'F'] as const).map(u => (
                <button key={u} type="button"
                  onClick={() => setTempUnit(u)}
                  className={`min-h-[44px] px-4 rounded-lg border text-sm font-bold transition-colors ${
                    tempUnit === u
                      ? 'bg-brand-tint text-brand-ink border-[var(--brand-border)]'
                      : 'bg-surface text-muted border-border hover:border-border-strong'}`}>
                  {u === 'C' ? '℃' : '℉'}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-faint text-sm">{t('step3.pressure_unit')}</span>
              {(['bar', 'MPa', 'kgf/cm2', 'psi'] as const).map(u => (
                <button key={u} type="button"
                  onClick={() => { setSettings(prev => ({ ...prev, pressureUnit: u })); try { localStorage.setItem('molddoctor_pressure_unit', u); } catch { /* ignore */ } }}
                  className={`min-h-[44px] px-4 rounded-lg border text-sm font-bold transition-colors ${
                    settings.pressureUnit === u
                      ? 'bg-brand-tint text-brand-ink border-[var(--brand-border)]'
                      : 'bg-surface text-muted border-border hover:border-border-strong'}`}>
                  {u === 'kgf/cm2' ? 'kgf/cm²' : u}
                </button>
              ))}
            </div>
              </div>
            )}
            {/* 핵심 8칸: 조건표처럼 2열 표. 값은 오른쪽 정렬 고정폭 숫자. */}
            <div className="grid grid-cols-2 border border-border-strong">
              {keyFields.map(({ key, label, placeholder }, i) => (
                <label
                  key={key}
                  className={`flex items-center justify-between gap-1.5 min-h-[54px] pl-2.5 pr-2 py-1 ${i >= 2 ? 'border-t border-border' : ''} ${i % 2 === 0 ? 'border-r border-border-strong' : ''}`}
                >
                  <span className={`text-[length:var(--text-label)] font-bold leading-tight ${extractedFields.has(key) ? 'text-brand-ink' : 'text-muted'}`}>
                    {label}{extractedFields.has(key) && ' ✓'}
                  </span>
                  <span className="flex items-baseline gap-1 shrink-0">
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={label}
                      className={`w-[68px] min-h-[var(--touch-min)] px-1.5 rounded-[3px] border text-right font-mono text-[length:var(--text-num)] font-bold text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-brand ${extractedFields.has(key) ? 'bg-brand-tint border-[var(--brand-border)]' : 'bg-surface-sunken border-border'}`}
                      placeholder="—"
                      value={settings[key as keyof typeof settings]}
                      onChange={(e) => setSetting(key, e.target.value)}
                    />
                    <span className="w-6 font-mono text-[11px] text-faint">{placeholder === 'kgf/cm2' ? 'kgf' : placeholder === 'sec' ? 's' : placeholder}</span>
                  </span>
                </label>
              ))}
            </div>
            {/* 용어 풀이: 칸마다 아이콘을 달면 모바일에서 복잡해져 한 곳에 접어 둔다(페르소나 평가 박 사원). */}
            <details className="rounded-[4px]">
              <summary className="cursor-pointer list-none min-h-[var(--touch-min)] flex items-center text-[length:var(--text-body)] font-semibold text-brand-ink">
                {t('glossary.toggle')}
              </summary>
              <dl className="px-3 py-3 space-y-2 bg-surface-sunken border border-border rounded-[4px]">
                {GLOSSARY_KEYS.map(k => (
                  <div key={k}>
                    <dt className="text-[length:var(--text-body)] font-semibold text-ink">{t(`glossary.${k}.term`)}</dt>
                    <dd className="text-[length:var(--text-body)] text-muted">{t(`glossary.${k}.def`)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </div>
        </FormSection>

        {/* 더 입력하기(선택): 실린더 존·가동측·기타 셋팅·고급·금형/제품. 예전 4단계 카드를 흡수. */}
        <section id="form-step-4" className="border-t border-border-strong scroll-mt-20">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((o) => !o)}
            className="w-full flex items-center gap-3 px-3.5 sm:px-5 py-3 min-h-[var(--touch-cta)] text-left hover:bg-surface-sunken transition-colors rounded-b-[6px]"
          >
            <span className="flex-1 min-w-0">
              <span className="block text-[length:var(--text-body)] font-black text-ink">
                {t('form.more_toggle')}
                {moreCount > 0 && <span className="ml-2 text-[length:var(--text-label)] font-bold text-ok align-middle">{t('form.more_count').replace('{n}', String(moreCount))}</span>}
              </span>
              <span className="block text-[length:var(--text-label)] text-faint mt-0.5">{t('form.more_hint')}</span>
            </span>
            <span className="text-faint shrink-0 text-base">{moreOpen ? '▲' : '▼'}</span>
          </button>
          {moreOpen && (
            <div className="px-4 sm:px-6 pb-6 space-y-5">
                <div>
                  <label className={labelCls}>{t('step3.temp_label').replace(/[(（]\s*(℃|°C)\s*[)）]/, `(${tempUnit === 'F' ? '℉' : '℃'})`)}</label>
                  <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                    {tempZones.filter((z) => !KEY_SETTING_KEYS.includes(z.key)).map(({ key, label }) => (
                      <div key={key}>
                        <div className={`text-xs mb-1 text-center ${extractedFields.has(key) ? 'text-brand-ink/70 font-semibold' : 'text-faint'}`}>{label}{extractedFields.has(key) && ' ✓'}</div>
                        <input type="text" inputMode="decimal" className={settingInputCls(key)} placeholder={tempUnit === 'F' ? '℉' : '℃'} value={settings[key as keyof typeof settings]} onChange={(e) => setSetting(key, e.target.value)} />
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <label className={labelCls}>{t('step3.mold_temp').replace(/[(（]\s*(℃|°C)\s*[)）]/, `(${tempUnit === 'F' ? '℉' : '℃'})`)}</label>
                  <div className="grid grid-cols-2 gap-2">
                    {moldTempFields.filter((z) => !KEY_SETTING_KEYS.includes(z.key)).map(({ key, label }) => (
                      <div key={key}>
                        <div className={`text-xs mb-1 ${extractedFields.has(key) ? 'text-brand-ink/70 font-semibold' : 'text-faint'}`}>{label}{extractedFields.has(key) && ' ✓'}</div>
                        <input type="text" inputMode="decimal" className={settingInputCls(key)} placeholder={tempUnit === 'F' ? '℉' : '℃'} value={settings[key as keyof typeof settings]} onChange={(e) => setSetting(key, e.target.value)} />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {machineParams.filter((z) => !KEY_SETTING_KEYS.includes(z.key)).map(({ key, label, placeholder }) => (
                    <div key={key}>
                      <div className={`text-xs mb-1 ${extractedFields.has(key) ? 'text-brand-ink/70 font-semibold' : 'text-faint'}`}>{label}{extractedFields.has(key) && ' ✓'}</div>
                      <input type="text" inputMode="decimal" className={settingInputCls(key)} placeholder={placeholder} value={settings[key as keyof typeof settings]} onChange={(e) => setSetting(key, e.target.value)} />
                    </div>
                  ))}
                </div>
              {/* Advanced Settings Toggle */}
              <div className="mt-5">
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="w-full bg-surface-sunken border border-border rounded-xl px-4 py-3 min-h-[var(--touch-min)] flex items-center justify-between hover:bg-surface-sunken transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <svg className="w-5 h-5 text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
                    </svg>
                    <div className="text-left">
                      <div className="text-base font-semibold text-ink">{showAdvanced ? t('adv.toggle_collapse') : t('adv.toggle_expand')}</div>
                      <div className="text-[length:var(--text-label)] text-muted">{t('adv.toggle_hint')}</div>
                    </div>
                  </div>
                  <svg className={`w-4 h-4 transition-transform shrink-0 text-muted ${showAdvanced ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>
                </button>

                {showAdvanced && (
                  <div className="mt-4 space-y-5 border-t border-border pt-5">

                    {/* V/P & Decomp */}
                    <div>
                      <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.vp_section')}</div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {[
                          { key: 'vpTransferPos', label: t('adv.vp_pos'), placeholder: 'mm' },
                          { key: 'vpTransferPressure', label: t('adv.vp_pressure'), placeholder: settings.pressureUnit || 'MPa' },
                          { key: 'preInjectDecompDist', label: t('adv.decomp_pre'), placeholder: 'mm' },
                          { key: 'preInjectDecompSpeed', label: t('adv.decomp_pre_speed'), placeholder: 'mm/s' },
                          { key: 'postMeterDecompDist', label: t('adv.decomp_post'), placeholder: 'mm' },
                        ].map(({ key, label, placeholder }) => (
                          <div key={key}>
                            <div className="text-[length:var(--text-label)] text-faint mb-1">{label}</div>
                            <input type="text" inputMode="decimal" className={inputCls} placeholder={placeholder} value={advSettings[key as keyof typeof advSettings]} onChange={(e) => setAdvSetting(key, e.target.value)} />
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Actual measured values */}
                    <div>
                      <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.actual_section')}</div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {[
                          { key: 'actualFillTime', label: t('adv.fill_time'), placeholder: 'sec' },
                          { key: 'actualPeakPressure', label: t('adv.peak_pressure'), placeholder: settings.pressureUnit || 'MPa' },
                          { key: 'actualCushion', label: t('adv.cushion'), placeholder: 'mm' },
                          { key: 'actualCycleTime', label: t('adv.cycle_time'), placeholder: 'sec' },
                          { key: 'actualPartWeight', label: t('adv.part_weight'), placeholder: 'g' },
                        ].map(({ key, label, placeholder }) => (
                          <div key={key}>
                            <div className="text-[length:var(--text-label)] text-faint mb-1">{label}</div>
                            <input type="text" inputMode="decimal" className={inputCls} placeholder={placeholder} value={advSettings[key as keyof typeof advSettings]} onChange={(e) => setAdvSetting(key, e.target.value)} />
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Drying */}
                    <div>
                      <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.dry_section')}</div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.dry_temp')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder={tempUnit === 'F' ? '℉' : '℃'} value={advSettings.dryTemp} onChange={(e) => setAdvSetting('dryTemp', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.dry_time')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder="hr" value={advSettings.dryTime} onChange={(e) => setAdvSetting('dryTime', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.dryer_type')}</div>
                          <select className={selectCls} value={advSettings.dryerType} onChange={(e) => setAdvSetting('dryerType', e.target.value)}>
                            <option value="없음">{t('adv.dryer_none')}</option>
                            <option value="제습식">{t('adv.dryer_dehum')}</option>
                            <option value="열풍식">{t('adv.dryer_hot')}</option>
                          </select>
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.moisture')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder="%" value={advSettings.moistureContent} onChange={(e) => setAdvSetting('moistureContent', e.target.value)} />
                        </div>
                      </div>
                    </div>

                    {/* Hot runner (conditional) */}
                    {(moldType === '핫러너' || runnerType === '핫') && (
                      <div>
                        <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.hr_section')}</div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                          {[
                            { key: 'hrManifoldTemp', label: t('adv.hr_manifold') },
                            { key: 'hrNozzle1Temp', label: t('adv.hr_nozzle1') },
                            { key: 'hrNozzle2Temp', label: t('adv.hr_nozzle2') },
                            { key: 'hrNozzle3Temp', label: t('adv.hr_nozzle3') },
                            { key: 'hrNozzle4Temp', label: t('adv.hr_nozzle4') },
                          ].map(({ key, label }) => (
                            <div key={key}>
                              <div className="text-[length:var(--text-label)] text-faint mb-1">{label} ({tempUnit === 'F' ? '℉' : '℃'})</div>
                              <input type="text" inputMode="decimal" className={inputCls} placeholder={tempUnit === 'F' ? '℉' : '℃'} value={advSettings[key as keyof typeof advSettings]} onChange={(e) => setAdvSetting(key, e.target.value)} />
                            </div>
                          ))}
                          <div>
                            <div className="text-[length:var(--text-label)] text-faint mb-1">{t('adv.valve_gate')}</div>
                            <select className={selectCls} value={advSettings.valveGate} onChange={(e) => setAdvSetting('valveGate', e.target.value)}>
                              <option value="없음">{t('adv.valve_none')}</option>
                              <option value="있음">{t('adv.valve_yes')}</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Regrind & Color */}
                    <div>
                      <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.regrind_section')}</div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.regrind_ratio')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder="%" value={advSettings.regrindRatio} onChange={(e) => setAdvSetting('regrindRatio', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.color_type')}</div>
                          <select className={selectCls} value={advSettings.colorType} onChange={(e) => setAdvSetting('colorType', e.target.value)}>
                            <option value="없음">{t('adv.color_none')}</option>
                            <option value="마스터배치">{t('adv.color_mb')}</option>
                            <option value="액상컬러">{t('adv.color_liquid')}</option>
                            <option value="분체컬러">{t('adv.color_powder')}</option>
                          </select>
                        </div>
                        {advSettings.colorType !== '없음' && (
                          <div>
                            <div className="text-[length:var(--text-label)] text-faint mb-1">{t('adv.color_ratio')}</div>
                            <input type="text" inputMode="decimal" className={inputCls} placeholder="%" value={advSettings.mbRatio} onChange={(e) => setAdvSetting('mbRatio', e.target.value)} />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Machine info */}
                    <div>
                      <div className="text-[length:var(--text-label)] font-bold text-faint uppercase tracking-wider mb-3">{t('adv.machine_section')}</div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div className="md:col-span-2">
                          <div className="text-xs text-muted mb-1">{t('adv.machine_model')}</div>
                          <input type="text" className={inputCls} placeholder={t('adv.machine_model_placeholder')} value={advSettings.machineModel} onChange={(e) => setAdvSetting('machineModel', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.screw_dia')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder="mm" value={advSettings.screwDiameter} onChange={(e) => setAdvSetting('screwDiameter', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.max_clamp')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder="ton" value={advSettings.maxClampForce} onChange={(e) => setAdvSetting('maxClampForce', e.target.value)} />
                        </div>
                        <div>
                          <div className="text-xs text-muted mb-1">{t('adv.max_pressure')}</div>
                          <input type="text" inputMode="decimal" className={inputCls} placeholder={settings.pressureUnit || 'MPa'} value={advSettings.maxInjPressure} onChange={(e) => setAdvSetting('maxInjPressure', e.target.value)} />
                        </div>
                      </div>
                      <div>
                        <label className={labelCls}>{t('adv.heating_method')} <span className="text-faint text-xs">({t('adv.optional')})</span></label>
                        <select className={selectCls} value={advSettings.heatingMethod} onChange={(e) => setAdvSetting('heatingMethod', e.target.value)}>
                          <option value="">{t('adv.heating_none')}</option>
                          <option value="온수기">{t('adv.heating_water')}</option>
                          <option value="온유기">{t('adv.heating_oil')}</option>
                          <option value="카트리지">{t('adv.heating_cartridge')}</option>
                        </select>
                      </div>
                    </div>

                  </div>
                )}
              </div>
              <div className="border-t border-border pt-5">
                <h3 className="text-[length:var(--text-subhead)] font-bold text-ink mb-3">{t('step4.title')}</h3>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelCls}>{t('step4.mold_type')}</label>
                    <select className={selectCls} value={moldType} onChange={(e) => setMoldType(e.target.value)}>
                      <option value="">{t('step4.mold_type_default')}</option>
                      <option value="2판">{t('step4.mold_2plate')}</option>
                      <option value="3판">{t('step4.mold_3plate')}</option>
                      <option value="핫러너">{t('step4.mold_hot')}</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>{t('step4.gate_type')}</label>
                    <select className={selectCls} value={gateType} onChange={(e) => setGateType(e.target.value)}>
                      <option value="">{t('step4.mold_type_default')}</option>
                      <option value="사이드">{t('step4.gate_side')}</option>
                      <option value="핀포인트">{t('step4.gate_pinpoint')}</option>
                      <option value="서브마린">{t('step4.gate_submarine')}</option>
                      <option value="다이렉트">{t('step4.gate_direct')}</option>
                      <option value="밸브">{t('step4.gate_valve')}</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>{t('step4.cavities')}</label>
                    <input type="text" inputMode="decimal" className={inputCls} placeholder={t('step4.cavities_placeholder')} value={cavities} onChange={(e) => setCavities(e.target.value)} />
                  </div>
                  <div>
                    <label className={labelCls}>{t('step4.runner')}</label>
                    <select className={selectCls} value={runnerType} onChange={(e) => setRunnerType(e.target.value)}>
                      <option value="">{t('step4.mold_type_default')}</option>
                      <option value="콜드">{t('step4.runner_cold')}</option>
                      <option value="핫">{t('step4.runner_hot')}</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>{t('step4.weight')}</label>
                    <input type="text" inputMode="decimal" className={inputCls} placeholder={t('step4.weight_placeholder')} value={weight} onChange={(e) => setWeight(e.target.value)} />
                  </div>
                  <div>
                    <label className={labelCls}>{t('step4.wall')}</label>
                    <div className="flex gap-2 items-center">
                      <input type="text" inputMode="decimal" className={inputCls} placeholder={t('step4.wall_min')} value={wallThicknessMin} onChange={(e) => setWallThicknessMin(e.target.value)} />
                      <span className="text-faint">~</span>
                      <input type="text" inputMode="decimal" className={inputCls} placeholder={t('step4.wall_max')} value={wallThicknessMax} onChange={(e) => setWallThicknessMax(e.target.value)} />
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>{t('step4.notes')}</label>
                    <input type="text" className={inputCls} placeholder={t('step4.notes_placeholder')} value={productNotes} onChange={(e) => setProductNotes(e.target.value)} />
                  </div>

                  {/* Mold Drawing Upload */}
                  <div className="sm:col-span-2 mt-2">
                    <label className={labelCls}>{t('step4.drawing_label')}</label>
                    <div
                      className={`border-2 border-dashed rounded-xl p-4 sm:p-5 text-center cursor-pointer transition-colors ${
                        isDraggingDrawing ? 'border-[var(--brand-border)] bg-brand-tint' : 'border-border hover:border-[var(--brand-border)]'
                      }`}
                      onDragOver={(e) => { e.preventDefault(); setIsDraggingDrawing(true); }}
                      onDragLeave={() => setIsDraggingDrawing(false)}
                      onDrop={(e) => { e.preventDefault(); setIsDraggingDrawing(false); addMoldDrawings(e.dataTransfer.files); }}
                      onClick={() => moldDrawingInputRef.current?.open()}
                    >
                      <svg className="w-8 h-8 mx-auto mb-2 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                      </svg>
                      <p className="text-muted text-sm font-medium">{t('step4.drawing_hint')}</p>
                      <p className="text-faint text-[length:var(--text-label)] mt-1">{t('step4.drawing_ai_hint')}</p>
                      <PhotoInputTrigger
                        ref={moldDrawingInputRef}
                        accept="image/*,application/pdf"
                        multiple
                        onFiles={(files) => addMoldDrawings(files)}
                      />
                    </div>
                    {moldDrawings.length > 0 && (
                      <div className="flex gap-2 mt-2 flex-wrap">
                        {moldDrawings.map((d) => (
                          <div key={d.id} className="relative flex items-center gap-2 bg-surface-sunken rounded-lg px-2 py-2 border border-border">
                            {d.preview ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={d.preview} alt={t('step4.drawing_alt')} className="w-10 h-10 object-cover rounded" />
                            ) : (
                              <div className="w-10 h-10 bg-danger/20 rounded flex items-center justify-center text-xs font-bold text-danger">PDF</div>
                            )}
                            <span className="text-[length:var(--text-label)] text-muted max-w-[80px] truncate">{d.file.name}</span>
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setMoldDrawings(prev => prev.filter(x => x.id !== d.id)); }}
                              className="ml-auto min-w-[44px] min-h-[44px] flex items-center justify-center text-faint hover:text-danger transition-colors"
                              aria-label={t('step4.drawing_del')}
                            >×</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
        </div>

        {preflightWarn === 'units' && (
          <div ref={preflightRef} className="bg-[var(--warn-bg)] border border-[var(--warn-border)] rounded-xl p-4 space-y-3">
            <p className="text-warn font-bold text-base">{t('preflight.units_title')}</p>
            {unitIssues.map((iss, i) => {
              const fieldLabel = 'field' in iss ? t(iss.field === 'inj' ? 'step3.inj_pressure' : iss.field === 'hold' ? 'step3.hold_pressure' : 'step3.back_pressure') : '';
              const key = iss.kind === 'temp_f' ? 'preflight.units_temp_f' : iss.kind === 'mold_temp_f' ? 'preflight.units_mold_f' : iss.kind === 'mpa_too_high' ? 'preflight.units_mpa_high' : 'preflight.units_bar_psi';
              const fixes: { label: string; apply: () => void }[] = iss.kind === 'temp_f' || iss.kind === 'mold_temp_f'
                ? [{ label: t('preflight.units_to').replace('{u}', '℉'), apply: () => setTempUnit('F') }]
                : (iss.kind === 'mpa_too_high' ? (['bar', 'kgf/cm2'] as const) : (['psi'] as const)).map(u => ({
                    label: t('preflight.units_to').replace('{u}', u === 'kgf/cm2' ? 'kgf/cm²' : u),
                    apply: () => { setSettings(prev => ({ ...prev, pressureUnit: u })); try { localStorage.setItem('molddoctor_pressure_unit', u); } catch { /* ignore */ } },
                  }));
              return (
                <div key={i} className="space-y-2">
                  <p className="text-muted text-body">{t(key).replace('{v}', String(iss.value)).replace('{f}', fieldLabel)}</p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    {fixes.map(f => (
                      <button
                        key={f.label}
                        type="button"
                        onClick={() => {
                          f.apply();
                          // 같은 종류(온도/압력) 경고는 함께 해결된 것으로 본다. 남은 게 없으면 닫는다.
                          const isTemp = iss.kind === 'temp_f' || iss.kind === 'mold_temp_f';
                          const rest = unitIssues.filter(x => (x.kind === 'temp_f' || x.kind === 'mold_temp_f') !== isTemp);
                          setUnitIssues(rest);
                          if (!rest.length) { setPreflightWarn(null); goToSection(3); }
                        }}
                        className="ui-cta flex-1 text-body"
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            <p className="text-muted text-body">{t('preflight.units_note')}</p>
            <button
              type="button"
              onClick={() => { preflightAcceptedRef.current = true; setPreflightWarn(null); void handleDiagnose(); }}
              className="w-full min-h-[var(--touch-cta)] px-4 rounded-[var(--radius-cta)] border border-border-strong text-muted hover:text-ink font-semibold text-body transition-colors"
            >
              {t('preflight.continue')}
            </button>
          </div>
        )}

        {(preflightWarn === 'sample' || preflightWarn === 'empty') && (
          <div ref={preflightRef} className="bg-[var(--warn-bg)] border border-[var(--warn-border)] rounded-xl p-4 space-y-3">
            <p className="text-warn font-bold text-base">{t(preflightWarn === 'sample' ? 'preflight.sample_title' : 'preflight.empty_title')}</p>
            <p className="text-muted text-body">{t(preflightWarn === 'sample' ? 'preflight.sample_body' : 'preflight.empty_body')}</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => {
                  if (preflightWarn === 'sample') {
                    // 예시 세팅값만 비운다(압력 단위는 유지). 불량·수지 등 사용자가 바꾼 값은 그대로.
                    setSettings(prev => ({ ...Object.fromEntries(Object.keys(prev).map(k => [k, ''])), pressureUnit: prev.pressureUnit } as typeof prev));
                    setSampleSettingsSnap(null);
                  }
                  setPreflightWarn(null);
                  goToSection(3);
                }}
                className="ui-cta flex-1 text-body"
              >
                {t(preflightWarn === 'sample' ? 'preflight.sample_clear' : 'preflight.empty_fill')}
              </button>
              <button
                type="button"
                onClick={() => { preflightAcceptedRef.current = true; setPreflightWarn(null); void handleDiagnose(); }}
                className="flex-1 min-h-[var(--touch-cta)] px-4 rounded-[var(--radius-cta)] border border-border-strong text-muted hover:text-ink font-semibold text-body transition-colors"
              >
                {t('preflight.continue')}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div ref={errorRef} className="bg-[var(--danger-bg)] border border-[var(--danger-border)] text-danger rounded-xl p-4 text-base">
            {error}
          </div>
        )}

        {/* 진단 진행 카드 */}
        {progressVisible && (
          <div ref={progressCardRef}>
            <DiagnoseProgress
              isLoading={isLoading}
              hasResult={!!result}
              hasPhoto={images.length > 0}
              onExitComplete={() => setProgressVisible(false)}
            />
          </div>
        )}

        {/* Results */}
        {result && (
          <div ref={resultRef}>
            <DiagnosisResultPanel
              result={result}
              onSavePDF={handleSavePDF}
              round={round}
              followUpHistory={followUpHistory}
              onResolved={handleResolved}
              onResolvedWithStatus={handleResolvedWithStatus}
              onStartFollowUp={handleStartFollowUp}
              onRetryInput={handleRetryInput}
              onNewEstimate={handleNewEstimate}
              resinType={resinType === '기타 (직접 입력)' ? customResin : resinType}
              machineSettings={{ ...settings, ...advSettings, tempUnit }}
              sessionId={sessionId}
              defectPhotos={result.beforePhoto ? [result.beforePhoto] : images.map(img => img.base64)}
              pdfExporting={pdfExporting}
              machineContext={resultMachineContext}
              recordId={diagnosisId}
            />
          </div>
        )}

        {/* Follow-up Form */}
        {showFollowUpForm && result &&
         result.defect_type?.en !== 'Image_Unreadable' &&
         result.defect_type?.en !== 'No_Defect_Detected' && (
          <div ref={followUpFormRef} className="bg-surface rounded-2xl p-4 sm:p-6 border-2 border-[var(--brand-border)] space-y-5">
            <div className="flex items-center gap-2 mb-1">
              <span className="bg-brand-tint text-brand-ink text-xs font-bold px-2 py-1 rounded-full">{round}{t('followup.badge')}</span>
              <h3 className="text-lg font-bold text-ink">{t('followup.title')}</h3>
            </div>

            {/* Action checklist */}
            <div>
              <label className={labelCls}>{t('followup.actions_label')}</label>
              <div className="space-y-2 mt-1">
                {followUpActions.map((action, i) => (
                  <div key={i} className="border border-border rounded-xl p-3">
                    <label className="flex items-start gap-3 cursor-pointer min-h-[44px] py-1">
                      <input
                        type="checkbox"
                        className="mt-0.5 w-6 h-6 rounded accent-[var(--brand)] shrink-0"
                        checked={action.done}
                        onChange={() => setFollowUpActions(prev => prev.map((a, j) => j === i ? { ...a, done: !a.done } : a))}
                      />
                      <span className={`text-base flex-1 leading-snug ${action.done ? 'text-muted font-medium' : 'text-muted'}`}>{action.recommendation}</span>
                    </label>
                    {action.done && (
                      <select
                        className="mt-2 ml-9 text-base border border-border rounded-lg px-3 py-2.5 bg-surface-sunken text-ink min-h-[44px] w-[calc(100%-2.25rem)]"
                        value={action.result}
                        onChange={(e) => setFollowUpActions(prev => prev.map((a, j) => j === i ? { ...a, result: e.target.value } : a))}
                      >
                        <option value="">{t('followup.result_default')}</option>
                        <option value="완전 해결">{t('followup.result_resolved')}</option>
                        <option value="부분 개선">{t('followup.result_partial')}</option>
                        <option value="변화 없음">{t('followup.result_unchanged')}</option>
                        <option value="오히려 악화">{t('followup.result_worse')}</option>
                      </select>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Overall change */}
            <div>
              <label className={labelCls}>{t('followup.change_label')}</label>
              <select className={selectCls} value={followUpChange} onChange={(e) => setFollowUpChange(e.target.value)}>
                <option value="">{t('followup.change_default')}</option>
                <option value="개선됨 (빈도 줄었지만 아직 발생)">{t('followup.change_improved')}</option>
                <option value="변화 없음">{t('followup.result_unchanged')}</option>
                <option value="오히려 악화됨">{t('followup.result_worse')}</option>
                <option value="다른 불량이 새로 발생">{t('followup.change_new_defect')}</option>
              </select>
            </div>

            {/* Notes */}
            <div>
              <label className={labelCls}>{t('followup.notes_label')}</label>
              <textarea
                className={`${inputCls} h-20 resize-none`}
                placeholder={t('followup.notes_placeholder')}
                value={followUpNotes}
                onChange={(e) => setFollowUpNotes(e.target.value)}
              />
            </div>

            {/* Follow-up photo */}
            <div>
              <label className={labelCls}>{t('followup.photo_label')}</label>
              <div
                className="border-2 border-dashed border-border-strong rounded-xl p-4 text-center cursor-pointer hover:border-[var(--brand-border)] transition-colors min-h-[80px] flex flex-col items-center justify-center"
                onClick={() => {
                  const input = document.createElement('input');
                  input.type = 'file';
                  input.accept = 'image/*';
                  input.multiple = true;
                  input.onchange = (e) => {
                    const files = (e.target as HTMLInputElement).files;
                    if (files) addFollowUpImages(files);
                  };
                  input.click();
                }}
              >
                <p className="text-base text-muted">{t('followup.photo_click')}</p>
                {followUpImages.length > 0 && (
                  <div className="flex gap-2 mt-2 justify-center flex-wrap">
                    {followUpImages.map(img => (
                      <div key={img.id} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.preview} alt="" className="w-16 h-16 object-cover rounded-lg border" />
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setFollowUpImages(prev => prev.filter(i => i.id !== img.id)); }}
                          className="absolute -top-1 -right-1 w-5 h-5 bg-danger text-ink rounded-full text-xs flex items-center justify-center before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:w-[var(--touch-min)] before:h-[var(--touch-min)]"
                        >×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Settings hint */}
            <div className="bg-surface-sunken rounded-xl p-3 border border-border">
              <p className="text-[length:var(--text-body)] text-muted font-medium">{t('followup.settings_hint')}</p>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { setShowFollowUpForm(false); setRound(prev => Math.max(1, prev - 1)); }}
                className="px-4 py-3 rounded-xl border border-border-strong text-muted text-base font-medium hover:bg-surface-sunken transition-colors min-h-[var(--touch-cta)]"
              >
                {t('submit.cancel')}
              </button>
              <button
                type="button"
                onClick={handleFollowUpSubmit}
                disabled={isLoading}
                className="flex-1 bg-brand hover:bg-brand-ink disabled:opacity-50 text-on-brand font-bold py-3 px-6 rounded-xl transition-colors min-h-[var(--touch-cta)] text-base"
              >
                {isLoading ? t('submit.analyzing') : `${round}${t('submit.followup')}`}
              </button>
            </div>
          </div>
        )}
      </div>

      <AuthModal open={authOpen} onClose={handleAuthClose} />

      {/* 하단 sticky 진단하기 바 (입력 단계에만) */}
      {!result && (
        <div className="fixed bottom-0 inset-x-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom,var(--safe-area-inset-bottom,0px))]">
          <div className="max-w-3xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3">
            <div className="flex-1 min-w-0 text-[length:var(--text-label)] sm:text-sm leading-tight text-center sm:text-left">
              {!effectiveDefectType
                ? <span className="text-muted font-medium">{t('step1.defect_required_gate')}</span>
                : demoReady
                  ? <span className="text-muted">{t('sticky.demo_hint')}</span>
                  : user
                  ? (
                    <span className="text-faint flex items-center justify-center sm:justify-start gap-1 flex-wrap">
                      <span className="text-ink">{t('sticky.credit_cost')}</span>
                      <span className="text-faint">·</span>
                      {t('nav.credits')} <span className="font-bold text-ink tabular-nums">{credits ?? '–'}</span>
                      <span className="text-faint">·</span>
                      <Link href="/pricing" className="text-brand-ink font-bold">{t('nav.topup')}</Link>
                    </span>
                  )
                  : <span className="text-faint">{t('sticky.login_hint')}</span>}
            </div>
            <button
              type="button"
              onClick={handleDiagnose}
              disabled={isLoading || !effectiveDefectType}
              className="ui-cta w-full sm:w-auto shrink-0 px-6 min-h-[var(--touch-cta-lg)] rounded-[4px] text-[length:var(--text-subhead)] font-black gap-2 disabled:bg-surface-sunken disabled:text-faint"
            >
              {isLoading ? (
                <>
                  <svg className="animate-spin w-5 h-5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  {t('submit.loading')}
                </>
              ) : t('submit.start')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DiagnosePage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center min-h-screen"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-brand"></div></div>}>
      <DiagnoseContent />
    </Suspense>
  );
}
