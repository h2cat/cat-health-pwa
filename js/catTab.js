import { get, put, remove, getByIndex, getByCatMonth } from './db.js';
import { escapeHtml, logicalTodayStr, formatDate, calcCalorie, floorToTenMinutes, timeToHHMM, abbrOrName, memoFlagHtml, addDaysStr, formatDisplayTime, normalizeEntryTime, quickTimeHourOptions, quickTimeMinuteOptions, nearestQuickTime, normalizeFavoriteSourceCodes } from './utils.js';
import { STOOL_STATE_CATEGORY, VOMIT_STATE_CATEGORY, MED_UNIT_CATEGORY, MED_EFFECT_CATEGORY, DAILY_EVENT_CATEGORY, FOOD_FORM_CATEGORY, FOOD_TYPE_CATEGORY, MAKER_CATEGORY, MEMO_CATEGORY, recomputeDailyKcal } from './dashboard.js';

// buildDateTimeFieldHtmlで組み立てたUIの挙動を配線する。
// initialDisplayHHMM: クイック選択の初期値を決めるための基準時刻（"HH:MM"、通常表記）。夜間や未指定ならnullで現在時刻に近い値を使う。
function wireTimeField(host, idPrefix, initialDisplayHHMM) {
  const dateInput = host.querySelector(`#${idPrefix}Date`);
  const timeInput = host.querySelector(`#${idPrefix}Time`);
  const nightChk = host.querySelector(`#${idPrefix}NightChk`);
  const hourSel = host.querySelector(`#${idPrefix}TimeHourQuick`);
  const minSel = host.querySelector(`#${idPrefix}TimeMinQuick`);
  const nowBtn = host.querySelector(`#${idPrefix}NowBtn`);

  const near = nearestQuickTime(initialDisplayHHMM || nowTimeStr());
  hourSel.value = near.hour;
  minSel.value = near.min;

  function applyQuick() {
    const realHour = hourSel.value === '24' ? '00' : hourSel.value;
    timeInput.value = `${realHour}:${minSel.value}`;
  }
  hourSel.addEventListener('change', applyQuick);
  minSel.addEventListener('change', applyQuick);

  timeInput.addEventListener('change', () => { timeInput.value = floorToTenMinutes(timeInput.value); });

  function updateNightUI() {
    timeInput.disabled = nightChk.checked;
    hourSel.disabled = nightChk.checked;
    minSel.disabled = nightChk.checked;
  }
  nightChk.addEventListener('change', updateNightUI);
  updateNightUI();

  // 画面を開いたままにしていると実際の時刻とズレるため、日付・時刻を今の日時に一括でセットし直すボタン
  if (nowBtn) nowBtn.addEventListener('click', () => {
    dateInput.value = logicalTodayStr();
    nightChk.checked = false;
    updateNightUI();
    const nowNear = nearestQuickTime(nowTimeStr());
    hourSel.value = nowNear.hour;
    minSel.value = nowNear.min;
    applyQuick();
  });

  return { timeInput, nightChk, hourSel, minSel };
}

// 日付入力欄のHTML（すべての入力画面で日付を編集可能にするため共通化）
function buildDateFieldHtml(idPrefix, dateValue) {
  return `<div class="field"><label>日付</label><div class="datetime-row">
    <input id="${idPrefix}Date" type="date" class="date-input" value="${escapeHtml(dateValue)}">
    <button class="btn-tiny icon-btn" id="${idPrefix}NowBtn" title="今日の日付をセット">🕐</button>
  </div></div>`;
}

// 日付＋時刻の入力欄（餈・薬・うんち/ゲロ・メモ共通）: 「日時」タイトル＋横に夜間チェックボックス、
// その下に日付と時刻セレクトを横並びで表示する。
function buildDateTimeFieldHtml(idPrefix, dateValue, timeValue, nightChecked) {
  const hourOptions = quickTimeHourOptions().map(h => `<option value="${h}">${h}</option>`).join('');
  const minOptions = quickTimeMinuteOptions().map(m => `<option value="${m}">${m}</option>`).join('');
  return `<div class="field">
    <div class="field-title-row">
      <label>日時</label>
      <div class="field-title-row-right">
        <label class="chk"><input type="checkbox" id="${idPrefix}NightChk" ${nightChecked ? 'checked' : ''}> 夜間（時刻不明）</label>
        <button class="btn-tiny icon-btn" id="${idPrefix}NowBtn" title="現在日時をセット">🕐</button>
      </div>
    </div>
    <div class="datetime-row">
      <input id="${idPrefix}Date" type="date" class="date-input required-input" value="${escapeHtml(dateValue)}">
      <input id="${idPrefix}Time" type="time" step="600" value="${escapeHtml(timeValue)}" style="display:none">
      <div class="quick-time">
        <select id="${idPrefix}TimeHourQuick" class="quick-time-select required-input">${hourOptions}</select>時
        <select id="${idPrefix}TimeMinQuick" class="quick-time-select required-input">${minOptions}</select>分
      </div>
    </div>
  </div>`;
}

// 日付・カレンダー月・選択中タブ・カレンダー絞り込みは「今どの猫を見ているか」に関わらず
// 共通の状態にしたい（猫を切り替えた時にタブや日付が変わると違和感があるため）。
// 一方、入力フォームの編集中状態(どのレコードを編集中か)は猫ごとの記録に紐づくため、猫ごとに保持する。
const navState = (() => {
  const logicalToday = logicalTodayStr();
  const [ly, lm] = logicalToday.split('-').map(Number);
  return { date: logicalToday, calendarMonth: new Date(ly, lm - 1, 1), activeSection: 'feeding', calFilter: {} };
})();

const stateMap = {}; // catCode -> { editingFeedId, editingMedId, editingExcId, editingMemoId }（date等はnavStateに委譲）

function getState(catCode) {
  if (!stateMap[catCode]) {
    const s = {};
    for (const key of ['date', 'calendarMonth', 'activeSection', 'calFilter']) {
      Object.defineProperty(s, key, {
        get() { return navState[key]; },
        set(v) { navState[key] = v; },
        enumerable: true
      });
    }
    stateMap[catCode] = s;
  }
  return stateMap[catCode];
}

const SECTIONS = [
  { key: 'feeding', icon: '🍽️', title: '給餌管理' },
  { key: 'medicine', icon: '💊', title: 'サプリ・投薬管理' },
  { key: 'poop', icon: '💩', title: 'うんち記録' },
  { key: 'vomit', icon: '🤮', title: 'ゲロ記録' },
  { key: 'memo', icon: '📝', title: 'メモ' },
  { key: 'daily', icon: '🏥', title: '日々管理' },
  { key: 'graph', icon: '📊', title: 'グラフ' },
];

export async function renderCatTab(container, catCode) {
  const cat = await get('catMaster', catCode);
  if (!cat) { container.innerHTML = '<p>猫データが見つかりません</p>'; return; }
  const state = getState(catCode);

  const navHtml = SECTIONS.map(s => `<button class="icon-nav-btn ${state.activeSection === s.key ? 'active' : ''}" data-section="${s.key}" title="${s.title}">${s.icon}</button>`).join('');

  container.innerHTML = `
    <div class="cat-header">
      <h2>${escapeHtml(cat.name)}</h2>
      <div class="date-bar">
        <button id="prevDay" class="btn-tiny">＜</button>
        <span id="selDate" class="sel-date">${escapeHtml(state.date)}</span>
        <button id="nextDay" class="btn-tiny">＞</button>
        ${state.date !== logicalTodayStr() ? '<button id="backToday" class="btn-tiny">今日に戻る</button>' : ''}
      </div>
    </div>
    <div class="icon-nav">${navHtml}</div>
    <div id="sectionHost"></div>
    <div id="calendarSection"></div>
  `;

  const backBtn = container.querySelector('#backToday');
  if (backBtn) backBtn.addEventListener('click', () => {
    state.date = logicalTodayStr();
    renderCatTab(container, catCode);
  });

  container.querySelector('#prevDay').addEventListener('click', () => {
    state.date = addDaysStr(state.date, -1);
    renderCatTab(container, catCode);
  });
  container.querySelector('#nextDay').addEventListener('click', () => {
    state.date = addDaysStr(state.date, 1);
    renderCatTab(container, catCode);
  });

  container.querySelectorAll('.icon-nav-btn').forEach(btn => btn.addEventListener('click', () => {
    state.activeSection = btn.dataset.section;
    state.editingFeedId = null;
    state.editingMedId = null;
    state.editingExcId = null;
    state.editingMemoId = null;
    renderCatTab(container, catCode);
  }));

  const calHost = container.querySelector('#calendarSection');
  const refreshCalendar = () => renderCalendarSection(calHost, cat, state, container);
  // 日付欄で別日を選んで保存した場合など、ヘッダー・カレンダー含め画面全体を再描画したい時に使う
  const rerenderAll = () => renderCatTab(container, cat.code);

  const sectionHost = container.querySelector('#sectionHost');
  if (state.activeSection === 'feeding') await renderFeedingSection(sectionHost, cat, state, refreshCalendar, rerenderAll);
  else if (state.activeSection === 'medicine') await renderMedicineSection(sectionHost, cat, state, refreshCalendar, rerenderAll);
  else if (state.activeSection === 'poop') await renderExcretionTypeSection(sectionHost, cat, state, refreshCalendar, 'POOP', rerenderAll);
  else if (state.activeSection === 'vomit') await renderExcretionTypeSection(sectionHost, cat, state, refreshCalendar, 'VOMIT', rerenderAll);
  else if (state.activeSection === 'daily') await renderDailySection(sectionHost, cat, state, refreshCalendar, rerenderAll);
  else if (state.activeSection === 'memo') await renderMemoSection(sectionHost, cat, state, refreshCalendar, rerenderAll);
  else if (state.activeSection === 'graph') await renderGraphSection(sectionHost, cat, state, rerenderAll);

  await refreshCalendar();
}

