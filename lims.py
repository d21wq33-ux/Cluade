"""사용자가 로그인해 둔 LIMS 화면에서 의뢰 목록을 읽는다. 입력·저장은 하지 않는다."""
import os
import queue
import threading
from pathlib import Path

from matching import Record

# 머리글 글자의 화면 위치로 열을 찾고, 그 아래 칸을 읽는다.
# <table>이 아닌 그리드나 머리글·본문이 분리된 그리드에서도 동작한다.
READ_GRID = r"""
async (aliases) => {
  const norm = s => s.replace(/[\s.()_\-*:▲▼△▽↑↓]/g, '').toLowerCase();
  const CELL = 'th,td,[role=columnheader],[role=gridcell],[role=cell]';
  const SKIP = new Set(['SCRIPT', 'STYLE', 'OPTION', 'NOSCRIPT', 'TEXTAREA']);
  const textOf = el => {
    const inputs = [...el.querySelectorAll('input:not([type=hidden],[type=checkbox],[type=radio],[type=button])')];
    return [el.innerText || '', ...inputs.map(i => i.value)].join(' ').replace(/\s+/g, ' ').trim();
  };
  const cells = () => {
    const found = new Map();
    for (const el of document.body.querySelectorAll('*')) {
      if (SKIP.has(el.tagName)) continue;
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.data.trim());
      if (!own && !(el.tagName === 'INPUT' && el.value && el.closest(CELL))) continue;
      let cell = el.closest(CELL);
      if (!cell) {
        cell = el;
        const t = el.innerText;
        while (cell.parentElement && cell.parentElement !== document.body
               && (cell.parentElement.innerText || '').trim() === (t || '').trim()) cell = cell.parentElement;
      }
      if (found.has(cell)) continue;
      const r = cell.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || getComputedStyle(cell).visibility === 'hidden') continue;
      const text = textOf(cell);
      if (text) found.set(cell, {el: cell, text, x1: r.left, x2: r.right, y1: r.top, y2: r.bottom});
    }
    return [...found.values()];
  };
  const share = (a, b, p, q) =>
    (Math.min(a[q], b[q]) - Math.max(a[p], b[p])) / Math.min(a[q] - a[p], b[q] - b[p]);
  const best = (list, score) => list.map(c => [score(c), c]).filter(p => p[0] >= 0.5)
    .sort((a, b) => b[0] - a[0]).map(p => p[1])[0];

  const keys = Object.keys(aliases);
  const findHeader = all => {
    const byKey = {};
    for (const k of keys) {
      const names = aliases[k].map(norm);
      byKey[k] = all.filter(c => names.includes(norm(c.text)));
    }
    const sets = [];
    for (const first of byKey[keys[0]]) {
      const set = {[keys[0]]: first};
      for (const k of keys.slice(1)) set[k] = best(byKey[k], c => share(first, c, 'y1', 'y2'));
      if (keys.every(k => set[k])) sets.push(set);
    }
    // 검색 조건의 라벨보다 표 머리글을 우선한다.
    const rank = s => (s[keys[0]].el.matches('th,[role=columnheader]') ? 1e6 : 0) + s[keys[0]].y1;
    return sets.sort((a, b) => rank(b) - rank(a))[0];
  };
  const readRows = () => {
    const all = cells(), head = findHeader(all);
    if (!head) return null;
    const bottom = Math.max(...keys.map(k => head[k].y2));
    const col = {};
    for (const k of keys) col[k] = all.filter(c =>
      (c.y1 + c.y2) / 2 > bottom && share(head[k], c, 'x1', 'x2') >= 0.5);
    const rows = [];
    for (const b of col.batch_no) {
      const row = {batch_no: b.text};
      for (const k of keys) if (k !== 'batch_no') {
        const c = best(col[k], c => share(b, c, 'y1', 'y2'));
        if (c) row[k] = c.text;
      }
      if (keys.every(k => row[k])) rows.push(row);
    }
    return {rows, sample: col.batch_no[0]};
  };

  const first = readRows();
  if (!first) return null;
  const seen = new Map();
  const add = rows => rows.forEach(r => seen.set(JSON.stringify(keys.map(k => r[k])), r));
  let box = first.sample && first.sample.el.parentElement;
  while (box && box !== document.body && !(box.scrollHeight > box.clientHeight + 5
         && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box || box === document.body || box === document.documentElement) {
    add(first.rows);
    return [...seen.values()];
  }
  const start = box.scrollTop;
  box.scrollTop = 0;
  for (let i = 0; i < 1000; i++) {
    await new Promise(r => setTimeout(r, 120));
    add((readRows() || {rows: []}).rows);
    const before = box.scrollTop;
    box.scrollTop = before + Math.max(20, box.clientHeight * 0.6);
    if (box.scrollTop <= before) break;
  }
  box.scrollTop = start;
  return [...seen.values()];
}
"""

