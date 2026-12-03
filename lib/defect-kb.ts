// lib/defect-kb.ts — 불량 추정 트리 KB (버전은 아래 KB_VERSION)
// 정본: docs/defect_taxonomy.md. 수치 범위: lib/resin-kb.ts 참조(중복 금지).
// 거버넌스: 출력은 "추정/조정안", 게이트는 "조언"톤("~일 수 있다"), 제조사 브랜드명 0.
// 수정 순서: taxonomy.md → 이 파일 → KB_VERSION bump → eval 회귀.
import type { ResinSpec } from './resin-kb';

export const KB_VERSION = 'defect-kb-v1.31';

export type Cause = {
  rank: number;
  cause: string;
  category: 'Machine' | 'Material' | 'Mold' | 'Method';
  baseProbability?: number;
  trigger: string;
  evidence: string;
  verification: string;
  adjustment: string;
};

export type DefectNode = {
  id: string;
  nameKo: string;
  nameEn: string;
  phase: string;
  discriminators: string;
  typicalSeverity?: string;   // 통상 심각도 힌트 — 모델 과대평가 방지용 가이드
  causes: Cause[];
  patternHints?: Record<string, string>;
  sharedGates?: string[];
  priorityLogic?: string;
  source?: string;
  confidence?: 'verified' | 'contested' | 'estimated';
  // verified  = sourceRefs 있음 + 문헌 일치 (WS1 검증 통과). 블로그·트레이드지 1건(Common Practice)만으로는 verified로 올리지 않는다(v1.30에서 4개 노드 하향).
  // contested = sourceRefs 있음 + 문헌 충돌 미해소 (WS2 처리 중)
  // estimated = 미검증 (구 high/med는 전부 여기로 — AI 종합 출처라 등급 근거가 없었다)
  sourceRefs?: string[];   // 개별 문헌 인용 + 검증 상태(예: "NOT verified (paywall)") — 정직한 출처 추적용
  verifiedAt?: string;     // sourceRefs 최근 검증일(ISO)
};

export type SharedGate = {
  id: string;
  appliesTo: string[];
  trigger: string;
  guidance: string;
  flags?: string;
};

// ── 공유 게이트 ────────────────────────────────────────────────
export const SHARED_GATES: Record<string, SharedGate> = {
  mold_temp_insufficient: {
    id: 'mold_temp_insufficient',
    appliesTo: ['weld_line','flow_mark','short_shot','fiber_readout','surface_gloss','tiger_stripe','record_groove','gate_blush','insert_bond_failure'],
    trigger: '금형온도 설정값 < resin-kb 권장 하한(GF 강화는 GF 범위 하한). 금형온도가 미입력이면 super-engineering 수지·GF 강화 수지에 한해 확인 조언으로 붙인다. 입력값이 권장 범위 안이면 붙이지 않는다(v1.30).',
    guidance: `[금형온도 조언 — 참고용]
- 세팅값과 실제 금형표면 온도는 차이가 있을 수 있습니다. 배관 열손실로 실제 온도가 설정보다 최대 40°C 낮을 수 있습니다.
- 금형 개폐 시 heat sink, 웜업샷 부족(예열 10샷·15분+) 시 실제 온도가 낮을 수 있습니다.
- GF 강화 수지: 금형온도 부족 → 섬유 표면노출·백화 가능성이 있습니다.
- Super EP(PPS·PEEK 등): 결정화 부족 → 강도·치수 불안정 가능성이 있습니다.
- 초기 샷에만 발생 → 워밍업 부족 가능성. 지속 발생 → 가열 용량 부족 가능성.
- 일반(비가압) 온수기는 약 90~95°C가 한계입니다. 가압식 온수기(~149°C)·가압수(~160°C)·오일 TCU(~288°C)로도 모자라면 카트리지(히터봉) 직접 삽입 방식이 도움될 수 있습니다.
- 금형 실측(표면 2mm 내 열전대)이 가능하면 확인 권장(강제 X).`,
  },
};