// ===== 給餌管理 =====
function resolveFeedSource(e, allFoods, allRecipes) {
  const type = e.sourceType || (e.foodCode ? 'FOOD' : null);
  const code = e.sourceCode || e.foodCode || null;
  if (!type || !code) return { type: null, code: null, name: '-', abbr: '-' };
  if (type === 'RECIPE') {
    const r = allRecipes.find(x => x.code === code);
    return { type, code, name: r ? r.name : code, abbr: r ? abbrOrName(r) : code };
  }
  const f = allFoods.find(x => x.code === code);
  return { type: 'FOOD', code, name: f ? f.name : code, abbr: f ? abbrOrName(f) : code };
}

async function renderFeedingSection(host, cat, state, refreshCalendar, rerenderAll) {
  const { getAll } = await import('./db.js');
  const allFoods = await getAll('foodMaster');
  const allRecipes = await getAll('recipeMaster');
  const makers = (await getByIndex('codeMaster', 'byCategory', MAKER_CATEGORY)).filter(c => c.code !== '');
  const forms = (await getByIndex('codeMaster', 'byCategory', FOOD_FORM_CATEGORY)).filter(c => c.code !== '');
  const types = (await getByIndex('codeMaster', 'byCategory', FOOD_TYPE_CATEGORY)).filter(c => c.code !== '');

  const entries = (await getByIndex('feedingLog', 'byCatDate', [cat.code, state.date])).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const totalCal = Math.round(entries.reduce((s, e) => s + (e.calorie || 0), 0) * 10) / 10;

  const makerOptionsHtml = makers.map(m => `<option value="${escapeHtml(m.code)}">${escapeHtml(m.name)}</option>`).join('');
  const formOptionsHtml = forms.map(f => `<option value="${escapeHtml(f.code)}">${escapeHtml(f.name)}</option>`).join('');
  const typeOptionsHtml = types.map(t => `<option value="${escapeHtml(t.code)}">${escapeHtml(t.name)}</option>`).join('');

  const editingEntry = state.editingFeedId ? entries.find(e => e.id === state.editingFeedId) : null;

  const rowsHtml = entries.map(e => {
    const src = resolveFeedSource(e, allFoods, allRecipes);
    const amountText = e.kind === 'SERVE'
      ? (e.providedAmount != null ? `${e.providedAmount}g` : '-')
      : (e.eatenAmount != null ? `${e.eatenAmount}g` : '-');
    const calorieText = e.kind === 'SERVE' ? '-' : (e.calorie || 0);
    return `<tr class="${e.kind === 'SERVE' ? 'serve-row' : ''}">
      <td>${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))}</td>
      <td>${escapeHtml(src.abbr)}</td>
      <td>${amountText}</td>
      <td>${calorieText}</td>
      <td>${memoFlagHtml(e.memo)}</td>
      <td><button class="btn-tiny icon-btn" data-edit-feed="${e.id}" title="編集">✏️</button></td>
      <td><button class="btn-tiny icon-btn danger" data-del-feed="${e.id}" title="削除">🗑️</button></td>
    </tr>`;
  }).join('');

  host.innerHTML = `
    <div class="card">
      <div class="card-title">給餌管理 <span class="total-cal-inline">合計 ${totalCal} kcal</span></div>
      <table class="tbl"><thead><tr><th>時刻</th><th>餌・レシピ</th><th>量</th><th>カロリー</th><th>メモ</th><th></th><th></th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="7" class="muted">この日はまだ記録がありません</td></tr>'}</tbody></table>
      <div class="feed-form">
        ${editingEntry ? '<div class="editing-banner">記録を編集中<button id="feedCancelEdit" class="btn-tiny">キャンセル</button></div>' : ''}
        <div class="field">
          <div class="chk-list">
            <label class="chk"><input type="radio" name="feedKind" value="INTAKE" ${!editingEntry || editingEntry.kind === 'INTAKE' ? 'checked' : ''}> 摂取</label>
            <label class="chk"><input type="radio" name="feedKind" value="SERVE" ${editingEntry && editingEntry.kind === 'SERVE' ? 'checked' : ''}> 提供</label>
          </div>
        </div>
        ${buildDateTimeFieldHtml('feed', editingEntry ? editingEntry.date : state.date, editingEntry ? (/^\d{1,2}:\d{2}$/.test(formatDisplayTime(editingEntry.time)) ? formatDisplayTime(editingEntry.time) : '') : floorToTenMinutes(nowTimeStr()), editingEntry && formatDisplayTime(editingEntry.time) === '夜間')}
        <div class="feed-filter">
          <input id="feedSearch" type="text" placeholder="餌名で検索">
          <select id="filterMaker"><option value="">メーカー(すべて)</option>${makerOptionsHtml}</select>
          <select id="filterForm"><option value="">形態(すべて)</option>${formOptionsHtml}</select>
          <select id="filterType"><option value="">種類(すべて)</option>${typeOptionsHtml}</select>
        </div>
        <div class="field">
          <div class="chk-list feed-source-toggle">
            <label class="chk"><input type="checkbox" id="feedShowFood" checked> 餌</label>
            <label class="chk"><input type="checkbox" id="feedShowRecipe" checked> レシピ</label>
          </div>
          <select id="feedSource"></select>
        </div>
        <div class="field"><label id="feedAmountLabel">量(g)</label><input id="feedAmount" type="number" step="0.1" value="${editingEntry ? (editingEntry.kind === 'SERVE' ? (editingEntry.providedAmount != null ? editingEntry.providedAmount : '') : (editingEntry.eatenAmount != null ? editingEntry.eatenAmount : '')) : ''}"></div>
        <div class="field"><label>メモ</label><input id="feedMemo" value="${editingEntry ? escapeHtml(editingEntry.memo || '') : ''}"></div>
        <button id="feedSave" class="btn-primary">${editingEntry ? '更新' : '入力確定'}</button>
      </div>
    </div>
  `;

  const sourceSelect = host.querySelector('#feedSource');
  const searchInput = host.querySelector('#feedSearch');
  const filterMaker = host.querySelector('#filterMaker');
  const filterForm = host.querySelector('#filterForm');
  const filterType = host.querySelector('#filterType');
  const amountInput = host.querySelector('#feedAmount');
  const amountLabel = host.querySelector('#feedAmountLabel');
  const showFoodChk = host.querySelector('#feedShowFood');
  const showRecipeChk = host.querySelector('#feedShowRecipe');
  const kindRadios = host.querySelectorAll('input[name="feedKind"]');
  const kindSelect = {
    get value() { const c = host.querySelector('input[name="feedKind"]:checked'); return c ? c.value : 'INTAKE'; },
    addEventListener(evt, fn) { kindRadios.forEach(r => r.addEventListener(evt, fn)); }
  };
  const dateInput = host.querySelector('#feedDate');
  const memoInput = host.querySelector('#feedMemo');
  const { timeInput, nightChk } = wireTimeField(host, 'feed', editingEntry && formatDisplayTime(editingEntry.time) !== '夜間' ? formatDisplayTime(editingEntry.time) : null);

  // 非表示(display:false)の餌・レシピは選択肢から除外する。ただし編集中エントリで
  // 既に選ばれているものは、選択が消えてしまわないよう表示し続ける。
  // 「餌」「レシピ」チェックボックスが外れている場合も同様に除外する（編集中の選択は維持）。
  // 検索・メーカー/形態/種類フィルタが効くのは「餌」「レシピ」の通常リストのみ（お気に入りグループは対象外）。
  function getFilteredFoods() {
    const q = (searchInput.value || '').trim().toLowerCase();
    const isEditingFood = editingEntry && editingEntry.sourceType === 'FOOD';
    if (!showFoodChk.checked && !isEditingFood) return [];
    return allFoods.filter(f => {
      if (f.display === false && !(isEditingFood && editingEntry.sourceCode === f.code)) return false;
      if (filterMaker.value && f.makerCode !== filterMaker.value) return false;
      if (filterForm.value && f.formCode !== filterForm.value) return false;
      if (filterType.value && f.typeCode !== filterType.value) return false;
      if (q && !(f.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function getFilteredRecipes() {
    const q = (searchInput.value || '').trim().toLowerCase();
    const isEditingRecipe = editingEntry && editingEntry.sourceType === 'RECIPE';
    if (!showRecipeChk.checked && !isEditingRecipe) return [];
    return allRecipes.filter(r => {
      if (r.display === false && !(isEditingRecipe && editingEntry.sourceCode === r.code)) return false;
      if (q && !(r.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }
  const favSourceCodes = normalizeFavoriteSourceCodes(cat);
  // 「お気に入り」グループの中身: 前回入力→お気に入り登録順。重複は除去。
  // 検索・各種フィルタの影響は受けないが、非表示(display:false)や餌/レシピ表示チェックボックスは尊重する
  // （編集中エントリの現在の選択は維持）。
  function buildFavoriteItems() {
    const isEditingFood = editingEntry && editingEntry.sourceType === 'FOOD';
    const isEditingRecipe = editingEntry && editingEntry.sourceType === 'RECIPE';
    const candidates = lastSel ? [lastSel, ...favSourceCodes] : [...favSourceCodes];
    const seen = new Set();
    const items = [];
    candidates.forEach(v => {
      if (!v || seen.has(v)) return;
      const type = v.slice(0, 1);
      const code = v.slice(2);
      if (type === 'F') {
        if (!showFoodChk.checked && !isEditingFood) return;
        const f = allFoods.find(x => x.code === code);
        if (!f) return;
        if (f.display === false && !(isEditingFood && editingEntry.sourceCode === code)) return;
        items.push({ value: v, name: f.name });
        seen.add(v);
      } else if (type === 'R') {
        if (!showRecipeChk.checked && !isEditingRecipe) return;
        const r = allRecipes.find(x => x.code === code);
        if (!r) return;
        if (r.display === false && !(isEditingRecipe && editingEntry.sourceCode === code)) return;
        items.push({ value: v, name: r.name });
        seen.add(v);
      }
    });
    return items;
  }
  function buildSourceOptionsHtml() {
    const favItems = buildFavoriteItems();
    const favValueSet = new Set(favItems.map(it => it.value));
    const foods = getFilteredFoods().filter(f => !favValueSet.has(`F:${f.code}`));
    const recipes = getFilteredRecipes().filter(r => !favValueSet.has(`R:${r.code}`));
    let html = '<option value="">（未選択）</option>';
    if (favItems.length) {
      const favOptions = favItems.map(it => `<option value="${escapeHtml(it.value)}">${escapeHtml(it.name)}</option>`).join('');
      html += `<optgroup label="お気に入り">${favOptions}</optgroup>`;
    }
    if (foods.length) html += `<optgroup label="餌">${foods.map(f => `<option value="F:${escapeHtml(f.code)}">${escapeHtml(f.name)}</option>`).join('')}</optgroup>`;
    if (recipes.length) html += `<optgroup label="レシピ">${recipes.map(r => `<option value="R:${escapeHtml(r.code)}">${escapeHtml(r.name)}</option>`).join('')}</optgroup>`;
    return html;
  }
  function rebuildSourceSelect(preserveValue) {
    const prev = preserveValue !== undefined ? preserveValue : sourceSelect.value;
    sourceSelect.innerHTML = buildSourceOptionsHtml();
    if (prev && Array.from(sourceSelect.options).some(o => o.value === prev)) {
      sourceSelect.value = prev;
    }
  }

  const lastSelKey = `catHealth:lastFeedSelection:${cat.code}`;
  const lastSel = localStorage.getItem(lastSelKey);
  rebuildSourceSelect(null);
  {
    const optionValues = Array.from(sourceSelect.options).map(o => o.value);
    const editingVal = editingEntry && editingEntry.sourceCode ? `${editingEntry.sourceType === 'RECIPE' ? 'R' : 'F'}:${editingEntry.sourceCode}` : (editingEntry ? '' : null);
    if (editingEntry) {
      sourceSelect.value = optionValues.includes(editingVal) ? editingVal : '';
    } else if (lastSel && optionValues.includes(lastSel)) {
      sourceSelect.value = lastSel;
    } else if (allFoods.length && optionValues.includes(`F:${allFoods[0].code}`)) {
      sourceSelect.value = `F:${allFoods[0].code}`;
    } else if (allRecipes.length && optionValues.includes(`R:${allRecipes[0].code}`)) {
      sourceSelect.value = `R:${allRecipes[0].code}`;
    }
  }

  function applyDefault() {
    const val = sourceSelect.value;
    if (!val) return;
    const [t, c] = val.split(':');
    if (t === 'F') {
      const f = allFoods.find(x => x.code === c);
      if (f && f.defaultAmountG) amountInput.value = f.defaultAmountG;
    } else if (t === 'R') {
      const r = allRecipes.find(x => x.code === c);
      if (r && r.defaultAmountG) amountInput.value = r.defaultAmountG;
    }
  }
  sourceSelect.addEventListener('change', applyDefault);
  if (!editingEntry) applyDefault();

  searchInput.addEventListener('input', () => { rebuildSourceSelect(); applyDefault(); });
  [filterMaker, filterForm, filterType].forEach(sel => sel.addEventListener('change', () => { rebuildSourceSelect(); applyDefault(); }));
  [showFoodChk, showRecipeChk].forEach(chk => chk.addEventListener('change', () => { rebuildSourceSelect(); applyDefault(); }));

  function updateKindUI() {
    const isIntake = kindSelect.value === 'INTAKE';
    amountLabel.textContent = isIntake ? '摂取量(g)' : '提供量(g)';
    // 摂取(INTAKE)のときだけ餌・レシピの選択と量の入力が必須になるため、
    // ラベルに（任意）と書く代わりにinputの背景で必須/任意を示す。
    amountInput.classList.toggle('required-input', isIntake);
    sourceSelect.classList.toggle('required-input', isIntake);
  }
  kindSelect.addEventListener('change', updateKindUI);
  updateKindUI();

  host.querySelectorAll('[data-del-feed]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('この記録を削除しますか？')) return;
    const delId = Number(btn.dataset.delFeed);
    const delEntry = entries.find(e => e.id === delId);
    await remove('feedingLog', delId);
    await recomputeDailyKcal(cat.code, (delEntry && delEntry.date) || state.date);
    if (state.editingFeedId === delId) state.editingFeedId = null;
    renderFeedingSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  }));

  host.querySelectorAll('[data-edit-feed]').forEach(btn => btn.addEventListener('click', () => {
    state.editingFeedId = Number(btn.dataset.editFeed);
    renderFeedingSection(host, cat, state, refreshCalendar, rerenderAll);
  }));

  const cancelEditBtn = host.querySelector('#feedCancelEdit');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', () => {
    state.editingFeedId = null;
    renderFeedingSection(host, cat, state, refreshCalendar, rerenderAll);
  });

  const saveBtn = host.querySelector('#feedSave');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const sourceVal = sourceSelect.value;
    const kind = kindSelect.value;
    if (kind === 'INTAKE' && !sourceVal) { alert('餌・レシピを選択してください'); return; }
    const srcType = sourceVal ? sourceVal.split(':')[0] : null;
    const srcCode = sourceVal ? sourceVal.split(':')[1] : null;
    const entryDate = dateInput.value;
    if (!entryDate) { alert('日付を入力してください'); return; }
    const time = nightChk.checked ? '99:00' : normalizeEntryTime(floorToTenMinutes(timeInput.value));
    if (!time) { alert('時刻を入力してください'); return; }

    const amountStr = amountInput.value;
    if (kind === 'INTAKE' && amountStr === '') { alert('摂取量を入力してください'); return; }
    const provided = kind === 'SERVE' && amountStr !== '' ? Number(amountStr) : null;
    const eaten = kind === 'INTAKE' && amountStr !== '' ? Number(amountStr) : null;

    let breakdown = [];
    let calorie = 0;
    if (kind === 'INTAKE' && eaten != null) {
      if (srcType === 'F') {
        const food = allFoods.find(f => f.code === srcCode);
        const cal = calcCalorie(food ? food.caloriePer100g : 0, eaten);
        breakdown = [{ foodCode: srcCode, grams: eaten, calorie: cal }];
        calorie = cal;
      } else {
        const recipe = allRecipes.find(r => r.code === srcCode);
        const totalRatio = (recipe.components || []).reduce((s, c) => s + (Number(c.ratio) || 0), 0) || 1;
        breakdown = (recipe.components || []).map(c => {
          const grams = Math.round(eaten * ((Number(c.ratio) || 0) / totalRatio) * 100) / 100;
          const food = allFoods.find(f => f.code === c.foodCode);
          return { foodCode: c.foodCode, grams, calorie: calcCalorie(food ? food.caloriePer100g : 0, grams) };
        });
        calorie = Math.round(breakdown.reduce((s, b) => s + b.calorie, 0) * 10) / 10;
      }
    }

    const data = {
      catCode: cat.code,
      date: entryDate,
      time,
      kind,
      sourceType: srcType ? (srcType === 'R' ? 'RECIPE' : 'FOOD') : null,
      sourceCode: srcCode || null,
      providedAmount: provided,
      eatenAmount: eaten,
      breakdown,
      calorie,
      memo: memoInput.value
    };

    if (editingEntry) {
      if (!confirm('この内容で更新しますか？')) return;
      data.id = editingEntry.id;
      await put('feedingLog', data);
      state.editingFeedId = null;
    } else {
      await put('feedingLog', data);
      localStorage.setItem(lastSelKey, sourceVal);
    }
    // カレンダー用のカロリーキャッシュを更新する（日付を変更して保存した場合は移動元・移動先の両方）
    await recomputeDailyKcal(cat.code, entryDate);
    if (editingEntry && editingEntry.date && editingEntry.date !== entryDate) {
      await recomputeDailyKcal(cat.code, editingEntry.date);
    }
    renderFeedingSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  });
}

function nowTimeStr() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ===== サプリ・投薬管理 =====
async function renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll) {
  const { getAll } = await import('./db.js');
  const allMedicines = await getAll('medicineMaster');
  const units = (await getByIndex('codeMaster', 'byCategory', MED_UNIT_CATEGORY)).filter(u => u.code !== '');
  const effects = (await getByIndex('codeMaster', 'byCategory', MED_EFFECT_CATEGORY)).filter(e => e.code !== '');
  const entries = (await getByIndex('medicineLog', 'byCatDate', [cat.code, state.date])).sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  function unitName(code) {
    const u = units.find(x => x.code === code);
    return u ? u.name : '';
  }
  function effectName(code) {
    const eff = effects.find(x => x.code === code);
    return eff ? eff.name : '-';
  }

  const editingEntry = state.editingMedId ? entries.find(e => e.id === state.editingMedId) : null;

  const rowsHtml = entries.map(e => {
    const m = allMedicines.find(x => x.code === e.medicineCode);
    const doseText = e.dose != null ? `${e.dose}${unitName(m ? m.unitCode : '')}` : '-';
    return `<tr>
      <td>${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))}</td>
      <td>${escapeHtml(m ? abbrOrName(m) : e.medicineCode)}</td>
      <td>${escapeHtml(m ? effectName(m.effectCode) : '-')}</td>
      <td>${escapeHtml(doseText)}</td>
      <td>${memoFlagHtml(e.memo)}</td>
      <td><button class="btn-tiny icon-btn" data-edit-medicine-log="${e.id}" title="編集">✏️</button></td>
      <td><button class="btn-tiny icon-btn danger" data-del-medicine-log="${e.id}" title="削除">🗑️</button></td>
    </tr>`;
  }).join('');

  host.innerHTML = `
    <div class="card">
      <div class="card-title">サプリ・投薬管理</div>
      <table class="tbl"><thead><tr><th>時刻</th><th>サプリ・薬</th><th>効能</th><th>用量</th><th>メモ</th><th></th><th></th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="7" class="muted">この日はまだ記録がありません</td></tr>'}</tbody></table>
      <div class="feed-form">
        ${editingEntry ? '<div class="editing-banner">記録を編集中<button id="medCancelEdit" class="btn-tiny">キャンセル</button></div>' : ''}
        ${buildDateTimeFieldHtml('med', editingEntry ? editingEntry.date : state.date, editingEntry ? (/^\d{1,2}:\d{2}$/.test(formatDisplayTime(editingEntry.time)) ? formatDisplayTime(editingEntry.time) : '') : floorToTenMinutes(nowTimeStr()), editingEntry && formatDisplayTime(editingEntry.time) === '夜間')}
        <div class="feed-filter">
          <input id="medSearch" type="text" placeholder="名前で検索">
          <select id="filterKind">
            <option value="">薬・サプリ(すべて)</option>
            <option value="DRUG">薬</option>
            <option value="SUPPLEMENT">サプリ</option>
          </select>
        </div>
        ${editingEntry ? `<div class="field"><label>サプリ・薬</label><select id="medSelect" class="required-input"></select></div>
        <div class="field"><label id="medDoseLabel">用量</label><input id="medDose" type="number" step="0.01" value="${editingEntry.dose != null ? editingEntry.dose : ''}"></div>
        <div class="field"><label>メモ</label><input id="medMemo" value="${escapeHtml(editingEntry.memo || '')}"></div>`
        : '<div class="field"><label>サプリ・薬（複数選択可。既定用量・メモなしで登録）</label><div id="medChecks" class="med-checks"></div></div>'}
        <button id="medSave" class="btn-primary">${editingEntry ? '更新' : '入力確定'}</button>
      </div>
    </div>
  `;

  const medSelect = host.querySelector('#medSelect');
  const medSearch = host.querySelector('#medSearch');
  const filterKind = host.querySelector('#filterKind');
  const doseInput = host.querySelector('#medDose');
  const doseLabel = host.querySelector('#medDoseLabel');
  const medMemo = host.querySelector('#medMemo');
  const dateInput = host.querySelector('#medDate');
  const { timeInput, nightChk } = wireTimeField(host, 'med', editingEntry && formatDisplayTime(editingEntry.time) !== '夜間' ? formatDisplayTime(editingEntry.time) : null);

  // 非表示(display:false)の薬・サプリは選択肢から除外する（編集中の選択は維持）
  function getFilteredMedicines() {
    const q = (medSearch.value || '').trim().toLowerCase();
    return allMedicines.filter(m => {
      if (m.display === false && !(editingEntry && editingEntry.medicineCode === m.code)) return false;
      if (filterKind.value && (m.kindFlag || 'DRUG') !== filterKind.value) return false;
      if (q && !(m.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function rebuildMedSelect(preserveValue) {
    const prev = preserveValue !== undefined ? preserveValue : medSelect.value;
    const filtered = getFilteredMedicines();
    const options = filtered.map(m => `<option value="${escapeHtml(m.code)}">${escapeHtml(m.name)}</option>`).join('');
    medSelect.innerHTML = filtered.length ? options : '<option value="">該当するサプリ・薬がありません</option>';
    if (prev && Array.from(medSelect.options).some(o => o.value === prev)) {
      medSelect.value = prev;
    }
  }

  function applyDefaultDose() {
    const m = allMedicines.find(x => x.code === medSelect.value);
    if (m && m.defaultDose != null) doseInput.value = m.defaultDose;
    doseLabel.textContent = m ? `用量（${unitName(m.unitCode) || '単位未設定'}）` : '用量';
  }
  // 新規入力: チェックボックスで複数選択（チェック数ぶんのレコードを既定用量で生成）
  const medChecks = host.querySelector('#medChecks');
  const checkedCodes = new Set();
  function rebuildMedChecks() {
    const filtered = getFilteredMedicines();
    medChecks.innerHTML = filtered.length
      ? filtered.map(m => `<label class="med-check"><input type="checkbox" value="${escapeHtml(m.code)}" ${checkedCodes.has(m.code) ? 'checked' : ''}> ${escapeHtml(m.name)}</label>`).join('')
      : '<div class="muted">該当するサプリ・薬がありません</div>';
    medChecks.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
      if (cb.checked) checkedCodes.add(cb.value); else checkedCodes.delete(cb.value);
    }));
  }
  if (medChecks) {
    rebuildMedChecks();
    medSearch.addEventListener('input', rebuildMedChecks);
    filterKind.addEventListener('change', rebuildMedChecks);
  }

  if (medSelect) {
    rebuildMedSelect(null);
    if (editingEntry && Array.from(medSelect.options).some(o => o.value === editingEntry.medicineCode)) {
      medSelect.value = editingEntry.medicineCode;
      doseLabel.textContent = (() => {
        const m = allMedicines.find(x => x.code === medSelect.value);
        return m ? `用量（${unitName(m.unitCode) || '単位未設定'}）` : '用量';
      })();
    } else {
      applyDefaultDose();
    }
    medSelect.addEventListener('change', applyDefaultDose);
    medSearch.addEventListener('input', () => { rebuildMedSelect(); applyDefaultDose(); });
    filterKind.addEventListener('change', () => { rebuildMedSelect(); applyDefaultDose(); });
  }

  host.querySelectorAll('[data-del-medicine-log]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('この記録を削除しますか？')) return;
    await remove('medicineLog', Number(btn.dataset.delMedicineLog));
    if (state.editingMedId === Number(btn.dataset.delMedicineLog)) state.editingMedId = null;
    renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  }));

  host.querySelectorAll('[data-edit-medicine-log]').forEach(btn => btn.addEventListener('click', () => {
    state.editingMedId = Number(btn.dataset.editMedicineLog);
    renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll);
  }));

  const cancelEditBtn = host.querySelector('#medCancelEdit');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', () => {
    state.editingMedId = null;
    renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll);
  });

  const saveBtn = host.querySelector('#medSave');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    if (!editingEntry) {
      // 新規: チェックした薬・サプリごとに1レコード（既定用量・メモなし）
      if (checkedCodes.size === 0) { alert('サプリ・薬を選択してください'); return; }
      const nDate = dateInput.value;
      if (!nDate) { alert('日付を入力してください'); return; }
      const nTime = nightChk.checked ? '99:00' : normalizeEntryTime(floorToTenMinutes(timeInput.value));
      if (!nTime) { alert('時刻を入力してください'); return; }
      for (const code of checkedCodes) {
        const m = allMedicines.find(x => x.code === code);
        await put('medicineLog', { catCode: cat.code, date: nDate, time: nTime, medicineCode: code, dose: m && m.defaultDose != null ? m.defaultDose : null, memo: '' });
      }
      renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll);
      if (refreshCalendar) refreshCalendar();
      return;
    }
    const medicineCode = medSelect.value;
    if (!medicineCode) { alert('サプリ・薬を選択してください'); return; }
    const entryDate = dateInput.value;
    if (!entryDate) { alert('日付を入力してください'); return; }
    const time = nightChk.checked ? '99:00' : normalizeEntryTime(floorToTenMinutes(timeInput.value));
    if (!time) { alert('時刻を入力してください'); return; }
    const doseStr = doseInput.value;
    const dose = doseStr === '' ? null : Number(doseStr);
    const data = { catCode: cat.code, date: entryDate, time, medicineCode, dose, memo: medMemo.value };

    if (editingEntry) {
      if (!confirm('この内容で更新しますか？')) return;
      data.id = editingEntry.id;
      await put('medicineLog', data);
      state.editingMedId = null;
    } else {
      await put('medicineLog', data);
    }
    renderMedicineSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  });
}

