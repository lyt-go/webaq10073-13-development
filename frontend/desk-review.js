// 两次测量并排复核 + 缺图补测工作流的界面控制器。
// 所有业务判断与落盘都在 desk-store.js；本文件只负责渲染与把操作接到 store / 采集面板。

import * as store from './desk-store.js';
import { OBSERVATION_CONDITIONS, chartUrlFor, readChartTransfer } from './desk-segments/registry.js';

const CONDITIONS = OBSERVATION_CONDITIONS;
const DEFAULT_REVOKE_REASON = '第一次实见只适用于另一种观察条件，正式撤销本次可比确认';

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class' || key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(node.style, value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function button(label, onClick, options = {}) {
  return h('button', {
    type: 'button',
    class: `btn ${options.variant ? `btn-${options.variant}` : ''} ${options.className ?? ''}`.trim(),
    disabled: options.disabled ?? false,
    title: options.title,
    'data-testid': options.testid,
    'data-action': options.action,
    'data-id': options.id,
    onclick: onClick,
  }, label);
}

function badge(text, kind = '') {
  return h('span', { class: `badge badge-${kind || 'plain'}`, text });
}

function conditionOptions(selected) {
  return CONDITIONS.map(condition => h('option', { value: condition, selected: condition === selected, text: condition }));
}

function visitLabel(record) {
  const facts = store.describeVisit(record);
  const north = facts['北坡'];
  const northShort = north?.viewed
    ? (north.state === 'transferred' ? `北坡图已传${north.bytes}B` : '北坡图缓存见')
    : '北坡未看图';
  const actor = record.actor || '值班人';
  const order = store.visitOrderText(record);
  return `${store.formatTime(record.createdAt)} · ${actor} · ${northShort} · ${order.length > 26 ? `${order.slice(0, 26)}…` : order}`;
}

/** 解析某条实见对应的高程图 URL（优先记录里保存的 URL，否则按路段注册表解析）。 */
async function resolveSubmissionChartUrl(cmp, submission) {
  if (submission.observation?.chartUrl) return submission.observation.chartUrl;
  if (submission.visitId) {
    const visit = store.getVisit(submission.visitId);
    const fact = visit ? store.describeVisit(visit)[cmp.segment] : null;
    if (fact?.chartUrl) return fact.chartUrl;
  }
  return chartUrlFor(cmp.segment);
}

function chartFigure(segmentName, url, caption, { small = false } = {}) {
  const figure = h('figure', { class: `chart-figure ${small ? 'chart-figure-small' : ''}` });
  figure.append(h('figcaption', { class: 'chart-caption', text: caption }));
  const addImage = src => {
    const img = h('img', { class: 'atlas-chart', alt: `${segmentName}高程详图`, src });
    figure.append(img);
    return img;
  };
  if (url) addImage(url);
  else chartUrlFor(segmentName).then(addImage).catch(() => {});
  return figure;
}

