// 路线图册的本地数据层与领域状态机。
//
// 访问测量仍使用既有键 bundle-audit-desk:route-visits（记录结构保持兼容）；
// 并排对照、补测领取、实见回执、可比确认、采用/替换、复跑领取与关联新比较
// 统一保存在 bundle-audit-desk:atlas-ledger-v1。
//
// 所有动作都是“读最新台账 -> 改 -> 同步落盘 -> 通知界面”，
// 多个标签页共享同一份 localStorage，并通过 storage 事件互相刷新。

import { SEGMENTS, findSegment } from './desk-segments/registry.js';

export const VISITS_KEY = 'bundle-audit-desk:route-visits';
export const LEDGER_KEY = 'bundle-audit-desk:atlas-ledger-v1';
export const OPERATOR_KEY = 'bundle-audit-desk:operator';
export const TAB_KEY = 'bundle-audit-desk:desk-tab-id';

export const DEFAULT_CONDITION = '常规观察';

export const PHRASES = {
  notViewed: '当时没有看图',
  cachedView: '有看图但没重新传输',
  supplementResult: '本次补测有结果',
  orderSame: '本次复跑查看顺序与原记录一致',
  orderDifferent: '本次复跑查看顺序与原记录不同',
};

// ---------- 基础工具 ----------

export function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function todayCodePart() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}${m}${day}`;
}

export function nowIso() {
  return new Date().toISOString();
}

function safeParse(text, fallback) {
  try {
    const value = JSON.parse(text);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

// ---------- 事件 ----------

const listeners = new Set();

export function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(kind) {
  for (const listener of [...listeners]) {
    try {
      listener(kind);
    } catch (error) {
      console.error('[desk-atlas] 刷新失败', error);
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === LEDGER_KEY || event.key === VISITS_KEY || event.key === OPERATOR_KEY) {
      emit(`storage:${event.key}`);
    }
  });
}

// ---------- 值班人与标签 ----------

export function getOperator() {
  try {
    return (localStorage.getItem(OPERATOR_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function operatorName() {
  return getOperator() || '值班人';
}

export function setOperator(name) {
  const value = String(name ?? '').trim().slice(0, 24);
  try {
    if (value) localStorage.setItem(OPERATOR_KEY, value);
    else localStorage.removeItem(OPERATOR_KEY);
  } catch {
    /* 隐私模式等场景下退化为内存默认值 */
  }
  emit('operator');
  return operatorName();
}

export function getTabId() {
  try {
    let id = sessionStorage.getItem(TAB_KEY);
    if (!id) {
      id = `tab-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(TAB_KEY, id);
    }
    return id;
  } catch {
    return `tab-${Math.random().toString(36).slice(2, 8)}`;
  }
}

export function tabShort(tabId) {
  return String(tabId ?? getTabId()).replace(/^tab-/, '').slice(0, 4);
}

// ---------- 访问测量记录（既有数据） ----------

export function loadVisits() {
  const value = safeParse(localStorage.getItem(VISITS_KEY) ?? '[]', []);
  return Array.isArray(value) ? value : [];
}

export function getVisit(visitId) {
  return loadVisits().find(record => record.id === visitId) ?? null;
}

/** 新增一条访问测量（最新在前，与既有 desk-measurements 的落盘顺序一致）。 */
export function appendVisit(record) {
  const records = loadVisits();
  const next = [record, ...records.filter(item => item.id !== record.id)];
  localStorage.setItem(VISITS_KEY, JSON.stringify(next));
  emit('visits');
  return record;
}

// ---------- 单条访问的看图事实派生 ----------

function segmentResourceMatches(path, segment) {
  try {
    return segment.assetPattern.test(new URL(path, 'http://localhost').pathname);
  } catch {
    return segment.assetPattern.test(String(path));
  }
}

/**
 * 从一次访问的 views / resources 派生各路段高程图的观察状态。
 * 返回 { [segmentName]: { viewed, state, bytes, entryCount, chartUrl } }
 * state: 'not-viewed' | 'cached' | 'transferred'
 */