DIAGNOSE = r"""
() => ({
  tables: document.querySelectorAll('table').length,
  grids: document.querySelectorAll('[role=grid]').length,
  canvases: document.querySelectorAll('canvas').length,
  headers: [...document.querySelectorAll('th,[role=columnheader]')].slice(0, 80).map(e => e.innerText.trim())
})
"""


def frames_of(context):
    return [f for page in context.pages for f in page.frames]


def read_records(context, columns):
    """열려 있는 모든 탭·프레임에서 목록을 읽는다. 머리글을 못 찾으면 None."""
    records, found = {}, False
    for frame in frames_of(context):
        try:
            rows = frame.evaluate(READ_GRID, columns)
        except Exception as error:  # 이동 중이거나 닫힌 프레임
            print(f"  (화면 일부를 읽지 못함: {type(error).__name__})")
            continue
        if rows is None:
            continue
        found = True
        for row in rows:
            if row["batch_no"].endswith(("...", "…")):
                print(f"  (잘려서 표시된 Batch번호라 제외: {row['batch_no']})")
                continue
            records[Record(row["request_no"], row["item_name"], row["batch_no"])] = None
    return list(records) if found else None


def diagnose(context, path):
    """화면 구조와 표 머리글만 기록한다. 데이터 값은 남기지 않는다."""
    with open(path, "w", encoding="utf-8") as out:
        for i, frame in enumerate(frames_of(context)):
            try:
                out.write(f"[frame {i}] {frame.evaluate(DIAGNOSE)}\n")
            except Exception as error:
                out.write(f"[frame {i}] {type(error).__name__}\n")


def ask(context, message):
    """입력을 기다리는 동안에도 브라우저 이벤트를 처리한다."""
    answers = queue.Queue()

    def reader():
        try:
            answers.put(input(message))
        except EOFError:
            answers.put(None)

    threading.Thread(target=reader, daemon=True).start()
    while answers.empty():
        if not context.pages:
            raise SystemExit("\nLIMS 창이 닫혀 중단했습니다. 바뀐 파일은 없습니다.")
        try:
            context.pages[0].wait_for_timeout(200)
        except Exception:
            pass  # 기다리는 중에 탭이 닫힌 경우
    answer = answers.get()
    if answer is None:
        raise SystemExit("\n입력이 없어 중단했습니다. 바뀐 파일은 없습니다.")
    return answer.strip().lower()


def collect(config, diag_path):
    from playwright.sync_api import sync_playwright

    profile = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "coa_rename_browser"
    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(
            profile, channel=config["browser"], headless=False, no_viewport=True)
        context.on("dialog", lambda dialog: None)  # 알림창은 사용자가 직접 누른다
        context.pages[0].goto(config["lims_url"], wait_until="commit")
        records = {}
        while True:
            ask(context, "\nLIMS에 로그인하고 의뢰 목록을 조회한 뒤 여기서 Enter를 누르세요: ")
            rows = read_records(context, config["columns"])
            if rows is None:
                diagnose(context, diag_path)
                print("목록의 머리글을 찾지 못했습니다. config.json의 columns가 화면 글자와 같은지 확인하세요.")
                print(f"화면 구조를 {diag_path}에 저장했습니다.")
                continue
            before = len(records)
            records.update(dict.fromkeys(rows))
            print(f"이번에 {len(rows)}건을 읽었고 {len(records) - before}건이 새로 추가되었습니다. 합계 {len(records)}건")
            for r in rows[:3]:
                print(f"  의뢰번호={r.request_no} | 품목명={r.item_name} | Batch={r.batch_no}")
            print("LIMS 화면의 건수와 값이 맞는지 확인하세요.")
            answer = ask(context, "Enter=이대로 진행, a=다음 페이지도 추가로 읽기, r=버리고 다시 읽기: ")
            if answer == "r":
                records = {}
            elif answer != "a" and records:
                return list(records)
