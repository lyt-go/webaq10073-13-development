import { createMeasurementPanel } from './desk-measurements.js';
import { createReviewPanel } from './desk-review.js';
import * as atlasStore from './desk-store.js';

// 便于自检与外部核验读取同一份领域台账（业务逻辑仍全部在 desk-store）。
window.DeskAtlas = { store: atlasStore };

const capture = createMeasurementPanel();
// 并排复核 / 补测工作流需要在“接手人按原领取复跑”时驱动采集面板。
createReviewPanel(capture);

const profile = document.querySelector('#profile');
const status = document.querySelector('#profile-status');

document.querySelector('#open').addEventListener('click', async () => {
  status.textContent = '正在读取沿线剖面';
  try {
    const { renderProfile } = await import('./profile.js');
    renderProfile(profile, capture.recordView);
    capture.recordView({ section: '沿线剖面', view: '路线列表' });
    status.textContent = '已打开沿线剖面';
  } catch {
    status.textContent = '沿线剖面暂时无法读取';
  }
});
