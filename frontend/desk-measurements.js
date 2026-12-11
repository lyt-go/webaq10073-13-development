import {
  loadVisits,
  appendVisit,
  attachRerunVisit,
  describeVisit,
  chartStateLabel,
  visitOrderText,
  operatorName,
} from './desk-store.js';
import { readChartTransfer } from './desk-segments/registry.js';

const storageKey = 'bundle-audit-desk:route-visits'; // 保留旧键名以兼容已有数据

function loadRecords() {
  return loadVisits();
}

function buildElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function readResources(startedAt) {
  return performance.getEntriesByType('resource')
    .filter(entry => entry.startTime >= startedAt)
    .map(entry => ({
      path: new URL(entry.name).pathname,
      kind: entry.initiatorType,
      startedAt: Math.round(entry.startTime - startedAt),
      elapsed: Math.round(entry.duration),
      bytes: entry.transferSize,
    }));
}

function shortId(id) {
  return String(id ?? '').slice(0, 8);
}

export function createMeasurementPanel() {
  const start = document.querySelector('#capture-start');
  const stop = document.querySelector('#capture-stop');
  const status = document.querySelector('#capture-status');
  const measurements = document.querySelector('#measurements');
  const review = document.querySelector('#review-result');
  const operatorInput = document.querySelector('#operator-name');
  const conditionSelect = document.querySelector('#capture-condition');
  const layoutShifts = [];
  let capture = null;
  if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
    new PerformanceObserver(list => layoutShifts.push(...list.getEntries()))
      .observe({ type: 'layout-shift', buffered: true });
  }

  function currentActor() {
    return (operatorInput?.value || '').trim() || operatorName();
  }

  function currentCondition() {
    return conditionSelect?.value || '常规观察';
  }

  function showDetails(record) {
    const body = document.createElement('ol');
    for (const entry of record.resources) {
      body.append(buildElement('li', `${entry.path}：${entry.bytes} 字节，${entry.startedAt} ms 发出，耗时 ${entry.elapsed} ms`));
    }
    const order = record.views.map(view => `${view.section} ${view.view}`).join('、');

    // 历史明细里附带已看过的高程图；URL 与首次打开完全一致，
    // 同一文档再次挂载命中缓存，不会重新下载。
    const charts = document.createElement('div');
    charts.className = 'detail-charts';
    const facts = describeVisit(record);
    for (const [segmentName, fact] of Object.entries(facts)) {
      if (!fact.viewed) continue;
      const figure = document.createElement('figure');
      figure.className = 'detail-chart';
      const caption = buildElement('figcaption', `${segmentName}高程详图 · ${chartStateLabel(fact)}`);
      if (fact.chartUrl) {
        const img = new Image();
        img.alt = `${segmentName}高程详图`;
        img.className = 'atlas-chart';
        img.src = fact.chartUrl;
        figure.append(img);
      }
      figure.append(caption);
      charts.append(figure);
    }

    review.replaceChildren(
      buildElement('h3', '本次测量明细'),
      buildElement('p', `查看顺序：${order || '没有成功打开的内容'}`),
      buildElement('p', `值班人：${record.actor || '值班人'} · 观察条件：${record.condition || '常规观察'} · 记录 ${shortId(record.id)}`),
      buildElement('p', `布局位移：${record.shiftScore.toFixed(3)}`),
      body,
      charts,
    );
  }

  function recordBadge(record, segmentName = '北坡') {
    const fact = describeVisit(record)[segmentName];
    const badge = buildElement('span', `北坡图：${chartStateLabel(fact)}`);
    badge.className = `chart-badge chart-badge-${fact.state}`;
    return badge;
  }

  function showRecords() {
    const records = loadRecords();
    if (!records.length) {
      measurements.replaceChildren(buildElement('p', '还没有保存的测量'));
      return;
    }
    const rows = records.map(record => {
      const row = buildElement('div', '');
      row.className = 'measurement-row';
      const summary = buildElement('div', '');
      summary.className = 'measurement-summary';
      summary.append(buildElement('strong', `${record.viewport} · ${record.views.length} 次查看 · ${record.resources.length} 个资源`));
      const meta = buildElement('span', ` · ${record.actor || '值班人'} · ${record.condition || '常规观察'} · ${shortId(record.id)}`);
      meta.className = 'measurement-meta';
      summary.append(meta);
      const orderLine = buildElement('div', `顺序：${visitOrderText(record)}`);
      orderLine.className = 'measurement-order';
      summary.append(orderLine, recordBadge(record));
      row.append(summary);

      const actions = document.createElement('div');
      actions.className = 'measurement-actions';

      const inspect = buildElement('button', '查看请求明细');
      inspect.type = 'button';
      inspect.dataset.testid = 'inspect-record';
      inspect.addEventListener('click', () => showDetails(record));

      const compare = buildElement('button', '并排复核');
      compare.type = 'button';
      compare.dataset.testid = 'row-compare';
      compare.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('desk:locate-record', { detail: { recordId: record.id } }));
      });

      const repeat = buildElement('button', '按此记录复跑');
      repeat.type = 'button';
      repeat.dataset.testid = 'repeat-record';
      repeat.addEventListener('click', () => begin(record));

      actions.append(inspect, compare, repeat);
      row.append(actions);
      return row;
    });
    measurements.replaceChildren(...rows);
  }

  function begin(previous = null) {
    if (capture) return;
    capture = {
      startedAt: performance.now(),
      viewport: `${window.innerWidth} × ${window.innerHeight}`,
      views: [],
      chartEvents: [],
      previous,
      rerunContext: null,
      actor: currentActor(),
      condition: currentCondition(),
    };
    start.disabled = true;
    stop.disabled = false;
    const order = previous?.views.map(view => `${view.section} ${view.view}`).join('、');
    status.textContent = previous ? `正在复跑。请按原次序查看：${order || '原测量没有成功查看'}` : '已开始记录，请操作路线';
  }

  /**
   * 供并排复核面板调用：接手人按某份原比较的原结论领取复跑后，
   * 直接进入测量记录状态，并把保存的访问回挂到复跑领取。
   */
  function beginRerunCapture({ rerunId, order, comparisonCode } = {}) {
    if (capture) {
      status.textContent = '已有一次测量正在记录，请先保存或停止后再开始复跑';
      return false;
    }
    capture = {
      startedAt: performance.now(),
      viewport: `${window.innerWidth} × ${window.innerHeight}`,
      views: [],
      chartEvents: [],
      previous: null,
      rerunContext: { rerunId, comparisonCode },
      actor: currentActor(),
      condition: currentCondition(),
    };
    start.disabled = true;
    stop.disabled = false;
    status.textContent = `正在按原结论复跑（${comparisonCode ?? '原比较'} / ${rerunId ? shortId(rerunId) : ''}）。请按原次序查看：${order || '沿线剖面各路段'}`;
    document.querySelector('#capture-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }

  start.addEventListener('click', () => begin());
  stop.addEventListener('click', () => {
    if (!capture) return;
    const { startedAt, viewport, views, previous, chartEvents, rerunContext } = capture;
    const actor = currentActor();
    const condition = currentCondition();

    // 为每个图观察补齐本次捕获窗口内的真实传输事实。
    const enrichedChartEvents = chartEvents.map(event => {
      if (event.transfer) return event;
      const transfer = event.chartUrl ? readChartTransfer(event.chartUrl, startedAt) : null;
      return { ...event, ...(transfer ?? {}) };
    });

    const record = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      previousId: previous?.id ?? null,
      rerunId: rerunContext?.rerunId ?? null,
      comparisonCode: rerunContext?.comparisonCode ?? null,
      viewport,
      actor,
      condition,
      views,
      chartEvents: enrichedChartEvents,
      resources: readResources(startedAt),
      shiftScore: layoutShifts.filter(entry => entry.startTime >= startedAt)
        .reduce((sum, entry) => sum + entry.value, 0),
    };
    try {
      appendVisit(record);
    } catch {
      status.textContent = '测量未能保存，请释放本地存储空间后再试';
      return;
    }
    capture = null;
    start.disabled = false;
    stop.disabled = true;
    status.textContent = `已保存 ${record.resources.length} 个资源的测量（${shortId(record.id)}）`;

    if (rerunContext?.rerunId) {
      try {
        attachRerunVisit(rerunContext.rerunId, record.id);
        status.textContent += `；已回挂复跑领取 ${shortId(rerunContext.rerunId)}`;
      } catch (error) {
        status.textContent += `；复跑回挂失败：${error.message}`;
      }
    }

    if (previous) {
      const matches = JSON.stringify(previous.views) === JSON.stringify(views);
      const message = matches ? '本次复跑查看顺序与原记录一致' : '本次复跑查看顺序与原记录不同';
      const pairButton = buildElement('button', '并排复核这两次测量');
      pairButton.type = 'button';
      pairButton.dataset.testid = 'compare-rerun-pair';
      pairButton.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('desk:compare-pair', {
          detail: { leftRecordId: previous.id, rightRecordId: record.id },
        }));
      });
      review.replaceChildren(buildElement('p', message), pairButton);
    }
    showRecords();
  });

  // 其它标签页写入访问后同步列表。
  window.addEventListener('storage', event => {
    if (event.key === storageKey) showRecords();
  });

  showRecords();
  return {
    recordView: (view, meta) => {
      if (!capture) return;
      capture.views.push(view);
      if (meta?.chartUrl) {
        capture.chartEvents.push({ section: view.section, view: view.view, chartUrl: meta.chartUrl, at: performance.now() });
      }
    },
    begin,
    beginRerunCapture,
    showVisitDetails: showDetails,
    refresh: showRecords,
  };
}
