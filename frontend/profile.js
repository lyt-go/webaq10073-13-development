import { SEGMENTS, mountChartImage } from './desk-segments/registry.js';

function textElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function action(text, run) {
  const button = textElement('button', text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

export function renderProfile(container, recordView) {
  const list = document.createElement('ol');
  const detail = document.createElement('div');
  detail.className = 'profile-detail';
  detail.setAttribute('aria-live', 'polite');

  for (const section of SEGMENTS) {
    const row = textElement('li', `${section.name}：${section.start} 至 ${section.finish} 米 `);
    row.append(action(`查看${section.name}`, async () => {
      detail.replaceChildren(textElement('p', `正在读取${section.name}`));
      try {
        const { description, chart } = await section.load();
        const heading = textElement('h3', section.name);
        const summary = textElement('p', description);
        const graphic = document.createElement('div');
        graphic.className = 'profile-chart-graphic';
        const showChart = action('打开高程详图', () => {
          const image = mountChartImage(graphic, chart, { alt: `${section.name}高程详图` });
          image.addEventListener('load', () => {
            // 只在图片真正加载完成（含缓存命中）后记录“高程详图”查看。
            recordView({ section: section.name, view: '高程详图' }, { chartUrl: chart });
          });
          image.addEventListener('error', () => {
            graphic.replaceChildren(textElement('p', '高程详图暂时无法读取'));
          });
        });
        const closeChart = action('收起高程详图', () => graphic.replaceChildren());
        detail.replaceChildren(heading, summary, showChart, closeChart, graphic);
        recordView({ section: section.name, view: '路段概要' });
      } catch {
        detail.replaceChildren(textElement('p', `${section.name}暂时无法读取`));
      }
    }));
    list.append(row);
  }
  container.replaceChildren(list, detail);
}
