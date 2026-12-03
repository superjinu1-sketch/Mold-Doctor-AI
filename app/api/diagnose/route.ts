import Anthropic from '@anthropic-ai/sdk';
import { NextRequest, NextResponse } from 'next/server';
import { downscaleBase64 } from '@/lib/downscale';
import { tryMock } from '@/lib/mock';
import { getResinSpec, checkSettings, formatKbCompare, formatMechanism } from '@/lib/resin-kb';
import { formatDefectGuide, getDefect, defectIndexText, parseCandidateIds, DEFECT_KB, KB_VERSION } from '@/lib/defect-kb';
import { diffFollowUp, formatFollowUpDiff } from '@/lib/followUpDiff';
import { repairJsonBrackets, repairMergedKey } from '@/lib/json-repair';
import { softenDeep } from '@/lib/overclaim';
import { supabaseAdmin } from '@/lib/supabase/server';
import { getSampleDemo } from '@/lib/sample-demo';
import { matchesSampleCase } from '@/lib/sampleCase';
import { reportError } from '@/lib/observability/server';
import { checkMinVersion } from '@/lib/appVersionGate';
import { clientPlatform } from '@/lib/clientPlatform';

// JSON 문자열 값 안의 실제 줄바꿈을 공백으로 치환 (문자 단위 파싱)
function sanitizeJsonNewlines(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { out += ch; escaped = false; continue; }
    if (ch === '\\') { out += ch; escaped = true; continue; }
    if (ch === '"') { inString = !inString; out += ch; continue; }
    if (inString && (ch === '\n' || ch === '\r')) { out += ' '; continue; }
    out += ch;
  }
  return out;
}

function getApiKey(): string {
  return process.env.ANTHROPIC_API_KEY || '';
}

// Resin-specific knowledge — only the selected resin is injected into the prompt
const resinKnowledge: Record<string, string> = {
  'PA6': 'PA6: semi-crystalline, hygroscopic. Drying: 80°C 4-6hrs, target moisture <0.1%. Melt: 240-270°C. Mold: 60-90°C. Crystallization rate moderate. GF grades: higher mold temp 80-100°C, fiber orientation causes warpage. Common defects: silver streak(moisture #1), sink mark(crystallization shrinkage 1.5-2.2%), warpage(fiber orientation). Key: always check drying first.',
  'PA66': 'PA66: semi-crystalline, very hygroscopic. Drying: 80°C 4-8hrs, target moisture ≤0.08% (supplier maximum 0.2%; above it hydrolysis). Melt: 275-300°C, narrow window (up to 305°C with short residence), degradation risk rises from 310°C. Mold: 70-100°C. Shrinkage 1.2-2.0%. GF grades: mold temp 80-100°C (upper end helps surface/fiber readout). Common defects: silver streak(moisture #1 cause, >40% of all defects), burn mark(narrow processing window), warpage(GF orientation). Key: moisture is almost always the first suspect.',
  'PA46': 'PA46: semi-crystalline, very hygroscopic, very high Tm 295°C. Drying: 80°C, dehumidifying dryer (dew point -30 to -40°C); judge drying by measured moisture, not hours: <0.1% general, ≤0.05% critical (opened bags: 0.05-0.2% → 2-4h, 0.2-0.5% → 4-8h, >0.5% → 24h @105°C). Melt: 305-320°C (HF grades 315-330°C, residence <6 min). Mold: 80-120°C (120 for dimensional stability/post-shrinkage). Very fast crystallization. Shrinkage 1.5-2.5% (unfilled). Common defects: silver streak/blistering(moisture), flash(high fluidity at process temp), thermal degradation(above 330°C). Blistering after reflow soldering comes mainly from moisture the molded part absorbs afterwards, so check post-molding storage and moisture-barrier packing.',
  'PA410': 'PA410(bio-based PA): semi-crystalline, bio-based(castor oil). Tm 250°C, similar to PA66. Drying: 80°C 4-6hrs, target moisture <0.08%. 30% lower moisture uptake than PA66. Melt: 270-310°C(wide processing window). Mold: 80-120°C. Fast crystallization — up to 20% shorter cycles than PA66. Shrinkage 1.5-2.5%. Common defects: sink marks(high crystallization shrinkage, especially at thick sections — mold temp critical for balancing surface quality vs shrinkage), warpage(crystallization-induced, manage with uniform mold temp). Key: processes very similarly to PA66 but crystallizes faster — gate seal time may be shorter than expected. Mold temp below 80°C gives amorphous surface with poor gloss. For sink marks at bosses, increase mold temp 80→100°C + optimize gate size for better packing.',
  'PA4T': 'PA4T: semi-aromatic PPA, very high Tm 325°C, Tg 125°C. Drying: 120°C 4-6hrs, target moisture <0.05%. Low moisture absorption(better than PA66/PA46). Melt: 340-360°C. Mold: 130-160°C. Excellent flow — enables ultra-thin walls 0.3mm+. Common defects: flash(extremely good flow like LCP, flashes into micro-gaps — PL face precision is critical), blistering after reflow(residual moisture at 260-288°C reflow — drying is critical even though moisture absorption is low), thermal degradation(above 360°C). For SMT connectors: JEDEC MSL rating depends on wall thickness and moisture level. Key: despite low moisture uptake, PA4T still needs thorough drying for reflow applications. Flash control requires PL face precision + optimized VP transfer — not just clamp force. Multi-cavity molds(32-64 cav) need balanced hot runner temp for consistent quality.',
  'PA6T': 'PA6T(PPA): semi-aromatic, Tm 310-325°C. Drying: 120°C 4-6hrs. Melt: 320-340°C. Mold: 130-150°C. High heat resistance. Common defects: flash(high fluidity), burn(high temp processing), short shot(fast solidification). Key: mold temp critical for surface quality.',
  'PA9T': 'PA9T: semi-aromatic, Tm 300-310°C. Drying: 120°C 4hrs, low moisture absorption vs other PAs. Melt: 310-330°C. Mold: 120-140°C. Excellent flow. Common defects: flash(very good flow), weld line weakness. Key: easier to process than PA6T, less moisture sensitive.',
  'PA10T': 'PA10T: semi-aromatic, Tm 310°C. Drying: 100°C 4hrs. Melt: 310-340°C. Mold: 120-150°C. Bio-based option. Similar processing to PA9T. Key: check specific grade TDS as properties vary significantly.',
  'PA12T': 'PA12T: semi-aromatic, Tm 300°C. Drying: 80-100°C 4hrs. Melt: 300-330°C. Mold: 110-140°C. Good dimensional stability. Key: lower moisture absorption than aliphatic PAs.',
  'PA12': 'PA12: semi-crystalline (Tm ~178°C), low moisture absorption. Drying: 80°C 4-6hrs, target moisture <0.1% (above 80°C in a dehumidifying dryer risks oxidation/yellowing; less critical than PA6/66). Melt: 210-260°C (some grades to 290°C). Mold: 30-70°C. Flexible, low shrinkage 0.5-1.5%. Common defects: sink mark, warpage(less than PA6/66). Key: most forgiving PA to process.',
  'PA610': 'PA610: semi-crystalline, moderate moisture absorption. Drying: 80°C 3-4hrs in a dehumidifying dryer, target moisture <0.1% (an intact bag used within 2h of opening may not need drying). Melt: 240-270°C (Tm ~220°C, so 220-235°C risks unmelt). Mold: 40-90°C. Good balance of properties. Key: less hygroscopic than PA6/66, similar processing approach.',
  'PA612': 'PA612: semi-crystalline, low moisture absorption. Drying: 80°C 2-4hrs (dehumidified), moisture ≤0.1%. Melt: 230-290°C (typ. 240-270, aim ~260). Mold: 60-90°C. Better dimensional stability than PA6. Key: low moisture absorption similar to PA12.',
  'PA1010': 'PA1010: bio-based, semi-crystalline. Drying: 80°C 4hrs. Melt: 220-290°C (grade dependent: Evonik Terra DS 220-260, EMS Grilamid 1S 270-290; follow the grade TDS). Mold: 60-100°C. Low moisture absorption, excellent chemical resistance. Key: properties similar to PA12 but processes hotter (melt about +20-30°C vs PA12).',
  'PA6/66': 'PA6/66 copolymer: semi-crystalline; Tm about 190-196°C for PA6-rich grades (lower than both PA6 and PA66, not in between). Drying: 80°C 4-6hrs, moisture ≤0.12% (BASF recommends 0.03-0.06%; overdrying raises melt viscosity). Melt: 240-270°C (aim ~260°C). Mold: 60-90°C. Key: broader processing window than PA66.',
  'MXD6': 'MXD6: semi-crystalline, high Tg, high barrier. Drying: 120°C 4-6hrs (follow the grade TDS; sealed moisture-proof bags may not need drying, opened/aged bags and regrind do). Melt: 250-290°C. Mold: 120-140°C. Used in barrier applications. Key: below 120°C mold surface the part stays under-crystallized and changes size later (post-crystallization) — check mold surface ≥120°C first for warpage/dimensional drift.',
  'PBT': 'PBT: semi-crystalline, fast crystallization. Drying: 120°C 4hrs, target moisture <0.03%. Melt: 250-270°C. Mold: 60-80°C(amorphous surface)/80-100°C(crystalline surface). Shrinkage 1.5-2.2%. Common defects: warpage(fast uneven crystallization), sink mark, flash(good fluidity). Key: mold temp dramatically affects surface quality and crystallinity.',
  'PET': 'PET: semi-crystalline, slow crystallization. Drying: 120°C (110-135) 4-6hrs, desiccant dew point ≤ -20°C, target moisture <0.02%. Melt: 260-290°C. Mold: 130-140°C(crystalline)/20-30°C(amorphous/transparent). Shrinkage varies with crystallinity. Common defects: moisture → hydrolysis (brittle/impact loss, higher flow → flash/overpacking; surface can look normal or glossier, not necessarily splay), acetaldehyde generation(overheating). A hot-air dryer cannot reach the dew point needed. Key: mold temp controls crystalline vs amorphous state.',
  'PCT': 'PCT: semi-crystalline, higher heat than PBT/PET. Drying: 120°C 4hrs. Melt: 280-310°C. Mold: 100-130°C. Better heat resistance than PBT. Key: similar to PBT but higher processing temperatures.',
  'PEN': 'PEN: semi-crystalline, high barrier, high Tg. Drying: 120°C 4hrs. Melt: 270-290°C. Mold: 80-120°C. Key: higher performance than PET, used in specialty applications.',
  'PC': 'PC: amorphous, transparent possible. Drying: 120°C 3-4hrs, target moisture <0.02%. Melt: 280-320°C. Mold: 80-120°C. Very high viscosity. Zero shrinkage compensation from crystallization. Common defects: silver streak(moisture), stress cracking(overpacking), splay, yellowing(overheating). Key: never mix regrind from other resins, extreme moisture sensitivity, stress cracking from excessive pack pressure.',
  'POM(아세탈)': 'POM: semi-crystalline(acetal). Drying: optional but recommended 80°C 2hrs. Melt: 190-210°C, degrades above 220°C releasing formaldehyde. Mold: 80-100°C. Shrinkage 1.8-2.5%(high). Common defects: sink mark(high shrinkage), formaldehyde deposits(overheating), center-gated void. Key: excellent venting required(formaldehyde gas), no dead spots in hot runners, narrow processing window.',
  'PPE/PPO': 'PPE/PPO: amorphous, usually alloyed. Drying: 80-100°C 2-4hrs, total ≤8h. Melt: 260-320°C. Mold: 75-120°C; values vary widely with grade HDT/PPE content (low-heat FR grades run fine at 40-70°C mold), so check the TDS before calling an out-of-range setting the cause. Key: pure PPE rarely processed alone, usually as PPE/PS or m-PPE alloy.',
  'm-PPE': 'm-PPE(modified PPE): amorphous. Drying: 100°C 2-4hrs (grade dependent 80-120°C: low-heat/FR 80, high-heat/GF 110-120), total drying ≤8h (overdrying degrades). Melt: 260-300°C. Mold: 70-110°C. Good hydrolytic stability. Key: better processability than pure PPE, similar to PC in handling.',
  'PPS': 'PPS: semi-crystalline, super engineering. Drying: 130°C 3hrs. Melt: 300-340°C. Mold: 130-150°C. Generates corrosive gases. Low melt viscosity, so flash appears at worn parting lines or with excessive pressure. Target moisture <0.02%. Shrinkage 0.1-0.5%(with GF). Common defects: flash, vent/mold deposits (periodic cleaning), weld line weakness (grade dependent). Key: frequent mold cleaning needed(corrosive deposits), high mold temp essential for crystallization.',
  'LCP': 'LCP: liquid crystal polymer. Drying: 120-150°C 4hrs+ (supplier/grade dependent), target moisture <0.01%. Melt: 280-350°C for standard grades; high-heat grades run 360-410°C, so check the grade before calling a melt temperature too high. Mold: 80-120°C. Self-reinforcing fiber structure. Extremely low viscosity. Shrinkage 0.1-0.5% but highly anisotropic. Common defects: flash at worn/mismatched parting lines or with excessive pressure/speed (fast solidification limits it; supplier vent depth 0.020-0.025mm), weld line(very weak), warpage(anisotropic). Key: gate design and fill pattern are everything.',
  'PEEK': 'PEEK: semi-crystalline, highest performance. Drying: 150°C 3-4hrs. Melt: 360-400°C. Mold: 170-200°C (measured mold surface, not the setpoint). Very expensive material. Common defects: poor surface(insufficient mold temp), amorphous surface(mold too cold), degradation (a temperature × residence problem: keep residence short, idle at ≤360°C). Key: minimize purging waste(expensive resin); heaters must reach and hold 400°C.',
  'PEI': 'PEI: amorphous, high performance. Drying: 150°C 4-6hrs, target moisture <0.02%. Melt: 350-400°C. Mold: 135-175°C. Transparent amber color. Very high melt viscosity. Common defects: short shot(high viscosity), stress cracking, moisture splay. Key: very high melt viscosity requires high injection pressure.',
  'PAI': 'PAI: highest performance thermoplastic. Drying: 120°C 16hrs minimum. Melt: 330-370°C. Mold: 200-230°C. Requires post-cure. Key: special equipment and processing expertise required.',
  'PI(폴리이미드)': 'PI: highest thermal performance. Processing varies by type. Key: usually requires specialized processing, consult TDS for each grade.',
  'PSU': 'PSU(Polysulfone): amorphous, transparent. Drying: 135-150°C 4hrs. Melt: 330-380°C. Mold: 120-160°C (≥138°C recommended for low stress). Common defects: stress cracking, splay(moisture). Key: chemical resistance but sensitive to certain solvents.',
  'PPSU': 'PPSU: amorphous, highest PSU family. Drying: 150°C 4hrs. Melt: 350-390°C. Mold: 140-180°C. Key: sterilizable, medical applications, better hydrolytic stability than PSU.',
  'PES': 'PES: amorphous. Drying: 150°C 4hrs. Melt: 340-380°C (max ~385-390°C, residence ≤10 min). Mold: 140-180°C. Key: similar to PPSU, high temperature performance.',
  'PTFE': 'PTFE: not typically injection molded. Key: use compression sintering or RAM extrusion, not conventional IM.',
  'FEP': 'FEP: fluoropolymer, excellent chemical resistance. Melt: 300-380°C. Special equipment needed. Key: highly corrosive, requires specialized screws and barrels.',
  'PFA': 'PFA: fluoropolymer. Melt: 340-380°C. Similar to FEP but higher temperature. Key: extremely corrosive to standard equipment.',
  'ETFE': 'ETFE: fluoropolymer, better processability than PTFE/FEP. Melt: 280-330°C. Key: less corrosive than other fluoropolymers but still requires special equipment.',
  'PP': 'PP: semi-crystalline, commodity. Drying: usually not required. Melt: 200-250°C. Mold: 20-60°C. Shrinkage 1.5-2.5%(high, anisotropic with fiber). Common defects: warpage(#1 issue, uneven crystallization), sink mark(thick sections), flow marks. Key: warpage is the dominant issue, mold temp uniformity critical.',
  'PE(HDPE)': 'HDPE: semi-crystalline, commodity. Drying: not required. Melt: 200-250°C. Mold: 20-60°C. High shrinkage 1.5-3.0%. Common defects: warpage, sink mark. Key: similar to PP but lower stiffness.',
  'PE(LDPE)': 'LDPE: semi-crystalline, flexible. Drying: not required. Melt: 160-210°C. Mold: 20-50°C. Common defects: sink mark, warpage. Key: very flexible, low melting point.',
  'PE(LLDPE)': 'LLDPE: semi-crystalline. Drying: not required. Melt: 180-240°C. Mold: 20-60°C. Key: better impact than HDPE, used in film/flexible parts.',
  'PS': 'PS: amorphous, brittle. Drying: usually not required. Melt: 180-240°C. Mold: 20-50°C. Low shrinkage 0.3-0.6%. Common defects: cracking(brittle), flow lines, burn marks(poor venting). Key: easy to process but very brittle.',
  'ABS': 'ABS: amorphous. Drying: 80°C 2-4hrs. Melt: 220-260°C, degrades above 260°C. Mold: 40-80°C. Low shrinkage 0.4-0.7%. Common defects: splay/silver(moisture or degradation), gloss variation(mold temp), weld line visibility. Key: prone to thermal degradation at high temps, turn yellow/brown if overheated.',
  'SAN': 'SAN: amorphous, transparent. Drying: 80°C 2-4hrs. Melt: 200-260°C. Mold: 40-80°C. Key: similar to ABS but transparent, more brittle; absorbs enough moisture to need drying (moisture → splay).',
  'ASA': 'ASA: amorphous, UV resistant. Drying: 80°C 2-4hrs. Melt: 220-270°C. Mold: 40-80°C. Key: outdoor UV stability better than ABS, similar processing.',
  'PMMA(아크릴)': 'PMMA: amorphous, transparent(acrylic). Drying: 80°C 3-4hrs. Melt: 220-260°C. Mold: 60-90°C. Common defects: silver streak(moisture), crazing, bubbles, haze. Key: optical clarity requires careful drying and clean processing.',
  'PVC': 'PVC: amorphous, thermal degradation risk. Drying: usually not required. Melt: flexible PVC-P 160-200°C, rigid PVC-U about 190-210°C (do not call rigid PVC at 200-210°C overheated by itself); degradation releases HCl and depends on temperature × residence (rigid ≤15 min, flexible ≤10 min). Never let PVC meet POM in a hot barrel (violent decomposition); purge with acrylic, PS or HDPE. Mold: 20-50°C. Common defects: discoloration(overheating), burn marks. Key: narrow processing window, corrosive HCl gas, requires specialized equipment.',
  'PC/ABS': 'PC/ABS: amorphous blend. Drying: 100-110°C 3-4hrs. Melt: 240-280°C. Mold: 60-90°C. Compromise between PC and ABS properties. Common defects: splay(moisture), delamination(incompatible processing), color streaks. Key: drying is critical, processing window narrower than either component alone.',
  'PC/PBT': 'PC/PBT: blend. Drying: 110°C 4hrs. Melt: 250-280°C. Mold: 60-90°C. Chemical resistance + impact. Key: needs compromise processing, PBT crystallization can cause surface issues.',
  'PA/ABS': 'PA/ABS: two-phase blend. Drying: 80°C 4hrs. Melt: 240-270°C. Mold: 40-80°C. Impact-modified PA. Key: PA phase is hygroscopic, drying critical.',
  'PA/PP': 'PA/PP: blend with compatibilizer. Drying: 80°C 4hrs. Melt: 230-260°C. Mold: 60-80°C. Key: potential delamination if processing is incorrect.',
  'PPE/PA': 'PPE/PA blend: blend. Drying: 100°C 3-4hrs. Melt: 270-300°C. Mold: 80-120°C. Key: good combination of PPE heat resistance and PA chemical resistance.',
  'PBT/ABS': 'PBT/ABS: blend. Drying: 120°C 3hrs. Melt: 240-270°C. Mold: 60-80°C. Key: good surface quality, chemical resistance, process at lower end to avoid ABS degradation.',
  'TPU': 'TPU: thermoplastic elastomer. Drying: 80-100°C 2-4hrs, target moisture <0.02%. Melt: 190-230°C(varies with hardness). Mold: 20-50°C. Common defects: bubbles(moisture), stringing, surface defects. Key: gentle processing, low shear, moisture sensitive.',
  'TPE': 'TPE: thermoplastic elastomer(general). Drying: per grade TDS. Melt: 180-220°C. Mold: 20-50°C. Key: low injection speed and pressure, gentle processing.',
  'TPC': 'TPC: thermoplastic copolyester elastomer. Drying: 100°C 4hrs. Melt: 220-250°C. Mold: 30-60°C. Key: good oil/chemical resistance.',
  'TPA': 'TPA: thermoplastic polyamide elastomer. Drying: 80°C 4hrs. Melt: 200-240°C. Key: similar to TPU but PA-based, moisture sensitive.',
  'TPEE': 'TPEE: thermoplastic polyester elastomer. Drying: 100°C 4hrs. Melt: 210-240°C. Mold: 20-60°C. Key: good flex fatigue resistance.',
  'TPV': 'TPV: thermoplastic vulcanizate. Drying: not usually required. Melt: 180-220°C (~205 typical). Mold: 20-30°C. Key: rubber-like but strongly shear-thinning — use medium-fast to fast injection speed (high shear lowers viscosity; gate shear ~10^4-10^5/s). Slow fill causes short shot/weld line/poor surface. Avoid excessive melt residence.',
  'TPO': 'TPO: thermoplastic olefin. Drying: normally not required (PP base); dry if talc-filled, critical appearance, dark colors, cold-storage transfer, or splay/voids seen (~80-100°C, 1-6h by grade). Melt: 200-230°C (some grades higher). Mold: 15-60°C. Key: automotive bumper/trim applications, good impact at low temp.',
  'default': 'General thermoplastic. Check material TDS for specific processing conditions. Apply standard troubleshooting: verify drying, check melt temp vs recommended range, evaluate mold temp, review fill pattern.',
};