export function describeVisit(record) {
  const result = {};
  const views = Array.isArray(record?.views) ? record.views : [];
  const resources = Array.isArray(record?.resources) ? record.resources : [];

  for (const segment of SEGMENTS) {
    const viewed = views.some(view => view?.section === segment.name && view?.view === '高程详图');
    const chartResources = resources.filter(
      resource => resource?.kind === 'img' && segmentResourceMatches(resource.path, segment),
    );
    const bytes = chartResources.reduce((sum, resource) => sum + (Number(resource.bytes) || 0), 0);
    const chartEvent = Array.isArray(record?.chartEvents)
      ? record.chartEvents.find(event => event?.section === segment.name)
      : null;
    let state = 'not-viewed';
    if (viewed) {
      // 真实 PNG 主体约 12KB；缓存再验证响应只有几百字节，缓存命中则没有新条目/0 字节。
      state = bytes > 1000 ? 'transferred' : 'cached';
    }
    result[segment.name] = {
      segmentId: segment.id,
      viewed,
      state,
      bytes,
      entryCount: chartResources.length,
      chartUrl: chartEvent?.chartUrl ?? null,
      condition: record?.condition ?? DEFAULT_CONDITION,
    };
  }
  return result;
}

export function chartStateLabel(fact) {
  if (!fact?.viewed) return PHRASES.notViewed;
  if (fact.state === 'transferred') return `已实际看图并重新传输（${fact.bytes} 字节）`;
  return `${PHRASES.cachedView}（${fact.bytes} 字节）`;
}

export function visitOrderText(record) {
  const views = Array.isArray(record?.views) ? record.views : [];
  return views.map(view => `${view.section} ${view.view}`).join('、') || '没有成功打开的内容';
}

export function formatTime(isoOrMs) {
  const date = isoOrMs ? new Date(isoOrMs) : new Date();
  if (Number.isNaN(date.getTime())) return String(isoOrMs ?? '');
  const pad = n => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// ---------- 台账 ----------

function emptyLedger() {
  return { version: 1, comparisons: [], claims: [], counters: { comparison: 0, claim: 0, submission: 0, rerun: 0 } };
}

export function loadLedger() {
  const stored = safeParse(localStorage.getItem(LEDGER_KEY) ?? 'null', null);
  if (!stored || typeof stored !== 'object') return emptyLedger();
  return {
    version: 1,
    comparisons: Array.isArray(stored.comparisons) ? stored.comparisons : [],
    claims: Array.isArray(stored.claims) ? stored.claims : [],
    counters: { ...emptyLedger().counters, ...(stored.counters ?? {}) },
  };
}

function persist(ledger) {
  localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger));
  emit('ledger');
}

function mutateLedger(action) {
  const ledger = loadLedger();
  const result = action(ledger);
  persist(ledger);
  return result;
}

function nextCode(ledger, kind, prefix) {
  ledger.counters[kind] = (ledger.counters[kind] ?? 0) + 1;
  const seq = String(ledger.counters[kind]).padStart(4, '0');
  if (kind === 'claim') return `${prefix}-${todayCodePart()}-${seq}`;
  return `${prefix}-${seq}`;
}

function trace(entry, actor, action, detail) {
  entry.trace = entry.trace ?? [];
  entry.trace.push({ at: nowIso(), actor: actor || operatorName(), action, detail: detail ?? '' });
}

function findComparison(ledger, comparisonId) {
  return ledger.comparisons.find(item => item.id === comparisonId || item.code === comparisonId) ?? null;
}

function findClaim(ledger, claimIdOrCode) {
  return ledger.claims.find(item => item.id === claimIdOrCode || item.code === claimIdOrCode) ?? null;
}

function findSubmission(ledger, submissionId) {
  for (const claim of ledger.claims) {
    const submission = claim.submissions.find(item => item.id === submissionId);
    if (submission) return { claim, submission };
  }
  return null;
}

// ---------- 对照比较 ----------

/**
 * 用两份已保存访问建立并排对照。
 * segment 决定核对哪一张高程图；缺图侧由两份观察的看图事实自动判定。
 */
