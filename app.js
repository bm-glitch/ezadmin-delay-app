// =============================================
// 이지어드민 직접 추출 (크롬 확장 전용)
// =============================================

// 페이지에 주입될 함수 - 모든 테이블 데이터 추출
function page_extractAllTables() {
  var result = [];
  var tables = document.querySelectorAll('table');
  for (var t = 0; t < tables.length; t++) {
    var table = tables[t];
    var rows = Array.from(table.querySelectorAll('tr'));
    if (rows.length < 2) continue;

    // 헤더 찾기
    var headers = [];
    var startRow = 0;
    for (var r = 0; r < Math.min(rows.length, 4); r++) {
      var ths = rows[r].querySelectorAll('th');
      if (ths.length >= 2) {
        headers = Array.from(ths).map(function(th) {
          return th.textContent.trim().replace(/\s+/g, ' ');
        });
        startRow = r + 1;
        break;
      }
    }
    if (!headers.length) {
      var tds0 = rows[0].querySelectorAll('td');
      if (tds0.length >= 3) {
        headers = Array.from(tds0).map(function(td) {
          return td.textContent.trim().replace(/\s+/g, ' ');
        });
        startRow = 1;
      }
    }
    if (!headers.length) continue;

    var data = [];
    for (var r2 = startRow; r2 < rows.length; r2++) {
      var cells = rows[r2].querySelectorAll('td');
      if (!cells.length) continue;
      var row = {};
      for (var c = 0; c < headers.length; c++) {
        row[headers[c] || ('col' + c)] = cells[c]
          ? cells[c].textContent.trim().replace(/\s+/g, ' ')
          : '';
      }
      data.push(row);
    }
    if (data.length > 0) {
      result.push({ headers: headers, data: data });
    }
  }
  return result;
}

// 이지어드민 탭 찾기
async function findEzadminTab() {
  if (typeof chrome === 'undefined' || !chrome.tabs) return null;
  var tabs = await chrome.tabs.query({});
  return tabs.find(function(t) {
    return t.url && t.url.includes('ezadmin.co.kr');
  }) || null;
}

// 이지어드민에서 직접 가져오기
async function fetchFromEzadmin() {
  if (typeof chrome === 'undefined' || !chrome.tabs) {
    alert('이 기능은 크롬 확장 프로그램으로 실행해야 합니다.\n\n파일 업로드를 이용해주세요.');
    return;
  }

  var btn = document.getElementById('fetchEzBtn');
  var origText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 가져오는 중...'; }

  try {
    // 이지어드민 탭 찾기
    var ezTab = await findEzadminTab();
    if (!ezTab) {
      alert('이지어드민 탭을 찾을 수 없습니다.\n\n크롬에서 이지어드민 주문 목록 페이지를 먼저 열어두세요.');
      return;
    }

    // 탭 활성화 후 스크립트 실행
    await chrome.tabs.update(ezTab.id, { active: true });

    // 잠깐 대기 (탭 포커스 후 안정화)
    await new Promise(function(r) { setTimeout(r, 500); });

    // 모든 프레임에서 테이블 추출
    var results = await chrome.scripting.executeScript({
      target: { tabId: ezTab.id, allFrames: true },
      func: page_extractAllTables
    });

    var allTables = results.flatMap(function(r) { return r.result || []; });

    // 가장 큰 테이블 선택 (데이터 행이 가장 많은 것)
    var best = allTables.reduce(function(prev, curr) {
      return (!prev || curr.data.length > prev.data.length) ? curr : prev;
    }, null);

    if (!best || best.data.length === 0) {
      alert('이지어드민 페이지에서 테이블 데이터를 찾지 못했습니다.\n\n주문 목록이 화면에 표시된 상태인지 확인해주세요.');
      return;
    }

    // 데이터 적용
    state.columns = best.headers;
    state.rawRows = best.data;
    state.mapping = detectMapping(best.headers);

    // 컬럼 매핑 확인 UI 표시
    document.getElementById('uploadModal').classList.remove('hidden');
    setUploadStatus('success', '✅ ' + best.data.length + '행 로드 완료 (탭: ' + (ezTab.title || ezTab.url) + ')');
    showColumnMapping();

  } catch(e) {
    alert('오류: ' + e.message);
    console.error(e);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origText; }
  }
}