// ── 불량 KB (진입점 12종 + 그 밖의 노드. 전체 목록은 docs/defect_taxonomy.md §2) ──
export const DEFECT_KB: Record<string, DefectNode> = {

  // ─── 1. Short Shot (미성형) ─────────────────────────────────
  short_shot: {
    id: 'short_shot', nameKo: '미성형', nameEn: 'Short Shot', phase: '충전',
    typicalSeverity: 'medium~high (전수 미충전·기능부품 강도 직결 시 high)',
    discriminators: '말단·리브·보스 미충전. 단면 매끄럽고 광택=단순 미충전 / 끝단 탄화=Air Trap 겸발 / 복수 캐비티 균등=사출량(쿠션)·공정조건 / 특정 캐비티 편중=게이트·런너 밸런스. 쿠션 0(스크류 바닥 닿음)=계량 부족 / 쇼트가 무작위로 섞이고 보압 중 스크류가 계속 전진=체크링 누설(Eastman).',
    causes: [
      { rank: 1, cause: '사출 압력·속도·멜트온도 부족', category: 'Machine',
        baseProbability: 50,
        trigger: '충전 말단 고저항 구간에서 압력·속도 부족',
        evidence: '사출압·속도·멜트온도 입력값. resin-kb meltC·moldC 범위 대비.',
        verification: '사출속도 10% 씩↑ 단계 테스트. 최대 캐비티압 모니터.',
        adjustment: '멜트온도↑, 사출속도↑(과하면 제팅·플래시), 사출압↑.' },
      { rank: 2, cause: '게이트·런너 과소 또는 특정캐비티 밸런스 불량', category: 'Mold',
        baseProbability: 25,
        trigger: '특정 캐비티만 반복 미충전, 또는 게이트 단면이 벽두께 대비 과소. 게이트/벽두께 비는 설계 출발값 참고 범위일 뿐 출처마다 40~90%로 다르다(고점도 아크릴·경질 PVC는 상단). 이것만으로 단정하지 말 것.',
        evidence: '게이트 타입·캐비티 수. 특정 캐비티 패턴 여부.',
        verification: '불량 캐비티 위치 기록. 런너 밸런스 검토. 사출압 트레이스에서 압력이 충전 초반(~20%)부터 오르면 게이트 과소 의심(Hatch, 트레이드지 단일 출처).',
        adjustment: '게이트 확대, 런너 밸런스 수정, 캐비티 수 조정.' },
      { rank: 3, cause: '금형온도 과저 또는 벤트 막힘', category: 'Mold',
        baseProbability: 15,
        trigger: 'resin-kb 권장 금형온도 미달 또는 Air Trap 겸발(끝단 탄화)',
        evidence: '금형온도 입력값. 벤트 청소 이력.',
        verification: '금형온도 10°C 올린 후 재시험. 벤트 청소 후 재시험.',
        adjustment: '금형온도↑, 벤트 추가·청소.' },
      { rank: 4, cause: '계량·쿠션 부족 또는 체크링 누설(샷량 자체가 모자람)', category: 'Machine',
        baseProbability: 10,
        trigger: '쿠션 0(스크류가 바닥에 닿음) 또는 쿠션이 샷마다 흔들림. 미성형이 무작위로 섞임. 보압 중 스크류가 계속 전진. 단 실측 피크 사출압이 기계 최대(또는 설정 한계)에 붙어 있으면 쿠션 0은 계량 부족이 아니라 압력 한계의 결과일 수 있다(우선순위 로직 참조).',
        evidence: '쿠션·계량 입력값. 샷별 쿠션 변동. 미성형의 무작위성.',
        verification: '쿠션이 남는지부터 확인(0이면 다른 조정 전에 계량부터). 같은 조건 연속 샷의 쿠션·중량 변동 기록 → 흔들리면 체크링·배럴 마모 점검.',
        adjustment: '계량 증가(쿠션 확보), 체크링·스크루 팁 점검·교체. 순위는 4번이지만 확인 순서는 가장 먼저다(쿠션이 0이면 압력·속도를 올려도 샷량이 모자라다).' },
    ],
    patternHints: {
      '특정 캐비티': '2순위(게이트 밸런스) 강점 분기',
      '끝단 탄화': 'Air Trap 겸발 — 벤팅 먼저 확인',
      '배치 산발': '쿠션 변동·체크링 누설(Machine) 먼저 확인 → 다음 Material(건조·로트 점도)',
    },
    sharedGates: ['mold_temp_insufficient'],
    priorityLogic: '쿠션이 남는지 먼저 본다(0이면 계량부터, 4순위). 단 쿠션 0과 함께 실측 피크 사출압이 기계 최대에 근접하면(형체력까지 최대 근접이면 더 확실) 근본은 설비 용량 한계(압력 제한 충전)다: 계량 부족을 1순위로 두지 말고, 사출속도·사출압 상향을 권하지 말 것(더 올릴 여유가 없어 속도 제어가 무너진다). 충전 저항을 낮춰 피크압을 내리고(멜트·금형온도↑, 게이트·러너 확대, 속도 프로파일 조정), 쿠션 확보(계량 증가)는 병행 조치로 두며, 근본 대책으로 더 큰 사출압·형체력 용량의 기계 이관 검토를 명시한다. 특정캐비티만=Mold 우선. 전체 균등=Machine/Method. Air Trap 겸발=벤팅 먼저. 미성형과 플래시가 한 샷에 함께 나오면 캐비티 간 충전 불균형(러너 밸런스)·벤트 막힘·형판 변형을 먼저 본다(압력을 올리면 플래시가, 내리면 미성형이 커지는 시소).',
    source: 'synthesis-1.1,taxonomy-1', confidence: 'verified',
    sourceRefs: [
      'Plastics Technology — How to Properly Size Gates, Runners and Sprues (gate 40~70% of wall by viscosity; body not fetch-verified 2026-10-26)',
      'Eastman Chemical — Processing and mold design guidelines (SP-TRS-5344): leaking check valve → random short shots; short-shot remedy order starts with cushion (kb-research 2026-10-26)',
      'B. Hatch — The troubleshooter: Sizing the gate, PlasticsToday 2003 (gate 50~90% of wall by resin; pressure rise at ~20% fill = undersized gate; single trade source)',
    ],
    verifiedAt: '2026-07-28',
  },

  // ─── 2. Flash (플래시/버) ──────────────────────────────────
  flash: {
    id: 'flash', nameKo: '플래시/버', nameEn: 'Flash', phase: '충전/보압(형체력·점도 침투)',
    typicalSeverity: 'medium (소량·외관). 치수·기능 직결 시 medium~high',
    discriminators: '파팅면 전체둘레=클램프 부족·과압 / 특정위치 반복=금형마모·핀 clearance / 이젝터핀 주변=clearance / 다캐비티에서 일부 캐비티만=먼저 차는 캐비티의 과충전(러너 밸런스) 또는 그 캐비티 파팅면. 플래시와 수축·미성형이 한 샷에 공존=캐비티 간 충전 불균형.',
    causes: [
      { rank: 1, cause: '클램프력 부족 + 과도 사출·홀드압', category: 'Machine',
        baseProbability: 55,
        trigger: '캐비티압×투영면적 > 클램프력. 사출·홀드압 과고.',
        evidence: '클램프력·사출압·홀드압 입력값.',
        verification: '클램프력 계산: 형체력(tf) ≈ 투영면적(cm²) × 캐비티내압(kgf/cm²) ÷ 1000. 캐비티내압 미측정 시 300~500 kgf/cm² 대입(≈2.1~3.6 US ton/in²). 업계 가이드(RJG 등)는 3~5 US ton/in²로 더 높고 박육일수록 상단이므로, 하한값만으로 클램프 부족을 배제하지 말 것. US ton 명판과 비교 시 tf×1.10. 블루마킹(밀착패턴).',
        adjustment: '클램프력↑(과도시 벤트 압착→Diesel 주의), 홀드압↓, V/P 전환 앞당김.' },
      { rank: 2, cause: '파팅면 마모·이물·평행도 불량', category: 'Mold',
        baseProbability: 30,
        trigger: '특정 위치 반복. 금형 장기 사용 이력.',
        evidence: '게이트 타입. 불량 위치 패턴.',
        verification: '블루마킹(파팅면 밀착 패턴). 이물 육안 확인.',
        adjustment: '파팅면 재연마, 이물 제거, 이젝터핀 clearance 수정.' },
      { rank: 3, cause: '극저점도 super EP(PPS 계열 등) — 홀딩압·정밀도 우선', category: 'Material',
        baseProbability: 10,
        trigger: 'PPS 계열 우선(저플래시 전용 그레이드가 존재할 만큼 알려진 문제). LCP는 문헌상 오히려 저플래시 특성(저전단에서 점도 급상승) — LCP에서 flash 발생 시 수지 특성이 아니라 과열·과보압·PL 정밀도를 먼저 의심. + 파팅면 전체 or 미세 버.',
        evidence: '수지 종류(resin-kb tier=super-engineering). 불량 분포.',
        verification: '홀딩압↓ + V/P 전환 앞당김 후 재시험.',
        adjustment: 'holding/packing 압력 최소화, V/P 전환 위치 앞당김, PL면 정밀도 점검. (단순 클램프력↑만으론 한계)' },
      { rank: 4, cause: '저점도 수지 + 고온', category: 'Material',
        baseProbability: 5,
        trigger: 'PP·PA·POM 등 저점도 수지, 멜트온도 과고',
        evidence: '수지 종류(resin-kb 참조). 멜트온도.',
        verification: '멜트온도 10°C↓ 후 재시험.',
        adjustment: '멜트온도 소폭↓, 사출속도↓.' },
    ],
    patternHints: {
      '전체 둘레': '1순위(클램프·과압) 강점 분기',
      '특정 위치': '2순위(금형마모) 강점 분기',
      '일부 캐비티만|N개 중 M개|특정 캐비티': '공정(전체 압력) 문제가 아니라 캐비티 간 차이. 늘 같은 번호가 넘치면 러너 밸런스(먼저 차는 캐비티 과충전) 또는 그 캐비티 파팅면·게이트 마모. 확인: 불량을 캐비티 번호별로 집계, 보압을 끈 숏샷으로 캐비티별 충전 정도 비교, 캐비티별 중량 측정.',
      '보압 내리면 수축|압 내리면 수축|올리면 버|미성형 동시': '시소 = 캐비티마다 받는 압력이 다르다는 신호. 한 다이얼(보압·사출압)로 둘 다 만족하는 값이 없으니 압력 미세조정을 반복 권고하지 말 것. 공정으로는 속도 충전 후 V/P 전환을 조금 앞당겨 폭을 줄이는 정도이고, 근본은 금형(러너 밸런스, 닳은 게이트 복원, 넘치는 캐비티 파팅면, 캐비티별 냉각·핫러너 온도). 문제 캐비티 차단은 임시 대책임을 명시.',
      '이젝터 주변': '이젝터 clearance 확인',
      'PPS|극저점도': '3순위(super EP) — holding압↓+V/P 앞당김 우선',
      'LCP': '수지 특성 아님(LCP는 저플래시 수지, Celanese). ① 과보압(1순위: 보압↓·V/P 앞당김) ② 멜트온도를 권장 하한 쪽으로↓ ③ PL 정밀도·금형 조립 불일치(2순위) 순으로 의심',
    },
    sharedGates: [],
    priorityLogic: '다캐비티에서 일부 캐비티만 넘치면 클램프·과압(1순위)보다 캐비티 간 충전 불균형·그 캐비티 금형 상태를 먼저 본다(어느 캐비티인지 입력에 없으면 번호별 집계를 요청). 역설 주의: 클램프력 과도 → 벤트 압착 → Diesel 겸발. 일반론은 필요최소 클램프력. 단 PPS는 공급사가 금형 허용 범위 내 높은 형체력을 권하는 경우가 있어 클램프력↑도 1차 대책이 될 수 있다(벤트 압착은 burn 위치로 확인). PPS 등 극저점도=holding압↓+V/P 전환+PL면 정밀도. LCP flash는 수지 탓이 아니라 과열·과보압·PL 정밀도.',
    source: 'synthesis-1.2,taxonomy-2', confidence: 'verified',
    sourceRefs: [
      'KEYENCE Injection Molding Formulas — F(tf)=p(kgf/cm²)×A(cm²)÷1000, cavity pressure 300~500 kgf/cm²',
      'Plastics Technology — Clamp Tonnage: More Is Better...Right? (over-tonnage → crushed vents, burns, cracked cavity block)',
      'RJG — Why Machine Tonnage Matters and How to Set It Correctly (3~5 tons/in², clamp force optimization study)',
      'Celanese — Vectra LCP Precision Molding Tech Tips (LCP keeps flash formation low)',
      'PlasticsToday — The Troubleshooter Part 65: LCP ("doesn\'t flash"; fix = lower barrel heat + underpack)',
      'Find Out About Plastics — 6 Inputs for Reducing Flash Behaviour of PPS (low-flash grades exist)',
    ],
    verifiedAt: '2026-07-28',
  },

  // ─── 3. Jetting (제팅) ─────────────────────────────────────
  jetting: {
    id: 'jetting', nameKo: '제팅', nameEn: 'Jetting', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: '게이트서 시작하는 구불구불한 지렁이·뱀 줄무늬. 게이트 중심 동심원=레코드홈 / 유동방향 물결=흐름자국 / 직선=웰드라인(게이트서 시작 X)과 구분. 게이트 앞 탁한 덩어리나 거기서 끌려 나온 줄=콜드슬러그 / 곧은 방사형 은빛 줄=은줄과도 구분(v1.31).',
    causes: [
      { rank: 1, cause: '게이트 위치·크기 부적절 + 사출속도 과고', category: 'Mold',
        baseProbability: 60,
        trigger: '게이트가 오픈공간 정면. 게이트 두께가 벽두께 대비 과소(설계 출발값은 수지·출처마다 40~90%로 다르다: PE/PP는 낮은 쪽, PC류·고점도는 높은 쪽. 비율만으로 단정하지 말 것).',
        evidence: '게이트 타입. 사출속도. 불량 패턴(구불선).',
        verification: '사단사출 1단 속도만↓ → 소멸=Process / 미소멸=Gate 설계.',
        adjustment: '게이트통과 속도↓(다단), 게이트 위치 벽면방향, 게이트 확대.' },
      { rank: 2, cause: '멜트온도·금형온도 과저', category: 'Method',
        baseProbability: 25,
        trigger: '멜트온도 resin-kb 권장 하한 근방. 제트 조기 고화.',
        evidence: '멜트온도·금형온도 입력값.',
        verification: '멜트온도 10°C↑ 후 재시험.',
        adjustment: '멜트온도↑, 금형온도↑.' },
    ],
    patternHints: {
      '구불구불': '제팅 특징. 게이트 속도·위치 확인.',
      '동심원': 'record_groove(레코드홈)로 재분류 검토',
      '속도를 낮춰도·게이트를 넓혀도 그대로': '제팅이 아닐 수 있다. 닮은 불량과 감별: 노즐 선단의 찬 수지(cold_slug), 감압으로 빨려든 공기·수분 줄(silver_streak). 10~20% 단사출로 수지가 게이트에서 들어오는 모양을 본다(가는 줄기로 쏘아지면 제팅, 탁한 덩어리가 선두면 콜드슬러그). 같은 처방(속도↓·게이트 확대)을 되풀이하지 말 것.',
      '이관·다른 기계에서는 양품': '같은 게이트로 양품이 나왔으므로 게이트 설계를 1순위로 두지 말 것. 노즐(팁·맞춤·온도), 실제 게이트 통과 속도(스크류 지름·응답 차이), 감압·건조 차이를 먼저 확인.',
    },
    priorityLogic: '기본은 게이트 통과 속도와 게이트 배치. 단 1단 속도를 충분히 낮췄고 게이트도 넓혔는데 그대로이거나, 같은 금형이 다른 기계에서는 양품이었다면 게이트 설계(금형 수정)를 1순위로 올리지 말고 단사출 관찰과 기계 쪽 차이 확인을 먼저 둔다.',
    sharedGates: [],
    source: 'synthesis-1.3,taxonomy-3', confidence: 'estimated',
  },

  // ─── 4. Weld Line (웰드라인) ───────────────────────────────
  weld_line: {
    id: 'weld_line', nameKo: '웰드라인', nameEn: 'Weld Line', phase: '충전',
    typicalSeverity: 'medium (외관). GF 수지 강도 직결·기능부품 시 high',
    discriminators: '홀·보스·코어핀 주변, 멀티게이트 합류부 가는 선. 합류각<135°=weld(강도저하 큼) / >135°=meld. GF수지=강도 모재 대비 큰 폭 저하(통상 50~80%↓로 인용되나, PA6-GF30 실측은 유지율 59.6~66.5% = 33.5~40.4%↓ — 수지·GF함량·웰드각에 따라 편차가 크므로 단정하지 말 것). 닦아도 안 지워지는 구조적 선. 닦으면 옅어지는 백색 잔류물이면 웰드 아님 → mold_deposit(석출) 검토.',
    causes: [
      { rank: 1, cause: '멜트온도 부족 (비강화 수지에서 강도 지배 인자)', category: 'Method',
        baseProbability: 45,
        trigger: '멜트온도 resin-kb meltC.min 근방 또는 미달. 비강화 수지(PP·PE 등)면 본 순위 그대로 적용, GF 강화 수지면 2순위(보압)·3순위(게이트)를 상향 검토.',
        evidence: '노즐·배럴 온도 입력값. resin-kb meltC 범위 대비.',
        verification: '멜트온도 +10℃ 후 V홈 깊이 감소 확인(7→3μm 사례) — 외관 지표이며 강도 검증은 아님.',
        adjustment: '멜트온도↑(비강화 수지에서 최우선), 금형온도↑. GF 수지에서는 외관·연신 개선 목적이며 강도 개선 효과는 미미.' },
      { rank: 2, cause: '홀드압·사출속도 부족', category: 'Machine',
        baseProbability: 20,
        trigger: '홀드압 사출1차압의 50% 미만. 사출속도 느림.',
        evidence: '홀드압·사출속도 입력값.',
        verification: '홀드압 단계↑ 후 웰드선 감소 확인.',
        adjustment: '홀드압↑, 사출속도↑.' },
      { rank: 3, cause: '게이트 위치·구조적 웰드 불가피', category: 'Mold',
        baseProbability: 20,
        trigger: '홀·보스·코어핀 존재. 멀티게이트. 구조상 합류 위치 이동 필요. GF 함유 + 강도·파단 요구 기능부품이면 본 순위를 우선 검토.',
        evidence: '게이트 수·위치. 제품 구조(홀·보스 유무). GF 함유 여부·강도/파단 요구 여부.',
        verification: '게이트 위치 이동 시뮬레이션(Moldflow).',
        adjustment: '게이트 위치 이동(근본), 웰드 예측위치 벤트, 고유동 그레이드.' },
    ],
    patternHints: {
      '홀 주변 반복': '3순위(구조적 웰드) — 게이트 위치 변경 검토',
      '특정 캐비티': '런너 밸런스 검토',
      '강도 저하': 'GF 수지=섬유 배향 문제. 조건 조정 한계 → 게이트 위치 검토',
      '파단|부러짐|강도 부족|기능 불량': 'GF 수지면 섬유 배향 단절 = 조건 조정만으로는 모재 수준 회복 불가 영역(보압↑으로 일부 개선은 가능). 게이트 위치 이동·웰드 위치 이동(금형)이 근본 대책. 조건 권고 시 한계를 명시할 것',
    },
    sharedGates: ['mold_temp_insufficient'],
    priorityLogic: '구조적 웰드(홀·코어핀 등)=조건만으론 한계, 게이트 위치 이동이 근본. 강도·파단 요구 시나리오(기능부품·GF 수지)에서는 Mold(게이트 위치) 원인을 우선 검토 — 비강화 수지(PP·PE 등)는 멜트온도가 웰드 강도의 주요 인자(분자 확산·힐링 지배)다. GF 강화 수지는 멜트온도·금형온도의 강도 기여가 미미하고(연신·외관엔 유효) 보압이 웰드 강도의 최대 공정 인자다. 다만 개선폭은 한 자릿수~약 10% 수준이고 범위 안에서 비단조일 수 있다. 어느 경우든 조건만으로 모재 수준 회복은 안 된다. 외관 양품 ≠ 강도 OK.',
    source: 'synthesis-1.4,taxonomy-4', confidence: 'verified',
    sourceRefs: [
      'Polymers (MDPI) 15(20):4102 (2023) — PA6+30%GF: packing pressure dominates weld UTS; melt temp affects elongation, not UTS. Full text verified 2026-07-28',
      'Wu & Liang (cited in 15:4102 intro) — PP/HDPE: melt temp dominates weld strength. Original full text NOT verified (paywall)',
      'Jadhav & Gaval et al., J. Thermoplastic Composite Materials (2023) — packing pressure effect on stagnation weld-line strength',
      'Mokarizadehhaghighishirazi et al., Polymer Composites (2024) — fiber orientation at weld plane',
      'Materials (MDPI) 17(14):3428 (2024) — PA6-GF30: base UTS 110 MPa vs weld line 65.51~73.19 MPa (retention 59.6~66.5%). Full text verified 2026-07-28',
    ],
    verifiedAt: '2026-07-29',
  },

  // ─── 5. Air Trap / Burn Mark (에어트랩·버닝) ───────────────
  air_trap_burn: {
    id: 'air_trap_burn', nameKo: '버닝/가스마크', nameEn: 'Burn Mark', phase: '충전',
    typicalSeverity: 'high (탄화·열분해 가스 안전 위험. POM=포름알데히드)',
    discriminators: '흑갈~흑색 탄화, 최말단·리브끝·보스내부·코너, 탄냄새. 은선(흰색·게이트서 시작·탄화없음)·변색(전체·위치 비선택)과 구분. 세 갈래: 충전 말단·파팅면·리브 끝의 늘 같은 자리=갇힌 공기(벤트성 디젤) / 게이트 근처에서 왔다 갔다=배럴·노즐·게이트 체류 열분해 / 은빛 실무늬를 달고 옴=수분·휘발분.',
    causes: [
      { rank: 1, cause: '벤트 부족·막힘', category: 'Mold',
        baseProbability: 55,
        trigger: '벤트 없음 또는 탄화 퇴적 막힘. 동일 위치 반복.',
        evidence: '불량 위치(말단·리브끝·보스 내). 기존 금형 갑작 발생=막힘 의심.',
        verification: '벤트 청소 후 재시험. Progressive Short-Shot(에어트랩 위치 확인).',
        adjustment: '벤트 추가·청소(최우선). 깊이 가이드: 결정성(PA·PP·PE 등 저점도) 0.013~0.025mm, 비결정성(ABS·PC 등) 0.025~0.076mm — 범위 하한부터 가공 후 플래시 없으면 증분(현장 표준 관행). PA는 0.012~0.020mm(공급사 벤트 깊이 표 상한 0.020).' },
      { rank: 2, cause: '사출속도 과고', category: 'Machine',
        baseProbability: 30,
        trigger: '사출속도 입력값 과다. 속도↓ 시 소멸 확인.',
        evidence: '사출속도 입력값.',
        verification: '사출속도 30~50%↓ 후 재시험.',
        adjustment: '사출속도↓, 다단 사출 적용.' },
      { rank: 3, cause: '클램프력 과고 → 벤트 압착', category: 'Machine',
        baseProbability: 10,
        trigger: '클램프력 계산값 대비 과도 적용. 플래시 없는데 버닝.',
        evidence: '클램프력 입력값. 투영면적 대비.',
        verification: '클램프력 필요최소로↓ 후 벤트 개방 확인.',
        adjustment: '클램프력 필요최소로↓.' },
    ],
    patternHints: {
      '말단 고정': '벤팅 먼저 확인(말단 고정 탄화는 불충분 벤팅의 대표 신호)',
      '기존 금형 갑작 발생|안 나던 게 갑자기|갑자기': '공정 창이 서서히 틀어진 게 아니라 무언가 바뀐 것 — 온도·속도를 내리기 전에 변경점부터: 벤트 막힘(탄화·석출 퇴적), 원료 로트·재생재 비율, 체크링·스크루 마모, 최근 금형 세정·수리.',
      '형체력 내리니 옅어짐|형체력 낮추면': '파팅면이 열려 갇힌 가스가 빠진 것 = 벤트성 확정 단서. 단 형체력 하향은 확인용이지 양산값이 아니다(버·치수 변동) → 그 자리 벤트 청소·추가가 대책.',
      '게이트 근처|간헐|왔다 갔다': '벤트성 아님 가능성 — 배럴·노즐 체류 열분해 축(discoloration 1순위: 퍼지 후 한동안 깨끗하면 확정). 벤트 가공을 먼저 권하지 말 것.',
      '은줄 동반|실무늬 동반': '수분·휘발분 축(silver_streak) — 건조 확인이 먼저.',
      '탄냄새': 'POM은 포름알데히드, PVC는 염화수소, ABS는 스티렌계 자극성 가스. 온도 엄수·환기.',
    },
    sharedGates: [],
    priorityLogic: '자리가 고정된 말단 탄화는 벤팅 최우선. 온도·속도·형체력을 내리면 옅어지지만 그건 가스를 덜 만드는 것이고, 생긴 가스를 빼는 것(벤트)과는 다른 일이다 — 낮추기만 반복하면 콜드·미성형·치수 변동이 온다. 전체 속도를 통으로 내리기보다 가스가 갇히는 구간 직전만 다단 감속. 클램프력 과도=벤트 압착 역설. 신금형=벤트 설계 누락 검토.',
    source: 'synthesis-1.5,taxonomy-5', confidence: 'estimated',
  },

  // ─── 6. Flow Mark (흐름자국) ───────────────────────────────
  flow_mark: {
    id: 'flow_mark', nameKo: '흐름자국', nameEn: 'Flow Mark', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: '유동방향 물결·줄무늬. 제팅(구불선)·타이거스트라이프(유동수직 광택밴드)·레코드홈(동심원)과 구분. 닦아도 안 지워지는 표면 요철. 닦으면 옅어지는 백색 가루·얼룩이면 flow 아님 → mold_deposit(석출)·가스 응축 검토.',
    causes: [
      { rank: 1, cause: '금형온도 과저', category: 'Mold',
        baseProbability: 50,
        trigger: 'resin-kb moldC.min 미달. 특히 초기샷·워밍업 불충분.',
        evidence: '금형온도 입력값. resin-kb 권장 대비.',
        verification: '금형온도 10°C↑ 후 줄무늬 감소 확인.',
        adjustment: '금형온도↑.' },
      { rank: 2, cause: '사출속도 과저·멜트온도 과저', category: 'Method',
        baseProbability: 30,
        trigger: '멜트온도 resin-kb min 근방. 속도 느림.',
        evidence: '멜트온도·속도 입력값.',
        verification: '속도 단계↑ 또는 멜트온도↑ 후 재시험.',
        adjustment: '멜트온도↑, 사출속도↑, 사출압↑.' },
    ],
    patternHints: {
      '초기 샷에만': '워밍업 부족. 금형온도 안정화 후 재확인.',
      'PP·탈크·EPDM(범퍼·내장) + 유동 수직 광택/무광 교대 밴드|속도 올리니 악화': 'tiger_stripe로 분류 전환 — 이 노드의 속도↑ 처방을 쓰지 말 것(밴드가 더 촘촘해진다). 금형온도↑ + 감속·등속 충전. 속도를 조금 올렸을 때 옅어지면 흐름자국·레코드홈, 촘촘해지면 타이거스트라이프.',
      '레코드홈(동심원)': 'record_groove 분기 참조. 게이트 확대 검토.',
      '충전 끝(90%↑)에서만·전체 동시 발생': 'air_trap_burn 분기 우선 검토. 온도·속도·압력 방향과 무관하게 충전율(중량)에만 의존하면 유동현상이 아니라 last-fill 가스 포집(벤팅 불량)이다. Progressive Short-Shot으로 얼룩 첫 발생 위치 매핑 → 그 자리가 last-fill = 벤트 가공 대상.',
      '신규 금형·이관 직후': 'air_trap_burn 분기 참조. 신금형은 벤트 설계 누락이 흔하다. 같은 재료가 다른 금형에서 정상이면 재료 원인은 강등하고 금형(벤팅) 우선.',
    },
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis-3.2,taxonomy-6', confidence: 'estimated',
    sourceRefs: [
      'RapidDirect — Flow Mark in Injection Molding (rapiddirect.com): 저금형온도·저사출속도=원인, 금형온도↑·속도↑=개선. Common Practice, 코워크 확인 2026-08-15',
    ],
    verifiedAt: '2026-08-15',
  },

  // ─── 7. Sink Mark (싱크마크) ───────────────────────────────
  sink_mark: {
    id: 'sink_mark', nameKo: '싱크마크', nameEn: 'Sink Mark', phase: '보압',
    typicalSeverity: 'medium (외관)',
    discriminators: '두꺼운 벽·리브·보스 이면 얕은 함몰. Void/Bubble과 감별: 가열 시 더 꺼짐=진공보이드 / 부풂=가스포켓. 이젝터 마크와 감별: 자국 위치가 리브·보스가 아니라 뒷면 이젝터 핀 위치와 일치하면 이젝터 마크(냉각 부족·조기 이젝션)다. 이때 보압↑는 이형 저항을 키워 악화시킨다.',
    causes: [
      { rank: 1, cause: '보압·보압시간 부족', category: 'Machine',
        baseProbability: 50,
        trigger: '홀드압 < 사출1차압의 50% 또는 보압시간 < 게이트씰 시간. 여기서 1차압은 설정 한계값이 아니라 V/P 전환 시점 실측 피크 사출압(보압과 같은 표시 기준: 유압이든 수지압이든). % 규칙은 스크리닝용이며 확정은 게이트씰 시험으로.',
        evidence: '홀드압·보압시간·게이트 크기.',
        verification: 'Gate Seal Study: 보압시간 1초씩↑(늘린 만큼 냉각시간에서 빼서 총 사이클 일정 유지) → 중량 안정 시 씰 확인. 핫러너·밸브게이트는 완전히 평탄해지지 않을 수 있음. 안정 판정은 ±0.1g 또는 샷 중량의 ±0.1% 중 큰 값(소형 부품은 절대 기준, 대형 부품은 상대 기준이 맞다).',
        adjustment: '보압↑(1차압의 50~80%), 보압시간↑(게이트씰까지+1~2초).' },
      { rank: 2, cause: '게이트 조기 고화', category: 'Mold',
        baseProbability: 25,
        trigger: '게이트 과소 또는 금형온도 과저 → 게이트 동결 빠름. 감별: 설정 보압시간에서도 중량이 계속 늘면 1순위(보압 부족), 씰 시간이 짧게(조기 평탄) 나오는데 싱크가 지속되면 이 순위.',
        evidence: '게이트 타입·크기. 금형온도.',
        verification: 'Gate Seal Study로 씰 시점 확인. 게이트 확대 후 재시험.',
        adjustment: '게이트 확대(두께·랜드), 게이트를 두꺼운 부위 쪽으로 이동 검토, 금형온도가 권장 하한 미달이면 상향. 핫러너·밸브게이트는 게이트(팁) 온도와 핀 타이밍 확인.' },
      { rank: 3, cause: '쿠션 없음·불안정 또는 체크링 누설(보압이 제품까지 전달되지 않음)', category: 'Machine',
        baseProbability: 10,
        trigger: '쿠션 0(스크류 바닥), 쿠션이 샷마다 흔들림, 또는 쿠션이 계량 스트로크의 큰 비율로 과대(용융물 압축으로 보압 응답이 둔해짐). 보압·보압시간을 바꿔도 싱크가 그대로.',
        evidence: '쿠션·계량 입력값(쿠션/계량 비). 샷별 쿠션·중량 변동. 보압 변경 이력과 반응.',
        verification: '보압 중 스크류 위치가 계속 전진하는지 관찰(전진=체크링 누설). 연속 샷 쿠션·중량 기록. 쿠션을 적정(수 mm~계량의 약 10% 안쪽)으로 맞춘 뒤 재시험.',
        adjustment: '계량 조정으로 쿠션 적정화, 체크링·스크루 팁 점검·교체.' },
      { rank: 4, cause: '결정성 고수축 수지', category: 'Material',
        baseProbability: 10,
        trigger: 'PP·PA·POM·PBT 등 결정성 수지 + 두꺼운 벽.',
        evidence: '수지 종류(resin-kb crystalline 여부). 벽두께.',
        verification: '보압 충분 적용 후에도 지속=설계(coring) 검토.',
        adjustment: '보압↑, 냉각시간↑, coring으로 벽두께 균일화(리브·보스 뿌리 두께 축소). 금형온도 과고도 수축을 키울 수 있다(2순위의 과저=조기 동결과 방향이 반대이니 한 방향으로만 조정하지 말 것).' },
    ],
    patternHints: {
      '리브·보스 이면': '게이트씰 우선 확인(Gate Seal Study)',
      '보압 올려도 지속': '게이트 조기고화 또는 설계 문제 검토',
      '조건 바꿔도 그대로|매 샷|계속 바꿔봤지만': '공정 미세조정 반복은 함정 → 보압이 제품까지 전달되는지부터: 게이트씰 시험(2순위), 쿠션 실측·체크링(3순위), 핫러너 게이트 온도·밸브핀, 그래도 남으면 살두께(coring) 설계. 같은 방향 조정(보압↑)을 다시 권하지 말 것.',
      '일부 캐비티만|하나 두 개씩|특정 캐비티': '캐비티 간 보압 전달 차이 — 러너 밸런스, 그 캐비티 게이트(막힘·치수), 캐비티별 냉각·핫러너 온도 편차. 캐비티 번호별 집계와 캐비티별 중량 비교를 먼저 권고. 다른 캐비티에 플래시가 함께 있으면 flash 노드의 시소 단서 참조.',
    },
    sharedGates: [],
    source: 'synthesis-2.1,taxonomy-7', confidence: 'verified',
    sourceRefs: [
      'Plastics Technology — How to Set Second-Stage (Pack & Hold) Pressure (%-rule is screening; gate seal study confirms)',
      'RJG — Injection Pressure: What Is It',
    ],
    verifiedAt: '2026-07-28',
  },

  // ─── 8. Void / Bubble (보이드/기포) ───────────────────────
  void_bubble: {
    id: 'void_bubble', nameKo: '기포/보이드', nameEn: 'Void/Bubble', phase: '보압',
    typicalSeverity: 'medium~high (구조부품 강도 직결 시 high)',
    discriminators: '내부 공동. 진공보이드(보압부족·스킨 견고) vs 가스포켓(수분·공기·압해제 팽창). 가열 감별: 꺼짐=진공 / 부풂=가스. (시험 성립 조건: 기포 지름 ≥3mm, 성형 후 4시간 이내)',
    causes: [
      { rank: 1, cause: '두꺼운 벽 + 보압 부족(진공 보이드)', category: 'Machine',
        baseProbability: 40,
        trigger: '두꺼운 단면 + 보압·보압시간 부족. 결정성(PP·PA·POM·PBT)은 수축이 커서 가중되고, PC·PMMA·PS 같은 단단한 비결정성은 표면이 꺼지는 대신 내부 보이드로 나타난다(수지 종류로 이 분기를 배제하지 말 것).',
        evidence: '수지 종류·벽두께·보압.',
        verification: '가열테스트(진공=꺼짐). 보압↑후 소멸=보압부족 가능성 높음.',
        adjustment: '보압↑, 보압시간↑, 게이트 두꺼운부위 배치.' },
      { rank: 2, cause: '수분 미건조(가스포켓)', category: 'Material',
        baseProbability: 25,
        trigger: '흡습성 수지(PA·PC·PBT·PET) + 건조 미흡. 가열 시 부풂.',
        evidence: '건조조건 입력값. resin-kb drying 권장 대비.',
        verification: '건조 강화 후 소멸=수분 가능성 높음.',
        adjustment: '건조 규정 엄수, 배압 0.5~1MPa씩↑(가스 압축 배출).' },
      { rank: 3, cause: '배압 부족으로 탈기 불충분', category: 'Machine',
        baseProbability: 15,
        trigger: '배압이 수지 권장 하한 미만(resin-kb 값 우선, 없으면 범용 하한 수지압 3.4MPa ≈ 500psi. 유압 게이지 값과 혼동 금지). 스크루 계량 시 가스 포함. 권장대 안의 배압을 원인으로 판정하지 말 것.',
        evidence: '배압 입력값.',
        verification: '배압 0.5~1MPa씩↑ 후 보이드 감소 확인. 범용 작동대 3.4~6.9MPa(500~1,000psi 수지압, RJG)는 기본값일 뿐 수지별로 다르다(예: PC Makrolon 10~20MPa 수지압, PA Zytel 저배압~무배압).',
        adjustment: '배압 소폭↑(GF 수지=섬유 파손 주의).' },
      { rank: 4, cause: '환경 온도 드리프트(낮밤 기온차) → 금형/배럴 온도 불안정', category: 'Machine',
        baseProbability: 12,
        trigger: '낮밤 기온차 큰 환경 + 두꺼운부 + 간헐 발생(겨울 문닫으면 정상). 성형조건 조정과 무관.',
        evidence: '주야·계절 발생 패턴. 금형/배럴 실측온도 안정성.',
        verification: '기온차 측정 + 사출기 차폐/격리 후 재현 확인.',
        adjustment: '사출기 차폐·격리(비닐 등)로 낮밤 온도차 차단(근본), 금형·배럴 온도 일정 유지.' },
      { rank: 5, cause: '설비·금형 하드웨어(스크류/체크링 마모·노즐후퇴 설정 부적정(과다/미사용)·코어측 벤트/오버플로우 부재)', category: 'Machine',
        baseProbability: 8,
        trigger: '성형조건 다 조정해도 무효 + 두꺼운부 보이드 고정위치. 스크류서 기포 혼입.',
        evidence: '스크류·체크링 마모 이력. 보이드 위치 고정성.',
        verification: '노즐후퇴(감압) 설정 점검 — 과다 감압은 공기를 흡입해 기포를 유발하므로 먼저 감압을 줄여 재시험(특히 핫러너). 스크류·체크링 마모 점검. 고정위치면 코어측 벤트/오버플로우 추가 후 확인.',
        adjustment: '감압을 드룰 방지 최소값까지 축소(과다 감압이 원인일 때 즉효), 스크류/체크링 점검, 보이드 고정위치면 코어측 오버플로우·가스밴트 추가.' },
    ],
    patternHints: {
      '성형조건(보압·배압·온도·속도) 다 조정해도 무효 + 두꺼운부 + 낮밤 간헐': '공정 원인 아님 → 환경 온도드리프트·설비(스크류/노즐후퇴)·금형(코어측 벤트/오버플로우) 하드웨어 우선. 성형조건 미세조정 반복은 함정. 대형기·고점도 수지(PMMA 등)에서 배럴온도가 resin-kb 권장 하한 근처면 권장 범위 상단 쪽으로 올리는 것을 조치에 넣어라(taxonomy Void/Bubble).',
      '대형기·고점도(PMMA 등)인데 배럴온도 수지 권장 하한 근처': '배럴온도 충분히 확보(수지 권장범위 상단). 과저 시 두꺼운부 충전·탈기 불리 → 보이드 가중.',
      '가열 시 부풂 + 서크백(감압·노즐후퇴)을 늘린 뒤 발생·급증': '공기 흡입 가스 포켓 → rank5 감압 축소(드룰 방지 최소값)가 1순위. 진공 보이드가 아니므로 보압·보압시간 상향은 권하지 말 것(phase=material). 실끌림 대책은 감압 증량 대신 노즐온도↓·밸브게이트 점검.',
    },
    priorityLogic: '조건무효 시 공정 미세조정에 머물지 말고 환경(온도 드리프트)·설비(스크류·노즐후퇴)·금형(벤트/오버플로우) 하드웨어 축으로 전환. 단 보압부족(rank1)·수분(rank2) 기본 단서가 명확하면 그대로 우선.',
    sharedGates: [],
    source: 'synthesis-2.2,taxonomy-8', confidence: 'verified',
    sourceRefs: [
      'Plastics Technology — How to Get Rid of Bubbles (heat test: ≥3mm bubble, part <4h old; excessive decompression causes gas bubbles)',
      'RJG — What Is Back Pressure in Injection Molding (500~1,000 specific psi; intensification ratio)',
      'Plastics Technology — Troubleshooting Mold Temperature Control (ambient conditions affect heat-transfer system)',
    ],
    verifiedAt: '2026-07-28',
  },

  // ─── 9. Warpage (휨/변형) ──────────────────────────────────
  warpage: {
    id: 'warpage', nameKo: '휨/변형', nameEn: 'Warpage', phase: '냉각',
    typicalSeverity: 'medium~high (치수규격 이탈·조립불가 시 high)',
    discriminators: '이젝트 후 형상 이탈. 전체 한방향 틀어짐=warpage / 균일 크기 변화=수축 문제(구분). GF 결정성 수지=최악.',
    causes: [
      { rank: 1, cause: '비대칭 냉각(고정측·가동측 금형온도차)', category: 'Mold',
        baseProbability: 40,
        trigger: '고정/가동 금형온도 차 >5~10°C, 또는 냉각채널 편재·유량 불균일. 결정성·GF 수지에서 증폭된다. 온도차가 입력값으로 확인되면 GF 여부와 무관하게 이것부터.',
        evidence: '금형 고정/가동측 온도(설정·실측). 휘는 방향(더 뜨거운 쪽으로 오목).',
        verification: 'CMM·정반으로 휨량 정량화. 코어/캐비티 표면 열전대 실측. 냉각회로 유량 밸런스 측정.',
        adjustment: '코어-캐비티 온도차 최소화(<5°C 목표), 냉각채널·유량 점검, 냉각시간↑.' },
      { rank: 2, cause: 'GF 섬유 배향에 따른 방향별 수축 차이', category: 'Mold',
        baseProbability: 30,
        trigger: 'GF(또는 판상 필러) 강화 수지. 금형 양면 온도가 이미 맞거나, 맞춘 뒤에도 휨이 남음. 보압·냉각 조정에 거의 반응하지 않음.',
        evidence: '강화재 종류·함량. 게이트 위치·수와 유동 방향. 냉각 균형·보압 조정 이력과 반응.',
        verification: '금형 양면 온도를 맞춘 상태에서 휨량·방향 재측정 → 남으면 배향. 유동방향/직각방향 수축을 따로 측정.',
        adjustment: '게이트 위치·수 변경으로 유동(배향) 방향 제어(근본), 저휨 그레이드(GF+미네랄 등) 검토. 공정으로는 보압·속도로 소폭 조정만 가능하고, 금형 양면 온도를 일부러 다르게 주는 보정은 임시 대책임을 명시. 열 문제가 아니므로 냉각 균형만 반복 조정하지 말 것.' },
      { rank: 3, cause: '결정성 고수축 + 두께 불균일, 또는 보압 불균일(게이트 쪽 과충전·말단 부족)', category: 'Material',
        baseProbability: 20,
        trigger: '결정성 수지(PP·POM 등) + 두께 편차 큼. 또는 게이트 근처와 말단의 수축 차이(긴 유동, 보압 전달 부족). 비결정성 수지는 이쪽을 우선 검토.',
        evidence: '수지 종류. 벽두께 min/max. 보압·보압시간, 유동 길이.',
        verification: '두께 단면 확인. 보압·보압시간 단계 변경 후 휨량 비교.',
        adjustment: '두께 균일화(coring), 보압 프로파일·보압시간 조정, 금형온도↑(결정화 완료 촉진), 이젝트 직후 냉각지그.' },
    ],
    patternHints: {
      '특정 방향 휨': 'GF 수지=섬유 배향 방향 확인',
      '냉각 맞췄는데도|보압 올려도 그대로|온도 맞춰도': 'GF 수지면 2순위(섬유 배향) — 열 문제가 아니라 배향. 게이트·유동 방향 검토로 넘어간다.',
      '냉각 후 악화': '후수축(결정성) 가능성',
      '게이트 비대칭': '게이트 대칭 배치 검토',
    },
    sharedGates: [],
    priorityLogic: '금형 양면 온도차가 입력으로 확인되면(>5~10°C) 수지와 무관하게 그것부터 맞춘다. GF 강화 수지에서 온도차가 없거나 맞춘 뒤에도 남는 휨은 섬유 배향이 주원인이다(보압은 지배 인자가 아님) → 게이트·유동 방향. 비결정성=보압 불균일·잔류응력 검토.',
    source: 'synthesis-2.3,taxonomy-9', confidence: 'estimated',
  },

  // ─── 10. Crack / Crazing (크랙/균열) ──────────────────────
  crack: {
    id: 'crack', nameKo: '크랙/균열', nameEn: 'Crack/Crazing', phase: '재료(가수분해: PA·PC·PBT·PET)/보압(과보압 잔류응력)/냉각·이형(이형응력·ESC)',
    typicalSeverity: 'medium~high (파단·강도 직결·안전 시 high, 외관 미세균열 medium)',
    discriminators: '이젝터핀 주변=이젝트 크랙 / 게이트 방사상=과보압 / 웰드부=후발 / 시간차+용제노출=ESC(잔류응력).',
    causes: [
      { rank: 1, cause: '미건조/가수분해 (PA·PC·PBT·PET 최다)', category: 'Material',
        baseProbability: 35,
        trigger: '가수분해성 수지(PA·PC·PBT·PET) + 건조 조건 미흡 또는 미입력. 이 네 계열에만 적용한다. PMMA·PS·SAN·ABS·PP 등에서 수분은 은줄·기포의 원인일 뿐 가수분해 취화로 크랙을 만들지 않으므로 이 분기를 올리지 말고 "가수분해"라고 쓰지 않는다(건조 확인은 부가 점검으로만).',
        evidence: '건조 조건. resin-kb drying 권장 대비.',
        verification: '건조 강화 후 재시험. 수분계(Karl Fischer) 측정.',
        adjustment: '건조 규정 엄수. 재생재↓(<20~30%).' },
      { rank: 2, cause: '과보압 → 잔류응력 (PC·비결정성 수지)', category: 'Machine',
        baseProbability: 35,
        trigger: '홀드압이 수지 공급사 권장 상한 초과(PC 예: Makrolon 권장 1차압의 50~75%이므로 75% 초과는 의심 신호, 확정 아님. 권장 범위 안이면 비율만으로 과보압 판정 금지). 게이트 방사상 크랙. 시간차 발현(ESC). 보압 상향 이력(싱크 해결 목적). 특히 PC.',
        evidence: '홀드압 입력값. 발생 시점(즉시 vs 시간차). 보압 이력(싱크 해결 위해 올린 경우).',
        verification: '보압 10% 단계↓ 후 재시험. 편광 응력분석.',
        adjustment: '보압↓(공급사 권장 범위 안에서 단계 하향, PC는 권장 하한 50% 근처까지. 하향 후 싱크·미성형 재발 감시), 금형온도↑(잔류응력 완화, resin-kb moldC 범위 내 상향), PC 어닐링(배치 오븐 약 110~132°C, 통상 127°C에서 벽두께 1.6mm당 약 15분: 3.2mm면 약 30분. 종료 판정은 TnP 1:3 용제 응력시험 통과 최소시간 + 5~10분). 주의: 금형온도↑는 싱크 재발 가능 → 게이트 확대 병행 검토.' },
      { rank: 3, cause: '이젝터 불량(과대·불균일)', category: 'Mold',
        baseProbability: 20,
        trigger: '이젝터핀 주변 집중. 냉각시간 부족+조기 이젝션.',
        evidence: '발생 위치(이젝터핀 주변). 냉각시간.',
        verification: '냉각시간↑ 후 재시험.',
        adjustment: '냉각시간↑, 이젝터 면적↑·균일화, 드래프트↑.' },
    ],
    patternHints: {
      '시간차 발현': '2순위(잔류응력·ESC) 강점 분기 — 보압↓ + 금형온도↑ + 어닐링',
      '이젝터 주변': '3순위(이젝트 크랙) 강점 분기',
      '용제 접촉|방청유|방청제|이형제|세정제|알코올|가소제 접촉': '2순위(ESC) — 잔류응력이 남은 부품이 약품과 만나 시간차로 갈라진다. 금형 방청제·이형제·세정제·조립 시 윤활제/접착제·연질 PVC(가소제) 접촉 이력을 확인하고, 접촉 차단과 잔류응력 완화(보압↓·금형온도↑·어닐링)를 함께.',
      '싱크마크 해결 후 발생': '2순위(과보압) 강점 분기 — 보압↓ + 금형온도↑ 병행',
      '투명 비결정성 취성 수지(PMMA·PS·SAN)': '잔류응력(금형온도 부족·급랭·게이트부 과보압)·이형응력(3순위)·ESC(알코올·세정제 접촉)를 우선. 금형온도가 미입력이면 실측을 첫 확인 항목으로, 크랙 위치·발생 시점(이형 직후 vs 시간차)을 함께 묻는다.',
    },
    sharedGates: [],
    priorityLogic: '크랙 대책으로 보압을 올리지 않는다(잔류응력↑로 크랙을 키운다). 셋팅 점검표의 보압/사출압 비가 통상(50~75%)보다 낮게 보이거나 압력이 유압값으로 의심돼도 마찬가지다: 크랙 원인으로 보압 부족을 들지 말고 보압 상향을 권고 목록에 넣지 않는다. 싱크·보이드 동반 여부를 묻는 정도로만 다룬다. 건조 조건(dryTemp·dryTime)이 resin-kb 권장 범위를 충족하면 수분(1순위) 분기를 하향하고 과보압(2순위)를 우선 검토. 홀드압이 공급사 권장 상한(PC ~75%) 초과 + 시간차 발현 + 게이트 방사상 = 잔류응력 강한 의심(편광·용제 응력시험으로 확인).',
    source: 'synthesis-2.4,taxonomy-10', confidence: 'estimated',
  },

  // ─── 11. Silver Streak (은선/은줄) — 5분기 풀 ─────────────
  silver_streak: {
    id: 'silver_streak', nameKo: '은선/은줄', nameEn: 'Silver Streak', phase: '재료준비',
    typicalSeverity: 'medium (외관)',
    discriminators: '게이트서 유동방향 방사상 은빛 줄무늬. 3종 변별: moisture(전면분산·건조후 소멸) / shear(게이트주변·지속) / thermal(황변·냄새 동반). 박리(층분리)·버닝(탄화·흑갈색)과 구분. GF 강화수지에서 흑색·안 닦이는 방사상 백화 + 건조 정상이면 은줄(splay) 아니라 GF 표면백화(fiber read-out) 의심 — 분류 전환 검토.',
    causes: [
      { rank: 1, cause: '잔류 수분에 의한 가스 발생 (moisture splay)', category: 'Material',
        baseProbability: 55,
        trigger: '흡습성 수지(PA·PC·PBT·PET·ABS) + 건조 조건 미달 또는 미입력',
        evidence: '수지 흡습성(resin-kb hygroscopic 참조). 건조 온도·시간·이슬점. 허용수분: PA66≤0.20%(무충전 기준 — GF·미네랄 충전 시 충전율에 비례해 임계 축소), PC·PBT≤0.02%, ABS≤0.10%(0.05% 이하 권장, 0.05~0.10%는 경계 → 건조 강화 재시험으로 가능성 높음).',
        verification: '건조 강화 후 소멸=수분 가능성 높음. 수분계 측정. 이슬점 −29~−40°C 확인. 노즐 퍼지 용융물이 발포·기포 다수면 수분 유력.',
        adjustment: '건조 시간·온도↑, 제습식 건조기 전환. resin-kb drying 참조.' },
      { rank: 2, cause: '열분해에 의한 가스 발생 (thermal splay)', category: 'Machine',
        baseProbability: 20,
        trigger: '배럴온도 resin-kb meltC.degradeAbove 초과 또는 체류 과다(사이클 정지·shot<배럴 25%). 황변·냄새 동반 시.',
        evidence: '노즐·배럴 온도. 사이클 시간. resin-kb meltC.degradeAbove 값 대비.',
        verification: '배럴온도 5~10°C↓ 재시험. 퍼지 3~5shot 후 소멸=잔류탄화.',
        adjustment: '배럴온도↓, 사이클단축, 체류↓(shot 비율 25~65% 권장, 넓게 잡아도 20~80%. 20% 미만이면 체류 과다).' },
      { rank: 3, cause: '과도 전단에 의한 가스 발생 (shear splay)', category: 'Machine',
        baseProbability: 15,
        trigger: '게이트 과소, 또는 사출속도·스크루 RPM이 수지 권장 상한(resin-kb 참조) 초과. 게이트 주변 집중, 건조 정상인데 지속.',
        evidence: '사출속도·배압·RPM 입력값(resin-kb 권장 상한 대비). 게이트 타입.',
        verification: '사출속도 30~50%↓ 재시험. RPM↓(GF 수지=섬유파손 주의). 배압↓ 테스트.',
        adjustment: '사출속도↓, 스크루 RPM↓(권장 상한 이하로), 배압↓(단 계량 불안정 주의), 게이트 확대, 배럴온도 소폭↑.' },
      { rank: 4, cause: '공기 혼입 (air inclusion splay)', category: 'Method',
        baseProbability: 7,
        trigger: '서크백(감압) 과다 또는 벤팅 불량. 비흡습 수지(PP·PE·PS)에서 발생.',
        evidence: '서크백 설정값. 수지 흡습성(resin-kb 참조).',
        verification: '서크백 축소 후 재시험. 벤팅 청소 후 재시험. 감압 스트로크 2.5~10mm(0.1~0.4in) 초과 시 과다 의심.',
        adjustment: '서크백↓, 벤팅 청소·추가, 사출속도↓.' },
      { rank: 5, cause: '리그라인드·오염에 의한 가스 (contamination splay)', category: 'Material',
        baseProbability: 3,
        trigger: '재생재 비율 >20% 또는 이종수지·마스터배치 오염.',
        evidence: '재생재 비율 입력값. 원료 로트 이력.',
        verification: '버진 수지 단독 런 후 소멸=오염 가능성 높음.',
        adjustment: '재생재 비율↓(<20%), 원료 검사, 완전 퍼지.' },
    ],
    patternHints: {
      '건조후 소멸': '1순위(수분) 가능성 높음',
      '황변동반': '2순위(열분해) 강점 분기',
      '게이트주변 지속': '3순위(전단) 강점 분기',
      'PP|PE|PS|비흡습': '3~4순위(전단/공기) 우선. 수지 자체 흡습 가능성은 낮다. 예외: 탈크·충전 PP, 겨울철 찬 원료의 결로, 흡습성 마스터배치·첨가제는 표면 수분으로 은줄을 낼 수 있으니 이 단서가 있으면 수분도 확인.',
      '재가동 첫 샷': '1순위(수분 재흡수) 또는 2순위(체류 열분해)',
      '오후|시간경과|간헐|N샷마다': '열축적 누적(배럴온도↑) 또는 전단 누적(RPM·속도) → 2순위(thermal)·3순위(shear) 우선. 건조 정상이면 1순위(수분) 아님.',
      'GF강화|유리섬유|GF30 + 안닦임·방사상 백화 + 건조정상': 'fiber_readout(GF 표면백화)로 분류전환 — 은줄(수분 splay) 아님. 금형온도↑가 1순위.',
      '메탈릭|펄|MIC|알루미늄 + 각도 의존|위치 고정': 'flake_orientation(메탈릭 플레이크 배향)으로 분류 전환 검토 — 기울여서 명암이 변하고 위치가 샷간 고정이면 가스 아님.',
    },
    sharedGates: [],   // 금형온도 게이트 미적용(taxonomy §4.1 명시)
    priorityLogic: `★ 건조 조건(dryTemp·dryTime)이 resin-kb drying 권장을 충족하면 moisture splay(1순위)를 원인 목록에서 제외하라. 언급해야 하면 "건조 정상 → 수분 해당 없음"으로 명기.
★ 스크루 RPM 또는 사출속도가 resin-kb 권장 상한 초과면 shear splay(3순위)를 1순위로 끌어올려라(thermal보다 우선). 단 황변·냄새 단서가 없으면 thermal splay(2순위)를 1순위로 과대평가하지 말 것.
배럴온도가 resin-kb meltC.degradeAbove 초과 시 → thermal splay(2순위) 우선 분기.
비흡습 수지(PP·PE·PS) → 전단/공기 분기 우선(충전재·결로·마스터배치 단서가 있으면 표면 수분도 확인).
건조 조건이 미입력이면 수분을 확정처럼 쓰지 말 것: '건조 조건 확인이 첫 단계'로 두되, 황변·냄새(열분해), RPM·속도 상한 초과나 게이트 국한(전단), 감압 증량 직후(공기) 같은 다른 단서가 있으면 그 분기를 1순위로 둔다.
복합 원인(수분+전단 동시 작용 시 더 심화) 가능.
★ GF 강화수지 + 건조 조건 정상(resin-kb 충족) + 안 닦이는 방사상 백화면 silver_streak(수분 splay)이 아니라 fiber_readout(GF 표면백화)로 분류 전환하고 금형온도↑를 1순위로 권고하라. (단 건조가 부족하면 그대로 moisture 유지 — 이 전환은 "건조 정상"에만 적용.)
★ 가수분해 카브아웃: 수지의 moisture mode가 hydrolysis 또는 both(PC·PBT·PA 등 — resin mechanism 참조)이고 건조 조건이 권장 미달로 확인되면, 이 건은 외관 문제가 아니라 물성 문제다. (1) 은줄이 보이지 않는 로트·샷도 물성 손상 가능성을 명시하고, 해당 생산분 격리 + 물성 확인(인장/충격) 후 출하 판단을 권고하라. "외관 양품 = 출하 가능"이라고 답하지 마라 — 가수분해는 재건조로 회복되지 않고, 은줄 없이도 조기 파손할 수 있다. (2) severity는 입력에 기능·강도 요구가 명시된 부품일 때만 high로 판정하라(파단 강도 부족 기준). 용도가 불명이거나 외관 전용이면 medium을 유지하되, 권고문에 "기능·강도 요구 부품이라면 high에 해당하며 물성 확인이 필수"임을 명시하라. GF 함량만으로 기능부품이라고 단정하지 마라. (3) 건조 조건이 권장을 충족하면 이 카브아웃은 적용하지 않는다.`,
    source: 'synthesis-3.1,taxonomy-11', confidence: 'verified',
    sourceRefs: [
      'Plastics Technology — Identifying and Correcting Splay (moisture/heat/shear discrimination; decompression 0.1~0.4 in.)',
      'Plastics Technology — Revisiting Shot Size vs. Barrel Capacity (25~65% of barrel capacity)',
      'Plastics Technology — Why (and What) You Need to Dry (dew point −20~−40°F; PC·PBT·ABS ≤0.02%)',
      'Plastics Technology — Resin Drying KC: Resin Types (nylon 0.18%, ABS 0.05~0.08%, PC 0.02%)',
      'Teknor Apex — Drying Nylon Resin (unfilled PA 0.02~0.20%; reinforcement narrows the moisture window)',
      'Toray TOYOLAC ABS Processing Information (<0.1%, preferably 0.05%; non-dried ABS causes silver streaking)',
    ],
    verifiedAt: '2026-07-28',
  },

  // ─── 12. Discoloration (변색) ──────────────────────────────
  discoloration: {
    id: 'discoloration', nameKo: '변색', nameEn: 'Discoloration', phase: '재료준비',
    typicalSeverity: 'medium. 유해가스 동반(POM 포름알데히드·PVC 염화수소 등) 시 high',
    discriminators: '전체 황변=체류·온도 과다(사이클 재개후 개선) / 국부 흑줄=핫러너·데드존(위치 반복) / 흑점=탄화잔류(퍼지후 개선) / 끝단 burn=벤팅 diesel / 색불균일=안료·마스터배치.',
    causes: [
      { rank: 1, cause: '배럴온도·체류 과다 (열분해)', category: 'Machine',
        baseProbability: 45,
        trigger: '배럴온도 resin-kb meltC.degradeAbove 초과 또는 체류 과다.',
        evidence: '배럴온도. 체류시간(≈ 사이클 ÷ shot 비율, shot 비율 20%면 사이클의 약 5배). resin-kb meltC 대비.',
        verification: '배럴온도 5~10°C↓. 사이클단축. 퍼지 3~5shot.',
        adjustment: '멜트온도↓, 사이클단축, shot 비율 25~65% 권장(넓게 잡아도 20~80%. 20% 미만이면 체류 과다 → 적정 크기 사출기 검토).' },
      { rank: 2, cause: '수분+고온 가수분해 (PA·PC·PBT·PET)', category: 'Material',
        baseProbability: 25,
        trigger: '흡습성 수지 + 건조 미흡 + 고온.',
        evidence: '건조 조건. 수지 종류.',
        verification: '건조 조건을 사양과 대조(부족이면 강화, 과다면 하향) 후 재시험.',
        adjustment: '건조 규정 엄수(부족·과다 양방향 확인: PA는 과건조도 황변 원인, 열풍건조기는 80~90°C 이하), 온도↓.' },
      { rank: 3, cause: '벤팅 diesel 또는 핫러너 과열', category: 'Mold',
        baseProbability: 20,
        trigger: '끝단 고정위치 탄화(diesel) 또는 핫러너 특정존 과열.',
        evidence: '불량 위치 패턴. 핫러너 온도 설정.',
        verification: '벤팅 청소 후 재시험. 핫러너 존별 온도 점검.',
        adjustment: '벤트 재가공, 핫러너 프로파일 최적화.' },
    ],
    patternHints: {
      '사이클 재개후 개선': '1순위(체류) 가능성 높음',
      '퍼지후 개선': '잔류탄화(스크루 마모·데드존)',
      '위치 고정': '벤팅 diesel 또는 핫러너 과열',
      '색불균일|분산 줄무늬|마스터배치 분산': '안료·MB 분산 불량(전체 열변색 아님 — 분산 줄무늬는 color_streaks 계열). 배압 상향은 소폭이 아니라 단계적 대폭(현재 대비 2배 수준 목표) + 스크루 RPM 하향 병행(혼련 확보). 단 황변·흑줄이 함께 보이면 이 처방 보류(1순위 체류·열분해 레버와 반대). GF 수지는 섬유 파손 주의.',
    },
    sharedGates: [],
    source: 'synthesis-3.3,taxonomy-12', confidence: 'estimated',
  },

  // ── 나머지 18종 골격 (append-friendly) ──────────────────────

  delamination: {
    id: 'delamination', nameKo: '박리', nameEn: 'Delamination', phase: '재료준비(이종수지 오염·이형제)/충전(과전단·저멜트·금형 과냉 — 원료 변경 이력이 없고 게이트 근방에 몰리면 이쪽)',
    typicalSeverity: 'medium (외관). 강도 요구 부품의 층분리 파단 우려 시 high',
    discriminators: 'fish scale 층 분리. 손톱으로 층 벗겨짐. 은선(흰 줄)과 구분. 2차 사출(오버몰드)·인서트의 계면 접착 불량은 이 노드가 아니다 — 소재 조합의 접착 적합성·1차 기재 온도·계면 온도 축으로 본다.',
    causes: [
      { rank: 1, cause: '이종수지 오염', category: 'Material',
        trigger: '재료교체 이력. 비상용 폴리머 혼입.',
        evidence: '원료 로트 이력. DSC 용융점(이종 피크).',
        verification: 'DSC. 버진 수지 단독 런.',
        adjustment: '완전 퍼지·원료검사·리그라인드 배제.' },
      { rank: 2, cause: '이형제 과다', category: 'Mold',
        trigger: '이형제 사용량 과다.',
        evidence: '이형제 사용 로그.',
        verification: '이형제 없이 테스트.',
        adjustment: '이형제 최소화, 금형 청소.' },
      { rank: 3, cause: '충전 중 과전단(차가운 용융물 + 금형 과냉)', category: 'Method',
        trigger: '게이트·스프루·러너 단면 과소, 사출속도 과고, 멜트온도 낮음. 게이트·스프루 근방 층 박리.',
        evidence: '게이트 타입·크기. 사출속도·멜트온도 입력값.',
        verification: '사출속도↓·멜트온도↑ 단독 시험 후 재확인.',
        adjustment: '멜트온도↑, 사출속도↓, 스프루·러너 단면 확대, 게이트 형식 변경(핀게이트→필름게이트), 벽두께 증대 검토.' },
    ],
    source: 'synthesis-3.4,taxonomy-13', confidence: 'estimated',
  },

  fiber_readout: {
    id: 'fiber_readout', nameKo: 'GF 표면백화', nameEn: 'Fiber Read-out', phase: '충전(표층 형성)',
    typicalSeverity: 'medium (외관)',
    discriminators: 'GF수지 표면 흰 방사상 흔적·거침. 흑색 부품서 두드러짐.',
    causes: [
      { rank: 1, cause: '금형온도 과소(섬유 캡슐화 실패)', category: 'Mold',
        baseProbability: 60,
        trigger: 'GF 강화 + resin-kb moldC.gf 범위 미달.',
        evidence: '금형온도. resin-kb moldC.gf 대비.',
        verification: '금형온도 10°C↑ 후 개선 확인.',
        adjustment: '금형온도↑(단일 최대 효과 — GF 강화는 비강화 대비 금형온도 상단 필요: 예 PA66 비강화 ~70°C vs GF ~100°C, 공급사 가이드). 배럴온도는 공급사 권장 범위 내 유지 — GF라고 배럴을 더 올리지 마라(PA66은 비강화와 권장 멜트 동일 285~305°C, 과열은 체류 열화만 유발).' },
    ],
    priorityLogic: '섬유 백화 대책으로 금형온도나 사출속도를 낮추지 않는다(표층이 더 빨리 굳어 섬유가 더 드러난다). 금형온도가 이미 GF 권장 범위 안(특히 상단)이면 1순위를 내리지 말고 다음 순서로 본다: 설정값이 아닌 실측 금형 표면온도(설정과 차이·국부 저온), 사출속도↑(표층이 굳기 전에 충전), 보압·보압시간이 표면 밀착에 충분한지, 멜트는 공급사 범위 안에서 유지. 박육(≤1.5mm)·핀포인트 게이트면 표층 고화가 빨라 이 순서가 더 중요하다.',
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis-3.5,taxonomy-14', confidence: 'estimated',
    sourceRefs: [
      'Glass-Filled Nylon Molding Guide (nylon.com.tw): 저금형온도=GF 표면노출 원인, 금형온도↑=해법(수지리치 표층). 정확 몰드온도 수치는 resin-kb 공급사 검증값(~100°C) 우선. Common Practice, 코워크 확인 2026-08-15',
    ],
    verifiedAt: '2026-08-15',
  },

  surface_gloss: {
    id: 'surface_gloss', nameKo: '표면거침/광택불균일', nameEn: 'Surface Roughness/Gloss', phase: '충전/보압(표면 복제)',
    typicalSeverity: 'medium (외관)',
    discriminators: '먼저 방향을 확인: 유광(경면)면에서 광택이 부족·얼룩인지, 엠보(시보·부식)면에서 번들거리는지. 두 경우는 조치 방향이 반대다. 광택 전이(고/저광택 교대 경계선) vs 전체 거침. flow mark(유동방향 줄무늬)와 구분. 분류전환: GF 강화 수지에서 유리섬유가 하얗게 비쳐 보이는 거침·광택 저하면 Fiber Read-out(GF 표면백화)으로 보고 phase는 충전(표층 형성)으로 판정한다.',
    causes: [
      { rank: 1, cause: '금형온도 과저·불균일', category: 'Mold',
        baseProbability: 55,
        trigger: 'resin-kb moldC.min 미달 또는 금형면 온도 편차 >5°C.',
        evidence: '금형온도. resin-kb 권장 대비.',
        verification: '광택계(60°/20° GU) 매핑.',
        adjustment: '금형온도↑, 냉각채널 점검, 폴리싱.' },
      { rank: 2, cause: '보압 과소(표면 복제 불충분)', category: 'Machine',
        trigger: '홀드압 낮음.',
        evidence: '홀드압 입력값.',
        verification: '홀드압↑ 후 gloss 개선 확인.',
        adjustment: '보압↑.' },
      { rank: 3, cause: '유동선단 속도 변동·흐름 정체(외관면 통과 중 감속·재가속)', category: 'Machine',
        trigger: '외관면 통과 중 다단 속도 전환 또는 헤지테이션. 광택 전이선이 샷마다 같은 위치. (주기적 광택/무광 교대 밴드가 속도↑로 악화되면 tiger_stripe로 감별)',
        evidence: '사출 다단 속도·위치 설정값.',
        verification: '외관면 통과 구간 등속 프로파일로 재시험 후 광택 비교.',
        adjustment: '외관면 통과 구간 유동선단 속도 균일화(다단 전환점은 비외관부로).' },
    ],
    patternHints: {
      '엠보|시보|부식면|텍스처|무광이어야|번들거림|너무 반짝': '엠보면의 번들거림 = 엠보 전사 부족(금형온도·보압 부족, 가스·석출로 엠보 메움, 엠보 마모). 금형온도↑·보압↑는 전사를 높여 더 무광으로 만든다(유광면과 방향이 같아 보이지만 목표가 반대). 닦이는 막이면 mold_deposit, 특정 부위만 반짝이면 엠보 마모·가스 벤트 확인.',
      '부분만|게이트에서 먼 쪽|얼룩': '금형면 온도 편차·보압 전달 편차(먼 쪽일수록 전사 부족) → 냉각회로 편차 점검, 보압·보압시간.',
    },
    priorityLogic: '광택이 높아서 문제인지 낮아서 문제인지, 유광면인지 엠보면인지가 입력에 없으면 단정하지 말고 그 확인을 첫 단계로 둔다. 유광면 광택 부족 = 금형온도↑·보압↑(표면 복제). 엠보면이 번들거림 = 전사 부족(같은 조치로 무광화) 또는 엠보 메움·마모. 엠보면이 지나치게 무광·백화 = 가스·석출·과전단 확인.',
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis-3.6,taxonomy-15', confidence: 'estimated',
  },

  dimensional_instability: {
    id: 'dimensional_instability', nameKo: '치수 불안정', nameEn: 'Dimensional Instability', phase: '보압/냉각',
    typicalSeverity: 'medium (치수). 조립·기능 공차 이탈로 전수 선별 시 high',
    discriminators: '동일조건 lot간·캐비티간·시간경과 치수 변동. warpage(형상)와 구분.',
    causes: [
      { rank: 1, cause: '결정성 수지 냉각·보압 변동', category: 'Machine',
        trigger: '결정성 수지. 보압·사이클 불안정.',
        evidence: '수지 종류. 사이클 중량 변동.',
        verification: '사이클 중량 ±0.5% 모니터.',
        adjustment: '냉각시간↑, 보압 안정화, 사이클 일정.' },
      { rank: 2, cause: 'PA 흡습 팽창 (수분 1%≈치수 0.2~0.3%↑)', category: 'Material',
        trigger: 'PA 수지. 측정타이밍 불일치.',
        evidence: '수지 종류. 측정 환경.',
        verification: '이젝트 24h 후 65%RH 안정화 후 측정.',
        adjustment: '측정 타이밍 표준화. 어닐링(후수축 선처리).' },
      { rank: 3, cause: '캐비티 간 충전·보압 차이(러너 밸런스·게이트·캐비티별 온도)', category: 'Mold',
        trigger: '다캐비티에서 늘 같은 캐비티가 크거나 작다. lot·시간과 무관하게 캐비티 번호를 따라간다.',
        evidence: '캐비티 번호별 치수·중량. 캐비티 수·러너 형식.',
        verification: '캐비티별 중량·치수 집계, 보압을 끈 숏샷으로 충전 순서 비교.',
        adjustment: '러너 밸런스·게이트 치수 보정, 캐비티별 냉각·핫러너 온도 균일화. 공정 평균값 조정으로는 캐비티 간 차이가 줄지 않음을 명시.' },
      { rank: 4, cause: '쿠션·계량 변동(체크링 마모), 금형·환경 온도 드리프트, 재생재 비율 변동', category: 'Machine',
        trigger: '같은 캐비티인데 샷·시간대별로 흔들린다. 주야·계절 패턴, 재생재 투입 시점과 일치.',
        evidence: '샷별 쿠션·중량 변동. 시간대 패턴. 재생재 비율 기록.',
        verification: '쿠션·중량 연속 기록과 치수 변동의 상관 확인.',
        adjustment: '체크링 점검, 금형온도·환경 안정화, 재생재 비율 고정.' },
    ],
    patternHints: {
      '특정 캐비티만|캐비티 간': '3순위(캐비티 간 차이) — 번호별 집계 먼저.',
      '직후 양품|시간경과 치수증가|다습 보관|이틀 뒤 초과': 'PA 흡습 팽창(material) — 성형조건 아님. 측정 타이밍 표준화·어닐링, 공정 변경 보류.',
    },
    source: 'synthesis-2.5,taxonomy-16', confidence: 'estimated',
  },

  tiger_stripe: {
    id: 'tiger_stripe', nameKo: '타이거스트라이프', nameEn: 'Tiger Stripe', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: 'PP·PP/EPDM/talc에서 유동 수직 광택/무광 교대 밴드. flow mark(유동방향)와 구분. 사출속도↑ 시 밴드 악화·간격 좁아짐 = 타이거스트라이프 확정 단서 (flow mark은 속도·온도↑로 개선 → 정반대). 메탈릭/펄 그레이드의 위치 고정 단일 줄무늬(주기 밴드 아님)+각도 의존이면 flake_orientation 감별.',
    causes: [
      { rank: 1, cause: 'PP 벽면 미끄럼(wall slip)+결정화', category: 'Material',
        baseProbability: 50,
        trigger: 'PP 계열 + 금형온도 낮음.',
        evidence: '수지 종류. 금형온도.',
        verification: '금형온도↑ 후 밴드 감소 확인.',
        adjustment: '금형온도↑(벽면 고화층 안정화, 가장 일관된 레버) + 사출속도 하향(감속)·등속(일정속도) 충전 프로파일. ★ 사출속도 상향 금지 — 악화시킴. 멜트온도는 방향을 단정하지 말 것: 올려서 나아졌다는 보고와 낮춰서 나아졌다는 보고가 모두 있다 → 해당 부품에서 소폭 양방향으로 시험할 변수로 안내(상향을 제안할 때도 "시험"임을 밝힌다).' },
      { rank: 2, cause: '재료·유동길이 기인 한계 (조건조정 한계)', category: 'Material',
        baseProbability: 30,
        trigger: 'PP/talc 장거리 유동(범퍼류). 조건만으론 완전 해소 어려움.',
        evidence: '유동길이, 수지 MI/그레이드(resin-kb 참조).',
        verification: '고유동(고MI)·개질 그레이드로 시험사출 후 밴드 감소 확인.',
        adjustment: '고유동(고MI)·핵제 개질 그레이드 검토, 게이트 위치·유동길이 설계 재검토 — 재료 기인 한계임을 명시.' },
    ],
    patternHints: {
      '속도 올리니 악화|속도↑ 악화|빠르게 하니 악화|속도 높이니': '타이거스트라이프 확정 → 사출속도↓·등속 프로파일. 속도↑ 권고 절대 금지.',
      '범퍼|장거리 유동|게이트서 멀어질수록|먼 곳일수록 심함': '유동길이 기인 → 게이트·유동길이 설계 + 고유동 그레이드 검토(재료한계).',
    },
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis-3.2,taxonomy-17', confidence: 'estimated',
    sourceRefs: [
      'Routsis Training — Correcting Tiger Striping (routsis.blog, 2013): slower injection speed·lower melt·lower pack help; 공기 함정·벽면 밀착 stick-slip 기전. Common Practice, 코워크 확인 2026-08-15',
      'J. Appl. Polym. Sci. DOI 10.1002/app.55374 (2024) — PP tiger stripe 기전. 로케이터 확인, 전문 NOT verified (paywall/403)',
      'AIP Conf. Proc. 1713:040001 (2016) DOI 10.1063/1.4942266 — tiger-striped flow mark 생성 가시화. 로케이터 확인, 전문 NOT verified (403)',
    ],
    verifiedAt: '2026-08-15',
  },

  // ─── Flake Orientation Mark (메탈릭 플레이크 배향 자국) — en-note-metallic-flake-v1 ───
  flake_orientation: {
    id: 'flake_orientation', nameKo: '메탈릭 플레이크 배향 자국', nameEn: 'Flake Orientation Mark', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: '메탈릭/펄/MIC(알루미늄 플레이크·효과안료) 그레이드 한정. 시야각 의존(부품을 굴리면 어두워지고 밝아지고 배경과 자리를 바꿈) + 샷간 위치·형상 고정(유동 교란 지점 하류). 은줄 수분(위치 랜덤, 전 각도 동일한 은빛 패치)·은줄 전단(게이트 인접 고정이지만 각도 무반응)·색줄(분산 불량, 배압 반응)·타이거스트라이프(유동 수직 주기 밴드)·게이트블러시(게이트 직후 흐림, 각도 무반응)·석출(닦임)과 감별. 솔리드/내추럴 컬러로 같은 금형을 돌려 그 줄이 사라지면 가능성 높음.',
    causes: [
      { rank: 1, cause: '유동 교란 기하에서 플레이크 배향 이탈', category: 'Mold',
        baseProbability: 55,
        trigger: '러너/게이트 단차·급전환, 게이트 직후 난류·스월, 리브/홀 후방 재합류부. 가시면 고정 위치에 출현.',
        evidence: '게이트 타입·위치. 러너/게이트 단차 여부. 줄 위치와 유동 경로 형상의 대응.',
        verification: '샷 10회 위치 고정 확인 + 부품을 굴려 명암 변화 확인. 솔리드 컬러 런에서 소멸=가능성 높음.',
        adjustment: '러너·게이트 단차 제거, 전이 라운드 처리, 게이트 확대, 게이트 이설(교란이 가시면 밖에 떨어지게). 조건 조정만으로는 기하 기인 교란이 제거되지 않음을 명시.' },
      { rank: 2, cause: '충전 프로파일 불안정 (감속-가속·헤지테이션·압력리밋 충돌)', category: 'Machine',
        baseProbability: 30,
        trigger: '가시면 통과 중 다단 감속·재가속. 또는 최대사출압이 압력리밋에 근접해 설정 속도 미달성(사실상 압력제어 충전) → 유동 선단 헤지테이션.',
        evidence: '사출 다단 속도·위치 설정값. 샷데이터 최대사출압 vs 압력리밋 여유.',
        verification: '최대사출압이 리밋에 붙는지 확인. 가시면 구간 등속 프로파일로 재시험.',
        adjustment: '가시면 통과 구간 등속(스테이지 전환은 비가시 구간으로), 압력리밋 여유 확보. 속도 절대값보다 일정함이 우선.' },
      { rank: 3, cause: '재료·안료 기인 한계 (코스 플레이크·저유동 그레이드)', category: 'Material',
        baseProbability: 15,
        trigger: '입경 큰 브라이트 플레이크, 저유동(저MI) 그레이드 + 장유동 부품.',
        evidence: '안료 입경·마스터배치 정보. 수지 MI(resin-kb 참조) 대비 유동길이.',
        verification: '파인 플레이크·고유동 그레이드 시험사출로 비교.',
        adjustment: '파인 플레이크·고유동 그레이드 검토. 기하+효과 조합에 따라 성형만으로 은폐 불가한 한계 존재 — 도장/필름/안료 형상 변경 대안을 정직하게 명시.' },
    ],
    patternHints: {
      '기울이면|굴리면|보는 각도|각도에 따라': '시야각 의존 = 이 노드 확정 단서. 가스(splay) 아님.',
      '메탈릭|펄|MIC|알루미늄 플레이크|은분': '효과안료 그레이드 + 줄무늬 → 이 노드 감별 우선.',
      '내추럴은 깨끗|검정은 깨끗|솔리드는 안 남': '배향 가능성 높음 — 유동 교란은 원래 있었고 효과안료가 드러낸 것.',
      '건조 미달|건조 안 함': 'silver_streak(수분) 우선 유지 — 건조 정상화 후 이 노드 재감별.',
    },
    priorityLogic: `★ 효과안료(메탈릭/펄) 부품에 배압 대폭 상향을 권고하지 마라 — 플레이크 파단으로 전체 광택 저하·회색화된다(색줄 노드의 배압 처방은 효과안료에 적용 금지).
★ 금형온도는 방향을 단정하지 마라 — 이 불량은 문헌 방향이 불일치한다(공정 실험은 저온 우세 보고 존재). "해당 부품에서 시험할 변수"로 안내.
건조 조건이 resin-kb 권장 미달이면 이 노드로 전환하지 않는다 — silver_streak(수분) 우선, 건조 정상화 후 재감별.
시야각 무반응 + 게이트 인접 고정이면 은줄 전단(shear splay) 또는 gate_blush 경로 유지.`,
    sharedGates: [],   // mold_temp_insufficient 부착 금지 — 금형온도 증거 방향 불확정 (silver_streak 미적용과 동일 논리)
    source: 'en-note-metallic-flake-v1', confidence: 'estimated',
    sourceRefs: [
      'Polymers 17(2):245 (2025) — Prediction Model for Flake Line Defects in Metallic Injection Molding (배향각-반사 기하, ΔF.O.T. 임계; 코워크 확인 2026-08-14)',
      'Polymers 16(15):2193 (2024) — Effect of Process Parameters on Appearance Defects of Flake-Pigmented Metallic Polymer (Taguchi: 금형온도·사출률 저측 우세, 개선 점진적; 코워크 확인 2026-08-14)',
      'Effect pigment supplier low-shear processing guidance — Common Practice (Silberline 백서 원문 사이트 이전으로 재검증 불가; NOT re-verified)',
    ],
    verifiedAt: '2026-08-14',
  },

  record_groove: {
    id: 'record_groove', nameKo: '레코드홈', nameEn: 'Record Groove', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: '게이트 중심 동심원 미세홈. 저속·저온에서 유동 선단이 간헐 정지(stick-slip)하며 형성 — 급결정화 수지(PA 등)·게이트 과소에서 흔함(수지 한정 아님).',
    causes: [
      { rank: 1, cause: '금형온도·멜트온도·사출속도 낮음(유동 선단 과냉) 또는 게이트 압력손실 과대', category: 'Mold',
        trigger: 'resin-kb moldC 미달, 또는 사출속도 느림·멜트온도 권장 하한 근방(어느 하나만으로도 발동). 게이트 과소(압력손실 과대)는 추가 가중.',
        evidence: '게이트 크기. 금형온도.',
        verification: '게이트 확대 후 재시험.',
        adjustment: '금형온도↑, 사출속도↑, 멜트온도↑. 남으면 게이트 확대(압력손실 과대 시). 제팅이 함께 보이면 게이트 통과 저속 후 고속(다단).' },
    ],
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis-3.2,taxonomy-18', confidence: 'estimated',
  },

  black_specks: {
    id: 'black_specks', nameKo: '흑점', nameEn: 'Black Specks', phase: '재료준비',
    typicalSeverity: 'medium (외관·이물). 전장·식품 등 이물 전수검사 요구 부품이면 high',
    discriminators: '소수 흑색 입자. 변색(전체·면적)과 구분.',
    causes: [
      { rank: 1, cause: '이전 수지 탄화잔류·스크루 마모', category: 'Machine',
        trigger: '수지 전환 후 발생. 퍼지 미흡.',
        evidence: '발생 패턴. 퍼지 이력.',
        verification: '퍼지 3~5shot 후 소멸=잔류탄화.',
        adjustment: '완전 퍼지, 스크루 점검, 원료 검사.' },
      { rank: 2, cause: '스크루·배럴·체크링 데드스페이스 탄화 축적 → 간헐 박리', category: 'Machine',
        trigger: '수지 전환 없이도 간헐 발생·소멸 반복. 몇 주 전 색상 잔재 관찰.',
        evidence: '발생 간헐성(주기 없음). 배럴 용량 대비 샷 비율(25% 미만=체류 과다 가중, 20% 미만이면 뚜렷).',
        verification: '스크루 인발 점검(플라이트 뒤 탄화·구색 잔류 확인). 핫러너 존별 온도 점검.',
        adjustment: '스크루 인발 세척(긁지 말 것), 배압을 기존 가이드 상한 내로 상향(플라이트 충전 개선), 샷/배럴 비율 확보, 데드스팟 적은 스크루·팁 사양 검토.' },
      { rank: 3, cause: '원료·재생재(분쇄재) 자체의 이물·탄화물 혼입', category: 'Material',
        trigger: '재생재 투입·비율 변경, 원료 로트 변경, 호퍼·건조기·이송 라인 오염과 시점이 겹침. 퍼지·세척 후에도 같은 빈도.',
        evidence: '재생재 비율·분쇄기 관리. 원료 로트 이력. 펠릿 육안 검사.',
        verification: '버진 원료 단독 런에서 소멸=원료·재생재 가능성 높음. 펠릿·분쇄품을 흰 종이에 펼쳐 육안 확인.',
        adjustment: '재생재 배제 또는 비율↓, 분쇄기·호퍼·건조기·이송 라인 청소, 원료 로트 격리.' },
      { rank: 4, cause: '안료·마스터배치·분체 컬러 응집 또는 내열 부족', category: 'Material',
        trigger: '착색품에서만 발생(내추럴은 깨끗). 분체(드라이) 컬러 사용. 고온 수지(PC 등)에 내열이 낮은 안료·캐리어.',
        evidence: '착색 방식(마스터배치·분체·컴파운드)과 투입 비율. 가공 온도 대비 안료·캐리어 내열.',
        verification: '내추럴 단독 런에서 소멸=착색제 가능성 높음. 점을 잘라 색·형태 확인(안료 덩어리 vs 탄화물).',
        adjustment: '착색제 분산 개선(혼합 방식·배압·혼련), 해당 수지 온도에 맞는 내열 안료·캐리어로 변경, 분체 컬러는 마스터배치 전환 검토.' },
      { rank: 5, cause: '핫러너 매니폴드·노즐 정체부 탄화', category: 'Mold',
        trigger: '핫러너 금형. 특정 캐비티·특정 드롭에서만 발생. 배럴 퍼지·스크루 세척 후에도 지속.',
        evidence: '캐비티 번호별 발생. 핫러너 존별 온도·출력.',
        verification: '캐비티 번호별 집계. 핫러너 존별 실제 온도 점검.',
        adjustment: '핫러너 퍼지·분해 청소, 존별 온도 점검(열전대·과열), 정체부 적은 구조 검토.' },
    ],
    patternHints: {
      '내추럴은 깨끗|착색만': '4순위(착색제 응집·내열) 우선.',
      '재생재|분쇄품': '3순위(재생재 오염) 우선 — 버진 단독 런으로 확인.',
      '특정 캐비티만': '5순위(핫러너 정체부) 우선.',
      '재가동 직후 집중': '2순위(대기 중 체류 탄화) — 대기 온도 하향·충분한 퍼지.',
    },
    priorityLogic: '탄화는 수지 분해온도 이상에서만 생긴다 — 멜트온도가 권장 하한 근처거나 미달이면 탄화물이 아니라 착색제 분산 불량·이물을 먼저 본다. 퍼지는 3~5샷으로 판정하지 말 것: 짙은 색에서 옅은 색으로 바꾼 뒤나 탄화 퇴적이 있으면 퍼징 컴파운드 또는 훨씬 많은 샷이 필요하다.',
    source: 'synthesis-4,taxonomy-19', confidence: 'estimated',
  },

  color_streaks: {
    id: 'color_streaks', nameKo: '색줄', nameEn: 'Color Streaks', phase: '재료준비',
    typicalSeverity: 'medium (외관)',
    discriminators: '안료·마스터배치 분산 불량 줄무늬. 이종수지 박리(층 분리)·변색(전체)과 구분.',
    causes: [
      { rank: 1, cause: '배압 부족 → 마스터배치 분산 불량', category: 'Machine',
        baseProbability: 55,
        trigger: '배압이 낮아 전단에너지 부족. 마스터배치 캐리어 수지 불일치.',
        evidence: '배압 입력값. 마스터배치 비율·캐리어 정보. resin-kb 권장 배압 대비.',
        verification: '배압 단계적 대폭↑(현재의 2배 수준까지, 수지 권장 배압 상한 안에서) 후 줄무늬 감소 확인.',
        adjustment: '배압 대폭 상향(단계적, 현재 대비 2배 수준 목표. 단 수지 권장 배압 상한을 넘기지 말고 계량시간·전단 발열 증가를 확인, GF 수지=섬유파손 주의), 마스터배치 비율·캐리어 수지 적합성 확인.' },
      { rank: 2, cause: '스크루 전단·혼련 부족', category: 'Machine',
        baseProbability: 30,
        trigger: '스크루 RPM이 높아 계량이 빨리 끝남(체류·혼련 시간 부족), 또는 사이클 대비 체류시간 부족. 멜트온도가 권장 하한 미달이면 분산이 더 나빠진다.',
        evidence: 'RPM 입력값. 사이클 시간(체류).',
        verification: 'RPM 소폭↓(체류시간 늘리기) 후 재시험. 혼련 구간 확인.',
        adjustment: '스크루 RPM↓(체류·혼련 시간 확보), 배압↑ 병행, 멜트온도가 하한 미달이면 권장 범위로.' },
      { rank: 3, cause: '이종수지·오염 혼입', category: 'Material',
        baseProbability: 15,
        trigger: '재료교체 이력. 리그라인드 오염.',
        evidence: '원료 로트 이력. 리그라인드 비율.',
        verification: '버진 수지+마스터배치 단독 런 후 소멸=오염 가능성 높음.',
        adjustment: '완전 퍼지·원료검사·리그라인드 배제.' },
    ],
    patternHints: {
      '내추럴 컬러서 없음': '1~2순위(배압·혼련) 분기. 마스터배치 관련.',
      '배압↑후 개선': '1순위(배압) 가능성 높음',
      '재료교체 후 발생': '3순위(오염) 강점 분기',
    },
    priorityLogic: '★ 메탈릭/펄/효과안료 마스터배치면 1순위(배압 대폭 상향) 처방 금지 — 알루미늄 플레이크 파단으로 광택 저하·회색화된다. 먼저 flake_orientation(배향 자국) 감별: 각도 의존·위치 고정이면 분산 문제가 아니다.',
    source: 'synthesis-4,taxonomy-20', confidence: 'estimated',
  },

  cold_slug: {
    id: 'cold_slug', nameKo: '콜드슬러그', nameEn: 'Cold Slug', phase: '충전',
    typicalSeverity: 'medium (외관·국부 강도)',
    discriminators: '스프루·노즐 냉각 선단(고화수지) 캐비티 유입. 게이트 앞에 탁한 덩어리가 박히거나, 거기서 끌려 나온 줄(혜성 꼬리)이 게이트 부근에 남는다. 투명 수지에서는 흰 줄로 보인다. 가는 뱀 궤적=제팅 / 곧은 방사형 은빛 줄=은줄과 구분.',
    causes: [
      { rank: 1, cause: '스프루·노즐 냉각 과다', category: 'Mold',
        trigger: '노즐·핫드롭·핫러너 팁 온도 낮음. 콜드슬러그웰 없음(콜드러너).',
        evidence: '노즐온도. 금형 구조.',
        verification: '노즐온도↑ 후 재시험. 10~20% 단사출로 선두 수지가 탁한 덩어리인지 관찰.',
        adjustment: '노즐·핫드롭·핫러너 해당 구역 온도↑ 또는 단열(드룰·실끌림이 생기지 않는 범위에서), 콜드슬러그웰 추가(콜드러너).' },
      { rank: 2, cause: '노즐과 스프루 부시의 맞춤 불량·노즐 팁 차이, 감압 과다로 선단이 식고 공기가 들어감', category: 'Machine',
        trigger: '기계를 바꾼 뒤(이관) 발생. 노즐 R·구멍 지름이 스프루 부시와 맞지 않음. 감압(석백) 거리가 큼. 노즐 접촉 시간이 길어 팁이 식음.',
        evidence: '이관·기계 변경 이력. 감압 설정. 노즐 온도 실측값과 설정값 차이.',
        verification: '노즐 R·구멍 지름을 스프루 부시와 대조. 감압을 드룰이 생기지 않는 최소값으로 줄여 몇 샷 비교. 공사출로 선두 수지 상태 확인.',
        adjustment: '노즐 팁 교체·맞춤 교정, 감압 최소화, 노즐 후퇴(스프루 브레이크) 사용 시 접촉 시간 단축.' },
      { rank: 3, cause: '사이클 지연·대기 후 첫 샷', category: 'Method',
        trigger: '정지 후 재가동 첫 몇 샷, 사이클이 들쭉날쭉.',
        evidence: '발생 시점(매 샷인지 대기 후인지).',
        verification: '연속 가동 샷과 대기 후 첫 샷 비교.',
        adjustment: '대기 후 첫 샷 폐기, 사이클 일정하게 유지.' },
    ],
    patternHints: {
      '이관·기계 변경 후': '2순위(노즐 맞춤·팁·감압)를 1순위로.',
      '매 샷 같은 자리': '대기 후 첫 샷이 아니라 노즐·슬러그웰 쪽(1·2순위).',
    },
    source: 'synthesis-4,taxonomy-21', confidence: 'estimated',
  },

  sticking: {
    id: 'sticking', nameKo: '이형 불량', nameEn: 'Sticking', phase: '이형',
    typicalSeverity: 'medium (공정·이형)',
    discriminators: '캐비티 내 부착·이형 불량.',
    causes: [
      { rank: 1, cause: '드래프트 부족 + 언더컷 + 과보압', category: 'Mold',
        trigger: '드래프트 부족. 홀드압 과고.',
        evidence: '홀드압. 제품 드래프트각.',
        verification: '홀드압↓ 후 재시험.',
        adjustment: '드래프트↑, 보압↓, 이형제, 금형 연마.' },
    ],
    source: 'synthesis-4,taxonomy-22', confidence: 'estimated',
  },

  ejector_marks: {
    id: 'ejector_marks', nameKo: '이젝터 마크', nameEn: 'Ejector Marks', phase: '이형',
    typicalSeverity: 'medium (외관)',
    discriminators: '이젝터핀 위치 과도 함몰·자국. 외관면에 비쳐 싱크처럼 보여도 위치가 핀과 일치하면 이쪽. 냉각시간 단축 직후 발생, 보압↑ 시 악화가 강한 신호.',
    causes: [
      { rank: 1, cause: '조기 이젝션 + 이젝터 면적 부족', category: 'Mold',
        trigger: '냉각시간 부족. 이젝터 개수·면적.',
        evidence: '냉각시간. 이젝터 배치.',
        verification: '냉각시간↑ 후 재시험.',
        adjustment: '냉각시간↑, 이젝터 면적↑·균일 배치.' },
    ],
    source: 'synthesis-4,taxonomy-23', confidence: 'estimated',
  },

  stringing: {
    id: 'stringing', nameKo: '실끌림', nameEn: 'Stringing/Drooling', phase: '이형',
    typicalSeverity: 'medium (외관·공정)',
    discriminators: '노즐서 실처럼 끌리는 수지. 드룰링=개형 전 수지 방울.',
    causes: [
      { rank: 1, cause: '노즐온도 과고 + 서크백 부족', category: 'Machine',
        trigger: '노즐온도 과고. 서크백 설정 낮음.',
        evidence: '노즐온도. 서크백 설정.',
        verification: '노즐온도↓ 후 재시험.',
        adjustment: '노즐온도↓, 서크백 소량↑(수 mm 수준. 과다하면 노즐로 공기를 빨아들여 다음 샷 은줄·변색).' },
      { rank: 2, cause: '핫러너 게이트 냉각 부족·게이트(팁) 온도 과고', category: 'Mold',
        trigger: '핫러너 금형 + 실끌림이 기계 노즐이 아니라 게이트 쪽에서 발생.',
        evidence: '핫러너 게이트·팁 온도 설정. 게이트부 냉각 채널·냉각 인서트 유무.',
        verification: '게이트·팁 온도 단계↓ 또는 게이트부 냉각 강화 후 재시험.',
        adjustment: '게이트부 냉각 강화(게이트 냉각 인서트 등), 게이트·팁 온도↓(하향 후 게이트 블러시·미성형 재발 감시).' },
    ],
    source: 'synthesis-4,taxonomy-24', confidence: 'estimated',
  },

  parting_line_mismatch: {
    id: 'parting_line_mismatch', nameKo: '파팅라인 단차', nameEn: 'Parting Line Mismatch', phase: '이형/금형',
    typicalSeverity: 'medium (외관·치수)',
    discriminators: '파팅면 단차·어긋남.',
    causes: [
      { rank: 1, cause: '금형 마모·평행도 불량', category: 'Mold',
        trigger: '장기 사용 금형. 파팅면 이물.',
        evidence: '금형 사용 이력.',
        verification: '블루마킹.',
        adjustment: '금형 정비, 파팅면 재연마.' },
    ],
    source: 'synthesis-4,taxonomy-25', confidence: 'estimated',
  },

  brittleness: {
    id: 'brittleness', nameKo: '취성', nameEn: 'Brittleness', phase: '재료준비',
    typicalSeverity: 'high (파단·물성)',
    discriminators: '충격에 쉽게 파손. 인장강도 저하.',
    causes: [
      { rank: 1, cause: '건조 이상(부족→가수분해, 과도→열산화 열화)으로 분자량↓ 또는 재생재 과다', category: 'Material',
        trigger: '흡습성 수지(PA·PC·PBT·PET) + 건조 미흡(잔류수분 과다), 또는 건조 과도(권장 온도·시간을 크게 초과: 예 PA 권장 80°C 4~6h 대비 120°C 12h → 열산화). 재생재 비율 과다. 건조 입력값으로 부족·과도 방향을 먼저 판정하라.',
        evidence: '건조 조건. 재생재 비율.',
        verification: '버진 수지 단독 런. 건조조건 표준화.',
        adjustment: '건조 규정 엄수(잔류수분 기준 초과면 건조 강화, 온도·시간이 권장 초과면 정상화. 과도 건조에 건조 강화 처방 금지), 재생재↓.' },
      { rank: 2, cause: '배럴 과열·체류 과다로 인한 열분해(분자량 저하)', category: 'Machine',
        trigger: '배럴온도가 resin-kb meltC.degradeAbove 초과 또는 권장 상단 + 긴 체류(샷/배럴 비율 낮음, 사이클 정지). 황변·냄새·은줄 동반. 건조는 정상.',
        evidence: '배럴·노즐 온도, 샷/배럴 비율, 사이클. 변색·은줄 동반 여부.',
        verification: '배럴온도 하향·체류 단축 후 충격·굽힘 비교. 용융지수(MI) 측정으로 분자량 저하 확인.',
        adjustment: '배럴온도↓(권장 범위 중·하단), 체류↓(사이클·샷 비율), 배압·RPM 과다 여부 확인.' },
      { rank: 3, cause: '이종 수지·이물 오염, 웰드라인·날카로운 모서리 응력 집중', category: 'Material',
        trigger: '늘 같은 자리(웰드·모서리·게이트)에서 깨짐, 또는 재료 교체 직후.',
        evidence: '파단 위치·파단면. 재료 교체 이력.',
        verification: '파단 위치 집계, 버진 단독 런 비교.',
        adjustment: '완전 퍼지·원료 검사, 웰드 위치 이동·모서리 R 부여(설계).' },
    ],
    priorityLogic: '건조 입력이 권장 범위 안이면 1순위(건조)를 고집하지 말고 2순위(열분해)를 본다. 가수분해·열분해로 떨어진 분자량은 재건조나 조건 조정으로 회복되지 않으므로, 의심 생산분은 격리 후 물성 확인을 권고.',
    source: 'synthesis-2.4,taxonomy-26', confidence: 'estimated',
  },

  residual_stress_esc: {
    id: 'residual_stress_esc', nameKo: '잔류응력·ESC', nameEn: 'Residual Stress/ESC', phase: '보압/냉각',
    typicalSeverity: 'medium. 크랙 진전·ESC 파손 확인 시 high(파단)',
    discriminators: '표면응력 광학무늬. 용제접촉 후 균열(ESC). 사이클 후 시간차 크랙.',
    causes: [
      { rank: 1, cause: '과보압 → 잔류응력 과다', category: 'Machine',
        trigger: 'PC·PS 등 비결정성 + 홀드압이 공급사 권장 상한 초과(PC 예: Makrolon 권장 1차압의 50~75%. 범위 안이면 비율만으로 판정 금지).',
        evidence: '홀드압. 수지 종류.',
        verification: '편광 응력분석. 보압↓ 테스트.',
        adjustment: '보압↓(하향 후 싱크·미성형 재발 감시), 금형온도↑, PC 어닐링(배치 오븐 약 110~132°C, 통상 127°C에서 벽두께 1.6mm당 약 15분. 종료 판정은 TnP 1:3 용제 응력시험 통과 최소시간 + 5~10분).' },
    ],
    source: 'synthesis-2.4,taxonomy-27', confidence: 'estimated',
  },

  overpacking: {
    id: 'overpacking', nameKo: '과충전', nameEn: 'Overpacking', phase: '보압',
    typicalSeverity: 'medium (치수·잔류응력)',
    discriminators: '과도한 홀드압→플래시·잔류응력·이형불량 복합.',
    causes: [
      { rank: 1, cause: 'V/P 전환 지연 + 홀드압 과고', category: 'Method',
        trigger: 'V/P 전환 늦음. 홀드압 과다.',
        evidence: 'V/P 전환 위치. 홀드압.',
        verification: 'V/P 전환 앞당김 후 재시험.',
        adjustment: 'V/P 전환 앞당김, 홀드압↓.' },
    ],
    source: 'synthesis,taxonomy-28', confidence: 'estimated',
  },

  gate_blush: {
    id: 'gate_blush', nameKo: '게이트 블러시', nameEn: 'Gate Blush', phase: '충전',
    typicalSeverity: 'medium (외관)',
    discriminators: '게이트 직후 흐림·광택 저하. 흐름자국(멀리까지)과 구분. 밸브게이트 사용·게이트 국한·간헐·조건무효면 게이트 하드웨어(밸브핀·핫러너 온도) 의심. 닦이면 표면 석출(mold_deposit) 감별. 메탈릭/펄 그레이드에서 게이트 인접 줄이 각도 의존(기울이면 명암 변화)이면 flake_orientation 감별.',
    causes: [
      { rank: 1, cause: '게이트 과소 + 금형온도 낮음', category: 'Mold',
        trigger: '게이트 과소 → 급속 감압. 금형온도 낮음.',
        evidence: '게이트 크기. 금형온도.',
        verification: '게이트 확대 후 재시험.',
        adjustment: '게이트 통과 구간 1단 사출속도↓ 후 증속(다단), 금형온도↑, 게이트 확대 또는 게이트 랜드 단축(랜드가 길면 전단이 커진다 — 근본).' },
      { rank: 2, cause: '밸브게이트 핀 마모 또는 핀 타이밍/스트로크 불량', category: 'Mold',
        trigger: '밸브게이트 사용 + 게이트 주변 국한 + 간헐 + 성형조건 무효.',
        evidence: '밸브게이트 여부. 간헐성·게이트 국한.',
        verification: '금형 열고 밸브핀 선단 마모·스트로크 실측(설계 대비 ±0.1mm 이상=이상). 핀 교체 후 동일 조건 소멸=가능성 높음.',
        adjustment: '밸브핀 선단 점검·스트로크 조정·필요 시 교체.' },
      { rank: 3, cause: '핫러너 게이트(팁) 온도 부적정 — 과저 또는 과고, 또는 노즐 데드스팟 정체', category: 'Mold',
        trigger: '과저형: 게이트온도가 수지 권장 하한 근처(내열ABS·PC 등), 시작부터·간헐, 게이트부 조기 동결 흔적. 과고형: 숏샷(보압 없음)에서는 자국이 없고 보압을 걸면 나타남, 런이 진행돼 금형·팁이 데워질수록 커짐, 코어를 바꿔도 옆 캐비티로 옮겨감.',
        evidence: '핫러너 게이트·팁 온도 vs 수지 권장범위. 보압 유무에 따른 자국 변화. 런 시간에 따른 변화.',
        verification: '보압을 끈 숏샷과 보압을 건 샷 비교. 팁 온도를 5°C 단위로 한 방향씩 바꿔 재현 확인(과저 의심이면 상향, 과고 의심이면 하향).',
        adjustment: '과저형: 게이트온도↑(수지 하한 탈출), 퍼지·시트 정체/탄화 점검. 과고형: 팁 온도를 5°C씩↓(미성형·게이트 막힘 재발 감시), 게이트부 냉각 확인. 방향 단서가 없으면 한쪽으로 단정하지 말고 위 비교 시험을 먼저 권고.' },
    ],
    patternHints: {
      '1점 밸브게이트·게이트 국한·간헐·성형조건 무효': '게이트 하드웨어/열 원인(밸브핀 마모·타이밍 또는 핫러너 게이트온도 과저) 우선. 성형조건 재조정은 함정.',
    },
    priorityLogic: '조건무효 + 밸브게이트면 게이트 하드웨어(밸브핀·핫러너온도)로 전환. 핫러너 게이트온도(미점검 흔함)를 금형분해(밸브핀)보다 먼저 시도. 닦임 여부로 mold_deposit 감별.',
    sharedGates: ['mold_temp_insufficient'],
    source: 'synthesis,taxonomy-29', confidence: 'estimated',
    sourceRefs: [
      'PlasticsToday Troubleshooter Part 44 — Predictability of Gate Blush (Bob Hatch, 2000): 게이트 과도 전단이 원인, 게이트 랜드 길이(≤.030in, 깊이의 1/2) 단축이 핵심 해법. 코워크 확인 2026-08-15',
    ],
    verifiedAt: '2026-08-15',
  },

  // ─── 31. Mold Deposit / Plate-out (금형 석출/플레이트아웃) ───
  mold_deposit: {
    id: 'mold_deposit', nameKo: '금형 석출', nameEn: 'Mold Deposit', phase: '재료준비',
    typicalSeverity: 'medium (외관). 누적·전수화 시 수율 직결',
    discriminators: '닦으면 옅어지는 백색·뿌연 잔류물(표면 부착물). 닦아도 안 지워지는 구조적 불량(웰드선·플로우마크·은선 지속형·표면 요철)과 결정적으로 구분. 게이트·벤트 주변·특정 캐비티 집중. 반복생산 시 점진 누적, 금형 세정 직후 일시 소멸·재누적.',
    causes: [
      { rank: 1, cause: '수지 휘발분·첨가제 금형표면 석출(plate-out)', category: 'Material',
        baseProbability: 45,
        trigger: '고멜트온도·장시간 체류. 저분자 첨가제·난연제·활제 휘발. 금형 세정 직후 소멸 후 재누적.',
        evidence: '멜트온도·체류(사이클)시간. 세정주기 대비 재발.',
        verification: '금형 게이트·벤트 주변 표면 닦아내고 N샷 후 재출현 확인. 소멸→재누적이면 plate-out 가능성 높음.',
        adjustment: '멜트온도↓·사이클(체류)단축·금형 표면 주기 세정·벤트 추가/청소.' },
      { rank: 2, cause: '벤트 부족·막힘 → 가스 응축', category: 'Mold',
        baseProbability: 30,
        trigger: '벤트 막힘·last-fill·게이트 주변. 가스 미배출 응축.',
        evidence: '벤트 상태. 얼룩 위치(게이트·충전말단).',
        verification: '벤트 청소·추가 후 재시험.',
        adjustment: '벤트 청소·추가, 사출속도↓, 멜트온도↓.' },
      { rank: 3, cause: '이형제 과다 전사', category: 'Mold',
        baseProbability: 20,
        trigger: '외부 이형제 분무 과다.',
        evidence: '이형제 사용 로그.',
        verification: '이형제 없이 테스트.',
        adjustment: '이형제 최소화·금형 세정.' },
    ],
    patternHints: {
      '닦으면 흐려짐·지워짐': '표면 부착물 확정 — 웰드/플로우/은선(구조적·지속형) 배제, plate-out·가스 응축·이형제 우선.',
      '특정 캐비티만': '그 캐비티 표면·벤트·핫러너 노즐 데드스팟 집중. 러너밸런스·노즐온도 편차 검토.',
      '게이트 주변 반달·헤일로': 'gate_blush 병발 검토. 닦이면 석출, 안 닦이면 블러시(표면 거칠기).',
      '핫러너 청소·밸브교환에도 지속': '핫러너 내부 아닌 캐비티 표면·벤트 원인 가중. 그 캐비티 표면 세정·벤트 점검.',
    },
    sharedGates: [],
    priorityLogic: '"닦임=표면 부착물"이 분류 결정 단서. 금형 세정 후 일시 소멸·재누적이면 표면 석출 가능성 높음(plate-out 1순위와 벤트 가스 응축 2순위가 모두 이 반응을 보이므로 이 테스트로 둘을 가르지 마라. 벤트·충전말단·게이트 국소 집중이면 2순위 가중). 닦이는 잔류물을 웰드/플로우로 분류하지 마라.',
    source: 'synthesis,taxonomy-31', confidence: 'estimated',
  },

  // ─── 34. Drag Marks / Scratches (긁힘) — v1.30, 실사용 기록(11/16 PA 핫러너 특정 캐비티) ───
  drag_marks: {
    id: 'drag_marks', nameKo: '긁힘/스크래치', nameEn: 'Drag Marks/Scratches', phase: '이형',
    typicalSeverity: 'medium (외관)',
    discriminators: '세 갈래: 이형(취출) 방향으로 난 줄=이형 긁힘(드래그 마크) / 매 샷 같은 자리·같은 모양=금형 표면 흠·이물의 전사 / 위치·방향이 제각각=취출 후 취급·적재 흠. 특정 캐비티에서만 나오면 공정이 아니라 그 캐비티 금형.',
    causes: [
      { rank: 1, cause: '빼기구배 부족·측벽 엠보 대비 구배 부족 + 과보압(수축이 덜 돼 캐비티에 물림)', category: 'Mold',
        trigger: '측벽·깊은 리브에서 이형 방향으로 긁힘. 엠보(부식) 측벽. 보압을 올린 뒤 심해짐.',
        evidence: '긁힘 방향·위치(측벽). 보압·보압시간, 냉각시간. 측벽 엠보 깊이와 구배.',
        verification: '보압 단계↓ 또는 냉각시간 조정 후 긁힘 변화 확인. 긁힘이 이형 방향과 나란한지 확인.',
        adjustment: '보압·보압시간↓(싱크 재발 감시), 냉각시간 조정, 측벽 연마(이형 방향)·구배 증대(근본), 이형제는 임시.' },
      { rank: 2, cause: '금형 표면 손상·버·이물, 슬라이드·코어 간섭(전사)', category: 'Mold',
        trigger: '매 샷 같은 자리·같은 모양. 특정 캐비티에서만. 게이트·파팅면·슬라이드 경계 근처.',
        evidence: '캐비티 번호별 발생. 자국의 위치·형상 반복성.',
        verification: '캐비티 번호별 집계. 금형을 열어 그 자리 표면·모서리 버·이물 육안 확인. 핫러너면 게이트 주변 인서트·노즐 팁 돌출·손상 확인.',
        adjustment: '해당 부위 금형 수리·연마, 이물 제거, 슬라이드·코어 맞춤 점검. 공정 조정으로는 해결되지 않음을 명시.' },
      { rank: 3, cause: '취출 중 변형·쏠림(이젝터 불균형, 금형 열림 시 편심), 취출 로봇·낙하·적재 접촉', category: 'Machine',
        trigger: '위치가 조금씩 다름. 로봇 척·컨베이어·적재와 닿는 면. 금형 가이드 마모.',
        evidence: '취출 방식. 자국 위치의 샷 간 변동.',
        verification: '금형에서 손으로 조심히 꺼낸 제품과 자동 취출 제품 비교.',
        adjustment: '이젝터 균형·속도 조정, 취출 척·적재 방식 개선, 가이드핀·부시 점검.' },
    ],
    patternHints: {
      '특정 캐비티|특정 번호': '2순위(그 캐비티 금형) 우선 — 건조·온도 등 공정 원인을 올리지 말 것.',
      '게이트 근처': '게이트 인서트·핫러너 노즐 팁 주변 손상·돌출, 게이트 절단 흔적과 구분.',
      '손으로 꺼내면 없음': '3순위(취출·취급) 확정.',
    },
    priorityLogic: '긁힘은 대부분 금형·이형·취급 문제다. 온도·속도·건조 같은 성형 조건을 1순위로 올리지 말고, 방향(이형 방향인가)·반복성(같은 자리인가)·캐비티(특정 번호인가)를 먼저 확인하게 한다.',
    source: 'taxonomy-34', confidence: 'estimated',
  },

  // ─── 35. Gate Vestige (게이트 돌출·하이게이트) — v1.30, 실사용 기록(10/18 ABS 핫러너) ───
  gate_vestige: {
    id: 'gate_vestige', nameKo: '게이트 돌출', nameEn: 'Gate Vestige', phase: '이형(게이트 절단)',
    typicalSeverity: 'medium (외관·조립 간섭). 조립면·밀착면이면 치수 불량으로 high 가능',
    discriminators: '게이트 자리가 제품 면보다 튀어나와 남음(하이게이트). 실끌림(가는 실)과 구분하되 원인은 겹친다. 게이트 형식에 따라 원인이 다르다: 핫팁/핀포인트=팁 온도·게이트부 냉각·팁 위치 / 밸브게이트=핀 닫힘 타이밍·핀 길이 / 서브마린·터널=절단 시점·게이트 형상.',
    causes: [
      { rank: 1, cause: '핫팁·핀포인트 게이트부가 덜 굳은 채 분리(팁 온도 과고·게이트부 냉각 부족·냉각시간 부족)', category: 'Mold',
        trigger: '핫러너(오픈 팁) 또는 핀포인트. 돌출과 함께 실끌림. 런이 진행될수록 커짐.',
        evidence: '게이트·팁 온도 설정, 게이트부 냉각 채널, 냉각시간. 감압(서크백) 설정.',
        verification: '팁 온도 5°C씩↓ 또는 냉각시간↑ 후 돌출 높이 비교.',
        adjustment: '팁(게이트) 온도↓(미성형·게이트 막힘 감시), 게이트부 냉각 강화, 냉각시간↑, 보압 종료 후 감압 소량 확보.' },
      { rank: 2, cause: '게이트 형상·치수(랜드 길이, 오리피스 마모·확대, 팁 위치)', category: 'Mold',
        trigger: '조건을 바꿔도 높이가 일정. 금형 사용이 길어 게이트가 닳음. 특정 캐비티만.',
        evidence: '게이트 직경·랜드, 팁 선단 위치. 캐비티별 차이.',
        verification: '게이트 오리피스 직경·랜드 실측, 캐비티별 돌출 높이 비교.',
        adjustment: '게이트 인서트 교체·랜드 단축, 팁 위치 조정. 돌출이 허용되지 않는 면이면 게이트 자리에 오목부(딤플) 설계 검토.' },
      { rank: 3, cause: '과보압·보압시간 과다로 게이트부 과충전', category: 'Method',
        trigger: '보압을 올린 뒤 돌출이 커짐. 게이트 주변 광택·응력 자국 동반.',
        evidence: '보압·보압시간 이력.',
        verification: '보압·보압시간 단계↓ 후 높이 비교(싱크 재발 감시).',
        adjustment: '보압·보압시간을 게이트씰 기준으로 최소화.' },
      { rank: 4, cause: '밸브게이트 핀 닫힘 타이밍·스트로크·핀 길이 불량', category: 'Mold',
        trigger: '밸브게이트 사용. 핀 자국이 튀어나오거나 불규칙.',
        evidence: '밸브핀 닫힘 타이밍·압력, 핀 선단 상태.',
        verification: '핀 닫힘 시점을 앞뒤로 조정해 비교, 핀 선단 마모·길이 실측.',
        adjustment: '닫힘 타이밍 조정(보압 종료 직후), 핀 길이·선단 보정 또는 교체.' },
    ],
    priorityLogic: '게이트 형식을 먼저 확인한다(입력에 없으면 질문). 핫팁은 온도·냉각, 밸브게이트는 핀, 콜드러너 서브마린·핀포인트는 절단 시점과 게이트 형상. 팁 온도를 내릴 때는 미성형·게이트 블러시 재발을 함께 감시하게 한다.',
    source: 'taxonomy-35', confidence: 'estimated',
  },

  insert_bond_failure: {
    id: 'insert_bond_failure',
    nameKo: '접합불량', nameEn: 'Insert Bond Failure',
    phase: '충전(계면 침투)/냉각(CTE)',
    typicalSeverity: 'high (구조·방수 기능부 — 접합 파단·리크는 안전/기능 상실). 외관만이면 medium',
    discriminators: '인서트 사출(NMT/TRI 등 나노처리 금속+수지) 부품의 금속-수지 계면 박리·접합력 저하. 파단면으로 원인 판별: 금속면에 수지 잔류 = 현장(침투) 문제 / 금속면 맨질(수지 미잔류) = 표면처리·인서트 관리(앞단) 문제. 방수부품은 pull test 아닌 leak test.',
    causes: [
      { rank: 1, cause: '금형온도 부족(계면 조기 고화 → 나노기공 미침투)', category: 'Mold',
        baseProbability: 55,
        trigger: 'NMT/TRI 인서트 + 금형 실측온도 < 150°C. 설정값 아닌 표면 실측 기준(PPS 계열 기준의 현장 하한. PBT·PA계 본딩 그레이드는 공급사 권장 금형온도를 함께 확인).',
        evidence: '금형표면 실측온도(열전대). 파단면 금속측 수지 잔류량. 특허 EP1559542A1: 용융수지가 미세요철 침투 전 고화.',
        verification: '금형 실측온도 150°C+ 확보 후 접합강도 재확인. 온유기만으론 미달 시 카트리지 히터 삽입. 인서트 예열(200°C+) 병행.',
        adjustment: '금형 실측온도 150°C 이상 확보(하한 — 나노기공 20~50nm는 스킨층보다 세 자릿수 작아 계면 스킨 형성 즉시 침투 종료). ⚠️ 온유기(water/oil TCU) 순환만으론 세팅 150°C라도 금형 실측 100°C 미달인 경우 많다 — 실측 150°C+는 보통 금형에 카트리지 히터를 직접 삽입해야 달성된다. 150°C는 하한이고 180°C 이상도 좋다(높을수록 침투 유리). 설정값 아닌 금형표면 실측으로 확인. 인서트 예열(특허 이상조건 200°C+) 가능하면 병행.' },
      { rank: 2, cause: '사출속도·보압 부족(기공 충전·유지 실패)', category: 'Machine',
        baseProbability: 20,
        trigger: '충전 느림 → 유동선단 냉각. 보압 부족·조기 해제 → 기공서 수지 이완.',
        evidence: '충전시간·보압 프로파일. 접합강도 산포.',
        verification: '사출속도↑·보압↑·보압시간↑ 후 접합강도 개선 확인.',
        adjustment: '사출속도↑(선단이 계면서 어는 시간 단축). 보압으로 기공에 수지 압입, 계면 고화까지 유지. 단 과속·과압은 전단열화 — "세게"가 아니라 "채우게".' },
      { rank: 3, cause: '표면처리 불량/처리 인서트 관리 소홀(앞단 — 현장 판별·반송)', category: 'Material',
        trigger: '처리 미흡·오염(지문·유분·수분), 보관기간 초과로 나노기공 열화. 파단면 금속측 맨질.',
        evidence: '파단면(clean metal=미젖음). 인서트 로트·보관이력·핸들링 규정.',
        verification: '양호 로트와 교차 성형 비교. 처리·핸들링 공정 확인.',
        adjustment: '현장 조정으로 회복 불가 — 공정으로 뚫으면 필드 파단 위험. 의심 로트 격리·앞단 반송. 금형만 세게 돌려 접합 강제 금지.' },
      { rank: 4, cause: '웰드라인이 접합부 통과(국부 강도 저하·리크 경로)', category: 'Mold',
        trigger: '두 유동선단이 접합 계면서 합류. 방수부품서 리크.',
        evidence: '웰드 위치 vs 접합부. leak test.',
        verification: '게이트 위치 변경으로 웰드 이동 후 재확인.',
        adjustment: '게이트 위치로 웰드를 접합부 밖 이동. 방수부품은 air/helium leak test로 연속성 검증(pull test 아님).' },
      { rank: 5, cause: 'CTE 불일치 열사이클 열화(재료·설계 인자)', category: 'Material',
        trigger: '금속(Al ~23ppm/°C)과 수지 CTE 격차. −40↔120°C 열사이클.',
        evidence: '사용 온도범위·열사이클 이력. 접합강도 경시(예 45→25MPa).',
        verification: 'GF 보강·저CTE 조성으로 개선 확인.',
        adjustment: 'GF 강화 본딩 그레이드로 수지 CTE를 금속 근처(특허 20~40ppm/°C)로. 대표 Al+PPS GF. 사용 온도범위 정의·설계 여유. 성형 즉시 문제 아닌 내구 인자.' },
    ],
    sharedGates: ['mold_temp_insufficient'],
    source: 'nmt-series-1~4, EP1559542A1, Manufacturing Review',
    confidence: 'estimated',
    sourceRefs: [
      'Taisei Plas patent EP1559542A1 (금형/인서트온도, 수지 CTE 20-40ppm, GF+유리분말) — Google Patents 확인',
      'Manufacturing Review (Al5052+PPS 랩전단 44.2±1.2 MPa, 내구 엔벨로프) — open-access 확인',
      'GEO Nation geo-nation.com (TRI 양극산화, 수지 모재파괴) — 공식 사이트 실측',
      '진우 현장 기준: 금형 실측 150°C+ (온유기 세팅≠실측, 카트리지 히터 필요, 180°C+ 가능)',
    ],
    verifiedAt: '2026-08-13',
  },

};