export function createComparison({ leftVisitId, rightVisitId, segment = '北坡', condition = DEFAULT_CONDITION, actor } = {}) {
  return mutateLedger(ledger => {
    const left = loadVisits().find(record => record.id === leftVisitId);
    const right = loadVisits().find(record => record.id === rightVisitId);
    if (!left || !right) throw new Error('请选择两份都已保存的访问记录');
    if (left.id === right.id) throw new Error('并排复核需要两份不同的测量记录');
    const segmentMeta = findSegment(segment);
    if (!segmentMeta) throw new Error(`未知路段：${segment}`);

    const leftFacts = describeVisit(left)[segment];
    const rightFacts = describeVisit(right)[segment];
    let missingSide = null;
    if (!leftFacts.viewed && rightFacts.viewed) missingSide = 'left';
    else if (leftFacts.viewed && !rightFacts.viewed) missingSide = 'right';
    else if (!leftFacts.viewed && !rightFacts.viewed) missingSide = 'both';

    const code = nextCode(ledger, 'comparison', `CMP-${segmentMeta.id.toUpperCase()}`);
    const comparison = {
      id: uid('cmp'),
      code,
      segment: segmentMeta.name,
      segmentId: segmentMeta.id,
      title: `${segmentMeta.name}高程图两份原观察并排对照`,
      condition: condition || DEFAULT_CONDITION,
      leftVisitId: left.id,
      rightVisitId: right.id,
      missingSide,
      status: missingSide && missingSide !== null ? '缺图待补' : '观察完整',
      confirmationHistory: [],
      confirmationId: null,
      adoption: null,
      adoptionHistory: [],
      reruns: [],
      linkedFromComparisonId: null,
      linkedComparisonIds: [],
      sourceSubmissionId: null,
      createdAt: nowIso(),
      createdBy: actor || operatorName(),
      trace: [],
    };
    trace(comparison, actor, '建立并排对照',
      `左：${visitOrderText(left)}（${chartStateLabel(leftFacts)}）；右：${visitOrderText(right)}（${chartStateLabel(rightFacts)}）`
      + (missingSide ? `；缺图侧：${missingSide === 'left' ? '第一份' : missingSide === 'right' ? '第二份' : '两侧'}` : '；两侧都有图观察'));
    ledger.comparisons.unshift(comparison);
    return comparison;
  });
}

export function getComparison(comparisonId) {
  return loadLedger().comparisons.find(item => item.id === comparisonId || item.code === comparisonId) ?? null;
}

// ---------- 补测领取 ----------

/**
 * 从一个缺图比较领取补测。同一个比较允许不同值班人各领一次（也允许同一人再次领取），
 * 每次都生成独立补测编号；是否已有受理结果由查询辅助函数区分，绝不因重复领取而退回。
 */
export function claimSupplement({ comparisonId, actor, tabId } = {}) {
  return mutateLedger(ledger => {
    const comparison = findComparison(ledger, comparisonId);
    if (!comparison) throw new Error('找不到要领取补测的原比较');
    const claim = {
      id: uid('bc'),
      code: nextCode(ledger, 'claim', 'BC'),
      comparisonId: comparison.id,
      comparisonCode: comparison.code,
      claimedBy: actor || operatorName(),
      tabId: tabId || getTabId(),
      claimedAt: nowIso(),
      status: '已领取',
      submissions: [],
      endedAt: null,
      endReason: null,
      trace: [],
    };
    trace(claim, claim.claimedBy, '领取补测', `从原比较 ${comparison.code}（${comparison.segment}）领取缺图侧补测`);
    ledger.claims.unshift(claim);
    if (comparison.status === '缺图待补' || comparison.status === '确认已撤销') {
      comparison.status = '补测进行中';
    }
    trace(comparison, claim.claimedBy, '补测领取', `${claim.code} 由 ${claim.claimedBy} 领取（标签 ${tabShort(claim.tabId)}）`);
    return claim;
  });
}

export function getClaim(claimIdOrCode) {
  return findClaim(loadLedger(), claimIdOrCode);
}

/**
 * 旧标签保存的“只到概要”回执：明确没有打开高程详图。
 */
export function saveSummaryReceipt(claimIdOrCode, { actor, note = '' } = {}) {
  return mutateLedger(ledger => {
    const claim = findClaim(ledger, claimIdOrCode);
    if (!claim) throw new Error('找不到补测编号，请先领取补测');
    const submission = {
      id: uid('sub'),
      code: `SUB-${String(ledger.counters.submission + 1).padStart(4, '0')}`,
      claimId: claim.id,
      comparisonId: claim.comparisonId,
      kind: 'summary-receipt',
      condition: null,
      observer: actor || claim.claimedBy || operatorName(),
      createdAt: nowIso(),
      status: '已回传',
      source: 'receipt-button',
      visitId: null,
      observation: {
        segment: null,
        summaryViewed: true,
        chartViewed: false,
        chartUrl: null,
        transferredBytes: 0,
        encodedBytes: 0,
        retransmitted: false,
        resourceCount: 0,
      },
      note: note || '只看到路段概要，未打开高程详图',
    };
    ledger.counters.submission += 1;
    claim.submissions.push(submission);
    claim.status = '概要回执已存';
    trace(claim, submission.observer, '保存概要回执', `${submission.code}：只到路段概要，当时没有看图`);
    const comparison = findComparison(ledger, claim.comparisonId);
    if (comparison) trace(comparison, submission.observer, '收到概要回执', `${claim.code} / ${submission.code} 只到概要（当时没有看图）`);
    return submission;
  });
}