// =============================================
// 상태
// =============================================
var state = {
  rawRows: [],         // 원본 데이터
  filteredRows: [],    // 필터 적용 후
  columns: [],         // 파일 헤더
  mapping: {},         // 컬럼 매핑 { order_no, order_date, channel, category, status, product_name, product_code, ship_date }
  settings: {
    delayThreshold: 3,
    severeThreshold: 7,
  },
  sort: { col: null, dir: 'asc' },
  period: 0,           // 0 = 전체
  dateFrom: null,
  dateTo: null,
  quickFilter: 'all',
};

// =============================================
// 컬럼 자동 감지
// =============================================
var COL_PATTERNS = {
  order_no:     ['주문번호', '주문 번호', '오더번호', 'order'],
  order_date:   ['주문일', '주문일시', '발주일', '주문날짜', '결제일', '주문 일'],
  product_name: ['상품명', '상품이름', '상품 이름', '품명'],
  product_code: ['상품코드', '상품 코드', '품번', '코드'],
  channel:      ['채널', '판매처', '판매채널', '판매 채널', '채널명', '플랫폼', '쇼핑몰'],
  category:     ['카테고리', '분류', '상품분류', '품종', '종류'],
  status:       ['상태', '주문상태', '출고상태', '배송상태', '처리상태'],
  ship_date:    ['출고일', '배송일', '발송일', '출고일시', '배송완료일'],
  qty:          ['수량', '주문수량', '발주수량'],
  amount:       ['결제금액', '주문금액', '금액', '매출'],
  recipient:    ['수령인', '받는분', '받는사람'],
};

function detectMapping(headers) {
  var map = {};
  headers.forEach(function(h) {
    var hLower = h.replace(/\s/g, '').toLowerCase();
    Object.keys(COL_PATTERNS).forEach(function(key) {
      if (map[key]) return;
      var patterns = COL_PATTERNS[key];
      var matched = patterns.some(function(p) {
        return hLower.includes(p.replace(/\s/g, '').toLowerCase());
      });
      if (matched) map[key] = h;
    });
  });
  return map;
}

// =============================================
// 날짜 파싱
// =============================================
function parseDate(val) {
  if (!val) return null;
  var s = String(val).trim();
  // 엑셀 시리얼 숫자
  if (/^\d{5}$/.test(s)) {
    var d = new Date((parseInt(s) - 25569) * 86400 * 1000);
    return d;
  }
  // YYYYMMDD
  if (/^\d{8}$/.test(s)) {
    return new Date(s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8));
  }
  // 다양한 구분자 허용
  s = s.replace(/\./g, '-').replace(/\//g, '-');
  var d = new Date(s);
  return isNaN(d) ? null : d;
}

function daysBetween(a, b) {
  a = new Date(a); b = new Date(b);
  a.setHours(0,0,0,0); b.setHours(0,0,0,0);
  return Math.round((b - a) / 86400000);
}

function today0() {
  var d = new Date(); d.setHours(0,0,0,0); return d;
}

function fmtDate(d) {
  if (!d) return '-';
  var y = d.getFullYear();
  var m = String(d.getMonth()+1).padStart(2,'0');
  var day = String(d.getDate()).padStart(2,'0');
  return y+'-'+m+'-'+day;
}

// =============================================
// 지연 계산
// =============================================
var DONE_STATUS = ['출고완료', '배송완료', '배송중', '배달중', '완료', 'done', 'shipped', 'delivered'];

function isDone(statusVal) {
  if (!statusVal) return false;
  var s = String(statusVal).trim();
  return DONE_STATUS.some(function(k) { return s.includes(k); });
}

function calcDelayDays(row) {
  var map = state.mapping;
  var orderDate = parseDate(row[map.order_date]);
  if (!orderDate) return null;

  var statusVal = map.status ? row[map.status] : '';
  var shipDate  = map.ship_date ? parseDate(row[map.ship_date]) : null;

  if (shipDate) {
    return daysBetween(orderDate, shipDate);
  }
  if (!isDone(statusVal)) {
    return daysBetween(orderDate, today0());
  }
  return 0;
}