// ── 헬퍼 ────────────────────────────────────────────────────────

const compact = (v: string) => v.toLowerCase().replace(/\s+/g, '');

export function getDefect(defectType: string): DefectNode | undefined {
  if (!defectType) return undefined;
  const lower = defectType.toLowerCase();
  // 직접 id 매칭
  if (DEFECT_KB[lower]) return DEFECT_KB[lower];
  // 영문 또는 한글 이름 포함 매칭(띄어쓰기 무시: '이형불량'·'치수불안정'도 같은 노드)
  const c = compact(defectType);
  for (const node of Object.values(DEFECT_KB)) {
    if (c.includes(compact(node.nameEn)) || c.includes(compact(node.nameKo))) {
      return node;
    }
  }
  // '기타'에 직접 쓴 이름은 노드 이름의 한쪽만 쓰는 경우가 많다('Stringing', '광택 불균일', '기포').
  // 이름을 '/'·'·'로 나눈 부분으로 매칭. 한 글자('버'·'휨')와 3자 이하 영문('ESC')은 오매칭 위험으로 제외.
  for (const node of Object.values(DEFECT_KB)) {
    const parts = [...node.nameEn.split(/[/·]/), ...node.nameKo.split(/[/·]/)]
      .map(compact)
      .filter(p => (/^[a-z0-9 -]+$/.test(p) ? p.length >= 4 : p.length >= 2));
    if (parts.some(p => c.includes(p))) return node;
  }
  // 현장에서 쓰는 다른 이름(정식 이름 매칭에 안 걸리는 표현만)
  for (const [id, aliases] of Object.entries(DEFECT_ALIASES)) {
    if (aliases.some(a => c.includes(compact(a)))) return DEFECT_KB[id];
  }
  return undefined;
}