// ===== うんち／ゲロ記録（アイコンで種別固定） =====
const EXCRETION_CONFIG = {
  POOP: { title: 'うんち記録', category: STOOL_STATE_CATEGORY },
  VOMIT: { title: 'ゲロ記録', category: VOMIT_STATE_CATEGORY }
};

function excretionStateCodes(e) {
  return e.stateCodes || (e.stateCode ? [e.stateCode] : []);
}

async function renderExcretionTypeSection(host, cat, state, refreshCalendar, fixedType, rerenderAll) {
  const cfg = EXCRETION_CONFIG[fixedType];
  const states = (await getByIndex('codeMaster', 'byCategory', cfg.category)).filter(s => s.code !== '');
  const entries = (await getByIndex('excretionLog', 'byCatDate', [cat.code, state.date]))
    .filter(e => e.type === fixedType)
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  function stateNames(e) {
    return excretionStateCodes(e).map(code => {
      const s = states.find(x => x.code === code);
      return s ? s.name : code;
    }).join('、') || '-';
  }

  const editingEntry = state.editingExcId ? entries.find(e => e.id === state.editingExcId) : null;

  const rowsHtml = entries.map(e => `<tr>
    <td>${escapeHtml(formatDisplayTime(e.time))}</td>
    <td>${escapeHtml(stateNames(e))}</td>
    <td>${escapeHtml(e.memo || '-')}</td>
    <td><button class="btn-tiny icon-btn" data-edit-excretion="${e.id}" title="編集">✏️</button></td>
    <td><button class="btn-tiny icon-btn danger" data-del-excretion="${e.id}" title="削除">🗑️</button></td>
  </tr>`).join('');

  const editingStateCodes = editingEntry ? excretionStateCodes(editingEntry) : [];
  const stateChecksHtml = states.map(s => `<label class="chk"><input type="checkbox" class="exc-state-chk" value="${escapeHtml(s.code)}" ${editingStateCodes.includes(s.code) ? 'checked' : ''}> ${escapeHtml(s.name)}</label>`).join('');

  host.innerHTML = `
    <div class="card">
      <div class="card-title">${cfg.title}</div>
      <table class="tbl"><thead><tr><th>時刻</th><th>状態</th><th>メモ</th><th></th><th></th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="5" class="muted">この日はまだ記録がありません</td></tr>'}</tbody></table>
      <div class="feed-form">
        ${editingEntry ? '<div class="editing-banner">記録を編集中<button id="excCancelEdit" class="btn-tiny">キャンセル</button></div>' : ''}
        ${buildDateTimeFieldHtml('exc', editingEntry ? editingEntry.date : state.date, editingEntry ? (/^\d{1,2}:\d{2}$/.test(formatDisplayTime(editingEntry.time)) ? formatDisplayTime(editingEntry.time) : '') : floorToTenMinutes(nowTimeStr()), editingEntry && formatDisplayTime(editingEntry.time) === '夜間')}
        <div class="field"><label>状態（複数選択可）</label><div class="chk-list">${stateChecksHtml || '<span class="muted">未登録です</span>'}</div></div>
        <div class="field"><label>メモ</label><input id="excMemo" value="${editingEntry ? escapeHtml(editingEntry.memo || '') : ''}"></div>
        <button id="excSave" class="btn-primary">${editingEntry ? '更新' : '入力確定'}</button>
      </div>
    </div>
  `;

  const dateInput = host.querySelector('#excDate');
  const { timeInput, nightChk } = wireTimeField(host, 'exc', editingEntry && formatDisplayTime(editingEntry.time) !== '夜間' ? formatDisplayTime(editingEntry.time) : null);

  host.querySelectorAll('[data-del-excretion]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('この記録を削除しますか？')) return;
    await remove('excretionLog', Number(btn.dataset.delExcretion));
    if (state.editingExcId === Number(btn.dataset.delExcretion)) state.editingExcId = null;
    renderExcretionTypeSection(host, cat, state, refreshCalendar, fixedType, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  }));

  host.querySelectorAll('[data-edit-excretion]').forEach(btn => btn.addEventListener('click', () => {
    state.editingExcId = Number(btn.dataset.editExcretion);
    renderExcretionTypeSection(host, cat, state, refreshCalendar, fixedType, rerenderAll);
  }));

  const cancelEditBtn = host.querySelector('#excCancelEdit');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', () => {
    state.editingExcId = null;
    renderExcretionTypeSection(host, cat, state, refreshCalendar, fixedType, rerenderAll);
  });

  const saveBtn = host.querySelector('#excSave');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const entryDate = dateInput.value;
    if (!entryDate) { alert('日付を入力してください'); return; }
    const time = nightChk.checked ? '99:00' : normalizeEntryTime(floorToTenMinutes(timeInput.value));
    if (!time) { alert('時刻を入力してください'); return; }
    const stateCodes = Array.from(host.querySelectorAll('.exc-state-chk:checked')).map(c => c.value);
    if (stateCodes.length === 0) { alert('状態を1つ以上選択してください'); return; }
    const memo = host.querySelector('#excMemo').value;
    const data = { catCode: cat.code, date: entryDate, time, type: fixedType, stateCodes, memo };
    if (editingEntry) {
      if (!confirm('この内容で更新しますか？')) return;
      data.id = editingEntry.id;
      await put('excretionLog', data);
      state.editingExcId = null;
    } else {
      await put('excretionLog', data);
    }
    renderExcretionTypeSection(host, cat, state, refreshCalendar, fixedType, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  });
}