/**
 * 提交一份真实图结果（实见）。
 * payload:
 *  - condition: 观察条件（可与比较条件不同，例如“逆光观察”）
 *  - source: 'inline'（在补测卡片里实际打开图）| 'visit'（选用已保存访问）| 'code-form'
 *  - visitId: 来源访问（source==='visit'）
 *  - observation: inline 实测的看图事实
 *  - note
 */
export function submitRealView(claimIdOrCode, payload = {}) {
  return mutateLedger(ledger => {
    const claim = findClaim(ledger, claimIdOrCode);
    if (!claim) throw new Error('找不到补测编号，请核对后再补交');
    const comparison = findComparison(ledger, claim.comparisonId);
    if (!comparison) throw new Error('补测关联的原比较已不存在');

    let observation;
    let source = payload.source ?? 'inline';
    let visitId = payload.visitId ?? null;
    let condition = payload.condition || comparison.condition || DEFAULT_CONDITION;
    let note = payload.note ?? '';

    if (payload.visitId) {
      const visit = loadVisits().find(record => record.id === payload.visitId);
      if (!visit) throw new Error('选中的已保存访问不存在');
      const fact = describeVisit(visit)[comparison.segment];
      if (!fact) throw new Error(`该访问没有${comparison.segment}段落记录`);
      observation = {
        segment: comparison.segment,
        summaryViewed: visit.views.some(view => view.section === comparison.segment),
        chartViewed: fact.viewed,
        chartUrl: fact.chartUrl,
        transferredBytes: fact.bytes,
        encodedBytes: 0,
        retransmitted: fact.state === 'transferred',
        resourceCount: fact.entryCount,
      };
      condition = payload.condition || visit.condition || comparison.condition || DEFAULT_CONDITION;
      visitId = visit.id;
      source = 'visit';
      if (!note) note = `来自已保存访问 ${visit.id.slice(0, 8)} 的${comparison.segment}观察`;
    } else {
      observation = {
        segment: comparison.segment,
        summaryViewed: payload.observation?.summaryViewed ?? true,
        chartViewed: Boolean(payload.observation?.chartViewed),
        chartUrl: payload.observation?.chartUrl ?? null,
        transferredBytes: Number(payload.observation?.transferredBytes) || 0,
        encodedBytes: Number(payload.observation?.encodedBytes) || 0,
        retransmitted: Boolean(payload.observation?.retransmitted),
        resourceCount: Number(payload.observation?.resourceCount) || 0,
      };
    }

    if (!observation.chartViewed) {
      // 没有明确图观察的提交按概要回执处理，不能冒充实见。
      const receipt = {
        id: uid('sub'),
        code: `SUB-${String(ledger.counters.submission + 1).padStart(4, '0')}`,
        claimId: claim.id,
        comparisonId: comparison.id,
        kind: 'summary-receipt',
        condition: null,
        observer: payload.actor || claim.claimedBy || operatorName(),
        createdAt: nowIso(),
        status: '已回传',
        source,
        visitId,
        observation,
        note: note || '未打开高程详图',
      };
      ledger.counters.submission += 1;
      claim.submissions.push(receipt);
      claim.status = '概要回执已存';
      trace(claim, receipt.observer, '补交概要回执', `${receipt.code}：${note}`);
      return receipt;
    }

    const submission = {
      id: uid('sub'),
      code: `SUB-${String(ledger.counters.submission + 1).padStart(4, '0')}`,
      claimId: claim.id,
      comparisonId: comparison.id,
      kind: 'real-view',
      condition,
      observer: payload.actor || claim.claimedBy || operatorName(),
      createdAt: nowIso(),
      status: '已回传',
      source,
      visitId,
      observation,
      note,
    };
    ledger.counters.submission += 1;
    claim.submissions.push(submission);
    claim.status = '实见已回传';
    trace(claim, submission.observer, '回传真实图结果',
      `${submission.code}｜条件 ${condition}｜${chartStateLabel({ viewed: true, state: observation.retransmitted ? 'transferred' : 'cached', bytes: observation.transferredBytes })}`
      + (visitId ? `｜关联访问 ${visitId.slice(0, 8)}` : ''));
    trace(comparison, submission.observer, '收到补测实见', `${claim.code} / ${submission.code}（${condition}）`);
    return submission;
  });
}