/**
 * 복합 입력('플래시/버 + 미성형', '가스 뭉침/흑점')에서 함께 적힌 다른 불량 노드(최대 1개).
 * 대표 노드(getDefect)와 같은 규칙으로 찾되, 정식 이름·이름 조각·별칭 중 하나가 입력에 들어 있어야 한다.
 */
export function getSecondaryDefect(defectType: string): DefectNode | undefined {
  const primary = getDefect(defectType);
  if (!primary) return undefined;
  const c = compact(defectType);
  const namePart = (p: string) => (/^[a-z0-9 -]+$/.test(p) ? p.length >= 4 : p.length >= 2);
  for (const node of Object.values(DEFECT_KB)) {
    if (node.id === primary.id) continue;
    const parts = [...node.nameEn.split(/[/·]/), ...node.nameKo.split(/[/·]/)].map(compact).filter(namePart);
    const aliases = (DEFECT_ALIASES[node.id] ?? []).map(compact);
    if ([...parts, ...aliases].some(p => c.includes(p))) return node;
  }
  return undefined;
}

// 순서가 우선순위다(앞에서 먼저 걸린 노드가 대표). 넓은 말('가스'·'백화'·'깨짐')은 넣지 않는다 — 여러 불량에 걸친다.
const DEFECT_ALIASES: Record<string, string[]> = {
  // 앱 폼 값은 '크랙 (Crack)'인데 노드 이름은 '크랙/균열'·'Crack/Crazing'이라 이름 매칭에 안 걸렸다(6/5 v1.0부터 크랙 가이드 미주입, 11/25 발견).
  crack: ['크랙', '균열', 'crack', 'crazing'],
  // '표면 광택 불량'처럼 노드 이름 조각과 안 겹치는 직접 입력(11/25 eval cov-pet-gf30).
  surface_gloss: ['광택', 'gloss'],
  black_specks: ['검은 점', '검정 점', '까만 점', 'black spot', 'black dot', 'black speck'],
  // v1.30: 실제 추정 기록(12/2 집계)과 현장 용어. 직접 입력한 이름이 노드에 안 걸려 가이드 없이 추정되던 것.
  short_shot: ['숏샷', '쇼트샷', '쇼트', '미충전', 'short', 'non-fill', 'nonfill'],
  flash: ['바리', '넘침', 'burr'],
  sink_mark: ['싱크', '수축', '히케', 'sink', 'read-through', 'read through', '리드스루'],
  warpage: ['휨', '휘어', '뒤틀', 'warp', 'bowing'],
  air_trap_burn: ['가스탄', '탄 자국', '탄자국', '디젤', 'diesel', 'burn', 'scorch'],
  weld_line: ['웰드', '니트라인', 'weld', 'knit'],
  flow_mark: ['플로우마크', '플로마크', '플로우 마크', '물결무늬', 'flow line'],
  silver_streak: ['실버', '은조', '실무늬', 'splay', 'silver'],
  discoloration: ['황변', '누렇', 'yellowing', 'discolor'],
  jetting: ['젯팅', 'jetting'],
  delamination: ['층분리', '벗겨', 'delam'],
  mold_deposit: ['석출', '플레이트아웃', 'plate-out', 'plateout', 'plate out'],
  stringing: ['드룰', '실 끌림', 'drool'],
  ejector_marks: ['밀핀 자국', '핀 자국', 'pin mark', 'ejector'],
  fiber_readout: ['섬유 부상', '섬유 노출', '유리섬유 노출', 'gf 백화', 'glass 돌출', 'fiber'],
  color_streaks: ['색 줄', '색얼룩', '색 얼룩', 'color streak'],
  tiger_stripe: ['타이거', '호랑이', 'tiger'],
  gate_blush: ['블러시', '블러싱', 'blush'],
  brittleness: ['brittle', '잘 깨', '쉽게 깨'],
  drag_marks: ['스크래치', '긁힘', '긁힌', '긁힙', 'scratch', 'scuff', 'drag'],
  gate_vestige: ['하이게이트', '하이 게이트', '게이트 돌출', '게이트 잔여', '게이트 자국 돌출', 'high gate', 'vestige'],
};