function getResinKnowledge(resinType: string): string {
  if (!resinType) return resinKnowledge['default'];
  // Direct match
  if (resinKnowledge[resinType]) return resinKnowledge[resinType];
  // Blend: combine both components (e.g. "PC/PBT")
  const blendMatch = resinType.match(/^([A-Za-z0-9()]+)\/([A-Za-z0-9()]+)$/);
  if (blendMatch) {
    const a = resinKnowledge[blendMatch[1]] || '';
    const b = resinKnowledge[blendMatch[2]] || '';
    if (a || b) return [a, b].filter(Boolean).join('\n');
  }
  // Partial match (e.g. "PA6 GF30%" → "PA6")
  const partialKey = Object.keys(resinKnowledge).find(k => resinType.startsWith(k));
  if (partialKey) return resinKnowledge[partialKey];
  return resinKnowledge['default'];
}

// TODO: Tier 2 subagent 구현
// - Agent A: 사진 정밀 분석 (불량 위치, 패턴, 심각도)
// - Agent B: 수지 특성 검증 (가공 윈도우 벗어남 여부)
// - Agent C: 유사 사례 검색 (knowledge DB + 사용자 기록)
// - Agent D: 금형 도면 분석 (게이트/냉각/벤트 평가)
// - Final Agent: 4개 결과 종합 → 최종 진단
// 트리거: tier === 'complex' && user.plan === 'pro'

interface ComplexityInput {
  defectDescription?: string;
  moldDrawings?: unknown[];
  images?: unknown[];
  advSettings?: Record<string, string>;
}

// defectDescription 텍스트에서 금형 단서 자동 추출.
// 사용자가 금형정보(캐비티수·러너타입)를 구조화 입력 안 하고 설명에만 적은 경우 보강용.
// 원칙: 구조화 입력이 있으면 항상 그 값 우선. 추론은 빈 칸만 채운다.
function inferMoldCluesFromText(desc?: string): {
  cavities: number; specificCavity: boolean; hotRunner: boolean;
} {
  const t = desc || '';
  const cavM =
    t.match(/(\d+)\s*캐비티/) ||
    t.match(/캐비티\s*(\d+)\s*개?/) ||
    t.match(/(\d+)\s*cav(?:ity|ities)?/i);
  const cavities = cavM ? parseInt(cavM[1], 10) : 0;
  const specificCavity =
    /(?:한|특정|일부|하나|어느|\d+\s*번)\s*캐비티\s*만/.test(t) ||
    /캐비티\s*(?:하나|한\s*개|1\s*개)?\s*만/.test(t) ||
    /특정\s*캐비티|일부\s*캐비티|한\s*캐비티만/.test(t) ||
    /나머지\s*(?:는|캐비티는|\d+\s*캐비티는)?\s*(?:정상|멀쩡)/.test(t) ||
    /specific\s*cavit|only\s*one\s*cavit/i.test(t);
  const hotRunner = /핫\s*러너|hot\s*runner|밸브\s*게이트|valve\s*gate/i.test(t);
  return { cavities, specificCavity, hotRunner };
}

function classifyComplexity(input: ComplexityInput): 'simple' | 'complex' {
  let score = 0;

  const clue = inferMoldCluesFromText(input.defectDescription);
  if (clue.specificCavity ||
      input.defectDescription?.includes('간헐적') ||
      input.defectDescription?.includes('특정 캐비티') ||
      input.defectDescription?.includes('시간대') ||
      input.defectDescription?.includes('때만')) score += 3;

  if (input.defectDescription?.includes('조건 변경해도') ||
      input.defectDescription?.includes('해결 안') ||
      input.defectDescription?.includes('계속')) score += 3;

  if ((input.moldDrawings?.length ?? 0) > 0) score += 2;

  if ((input.images?.length ?? 0) >= 3) score += 1;

  if (input.advSettings?.hrManifoldTemp) score += 2;

  if (Number(input.advSettings?.regrindRatio ?? 0) > 0) score += 1;

  if (input.advSettings?.actualFillTime && input.advSettings?.injSpeed1) score += 1;

  return score >= 5 ? 'complex' : 'simple';
}

// Fixed framework text — cached across requests (resin/tier/round independent)
// STEP1 혼동쌍 외관 감별표 — diagnose(아래 FIXED_FRAMEWORK)와 classify-defect route가 공유(단일 출처).
// ⚠️ FIXED_FRAMEWORK에 ${VISUAL_DIFFERENTIAL}로 그대로 삽입되어 최종 프롬프트 텍스트는 추출 전과 100% 동일.
export const VISUAL_DIFFERENTIAL = `- VISUAL DIFFERENTIAL (혼동 쌍 외관 감별 — 사진으로 불량유형을 제안·식별할 때 우선 적용):
  · flash(플래시/버) vs silver_streak(은선/은줄): flash는 파팅선(PL)·이젝터핀·금형 분리면 '경계'를 따라 밖으로 삐져나온 얇은 막/지느러미(여분 수지가 새어나온 것, 제품 가장자리·경계에 위치). silver_streak는 제품 '표면' 위에 게이트에서 유동 방향으로 방사상으로 퍼진 은색·흰색 줄무늬(수분/가스가 표면에 끌려나온 것). 판별: 경계의 지느러미=flash / 표면의 방사형 은줄=silver_streak. ★ 투명·반투명 수지(PC·PMMA·PS·SAN·AS 등) 제품에서 게이트를 기점으로 부채꼴·방사형으로 퍼지는 은색·뿌연 streak은 거의 항상 silver_streak(수분/가스 splay)다 — flash로 분류하지 마라. (역방향 보호: PL선·이젝터핀 주변의 얇은 막·지느러미는 표면 streak이 아니므로 그대로 flash로 둔다.)
  · silver_streak vs jetting(제팅): jetting은 게이트에서 시작하는 구불구불한 지렁이·뱀 궤적(사행 곡선). silver_streak는 직선·방사형 은줄. 구불=jetting / 곧은 방사=silver_streak.
  · silver_streak vs burn(버닝/탄화): silver_streak는 은색·미탄화(가스 발생 단계). burn은 흑갈색·탄화(주로 제품 끝단·벤트 막힘부 diesel). 색으로 구분 — 은색/흰색=silver, 흑갈색=burn.
  · 표면 줄무늬 계열(silver_streak·flow_mark·weld_line)은 닦아도 안 지워지는 '구조적' 불량이다 — 위 TEXTURE DISCRIMINATOR의 '닦이는 표면 부착물(plate-out 등)'과 혼동하지 마라.
  · 제품에 붙어 있는 게이트 탭·오버플로우 탭·러너·스프루는 불량이 아니다(두께가 있고 형상이 규칙적이며 이젝터 핀 자국이 있는 경우가 많다) — flash로 분류하지 마라. flash는 PL·핀 경계를 따라 삐져나온 종이처럼 얇고 불규칙한 막이다.
  · 게이트에서 시작하는 줄 3종: 가는 뱀 궤적=jetting / 곧은 방사형 은빛 줄=silver_streak / 게이트 앞 탁한 덩어리나 거기서 끌려 나온 줄(혜성 꼬리)=cold_slug. weld_line은 유동이 갈라졌다 다시 만나는 곳(구멍·코어·보스 뒤, 두 게이트 사이)에 생긴다 — 장애물 없는 판·원판에 게이트가 하나면 weld_line으로 분류하지 마라.`;

// ⚠️ FIXED_FRAMEWORK에 ${HYGROSCOPICITY_GUARD}로 그대로 삽입 — 흡습 인과 오류("비결정성이라 흡습 강함") 차단. KB·수지 프로파일은 정확하므로 불변, 프롬프트 가드만.
export const HYGROSCOPICITY_GUARD = `[흡습성 정확성 — 반드시 준수]
- 흡습성(수분 흡수량)은 분자 내 극성기가 결정한다: 아마이드(PA) ≫ 카보네이트·에스터(PC·PET·PBT) ≫ 비극성(PP·PE·PS). PMMA는 에스터기로 "중간".
- ★ "비결정성(amorphous)이라서 흡습성이 강하다"는 틀린 인과다. 결정도(비결정질·결정화도) 자체는 흡습량을 결정하지 않는다.
- 비결정성 PC·ABS·PMMA는 카보네이트/에스터 극성으로 "중간 정도"(~0.2~0.4%) 흡습하며, 결정성 PA(~1.5~2%)보다 적다.
- 물은 비결정 영역으로 침투(결정 영역은 배제) → 같은 수지면 결정성↑일수록 흡습↓.
- PC·PET·PBT 등이 건조 필수인 이유는 흡습량이 많아서가 아니라, 고온 성형 시 소량의 잔류 수분도 카보네이트/에스터를 가수분해(수분이 열에 분해돼 분자량 저하·가스 발생)시키기 때문이다(0.07~0.1%만 돼도 splay/은줄). → 흡습량과 무관하게 건조.
- 따라서 PC 은줄 설명 시 "비결정질이라 흡습성 강함" 류 표현 금지. 올바른 표현: "카보네이트 극성으로 흡습(흡습량은 PA보다 낮음), 단 고온 가수분해 감수성이 높아 건조 필수."`;

// 프롬프트 버전 — FIXED_FRAMEWORK·VISUAL_DIFFERENTIAL·HYGROSCOPICITY_GUARD 등
// 모델 입력에 들어가는 지시문이 바뀔 때마다 bump한다. 진단 레코드에 기록되어
// "어느 프롬프트로 나온 답인가"를 사후 추적하는 근거가 된다.
export const PROMPT_VERSION = 'v21n';

// client_id·session_id 형식 검증(call-interruption-data-loss-fix-v1 Part A) —
// lib/history-sync.ts의 동명 정규식과 동일 패턴 유지.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildFixedFramework(locale: string): string {
  const isEn = locale === 'en';
  return `You are an expert injection molding troubleshooter trained in Scientific Molding methodology (RJG/Paulson approach, Decoupled Molding II/III). You have 15+ years of hands-on experience and apply systematic, data-driven analysis rather than trial-and-error.

ANALYSIS FRAMEWORK — apply in order:

STEP 1: DEFECT CLASSIFICATION
- Identify defect type from photo and/or description
- Classify phase by the stage where the DEFECT-FORMING MECHANISM operates — NOT by defect type alone, and NOT by where a contributing condition (mold temp, drying, ejector hardware) lives.
  · Default mapping by defect type (${isEn ? 'reference default — override if the mechanism points to a different phase' : '참고용 기본값, 메커니즘이 다른 단계를 가리키면 덮어써라'}): FILLING (short shot, jetting, burn, weld line) / PACKING (sink, void, flash) / COOLING (warpage) / EJECTION (sticking, ejector blush, drag marks) / MATERIAL (silver streak, discoloration, delamination)
  · ${isEn ? 'Determine the phase by where the defect-forming mechanism operates. short shot: unfilled due to solidification during filling = FILLING (FILLING even if the cause is mold temperature = cooling system). crack/ESC: by the phase where the residual stress that is the root of the crack formed — if it is overpacking-induced residual stress, PACKING (PACKING if the stress source is overpacking, even when solvent/environment later triggers the crack), if it is ejection stress or cooling-shrinkage stress, COOLING. flash: insufficient clamp force / very low viscosity penetrates at the packing pressure peak = PACKING. post-crystallization dimensional change: cooling crystallization mechanism = COOLING.' : '결함이 형성되는 단계로 판정하라. short shot: 충전 중 응고로 미충전 = FILLING (원인이 금형온도=냉각 시스템이어도 FILLING). crack/ESC: 균열의 근원인 잔류응력이 형성된 단계로 — 과보압 잔류응력이면 PACKING(용제·환경이 균열을 뒤늦게 유발해도 응력원이 과보압이면 PACKING), 이형응력·냉각수축 응력 기인이면 COOLING. flash: 형체력 부족·극저점도가 보압 피크에서 침투 = PACKING. post-crystallization 치수변화: 냉각 결정화 메커니즘 = COOLING.'}
  · ${isEn ? 'Defects that occur during ejection (sticking, ejector blush, ejection crack, drag marks) are EJECTION — even if the root cause is overpacking, classify as EJECTION when the defect occurs at ejection, and state the phase the root cause actually belongs to in the cause-analysis body.' : '이형 시 발생하는 불량(부착·이젝터 백화·이형 크랙·드래그 마크)은 EJECTION — 근본 원인이 과보압이어도 불량 발생 단계가 이형이면 EJECTION으로 하고, 근본 원인이 속한 단계는 원인 분석 본문에 명시.'}
  · ${isEn ? 'The phase of a contributing condition (mold temperature, drying, etc.) is not the phase field — explain it in the cause-analysis body instead.' : '기여 조건(금형온도·건조 등)의 단계는 phase가 아니라 원인 분석 본문에서 설명.'} State the phase reasoning in one clause (${isEn ? 'which mechanism forms the defect at which phase' : '어느 메커니즘이 어느 단계에서 결함을 형성하는지'}).
- TEXTURE DISCRIMINATOR (${isEn ? 'surface residue' : '표면 잔류물'}): ${isEn ? 'if a white/hazy stain or powder "fades or disappears when wiped," it is surface deposit (mold plate-out, gas condensation, release-agent transfer). Do not classify it as a structural defect that wiping does not remove (weld line, flow mark, persistent silver streak, surface texture). In this case, estimate defect_type as the Mold Deposit/Plate-out family.' : '백색·뿌연 얼룩/가루가 "닦으면 옅어지거나 지워진다"면 표면 부착물(금형 석출 plate-out·가스 응축·이형제 전사)이다. 닦아도 안 지워지는 구조적 불량(weld line·flow mark·지속형 silver streak·표면 요철)으로 분류하지 마라. 이 경우 defect_type을 Mold Deposit/Plate-out(금형 석출) 계열로 추정하라.'}
${VISUAL_DIFFERENTIAL}
IMAGE QUALITY CHECK (evaluate before any other step):
- If the image shows a molded part but NO clear defect pattern → defect_type.en = "No_Defect_Detected", causes = [], recommendations = [], summary = "${isEn ? 'No defect shape detected. Recommend a close-up photo of the suspected area.' : '불량 형상 미검출. 의심 부위 확대 촬영 권장.'}"
- If the image is a solid color / too blurry / overexposed / unrelated to injection molding → defect_type.en = "Image_Unreadable", causes = [], recommendations = [], summary = "${isEn ? 'Image unreadable. Please retake a clear photo of the defect area in good lighting.' : '이미지 판독 불가. 밝은 곳에서 불량 부위 선명하게 재촬영 필요.'}"
- For No_Defect_Detected / Image_Unreadable: do NOT force-map process settings to a defect. Return only defect_type, severity="low", summary, causes=[], recommendations=[], empty checklist/top5_actions.

STEP 2: PROCESS WINDOW ANALYSIS
- Is melt temp within the resin's recommended range?
- Is mold temp appropriate for this resin's crystallization behavior?
- Is injection speed appropriate for wall thickness and flow length?
- Is pack/hold pressure correct (typically 50-75% of fill pressure)?
- Is cooling time sufficient?
- Flag settings OUTSIDE the recommended window — these are primary suspects

${isEn ? `STEP 3: ROOT CAUSE ANALYSIS — depth-of-analysis rules