export function createReviewPanel(captureApi = {}) {
  const leftSelect = document.querySelector('#compare-left-select');
  const rightSelect = document.querySelector('#compare-right-select');
  const segmentSelect = document.querySelector('#compare-segment-select');
  const conditionSelect = document.querySelector('#compare-condition-select');
  const createButton = document.querySelector('#create-comparison');
  const builderStatus = document.querySelector('#builder-status');
  const navSelect = document.querySelector('#comparison-nav');
  const navBanner = document.querySelector('#active-comparison-banner');
  const cardsHost = document.querySelector('#comparison-cards');
  const ledgerHost = document.querySelector('#claim-ledger');
  const atlasStatus = document.querySelector('#atlas-status');
  const operatorInput = document.querySelector('#operator-name');
  const tabTag = document.querySelector('#tab-tag');

  const codeInput = document.querySelector('#code-claim-input');
  const codeDatalist = document.querySelector('#claim-code-list');
  const codeCondition = document.querySelector('#code-condition');
  const codeVisitSelect = document.querySelector('#code-visit-select');
  const codeSubmitVisit = document.querySelector('#code-submit-visit');
  const codeOpenChart = document.querySelector('#code-open-chart');
  const codeSubmitInline = document.querySelector('#code-submit-inline');
  const codeStage = document.querySelector('#code-chart-stage');
  const codeFormStatus = document.querySelector('#code-form-status');

  let activeComparisonId = null;
  let pendingScrollId = null;
  let codeInlineDraft = null;

  const tabId = store.getTabId();
  tabTag.textContent = `本标签 ${store.tabShort(tabId)}`;
  const OPERATOR_TAB_KEY = 'bundle-audit-desk:operator-tab';
  if (operatorInput && !operatorInput.value) {
    let tabOperator = '';
    try { tabOperator = sessionStorage.getItem(OPERATOR_TAB_KEY) ?? ''; } catch { /* ignore */ }
    operatorInput.value = tabOperator || store.getOperator();
  }
  function currentActor() {
    return (operatorInput?.value || '').trim() || store.operatorName();
  }
  operatorInput?.addEventListener('change', () => {
    store.setOperator(operatorInput.value);
    try { sessionStorage.setItem(OPERATOR_TAB_KEY, operatorInput.value.trim()); } catch { /* ignore */ }
  });
  operatorInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      store.setOperator(operatorInput.value);
      try { sessionStorage.setItem(OPERATOR_TAB_KEY, operatorInput.value.trim()); } catch { /* ignore */ }
      operatorInput.blur();
    }
  });

  function atlasSay(message) {
    atlasStatus.textContent = message;
  }

  function builderSay(message) {
    builderStatus.textContent = message;
  }

  function codeSay(message, isError = false) {
    codeFormStatus.textContent = message;
    codeFormStatus.classList.toggle('status-error', isError);
  }

  // ---------- 选择器填充 ----------

  function fillVisitSelects() {
    const visits = store.loadVisits();
    const signature = visits.map(v => v.id).join('|');
    for (const select of [leftSelect, rightSelect]) {
      if (!select) continue;
      if (select.dataset.signature === signature) continue;
      const previous = select.value;
      select.replaceChildren(
        h('option', { value: '', text: '— 选择一条已保存访问 —' }),
        ...visits.map(record => h('option', { value: record.id, text: visitLabel(record) })),
      );
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
      else select.value = '';
      select.dataset.signature = signature;
    }
    if (codeVisitSelect) {
      const sig = `code:${signature}`;
      if (codeVisitSelect.dataset.signature !== sig) {
        const previous = codeVisitSelect.value;
        codeVisitSelect.replaceChildren(
          h('option', { value: '', text: '— 请选择一条已保存访问 —' }),
          ...visits.map(record => h('option', { value: record.id, text: visitLabel(record) })),
        );
        if ([...codeVisitSelect.options].some(option => option.value === previous)) codeVisitSelect.value = previous;
        codeVisitSelect.dataset.signature = sig;
      }
    }
    if (codeDatalist) {
      const codes = store.loadLedger().claims.map(claim => claim.code);
      const sig = codes.join('|');
      if (codeDatalist.dataset.signature !== sig) {
        codeDatalist.replaceChildren(...codes.map(code => h('option', { value: code })));
        codeDatalist.dataset.signature = sig;
      }
    }
  }

  function renderNav() {
    const ledger = store.loadLedger();
    const signature = ledger.comparisons.map(c => `${c.id}:${c.code}:${c.status}`).join('|');
    if (navSelect.dataset.signature !== signature) {
      const previous = navSelect.value || activeComparisonId;
      navSelect.replaceChildren(
        h('option', { value: '', text: '— 选择要回查的对照 —' }),
        ...ledger.comparisons.map(cmp => h('option', {
          value: cmp.id,
          text: `${cmp.code} · ${cmp.segment} · ${cmp.status}${cmp.linkedFromCode ? `（关联 ${cmp.linkedFromCode}）` : ''}`,
        })),
      );
      navSelect.dataset.signature = signature;
      if ([...navSelect.options].some(o => o.value === previous)) navSelect.value = previous;
      activeComparisonId = navSelect.value || null;
    }
    const active = ledger.comparisons.find(c => c.id === activeComparisonId);
    navBanner.textContent = active ? `本标签当前查看：${active.code} ${active.title}` : '';
    navBanner.dataset.activeComparisonId = active?.id ?? '';
  }

  navSelect?.addEventListener('change', () => {
    activeComparisonId = navSelect.value || null;
    renderNav();
    if (activeComparisonId) {
      document.getElementById(`cmp-card-${activeComparisonId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  // ---------- 记录定位 / 复跑对快速并排 ----------

  function detectSegment(record) {
    const chartSection = record?.chartEvents?.find(event => event?.section)?.section;
    const viewSection = record?.views?.find(view => view?.section)?.section;
    return chartSection || viewSection || '北坡';
  }

  window.addEventListener('desk:locate-record', event => {
    const record = store.getVisit(event.detail.recordId);
    if (!record) return;
    segmentSelect.value = detectSegment(record);
    leftSelect.value = record.id;
    if (rightSelect.value === record.id) rightSelect.value = '';
    builderSay(`已把 ${record.id.slice(0, 8)} 选为第一份观察，请选择第二份，然后建立并排对照。`);
    document.querySelector('#compare-builder')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const ledger = store.loadLedger();
    const linked = ledger.comparisons.find(c => c.leftVisitId === record.id || c.rightVisitId === record.id);
    if (linked) {
      activeComparisonId = linked.id;
      navSelect.value = linked.id;
      renderNav();
      pendingScrollId = `cmp-card-${linked.id}`;
      refresh();
    }
  });

  window.addEventListener('desk:compare-pair', event => {
    const { leftRecordId, rightRecordId } = event.detail;
    const left = store.getVisit(leftRecordId);
    if (!left) return;
    const segment = detectSegment(left);
    segmentSelect.value = segment;
    let cmp = store.loadLedger().comparisons.find(
      c => (c.leftVisitId === leftRecordId && c.rightVisitId === rightRecordId)
        || (c.leftVisitId === rightRecordId && c.rightVisitId === leftRecordId),
    );
    if (!cmp) {
      try {
        cmp = store.createComparison({ leftVisitId: leftRecordId, rightVisitId: rightRecordId, segment, actor: currentActor() });
        atlasSay(`已建立两次测量的并排对照 ${cmp.code}，请查看三种看图状态。`);
      } catch (error) {
        atlasSay(error.message);
        return;
      }
    }
    activeComparisonId = cmp.id;
    navSelect.value = cmp.id;
    renderNav();
    pendingScrollId = `cmp-card-${cmp.id}`;
    refresh();
  });

  createButton?.addEventListener('click', () => {
    try {
      const cmp = store.createComparison({
        leftVisitId: leftSelect.value,
        rightVisitId: rightSelect.value,
        segment: segmentSelect.value,
        condition: conditionSelect.value,
        actor: currentActor(),
      });
      activeComparisonId = cmp.id;
      navSelect.value = cmp.id;
      renderNav();
      pendingScrollId = `cmp-card-${cmp.id}`;
      builderSay(`已建立并排对照 ${cmp.code}（${cmp.segment} · ${cmp.condition}）。`);
      atlasSay(`对照 ${cmp.code} 已建立：${cmp.missingSide ? `缺图侧为${cmp.missingSide === 'left' ? '第一份' : cmp.missingSide === 'right' ? '第二份' : '两侧'}` : '两侧均有图观察'}。`);
      refresh();
    } catch (error) {
      builderSay(error.message);
    }
  });

  // ---------- 比较卡片 ----------

  function sideCard(cmp, side) {
    const visitId = side === 'left' ? cmp.leftVisitId : cmp.rightVisitId;
    const visit = store.getVisit(visitId);
    const isLinked = Boolean(cmp.linkedFromComparisonId);
    const title = side === 'left'
      ? (isLinked ? '关联新比较 · 原第一份观察（左）' : '第一份原观察（左）')
      : (isLinked ? '关联新比较 · 新结果一侧（右）' : '第二份原观察（右）');
    const card = h('article', { class: `pair-side pair-side-${side}` });
    card.append(h('h4', { class: 'side-title', text: title }));
    if (!visit) {
      card.append(h('p', { class: 'hint', text: '该侧引用的访问记录已不可用（原始数据仍保留在台账引用中）。' }));
      return card;
    }
    const fact = store.describeVisit(visit)[cmp.segment];
    card.append(h('p', { class: 'side-meta', text: `${store.formatTime(visit.createdAt)} · ${visit.actor || '值班人'} · ${visit.condition || '常规观察'} · 记录 ${visit.id.slice(0, 8)}` }));
    card.append(h('p', { class: 'side-order', text: `查看顺序：${store.visitOrderText(visit)}` }));
    const stateKind = !fact.viewed ? 'not-viewed' : fact.state === 'transferred' ? 'transferred' : 'cached';
    card.append(h('p', { class: 'side-state-line' }, badge(store.chartStateLabel(fact), stateKind)));
    if (fact.viewed) {
      chartUrlFor(cmp.segment)
        .then(url => card.append(chartFigure(cmp.segment, fact.chartUrl || url, `${cmp.segment}高程详图（${store.chartStateLabel(fact)}）`, { small: true })))
        .catch(() => {});
    } else {
      card.append(h('p', { class: 'no-chart-note', text: '本侧当时只保存了路段概要，没有打开高程详图。' }));
    }
    const detailBtn = button('查看该访问请求明细', () => captureApi.showVisitDetails?.(visit), { className: 'btn-small' });
    card.append(detailBtn);
    return card;
  }

  function resultRows(cmp) {
    const rows = [];
    for (const claim of store.loadLedger().claims) {
      if (claim.comparisonId !== cmp.id) continue;
      for (const submission of claim.submissions) rows.push({ claim, submission });
    }
    return rows.sort((a, b) => new Date(a.submission.createdAt) - new Date(b.submission.createdAt));
  }

  function renderConfirmationBlock(cmp) {
    const block = h('div', { class: 'workflow-block confirmation-block' });
    const active = store.activeConfirmation(cmp);
    block.append(h('h4', { text: '左右图可比确认' }));
    if (active) {
      block.append(h('p', { class: 'confirmation-active' },
        badge('可比确认生效', 'ok'),
        ` ${active.code}｜条件：${active.condition}｜依据：${active.basisClaimCode}/${active.basisSubmissionCode}（结果条件：${active.basisCondition}）｜${active.by}｜${store.formatTime(active.at)}`));
      if (active.conditionMismatch) {
        block.append(h('p', { class: 'warning-text', text: `注意：${active.note}` }));
      }
      const reasonInput = h('input', {
        type: 'text', class: 'revoke-reason-input', value: DEFAULT_REVOKE_REASON,
        'aria-label': '撤销可比确认的原因',
      });
      const revokeBtn = button('撤销本次可比确认', () => {
        try {
          const cfm = store.revokeConfirmation({ comparisonId: cmp.id, reason: reasonInput.value || DEFAULT_REVOKE_REASON, actor: currentActor() });
          atlasSay(`已正式撤销 ${cfm.code}：${cfm.revokeReason}。依据该确认领取、尚未开始的复跑已被阻断。`);
          refresh();
        } catch (error) { atlasSay(error.message); }
      }, { variant: 'danger', testid: 'revoke-confirmation' });
      block.append(h('div', { class: 'inline-form' }, reasonInput, revokeBtn));
    } else {
      const acceptedReal = resultRows(cmp).filter(({ submission }) => submission.kind === 'real-view' && submission.status === '已受理');
      const basisSelect = h('select', { class: 'basis-select', 'aria-label': '选择确认依据的已受理实见' });
      if (!acceptedReal.length) {
        basisSelect.replaceChildren(h('option', { value: '', text: '暂无已受理的真实图结果' }));
      } else {
        basisSelect.replaceChildren(...acceptedReal.map(({ claim, submission }) => h('option', {
          value: submission.id,
          text: `${claim.code}/${submission.code} · ${submission.condition} · ${submission.observer}`,
        })));
      }
      const confirmBtn = button('确认左右图可比', () => {
        try {
          const cfm = store.confirmComparability({ comparisonId: cmp.id, basisSubmissionId: basisSelect.value, actor: currentActor() });
          atlasSay(`已确认 ${cmp.code} 原左图与右图在“${cfm.condition}”下可比（依据 ${cfm.basisSubmissionCode}）。`);
          refresh();
        } catch (error) { atlasSay(error.message); }
      }, { variant: 'primary', testid: 'confirm-comparability', disabled: !acceptedReal.length });
      block.append(h('p', { class: 'hint', text: '两份真实实见都受理后可独立作证；确认时选择其中一份作为依据。' }));
      block.append(h('div', { class: 'inline-form' }, basisSelect, confirmBtn));
      const revoked = cmp.confirmationHistory.filter(item => item.state === 'revoked');
      if (revoked.length) {
        block.append(h('details', { class: 'history-details' },
          h('summary', { text: `历次确认/撤销记录（${cmp.confirmationHistory.length}）` }),
          h('ul', { class: 'trace-list' }, ...cmp.confirmationHistory.map(cfm => h('li', {
            text: `${cfm.code} · ${cfm.state === 'active' ? '生效' : '已撤销'} · ${cfm.condition} · 依据 ${cfm.basisSubmissionCode}${cfm.revokeReason ? ` · 撤销原因：${cfm.revokeReason}` : ''}`,
          })))));
      }
    }
    return block;
  }

  function renderAdoptionBlock(cmp) {
    const block = h('div', { class: 'workflow-block adoption-block' });
    block.append(h('h4', { text: '补测结果采用（当前比较只能采用一份结清原缺项）' }));

    if (cmp.adoption) {
      const adoption = cmp.adoption;
      const found = resultRows(cmp).find(({ submission }) => submission.id === adoption.submissionId);
      block.append(h('p', { class: 'adoption-current' },
        badge(`当前采用 · ${adoption.mode}`, 'adopted'),
        ` ${adoption.claimCode}/${adoption.submissionCode}（条件 ${adoption.condition}）｜${adoption.adoptedBy}｜${store.formatTime(adoption.adoptedAt)}`));
      if (found) {
        chartUrlFor(cmp.segment).then(url => {
          const figure = chartFigure(cmp.segment,
            found.submission.observation?.chartUrl || found.submission.visitId ? null : url,
            `原来采用过的${cmp.segment}高程图仍可查（${found.submission.code}）`, { small: true });
          if (found.submission.observation?.chartUrl) {
            const img = figure.querySelector('img');
            if (img) img.src = found.submission.observation.chartUrl;
          } else if (found.submission.visitId) {
            const visit = store.getVisit(found.submission.visitId);
            const fact = visit ? store.describeVisit(visit)[cmp.segment] : null;
            const img = figure.querySelector('img');
            if (img && fact?.chartUrl) img.src = fact.chartUrl;
          }
          block.append(figure);
        }).catch(() => {});
      }
      if (cmp.adoptionHistory.length) {
        block.append(h('details', { class: 'history-details' },
          h('summary', { text: `采用/替换历史（${cmp.adoptionHistory.length} 份，均可查回）` }),
          h('ul', { class: 'trace-list' }, ...cmp.adoptionHistory.map(item => h('li', {
            text: `${item.mode}：${item.claimCode}/${item.submissionCode}（${item.condition}）｜${item.adoptedBy}｜${store.formatTime(item.adoptedAt)}${item.supersededAt ? `｜已于 ${store.formatTime(item.supersededAt)} 被替换` : ''}`,
          })))));
      }
    } else {
      block.append(h('p', { class: 'hint', text: '尚未采用任何补测结果；受理后的真实实见可在此采用，先采用的一份可被另一份替换采用。' }));
    }

    const realRows = resultRows(cmp).filter(({ submission }) => submission.kind === 'real-view');
    if (realRows.length) {
      const list = h('div', { class: 'adoption-choices' });
      for (const { claim, submission } of realRows) {
        const isCurrent = cmp.adoption?.submissionId === submission.id;
        const row = h('div', { class: `submission-row ${isCurrent ? 'is-adopted' : ''}` });
        const info = h('div', { class: 'submission-info' },
          h('strong', { text: `${claim.code} / ${submission.code}` }),
          ' ', badge('本次补测有结果', 'result'),
          h('span', { class: 'submission-meta', text: ` · ${submission.condition} · ${submission.observer} · ${store.formatTime(submission.createdAt)} · ${submission.status}` }));
        row.append(info);
        const actions = h('div', { class: 'submission-actions' });

        if (submission.status === '已回传') {
          actions.append(button('确认在场并受理', () => {
            try {
              store.acceptSubmission(submission.id, { actor: currentActor() });
              atlasSay(`已完成 ${submission.code} 的缺图补测在场确认并受理；两份实见可独立作证。`);
              refresh();
            } catch (error) { atlasSay(error.message); }
          }, { variant: 'primary', testid: 'accept-submission', id: submission.id }));
        }
        if (submission.status === '已受理' || submission.status === '已采用') {
          if (isCurrent) {
            actions.append(badge('已采用 · 结清原缺项', 'adopted'));
          } else {
            actions.append(button(cmp.adoption ? '替换采用此份' : '采用此份结果', () => {
              try {
                const adoption = store.adoptSubmission({ comparisonId: cmp.id, submissionId: submission.id, actor: currentActor() });
                atlasSay(cmp.adoption
                  ? `已提交替换采用：${adoption.submissionCode} 成为唯一结清 ${cmp.code} 原缺项的结果；原采用份与本份都能查回。`
                  : `已采用 ${adoption.submissionCode} 结清 ${cmp.code} 的原缺项；其它结果仍保留可查。`);
                refresh();
              } catch (error) { atlasSay(error.message); }
            }, { variant: cmp.adoption ? 'warn' : 'primary', testid: 'adopt-submission', id: submission.id }));
          }
        }
        actions.append(button('建立关联新比较', () => {
          try {
            const linked = store.createLinkedComparison({ sourceComparisonId: cmp.id, submissionId: submission.id, actor: currentActor() });
            activeComparisonId = linked.id;
            navSelect.value = linked.id;
            renderNav();
            pendingScrollId = `cmp-card-${linked.id}`;
            atlasSay(`已为 ${submission.code} 建立明确关联的新比较 ${linked.code}（关联 ${cmp.code}）；原对缺项保留，结果不会交给山脊对。`);
            refresh();
          } catch (error) { atlasSay(error.message); }
        }, { className: 'btn-small', testid: 'link-new-comparison', id: submission.id }));

        row.append(actions);
        list.append(row);
      }
      block.append(list);
    }

    const receipts = resultRows(cmp).filter(({ submission }) => submission.kind === 'summary-receipt');
    if (receipts.length) {
      block.append(h('div', { class: 'receipt-list' },
        h('p', { class: 'hint', text: '只到概要的回执（当时没有看图，不能结清缺项）：' }),
        ...receipts.map(({ claim, submission }) => h('p', { class: 'receipt-item', text: `· ${claim.code}/${submission.code}｜${submission.observer}｜${store.formatTime(submission.createdAt)}｜${submission.note}` }))));
    }
    return block;
  }

  function renderRerunBlock(cmp) {
    const block = h('div', { class: 'workflow-block rerun-block' });
    block.append(h('h4', { text: '接手人复跑领取（从原结论开始）' }));
    block.append(h('p', { class: 'hint', text: '领取时快照当前可比确认与采用份；确认被撤销后，旧领取不能据已撤销结论开始复跑。同一旧对可以再次领取，已有受理结果会在上方区分展示。' }));
    const claimRerun = button(cmp.reruns.length ? '再从旧对领取一次复跑' : '按北坡原结论领取复跑', () => {
      try {
        const rerun = store.createRerun({ comparisonId: cmp.id, actor: currentActor() });
        atlasSay(`接手人已领取复跑 ${rerun.code}；开始前会校验所依据的可比确认是否仍生效。`);
        refresh();
      } catch (error) { atlasSay(error.message); }
    }, { variant: 'primary', testid: 'claim-rerun' });
    block.append(claimRerun);

    for (const rerun of cmp.reruns) {
      const card = h('div', { class: `rerun-card rerun-${rerun.status}`, dataset: { rerunId: rerun.id } });
      card.append(h('p', { class: 'rerun-head' },
        h('strong', { text: `复跑编号 ${rerun.code}` }),
        ` ${badge(rerun.status, rerun.status === '已完成' ? 'ok' : rerun.status === '已阻断' || rerun.status === '已结束' ? 'danger' : 'plain')}`,
        `｜领取人 ${rerun.by}｜${store.formatTime(rerun.createdAt)}`));
      card.append(h('p', { class: 'rerun-basis', text: `依据：${rerun.basis.conclusion}` }));
      card.append(h('p', { class: 'rerun-basis', text: `确认快照 ${rerun.basis.confirmationCode ?? '无'}｜采用份 ${rerun.basis.adoptionSubmissionCode ?? '无'}（${rerun.basis.adoptionClaimCode ?? '无'}）` }));
      if (rerun.blockedReason) card.append(h('p', { class: 'warning-text', text: `阻断原因：${rerun.blockedReason}` }));
      if (rerun.visitId) card.append(h('p', { text: `复跑保存访问：${rerun.visitId.slice(0, 8)}（${rerun.status}）` }));

      const actions = h('div', { class: 'submission-actions' });
      if (rerun.status !== '已完成' && rerun.status !== '已结束') {
        actions.append(button(rerun.status === '复跑中' ? '继续并完成本次复跑' : '开始复跑', () => {
          const gate = store.prepareRerunStart(rerun.id);
          if (!gate.ok) {
            atlasSay(gate.reason);
            const local = card.querySelector('.rerun-gate-error');
            if (local) local.remove();
            card.append(h('p', { class: 'warning-text rerun-gate-error', text: gate.reason }));
            return;
          }
          const started = captureApi.beginRerunCapture?.({ rerunId: rerun.id, order: gate.order, comparisonCode: cmp.code });
          if (started === false) {
            atlasSay('已有一次测量正在记录，请先保存当前测量。');
            return;
          }
          store.markRerunRunning(rerun.id);
          atlasSay(`复跑 ${rerun.code} 已按原结论次序开始；请在“访问测量”里实际操作并保存。`);
          refresh();
        }, { variant: 'primary', testid: 'start-rerun', id: rerun.id }));

        if (store.activeConfirmation(cmp)) {
          actions.append(button('按重新确认的实见继续原领取', () => {
            try {
              store.resumeRerunWithConfirmation(rerun.id, { actor: currentActor() });
              atlasSay(`原复跑领取 ${rerun.code} 已改挂最新生效确认，可以在原领取下继续。`);
              refresh();
            } catch (error) { atlasSay(error.message); }
          }, { testid: 'resume-rerun' }));
        }

        actions.append(button('结束原领取，从关联新比较重新领取', () => {
          try {
            store.endRerun(rerun.id);
            const linked = store.createLinkedComparison({ sourceComparisonId: cmp.id, actor: currentActor() });
            const newRerun = store.createRerun({ comparisonId: linked.id, actor: currentActor() });
            activeComparisonId = linked.id;
            navSelect.value = linked.id;
            renderNav();
            pendingScrollId = `cmp-card-${linked.id}`;
            atlasSay(`原领取 ${rerun.code} 已结束；已从明确关联的新比较 ${linked.code} 重新领取复跑 ${newRerun.code}。`);
            refresh();
          } catch (error) { atlasSay(error.message); }
        }, { variant: 'danger', className: 'btn-small', testid: 'end-rerun-link' }));
      }
      card.append(actions);
      block.append(card);
    }
    return block;
  }

  function renderClaimSummary(cmp) {
    const brief = store.reclaimBrief(cmp.id);
    const wrap = h('div', { class: 'workflow-block claim-summary-block' });
    wrap.append(h('h4', { text: `补测领取（${brief.claimCount} 次）` }));

    if (brief.acceptedForCurrentCondition.length) {
      const items = brief.acceptedForCurrentCondition.map(({ claim, submission }) =>
        `${claim.code}/${submission.code}（${submission.condition}，${submission.observer}）`).join('；');
      wrap.append(h('p', { class: 'reclaim-ok', text: `旧对核对：原已受理的结果可查回 —— ${items}。再次领取不会退回这些真正的补测。` }));
    } else if (brief.accepted.length) {
      const items = brief.accepted.map(({ claim, submission }) =>
        `${claim.code}/${submission.code}（${submission.condition}）`).join('；');
      wrap.append(h('p', { class: 'reclaim-warn', text: `旧对核对：已有受理结果 ${items}，但条件不同于本次“${cmp.condition}”；该侧尚缺本次证明，可再次领取。` }));
    } else {
      wrap.append(h('p', { class: 'reclaim-missing', text: `旧对核对：该缺图侧尚缺“${cmp.condition}”下的本次证明。` }));
    }

    const claimBtn = button(brief.claimCount ? '再次领取补测（原受理结果仍可查）' : '领取缺图补测', () => {
      try {
        const claim = store.claimSupplement({ comparisonId: cmp.id, actor: currentActor(), tabId });
        atlasSay(`已领取补测编号 ${claim.code}（${claim.claimedBy}，标签 ${store.tabShort(claim.tabId)}）。可在下方“已领取补测台账”或按编号补交结果。`);
        pendingScrollId = 'claim-ledger-title';
        refresh();
        document.getElementById('claim-ledger-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (error) { atlasSay(error.message); }
    }, { variant: 'primary', testid: 'claim-supplement', id: cmp.id });
    wrap.append(claimBtn);

    const claims = store.loadLedger().claims.filter(claim => claim.comparisonId === cmp.id);
    if (claims.length) {
      wrap.append(h('div', { class: 'claim-code-chips' }, ...claims.map(claim =>
        button(claim.code, () => {
          document.getElementById(`claim-card-${claim.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          claimCardHighlight(claim.id);
        }, { className: 'claim-code-chip', title: `查看已领取补测 ${claim.code}` }))));
    }
    return wrap;
  }

  let highlightTimer = null;
  function claimCardHighlight(claimId) {
    const node = document.getElementById(`claim-card-${claimId}`);
    if (!node) return;
    node.classList.add('card-highlight');
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => node.classList.remove('card-highlight'), 2400);
  }

  function renderComparison(cmp) {
    const card = h('article', {
      class: `comparison-card ${cmp.linkedFromComparisonId ? 'is-linked' : ''} status-${cmp.status}`,
      id: `cmp-card-${cmp.id}`,
      dataset: { comparisonId: cmp.id, code: cmp.code },
    });

    const header = h('header', { class: 'cmp-card-header' });
    header.append(h('h3', {}, `${cmp.code} · ${cmp.title}`));
    const chips = h('div', { class: 'cmp-chips' });
    chips.append(badge(cmp.status, cmp.status === '已结清' ? 'ok' : cmp.status === '确认已撤销' ? 'danger' : 'plain'));
    chips.append(badge(`条件 ${cmp.condition}`, 'condition'));
    if (cmp.missingSide && cmp.missingSide !== null) {
      chips.append(badge(cmp.missingSide === 'both' ? '两侧缺图' : `缺图侧：${cmp.missingSide === 'left' ? '第一份' : '第二份'}`, 'missing'));
    }
    if (cmp.linkedFromCode) chips.append(badge(`关联自 ${cmp.linkedFromCode}`, 'link'));
    header.append(chips);
    card.append(header);

    if (cmp.linkedFromCode) {
      const backBtn = button(`回查原比较 ${cmp.linkedFromCode}`, () => {
        const source = store.getComparison(cmp.linkedFromComparisonId);
        if (source) {
          activeComparisonId = source.id;
          navSelect.value = source.id;
          renderNav();
          pendingScrollId = `cmp-card-${source.id}`;
          refresh();
        }
      }, { className: 'btn-small', testid: 'back-to-source' });
      card.append(h('p', { class: 'linked-banner' }, `本比较是明确关联的新比较，指回原比较 ${cmp.linkedFromCode}；新证据不会被投递到其它山脊对。`, backBtn));
    }

    card.append(h('div', { class: 'pair-grid' }, sideCard(cmp, 'left'), sideCard(cmp, 'right')));
    card.append(renderClaimSummary(cmp));
    card.append(renderConfirmationBlock(cmp));
    card.append(renderAdoptionBlock(cmp));
    card.append(renderRerunBlock(cmp));

    // 采用轨迹：从原比较可查到每次领取、回传、受理、确认、采用/替换、撤销与复跑。
    if (cmp.trace?.length) {
      card.append(h('details', { class: 'history-details trace-details', open: '' },
        h('summary', { text: `原比较采用与处理轨迹（${cmp.trace.length} 条）` }),
        h('ol', { class: 'trace-list trace-ol' }, ...cmp.trace.map(entry => h('li', {
          class: /采用|撤销|确认|领取复跑/.test(entry.action) ? 'trace-key' : '',
          text: `${store.formatTime(entry.at)} · ${entry.actor} · ${entry.action}${entry.detail ? ` — ${entry.detail}` : ''}`,
        })))));
    }
    return card;
  }

  function renderCards() {
    const ledger = store.loadLedger();
    if (!ledger.comparisons.length) {
      cardsHost.replaceChildren(h('p', { class: 'empty-hint', text: '还没有并排对照。先在上方选择两份访问记录建立对照；保存复跑后也可直接点“并排复核这两次测量”。' }));
      return;
    }
    cardsHost.replaceChildren(...ledger.comparisons.map(renderComparison));
  }

  // ---------- 补测台账卡片 ----------

  function renderClaimCard(claim) {
    const cmp = store.getComparison(claim.comparisonId);
    const segment = cmp?.segment ?? '北坡';
    const card = h('article', {
      class: 'claim-card',
      id: `claim-card-${claim.id}`,
      dataset: { claimId: claim.id, code: claim.code, comparisonId: claim.comparisonId },
    });

    const head = h('header', { class: 'claim-card-head' });
    head.append(h('h4', {}, `补测编号 ${claim.code}`));
    head.append(badge(claim.status, claim.status === '已采用' ? 'adopted' : claim.status === '已结束' ? 'danger' : 'plain'));
    card.append(head);
    card.append(h('p', { class: 'claim-meta', text: `原比较：${claim.comparisonCode}（${segment}）｜领取人：${claim.claimedBy}｜标签：${store.tabShort(claim.tabId)}｜领取时间：${store.formatTime(claim.claimedAt)}` }));

    const backBtn = button(`回查原比较 ${claim.comparisonCode}`, () => {
      activeComparisonId = claim.comparisonId;
      navSelect.value = claim.comparisonId;
      renderNav();
      pendingScrollId = `cmp-card-${claim.comparisonId}`;
      refresh();
    }, { className: 'btn-small', testid: 'claim-back-comparison' });
    card.append(backBtn);

    // 已有提交（只读事实 + 图）
    if (claim.submissions.length) {
      const subList = h('div', { class: 'claim-submissions' });
      for (const submission of claim.submissions) {
        const row = h('div', { class: `claim-submission kind-${submission.kind}` });
        const stateText = submission.kind === 'real-view'
          ? `${submission.code} 真实图结果｜条件 ${submission.condition}｜${submission.status}｜${store.chartStateLabel({ viewed: true, state: submission.observation?.retransmitted ? 'transferred' : 'cached', bytes: submission.observation?.transferredBytes ?? 0 })}`
          : `${submission.code} 概要回执（只到概要，当时没有看图）｜${submission.status}｜${submission.note}`;
        row.append(h('p', { class: 'claim-submission-text', text: stateText }));
        if (submission.kind === 'real-view' && submission.observation?.chartViewed) {
          chartUrlFor(segment).then(url => {
            const figure = chartFigure(segment, submission.observation.chartUrl || url, `${segment}实见图 ${submission.code}`, { small: true });
            row.append(figure);
          }).catch(() => {});
        }
        subList.append(row);
      }
      card.append(subList);
    } else {
      card.append(h('p', { class: 'hint', text: '已领取，尚未交回任何回执或实见。' }));
    }

    // 领取人在本卡片内继续操作
    const condSelect = h('select', { class: 'claim-condition-select', 'aria-label': `${claim.code} 观察条件` }, ...conditionOptions(store.DEFAULT_CONDITION));
    const receiptBtn = button('保存只到概要的回执', () => {
      try {
        const receipt = store.saveSummaryReceipt(claim.code, { actor: currentActor() });
        atlasSay(`${claim.code} 已保存只到概要的回执 ${receipt.code}：当时没有看图。`);
        refresh();
      } catch (error) { atlasSay(error.message); }
    }, { testid: 'save-receipt' });

    const stage = h('span', { class: 'chart-stage claim-chart-stage' });
    let inlineDraft = null;
    const openChartBtn = button('打开对应高程详图并准备实见', () => {
      stage.replaceChildren(h('span', { class: 'stage-status', text: `正在读取${segment}高程图，开始传输…` }));
      chartUrlFor(segment).then(url => {
        const started = performance.now();
        const img = mountStageImage(stage, url, segment, image => {
          const facts = readChartTransfer(url, started);
          inlineDraft = { observation: { segment, summaryViewed: true, chartViewed: true, chartUrl: url, ...facts } };
          stage.append(h('span', { class: 'stage-status stage-ok', text: `已实际看到${segment}高程详图：${facts.retransmitted ? `本次重新传输 ${facts.transferredBytes} 字节` : '命中缓存，零新增下载（有看图但没重新传输）'}。` }));
          submitInlineBtn.disabled = false;
        }, () => stage.replaceChildren(h('span', { class: 'stage-status status-error', text: '高程详图暂时无法读取' })));
      }).catch(error => stage.replaceChildren(h('span', { class: 'stage-status status-error', text: error.message })));
    }, { testid: 'open-claim-chart' });

    const submitInlineBtn = button('回传这份实见结果', () => {
      if (!inlineDraft) { atlasSay('请先打开并实际看到高程详图。'); return; }
      try {
        const submission = store.submitRealView(claim.code, {
          condition: condSelect.value, source: 'claim-card-inline', observation: inlineDraft.observation, actor: currentActor(),
        });
        atlasSay(`${claim.code} 的实见 ${submission.code} 已回传（条件 ${submission.condition}），请在原比较卡片里做在场确认/受理。`);
        refresh();
      } catch (error) { atlasSay(error.message); }
    }, { variant: 'primary', disabled: true, testid: 'submit-inline-real' });

    const claimVisitSelect = h('select', { class: 'claim-visit-select', 'aria-label': `${claim.code} 选用已保存访问` },
      h('option', { value: '', text: '— 选用已保存访问 —' }),
      ...store.loadVisits().map(record => h('option', { value: record.id, text: visitLabel(record) })));
    const submitVisitBtn = button('用已保存访问补交', () => {
      if (!claimVisitSelect.value) { atlasSay('请先在下拉里选择一条已保存访问。'); return; }
      try {
        const submission = store.submitRealView(claim.code, { visitId: claimVisitSelect.value, condition: condSelect.value, source: 'claim-card-visit', actor: currentActor() });
        atlasSay(submission.kind === 'real-view'
          ? `${claim.code} 已按原领取补交真实图结果 ${submission.code}（${submission.condition}，来自访问 ${submission.visitId?.slice(0, 8)}）。`
          : `${claim.code} 选中的访问没有${segment}详图观察，已按概要回执 ${submission.code} 保存。`);
        refresh();
      } catch (error) { atlasSay(error.message); }
    }, { testid: 'submit-claim-visit' });

    card.append(h('div', { class: 'claim-actions' },
      h('label', { class: 'inline-label' }, '观察条件 ', condSelect),
      receiptBtn, openChartBtn, submitInlineBtn));
    card.append(stage);
    card.append(h('div', { class: 'claim-actions' }, claimVisitSelect, submitVisitBtn));
    return card;
  }

  function mountStageImage(stage, url, segment, onLoad, onError) {
    const img = new Image();
    img.className = 'atlas-chart stage-chart';
    img.alt = `${segment}高程详图`;
    img.addEventListener('load', () => onLoad?.(img));
    img.addEventListener('error', () => onError?.());
    img.src = url;
    const oldStatus = stage.querySelector('.stage-status');
    stage.replaceChildren();
    stage.append(img);
    if (oldStatus) { /* status replaced by caller via append after load */ }
    return img;
  }

  function renderLedger() {
    const claims = store.loadLedger().claims;
    if (!claims.length) {
      ledgerHost.replaceChildren(h('p', { class: 'empty-hint', text: '还没有已领取的补测。先在某个缺图对照卡片上点击“领取缺图补测”。' }));
      return;
    }
    ledgerHost.replaceChildren(...claims.map(renderClaimCard));
  }

  function refresh() {
    fillVisitSelects();
    renderNav();
    renderCards();
    renderLedger();
    if (pendingScrollId) {
      const target = document.getElementById(pendingScrollId);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      pendingScrollId = null;
    }
  }

  store.onChange(() => refresh());

  // ---------- 全局“按编号补交”表单 ----------

  function resolveCodeClaim() {
    const code = codeInput.value.trim();
    if (!code) { codeSay('请输入要补交的补测编号，例如 BC-20261211-0001。', true); return null; }
    const claim = store.getClaim(code);
    if (!claim) { codeSay(`找不到编号为 ${code} 的已领取补测；请先从缺图原比较领取，或核对编号。`, true); return null; }
    return claim;
  }

  codeSubmitVisit?.addEventListener('click', () => {
    const claim = resolveCodeClaim();
    if (!claim) return;
    if (!codeVisitSelect.value) { codeSay('请选择一条已保存访问。', true); return; }
    try {
      const submission = store.submitRealView(claim.code, {
        visitId: codeVisitSelect.value,
        condition: codeCondition.value,
        source: 'code-form',
        actor: currentActor(),
      });
      codeSay(submission.kind === 'real-view'
        ? `已按 ${claim.code} 补交实见 ${submission.code}（条件 ${submission.condition}），绑定原比较 ${claim.comparisonCode}。`
        : `所选访问没有对应详图观察，已作为概要回执 ${submission.code} 存入 ${claim.code}。`);
      atlasSay(codeFormStatus.textContent);
      refresh();
    } catch (error) { codeSay(error.message, true); }
  });

  codeOpenChart?.addEventListener('click', () => {
    const claim = resolveCodeClaim();
    if (!claim) return;
    const cmp = store.getComparison(claim.comparisonId);
    const segment = cmp?.segment ?? '北坡';
    codeInlineDraft = null;
    codeSubmitInline.disabled = true;
    codeStage.replaceChildren(h('span', { class: 'stage-status', text: `按 ${claim.code} 打开${segment}高程详图，图开始传输…` }));
    chartUrlFor(segment).then(url => {
      const started = performance.now();
      const img = new Image();
      img.className = 'atlas-chart stage-chart';
      img.alt = `${segment}高程详图`;
      img.addEventListener('load', () => {
        const facts = readChartTransfer(url, started);
        codeInlineDraft = { claimCode: claim.code, observation: { segment, summaryViewed: true, chartViewed: true, chartUrl: url, ...facts } };
        codeStage.replaceChildren(img, h('span', {
          class: 'stage-status stage-ok',
          text: `已实际看到${segment}高程详图：${facts.retransmitted ? `本次传输 ${facts.transferredBytes} 字节` : '缓存命中，零新增下载（有看图但没重新传输）'}。可回传。`,
        }));
        codeSubmitInline.disabled = false;
        codeSay(`图已实际显示，请点击“回传这份实见结果”提交到 ${claim.code}。`);
      });
      img.addEventListener('error', () => codeStage.replaceChildren(h('span', { class: 'stage-status status-error', text: '高程详图暂时无法读取' })));
      img.src = url;
      codeStage.append(img);
    }).catch(error => codeSay(error.message, true));
  });

  codeSubmitInline?.addEventListener('click', () => {
    if (!codeInlineDraft) { codeSay('请先按编号打开并实际看到高程详图。', true); return; }
    try {
      const submission = store.submitRealView(codeInlineDraft.claimCode, {
        condition: codeCondition.value,
        source: 'code-form-inline',
        observation: codeInlineDraft.observation,
        actor: currentActor(),
      });
      codeSay(`已按原补测编号 ${codeInlineDraft.claimCode} 回传实见 ${submission.code}（条件 ${submission.condition}）。`);
      atlasSay(codeFormStatus.textContent);
      codeInlineDraft = null;
      codeSubmitInline.disabled = true;
      refresh();
    } catch (error) { codeSay(error.message, true); }
  });

  // 初始渲染
  fillVisitSelects();
  renderNav();
  renderCards();
  renderLedger();

  return { refresh };
}