export function getGate(gateId: string): SharedGate | undefined {
  return SHARED_GATES[gateId];
}

export function gatesFor(defectKey: string): SharedGate[] {
  const node = DEFECT_KB[defectKey];
  if (!node?.sharedGates) return [];
  return node.sharedGates.map(id => SHARED_GATES[id]).filter(Boolean) as SharedGate[];
}

function isGateTriggered(
  gate: SharedGate,
  resinSpec: ResinSpec | null,
  settings: Record<string, string>,
  filler?: string,
): boolean {
  if (gate.id !== 'mold_temp_insufficient') return false;
  const moldFixed = parseFloat(settings.moldTempFixed || '0');
  const moldMoving = parseFloat(settings.moldTempMoving || '0');
  const vals = [moldFixed, moldMoving].filter(v => v > 0);
  const moldAvg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;

  const isSuperEP = resinSpec?.tier === 'super-engineering';
  const hasGF = !!filler && filler !== '없음' && filler.toLowerCase() !== 'none' &&
    (filler.toLowerCase().includes('gf') || filler.toLowerCase().includes('glass'));

  // v1.30: 금형온도가 입력돼 있으면 권장 하한(GF는 GF 범위 하한) 미달일 때만 붙인다.
  // 이전에는 GF·super EP면 입력값과 무관하게 항상 붙어, 범위 안인데도 '금형온도 부족' 쪽으로 기울었다
  // (10/16 PC GF20 금형 115°C 실사용 오답의 뿌리).
  if (moldAvg > 0 && resinSpec) {
    const min = hasGF && resinSpec.moldC.gf ? resinSpec.moldC.gf[0] : resinSpec.moldC.min;
    return moldAvg < min;
  }
  // 미입력(또는 수지 사양 없음): GF·super EP에 한해 '실측 확인' 조언을 붙인다.
  return isSuperEP || hasGF;
}

