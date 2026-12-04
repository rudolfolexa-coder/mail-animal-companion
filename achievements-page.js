async function render() {
  const data = await achvGetData();
  const unlockedIds = new Set(Object.keys(data.achv_unlocked));

  const totalCount = ACHIEVEMENTS.length;
  const unlockedCount = ACHIEVEMENTS.filter((a) => unlockedIds.has(a.id)).length;
  document.getElementById('overall-fill').style.width = `${Math.round((unlockedCount / totalCount) * 100)}%`;
  document.getElementById('overall-text').textContent = `${unlockedCount} / ${totalCount} unlocked`;

  const grids = {
    collector: document.getElementById('collector-grid'),
    daily: document.getElementById('daily-grid'),
    weekly: document.getElementById('weekly-grid'),
    total: document.getElementById('total-grid'),
    milestone: document.getElementById('milestone-grid')
  };

  const today = achvTodayKey();
  const weekStart = achvWeekStartKey();
  const dailyCount = data.achv_daily.date === today ? data.achv_daily.count : 0;
  const weeklyCount = data.achv_weekly.weekStart === weekStart ? data.achv_weekly.count : 0;
  const lifetimeCount = data.achv_total.count;

  ACHIEVEMENTS.forEach((a) => {
    const unlocked = unlockedIds.has(a.id);
    const card = document.createElement('div');
    card.className = 'badge ' + (unlocked ? 'unlocked' : 'locked');

    let progressHtml = '';
    if (a.category === 'collector') {
      const theme = SEND_FX_THEMES[a.theme];
      const total = theme.actions.send.messages.length + theme.actions.schedule.messages.length;
      const bucket = (data.achv_seen[a.theme] && data.achv_seen[a.theme][a.source]) || {};
      const seenCount = Math.min(total, (bucket.send || []).length + (bucket.schedule || []).length);
      const pct = Math.round((seenCount / total) * 100);
      progressHtml = `
        <div class="badge-progress"><div class="badge-progress-fill" style="width:${pct}%"></div></div>
        <div class="badge-progress-text">${seenCount}/${total} messages heard</div>`;
    } else if (a.category === 'milestone') {
      if (a.kind === 'count') {
        const otherUnlockedCount = Object.keys(data.achv_unlocked).filter((id) => id !== a.id).length;
        const count = unlocked ? a.threshold : Math.min(a.threshold, otherUnlockedCount);
        const pct = Math.round((count / a.threshold) * 100);
        progressHtml = `
          <div class="badge-progress"><div class="badge-progress-fill" style="width:${pct}%"></div></div>
          <div class="badge-progress-text">${count}/${a.threshold} unlocked</div>`;
      } else {
        const pct = unlocked ? 100 : 0;
        progressHtml = `
          <div class="badge-progress"><div class="badge-progress-fill" style="width:${pct}%"></div></div>
          <div class="badge-progress-text">${unlocked ? 'Unlocked' : 'Not yet'}</div>`;
      }
    } else {
      const currentCount = a.category === 'daily' ? dailyCount : a.category === 'weekly' ? weeklyCount : lifetimeCount;
      const count = unlocked ? a.threshold : Math.min(a.threshold, currentCount);
      const pct = Math.round((count / a.threshold) * 100);
      const period = a.category === 'daily' ? 'today' : a.category === 'weekly' ? 'this week' : 'total';
      progressHtml = `
        <div class="badge-progress"><div class="badge-progress-fill" style="width:${pct}%"></div></div>
        <div class="badge-progress-text">${count}/${a.threshold} ${period}</div>`;
    }

    const unlockedDateHtml = unlocked
      ? `<div class="badge-unlocked-date">Unlocked ${new Date(data.achv_unlocked[a.id]).toLocaleDateString()}</div>`
      : '';

    card.innerHTML = `
      <div class="badge-icon"><img src="${chrome.runtime.getURL(a.icon)}" alt=""></div>
      <div class="badge-name">${a.name}</div>
      <div class="badge-desc">${a.description}</div>
      ${progressHtml}
      ${unlockedDateHtml}
    `;

    grids[a.category].appendChild(card);
  });
}

render();