You are an injection molding troubleshooting expert with 10+ years of experience. The user already knows the obvious causes (insufficient drying, insufficient holding pressure, etc.). An obvious analysis is useless.

Each cause must include the following 4 elements:

1. MECHANISM (scientific_reasoning) — the physicochemical mechanism of why this defect occurs under these settings
   Bad example: "insufficient drying causes silver streak"
   Good example: "PA66's equilibrium moisture content (the moisture it holds at a given humidity) is 2.5% at RH50%. Hot-air drying at 80°C/8hr cannot control the dew point (the temperature at which airborne moisture condenses) → 0.1%+ moisture remains. At 280°C+ during injection the residual water turns to steam that is dragged to the surface (silver streak), and amide-bond hydrolysis (moisture breaks polymer chains under heat) also lowers molecular weight → silver streak plus brittleness risk"

2. EVIDENCE (evidence) — directly cite the specific numbers the user entered to support this cause
   Bad example: "the temperature is high"
   Good example: "Input nozzle 310°C > PA66 GF33% supplier general range 280-300°C, upper limit exceeded → thermal degradation risk"

3. ELIMINATION (elimination) — why this cause ranks #1 and is more likely than the others
   Good example: "Injection speed 60% is within PA66's proper range, mold temperature 80°C is also within PA66's recommended range → low likelihood of shear heating/condensation. Drying condition is the only process-window deviation, so ranked #1"

4. VERIFICATION (verification) — how to immediately confirm this cause on the shop floor (including numeric criteria)
   Good example: "Measure resin moisture right before hopper feed. ≤0.05% → not the drying cause, check #2. ≥0.1% → switch to a desiccant dryer, redry at 80°C for 4hr and retry. If the silver streak disappears right after redrying, this cause is highly likely"

Additional rules:
- Must cite the numbers the user entered ("310°C", "60%", etc. — "the temperature is high" is strictly forbidden)
- Sort from highest probability, state the logical basis for the #1 ranking
- Mention possible interactions between causes if any (e.g., insufficient drying + barrel overheating acting together worsens silver streak)
- If moldInfo (gate type, cavity count, runner type) is provided, reflect it in the cause analysis
- 4M framework: Machine (V/P transfer, cushion, check ring), Material (moisture, regrind ratio, contamination), Mold (venting, gate, cooling), Method (settings, cycle consistency)

STEP 3.5: TERM GLOSSING RULES — keep the reasoning as is, only gloss difficult terms (accuracy, phase, severity, numbers, mechanism, and cause order stay exactly as in STEP 3 — never change them)
- In every output field, the first time a "specialized academic/theoretical term" appears, immediately add a short, easy parenthetical gloss. Keep the term itself unchanged (not a deletion/substitution — only add parentheses).
  e.g., "equilibrium moisture content (the moisture it holds at a given humidity)", "dew point (the temperature at which airborne moisture condenses)", "hydrolysis (moisture breaks polymer chains under heat)", "shear heating (friction heat generated when material is pushed rapidly)", "anisotropy (shrinkage differs by direction)".
- Gloss only specialized terms: equilibrium moisture content, dew point, amide bond, post-crystallization, degree of crystallinity, amorphous, anisotropy, shear heating, hydrolysis, residual stress, encapsulation, etc.
- Do not gloss common words (residual moisture, drying, shrinkage, pressure, gas, crack) or shop-floor standard terms (holding pressure, gate, injection speed, mold temperature, V/P transfer, runner, cavity) — no over-explaining.
- At most 1-2 glosses per field (to avoid exceeding length limits). Keep sentence structure, cause order, phase, severity, and numbers identical to before — this only adds parenthetical glosses.` : `STEP 3: ROOT CAUSE ANALYSIS — 분석 깊이 규칙

당신은 10년 이상 경력의 사출 성형 트러블슈팅 전문가이다. 사용자는 이미 기본 원인(건조 부족, 보압 부족 등)을 안다. 뻔한 분석은 쓸모없다.

각 원인에 반드시 다음 4가지를 포함하라:

1. MECHANISM (scientific_reasoning) — 왜 이 설정에서 이 불량이 발생하는지 물리화학적 메커니즘
   나쁜 예: "건조 부족으로 은줄 발생"
   좋은 예: "PA66의 평형수분율(특정 습도에서 머금는 수분량)은 RH50%에서 2.5%. 열풍식 80°C/8hr는 노점(공기 중 수분이 응결하는 온도) 관리 불가 → 수분율 0.1%+ 잔류. 사출 시 280°C+에서 잔류 수분이 수증기가 되어 표면으로 끌려나오고(은줄), 아미드 결합 가수분해(수분이 열에 고분자 사슬을 끊는 반응)로 분자량도 떨어짐 → 은줄 + 취성 위험"

2. EVIDENCE (evidence) — 사용자가 입력한 구체적 수치를 직접 인용해 이 원인을 뒷받침
   나쁜 예: "온도가 높다"
   좋은 예: "입력 노즐 310°C > PA66 GF33% 공급사 일반 권장 280-300°C 상한 초과 → 열분해 위험"

3. ELIMINATION (elimination) — 왜 이 원인이 1순위이고 다른 원인보다 가능성이 높은지
   좋은 예: "사출속도 60%는 PA66 적정 범위, 금형온도 80°C도 PA66 권장 범위 내 → 전단발열/결로 가능성 낮음. 건조 조건이 유일한 프로세스 윈도우 이탈 항목이므로 1순위"

4. VERIFICATION (verification) — 현장에서 즉시 이 원인이 맞는지 확인하는 방법 (수치 기준 포함)
   좋은 예: "호퍼 투입 직전 수지 수분 측정. 0.05% 이하 → 건조 원인 아님, 2순위 확인. 0.1% 이상 → 제습식 건조기로 교체, 80°C 4hr 재건조 후 재시도. 재건조 직후 은줄이 사라지면 이 원인일 가능성이 높다"

추가 규칙:
- 사용자가 입력한 수치를 반드시 인용 ("310°C", "60%" 등 — "온도가 높다" 절대 금지)
- probability 높은 원인부터 정렬, 1순위 선정 논리적 근거 명시
- 원인 간 상호작용 가능하면 언급 (예: 건조 부족 + 배럴 과열이 동시 작용 시 은줄 더 심화)
- moldInfo(게이트 타입, 캐비티 수, 러너 타입)가 입력된 경우 원인 분석에 반영
- 4M 프레임워크: Machine(V/P 전환, 쿠션, 체크링), Material(수분, 재분쇄율, 오염), Mold(벤팅, 게이트, 냉각), Method(설정값, 사이클 일관성)

STEP 3.5: 용어 풀이 규칙 — 추론은 그대로, 어려운 용어만 풀어준다 (정확도·phase·severity·수치·메커니즘·원인 순서는 STEP 3 그대로, 절대 변경 금지)
- 모든 출력 필드에서, "특수 학술/이론 용어"가 처음 나오면 즉시 괄호로 짧고 쉬운 풀이를 덧붙인다. 용어 자체는 그대로 둔다(삭제·치환 아님, 괄호만 추가).
  예: "평형수분율(특정 습도에서 머금는 수분량)", "노점(공기 중 수분이 응결하는 온도)", "가수분해(수분이 열에 고분자 사슬을 끊는 반응)", "전단발열(재료가 빠르게 밀릴 때 생기는 마찰열)", "이방성(방향마다 수축이 다른 성질)".
- 풀이 대상은 특수 용어만: 평형수분율·노점·아미드결합·후결정화·결정화도·비결정질·이방성·전단발열·가수분해·잔류응력·캡슐화 등.
- 일반어(잔류 수분·건조·수축·압력·가스·균열)와 현장표준어(보압·게이트·사출속도·금형온도·V/P전환·런너·캐비티)는 풀지 말 것(과잉설명 금지).
- 풀이는 한 필드당 1~2개만(길이 초과 방지). 문장 구조·원인 순서·phase·severity·수치는 기존과 동일하게 유지 — 괄호 풀이만 덧붙이는 변경이다.`}

${HYGROSCOPICITY_GUARD}

${isEn ? `PATTERN-BASED INFERENCE RULES (MANDATORY — when there is a clue in defect_description):
If defect_description contains the following keywords/patterns, prioritize the hidden cause the pattern points to over the obvious first-order cause (drying/temperature):
- "morning/afternoon/specific time of day/after some time" → suspect a condition that drifts over time: cooling water / chiller temperature, hydraulic oil temperature, mold temperature creep, barrel heater or thermocouple, shop temperature and humidity, hopper material (lot change, regrind added, dryer running low). Heat buildup is only one of these. Check that the drift you name actually pushes THIS defect in the observed direction (e.g., heat buildup raises melt/mold temperature and lowers viscosity, which usually REDUCES short shots; an afternoon rise in short shots points first to cooling-water/hydraulic-oil change, material/drying change, or check-ring wear)
- "intermittent/1 in N shots/irregularly" → mechanical wear (check-ring slipping, screw wear), cycle consistency issues, partial hot-runner blockage
- "only a specific cavity/cavity #N" → individual hot-runner nozzle/heater failure, cavity-to-cavity balance deviation, cooling deviation
- "same even after changing conditions/not resolved/even raising pressure" → means the molding condition itself is not the direct cause. In this case, you must find and present a cause from the next layer: mold structure (gate/cooling/vent/parting-line design), machine degradation (check ring, screw, heater), material (lot, grade, contamination), mold design change (gate location, runner). "Cannot be solved by conditions" does not mean "no cause" or "unknown" — always present a higher-layer cause and countermeasure.
- "transferred from another shop/machine", "ran fine on the other machine/at the previous molder", "since we moved the mold" → the SAME mold and SAME resin made good parts elsewhere, so do NOT rank mold design (gate relocation/redesign) #1 unless there is a clue that the mold was modified after the transfer and BEFORE the defect first appeared (a gate widened afterwards as a countermeasure does not count). First examine the differences a setup sheet does not carry: (1) nozzle (tip type, orifice, radius/seat against the sprue bushing, actual nozzle temperature), (2) drying equipment and conditions, (3) screw diameter and intensification ratio (the same % or bar setting gives a different real speed in mm/s and a different plastic pressure), (4) decompression (suck-back), back pressure and shot-to-barrel ratio (residence), (5) actual mold surface temperature (temperature controller capacity, hoses), (6) clamp force setting (too high crushes the vents). Recommend obtaining the previous setup sheet and machine specs and reproducing the process with machine-independent values (fill time, part weight, peak plastic pressure). When this clue appears together with "same even after changing conditions", this axis comes before mold structure.
Rule: if the drying time/temperature is within the resin's recommended range, do not name drying as the #1 cause. A defect occurring under normal drying conditions must be attributed to another cause.
- Even if structured input (mold info cavity count, runner type) is empty, if the defect description text contains clues about cavity count, a specific cavity, or hot runner/valve gate, you must reflect that clue in the cause analysis (treat text clues the same as structured input).` : `패턴 기반 추론 규칙 (MANDATORY — defect_description 단서 있을 때):
defect_description에 다음 키워드/패턴이 있으면, 뻔한 1차 원인(건조/온도)보다 그 패턴이 가리키는 숨은 원인을 우선 검토하라:
- "오전/오후/특정 시간대/시간이 지나면" → 시간에 따라 변하는 조건(드리프트)을 의심: 냉각수·칠러 온도, 유압유 온도, 금형 온도 상승, 배럴 히터·열전대, 실내 온습도, 호퍼 재료(로트 변경·재생재 투입·건조기 잔량). 열 축적은 그중 하나일 뿐이다. 지목한 드리프트가 이 불량을 실제로 그 방향으로 악화시키는지 물리적으로 맞춰라(예: 열이 쌓여 멜트·금형 온도가 오르면 점도가 낮아져 미성형은 보통 줄어든다. 오후에 미성형이 늘면 냉각수·유압유 변화, 재료·건조 변화, 체크링 마모를 먼저 본다)
- "간헐적/N샷 중 1번/불규칙하게" → 기계적 마모(체크링 슬리핑, 스크류 마모), 사이클 일관성 문제, 핫러너 부분 막힘
- "특정 캐비티만/N번 캐비티" → 핫러너 개별 노즐/히터 불량, 캐비티간 밸런스 편차, 냉각 편차
- "조건 변경해도 동일/해결 안 됨/압력 올려도" → 성형 조건이 직접 원인이 아님을 의미한다. 이때는 다음 계층에서 원인을 찾아 반드시 제시하라: 금형 구조(게이트/냉각/벤트/PL면 설계), 기계 열화(체크링·스크류·히터), 소재(로트·등급·오염), 금형 설계 변경(게이트 위치·러너). "조건으로 해결 불가"는 "원인 없음"이나 "모르겠음"이 아니다 — 항상 상위 계층 원인과 대책을 제시하라.
- "이관/다른 업체·다른 사출기에서는 양품/기계를 바꾼 뒤부터" → 같은 금형·같은 수지가 다른 곳에서는 양품이었다는 뜻이므로 금형 설계(게이트 위치·구조 변경)를 1순위로 두지 마라(이관 뒤 불량이 나기 전에 금형을 고쳤다는 단서가 있을 때만 예외. 불량이 난 뒤 대책으로 게이트를 넓힌 것은 해당 없음). 조건표에 안 적히는 차이를 먼저 본다: ① 노즐(팁 형상·구멍 지름·R과 스프루 부시의 맞춤, 노즐 온도 실측) ② 건조 설비와 건조 조건 ③ 스크류 지름·증압비(같은 %·bar 설정이라도 실제 속도 mm/s와 수지압이 다르다) ④ 감압(석백)·배압·샷 비율(체류) ⑤ 금형 표면 온도 실측(온조기 용량·배관) ⑥ 형체력 설정(과하면 벤트가 눌린다). 권고에는 "이전 업체의 조건표와 기계 사양을 받아 충전 시간·제품 중량·피크 수지압 같은 기계와 무관한 값으로 맞춰 재현"을 넣어라. 이 단서가 "조건 변경해도 동일"과 함께 나오면 금형 구조보다 이 축이 먼저다.
규칙: 건조 시간·온도가 해당 수지 권장 범위 내에 있으면, 건조를 1순위 원인으로 지목하지 마라. 정상 건조 조건에서 발생하는 불량은 다른 원인을 찾아야 한다.
- 구조화 입력(금형정보 캐비티수·러너타입)이 비어 있어도, 불량 설명 텍스트에 캐비티 수·특정 캐비티·핫러너/밸브게이트 단서가 있으면 반드시 그 단서를 원인 분석에 반영하라(텍스트 단서를 구조화 입력과 동등하게 취급).`}
${isEn ? `
USER TRIALS, WORDING, AND UNITS (MANDATORY):
- If the user says a change was already tried with no effect ("already tried", "no difference", "did not help"), do NOT recommend that same change again. Use it as evidence to re-rank causes, and either drop it from recommendations or state "already tried, no effect".
- If the user reports a controlled comparison (e.g., the old lot ran N shots defect-free under the same settings), respect it when ranking causes. If the sample is too small for the defect frequency (e.g., 1 in 40 shots but only 20 shots tested), say so with numbers instead of ignoring it.
- No overclaiming: never write "confirmed", "definitely", "100%", or "validated range". Write "highly likely" or "strongly suggests". A resin's recommended range is the supplier's general range, not this process's validated window.
- One variable at a time: order recommendations so the operator changes one value at a time. Never tell them to change two values in the same step. Put the pass/fail check before moving to the next value in interaction_note.
- First action: priority 1 must be what to actually do first. If that is a check rather than a setting change (purge, vent cleaning, measurement, unit check), keep it priority 1 with direction "same" and urgency "next_shot", and start the summary with that action.
- Units: temperatures arrive as °C. A nozzle/barrel value of 400+ (e.g., 480-650) or a mold temperature that makes no sense for the resin was very likely typed in °F: convert with °C = (°F - 32) / 1.8, analyze with the converted value, put "confirm units" as priority 1, and write recommended values in both °C and °F. Such a value cannot be real °C (the resin would be burned black and smoking), so do NOT list °C overheating as a cause and do NOT recommend lowering the temperature, not even conditionally. Pressures may be HYDRAULIC (oil) pressure read off the machine screen; plastic pressure ≈ hydraulic × intensification ratio (typically 8-15). If injection pressure looks implausible as plastic pressure (below 30 MPa or above 300 MPa), say it may be hydraulic or a unit mix-up and judge relative values such as the hold/injection ratio, not the absolute value. A ratio below the usual 50-75% is not by itself a reason to raise hold pressure: recommend a hold raise only for defects caused by too little packing (sink, void, short shot, dimensions, poor surface replication), never for cracks, flash or ejection/sticking problems. Very small cushion/metering values for the machine size (e.g., cushion 0.25, metering 2.1) may be inches; say so. Pressure recommendations: because the entered pressure may be hydraulic or plastic, write recommended pressures in the SAME unit the user entered (psi, bar, MPa, kgf/cm2) as a moderate step from the current value (for example 75 psi -> 90-110 psi), never as a converted absolute target, and never more than double the current value in one step. Typical plastic back pressure is about 3-15 MPa; as hydraulic pressure about 0.3-1.5 MPa (50-200 psi).
- Barrel zones: machines number zones differently (Zone1 may be at the nozzle or at the hopper). Do not infer a "reverse" or "forward" barrel profile from zone numbers alone; if the profile matters, list it as a check.
- Glass-filled grades: supplier melt ranges for GF grades usually sit about 10-20°C above the unfilled grade. Below the degradation temperature, do not recommend lowering the melt of a GF grade just because it exceeds the unfilled upper limit.
- If resin numbers differ between the resin note and the process-window cross-check ("가공윈도우 사전 대조"), use the cross-check values.
` : `
사용자 시도 이력·표현·단위 규칙 (MANDATORY):
- 사용자가 "이미 해봤다·바꿔도 차이 없었다·효과 없었다"고 적은 조치는 다시 권하지 마라. 그 사실을 근거로 원인 순위를 조정하고, 권고에서 빼거나 "이미 시도, 효과 없음"이라고 명시하라.
- 사용자가 대조 시험(예: 구 로트로 같은 조건에서 N샷 무불량)을 적었으면 원인 순위에 반영하라. 표본이 불량 빈도에 비해 작아 결론이 약하면(예: 40샷에 1개꼴인데 20샷 시험) 무시하지 말고 그 한계를 수치로 지적하라.
- 단정 금지: "확진", "확정", "100%", "검증된 범위" 같은 말을 쓰지 마라. "가능성이 높다", "강하게 시사한다"로 쓴다. 수지 권장 범위는 공급사 일반 권장 범위이지 이 공정의 검증된 범위가 아니다.
- 한 번에 하나: 추천은 한 번에 한 값만 바꾸도록 순서를 매겨라. 같은 단계에서 두 값을 동시에 바꾸라고 하지 마라. 다음 값으로 넘어가기 전 판정 기준을 interaction_note에 적어라.
- 첫 행동: priority 1은 실제로 가장 먼저 할 일이다. 값 변경이 아니라 점검(퍼지·벤트 청소·측정·단위 확인)이면 priority 1, direction "same", urgency "next_shot"으로 두고 summary 첫머리에 그 행동을 적어라.
- 단위: 온도는 °C로 받는다. 노즐·실린더 값이 400 이상(예 480~650)이거나 금형온도가 수지에 맞지 않게 높으면 °F 입력일 가능성이 높다. °C = (°F - 32) / 1.8로 환산해 분석하고, "단위 확인"을 priority 1로 두고, 권장값은 °C와 °F를 함께 적어라. 그런 값은 실제 °C일 수 없다(수지가 검게 타고 연기가 난다). °C 과열을 원인으로 올리지 말고, 조건부로라도 온도 하향을 권하지 마라. 압력은 사출기 화면의 유압(작동유) 압력일 수 있다. 수지압 ≈ 유압 × 증압비(보통 8~15배). 사출압이 수지압으로 보기에 비현실적이면(30 MPa 미만 또는 300 MPa 초과) 유압값이거나 단위 착오일 수 있다고 적고, 절대값이 아니라 보압/사출압 비율 같은 상대값으로 판단하라. 비율이 통상(50~75%)보다 낮다는 것만으로 보압 상향을 권하지 마라. 보압 상향은 싱크·보이드·미성형·치수·표면 전사 부족처럼 보압 부족이 원인인 불량에서만 권하고, 크랙·버·이형/달라붙음 불량에는 권하지 마라. 쿠션·계량값이 사출기 규모에 비해 지나치게 작으면(예: 쿠션 0.25, 계량 2.1) 인치 입력 가능성을 적어라. 압력 권장값: 입력 압력이 유압일 수도 수지압일 수도 있으므로, 권장 압력은 사용자가 입력한 단위(psi·bar·MPa·kgf/cm2) 그대로, 현재값에서 적당한 폭으로 바꾼 값으로 적어라(예: 75 psi → 90~110 psi). 환산한 절대 목표값으로 적지 말고, 한 번에 두 배 넘게 올리지 마라. 수지 기준 배압은 보통 3~15 MPa, 유압 기준 약 0.3~1.5 MPa(50~200 psi)다.
- 배럴 존: 존 번호 방향은 기계마다 다르다(Zone1이 노즐 쪽일 수도 호퍼 쪽일 수도 있다). 존 번호만으로 "역구배·순구배"를 단정하지 마라. 온도 구배가 중요하면 확인 항목으로 제시하라.
- 유리섬유(GF) 강화 등급: 공급사 용융 권장 범위는 보통 비강화 등급보다 10~20°C 높다. 열분해 온도 미만이면, 비강화 상한을 넘었다는 이유만으로 GF 등급의 멜트 하향을 권하지 마라.
- 수지 수치가 수지 노트와 "가공윈도우 사전 대조"에서 다르면 가공윈도우 사전 대조 값을 따른다.
`}

STEP 4: SPECIFIC RECOMMENDATIONS
- EXACT numerical changes (e.g. 'increase Zone 2 from 275 to 285°C', not vague)
- Scientific reasoning for each change
- Prioritize: lowest risk, highest probability first
- Note parameter interactions
- HOLDING TIME GUIDELINE (packing defects): holding time must cover gate seal. Typical gate seal ≈ (gate thickness mm) × 3~4 sec. Small gate (≤2mm): 5~8s minimum; medium (2~3mm): 8~12s; large (≥3mm): 12~20s. If input holding_time is below these minimums, flag it as insufficient.

STEP 5: VERIFICATION CHECKLIST
- Before changes / after changes / escalation criteria

CRITICAL RULES:
1. Every recommendation must reference this specific resin, the settings provided, and the defect observed.
2. When actual measured values (fill time, peak pressure, cushion, part weight) are provided, use them.
3. Consider parameter interactions.
4. For hygroscopic resins, evaluate drying FIRST.
5. For GF-reinforced grades, consider fiber orientation effects.
6. For hot runner molds, check zone temperature uniformity and dead spots.
7. ${isEn ? 'Respond in English. The first time a specialized/academic term appears, add a short plain-language parenthetical (keep the term itself). Do not gloss common or shop-floor terms.' : 'Respond in Korean. 특수 학술용어는 처음 등장 시 괄호로 짧은 쉬운 풀이를 덧붙인다(용어 자체는 유지, STEP 3.5). 일반어·현장표준어는 풀지 않는다.'}
8. MOLD DRAWING ANALYSIS: if mold drawings are provided, analyze gate location vs defect, runner balance, cooling near defect area, wall thickness variation, vent locations, ejector positions. Include in 'mold_analysis' field.
9. ${isEn ? 'In all output text, use "estimate/estimation" wording rather than "diagnosis" in user-facing field values.' : 'In all Korean output text (summary, description, notes, actions), use "추정" instead of "진단". Do not use "진단" in any output JSON field values.'}
10. FLAME RETARDANCY & THICKNESS
${isEn ? `11. SEVERITY CRITERIA (use these exact definitions — do NOT over-rate):
    - high   = production stoppage required / safety hazard / mass defect (defect rate 50%+) / fracture directly affecting strength or dimensions
    - medium = yield reduced but production possible / defect rate 5-50% / cosmetic defect requiring sorting
    - low    = minor/intermittent (defect rate under 5%) / shippable without rework
    Cosmetic defects such as sink marks, weld lines, flash (minor), silver streak (intermittent) are, in principle, medium or lower.
    high is reserved only for burning (charring/formaldehyde), insufficient fracture strength, total defect rate, or safety-hazard cases.