/** 후보 고르기용 KB 목록: 한 줄에 'id | 이름 | 식별 포인트'. */
export function defectIndexText(): string {
  return Object.values(DEFECT_KB)
    .map(n => `${n.id} | ${n.nameKo} (${n.nameEn}) | ${n.discriminators}`)
    .join('\n');
}

/** 후보 고르기 응답에서 KB에 실제로 있는 id만 남긴다(중복 제거, 최대 2개). */
export function parseCandidateIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    const id = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (id && DEFECT_KB[id] && !out.includes(id)) out.push(id);
    if (out.length === 2) break;
  }
  return out;
}

export function formatDefectGuide(
  defectType: string,
  resinSpec: ResinSpec | null,
  settings: Record<string, string>,
  advSettings: Record<string, string>,
  filler?: string,
  // v1.31 후보 재확인: candidate=사용자가 직접 고른 유형이 아님(사진·설명으로 고른 후보), secondId=감별할 두 번째 후보 노드 id
  opts?: { candidate?: boolean; secondId?: string },
): string {
  const node = getDefect(defectType);
  if (!node) return '';
  const altNode = opts?.secondId && opts.secondId !== node.id ? DEFECT_KB[opts.secondId] : undefined;

  const lines: string[] = [];
  lines.push(`## 불량 추정 가이드레일 (KB ${KB_VERSION})`);
  if (opts?.candidate) {
    lines.push('※ 아래 불량 유형은 사용자가 직접 고른 값이 아니라 사진·설명으로 고른 후보다(확정 아님). 사진·설명과 맞는지 먼저 확인하고, 맞지 않으면 이 가이드를 쓰지 말고 직접 판단하라.');
  }
  lines.push(`불량: ${node.nameKo} (${node.nameEn}) | ${node.phase} Phase`);
  lines.push(`phase는 결함 메커니즘이 작동하는 단계 기준으로 판정(채택 원인의 소속 시스템 아님 — 위 노드 phase는 기본값, 결함이 형성되는 단계가 다르면 그 단계로).`);
  if (node.typicalSeverity) {
    lines.push(`통상 심각도: ${node.typicalSeverity} — 외관 불량은 원칙 medium 이하. high는 안전·전수·파단·탄화만. 과대평가 금지.`);
  }
  lines.push(`식별 포인트: ${node.discriminators}`);

  lines.push('\n우선순위 분기 조언:');
  // v1.30: 4순위 이하와 확인 방법도 넣는다. 이전에는 3순위까지만, 확인 방법 없이 들어가
  // 패턴 단서가 '5순위 감압 축소'처럼 프롬프트에 없는 순위를 가리켰다.
  for (const c of node.causes) {
    lines.push(`${c.rank}순위 [${c.category}] ${c.cause} — 활성조건: ${c.trigger}`);
    lines.push(`  증거: ${c.evidence}`);
    lines.push(`  확인 방법: ${c.verification}`);
    lines.push(`  조정안: ${c.adjustment}`);
  }

  if (node.id === 'weld_line') {
    lines.push('★ 강도·파단 요구 시나리오(기능부품·GF/필러 수지)면 금형(게이트 위치 이동·웰드 위치 이동) 대책을 권고 1순위로 명시하라. 비강화 수지(PP·PE 등)는 멜트온도가 웰드 강도의 주요 인자(분자 확산·힐링 지배)다. GF 강화 수지는 멜트온도·금형온도의 강도 기여가 미미하고(연신·외관엔 유효) 보압이 웰드 강도의 최대 공정 인자다. 다만 개선폭은 한 자릿수~약 10% 수준이고 범위 안에서 비단조일 수 있다. 어느 경우든 조건만으로 모재 수준 회복은 안 된다 — 외관 양품 ≠ 강도 OK.');
  }

  if (node.patternHints) {
    lines.push('\n패턴 단서 (defect_description 키워드 → 분기 가중):');
    for (const [hint, action] of Object.entries(node.patternHints)) {
      lines.push(`- "${hint}" → ${action}`);
    }
  }

  if (node.priorityLogic) {
    lines.push(`\n우선순위 로직: ${node.priorityLogic}`);
  }

  // v1.30: 불량 이름에 다른 불량이 함께 적혀 있으면(복합 입력) 그 노드의 요약도 붙인다.
  const second = altNode ? undefined : getSecondaryDefect(defectType);
  if (second) {
    lines.push(`\n### 함께 입력된 불량: ${second.nameKo} (${second.nameEn})`);
    lines.push(`식별 포인트: ${second.discriminators}`);
    for (const c of second.causes.slice(0, 3)) {
      lines.push(`${c.rank}순위 [${c.category}] ${c.cause} — 활성조건: ${c.trigger}`);
      lines.push(`  조정안: ${c.adjustment}`);
    }
    if (second.priorityLogic) lines.push(`우선순위 로직: ${second.priorityLogic}`);
    lines.push('두 불량이 한 샷에 함께 나오는 이유(공통 원인)를 먼저 찾고, 한쪽만 고치는 조치가 다른 쪽을 키우는지 확인하라.');
  }
  // v1.31: 사진·설명만으로는 두 불량이 갈리지 않을 때의 두 번째 후보(함께 난 불량이 아니라 닮은 불량).
  if (altNode) {
    lines.push(`\n### 감별할 다른 후보: ${altNode.nameKo} (${altNode.nameEn})`);
    lines.push(`식별 포인트: ${altNode.discriminators}`);
    for (const c of altNode.causes.slice(0, 3)) {
      lines.push(`${c.rank}순위 [${c.category}] ${c.cause} — 활성조건: ${c.trigger}`);
      lines.push(`  확인 방법: ${c.verification}`);
      lines.push(`  조정안: ${c.adjustment}`);
    }
    if (altNode.priorityLogic) lines.push(`우선순위 로직: ${altNode.priorityLogic}`);
    lines.push('두 후보 중 사진·설명과 더 맞는 쪽을 defect_type으로 쓰고, 둘을 가르는 확인 방법을 1순위 원인의 verification과 권고 앞 순위에 넣어라. 한 원인으로 단정하지 말 것.');
  }

  // 가열방식에 따른 게이트 조언 보강
  const heatingMethod = advSettings.heatingMethod || '';
  let heatingNote = '';
  if (heatingMethod === '카트리지') {
    heatingNote = '\n(가열방식: 카트리지 히터 — hot spot 주의, 금형 내 온도 불균일 가능성 확인 권장)';
  } else if (heatingMethod === '온수기') {
    heatingNote = '\n(가열방식: 온수기 — 일반(비가압)형은 약 90~95°C, 가압식은 ~149°C가 상한. 이 이상 필요 시 가압수 또는 오일 TCU 검토)';
  } else if (heatingMethod === '온유기') {
    heatingNote = '\n(가열방식: 오일 TCU — 배관 열손실로 실제 금형온도가 설정보다 최대 40°C 낮을 수 있음)';
  }

  // 공유 게이트 (트리거 충족 시만 포함)
  if (node.sharedGates && node.sharedGates.length > 0) {
    for (const gateId of node.sharedGates) {
      const gate = SHARED_GATES[gateId];
      if (gate && isGateTriggered(gate, resinSpec, settings, filler)) {
        lines.push('\n' + gate.guidance + heatingNote);
      }
    }
  }

  lines.push('\n※ 이 가이드레일은 참고 조언입니다. 최종 추정은 전체 맥락으로 하십시오.');
  return lines.join('\n');
}
