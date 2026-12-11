// 路线图册的三段观察路线元数据。
// profile.js（沿线剖面）与 desk-review.js（并排复核 / 补测）共用同一份定义，
// 保证段落名称、里程与高程图资源解析始终一致。

export const SEGMENTS = [
  {
    id: 'north',
    name: '北坡',
    start: 116,
    finish: 238,
    rangeText: '116 至 238 米',
    // 用于在资源记录里匹配高程图请求（开发环境是 /desk-segments/north.png，
    // 生产构建后是 /assets/north-<hash>.png）。
    assetPattern: /(?:^|\/)north(?:-[A-Za-z0-9_]+)?\.png$/i,
    load: () => import('./north.js'),
  },
  {
    id: 'ridge',
    name: '山脊',
    start: 238,
    finish: 351,
    rangeText: '238 至 351 米',
    assetPattern: /(?:^|\/)ridge(?:-[A-Za-z0-9_]+)?\.png$/i,
    load: () => import('./ridge.js'),
  },
  {
    id: 'valley',
    name: '东谷',
    start: 351,
    finish: 127,
    rangeText: '351 至 127 米',
    assetPattern: /(?:^|\/)valley(?:-[A-Za-z0-9_]+)?\.png$/i,
    load: () => import('./valley.js'),
  },
];

export const OBSERVATION_CONDITIONS = ['常规观察', '逆光观察', '雨后观察', '雾中观察'];

export function findSegment(nameOrId) {
  return SEGMENTS.find(segment => segment.name === nameOrId || segment.id === nameOrId) ?? null;
}

const moduleCache = new Map();
const chartUrlCache = new Map();

/** 加载段落模块（模块图本身被浏览器缓存，重复调用不会重新传输）。 */
export function loadSegmentModule(segmentName) {
  const segment = findSegment(segmentName);
  if (!segment) return Promise.reject(new Error(`未知路段：${segmentName}`));
  if (!moduleCache.has(segment.id)) {
    moduleCache.set(segment.id, segment.load());
  }
  return moduleCache.get(segment.id);
}

/** 取得某路段高程详图的最终 URL（Vite 开发 / 生产构建各自解析）。 */
export async function chartUrlFor(segmentName) {
  const segment = findSegment(segmentName);
  if (!segment) throw new Error(`未知路段：${segmentName}`);
  if (!chartUrlCache.has(segment.id)) {
    const mod = await loadSegmentModule(segment.name);
    chartUrlCache.set(segment.id, mod.chart);
  }
  return chartUrlCache.get(segment.id);
}

/**
 * 把高程详图挂载到容器中。
 * 始终使用同一个已解析 URL、不加时间戳/查询串：同一文档内第一次真实传输之后，
 * 再次打开、改选历史记录、回查对照都命中图片缓存，不会重新下载高程图。
 * 返回创建的 Image 元素，调用方可监听 load/error 记录实见事实。
 */
export function mountChartImage(container, url, { alt } = {}) {
  const image = new Image();
  image.src = url;
  image.alt = alt ?? `${findSegmentNameByUrl(url) ?? '路段'}高程详图`;
  image.className = 'atlas-chart';
  container.replaceChildren(image);
  return image;
}

function findSegmentNameByUrl(url) {
  const path = new URL(url, window.location.href).pathname;
  return SEGMENTS.find(segment => segment.assetPattern.test(path))?.name ?? null;
}

/** 读取某次图片加载对应的资源计时事实（缓存命中时 transferSize 为 0 或没有新条目）。 */
export function readChartTransfer(url, sinceStartTime) {
  const entries = performance
    .getEntriesByType('resource')
    .filter(entry => entry.name === url && entry.startTime >= (sinceStartTime ?? 0) - 1)
    .sort((a, b) => a.startTime - b.startTime);
  const last = entries[entries.length - 1];
  if (!last) {
    return { transferredBytes: 0, encodedBytes: 0, resourceCount: 0, retransmitted: false, cached: true };
  }
  const transferred = Number(last.transferSize) || 0;
  const encoded = Number(last.encodedBodySize) || 0;
  return {
    transferredBytes: transferred,
    encodedBytes: encoded,
    resourceCount: entries.length,
    // 真正重新传输了图片主体（缓存再验证的 304 只有几百字节响应头）。
    retransmitted: transferred > 1000 || encoded > 1000 && transferred > 0,
    cached: transferred === 0,
  };
}