// ===== メモ（時間単位のメモ＋カテゴリタグ） =====
async function renderMemoSection(host, cat, state, refreshCalendar, rerenderAll) {
  const categories = (await getByIndex('codeMaster', 'byCategory', MEMO_CATEGORY)).filter(c => c.code !== '');
  const entries = (await getByIndex('memoLog', 'byCatDate', [cat.code, state.date])).sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  function categoryMarksFor(e) {
    return (e.categories || []).map(code => {
      const c = categories.find(x => x.code === code);
      if (!c) return code;
      return c.abbr ? `${c.abbr} ${c.name}` : c.name;
    }).join(' ');
  }

  const editingEntry = state.editingMemoId ? entries.find(e => e.id === state.editingMemoId) : null;

  const rowsHtml = entries.map(e => `<tr>
    <td>${escapeHtml(formatDisplayTime(e.time))}</td>
    <td>${escapeHtml(categoryMarksFor(e)) || '-'}</td>
    <td>${escapeHtml(e.memo || '-')}</td>
    <td><button class="btn-tiny icon-btn" data-edit-memo="${e.id}" title="編集">✏️</button></td>
    <td><button class="btn-tiny icon-btn danger" data-del-memo="${e.id}" title="削除">🗑️</button></td>
  </tr>`).join('');

  const editingCategoryCode = editingEntry ? (editingEntry.categories || [])[0] : null;
  const catChecksHtml = categories.map(c => `<label class="chk"><input type="radio" name="memoCat" class="memo-cat-chk" value="${escapeHtml(c.code)}" ${editingCategoryCode === c.code ? 'checked' : ''}> ${escapeHtml(c.abbr ? `${c.abbr} ${c.name}` : c.name)}</label>`).join('');

  host.innerHTML = `
    <div class="card">
      <div class="card-title">メモ</div>
      <table class="tbl"><thead><tr><th>時刻</th><th>カテゴリ</th><th>メモ</th><th></th><th></th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="5" class="muted">この日はまだ記録がありません</td></tr>'}</tbody></table>
      <div class="feed-form">
        ${editingEntry ? '<div class="editing-banner">記録を編集中<button id="memoCancelEdit" class="btn-tiny">キャンセル</button></div>' : ''}
        ${buildDateTimeFieldHtml('memo', editingEntry ? editingEntry.date : state.date, editingEntry ? (/^\d{1,2}:\d{2}$/.test(formatDisplayTime(editingEntry.time)) ? formatDisplayTime(editingEntry.time) : '') : floorToTenMinutes(nowTimeStr()), editingEntry && formatDisplayTime(editingEntry.time) === '夜間')}
        <div class="field"><label>カテゴリ（1つ選択）</label><div class="chk-list required-input">${catChecksHtml || '<span class="muted">コードマスタの「メモカテゴリ」にコードを追加してください</span>'}</div></div>
        <div class="field"><label>メモ</label><input id="memoText" value="${editingEntry ? escapeHtml(editingEntry.memo || '') : ''}"></div>
        <button id="memoSave" class="btn-primary">${editingEntry ? '更新' : '入力確定'}</button>
      </div>
    </div>
  `;

  const dateInput = host.querySelector('#memoDate');
  const { timeInput, nightChk } = wireTimeField(host, 'memo', editingEntry && formatDisplayTime(editingEntry.time) !== '夜間' ? formatDisplayTime(editingEntry.time) : null);

  host.querySelectorAll('[data-del-memo]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('この記録を削除しますか？')) return;
    const delId = Number(btn.dataset.delMemo);
    await remove('memoLog', delId);
    if (state.editingMemoId === delId) state.editingMemoId = null;
    renderMemoSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  }));

  host.querySelectorAll('[data-edit-memo]').forEach(btn => btn.addEventListener('click', () => {
    state.editingMemoId = Number(btn.dataset.editMemo);
    renderMemoSection(host, cat, state, refreshCalendar, rerenderAll);
  }));

  const cancelEditBtn = host.querySelector('#memoCancelEdit');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', () => {
    state.editingMemoId = null;
    renderMemoSection(host, cat, state, refreshCalendar, rerenderAll);
  });

  const saveBtn = host.querySelector('#memoSave');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const entryDate = dateInput.value;
    if (!entryDate) { alert('日付を入力してください'); return; }
    const time = nightChk.checked ? '99:00' : normalizeEntryTime(floorToTenMinutes(timeInput.value));
    if (!time) { alert('時刻を入力してください'); return; }
    const memo = host.querySelector('#memoText').value;
    const categoryCodes = Array.from(host.querySelectorAll('.memo-cat-chk:checked')).map(c => c.value);
    if (categoryCodes.length === 0) { alert('カテゴリを選択してください'); return; }
    const data = { catCode: cat.code, date: entryDate, time, memo, categories: categoryCodes };
    if (editingEntry) {
      if (!confirm('この内容で更新しますか？')) return;
      data.id = editingEntry.id;
      await put('memoLog', data);
      state.editingMemoId = null;
    } else {
      await put('memoLog', data);
    }
    renderMemoSection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  });
}