function delayBadge(days, threshold, severe) {
  if (days === null) return '<span class="badge badge-gray">-</span>';
  if (days < threshold) return '<span class="badge badge-green">' + days + '일</span>';
  if (days < severe)    return '<span class="badge badge-yellow">' + days + '일</span>';
  if (days < 14)        return '<span class="badge badge-orange">' + days + '일</span>';
  return '<span class="badge badge-red">' + days + '일 🔴</span>';
}

function statusBadge(val) {
  if (!val) return '<span class="badge badge-gray">-</span>';
  var s = String(val).trim();
  if (isDone(s)) return '<span class="badge badge-blue">' + s + '</span>';
  if (s.includes('취소') || s.includes('반품')) return '<span class="badge badge-gray">' + s + '</span>';
  return '<span class="badge badge-orange">' + s + '</span>';
}

// =============================================
// 필터 & 렌더링
// =============================================
function applyFilters() {
  var channel   = document.getElementById('filterChannel').value;
  var category  = document.getElementById('filterCategory').value;
  var statusVal = document.getElementById('filterStatus').value;
  var threshold = parseInt(document.getElementById('delayThreshold').value) || state.settings.delayThreshold;
  var search    = document.getElementById('searchInput').value.toLowerCase();
  var quick     = state.quickFilter;

  var rows = state.rawRows.filter(function(row) {
    // 기간 필터
    if (state.period > 0) {
      var od = parseDate(row[state.mapping.order_date]);
      if (od) {
        var cutoff = new Date(today0());
        cutoff.setDate(cutoff.getDate() - state.period);
        if (od < cutoff) return false;
      }
    }
    if (state.dateFrom) {
      var od2 = parseDate(row[state.mapping.order_date]);
      if (od2 && od2 < state.dateFrom) return false;
    }
    if (state.dateTo) {
      var od3 = parseDate(row[state.mapping.order_date]);
      if (od3 && od3 > state.dateTo) return false;
    }

    // 채널
    if (channel && row[state.mapping.channel] !== channel) return false;
    // 카테고리
    if (category && row[state.mapping.category] !== category) return false;
    // 상태
    if (statusVal && row[state.mapping.status] !== statusVal) return false;

    // 지연 기준
    var d = calcDelayDays(row);
    if (d === null || d < threshold) return false;
    // 완료된 것 제외 (출고완료인데 지연은 표시 안 함)
    if (isDone(row[state.mapping.status]) && d < threshold) return false;

    // 빠른 필터
    if (quick === 'severe' && (d === null || d < state.settings.severeThreshold)) return false;
    if (quick === 'today') {
      var od4 = parseDate(row[state.mapping.order_date]);
      if (od4) {
        var diff = daysBetween(od4, today0());
        if (diff > 1) return false;
      }
    }

    // 검색
    if (search) {
      var haystack = [
        row[state.mapping.order_no],
        row[state.mapping.product_name],
        row[state.mapping.channel],
        row[state.mapping.category],
      ].join(' ').toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  // 정렬
  if (state.sort.col !== null) {
    var col = state.sort.col;
    var dir = state.sort.dir === 'asc' ? 1 : -1;
    rows.sort(function(a, b) {
      var av = a[col] || '';
      var bv = b[col] || '';
      if (col === '__delay') { av = calcDelayDays(a)||0; bv = calcDelayDays(b)||0; }
      if (typeof av === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv), 'ko') * dir;
    });
  } else {
    // 기본: 지연일수 내림차순
    rows.sort(function(a, b) {
      return (calcDelayDays(b)||0) - (calcDelayDays(a)||0);
    });
  }

  state.filteredRows = rows;
  renderTable();
  renderSummary();
}

function renderSummary() {
  var rows = state.filteredRows;
  var threshold = parseInt(document.getElementById('delayThreshold').value) || 3;
  var severe = state.settings.severeThreshold;

  var total = rows.length;
  var severeCount = rows.filter(function(r) { var d = calcDelayDays(r); return d !== null && d >= severe; }).length;
  var days = rows.map(function(r) { return calcDelayDays(r); }).filter(function(d) { return d !== null && d >= 0; });
  var avgDays = days.length ? (days.reduce(function(a,b){return a+b;},0)/days.length).toFixed(1) : '-';

  // 채널 집계
  var channelMap = {};
  rows.forEach(function(r) {
    var ch = (state.mapping.channel ? r[state.mapping.channel] : '') || '미분류';
    channelMap[ch] = (channelMap[ch] || 0) + 1;
  });
  var channelCount = Object.keys(channelMap).length;

  document.getElementById('cardTotal').textContent    = total + '건';
  document.getElementById('cardSevere').textContent   = severeCount + '건';
  document.getElementById('cardAvgDays').textContent  = avgDays === '-' ? '-' : avgDays + '일';
  document.getElementById('cardChannels').textContent = channelCount > 0 ? channelCount + '개' : '-';
  document.getElementById('cardTotalSub').textContent = threshold + '일 이상 지연';
  document.getElementById('resultCount').textContent  = total + '건';

  // 채널 칩
  var view = document.querySelector('.nav-item.active') ? document.querySelector('.nav-item.active').dataset.view : 'dashboard';
  var channelSection = document.getElementById('channelSummarySection');
  var categorySection = document.getElementById('categorySummarySection');

  if (total > 0 && (view === 'channel' || view === 'dashboard')) {
    channelSection.classList.remove('hidden');
    var sorted = Object.entries(channelMap).sort(function(a,b){return b[1]-a[1];});
    document.getElementById('channelCards').innerHTML = sorted.map(function(e) {
      var ch = e[0], cnt = e[1];
      var chRows = rows.filter(function(r){return (r[state.mapping.channel]||'미분류')===ch;});
      var chDays = chRows.map(function(r){return calcDelayDays(r)||0;});
      var chAvg = chDays.length ? (chDays.reduce(function(a,b){return a+b;},0)/chDays.length).toFixed(1) : '-';
      return '<div class="channel-chip"><div class="channel-chip-name">'+ch+'</div><div class="channel-chip-count">'+cnt+'건</div><div class="channel-chip-avg">평균 '+chAvg+'일</div></div>';
    }).join('');
  } else {
    channelSection.classList.add('hidden');
  }

  // 카테고리 칩
  if (total > 0 && view === 'category') {
    categorySection.classList.remove('hidden');
    var catMap = {};
    rows.forEach(function(r) {
      var cat = (state.mapping.category ? r[state.mapping.category] : '') || '미분류';
      catMap[cat] = (catMap[cat] || 0) + 1;
    });
    var sortedCat = Object.entries(catMap).sort(function(a,b){return b[1]-a[1];});
    document.getElementById('categoryCards').innerHTML = sortedCat.map(function(e) {
      return '<div class="channel-chip"><div class="channel-chip-name">'+e[0]+'</div><div class="channel-chip-count">'+e[1]+'건</div></div>';
    }).join('');
  } else {
    categorySection.classList.add('hidden');
  }
}

// =============================================
// 테이블 렌더링
// =============================================
var DISPLAY_COLS = [
  { key: 'order_no',      label: '주문번호' },
  { key: 'order_date',    label: '주문일' },
  { key: 'product_name',  label: '상품명' },
  { key: 'product_code',  label: '상품코드' },
  { key: 'channel',       label: '채널' },
  { key: 'category',      label: '카테고리' },
  { key: 'qty',           label: '수량' },
  { key: 'status',        label: '상태' },
  { key: 'ship_date',     label: '출고일' },
  { key: '__delay',       label: '지연일수' },
];

function renderTable() {
  var rows = state.filteredRows;
  var map  = state.mapping;
  var threshold = parseInt(document.getElementById('delayThreshold').value) || 3;
  var severe    = state.settings.severeThreshold;

  // 헤더
  var header = document.getElementById('tableHeader');
  header.innerHTML = DISPLAY_COLS.map(function(c) {
    var cls = state.sort.col === (c.key === '__delay' ? '__delay' : map[c.key]) ? ('sorted-'+state.sort.dir) : '';
    return '<th class="'+cls+'" data-col="'+(c.key === '__delay' ? '__delay' : (map[c.key]||''))+'">'+c.label+'</th>';
  }).join('');

  // 바디
  var tbody = document.getElementById('tableBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="'+DISPLAY_COLS.length+'" class="empty-cell"><div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-title">조건에 맞는 지연 건이 없습니다</div></div></td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(function(row) {
    var delay = calcDelayDays(row);
    var tds = DISPLAY_COLS.map(function(c) {
      if (c.key === '__delay') {
        return '<td>' + delayBadge(delay, threshold, severe) + '</td>';
      }
      if (c.key === 'status') {
        return '<td>' + statusBadge(row[map[c.key]]) + '</td>';
      }
      var v = map[c.key] ? (row[map[c.key]] || '-') : '-';
      if (c.key === 'order_date' || c.key === 'ship_date') {
        var d = parseDate(v);
        v = d ? fmtDate(d) : v;
      }
      return '<td title="'+v+'">'+v+'</td>';
    });
    // 행 배경색 (심각 여부)
    var rowClass = '';
    if (delay !== null && delay >= severe) rowClass = 'style="background:#fff5f5"';
    return '<tr '+rowClass+'>'+tds.join('')+'</tr>';
  }).join('');

  // 헤더 클릭 → 정렬
  header.querySelectorAll('th').forEach(function(th) {
    th.addEventListener('click', function() {
      var col = this.dataset.col;
      if (!col) return;
      if (state.sort.col === col) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort.col = col;
        state.sort.dir = 'asc';
      }
      applyFilters();
    });
  });
}