/** 在场确认 / 受理一份回传结果（缺图补测的在场确认）。 */
export function acceptSubmission(submissionIdOrCode, { actor, presenceNote = '' } = {}) {
  return mutateLedger(ledger => {
    const found = findSubmission(ledger, submissionIdOrCode)
      ?? (() => {
        for (const claim of ledger.claims) {
          const s = claim.submissions.find(item => item.code === submissionIdOrCode);
          if (s) return { claim, submission: s };
        }
        return null;
      })();
    if (!found) throw new Error('找不到要受理的补测结果');
    const { claim, submission } = found;
    if (submission.kind !== 'real-view') throw new Error('概要回执只记录“当时没有看图”，不能作为实见受理');
    submission.status = '已受理';
    submission.acceptedAt = nowIso();
    submission.acceptedBy = actor || operatorName();
    submission.presenceNote = presenceNote || '已确认值班人当时实际看到高程详图';
    if (claim.status !== '已采用') claim.status = '实见已受理';
    const comparison = findComparison(ledger, claim.comparisonId);
    if (comparison && comparison.status === '缺图待补') comparison.status = '待确认';
    trace(claim, actor, '在场确认并受理', `${submission.code}：${submission.presenceNote}`);
    if (comparison) trace(comparison, actor, '补测在场确认', `${claim.code} / ${submission.code} 已受理，可作为独立作证`);
    return submission;
  });
}

// ---------- 可比确认与撤销 ----------

export function confirmComparability({ comparisonId, basisSubmissionId, actor } = {}) {
  return mutateLedger(ledger => {
    const comparison = findComparison(ledger, comparisonId);
    if (!comparison) throw new Error('找不到对照比较');
    const found = findSubmission(ledger, basisSubmissionId);
    if (!found) throw new Error('请选择一份已受理的真实图结果作为确认依据');
    const { claim, submission } = found;
    if (submission.comparisonId !== comparison.id) throw new Error('确认依据不属于该原比较');
    if (submission.kind !== 'real-view' || submission.status !== '已受理') {
      throw new Error('只能依据“已受理的实见”确认左右图可比');
    }
    const conditionMismatch = submission.condition && submission.condition !== comparison.condition;
    const confirmation = {
      id: uid('cfm'),
      code: `CFM-${String((ledger.counters.confirmation = (ledger.counters.confirmation ?? 0) + 1)).padStart(4, '0')}`,
      state: 'active',
      by: actor || operatorName(),
      at: nowIso(),
      condition: comparison.condition,
      basisClaimId: claim.id,
      basisClaimCode: claim.code,
      basisSubmissionId: submission.id,
      basisSubmissionCode: submission.code,
      basisCondition: submission.condition,
      conditionMismatch: Boolean(conditionMismatch),
      note: conditionMismatch
        ? `依据结果的观察条件为“${submission.condition}”，与本次比较条件“${comparison.condition}”不同`
        : '依据真实显示的北坡高程图确认原左图与右图可比',
    };
    comparison.confirmationId = confirmation.id;
    comparison.confirmationHistory.push(confirmation);
    comparison.status = '可比已确认';
    trace(comparison, confirmation.by, '确认左右图可比',
      `${confirmation.code} 依据 ${claim.code}/${submission.code}（${submission.condition}）；条件 ${comparison.condition}`
      + (conditionMismatch ? '；注意：依据条件与本次条件不同' : ''));
    return confirmation;
  });
}

export function revokeConfirmation({ comparisonId, actor, reason } = {}) {
  return mutateLedger(ledger => {
    const comparison = findComparison(ledger, comparisonId);
    if (!comparison) throw new Error('找不到对照比较');
    const confirmation = comparison.confirmationHistory.find(item => item.id === comparison.confirmationId && item.state === 'active')
      ?? [...comparison.confirmationHistory].reverse().find(item => item.state === 'active');
    if (!confirmation) throw new Error('该比较当前没有生效的可比确认');
    confirmation.state = 'revoked';
    confirmation.revokedAt = nowIso();
    confirmation.revokedBy = actor || operatorName();
    confirmation.revokeReason = reason || '第一次实见只适用于另一种观察条件，正式撤销本次可比确认';
    comparison.confirmationId = null;
    comparison.status = '确认已撤销';
    // 依据被撤销结论领取、尚未开始的复跑一律阻断。
    for (const rerun of comparison.reruns) {
      if (rerun.basis?.confirmationId === confirmation.id && rerun.status === '待开始') {
        rerun.status = '已阻断';
        rerun.blockedReason = confirmation.revokeReason;
      }
    }
    trace(comparison, actor, '正式撤销可比确认', `${confirmation.code}：${confirmation.revokeReason}`);
    return confirmation;
  });
}