// ===== 日々の集約ログ（🍽️💊💩🤮📝を時刻順にまとめて表示） =====
async function buildDailyLogRowsHtml(cat, state) {
  const { getAll } = await import('./db.js');
  const [feedRows, medRows, excRows, memoRows, allFoods, allRecipes, allMedicines, units, stoolStates, vomitStates, memoCategories] = await Promise.all([
    getByIndex('feedingLog', 'byCatDate', [cat.code, state.date]),
    getByIndex('medicineLog', 'byCatDate', [cat.code, state.date]),
    getByIndex('excretionLog', 'byCatDate', [cat.code, state.date]),
    getByIndex('memoLog', 'byCatDate', [cat.code, state.date]),
    getAll('foodMaster'),
    getAll('recipeMaster'),
    getAll('medicineMaster'),
    getByIndex('codeMaster', 'byCategory', MED_UNIT_CATEGORY),
    getByIndex('codeMaster', 'byCategory', STOOL_STATE_CATEGORY),
    getByIndex('codeMaster', 'byCategory', VOMIT_STATE_CATEGORY),
    getByIndex('codeMaster', 'byCategory', MEMO_CATEGORY)
  ]);

  function unitName(code) {
    const u = units.find(x => x.code === code);
    return u ? u.name : '';
  }
  function stateNamesFor(e, statesList) {
    return excretionStateCodes(e).map(code => {
      const s = statesList.find(x => x.code === code);
      return s ? s.name : code;
    }).join('、') || '-';
  }

  const rows = [];

  // 提供(SERVE)ログは参考項目のため日々管理の集約ログには出さない。摂取(INTAKE)のみ表示。
  feedRows.filter(e => e.kind !== 'SERVE').forEach(e => {
    const src = resolveFeedSource(e, allFoods, allRecipes);
    const amount = e.eatenAmount != null ? `${e.eatenAmount}g` : '';
    const calPart = ` 🔥${e.calorie || 0}`;
    rows.push({ time: e.time, html: `<div class="daily-log-row">🍽️${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))} ${escapeHtml(src.abbr)}${amount ? ' ' + amount : ''}${calPart} ${memoFlagHtml(e.memo)}</div>` });
  });

  medRows.forEach(e => {
    const m = allMedicines.find(x => x.code === e.medicineCode);
    const doseText = e.dose != null ? `${e.dose}${unitName(m ? m.unitCode : '')}` : '';
    rows.push({ time: e.time, html: `<div class="daily-log-row">💊${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))} ${escapeHtml(m ? abbrOrName(m) : e.medicineCode)}${doseText ? ' ' + doseText : ''} ${memoFlagHtml(e.memo)}</div>` });
  });

  excRows.forEach(e => {
    const icon = e.type === 'VOMIT' ? '🤮' : '💩';
    const statesList = (e.type === 'VOMIT' ? vomitStates : stoolStates).filter(s => s.code !== '');
    rows.push({ time: e.time, html: `<div class="daily-log-row">${icon}${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))} ${escapeHtml(stateNamesFor(e, statesList))} ${memoFlagHtml(e.memo)}</div>` });
  });

  memoRows.forEach(e => {
    const catText = (e.categories || []).map(code => {
      const c = memoCategories.find(x => x.code === code);
      if (!c) return code;
      return c.abbr ? `${c.abbr} ${c.name}` : c.name;
    }).join(' ');
    rows.push({ time: e.time, html: `<div class="daily-log-row">📝${escapeHtml(timeToHHMM(formatDisplayTime(e.time)))}${catText ? ' ' + escapeHtml(catText) : ''} ${escapeHtml(e.memo || '')}</div>` });
  });

  rows.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  return rows.map(r => r.html).join('');
}