// =============================================
// 필터 드롭다운 채우기
// =============================================
function populateFilters() {
  var map = state.mapping;
  var rows = state.rawRows;

  function fillSelect(id, key) {
    var sel = document.getElementById(id);
    var cur = sel.value;
    var vals = [];
    rows.forEach(function(r) {
      var v = map[key] ? r[map[key]] : null;
      if (v && !vals.includes(v)) vals.push(v);
    });
    vals.sort(function(a,b){return String(a).localeCompare(String(b),'ko');});
    sel.innerHTML = '<option value="">전체</option>' + vals.map(function(v){ return '<option value="'+v+'"'+(v===cur?' selected':'')+'>'+v+'</option>'; }).join('');
  }

  fillSelect('filterChannel',  'channel');
  fillSelect('filterCategory', 'category');
  fillSelect('filterStatus',   'status');
}

// =============================================
// 엑셀 파싱
// =============================================
function parseFile(file) {
  setUploadStatus('loading', '📖 파일을 읽는 중...');
  var reader = new FileReader();
  reader.onload = function(e) {
    try {
      var data = e.target.result;
      var wb = XLSX.read(data, { type: 'binary', cellDates: true });
      var ws = wb.Sheets[wb.SheetNames[0]];
      var json = XLSX.utils.sheet_to_json(ws, { defval: '' });

      if (!json.length) {
        setUploadStatus('error', '❌ 데이터가 없습니다.');
        return;
      }

      state.columns = Object.keys(json[0]);
      state.rawRows = json;
      state.mapping = detectMapping(state.columns);

      setUploadStatus('success', '✅ ' + json.length + '행 로드 완료');
      showColumnMapping();
    } catch(err) {
      setUploadStatus('error', '❌ 파일 읽기 실패: ' + err.message);
    }
  };
  reader.readAsBinaryString(file);
}