/** 取当前生效确认（没有则 null）。 */
export function activeConfirmation(comparison) {
  return comparison?.confirmationHistory?.find(item => item.id === comparison.confirmationId && item.state === 'active') ?? null;
}

// ---------- 采用 / 替换采用 ----------

export function adoptSubmission({ comparisonId, submissionId, actor } = {}) {
  return mutateLedger(ledger => {
    const comparison = findComparison(ledger, comparisonId);
    if (!comparison) throw new Error('找不到对照比较');
    const found = findSubmission(ledger, submissionId);
    if (!found) throw new Error('找不到要采用的补测结果');
    const { claim, submission } = found;
    if (submission.comparisonId !== comparison.id) throw new Error('该结果不属于这份原比较，不能跨比较采用');
    if (submission.kind !== 'real-view' || submission.status !== '已受理') {
      throw new Error('只有已受理的真实图结果才能被采用');
    }

    const replacing = Boolean(comparison.adoption);
    if (comparison.adoption) {
      const old = findSubmission(ledger, comparison.adoption.submissionId);
      if (old) {
        old.submission.status = '未采用留档';
        old.submission.supersededAt = nowIso();
      }
      comparison.adoptionHistory.push({ ...comparison.adoption, supersededAt: nowIso(), supersededBy: actor || operatorName() });
    }

    const adoption = {
      claimId: claim.id,
      claimCode: claim.code,
      submissionId: submission.id,
      submissionCode: submission.code,
      visitId: submission.visitId,
      condition: submission.condition,
      adoptedAt: nowIso(),
      adoptedBy: actor || operatorName(),
      mode: replacing ? '替换采用' : '首次采用',
    };
    comparison.adoption = adoption;
    submission.status = '已采用';
    submission.adoptedAt = adoption.adoptedAt;
    claim.status = '已采用';
    comparison.status = '已结清';
    trace(comparison, actor, replacing ? '提交替换采用' : '采用补测结果',
      `${claim.code}/${submission.code}（${submission.condition}）成为唯一结清原缺项的结果`
      + (replacing ? '；原采用份转入采用历史，仍可查回' : ''));
    trace(claim, actor, replacing ? '结果被替换采用' : '结果被采用', `结清原比较 ${comparison.code} 的缺图项`);
    return adoption;
  });
}

// ---------- 接手人复跑领取 ----------

export function createRerun({ comparisonId, actor, tabId } = {}) {
  return mutateLedger(ledger => {
    const comparison = findComparison(ledger, comparisonId);
    if (!comparison) throw new Error('找不到对照比较');
    const confirmation = activeConfirmation(comparison);
    const rerun = {
      id: uid('rr'),
      code: `RR-${String((ledger.counters.rerun = (ledger.counters.rerun ?? 0) + 1)).padStart(4, '0')}`,
      comparisonId: comparison.id,
      comparisonCode: comparison.code,
      by: actor || operatorName(),
      tabId: tabId || getTabId(),
      createdAt: nowIso(),
      status: confirmation ? '待开始' : '已阻断',
      blockedReason: confirmation ? null : '当前没有生效的可比确认，不能按原结论领取复跑',
      basis: {
        confirmationId: confirmation?.id ?? null,
        confirmationCode: confirmation?.code ?? null,
        confirmationCondition: confirmation?.condition ?? comparison.condition,
        adoptionSubmissionId: comparison.adoption?.submissionId ?? null,
        adoptionSubmissionCode: comparison.adoption?.submissionCode ?? null,
        adoptionClaimCode: comparison.adoption?.claimCode ?? null,
        conclusion: `按 ${comparison.code} 北坡原结论复跑：${comparison.condition}下原左图与右图可比，缺图侧以已采用实见补证`,
      },
      visitId: null,
      startedAt: null,
      finishedAt: null,
      endedAt: null,
      endReason: null,
    };
    comparison.reruns.unshift(rerun);
    trace(comparison, rerun.by, '接手人领取复跑',
      `${rerun.code} 依据 ${rerun.basis.confirmationCode ?? '无确认'} / 采用份 ${rerun.basis.adoptionSubmissionCode ?? '无'}`);
    return rerun;
  });
}