function buildDailySummaryLineHtml(existing, events, totalCal) {
  const parts = [];
  if (existing && existing.weight != null) parts.push(`体重${existing.weight}kg`);
  if (existing && existing.urineAmount != null) parts.push(`尿量${existing.urineAmount}ml`);
  if (totalCal) parts.push(`合計🔥${totalCal}kcal`);
  const evNames = ((existing && existing.events) || []).map(code => {
    const ev = events.find(x => x.code === code);
    return ev ? ev.name : code;
  });
  if (evNames.length) parts.push(evNames.join('、'));
  if (!parts.length) return '';
  return `<div class="daily-log-row daily-log-summary">🏥 ${parts.map(p => escapeHtml(p)).join(' ')}</div>`;
}

// ===== 日々管理 =====
async function renderDailySection(host, cat, state, refreshCalendar, rerenderAll) {
  const rows = await getByIndex('dailyLog', 'byCatDate', [cat.code, state.date]);
  const existing = rows[0] || null;
  const events = (await getByIndex('codeMaster', 'byCategory', DAILY_EVENT_CATEGORY)).filter(e => e.code !== '');
  const existingEvents = (existing && existing.events) || [];
  const isInvalidDay = !!(existing && existing.invalid);

  const eventChecksHtml = events.map(e => {
    const checked = existingEvents.includes(e.code) ? 'checked' : '';
    const label = e.abbr ? `${e.abbr} ${e.name}` : e.name;
    return `<label class="chk"><input type="checkbox" class="daily-event-chk" value="${escapeHtml(e.code)}" ${checked}> ${escapeHtml(label)}</label>`;
  }).join('');

  const feedRowsForCal = await getByIndex('feedingLog', 'byCatDate', [cat.code, state.date]);
  const totalCal = Math.round(feedRowsForCal.reduce((s, e) => s + (e.kind === 'INTAKE' ? (e.calorie || 0) : 0), 0) * 10) / 10;
  const summaryLineHtml = buildDailySummaryLineHtml(existing, events, totalCal);
  const logRowsHtml = await buildDailyLogRowsHtml(cat, state);
  const dailyLogListHtml = (summaryLineHtml + logRowsHtml) || '<div class="muted">この日はまだ記録がありません</div>';

  host.innerHTML = `
    <div class="card">
      <div class="card-title">日々管理</div>
      <label class="invalid-day-toggle"><input type="checkbox" id="invalidDayChk" ${isInvalidDay ? 'checked' : ''}> この日は記録なし（データ無効）にする</label>
      ${buildDateFieldHtml('daily', state.date)}
      <div class="field"><label>体重(kg)</label><input id="dailyWeight" type="number" step="0.01" value="${existing && existing.weight != null ? existing.weight : ''}"></div>
      <div class="field"><label>尿量(ml)</label><input id="dailyUrine" type="number" step="1" value="${existing && existing.urineAmount != null ? existing.urineAmount : ''}"></div>
      <div class="field"><label>イベント</label><div class="chk-list">${eventChecksHtml || '<span class="muted">コードマスタの「日々のイベント」にコードを追加してください</span>'}</div></div>
      <div class="field"><label>メモ</label><input id="dailyMemo" value="${existing && existing.memo ? escapeHtml(existing.memo) : ''}"></div>
      <button id="dailySave" class="btn-primary">保存</button>
      <div class="daily-log-list">${dailyLogListHtml}</div>
    </div>
  `;

  host.querySelector('#dailyNowBtn').addEventListener('click', () => {
    host.querySelector('#dailyDate').value = logicalTodayStr();
  });

  host.querySelector('#invalidDayChk').addEventListener('change', async (ev) => {
    const currentRows = await getByIndex('dailyLog', 'byCatDate', [cat.code, state.date]);
    const currentExisting = currentRows[0] || null;
    const data = currentExisting ? { ...currentExisting } : { catCode: cat.code, date: state.date };
    data.invalid = ev.target.checked;
    await put('dailyLog', data);
    if (refreshCalendar) await refreshCalendar();
  });

  host.querySelector('#dailySave').addEventListener('click', async () => {
    const entryDate = host.querySelector('#dailyDate').value;
    if (!entryDate) { alert('日付を入力してください'); return; }
    const weightVal = host.querySelector('#dailyWeight').value;
    const urineVal = host.querySelector('#dailyUrine').value;
    const memoVal = host.querySelector('#dailyMemo').value;
    const selectedEvents = Array.from(host.querySelectorAll('.daily-event-chk:checked')).map(c => c.value);
    // invalidフラグは他の操作(記録なしトグル)で更新されている可能性があるため直前に再取得する（対象は保存先の日付）
    const freshRows = await getByIndex('dailyLog', 'byCatDate', [cat.code, entryDate]);
    const freshExisting = freshRows[0] || null;
    // kcalは給餈側でキャッシュ更新される値なので、ここでの保存で消さないよう既存値を引き継ぐ
    const data = {
      ...(freshExisting || {}),
      catCode: cat.code,
      date: entryDate,
      weight: weightVal === '' ? null : Number(weightVal),
      urineAmount: urineVal === '' ? null : Number(urineVal),
      events: selectedEvents,
      memo: memoVal,
      invalid: freshExisting ? !!freshExisting.invalid : false
    };
    if (freshExisting) data.id = freshExisting.id;
    await put('dailyLog', data);
    alert('保存しました');
    renderDailySection(host, cat, state, refreshCalendar, rerenderAll);
    if (refreshCalendar) refreshCalendar();
  });
}