function setUploadStatus(type, msg) {
  var el = document.getElementById('uploadStatus');
  el.className = 'upload-status ' + type;
  el.textContent = msg;
  el.classList.remove('hidden');
}

// =============================================
// 컬럼 매핑 UI
// =============================================
var MAPPING_LABELS = {
  order_no:     '주문번호 *',
  order_date:   '주문일(발주일) *',
  product_name: '상품명',
  product_code: '상품코드',
  channel:      '채널(판매처) *',
  category:     '카테고리',
  status:       '주문 상태',
  ship_date:    '출고일',
  qty:          '수량',
};

function showColumnMapping() {
  var section = document.getElementById('columnMapping');
  var grid = document.getElementById('mappingGrid');
  var map = state.mapping;
  var cols = state.columns;
  var optionsHtml = '<option value="">(없음)</option>' + cols.map(function(c){ return '<option>'+c+'</option>'; }).join('');

  grid.innerHTML = Object.keys(MAPPING_LABELS).map(function(key) {
    var val = map[key] || '';
    return '<div class="mapping-item"><label>'+MAPPING_LABELS[key]+'</label>'
      + '<select id="map_'+key+'">'+cols.map(function(c){
          return '<option value="'+c+'"'+(c===val?' selected':'')+'>'+c+'</option>';
        }).join('')
      + '<option value=""'+(val?'':' selected')+'>(없음)</option>'
      + '</select></div>';
  }).join('');

  section.classList.remove('hidden');
}