/**
 * 开始复跑前的闸门：确认快照仍有效、领取未结束。
 * 返回 { ok:true, referenceVisitId, order } 或 { ok:false, reason }。
 */
export function prepareRerunStart(rerunIdOrCode) {
  const ledger = loadLedger();
  const comparison = ledger.comparisons.find(c => c.reruns.some(r => r.id === rerunIdOrCode || r.code === rerunIdOrCode));
  const rerun = comparison?.reruns.find(r => r.id === rerunIdOrCode || r.code === rerunIdOrCode);
  if (!rerun) return { ok: false, reason: '找不到复跑领取记录' };
  if (rerun.status === '已结束') return { ok: false, reason: '原领取已结束；可从明确关联的新比较重新领取' };
  const confirmation = comparison.confirmationHistory.find(item => item.id === rerun.basis?.confirmationId);
  if (!confirmation || confirmation.state !== 'active') {
    return {
      ok: false,
      reason: '本次可比确认已撤销，旧领取不能据已撤销的结论开始复跑；请先重新确认，或结束原领取并从关联新比较重新领取',
    };
  }
  const reference = loadVisits().find(record => record.id === comparison.leftVisitId)
    ?? loadVisits().find(record => record.id === comparison.rightVisitId);
  return {
    ok: true,
    rerun,
    comparison,
    referenceVisitId: reference?.id ?? null,
    order: reference ? visitOrderText(reference) : comparison.segment,
  };
}

export function markRerunRunning(rerunId) {
  return mutateLedger(ledger => {
    const comparison = ledger.comparisons.find(c => c.reruns.some(r => r.id === rerunId || r.code === rerunId));
    const rerun = comparison?.reruns.find(r => r.id === rerunId || r.code === rerunId);
    if (!rerun) throw new Error('找不到复跑领取');
    rerun.status = '复跑中';
    rerun.startedAt = nowIso();
    trace(comparison, rerun.by, '开始复跑', `${rerun.code} 从原结论次序开始`);
    return rerun;
  });
}

/** 重新确认后，让原领取挂到新的生效确认上继续。 */
export function resumeRerunWithConfirmation(rerunId, { actor } = {}) {
  return mutateLedger(ledger => {
    const comparison = ledger.comparisons.find(c => c.reruns.some(r => r.id === rerunId || r.code === rerunId));
    const rerun = comparison?.reruns.find(r => r.id === rerunId || r.code === rerunId);
    if (!rerun) throw new Error('找不到复跑领取');
    const confirmation = activeConfirmation(comparison);
    if (!confirmation) throw new Error('还没有重新确认的可比结论');
    rerun.basis.confirmationId = confirmation.id;
    rerun.basis.confirmationCode = confirmation.code;
    rerun.basis.confirmationCondition = confirmation.condition;
    rerun.basis.adoptionSubmissionId = comparison.adoption?.submissionId ?? rerun.basis.adoptionSubmissionId;
    rerun.basis.adoptionSubmissionCode = comparison.adoption?.submissionCode ?? rerun.basis.adoptionSubmissionCode;
    rerun.basis.adoptionClaimCode = comparison.adoption?.claimCode ?? rerun.basis.adoptionClaimCode;
    rerun.status = '待开始';
    rerun.blockedReason = null;
    trace(comparison, actor || operatorName(), '原领取按重新确认继续', `${rerun.code} 改挂 ${confirmation.code}`);
    return rerun;
  });
}

export function attachRerunVisit(rerunId, visitId) {
  return mutateLedger(ledger => {
    const comparison = ledger.comparisons.find(c => c.reruns.some(r => r.id === rerunId || r.code === rerunId));
    const rerun = comparison?.reruns.find(r => r.id === rerunId || r.code === rerunId);
    if (!rerun) throw new Error('找不到复跑领取');
    rerun.visitId = visitId;
    rerun.status = '已完成';
    rerun.finishedAt = nowIso();
    trace(comparison, rerun.by, '复跑完成', `${rerun.code} 保存访问 ${visitId.slice(0, 8)}`);
    return rerun;
  });
}