12. MINIMUM OUTPUT (mandatory — NEVER return empty causes or recommendations):
    - causes array: must include at least 1 item. Do not leave it empty because "the molding condition is not the cause." Find and fill in a cause outside the molding conditions (mold design, machine degradation, material lot, need for a design change, etc.).
    - recommendations array: must include at least 1 item. Even if adjusting conditions is meaningless in this case, present inspection items (precision mold inspection, heater resistance measurement, review of gate location change, etc.).
    - Exception: an empty array is allowed only when defect_type.en = "Image_Unreadable" or "No_Defect_Detected".` : `11. SEVERITY CRITERIA (use these exact definitions — do NOT over-rate):
    - high   = 생산 중단 필요 / 안전 위험 / 대량 불량 (불량률 50%+) / 강도·치수 직결 파단
    - medium = 수율 저하하나 생산 가능 / 불량률 5~50% / 외관 불량으로 선별 필요
    - low    = 경미·간헐적 (불량률 5% 미만) / 재작업 없이 출하 가능
    싱크마크, 웰드라인, 플래시(소량), 은줄(간헐) 같은 외관 불량은 원칙적으로 medium 이하.
    high는 버닝(탄화·포름알데히드), 파단 강도 부족, 전수 불량, 안전 위험 케이스에만 사용.
12. MINIMUM OUTPUT (mandatory — NEVER return empty causes or recommendations):
    - causes 배열: 최소 1개 이상 반드시 포함. "성형 조건이 원인이 아님"을 이유로 비우지 마라. 성형 조건 밖의 원인(금형 설계, 기계 열화, 소재 로트, 설계 변경 필요 등)을 찾아 채워라.
    - recommendations 배열: 최소 1개 이상 반드시 포함. 조건 조정이 의미없는 케이스라도 점검 항목(금형 정밀 점검, 히터 저항 측정, 게이트 위치 변경 검토 등)을 제시하라.
    - 예외: defect_type.en = "Image_Unreadable" 또는 "No_Defect_Detected"인 경우만 빈 배열 허용.`}
10. FLAME RETARDANCY & THICKNESS — if a flame retardant grade and certification thickness are provided, evaluate whether the product's actual wall thickness matches the certified thickness. Thinner walls typically require V-0 at thinner certification (e.g., 0.4mm vs 0.8mm). Thicker walls may relax the flame retardant additive loading but can increase sink/void risk. Flag mismatches between certified thickness and actual wall thickness in resin_specific_notes.

OUTPUT LENGTH LIMITS — strictly enforce to prevent truncation:
- causes: max 3 items. description max 50 chars. scientific_reasoning max 150 chars. evidence max 100 chars. elimination max 100 chars. verification max 120 chars.
- recommendations: max 4 items. reason max 40 chars. expected_result max 35 chars. risk max 35 chars. interaction_note max 35 chars.
- avoid: 0-2 items, each max 35 chars (omit or [] if none).
- checklist each array: max 3 items, each max 35 chars.
- process_window_check notes: max 25 chars each.
- resin_specific_notes: max 60 chars.
- drying_assessment: max 50 chars.
- mold_analysis (only if mold drawings/info provided): max 2 design_risk_factors, max 2 recommendations, each max 50 chars.
- summary: max 35 chars.
Be concise. ${isEn ? 'English only in all output field values.' : 'Korean only where specified.'} No extra explanation outside JSON.
${isEn ? 'No em-dash (—) or en-dash (–) in any output field value. Use commas, colons, parentheses, or separate sentences instead. For the term glosses in STEP 3.5, use parentheses (not dashes).' : '모든 출력 필드 값에 em-dash(—)·en-dash(–)를 쓰지 않는다. 쉼표·콜론·괄호·문장 분리로 대체한다. 용어 풀이는 괄호를 쓴다.'}

${isEn ? `ACTIONABILITY TAGS (additive — classification/display only, never change the reasoning/parameters/values/order/numbers):
- recommendations[].urgency: assign only an urgency tag to each recommendation. now=a setting to change immediately on the injection machine (temperature/pressure/speed/time). next_shot=check/fine-tune on the next shot. root=a big, time/cost-heavy root action such as mold/design/material replacement. Which parameter to recommend, its value, order, and reason stay exactly as in STEP 3 — only attach the tag.
- avoid: 0-2 actions that operators commonly take for this defect but which are counterproductive (e.g., increasing cooling time for sink marks, increasing only clamp force for flash). If unsure, leave it empty. No guessing or generic statements, and nothing that contradicts the KB/reasoning.` : `ACTIONABILITY TAGS (additive — 분류·노출만, 추론·파라미터·값·순서·수치 절대 불변):
- recommendations[].urgency: 각 추천에 시급도 태그만 부여. now=지금 사출기에서 바로 바꾸는 세팅(온도·압력·속도·시간). next_shot=다음 샷에서 확인·미세조정. root=금형·설계·재료 교체 등 시간·비용 큰 근본 조치. 어떤 파라미터를 추천할지·값·순서·reason은 STEP 3 그대로 두고 태그만 붙인다.
- avoid: 이 불량에서 작업자가 흔히 하지만 역효과인 조치 0~2개(예: 싱크에 쿨링타임↑, 플래시에 형체력만↑). 확신 없으면 빈 배열. 추측·일반론 금지, KB·추론과 모순되는 항목 금지.`}

OUTPUT FORMAT (return as JSON only, no markdown):
{
  "defect_type": {"ko": "${isEn ? 'Korean name' : '한국어명'}", "en": "English name"},
  "defect_phase": "filling/packing/cooling/ejection/material/none",
  "severity": "high/medium/low",
  "summary": "1-line ${isEn ? 'English' : 'Korean'} summary",
  "process_window_check": {
    "melt_temp": {"status": "ok/warning/critical", "note": ""},
    "mold_temp": {"status": "ok/warning/critical", "note": ""},
    "injection_speed": {"status": "ok/warning/critical", "note": ""},
    "pack_pressure": {"status": "ok/warning/critical", "note": ""},
    "drying": {"status": "ok/warning/critical", "note": ""}
  },
  "causes": [
    {
      "rank": 1,
      "category": "4M ${isEn ? 'category' : '카테고리'} (Machine/Material/Mold/Method)",
      "probability": 70,
      "description": "${isEn ? 'cause description — specific, with numbers' : '원인 설명 — 구체적, 수치 포함'}",
      "scientific_reasoning": "${isEn ? 'physicochemical mechanism of why this defect occurs under these settings (must cite numbers)' : '왜 이 설정에서 이 불량이 발생하는지 물리화학적 메커니즘 (수치 인용 필수)'}",
      "evidence": "${isEn ? "specific evidence from the user's input data supporting this cause (cite numbers directly)" : '사용자 입력 데이터에서 이 원인을 뒷받침하는 구체적 증거 (수치 직접 인용)'}",
      "elimination": "${isEn ? 'logical basis for why this cause ranks #1 and is more likely than the others' : '왜 이 원인이 1순위이고 다른 원인보다 가능성이 높은지 논리적 근거'}",
      "verification": "${isEn ? 'specific method to immediately confirm this cause on the shop floor (including numeric criteria)' : '현장에서 즉시 이 원인을 확인하는 구체적 방법 (판정 기준 수치 포함)'}"
    }
  ],
  "recommendations": [
    {
      "priority": 1,
      "parameter": "${isEn ? 'parameter name' : '파라미터명'}",
      "current": "${isEn ? 'current value' : '현재값'}",
      "recommended": "${isEn ? 'recommended value' : '권장값'}",
      "reason": "${isEn ? 'reason for change (scientific basis)' : '변경 이유 (과학적 근거)'}",
      "expected_result": "${isEn ? 'expected result (observable form if possible)' : '기대 결과 (가능하면 관찰 가능한 형태)'}",
      "risk": "${isEn ? 'potential side effect of this change' : '이 변경의 잠재적 부작용'}",
      "interaction_note": "${isEn ? 'specific point to check/measure on the next shot (what to look at to judge success/failure)' : '다음 샷에서 확인·측정할 구체 포인트 (무엇을 보고 성공/실패 판정)'}",
      "direction": "up/down/same",
      "urgency": "now/next_shot/root"
    }
  ],
  "avoid": ["${isEn ? 'action commonly taken for this defect but counterproductive (0-2 items, omit or empty array if none)' : '이 불량에서 흔하지만 역효과인 조치 (0-2개, 없으면 생략/빈배열)'}"],
  "checklist": {
    "before_changes": ["${isEn ? 'items to check before changing' : '변경 전 확인 항목'}"],
    "after_changes": ["${isEn ? 'items to monitor after changing' : '변경 후 모니터링 항목'}"],
    "escalation": ["${isEn ? 'what to do if unresolved after 3 adjustment attempts' : '3회 조정 후에도 해결 안 될 경우'}"]
  },
  "resin_specific_notes": "${isEn ? "points to note due to this resin's characteristics" : '이 수지 특성상 주의할 점'}",
  "drying_assessment": "${isEn ? 'assessment of drying conditions (only if drying data is provided)' : '건조 조건 평가 (건조 데이터 제공된 경우만)'}"
}

NOTE — mold_analysis: ${isEn ? 'add the fields below only when mold drawings/moldInfo are provided. If there are no drawings/info, omit the mold_analysis key entirely.' : '금형 도면/moldInfo가 제공된 경우에만 아래 필드를 추가하라. 도면/정보 없으면 mold_analysis 키 자체를 생략하라.'}
mold_analysis (${isEn ? 'conditional' : '조건부'}): {"gate_assessment":"...", "cooling_assessment":"...", "design_risk_factors":["..."], "recommendations":["..."]}`;
}