function confirmMapping() {
  Object.keys(MAPPING_LABELS).forEach(function(key) {
    var el = document.getElementById('map_'+key);
    if (el) state.mapping[key] = el.value || null;
  });

  if (!state.mapping.order_date) {
    alert('주문일(발주일) 컬럼을 선택해주세요.');
    return;
  }

  // 모달 닫기
  document.getElementById('uploadModal').classList.add('hidden');
  document.getElementById('columnMapping').classList.add('hidden');

  // 데이터 적용
  populateFilters();
  applyFilters();
}

// =============================================
// Excel 내보내기
// =============================================
function exportExcel() {
  if (!state.filteredRows.length) { alert('내보낼 데이터가 없습니다.'); return; }
  var map = state.mapping;
  var threshold = parseInt(document.getElementById('delayThreshold').value) || 3;

  var exportData = state.filteredRows.map(function(row) {
    var obj = {};
    DISPLAY_COLS.forEach(function(c) {
      if (c.key === '__delay') {
        obj['지연일수'] = calcDelayDays(row);
      } else if (map[c.key]) {
        obj[c.label] = row[map[c.key]];
      }
    });
    return obj;
  });

  var ws = XLSX.utils.json_to_sheet(exportData);
  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '배송지연목록');
  var today = fmtDate(today0()).replace(/-/g,'');
  XLSX.writeFile(wb, '배송지연분석_'+today+'.xlsx');
}

// =============================================
// 뷰 전환
// =============================================
function switchView(view) {
  var titles = {
    dashboard: ['통합 대시보드',    '발주일 기준 배송 지연 현황을 채널·카테고리별로 분석합니다'],
    channel:   ['채널별 분석',      '판매 채널별 배송 지연 현황을 확인합니다'],
    category:  ['카테고리별 분석',  '카테고리별 배송 지연 현황을 확인합니다'],
    orders:    ['전체 지연 목록',   '지연된 모든 주문을 확인합니다'],
    settings:  ['설정',             '지연 기준 및 분류 설정'],
  };
  var t = titles[view] || ['대시보드',''];
  document.getElementById('pageTitle').textContent = t[0];
  document.getElementById('pageSub').textContent   = t[1];

  document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
  var target = document.querySelector('[data-view="'+view+'"]');
  if (target) target.classList.add('active');

  // 설정 뷰
  var settingsEl = document.getElementById('settingsView');
  var mainContent = document.querySelector('.table-wrap');
  var searchBar   = document.querySelector('.search-bar');
  var summaryCards= document.querySelector('.summary-cards');

  if (view === 'settings') {
    settingsEl.classList.add('show');
    if (mainContent) mainContent.style.display = 'none';
    if (searchBar)   searchBar.style.display = 'none';
  } else {
    settingsEl.classList.remove('show');
    if (mainContent) mainContent.style.display = '';
    if (searchBar)   searchBar.style.display = '';
    applyFilters();
  }
}