export function endRerun(rerunId, reason = '值班人选择结束原领取，改从关联新比较重新领取') {
  return mutateLedger(ledger => {
    const comparison = ledger.comparisons.find(c => c.reruns.some(r => r.id === rerunId || r.code === rerunId));
    const rerun = comparison?.reruns.find(r => r.id === rerunId || r.code === rerunId);
    if (!rerun) throw new Error('找不到复跑领取');
    rerun.status = '已结束';
    rerun.endedAt = nowIso();
    rerun.endReason = reason;
    trace(comparison, rerun.by, '结束复跑领取', `${rerun.code}：${reason}`);
    return rerun;
  });
}

// ---------- 明确关联的新比较 ----------

/**
 * 为一份新结果建立清楚关联的新比较：
 * 新比较记录 linkedFromComparisonId 指回原比较，原比较的缺项状态保持不变；
 * 证据永远绑定到传入的来源比较，绝不会投递给另一个标签改选的山脊对。
 */
export function createLinkedComparison({ sourceComparisonId, submissionId = null, visitId = null, actor, title } = {}) {
  return mutateLedger(ledger => {
    const source = findComparison(ledger, sourceComparisonId);
    if (!source) throw new Error('找不到要关联的原比较');
    let submission = null;
    if (submissionId) {
      const found = findSubmission(ledger, submissionId);
      if (!found) throw new Error('找不到新结果');
      submission = found.submission;
      if (submission.comparisonId !== source.id) throw new Error('新结果不属于来源原比较，不能建立关联');
    }
    const evidenceVisitId = visitId ?? submission?.visitId ?? null;
    const code = nextCode(ledger, 'comparison', `CMP-${source.segmentId.toUpperCase()}-L`);
    const linked = {
      id: uid('cmp'),
      code,
      segment: source.segment,
      segmentId: source.segmentId,
      title: title ?? `${source.segment}补证新比较（关联 ${source.code}）`,
      condition: source.condition,
      leftVisitId: source.leftVisitId,
      rightVisitId: evidenceVisitId ?? source.rightVisitId,
      missingSide: null,
      status: '关联新比较',
      confirmationHistory: [],
      confirmationId: null,
      adoption: null,
      adoptionHistory: [],
      reruns: [],
      linkedFromComparisonId: source.id,
      linkedFromCode: source.code,
      linkedComparisonIds: [],
      sourceSubmissionId: submission?.id ?? null,
      sourceSubmissionCode: submission?.code ?? null,
      createdAt: nowIso(),
      createdBy: actor || operatorName(),
      trace: [],
    };
    trace(linked, actor, '建立关联新比较', `明确关联自原比较 ${source.code}；保留原对缺项状态（${source.status}）`);
    if (submission) trace(linked, actor, '带入新结果', `${submission.code}（${submission.condition}）`);
    source.linkedComparisonIds.push(linked.id);
    trace(source, actor, '建立关联新比较', `${linked.code} 关联本比较；原对缺项保留，新结果不投递到其他山脊对`);
    ledger.comparisons.unshift(linked);
    return linked;
  });
}

// ---------- 旧对再次领取的状态区分 ----------

/**
 * 再次从旧对领取前的核对：
 * - acceptedForCurrentCondition：原已受理且符合本次条件的结果（可查回）
 * - acceptedAny：所有已受理实见
 * - missingCurrentProof：当前条件下是否仍缺本次证明
 */
export function reclaimBrief(comparisonIdOrCode) {
  const ledger = loadLedger();
  const comparison = findComparison(ledger, comparisonIdOrCode);
  if (!comparison) return null;
  // 只要是真实图结果且走过在场受理（含后来被采用/替换留档），都属于“原来已受理、可查回”的结果。
  const everAccepted = new Set(['已受理', '已采用', '未采用留档']);
  const accepted = [];
  for (const claim of ledger.claims) {
    if (claim.comparisonId !== comparison.id) continue;
    for (const submission of claim.submissions) {
      if (submission.kind === 'real-view' && everAccepted.has(submission.status)) {
        accepted.push({ claim, submission });
      }
    }
  }
  const forCondition = accepted.filter(({ submission }) => (submission.condition || comparison.condition) === comparison.condition);
  return {
    comparison,
    accepted,
    acceptedForCurrentCondition: forCondition,
    missingCurrentProof: forCondition.length === 0,
    claimCount: ledger.claims.filter(claim => claim.comparisonId === comparison.id).length,
  };
}

// ---------- 测试/自检用 ----------

export function resetAtlas() {
  localStorage.removeItem(LEDGER_KEY);
  localStorage.removeItem(VISITS_KEY);
  emit('reset');
}