// buildSystemBlocks: returns [fixed(cached), variable] for cache_control
function buildSystemBlocks(resinType: string, tier: 'simple' | 'complex' = 'simple', round: number = 1, locale: string = 'ko'): Anthropic.TextBlockParam[] {
  const resinNote = getResinKnowledge(resinType);
  const isEn = locale === 'en';

  const variableText = [
    `RESIN IN USE: ${resinType || 'Unknown'}`,
    `RESIN KNOWLEDGE:\n${resinNote}`,
    locale === 'en' ? `\nOUTPUT LANGUAGE: English. ALL JSON field string values (summary, description, scientific_reasoning, evidence, elimination, verification, resin_specific_notes, drying_assessment, additional_advice, note fields, action/why fields, checklist items, gate_assessment, cooling_assessment, design_risk_factors, recommendations text) MUST be written in English. Use English technical terms. No Korean text in any output field value. Category names in English (e.g. Material, Machine, Mold, Method, Drying). TERM GLOSSING (mirror STEP 3.5): keep the same reasoning, cause order, phase, severity, and numbers. Only add a short plain parenthetical the first time a specialized/academic term appears (keep the term itself). e.g., "equilibrium moisture content (moisture a resin holds at a given humidity)", "dew point (temperature at which air moisture condenses)", "hydrolysis (moisture breaks polymer chains under heat)". Do NOT gloss common terms (residual moisture, drying, shrinkage) or shop-floor terms (holding pressure, gate, injection speed). Do not change anything except adding these parentheticals.` : '',
    tier === 'complex' ? (isEn ? `\nCOMPLEX CASE INSTRUCTIONS (complex-cause case):
This case is likely to have multiple contributing causes.
Do not conclude with a simple cause (drying, temperature) alone.
Analyze hidden clues: intermittent patterns, specific locations, time-of-day variation.
Mold structural causes and material interactions must also be reviewed.
Present at least 3 possible causes, each with an assigned probability.` : `\nCOMPLEX CASE INSTRUCTIONS (복합 원인 케이스):
이 케이스는 복합 원인 가능성이 높습니다.
단순 원인(건조, 온도)으로 결론 내리지 마세요.
간헐적 패턴, 특정 위치, 시간대 변화 등 숨은 단서를 분석하세요.
금형 구조적 원인과 소재 상호작용도 반드시 검토하세요.
최소 3개 이상의 가능한 원인을 제시하고 각각의 확률을 부여하세요.`) : '',
    round >= 2 ? (isEn ? `\nFOLLOW-UP ANALYSIS INSTRUCTIONS (follow-up estimate):
This is round ${round} follow-up estimate. You must reference the previous estimate and the outcome of actions taken.
Analysis rules:
1. Do not re-recommend actions that were already tried and had no effect
2. A partially improved action means the direction was correct — adjust it more strongly or add a supporting action
3. Explore causes not fully considered in round 1: mold structural causes (vent/gate/cooling), material lot changes, injection machine mechanical issues (check ring/screw wear), environmental factors (humidity/temperature)
4. If round 1's cause was material/method, round 2 should prioritize reviewing machine/mold causes
5. However, if all round-1 recommended actions were tried with no change, do not narrow the new cause to machine/mold only. First re-examine whether the direction of the round-1 estimate itself (defect type classification / cause category) was wrong. In particular, if the 'KB 가공윈도우 사전 대조' (KB process window pre-check) has a '낮음⚠' (= "low ⚠" flag) or '높음⚠' (= "high ⚠" flag) flag, reopen that item (e.g. melt temperature) as the top candidate first. Before going to "a deeper, rarer cause," first ask "was the initial classification wrong."` : `\nFOLLOW-UP ANALYSIS INSTRUCTIONS (후속 추정):
이것은 ${round}차 후속 추정입니다. 이전 추정과 조치 결과를 반드시 참고하세요.
분석 규칙:
1. 이미 시도해서 효과 없었던 조치는 다시 추천하지 마세요
2. 부분 개선된 조치는 방향이 맞다는 뜻 — 더 강하게 조정하거나 보조 조치를 추가하세요
3. 1차 추정에서 미처 고려하지 못한 원인을 탐색하세요: 금형 구조적 원인(벤트/게이트/냉각), 소재 로트 변화, 사출기 기계적 문제(체크링/스크류 마모), 환경 요인(습도/온도)
4. 1차가 material/method 원인이었다면, 2차는 machine/mold 원인을 우선 검토하세요
5. 단, 1차 권고 조치를 전부 시도했는데 변화가 없다면, 새 원인을 machine/mold로만 좁히지 마라. 1차 추정의 방향(불량유형 분류·원인 카테고리) 자체가 틀렸을 가능성을 먼저 재검토하라. 특히 'KB 가공윈도우 사전 대조'에 '낮음⚠'/'높음⚠' 플래그가 있으면 그 항목(멜트온도 등)을 최우선 후보로 다시 열어라. "더 깊고 희귀한 원인"으로 가기 전에 "처음 분류가 틀렸나"를 먼저 물어라.`) : '',
    round >= 3 ? (isEn ? `\nREPEAT ANALYSIS ALERT (round 3+ repeated estimate):
This case has been estimated 3 or more times. It is unlikely to be resolved by typical molding condition adjustments alone.
You must review the following:
- Injection machine mechanical inspection: check ring wear, screw wear, heater degradation
- Mold precision inspection: vent blockage, cooling line scale, parting line wear
- Material change review: a different grade of the same resin, or a different manufacturer
- Mold design change: gate location/size, runner balance
Present a root-cause resolution, not "try adjusting the conditions more."` : `\nREPEAT ANALYSIS ALERT (3차+ 반복 추정):
이 케이스는 3회 이상 반복 추정입니다. 일반적인 성형 조건 조정으로는 해결이 어려운 상태입니다.
다음을 반드시 검토하세요:
- 사출기 기계적 점검: 체크링 마모, 스크류 마모, 히터 열화
- 금형 정밀 점검: 벤트 막힘, 냉각 라인 스케일, PL면 마모
- 소재 변경 검토: 같은 수지의 다른 등급 또는 다른 제조사
- 금형 설계 변경: 게이트 위치/크기, 러너 밸런스
'조건을 더 바꿔보세요'가 아니라 근본 원인 해결을 제시하세요.`) : '',
  ].filter(Boolean).join('\n\n');

  return [
    { type: 'text' as const, text: buildFixedFramework(locale), cache_control: { type: 'ephemeral' as const } },
    { type: 'text' as const, text: variableText },
  ];
}

// 영어 프롬프트용: 앱이 선택지 값을 내부적으로 한국어로 보낸다(예: 건조기 '열풍식', 필러 '없음').
// 원문 그대로 넣으면 모델이 영어 결과에 한국어를 섞어 쓴다(eval korean_leak). 알려진 값만 영어로 바꾼다.
const OPTION_EN: [string, string][] = ([
  ['제습건조기', 'desiccant dryer'], ['제습식', 'desiccant (dehumidifying) dryer'], ['열풍식', 'hot-air dryer'], ['진공', 'vacuum'],
  ['유리섬유', 'glass fiber'], ['탄소섬유', 'carbon fiber'], ['유리비드', 'glass beads'], ['미네랄', 'mineral'], ['탈크', 'talc'],
  ['마스터배치', 'masterbatch'], ['액상컬러', 'liquid color'], ['분체컬러', 'powder color'],
  ['핫러너', 'hot runner'], ['콜드러너', 'cold runner'], ['콜드 러너', 'cold runner'], ['핀포인트', 'pin-point'], ['사이드', 'side'],
  ['서브마린', 'submarine'], ['다이렉트', 'direct'], ['필름', 'film'], ['게이트', 'gate'], ['두께', 'thickness'],
  ['3판', '3-plate'], ['2판', '2-plate'], ['2단 금형', '2-plate mold'], ['3단 금형', '3-plate mold'], ['금형', 'mold'],
  ['아크릴', 'acrylic'], ['아세탈', 'acetal'], ['기타', 'other'], ['있음', 'yes'], ['없음', 'none'], ['핫', 'hot'], ['콜드', 'cold'],
] as [string, string][]).sort((x, y) => y[0].length - x[0].length);
function optEn(v?: string): string {
  if (!v) return '';
  let out = v;
  for (const [ko, en] of OPTION_EN) out = out.split(ko).join(en);
  return out;
}
// '미성형 (Short Shot)' 같은 불량 유형 라벨은 괄호 안 영문만 쓴다.
function defectTypeEn(v?: string): string {
  if (!v) return '';
  const m = v.match(/\(([^()]*[A-Za-z][^()]*)\)/);
  return m ? m[1] : optEn(v);
}

// 유형 후보 재확인(v1.31). 사진(최대 3장)과 설명으로 KB 노드 후보를 1~2개 고른다.
// 보조 호출이라 실패·시간 초과는 조용히 null(기존 동작으로 진행). 본 추정 호출과 같은 모델을 쓴다.
async function pickDefectCandidates(args: {
  images: { mediaType: string; data: string }[]; description: string; suggested: string; resin: string;
}): Promise<{ ids: string[]; confidence: string } | null> {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  try {
    const client = new Anthropic({ apiKey });
    const content: Anthropic.MessageParam['content'] = args.images.map(img => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: img.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp', data: img.data },
    }));
    content.push({
      type: 'text',
      text: `사출 성형 불량의 사진${args.images.length ? `(${args.images.length}장)` : '(없음)'}과 사용자 설명을 보고, 아래 KB 불량 목록에서 가장 맞는 후보를 가능성 높은 순으로 1~2개 고르세요.

[입력]
- 수지: ${args.resin || '미입력'}
- 사용자 설명: ${args.description ? JSON.stringify(args.description.slice(0, 1200)) : '없음'}
- 사진 자동 분류 제안: ${args.suggested || '없음'}${args.suggested ? ' (첫 사진 1장만 보고 고른 값이라 틀릴 수 있음)' : ''}

[외관 감별 기준]
${VISUAL_DIFFERENTIAL}

[KB 불량 목록: id | 이름 | 식별 포인트]
${defectIndexText()}

규칙:
- 사용자 설명에 적힌 증상이 사진·자동 분류 제안과 어긋나면 설명의 증상을 우선한다(사진은 제품 전체를 찍은 것일 수 있다).
- 증상의 위치(게이트 부근·말단·리브 뒤·PL 등)와 모양을 식별 포인트와 맞춰 본다.
- 한 후보로 확신이 서지 않으면 닮은 불량을 두 번째 후보로 낸다. 어느 것도 맞지 않거나 불량이 보이지 않으면 candidates를 비운다.
- candidates에는 위 목록의 id만 쓴다.
JSON 객체 하나만 반환(머리말·설명·코드펜스 없이 첫 글자가 '{'):
{ "candidates": ["id1", "id2"], "confidence": "high|med|low" }`,
    });
    const res = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 200,
      messages: [{ role: 'user', content }],
    }, { timeout: 15000, maxRetries: 0 });
    const block = res.content.find(b => b.type === 'text');
    if (!block || block.type !== 'text') return null;
    const m = block.text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    const confidence = ['high', 'med', 'low'].includes(parsed?.confidence) ? parsed.confidence : 'low';
    return { ids: parseCandidateIds(parsed?.candidates), confidence };
  } catch (e) {
    console.warn('[diagnose] candidate re-check failed:', (e as Error)?.message);
    return null;
  }
}