// ===== グラフ（体重・カロリー・尿量の月次推移） =====
// series: [{day, value|null}, ...]（値が無い日はnull＝グラフを途切れさせる）
function buildTrendChartSvg(series, daysInMonth, opts) {
  const { color = '#d8792f', unit = '' } = opts || {};
  const points = series.filter(p => p.value != null);
  if (points.length === 0) return null;

  let min = Math.min(...points.map(p => p.value));
  let max = Math.max(...points.map(p => p.value));
  if (min === max) { min -= 1; max += 1; }
  const fmt = (v) => String(Math.round(v * 100) / 100);

  const width = 300, height = 110;
  const padLeft = 32, padRight = 8, padTop = 10, padBottom = 16;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const xFor = (day) => daysInMonth > 1 ? padLeft + ((day - 1) / (daysInMonth - 1)) * plotW : padLeft + plotW / 2;
  const yFor = (v) => padTop + (1 - (v - min) / (max - min)) * plotH;

  // 記録が連続している区間だけを線でつなぐ（記録の無い日はグラフを途切れさせる）
  const runs = [];
  let current = [];
  series.forEach(p => {
    if (p.value != null) { current.push(p); }
    else if (current.length) { runs.push(current); current = []; }
  });
  if (current.length) runs.push(current);

  // 記録の無い日をまたぐ区間は、薄い色の線でつなぐ（連続区間の線は濃いまま上に重ねる）
  const gapLine = points.length >= 2
    ? `<polyline points="${points.map(p => `${xFor(p.day).toFixed(1)},${yFor(p.value).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-opacity="0.35" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
    : '';

  const polylines = gapLine + runs.filter(r => r.length >= 2).map(r =>
    `<polyline points="${r.map(p => `${xFor(p.day).toFixed(1)},${yFor(p.value).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  ).join('');

  const dots = points.map(p =>
    `<circle cx="${xFor(p.day).toFixed(1)}" cy="${yFor(p.value).toFixed(1)}" r="2.5" fill="${color}"><title>${escapeHtml(`${p.day}日: ${fmt(p.value)}${unit}`)}</title></circle>`
  ).join('');

  const last = points[points.length - 1];
  const lastLabelX = Math.min(xFor(last.day) + 4, width - padRight - 30);
  const lastLabelY = Math.max(yFor(last.value) - 6, padTop + 8);
  const lastLabel = `<text x="${lastLabelX.toFixed(1)}" y="${lastLabelY.toFixed(1)}" font-size="9" fill="${color}">${escapeHtml(`${fmt(last.value)}${unit}`)}</text>`;

  const gridMax = `<line x1="${padLeft}" y1="${padTop}" x2="${width - padRight}" y2="${padTop}" stroke="#eee" stroke-width="1"/><text x="1" y="${padTop + 3}" font-size="8" fill="#999">${escapeHtml(fmt(max))}</text>`;
  const gridMin = `<line x1="${padLeft}" y1="${height - padBottom}" x2="${width - padRight}" y2="${height - padBottom}" stroke="#eee" stroke-width="1"/><text x="1" y="${height - padBottom + 3}" font-size="8" fill="#999">${escapeHtml(fmt(min))}</text>`;

  const xLabelFirst = `<text x="${padLeft}" y="${height - 2}" font-size="8" fill="#999" text-anchor="start">1日</text>`;
  const xLabelLast = `<text x="${width - padRight}" y="${height - 2}" font-size="8" fill="#999" text-anchor="end">${daysInMonth}日</text>`;

  return `<svg viewBox="0 0 ${width} ${height}" class="trend-chart" role="img" aria-label="${escapeHtml(`推移グラフ、最新値 ${fmt(last.value)}${unit}`)}">${gridMax}${gridMin}${polylines}${dots}${lastLabel}${xLabelFirst}${xLabelLast}</svg>`;
}

const GRAPH_METRICS = [
  { key: 'weight', field: 'weight', icon: '⚖️', title: '体重推移', unit: 'kg' },
  { key: 'kcal', field: 'kcal', icon: '🔥', title: 'カロリー推移', unit: 'kcal' },
  { key: 'urine', field: 'urineAmount', icon: '💧', title: '尿量推移', unit: 'ml' }
];

async function renderGraphSection(host, cat, state, rerenderAll) {
  const y = state.calendarMonth.getFullYear();
  const m = state.calendarMonth.getMonth();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const monthPrefix = `${y}-${String(m + 1).padStart(2, '0')}-`;

  const rowByDate = new Map(
    (await getByCatMonth('dailyLog', cat.code, monthPrefix))
      .filter(r => r.date && r.date.startsWith(monthPrefix) && !r.invalid)
      .map(r => [r.date, r])
  );

  function seriesFor(field) {
    const arr = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${monthPrefix}${String(d).padStart(2, '0')}`;
      const row = rowByDate.get(dateStr);
      arr.push({ day: d, value: row && row[field] != null ? row[field] : null });
    }
    return arr;
  }

  const cardsHtml = GRAPH_METRICS.map(metric => {
    const series = seriesFor(metric.field);
    const svg = buildTrendChartSvg(series, daysInMonth, { unit: metric.unit });
    const points = series.filter(p => p.value != null);
    const last = points[points.length - 1];
    const lastText = last ? `最新: ${last.value}${metric.unit}（${m + 1}/${last.day}）` : '';
    return `<div class="card">
      <div class="card-title">${metric.icon} ${escapeHtml(metric.title)}</div>
      ${svg || '<div class="muted">この月はデータがありません</div>'}
      ${lastText ? `<div class="muted">${escapeHtml(lastText)}</div>` : ''}
    </div>`;
  }).join('');

  host.innerHTML = `
    <div class="card">
      <div class="card-title cal-nav">
        <button id="prevMonth" class="btn-tiny">＜</button>
        <span>${y}年${m + 1}月</span>
        <button id="nextMonth" class="btn-tiny">＞</button>
      </div>
    </div>
    ${cardsHtml}
  `;

  host.querySelector('#prevMonth').addEventListener('click', () => {
    state.calendarMonth = new Date(y, m - 1, 1);
    rerenderAll();
  });
  host.querySelector('#nextMonth').addEventListener('click', () => {
    state.calendarMonth = new Date(y, m + 1, 1);
    rerenderAll();
  });
}

// ===== カレンダー =====
// セクション(タブ)ごとにカレンダーの中身を変える。
// 食事/薬/うんち/ゲロタブは「絞り込み用プルダウン」を出し、選んだ品目・状態を含む日だけタブと同じ絵文字でマークする
// （未選択＝すべての場合は今まで通りそのタブの記録がある日すべてをマーク）。
// メモタブは絞り込みなしで記録の有無だけを丸ドットで表示。
// 日々タブは💩🤮の有無（状態は問わない）＋🔥カロリー（dailyLogにキャッシュ済みの値を読むだけ。月ごとに給餈ログを
// 集計し直すと重くなるため、給餈の入力・編集・削除の都度dailyLog.kcalを更新している＝recomputeDailyKcal）。
async function buildCalendarFilterOptionsHtml(section) {
  if (section === 'feeding') {
    const { getAll } = await import('./db.js');
    const foods = await getAll('foodMaster');
    const recipes = await getAll('recipeMaster');
    let html = '<option value="">すべて</option>';
    if (foods.length) html += `<optgroup label="餌">${foods.map(f => `<option value="F:${escapeHtml(f.code)}">${escapeHtml(f.name)}</option>`).join('')}</optgroup>`;
    if (recipes.length) html += `<optgroup label="レシピ">${recipes.map(r => `<option value="R:${escapeHtml(r.code)}">${escapeHtml(r.name)}</option>`).join('')}</optgroup>`;
    return html;
  }
  if (section === 'medicine') {
    const { getAll } = await import('./db.js');
    const meds = await getAll('medicineMaster');
    return '<option value="">すべて</option>' + meds.map(m => `<option value="${escapeHtml(m.code)}">${escapeHtml(m.name)}</option>`).join('');
  }
  if (section === 'poop' || section === 'vomit') {
    const category = section === 'poop' ? STOOL_STATE_CATEGORY : VOMIT_STATE_CATEGORY;
    const states = (await getByIndex('codeMaster', 'byCategory', category)).filter(s => s.code !== '');
    return '<option value="">すべて</option>' + states.map(s => `<option value="${escapeHtml(s.code)}">${escapeHtml(s.name)}</option>`).join('');
  }
  if (section === 'memo') {
    const categories = (await getByIndex('codeMaster', 'byCategory', MEMO_CATEGORY)).filter(c => c.code !== '');
    return '<option value="">すべて</option>' + categories.map(c => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.abbr ? `${c.abbr} ${c.name}` : c.name)}</option>`).join('');
  }
  return '';
}

async function renderCalendarSection(host, cat, state, container) {
  if (!state.calFilter) state.calFilter = {};
  const section = state.activeSection;
  const hasFilter = section === 'feeding' || section === 'medicine' || section === 'poop' || section === 'vomit' || section === 'memo';
  const filterValue = state.calFilter[section] || '';

  // カレンダーに表示する月の分だけ読む（全期間を読まない）
  const calY = state.calendarMonth.getFullYear();
  const calM = state.calendarMonth.getMonth();
  const calPrefix = `${calY}-${String(calM + 1).padStart(2, '0')}-`;
  const byMonth = (store) => getByCatMonth(store, cat.code, calPrefix);

  const dailyRows = await byMonth('dailyLog');
  const invalidDates = new Set(dailyRows.filter(r => r.invalid).map(r => r.date));

  let markedDates = new Set();
  let markerIcon = '';
  let dailyMode = false;
  let poopDates = null, vomitDates = null, kcalByDate = null;

  if (section === 'feeding') {
    markerIcon = '🍽️';
    const rows = (await byMonth('feedingLog')).filter(e => e.kind === 'INTAKE');
    const filtered = filterValue
      ? rows.filter(e => `${e.sourceType === 'RECIPE' ? 'R' : 'F'}:${e.sourceCode}` === filterValue)
      : rows;
    markedDates = new Set(filtered.map(e => e.date));
  } else if (section === 'medicine') {
    markerIcon = '💊';
    const rows = await byMonth('medicineLog');
    const filtered = filterValue ? rows.filter(e => e.medicineCode === filterValue) : rows;
    markedDates = new Set(filtered.map(e => e.date));
  } else if (section === 'poop' || section === 'vomit') {
    const type = section === 'poop' ? 'POOP' : 'VOMIT';
    markerIcon = type === 'POOP' ? '💩' : '🤮';
    const rows = (await byMonth('excretionLog')).filter(e => e.type === type);
    const filtered = filterValue ? rows.filter(e => excretionStateCodes(e).includes(filterValue)) : rows;
    markedDates = new Set(filtered.map(e => e.date));
  } else if (section === 'memo') {
    markerIcon = '📝';
    const rows = await byMonth('memoLog');
    const filtered = filterValue ? rows.filter(e => (e.categories || []).includes(filterValue)) : rows;
    markedDates = new Set(filtered.map(e => e.date));
  } else if (section === 'daily') {
    dailyMode = true;
    const excretionRows = await byMonth('excretionLog');
    poopDates = new Set(excretionRows.filter(e => e.type === 'POOP').map(e => e.date));
    vomitDates = new Set(excretionRows.filter(e => e.type === 'VOMIT').map(e => e.date));
    kcalByDate = new Map(dailyRows.map(r => [r.date, r.kcal || 0]));
  }

  const filterOptionsHtml = hasFilter ? await buildCalendarFilterOptionsHtml(section) : '';

  const y = state.calendarMonth.getFullYear();
  const m = state.calendarMonth.getMonth();
  const firstDay = new Date(y, m, 1);
  const lastDay = new Date(y, m + 1, 0);
  const startWeekday = firstDay.getDay();

  let cells = '';
  for (let i = 0; i < startWeekday; i++) cells += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= lastDay.getDate(); d++) {
    const dateObj = new Date(y, m, d);
    const dateStr = formatDate(dateObj);
    const isInvalid = invalidDates.has(dateStr);
    const invalidClass = isInvalid ? 'invalid-day' : '';
    const selected = dateStr === state.date ? 'selected' : '';
    const isToday = dateStr === logicalTodayStr() ? 'is-today' : '';

    let bodyHtml = '';
    let markedClass = '';
    if (isInvalid) {
      bodyHtml = '<span class="dot invalid-dot">×</span>';
    } else if (dailyMode) {
      const marks = `${poopDates.has(dateStr) ? '💩' : ''}${vomitDates.has(dateStr) ? '🤮' : ''}`;
      const kcal = kcalByDate.get(dateStr) || 0;
      if (marks || kcal) markedClass = 'marked';
      bodyHtml = `${marks ? `<div class="cal-daily-marks">${marks}</div>` : ''}${kcal ? `<div class="cal-kcal">🔥${Math.round(kcal)}</div>` : ''}`;
    } else if (markedDates.has(dateStr)) {
      markedClass = 'marked';
      bodyHtml = `<span class="cal-mark-icon">${markerIcon}</span>`;
    }

    cells += `<div class="cal-cell ${markedClass} ${invalidClass} ${selected} ${isToday}" data-date="${dateStr}" title="${isInvalid ? '記録なしの日' : ''}">${d}${bodyHtml}</div>`;
  }

  host.innerHTML = `
    <div class="card calendar-card">
      <div class="card-title cal-nav">
        <button id="prevMonth" class="btn-tiny">＜</button>
        <span>${y}年${m + 1}月</span>
        <button id="nextMonth" class="btn-tiny">＞</button>
      </div>
      ${hasFilter ? `<div class="field"><label>カレンダーの絞り込み</label><select id="calFilterSelect">${filterOptionsHtml}</select></div>` : ''}
      <div class="cal-grid cal-weekday">
        <div>日</div><div>月</div><div>火</div><div>水</div><div>木</div><div>金</div><div>土</div>
      </div>
      <div class="cal-grid">${cells}</div>
    </div>
  `;

  const filterSelect = host.querySelector('#calFilterSelect');
  if (filterSelect) {
    filterSelect.value = filterValue;
    filterSelect.addEventListener('change', () => {
      state.calFilter[section] = filterSelect.value;
      renderCalendarSection(host, cat, state, container);
    });
  }

  host.querySelector('#prevMonth').addEventListener('click', () => {
    state.calendarMonth = new Date(y, m - 1, 1);
    renderCatTab(container, cat.code);
  });
  host.querySelector('#nextMonth').addEventListener('click', () => {
    state.calendarMonth = new Date(y, m + 1, 1);
    renderCatTab(container, cat.code);
  });
  host.querySelectorAll('[data-date]').forEach(cell => cell.addEventListener('click', () => {
    state.date = cell.dataset.date;
    renderCatTab(container, cat.code);
  }));
}