// =============================================
// 이벤트 등록
// =============================================
document.addEventListener('DOMContentLoaded', function() {

  // 내비게이션
  document.querySelectorAll('.nav-item[data-view]').forEach(function(el) {
    el.addEventListener('click', function(e) {
      e.preventDefault();
      switchView(this.dataset.view);
    });
  });
  document.getElementById('uploadNav').addEventListener('click', function(e) {
    e.preventDefault();
    document.getElementById('uploadModal').classList.remove('hidden');
  });
  // 이지어드민에서 가져오기 버튼들
  document.getElementById('fetchEzBtn').addEventListener('click', fetchFromEzadmin);
  var emptyFetch = document.getElementById('emptyFetchBtn');
  if (emptyFetch) emptyFetch.addEventListener('click', fetchFromEzadmin);
  // 파일 업로드 버튼
  var uploadExcelBtn = document.getElementById('uploadExcelBtn');
  if (uploadExcelBtn) uploadExcelBtn.addEventListener('click', function() {
    document.getElementById('uploadModal').classList.remove('hidden');
  });
  var emptyUpload = document.getElementById('emptyUploadBtn');
  if (emptyUpload) emptyUpload.addEventListener('click', function() {
    document.getElementById('uploadModal').classList.remove('hidden');
  });

  // 기간 버튼
  document.querySelectorAll('.period-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      document.querySelectorAll('.period-btn').forEach(function(b) { b.classList.remove('active'); });
      this.classList.add('active');
      state.period = parseInt(this.dataset.days) || 0;
      state.dateFrom = null; state.dateTo = null;
      document.getElementById('dateFrom').value = '';
      document.getElementById('dateTo').value   = '';
      applyFilters();
    });
  });
  document.getElementById('dateFrom').addEventListener('change', function() {
    state.dateFrom = this.value ? new Date(this.value) : null;
    document.querySelectorAll('.period-btn').forEach(function(b) { b.classList.remove('active'); });
    applyFilters();
  });
  document.getElementById('dateTo').addEventListener('change', function() {
    state.dateTo = this.value ? new Date(this.value) : null;
    applyFilters();
  });

  // 필터
  ['filterChannel','filterCategory','filterStatus','delayThreshold'].forEach(function(id) {
    document.getElementById(id).addEventListener('change', applyFilters);
  });
  document.getElementById('searchInput').addEventListener('input', applyFilters);
  document.getElementById('resetFilter').addEventListener('click', function() {
    document.getElementById('filterChannel').value = '';
    document.getElementById('filterCategory').value = '';
    document.getElementById('filterStatus').value = '';
    document.getElementById('delayThreshold').value = state.settings.delayThreshold;
    document.getElementById('searchInput').value = '';
    state.quickFilter = 'all';
    document.querySelectorAll('.quick-btn').forEach(function(b) { b.classList.remove('active'); });
    document.querySelector('.quick-btn[data-quick="all"]').classList.add('active');
    applyFilters();
  });

  // 빠른 필터
  document.querySelectorAll('.quick-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      document.querySelectorAll('.quick-btn').forEach(function(b) { b.classList.remove('active'); });
      this.classList.add('active');
      state.quickFilter = this.dataset.quick;
      applyFilters();
    });
  });

  // 새로고침
  document.getElementById('refreshBtn').addEventListener('click', function() {
    applyFilters();
  });

  // Export
  document.getElementById('exportBtn').addEventListener('click', exportExcel);

  // 업로드 모달
  document.getElementById('modalBackdrop').addEventListener('click', function() {
    document.getElementById('uploadModal').classList.add('hidden');
  });
  document.getElementById('modalClose').addEventListener('click', function() {
    document.getElementById('uploadModal').classList.add('hidden');
  });

  // 파일 선택
  document.getElementById('fileSelectBtn').addEventListener('click', function() {
    document.getElementById('fileInput').click();
  });
  document.getElementById('fileInput').addEventListener('change', function() {
    if (this.files[0]) parseFile(this.files[0]);
  });

  // 드래그 앤 드롭
  var dropZone = document.getElementById('dropZone');
  dropZone.addEventListener('dragover', function(e) { e.preventDefault(); this.classList.add('dragover'); });
  dropZone.addEventListener('dragleave', function()  { this.classList.remove('dragover'); });
  dropZone.addEventListener('drop', function(e) {
    e.preventDefault();
    this.classList.remove('dragover');
    var file = e.dataTransfer.files[0];
    if (file) parseFile(file);
  });

  // 컬럼 매핑 확인
  document.getElementById('confirmMapping').addEventListener('click', confirmMapping);

  // 설정 저장
  document.getElementById('saveSettings').addEventListener('click', function() {
    state.settings.delayThreshold = parseInt(document.getElementById('settingDelay').value) || 3;
    state.settings.severeThreshold = parseInt(document.getElementById('settingSevere').value) || 7;
    document.getElementById('delayThreshold').value = state.settings.delayThreshold;
    alert('설정이 저장됐습니다.');
    applyFilters();
  });
});