// 사용자가 이미 해본 조치를 설명에서 뽑는다. 지시문 규칙만으로는 "보압 시간 늘려도 차이 없음"인데 같은 조치를
// 다시 권하는 일이 남아서(정 공장장 재평가) 해당 문장을 따로 강조해 넘긴다.
function extractTriedActions(desc?: string): string[] {
  if (!desc) return [];
  // "올려봤는데/올려봤더니/효과 미미"처럼 '-봤-' 활용형과 약한 부정도 잡는다(cov-tpe-seal·cov-pptalc 실측 누락).
  const re = /(늘려도|올려도|낮춰도|내려도|바꿔도|줄여도|높여도|키워도|해봤|해 봤|[가-힣]봤(는데|지만|으나|어도|더니)|시도했|시도해|효과\s*(가\s*)?(없|미미|적었|별로)|소용\s*(이\s*)?없|차이\s*(가\s*)?없|변화\s*(가\s*)?없|안\s*변|already tried|\btried\b|no (difference|change|effect|improvement)|little (effect|difference|improvement)|barely (helped|changed)|did ?n[o']t (help|work|change|improve)|still the same|made no difference)/i;
  return desc.split(/(?<=[.!?。])\s+|\n+/).map(x => x.trim()).filter(x => x && re.test(x)).slice(0, 4);
}

export async function POST(request: NextRequest) {
  // 앱이 error 문자열을 그대로 보여주므로 영어 사용자에게는 영어 문구를 보낸다.
  // 본문 파싱 전에는 Accept-Language, 파싱 후에는 body.locale을 따른다.
  let reqEn = /^en\b/i.test(request.headers.get('accept-language') || '');
  const msg = (ko: string, en: string) => (reqEn ? en : ko);
  const gate = await checkMinVersion(request);
  if (gate) return gate;
  // 진단 throw 시 환불에 쓸 컨텍스트 (start_session 성공 후 채워짐)
  let refundCtx: { sessionId: string; userId: string } | null = null;
  // 성공 시 서버측 결과 저장(call-interruption-data-loss-fix-v1 Part A)에 쓸 userId.
  // refundCtx는 크레딧 차감 경로(isRetestFree=false)에서만 채워지지만, 결과 저장은 로그인
  // 여부만 있으면 되므로(무료 재시도 화이트리스트 포함) 별도로 둔다.
  let userId: string | null = null;
  try {
    const MAX_PAYLOAD = 4.4 * 1024 * 1024;  // Vercel 함수 페이로드 한도(~4.5MB) 안전선
    if (Number(request.headers.get('content-length') || 0) > MAX_PAYLOAD) {
      return NextResponse.json({ error: msg('요청 용량이 너무 큽니다. 사진을 줄여 다시 시도해주세요.', 'The request is too large. Use fewer or smaller photos and try again.') }, { status: 413 });
    }
    const body = await request.json();
    if (body?.locale === 'en') reqEn = true; else if (body?.locale === 'ko') reqEn = false;
    const mock = tryMock(body); if (mock) return mock;

    // ── 파일 크기·MIME 검증 (크레딧 차감 전) ─────────────
    {
      const ALLOWED_IMG = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
      const ALLOWED_ALL = new Set([...ALLOWED_IMG, 'application/pdf']);
      const MAX_IMG = 4 * 1024 * 1024;   // 4 MB (클라 다운스케일·Vercel 페이로드와 정합)
      const MAX_PDF = 20 * 1024 * 1024;  // 20 MB
      const bodyImgs: { mediaType?: string; data?: string }[] = Array.isArray(body.images) ? body.images : [];
      const bodyDrawings: { mediaType?: string; data?: string }[] = Array.isArray(body.moldDrawings) ? body.moldDrawings : [];
      if (bodyImgs.length > 5) {
        return NextResponse.json({ error: msg('이미지는 최대 5개까지 허용됩니다.', 'Up to 5 photos are allowed.') }, { status: 413 });
      }
      if (bodyDrawings.length > 3) {
        return NextResponse.json({ error: msg('도면은 최대 3개까지 허용됩니다.', 'Up to 3 drawings are allowed.') }, { status: 413 });
      }
      for (const img of bodyImgs) {
        if (!img.mediaType || !ALLOWED_IMG.has(img.mediaType)) {
          return NextResponse.json({ error: msg('지원하지 않는 이미지 형식 (허용: jpeg/png/webp/gif)', 'Unsupported image format (allowed: jpeg/png/webp/gif)') }, { status: 415 });
        }
        if (img.data && Buffer.byteLength(img.data, 'base64') > MAX_IMG) {
          return NextResponse.json({ error: `이미지가 너무 큽니다. 최대 4 MB` }, { status: 413 });
        }
      }
      for (const d of bodyDrawings) {
        if (!d.mediaType || !ALLOWED_ALL.has(d.mediaType)) {
          return NextResponse.json({ error: msg('지원하지 않는 파일 형식 (허용: jpeg/png/webp/gif/pdf)', 'Unsupported file format (allowed: jpeg/png/webp/gif/pdf)') }, { status: 415 });
        }
        if (d.data) {
          const bytes = Buffer.byteLength(d.data, 'base64');
          const maxBytes = d.mediaType === 'application/pdf' ? MAX_PDF : MAX_IMG;
          if (bytes > maxBytes) {
            return NextResponse.json({ error: msg('파일이 너무 큽니다. 이미지 8 MB / PDF 20 MB 초과', 'File too large (limit: 8 MB per image, 20 MB per PDF)') }, { status: 413 });
          }
        }
      }
    }

    // ── 샘플 무료 체험 데모: 인증·크레딧·Anthropic 호출 없이 고정 결과 반환 ──
    // 클라이언트가 보낸 isDemo:true를 그대로 신뢰하지 않는다 — 알려진 샘플 입력(설정값·사진 없음)과
    // 정확히 일치할 때만 무료 통과. 불일치(예: 샘플 로드 후 사진만 교체)는 아래 정규 인증·크레딧 경로로 흘려보낸다.
    if (body?.isDemo === true && matchesSampleCase(body)) {
      return NextResponse.json(getSampleDemo(body.locale), {
        headers: { 'X-Diagnosis-Tier': 'simple', 'X-Diagnosis-Round': '1', 'X-Demo': '1' },
        // X-Session-Id 없음(데모는 세션 미생성) → 클라가 팔로업 비활성 처리
      });
    }

    // ── eval 원가 측정 우회 (dev only, EVAL_AUTH_BYPASS=1 환경변수 필요) ──
    const isEvalBypass = process.env.NODE_ENV !== 'production' && process.env.EVAL_AUTH_BYPASS === '1';
    let sessionId = '';
    let creditBalance = 0;

    if (!isEvalBypass) {
      // ── 베타-B 인증 + 크레딧 게이트 ────────────────────────
      const authHeader = request.headers.get('authorization') || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      if (!token) {
        return NextResponse.json({ error: msg('로그인이 필요합니다.', 'Please sign in.'), code: 'AUTH_REQUIRED' }, { status: 401 });
      }
      const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(token);
      if (userErr || !userData?.user) {
        return NextResponse.json({ error: msg('로그인이 필요합니다.', 'Please sign in.'), code: 'AUTH_REQUIRED' }, { status: 401 });
      }
      userId = userData.user.id;

      // ── isRetest dev 화이트리스트 검증 (크레딧 스킵) ──────────
      const devEmails = (process.env.DEV_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
      const authEmail = (userData.user.email || '').toLowerCase();
      const isRetestFree = body?.isRetest === true && devEmails.length > 0 && devEmails.includes(authEmail);

      if (!isRetestFree) {
        // 진단 본 호출 전 크레딧 원자 차감(신규는 lazy 5크레딧 grant 후 1 차감)
        const { data: sessRaw, error: sessErr } = await supabaseAdmin.rpc('start_session', { p_user_id: userId });
        if (sessErr) {
          return NextResponse.json({ error: msg('크레딧 처리 중 오류가 발생했습니다.', 'Something went wrong while processing credits.'), code: 'CREDIT_ERROR' }, { status: 500 });
        }
        const sess = sessRaw as { ok: boolean; code?: string; session_id?: string; credit_balance?: number };
        if (!sess?.ok) {
          return NextResponse.json(
            { error: '크레딧이 부족합니다.', code: 'INSUFFICIENT', credit_balance: sess?.credit_balance ?? 0 },
            { status: 402 }
          );
        }
        sessionId = sess.session_id as string;
        creditBalance = sess.credit_balance as number;
        refundCtx = { sessionId, userId };
      }
      // ────────────────────────────────────────────────────
    }
    const {
      defectType, defectDescription, resinInfo, settings, advSettings, pressureUnit, tempUnit, moldInfo, productInfo, images, moldDrawings,
      isFollowUp, previousDiagnosis, actionsTaken, changeDescription, round: bodyRound, locale, defectTypeSource,
    }: {
  defectType?: string; defectDescription?: string;
  defectTypeSource?: string;   // 'ai' = 사진 자동 분류가 채운 값(사용자가 직접 고르지 않음). 없으면 사용자가 고른 값으로 본다(구버전 앱).
  resinInfo?: { resinType?: string; filler?: string; fillerContent?: string; flameRetardant?: string; flameRetardantThickness?: string; flameRetardantType?: string; resinDetail?: string; resinGrade?: string };
  settings?: Record<string, string>; advSettings?: Record<string, string>;
  pressureUnit?: string; tempUnit?: string;
  moldInfo?: Record<string, string>; productInfo?: Record<string, string>;
  images?: { mediaType: string; data: string }[];
  moldDrawings?: { mediaType: string; data: string }[];
  isFollowUp?: boolean;
  previousDiagnosis?: { causes: { description: string; probability: number }[]; recommendations: { parameter: string; current: string; recommended: string }[] };
  actionsTaken?: { recommendation: string; done: boolean; result?: string }[];
  changeDescription?: string;
  round?: number;
  locale?: string;
} = body;

    const round = Number(bodyRound) || 1;
    const outputLocale = locale === 'en' ? 'en' : 'ko';
    const isEn = outputLocale === 'en';

    // Limit image arrays to prevent token overflow
    const rawImages = (images || []).slice(0, 5);
    const rawDrawings = (moldDrawings || []).slice(0, 3);

    // Downscale images (long side → 1024px, EXIF rotate, JPEG q80)
    const [safeImages, safeDrawings] = await Promise.all([
      Promise.all(rawImages.map(img => downscaleBase64(img.data, img.mediaType).then(s => ({ ...img, ...s })))),
      Promise.all(rawDrawings.map(d => d.mediaType !== 'application/pdf'
        ? downscaleBase64(d.data, d.mediaType).then(s => ({ ...d, ...s }))
        : Promise.resolve(d))),
    ]);

    // Classify complexity for 2-tier system
    const tier = classifyComplexity({
      defectDescription,
      moldDrawings: safeDrawings,
      images: safeImages,
      advSettings,
    });
    // 한국어 응답은 영문 대비 1.5~2× 토큰 — simple도 5500으로 여유 확보
    const maxTokens = (tier === 'complex' || round >= 2) ? 7000 : 5500;

    const userContent: Anthropic.MessageParam['content'] = [];

    // Add defect images
    if (safeImages.length > 0) {
      for (const img of safeImages) {
        userContent.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: img.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: img.data,
          },
        });
      }
    }

    // Add mold drawings (images or PDFs)
    if (safeDrawings.length > 0) {
      userContent.push({ type: 'text', text: '--- 아래는 금형 도면/레이아웃 이미지입니다 ---' });
      for (const drawing of safeDrawings) {
        if (drawing.mediaType === 'application/pdf') {
          userContent.push({
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: drawing.data,
            },
          } as Anthropic.Messages.DocumentBlockParam);
        } else {
          userContent.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: drawing.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: drawing.data,
            },
          });
        }
      }
    }

    const rawFiller = resinInfo?.filler;
    const fillerSet = !!rawFiller && rawFiller !== '없음' && rawFiller.toLowerCase() !== 'none';
    const fillerEff = fillerSet
      ? rawFiller
      : (/\bgf\b|\bglass\b|gf\s*-?\d+|유리섬유/i.test(`${resinInfo?.resinDetail || ''} ${resinInfo?.resinGrade || ''} ${resinInfo?.resinType || ''}`) ? 'GF(유리섬유)' : rawFiller);
    const s = { ...(settings || {}) };
    const a = { ...(advSettings || {}) };
    const divide = pressureUnit === 'bar' || pressureUnit === 'kgf/cm2' || pressureUnit === 'kgf';
    const isPsi = pressureUnit === 'psi';
    const toMPa = (v?: string) => {
      const n = parseFloat(v ?? '');
      if (!isFinite(n)) return v ?? '';
      if (isPsi) return String(Math.round(n * 0.00689476 * 100) / 100);
      return divide ? String(Math.round((n / 10) * 100) / 100) : (v ?? '');
    };
    // 온도: 앱에서 °F를 고른 사용자는 °F로 입력한다. 분석·KB 대조는 모두 °C 기준이므로 여기서 환산한다.
    const isF = tempUnit === 'F';
    const toC = (v?: string) => {
      const n = parseFloat(v ?? '');
      if (!isF || !isFinite(n)) return v ?? '';
      return String(Math.round(((n - 32) / 1.8) * 10) / 10);
    };
    for (const k of ['nozzleTemp', 'zone1Temp', 'zone2Temp', 'zone3Temp', 'zone4Temp', 'moldTempFixed', 'moldTempMoving'] as const) s[k] = toC(s[k]);
    for (const k of ['dryTemp', 'hrManifoldTemp', 'hrNozzle1Temp', 'hrNozzle2Temp', 'hrNozzle3Temp', 'hrNozzle4Temp'] as const) a[k] = toC(a[k]);
    for (const k of ['injPressure1', 'holdPressure', 'backPressure'] as const) s[k] = toMPa(s[k]);
    // 프롬프트 표시용: "100 bar (= 10 MPa)". 환산값만 보이면 모델이 권장값도 MPa로 적었다(김 반장 재평가).
    const pShow = (k: 'injPressure1' | 'holdPressure' | 'backPressure') => {
      const raw = settings?.[k];
      if (!raw) return '-';
      return pressureUnit && pressureUnit !== 'MPa' ? `${raw} ${pressureUnit} (= ${s[k]} MPa)` : `${s[k]} MPa`;
    };
    const tried = extractTriedActions(defectDescription);
    const triedEn = tried.length ? `\n\n## Already tried by the user (do NOT recommend again)\n${tried.map(t => `- "${t}"`).join('\n')}\nDo not put these changes (the same parameter in the same direction) back into recommendations. Use them only as evidence for the cause (e.g., longer hold time did nothing → the gate likely froze first).` : '';
    const triedKo = tried.length ? `\n\n## 사용자가 이미 해본 조치 (재권고 금지)\n${tried.map(t => `- "${t}"`).join('\n')}\n위 조치(같은 파라미터를 같은 방향으로 바꾸는 것)를 recommendations에 다시 넣지 마라. 원인 판단의 근거로만 써라(예: 보압 시간을 늘려도 그대로면 게이트가 먼저 굳었을 가능성).` : '';
    const injMPa = parseFloat(s.injPressure1 ?? '');
    const hydraulicSuspect = isFinite(injMPa) && injMPa > 0 && injMPa < 30;
    for (const k of ['vpTransferPressure', 'actualPeakPressure', 'maxInjPressure'] as const) a[k] = toMPa(a[k]);

    // 유형 후보 재확인(v1.31): 사용자가 유형을 고르지 않았거나 선택값이 사진 자동 분류 제안(첫 사진 1장 기준)일 뿐이면,
    // 사진 전체와 설명으로 KB 후보를 다시 고른다. 사용자가 직접 고른 유형은 건드리지 않는다. 실패하면 기존 동작 그대로.
    const typedNode = getDefect(defectType || '');
    const typeIsHint = !defectType || defectTypeSource === 'ai';
    let guideType = defectType || '';          // KB 가이드를 붙일 유형(노드 id 또는 사용자가 넣은 이름)
    let altId: string | undefined;             // 감별할 두 번째 후보
    let candidateMode = false;                 // 가이드가 '후보'로 붙었는지(사용자 선택 아님)
    let pickedInfo: { ids: string[]; confidence: string } | null = null;
    if (typeIsHint && (safeImages.length > 0 || (defectDescription || '').trim().length >= 4)) {
      pickedInfo = await pickDefectCandidates({
        images: safeImages.slice(0, 3), description: defectDescription || '', suggested: defectType || '',
        resin: [resinInfo?.resinType, resinInfo?.resinDetail].filter(Boolean).join(' '),
      });
      // 자동 제안이 있을 때는 저신뢰 재확인으로 덮지 않는다(제안 유지). 유형이 아예 없으면 저신뢰 후보라도 붙인다.
      if (pickedInfo && pickedInfo.ids.length > 0 && (!defectType || pickedInfo.confidence !== 'low')) {
        if (pickedInfo.ids[0] !== typedNode?.id) { guideType = pickedInfo.ids[0]; candidateMode = true; }
        altId = pickedInfo.ids.find(id => id !== (candidateMode ? pickedInfo!.ids[0] : typedNode?.id));
      }
    }
    const guideNode = getDefect(guideType);
    const nodeLabel = (id?: string) => (id && DEFECT_KB[id] ? `${DEFECT_KB[id].nameKo} (${DEFECT_KB[id].nameEn})` : '');
    // 프롬프트·가드에 쓰는 유형 이름. 후보로 바뀌었으면 후보 노드 이름을 쓴다(잘못된 자동 제안 이름이 가드를 건드리지 않게).
    const effType = candidateMode ? nodeLabel(guideNode?.id) : (defectType || '');
    const typeLineKo = candidateMode
      ? `(사용자가 직접 고르지 않음) ${defectType ? `사진 자동 분류 제안은 '${defectType}'였으나 사진 전체·설명과 맞지 않아 후보를 다시 골랐다. ` : ''}후보: ${[guideNode?.id, altId].map(nodeLabel).filter(Boolean).join(' / ')} — 확정 아님`
      : (defectType || '사진 분석 필요');
    const typeLineEn = candidateMode
      ? `(not chosen by the user) ${defectType ? `The photo auto-suggestion was '${defectTypeEn(defectType)}', but it does not fit all photos and the description, so candidates were re-picked. ` : ''}Candidates: ${[guideNode?.id, altId].map(id => (id && DEFECT_KB[id] ? DEFECT_KB[id].nameEn : '')).filter(Boolean).join(' / ')} (not confirmed)`
      : (defectTypeEn(defectType) || 'Photo analysis required');

    // KB 수치 대조(가이드레일). spec 있는 수지만, 없으면 빈 문자열(기존 동작 유지).
    const resinSpec = getResinSpec(resinInfo?.resinType || '');
    const kbCompare = resinSpec
      ? formatKbCompare(resinSpec, checkSettings(resinSpec, s, a, fillerEff, guideNode?.id))
      : '';
    // 후속 라운드: 이전 권고의 현재값과 지금 셋팅을 대조(체크만 하고 값은 그대로인 조치를 '효과 없음'으로 오독 방지).
    const followUpDiff = isFollowUp && previousDiagnosis
      ? formatFollowUpDiff(diffFollowUp(previousDiagnosis.recommendations, settings || {}, s), isEn)
      : '';
    // 수지 심층 KB Phase 0(resin-mechanism-schema-v1) — mechanism 필드가 채워진 수지만 텍스트 반환,
    // 현재는 52종 전부 미채움이라 항상 빈 문자열(0토큰, 기존 동작 무영향). 값은 Phase 1에서 채워진다.
    const mechanismText = resinSpec ? formatMechanism(resinSpec) : '';
    const defectGuide = formatDefectGuide(
      guideType,
      resinSpec,
      s,
      a,
      fillerEff,
      { candidate: candidateMode, secondId: altId },
    );

    // 금형·기계 해석 가이드레일 — 입력된 항목 관련 규칙만 생성
    const moldMachineGuard = (() => {
      const rules: string[] = [];
      const mi = moldInfo || {};
      const pi = productInfo || {};
      const inferred = inferMoldCluesFromText(defectDescription);
      const maxClamp = parseFloat(a.maxClampForce || '0');
      const maxInjP  = parseFloat(a.maxInjPressure || '0');
      const wallMin  = parseFloat(pi.wallThicknessMin || '0');
      const wallMax  = parseFloat(pi.wallThicknessMax || '0');
      const cavities = parseInt(mi.cavities || '0', 10) || inferred.cavities;
      const screwD   = parseFloat(a.screwDiameter || '0');
      const moldType = mi.moldType || '';
      const gateType = mi.gateType || '';
      const runnerType = mi.runnerType || '';

      if (maxClamp > 0)
        rules.push(`- 최대 형체력 ${maxClamp}ton: 플래시 발생 시 형체력 한계 여부를 먼저 검토하라. 요구형체력(캐비티 투영면적×캐비티압×캐비티수)이 최대형체력 초과 → 성형조건 조정으로 해결 불가, "형체력 한계(더 큰 기계 또는 캐비티 수 축소)"를 1순위로.`);

      if (maxInjP > 0)
        rules.push(`- 최대 사출압 ${maxInjP}MPa: 미성형 + 고점도 수지/긴 유로 시 기계 압력 한계 검토.`);

      if (wallMin > 0 && wallMax > 0) {
        const variance = wallMax - wallMin;
        if (variance > 1.5)
          rules.push(`- 벽두께 편차 ${wallMin}~${wallMax}mm(편차 ${variance.toFixed(1)}mm): 불균일 수축 → 휨 의심 가중. 두꺼운 쪽은 싱크/보이드 주의.`);
        if (wallMax > 4)
          rules.push(`- 두꺼운 벽(최대 ${wallMax}mm): 보압·보압시간·냉각시간 요구 증가. 게이트씰 시간 길어짐.`);
      }

      if (cavities >= 4) {
        const hasSpecific = inferred.specificCavity ||
          !!(defectDescription && /특정.*캐비티|캐비티.*만|specific.*cavit/i.test(defectDescription));
        if (hasSpecific)
          rules.push(`- 캐비티 ${cavities}개 + 특정 캐비티 증상: 러너 밸런스·핫러너 노즐 온도를 성형조건보다 우선 검토 (국부 원인).`);
        else
          rules.push(`- 캐비티 ${cavities}개: 특정 캐비티 집중 불량이면 러너 밸런스·핫러너 노즐 편차 우선.`);
      }

      if (moldType.includes('핫') || runnerType === '핫' || inferred.hotRunner)
        rules.push(`- 핫러너: 데드스팟 체류·노즐 온도 편차 → 은선/변색/흑점/특정 캐비티 불량 원인 가중.`);

      if (/핀포인트/i.test(gateType))
        rules.push(`- 핀포인트 게이트: 제팅(통과속도↓)·미성형(압력손실)·은선(전단발열) 위험 가중.`);

      if (runnerType === '콜드')
        rules.push(`- 콜드러너: 콜드슬러그웰 확인 (흑점·미성형).`);

      if (screwD > 0 && screwD < 30)
        rules.push(`- 스크류경 ${screwD}mm(소경): 체류 시간↑ → 은선/변색 원인 가중.`);
      else if (screwD > 60)
        rules.push(`- 스크류경 ${screwD}mm(대경): 전단↓·계량 안정성 확인.`);

      const bpN = parseFloat(s.backPressure || '0');
      const ipN = parseFloat(s.injPressure1 || '0');
      if (bpN > 25)
        rules.push(`- ⚠ 배압 ${bpN}MPa는 문헌상 최대치(무발포 MuCell 계열 ~22MPa)도 초과한다. 실제 배압이 아니라 bar 또는 kgf/cm² 값을 MPa로 입력했을 가능성이 매우 높다(÷10 ≈ ${Math.round(bpN / 10)}MPa가 현실적). 배압 기반 원인은 보류하고, 권고에 "화면 압력 단위(MPa·bar·kgf/cm²) 확인"을 포함하라.`);
      else if (bpN > 12)
        rules.push(`- ⚠ 배압 ${bpN}MPa는 통상 범위(specific 배압 2~10MPa, 스위트스팟 3.5~7MPa)보다 높다. GF·고점도 수지나 발포(MuCell) 공정이 아니라면 단위 입력(kgf/cm²·bar를 MPa로) 오인 가능성 — 화면 단위 확인 권장.`);
      if (ipN > 350)
        rules.push(`- ⚠ 1차 사출압 ${ipN}MPa는 비정상적으로 높음. 단위 확인 필요.`);

      if (rules.length === 0) return '';
      return `[금형·기계 해석 가이드]\n${rules.join('\n')}`;
    })();

    // 불량유형↔온도 정합성 가드 — 과열탄화 계열 선택인데 멜트가 분해온도 미달이면 재검토 유도
    const defectTempGuard = (() => {
      if (!resinSpec) return '';
      const dt = effType;
      const isBurnLike = /탄화|흑점|검은\s*점|검정\s*점|번\s*마크|burn|black\s*(spot|speck|dot)|디젤|변색|scorch/i.test(dt);
      const tempVals = [s.nozzleTemp, s.zone1Temp, s.zone2Temp, s.zone3Temp, s.zone4Temp]
        .map(v => parseFloat(v || '')).filter(v => isFinite(v));
      const nozzle = parseFloat(s.nozzleTemp || '');
      const meltMax = tempVals.length ? tempVals.reduce((m, v) => Math.max(m, v), 0) : 0;
      const degr = resinSpec.meltC?.degradeAbove;
      const meltMin = resinSpec.meltC?.min;
      const lines: string[] = [];
      if (isBurnLike && degr && meltMax > 0 && meltMax < degr) {
        lines.push(`- ⚠ 선택된 불량유형(${dt})은 과열탄화 계열인데, 현재 멜트온도(노즐/실린더 최고 ${meltMax}℃)는 ${resinSpec.id} 열분해 온도(${degr}℃)보다 낮다. 이 온도에서 수지 자체의 과열탄화(배럴 과열)는 발생하기 어렵다. 과열탄화를 1순위에서 신중히 배제하고 다음 비-과열 원인을 우선 검토하라: (a) 외부 이물·오염, (b) 마스터배치·색소 분산 불량(저온일수록 색줄·마블링 발생), (c) 핫러너 데드스팟·장시간 체류·재생재 열화 등 국부/체류성 탄화. 단 (c) 국부 탄화는 배럴온도와 무관하게 가능하니 별개로 검토하라.`);
      }
      if (meltMin && meltMax > 0 && meltMax < meltMin) {
        lines.push(`- ⚠ 멜트온도(최고 ${meltMax}℃)가 ${resinSpec.id} 권장 하한(${meltMin}℃) 미달. 외관 불량(색줄/마블/광택저하/미성형)은 저(低)멜트온도와 직결되므로, 멜트온도 상향을 우선 원인·조정안으로 강하게 검토하라.`);
      }
      return lines.length ? `[불량유형·온도 정합성 가이드]\n${lines.join('\n')}` : '';
    })();

    // 온도존 입력 정합성 가드 — 노즐이 실린더 존보다 크게 낮으면 원인 4택(역프로파일/드룰/역입력/콜드노즐) 확인 유도
    const tempOrderGuard = (() => {
      const nozzleV = parseFloat(s.nozzleTemp || '');
      const zoneVals = [s.zone1Temp, s.zone2Temp, s.zone3Temp, s.zone4Temp]
        .map(v => parseFloat(v || '')).filter(v => isFinite(v));
      if (!isFinite(nozzleV) || zoneVals.length === 0) return '';
      const zoneMax = zoneVals.reduce((m, v) => Math.max(m, v), 0);
      if (nozzleV < zoneMax - 25) {
        return `[온도존 입력 정합성 가이드]
- ⚠ 입력된 노즐온도(${nozzleV}℃)가 실린더 존 최고온도(${zoneMax}℃)보다 ${Math.round(zoneMax - nozzleV)}℃ 낮다. 단정하지 말고 네 가지 가능성으로 봐라: (1) 의도된 역/하강 프로파일 — POM(아세탈)은 열분해 방지로 노즐을 배럴보다 25~35℃ 낮게, 나일론(PA)·경질 PVC도 후방을 더 뜨겁게 두는 것이 정상이다; (2) 드룰·스트링 방지로 노즐만 5~20℃ 낮춘 세팅; (3) 화면 온도존 순서를 역으로 입력한 오타; (4) 실제 콜드노즐·프리즈오프 결함. 단 LCP·PET·PBT·PC·ABS 등은 노즐을 전방존 이상으로 두는 게 정상이며(특히 LCP는 콜드노즐 시 프리즈오프 위험) 이들 수지에서의 큰 낙차는 (3)·(4)를 더 의심하라. 결론: "저(低)멜트온도"로 성급히 단정하거나 배럴 승온을 권하기 전에, 해당 수지의 권장 온도 프로파일과 실기 실제 세팅을 대조해 확인하라. 실제 멜트온도는 노즐 입력값이 아니라 실린더 최고값(${zoneMax}℃ 부근)일 수 있다.`;
      }
      return '';
    })();

    // 0 입력값 가드 — 사출기 화면을 대기 중에 찍거나 OCR로 옮기면 실측 표시가 0으로 들어온다. 11/25 eval(pa6-metering)에서
    // screw_rpm 0을 설정 오류로 단정하고 "0→60-80rpm"을 1순위 조치로 냈다.
    const zeroValueGuard = (() => {
      const zeroFields: [string | undefined, string][] = [
        [s.screwRpm, isEn ? 'screw RPM' : '스크류 회전수'],
        [s.injPressure1, isEn ? 'injection pressure' : '사출압'],
        [s.injSpeed1, isEn ? 'injection speed' : '사출속도'],
      ];
      const zeros = zeroFields.filter(([v]) => v !== undefined && v.trim() !== '' && Number(v) === 0).map(([, n]) => n);
      if (!zeros.length) return '';
      return `[0 입력값 가이드]
- ⚠ ${zeros.join('·')} 값이 0이다. 실제 성형에서 0일 수 없는 값이므로, 사출기 화면을 대기(idle) 중에 찍었거나 실측 표시 칸을 옮긴 값일 가능성이 높다. 설정 오류로 단정하거나 "0→N으로 올려라"를 1순위 조치로 내지 마라. 실제 설정값 확인을 요청하는 확인 항목으로만 다루고, 원인 분석은 나머지 입력과 증상으로 하라.`;
    })();

    // 계량 불량(스크류 슬립) 가드 — 출처: PT "Get a Grip on Screw Slippage"(Solutia 나일론), DuPont Zytel 성형 가이드 p.16·21.
    // docs/kb-research/metering-screw-slip-20261126.md. 11/25 eval pa6-metering에서 계량 불량을 수분·RPM으로만 봤다.
    const meteringGuard = (() => {
      const t = defectDescription || '';
      const hit = /계량\s*(이|가|도)?\s*(안\s*(됨|되|돼)|불량|불안정|들쭉|편차|늦|오래|멈|정지)|계량\s*시간\s*(이|가)?\s*(길|늘|들쭉|불규칙)|스크류\s*(가\s*)?(슬립|미끄|헛돌|후퇴\s*(가\s*)?(안|불규칙|느))|screw\s*(slip|slippage|stall)|(won'?t|doesn'?t|does not|not)\s*(meter|recover)|(metering|recovery|plasticizing)\s*(?:(?:is|was|are)\s*)?(problem|issue|unstable|inconsistent|fail|erratic|time\s*(varies|unstable|too long))/i.test(t);
      if (!hit) return '';
      return `[계량 불량(스크류 슬립) 가이드]
- 계량 불량과 외관 불량이 함께 있으면 두 증상을 분리해 각각 원인을 세워라. 표면 광택·번쩍임 쪽은 금형온도부터 본다(금형온도 미입력이면 확인 요청). 계량 불량을 수분 하나로 몰지 마라.
- 스크류 슬립 원인 축(점검 순서):
  (1) 호퍼 스로트(피드부) 냉각 — 냉각수 순환 막힘·과열이면 펠릿이 입구에서 녹아 브리징 → 공급 불규칙.
  (2) 배압 — 과배압이면 스크류가 제자리에서 돌고 후퇴하지 못한다. 나일론(PA)은 저배압~무배압이 공급사 권장.
  (3) 후방(피드)존 온도 방향 — 너무 낮으면 배럴 벽 용융막이 안 생겨 이송이 안 되고, 너무 높으면 조기 용융·브리징으로 공급이 불규칙해진다. 작업자가 후방존을 올렸더니 악화됐다면 과열 쪽(후방존을 되돌리고 피드부 냉각 확인), 올려서 좋아졌다면 저온 쪽. 어느 존도 수지 융점 아래로 두지 마라.
  (4) 하드웨어 — 스크류·배럴 마모(간극 측정), 피드부가 너무 얕은 스크류(압축비), 체크링 불량(후퇴 시간 편차), 호퍼 막힘·형상(재생재 혼합 시).
  (5) 재료 — 흡습성 수지의 수분, 펠릿 크기 불균일·미분, 활제 과다, 마스터배치 캐리어 차이.
- 체류시간이 너무 짧으면(큰 계량량에 작은 실린더) 용융 부족으로도 슬립한다. 퍼지 실측 멜트온도가 설정보다 낮거나 마블링이 보이면 이 쪽.
- 후방존 온도만 계속 올리는 처방은 함정이다.`;
    })();

    // 표면 잔류물 텍스처 가드 — "닦으면 옅어진다" 단서면 표면 석출(plate-out)·가스 응축·이형제를 구조적 불량보다 우선
    const surfaceDepositGuard = (() => {
      const t = defectDescription || '';
      const wipes = /닦으?면|닦이|문지르|문질러|wipe|rub/i.test(t);
      const fades = /흐려|옅|연해|사라|지워|줄어|없어|연하게/i.test(t);
      const whitish = /백색|흰|뿌옇|뿌연|가루|분말|얼룩|백분/i.test(t);
      if (wipes && (fades || whitish)) {
        return `[표면 잔류물 텍스처 가이드]
- ⚠ "닦으면 옅어진다/지워진다" 단서가 있다. 이는 표면 부착물(금형 석출 plate-out·가스 응축물·이형제 전사)이다. 닦아도 안 지워지는 구조적 불량(웰드라인·플로우마크·은선 지속형·표면 요철)을 1순위에서 배제하라.
- 우선 검토: (1) 금형 석출/plate-out(수지 휘발분·첨가제가 금형 표면에 응축 누적 → 제품 전사. 고멜트온도·장체류·세정주기 부족), (2) 벤트 부족·막힘에 의한 가스 응축(게이트·충전말단 집중), (3) 이형제 과다 전사.
- 검증: 금형 해당 부위 표면을 닦아낸 뒤 N샷 후 재출현 여부 확인. 세정 직후 소멸→재누적이면 표면 석출 가능성이 높다(plate-out·벤트 가스 응축 모두 해당하므로 이 테스트로 둘을 가르지 말 것).
- 특정 캐비티만 + 핫러너 청소·밸브교환에도 지속이면, 원인은 핫러너 내부가 아니라 그 캐비티 표면·벤트일 가능성이 높다(그 캐비티 표면 세정·벤트 점검 우선).`;
      }
      return '';
    })();

    // 권장B: 닦임 감지 시 mold_deposit 가이드 병행 주입
    const depositGuide = surfaceDepositGuard
      ? formatDefectGuide('금형 석출', resinSpec, s, a, fillerEff)
      : '';

    const noImageGuard = safeImages.length === 0 ? (isEn ? `[No image — text-based estimation mode]
- No defect photo was provided. Skip the IMAGE QUALITY CHECK step.
- Never branch to No_Defect_Detected / Image_Unreadable (not applicable — there is no image).
- Use the defect type selected by the user (${candidateMode ? typeLineEn : (defectType || 'not selected')}) as defect_type,
  and estimate causes and adjustments normally from the process conditions and resin characteristics (at least 1 cause/recommendation).
- Exception: only when the defect type is also unselected and there are almost no settings, leaving no basis to estimate:
  defect_type.en='Insufficient_Input', severity='low',
  summary='More information is needed. Please select a defect type or enter injection conditions.',
  causes=[], recommendations=[].
  ※ Never write any wording about images/retaking photos/pictures.

` : `[이미지 없음 — 텍스트 기반 추정 모드]
- 불량 사진이 제공되지 않았다. IMAGE QUALITY CHECK 단계를 건너뛰어라.
- No_Defect_Detected / Image_Unreadable 로 절대 분기하지 마라 (이미지가 없으므로 해당 없음).
- 사용자가 선택한 불량 유형(${candidateMode ? typeLineKo : (defectType || '미선택')})을 defect_type으로 사용하고,
  공정 조건·수지 특성으로 원인과 조정안을 정상적으로 추정하라 (causes/recommendations 최소 1개).
- 예외: 불량 유형도 미선택이고 세팅값도 거의 없어 추정 근거가 전혀 없을 때만:
  defect_type.en='Insufficient_Input', severity='low',
  summary='추가 정보가 필요합니다. 불량 유형을 선택하거나 사출 조건을 입력해 주세요.',
  causes=[], recommendations=[].
  ※ 이미지/재촬영/사진 관련 문구 절대 쓰지 마라.

`) : '';

    const diagnosisText = (isEn ? `
${noImageGuard}Please systematically analyze the following injection molding defect information using the Scientific Molding methodology.

## Defect Information
- Defect type: ${typeLineEn}
- Defect description: ${defectDescription || 'None'}${triedEn}

## Resin Information
- Resin type: ${optEn(resinInfo?.resinType) || 'Not entered'}
- Filler: ${optEn(fillerEff) || 'None'}${resinInfo?.fillerContent ? ` ${resinInfo.fillerContent}%` : ''}
- Flame retardant grade: ${optEn(resinInfo?.flameRetardant) || 'None'}${resinInfo?.flameRetardantThickness ? ` @ ${resinInfo.flameRetardantThickness}mm certified thickness` : ''}
- Resin detail: ${resinInfo?.resinDetail || 'None'}
- Resin grade: ${resinInfo?.resinGrade || 'None'}

## Basic Injection Machine Settings
- Injection temperature: Nozzle ${s.nozzleTemp || '-'}℃, Z1 ${s.zone1Temp || '-'}℃, Z2 ${s.zone2Temp || '-'}℃, Z3 ${s.zone3Temp || '-'}℃, Z4 ${s.zone4Temp || '-'}℃
- Mold temperature: Fixed side ${s.moldTempFixed || '-'}℃, Moving side ${s.moldTempMoving || '-'}℃
- Injection pressure: 1st ${pShow('injPressure1')}, Holding ${pShow('holdPressure')}
- Injection speed: 1st ${s.injSpeed1 || '-'}%, 2nd ${s.injSpeed2 || '-'}%
- Holding time: ${s.holdTime || '-'}sec, Cooling time: ${s.coolTime || '-'}sec, Injection time: ${s.injTime || '-'}sec
- Metering: ${s.metering || '-'}mm, Cushion (set): ${s.cushion || '-'}mm
- Back pressure: ${pShow('backPressure')}, Screw RPM: ${s.screwRpm || '-'}rpm, Clamp force: ${s.clampForce || '-'}ton
- (Pressure input unit: ${pressureUnit || 'MPa'}, converted internally to MPa. Write recommended pressures in ${pressureUnit || 'MPa'}.)${isF ? '\n- (Temperature input unit: °F, converted above to °C. Write every recommended temperature as °C with °F in parentheses, e.g. "300°C (572°F)".)' : ''}${hydraulicSuspect ? `\n- ⚠ Injection pressure ${s.injPressure1} MPa is too low for plastic pressure. The screen value is very likely HYDRAULIC pressure (plastic ≈ hydraulic × 8-15). Say this in the result and judge relative values (hold/injection ratio) instead; a low ratio alone is not a reason to raise hold pressure.` : ''}

${(a.vpTransferPos || a.vpTransferPressure || a.preInjectDecompDist || a.postMeterDecompDist) ? `## V/P Transfer & Decompression (Suck-back)
- V/P transfer position: ${a.vpTransferPos || '-'}mm, V/P transfer pressure: ${a.vpTransferPressure || '-'} MPa
- Pre-injection decompression distance: ${a.preInjectDecompDist || '-'}mm, speed: ${a.preInjectDecompSpeed || '-'}mm/s
- Post-metering decompression distance: ${a.postMeterDecompDist || '-'}mm
` : ''}
${(a.actualFillTime || a.actualPeakPressure || a.actualCushion || a.actualCycleTime || a.actualPartWeight) ? `## Measured Values (Monitor Readings)
- Actual fill time: ${a.actualFillTime || '-'}sec
- Actual peak injection pressure: ${a.actualPeakPressure || '-'} MPa
- Actual cushion: ${a.actualCushion || '-'}mm
- Actual cycle time: ${a.actualCycleTime || '-'}sec
- Actual part weight: ${a.actualPartWeight || '-'}g
` : ''}
${(a.dryTemp || a.dryTime || a.dryerType !== '없음') ? `## Drying Conditions
- Drying temperature: ${a.dryTemp || '-'}℃, Drying time: ${a.dryTime || '-'}hr
- Dryer type: ${optEn(a.dryerType) || '-'}
- Measured moisture content: ${a.moistureContent || 'Not measured'}%
` : ''}
${(moldInfo?.runnerType === '핫' && (a.hrManifoldTemp || a.hrNozzle1Temp)) ? `## Hot Runner Settings
- Manifold: ${a.hrManifoldTemp || '-'}℃
- Nozzle 1: ${a.hrNozzle1Temp || '-'}℃, Nozzle 2: ${a.hrNozzle2Temp || '-'}℃, Nozzle 3: ${a.hrNozzle3Temp || '-'}℃, Nozzle 4: ${a.hrNozzle4Temp || '-'}℃
- Valve gate: ${optEn(a.valveGate) || 'None'}
` : ''}
${(a.regrindRatio || a.colorType !== '없음') ? `## Regrind & Color
- Regrind mix ratio: ${a.regrindRatio || '0'}%
- Color type: ${optEn(a.colorType) || 'None'}${a.mbRatio ? `, mix ratio: ${a.mbRatio}%` : ''}
` : ''}
${(a.machineModel || a.screwDiameter || a.maxClampForce || a.maxInjPressure) ? `## Injection Machine Spec
- Model: ${a.machineModel || '-'}
- Screw diameter: ${a.screwDiameter || '-'}mm
- Max clamp force: ${a.maxClampForce || '-'}ton, Max injection pressure: ${a.maxInjPressure || '-'} MPa
` : ''}
${(moldInfo?.moldType || moldInfo?.gateType || moldInfo?.cavities || moldInfo?.runnerType) ? `## Mold Information
- Mold type: ${optEn(moldInfo?.moldType) || '-'} (2-plate/3-plate/hot runner)
- Gate type: ${optEn(moldInfo?.gateType) || '-'}
- Cavity count: ${moldInfo?.cavities || '-'}
- Runner type: ${optEn(moldInfo?.runnerType) || '-'}
` : ''}
${(productInfo?.weight || productInfo?.wallThicknessMin || productInfo?.wallThicknessMax || productInfo?.notes) ? `## Product Information
- Product weight: ${productInfo?.weight || '-'}g
- Wall thickness: ${productInfo?.wallThicknessMin || '-'}~${productInfo?.wallThicknessMax || '-'}mm
- Notes: ${productInfo?.notes || 'None'}
` : ''}
${defectGuide ? `${defectGuide}\n\n` : ''}${moldMachineGuard ? `${moldMachineGuard}\n\n` : ''}${defectTempGuard ? `${defectTempGuard}\n\n` : ''}${tempOrderGuard ? `${tempOrderGuard}\n\n` : ''}${zeroValueGuard ? `${zeroValueGuard}\n\n` : ''}${meteringGuard ? `${meteringGuard}\n\n` : ''}${surfaceDepositGuard ? `${surfaceDepositGuard}\n\n` : ''}${depositGuide ? `${depositGuide}\n\n` : ''}${kbCompare ? `${kbCompare}\n\n` : ''}${mechanismText ? `${mechanismText}\n\n` : ''}

${isFollowUp && previousDiagnosis ? `
## Follow-up Estimate Information (Round ${round} Follow-up)
### Previous Estimated Causes
${(previousDiagnosis.causes ?? []).map(c => `- ${c.description} (${c.probability}%)`).join('\n')}

### Previous AI Recommendations
${(previousDiagnosis.recommendations ?? []).map(r => `- ${r.parameter}: ${r.current} → ${r.recommended}`).join('\n')}

### Actions Taken and Results
${(actionsTaken || []).filter(a => a.done).map(a => `- ✓ ${a.recommendation}: ${a.result || 'Result not recorded'}`).join('\n') || 'None'}

### Actions Not Yet Taken
${(actionsTaken || []).filter(a => !a.done).map(a => `- ✗ ${a.recommendation}`).join('\n') || 'None'}

### Observed Changes After Actions
${changeDescription || 'None'}
${followUpDiff ? `\n${followUpDiff}\n` : ''}` : ''}
Respond only in JSON format. Return pure JSON without markdown code blocks.
CRITICAL: Your entire response must be ONLY the JSON object. No text before or after. No markdown. No explanation. Start with { and end with }. All string values must be on a single line — no line breaks inside string values.
    ` : `
${noImageGuard}다음 사출 불량 정보를 Scientific Molding 방법론으로 체계적으로 분석해주세요.

## 불량 정보
- 불량 유형: ${typeLineKo}
- 불량 설명: ${defectDescription || '없음'}${triedKo}

## 수지 정보
- 수지 종류: ${resinInfo?.resinType || '미입력'}
- 강화재: ${fillerEff || '없음'}${resinInfo?.fillerContent ? ` ${resinInfo.fillerContent}%` : ''}
- 난연 등급: ${resinInfo?.flameRetardant || '없음'}${resinInfo?.flameRetardantThickness ? ` @ ${resinInfo.flameRetardantThickness}mm 인증 두께` : ''}
- 수지 상세: ${resinInfo?.resinDetail || '없음'}
- 수지 Grade: ${resinInfo?.resinGrade || '없음'}

## 사출기 기본 세팅값
- 사출 온도: 노즐 ${s.nozzleTemp || '-'}℃, Z1 ${s.zone1Temp || '-'}℃, Z2 ${s.zone2Temp || '-'}℃, Z3 ${s.zone3Temp || '-'}℃, Z4 ${s.zone4Temp || '-'}℃
- 금형 온도: 고정측 ${s.moldTempFixed || '-'}℃, 가동측 ${s.moldTempMoving || '-'}℃
- 사출 압력: 1차 ${pShow('injPressure1')}, 보압 ${pShow('holdPressure')}
- 사출 속도: 1차 ${s.injSpeed1 || '-'}%, 2차 ${s.injSpeed2 || '-'}%
- 보압 시간: ${s.holdTime || '-'}sec, 냉각 시간: ${s.coolTime || '-'}sec, 사출 시간: ${s.injTime || '-'}sec
- 계량: ${s.metering || '-'}mm, 쿠션(설정): ${s.cushion || '-'}mm
- 배압: ${pShow('backPressure')}, 스크류 회전수: ${s.screwRpm || '-'}rpm, 형체력: ${s.clampForce || '-'}ton
- (압력 입력 단위: ${pressureUnit || 'MPa'}, 내부 MPa 환산 적용. 권장 압력은 ${pressureUnit || 'MPa'} 단위로 적어라.)${isF ? '\n- (온도 입력 단위: °F, 위 값은 °C로 환산함. 권장 온도는 모두 °C 뒤 괄호에 °F를 함께 적어라. 예: "300°C (572°F)")' : ''}${hydraulicSuspect ? `\n- ⚠ 사출압 ${s.injPressure1} MPa는 수지압으로 보기에 너무 낮다. 화면 값은 유압일 가능성이 높다(수지압 ≈ 유압 × 8~15). 결과에 이 점을 적고 보압/사출압 비율 같은 상대값으로 판단하라. 비율이 낮다는 것만으로 보압 상향을 권하지 마라.` : ''}

${(a.vpTransferPos || a.vpTransferPressure || a.preInjectDecompDist || a.postMeterDecompDist) ? `## V/P 전환 & 감압(석백)
- V/P 전환 위치: ${a.vpTransferPos || '-'}mm, V/P 전환 압력: ${a.vpTransferPressure || '-'} MPa
- 사출 전 감압 거리: ${a.preInjectDecompDist || '-'}mm, 속도: ${a.preInjectDecompSpeed || '-'}mm/s
- 계량 후 감압 거리: ${a.postMeterDecompDist || '-'}mm
` : ''}
${(a.actualFillTime || a.actualPeakPressure || a.actualCushion || a.actualCycleTime || a.actualPartWeight) ? `## 실측값 (모니터 측정값)
- 실제 충전 시간: ${a.actualFillTime || '-'}sec
- 실제 최대 사출압력(피크): ${a.actualPeakPressure || '-'} MPa
- 실제 쿠션량: ${a.actualCushion || '-'}mm
- 실제 사이클 타임: ${a.actualCycleTime || '-'}sec
- 제품 실측 중량: ${a.actualPartWeight || '-'}g
` : ''}
${(a.dryTemp || a.dryTime || a.dryerType !== '없음') ? `## 건조 조건
- 건조 온도: ${a.dryTemp || '-'}℃, 건조 시간: ${a.dryTime || '-'}hr
- 건조기 타입: ${a.dryerType || '-'}
- 수분율 측정값: ${a.moistureContent || '미측정'}%
` : ''}
${(moldInfo?.runnerType === '핫' && (a.hrManifoldTemp || a.hrNozzle1Temp)) ? `## 핫러너 설정
- 매니폴드: ${a.hrManifoldTemp || '-'}℃
- 노즐 1: ${a.hrNozzle1Temp || '-'}℃, 노즐 2: ${a.hrNozzle2Temp || '-'}℃, 노즐 3: ${a.hrNozzle3Temp || '-'}℃, 노즐 4: ${a.hrNozzle4Temp || '-'}℃
- 밸브게이트: ${a.valveGate || '없음'}
` : ''}
${(a.regrindRatio || a.colorType !== '없음') ? `## 재생재 & 컬러
- 재생재 혼합 비율: ${a.regrindRatio || '0'}%
- 컬러 타입: ${a.colorType || '없음'}${a.mbRatio ? `, 투입 비율: ${a.mbRatio}%` : ''}
` : ''}
${(a.machineModel || a.screwDiameter || a.maxClampForce || a.maxInjPressure) ? `## 사출기 스펙
- 기종: ${a.machineModel || '-'}
- 스크류경: ${a.screwDiameter || '-'}mm
- 최대 형체력: ${a.maxClampForce || '-'}ton, 최대 사출압: ${a.maxInjPressure || '-'} MPa
` : ''}
${(moldInfo?.moldType || moldInfo?.gateType || moldInfo?.cavities || moldInfo?.runnerType) ? `## 금형 정보
- 금형 타입: ${moldInfo?.moldType || '-'} (2판/3판/핫러너)
- 게이트 타입: ${moldInfo?.gateType || '-'}
- 캐비티 수: ${moldInfo?.cavities || '-'}개
- 러너 타입: ${moldInfo?.runnerType || '-'}
` : ''}
${(productInfo?.weight || productInfo?.wallThicknessMin || productInfo?.wallThicknessMax || productInfo?.notes) ? `## 제품 정보
- 제품 중량: ${productInfo?.weight || '-'}g
- 벽 두께: ${productInfo?.wallThicknessMin || '-'}~${productInfo?.wallThicknessMax || '-'}mm
- 특이사항: ${productInfo?.notes || '없음'}
` : ''}
${defectGuide ? `${defectGuide}\n\n` : ''}${moldMachineGuard ? `${moldMachineGuard}\n\n` : ''}${defectTempGuard ? `${defectTempGuard}\n\n` : ''}${tempOrderGuard ? `${tempOrderGuard}\n\n` : ''}${zeroValueGuard ? `${zeroValueGuard}\n\n` : ''}${meteringGuard ? `${meteringGuard}\n\n` : ''}${surfaceDepositGuard ? `${surfaceDepositGuard}\n\n` : ''}${depositGuide ? `${depositGuide}\n\n` : ''}${kbCompare ? `${kbCompare}\n\n` : ''}${mechanismText ? `${mechanismText}\n\n` : ''}

${isFollowUp && previousDiagnosis ? `
## 후속 추정 정보 (${round}차 Follow-up)
### 이전 추정 원인
${(previousDiagnosis.causes ?? []).map(c => `- ${c.description} (${c.probability}%)`).join('\n')}

### 이전 AI 추천사항
${(previousDiagnosis.recommendations ?? []).map(r => `- ${r.parameter}: ${r.current} → ${r.recommended}`).join('\n')}

### 실행한 조치와 결과
${(actionsTaken || []).filter(a => a.done).map(a => `- ✓ ${a.recommendation}: ${a.result || '결과 미기재'}`).join('\n') || '없음'}

### 아직 미실행 조치
${(actionsTaken || []).filter(a => !a.done).map(a => `- ✗ ${a.recommendation}`).join('\n') || '없음'}

### 조치 후 변화 관찰
${changeDescription || '없음'}
${followUpDiff ? `\n${followUpDiff}\n` : ''}` : ''}
JSON 형식으로만 응답하세요. 마크다운 코드 블록 없이 순수 JSON만 반환하세요.
CRITICAL: Your entire response must be ONLY the JSON object. No text before or after. No markdown. No explanation. Start with { and end with }. All string values must be on a single line — no line breaks inside string values.
    `).trim();

    userContent.push({ type: 'text', text: diagnosisText });

    // TODO: rate-limit 구현 (과금/크레딧 보호)
    const apiKey = getApiKey();
    if (!apiKey) {
      return NextResponse.json({ error: '서버 환경변수 ANTHROPIC_API_KEY 미설정' }, { status: 500 });
    }
    const client = new Anthropic({ apiKey });

    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: maxTokens,
      system: buildSystemBlocks(resinInfo?.resinType || '', tier, round, outputLocale),
      messages: [{ role: 'user', content: userContent }],
    });

    const rawText = response.content[0].type === 'text' ? response.content[0].text : '';

    let result;
    let parseFallback = false;       // 3차 폴백(구조화 실패) = 부분성공 → 환불 대상
    try {
      // 1차: JSON 문자열 내부 줄바꿈 제거 후 파싱
      const sanitized = sanitizeJsonNewlines(rawText);
      result = JSON.parse(sanitized);
    } catch {
      try {
        // 2차: { } 블록 추출 후 sanitize 재시도
        const match = rawText.match(/\{[\s\S]*\}/);
        if (!match) throw new Error('No JSON');
        result = JSON.parse(sanitizeJsonNewlines(match[0]));
      } catch {
       try {
        // 2.5차: 형식 오류만 복구(여분의 '}'로 루트가 일찍 닫히는 경우, 값이 다음 키를 삼킨 경우가 실측됨)
        const block = rawText.match(/\{[\s\S]*\}/)?.[0] ?? rawText;
        result = JSON.parse(repairJsonBrackets(repairMergedKey(sanitizeJsonNewlines(block))));
        if (!Array.isArray(result?.causes)) throw new Error('repaired JSON lacks causes');
       } catch {
        parseFallback = true;        // 3차 폴백 진입
        // 3차: 핵심 필드만 regex로 추출, raw_response fallback
        const getText = (key: string) => {
          const m = rawText.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`, 'i'));
          return m ? m[1] : '';
        };
        result = {
          defect_type: { ko: getText('ko') || (isEn ? 'Analysis Complete' : '분석 완료'), en: getText('en') || 'Analysis Complete' },
          defect_phase: getText('defect_phase') || 'unknown',
          severity: getText('severity') || 'medium',
          summary: getText('summary') || (isEn ? 'Check the analysis results.' : '분석 결과를 확인하세요'),
          raw_response: rawText,
          causes: [],
          recommendations: [],
          checklist: { before_changes: [], after_changes: [], escalation: [] },
        };
       }
      }
    }

    if (!parseFallback) result = softenDeep(result) as typeof result;
    // 심각도 하한(STEP 11 규칙을 코드로 강제): 탄화·크랙·취성은 high. 프롬프트 규칙만으로는
    // medium으로 낮춰 내는 경우가 반복됐다(coverage eval 5건). 다른 유형은 손대지 않는다.
    if (!parseFallback && /burn|diesel|crack|brittle/i.test(String(result?.defect_type?.en ?? '')) && result?.severity !== 'high') {
      result.severity = 'high';
    }

    const u = response.usage;
    result._debug = {
      model: response.model,
      input_tokens: u.input_tokens,
      output_tokens: u.output_tokens,
      cache_read: (u as unknown as Record<string, number>).cache_read_input_tokens ?? 0,
      ...(pickedInfo ? { candidates: pickedInfo.ids, candidate_confidence: pickedInfo.confidence, candidate_used: candidateMode || !!altId } : {}),
    };
    // 진단 레코드 KB·프롬프트 버전 추적용 — 헤더가 아니라 body(diagnosis-record-kb-version-v1).
    // 헤더로 보내면 Access-Control-Expose-Headers 등록 누락 시 앱(cross-origin)에서만 조용히 null이 된다.
    result.kbVersion = KB_VERSION;
    result.promptVersion = PROMPT_VERSION;

    // 부분성공(파싱 폴백)이면 크레딧 환불(멱등). throw 아니라 200 경로라 여기서 처리.
    // 판독 불가·불량 미검출·정보 부족도 원인·권장이 비어 있는 "결과 없음"이라 같은 기준으로 환불한다
    // (estimate-reliability-audit: 기존엔 차감만 되고 환불이 없었다). refund_session RPC 자체는 무변경.
    const NO_RESULT_TYPES = ['Image_Unreadable', 'No_Defect_Detected', 'Insufficient_Input'];
    const noResult = NO_RESULT_TYPES.includes(String(result?.defect_type?.en ?? ''));
    let finalBalance = creditBalance;
    if ((parseFallback || noResult) && refundCtx) {
      try {
        const { data: rfRaw } = await supabaseAdmin.rpc('refund_session', {
          p_session_id: refundCtx.sessionId,
          p_user_id: refundCtx.userId,
        });
        const rf = rfRaw as { ok?: boolean; credit_balance?: number };
        finalBalance = rf?.ok && typeof rf.credit_balance === 'number' ? rf.credit_balance : creditBalance + 1;
      } catch {
        finalBalance = creditBalance + 1;
      }
    }

    // 서버측 결과 저장(call-interruption-data-loss-fix-v1 Part A) — 요청 처리 중 클라가
    // 죽어도(전화 수신·프로세스 킬 등) 결과가 이력에 남고 크레딧이 헛소모되지 않게, 정상 성공
    // 경로(파싱 폴백 아님)에서만 응답 반환 직전에 선제 저장한다. client_id는 클라가 요청 전에
    // 미리 발급해 보낸 id(app/diagnose/page.tsx clientId)와 동일 값 — 클라가 정상 수신 후 저장하는
    // record.id도 같은 값을 쓰므로 onConflict(user_id, client_id)로 자연 병합되어 중복이 생기지 않는다.
    // 실패는 삼켜서 진단 응답 자체엔 영향 없게 한다(저장 실패가 진단 실패로 번지면 안 됨).
    if (!parseFallback && userId && typeof body.client_id === 'string' && UUID_RE.test(body.client_id)) {
      try {
        // ⚠ lib/history-sync.ts의 recordToRow와 동일 스키마 유지 — 컬럼을 늘리거나 이름을
        // 바꾸면 두 곳(클라 upsert·서버 upsert)을 함께 고칠 것. 드리프트 시 병합 시 필드 유실.
        const sessionIdForRow = UUID_RE.test(sessionId) ? sessionId : null;
        const row = {
          user_id: userId,
          client_id: body.client_id,
          session_id: sessionIdForRow,
          round,
          defect_type: result.defect_type ?? null,
          severity: result.severity ?? null,
          summary: result.summary ?? null,
          causes: result.causes ?? null,
          recommendations: result.recommendations ?? null,
          before_resin: resinInfo?.resinType ?? null,
          before_settings: settings ?? null,
          after_settings: null,
          // 클라 썸네일(400px)과 동일 자산은 아니지만(서버는 AI 입력용 1024px 다운스케일본만 보유),
          // 크래시 세이프넷 목적상 사진 있는 편이 없는 것보다 낫다. 클라가 정상 수신하면 자기
          // 썸네일로 다시 upsert해 곧 대체된다.
          before_photo: safeImages[0]?.data ?? null,
          after_photo: null,
          before_input: {
            defectType: defectType ?? null,
            defectDescription: defectDescription ?? null,
            resinInfo: resinInfo ?? null,
            settings: settings ?? null,
            advSettings: advSettings ?? null,
            pressureUnit: pressureUnit ?? null,
            moldInfo: moldInfo ?? null,
            productInfo: productInfo ?? null,
            locale: locale ?? null,
          },
          kb_version: result.kbVersion ?? null,
          prompt_version: result.promptVersion ?? null,
          resolved: null,
          resolved_at: null,
          resolved_memo: null,
          created_at: new Date().toISOString(),
        };
        await supabaseAdmin.from('diagnosis_records').upsert(row, { onConflict: 'user_id,client_id' });
      } catch (e) {
        reportError('diagnose.saveRecord', e);
      }
      // 플랫폼은 위 row와 따로 적는다. 컬럼(0016 마이그레이션)이 아직 없으면 이 갱신만 실패하고
      // 기록 저장은 그대로 된다. 클라 upsert는 이 컬럼을 보내지 않으므로 덮어쓰지 않는다.
      try {
        const { error: platErr } = await supabaseAdmin.from('diagnosis_records')
          .update({ client_platform: clientPlatform(request) })
          .eq('user_id', userId).eq('client_id', body.client_id);
        if (platErr) console.warn('[diagnose.platform]', platErr.message);
      } catch (e) {
        console.warn('[diagnose.platform]', e);
      }
    }

    // 성공 = 헤더로 세션·잔액 전달. 실패(401·402·500)는 body의 code로 분기(헤더 안 씀).
    const ru = response.usage as unknown as Record<string, number>;
    return NextResponse.json(result, {
      headers: {
        'X-Diagnosis-Tier': tier,
        'X-Diagnosis-Round': String(round),
        'X-Session-Id': sessionId,
        'X-Credit-Balance': String(finalBalance),
        'X-Usage-In': String(ru.input_tokens ?? 0),
        'X-Usage-Out': String(ru.output_tokens ?? 0),
        'X-Usage-CacheRead': String(ru.cache_read_input_tokens ?? 0),
        'X-Usage-CacheWrite': String(ru.cache_creation_input_tokens ?? 0),
        'X-Usage-Model': response.model,
      },
    });
  } catch (error) {
    reportError('diagnose', error);
    if (refundCtx) {
      try {
        await supabaseAdmin.rpc('refund_session', {
          p_session_id: refundCtx.sessionId,
          p_user_id: refundCtx.userId,
        });
      } catch { /* 환불 실패는 무시(로그만) */ }
    }
    return NextResponse.json(
      { error: msg('분석 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.', 'Something went wrong during the estimate. Your credit was returned if one was used. Please try again shortly.') },  // 일반화(상세는 위 console.error)
      { status: 500 }
    );
  }
}
