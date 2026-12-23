// COA 글자와 LIMS 목록을 대조해 파일명을 정한다.
{
  const A = 'A-Z0-9가-힣';
  const LABEL = /LOT|BATCH|CHARGE|제조번호|배치|로트|B\/N|L\/N/;
  const COLUMNS = {
    request: ['의뢰번호', '시험의뢰번호', '접수번호'],
    item: ['품목명', '원료명', '자재명', '품명'],
    batch: ['공급사batch번호', '공급사batchno', '공급사배치번호', '공급사제조번호', '공급사lot번호', '공급사lotno'],
  };
  const FOLD = {O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6'};

  const normalize = s => s.normalize('NFKC').toUpperCase().replace(/[‐‑‒–—−]/g, '-');
  const squash = s => normalize(s).replace(new RegExp(`[^${A}]`, 'g'), '');
  const fold = s => squash(s).replace(/[OQDILSBZG]/g, c => FOLD[c]);
  const escape = s => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

  // 더 긴 번호의 일부(1234-1 속의 1234)는 일치로 보지 않는다.
  function batchFound(batch, lines) {
    const key = squash(batch);
    if (!key) return false;
    const parts = normalize(batch).match(new RegExp(`[${A}]+|[^${A}\\s]`, 'g'));
    const pattern = new RegExp(`(?<![${A}])(?<![${A}][-/_])${parts.map(escape).join(' ?')}(?![${A}])(?![-/_.][${A}])`);
    const weak = key.length < 6 || !/\d/.test(key);
    // 짧은 번호는 우연히 같을 수 있어 Lot/Batch 표기가 가까이 있어야 한다.
    return lines.some((line, i) => pattern.test(line)
      && (!weak || LABEL.test(lines.slice(Math.max(0, i - 3), i + 2).join(' '))));
  }

  const nameFound = (name, text) => [name, ...name.split(/[()[\]/,]/)]
    .some(p => squash(p).length >= 4 && text.includes(squash(p)));

  // 반환: {record, sure, note, near}. record가 null이면 사용자가 골라야 한다.
  function decide(rawLines, records) {
    const lines = rawLines.map(normalize), text = squash(lines.join(''));
    const hits = records.filter(r => batchFound(r.batch, lines));
    if (!hits.length) {
      const folded = lines.map(fold);
      const near = records.filter(r => fold(r.batch).length >= 6 && folded.some(l => l.includes(fold(r.batch))));
      return {record: null, near, note: near.length
        ? '비슷한 Batch번호만 있습니다. COA와 비교해 맞는 의뢰를 고르세요.'
        : 'LIMS 목록에 있는 Batch번호를 COA에서 찾지 못했습니다.'};
    }
    const named = hits.filter(r => nameFound(r.item, text));
    const chosen = hits.length === 1 ? hits : named;
    if (chosen.length !== 1) return {record: null, near: hits, note: '해당하는 의뢰가 여러 건입니다. 맞는 의뢰를 고르세요.'};
    const record = chosen[0];
    const twins = records.filter(r => fold(r.batch) === fold(record.batch) && squash(r.batch) !== squash(record.batch));
    if (twins.length) return {record: null, near: [record, ...twins], note: '혼동하기 쉬운 Batch번호가 있습니다. 맞는 의뢰를 고르세요.'};
    return named.length
      ? {record, sure: true, near: [], note: 'Batch번호와 품목명이 COA와 일치합니다.'}
      : {record, sure: false, near: [], note: 'Batch번호는 일치하지만 품목명은 COA에서 확인하지 못했습니다.'};
  }

  // Lot/Batch 표기 뒤의 번호를 찾는다. LIMS 검색용 참고값이다.
  function guessBatch(rawLines) {
    const lines = rawLines.map(normalize);
    const label = /(?:BATCH(?!\s*SIZE)|LOT(?!\s*SIZE)|CHARGE|B\/N|L\/N|제조번호|배치번호|로트번호)(?:\s*(?:NUMBER|NO|NR|#))?[\s.:#)]*(.*)$/;
    const token = s => (s.match(new RegExp(`[${A}][${A}\\-/_.]{2,}`, 'g')) || [])
      .map(t => t.replace(/[-/_.]+$/, '')).find(t => /\d/.test(t));
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(label);
      const got = m && (token(m[1]) || (!m[1].trim() && token(lines[i + 1] || '')));
      if (got) return got;
    }
    return '';
  }

  const clean = c => c.trim().replace(/^"|"$/g, '').trim();
  const CANCELLED = '시험취소';

  // 머리글이 있으면 머리글 이름으로 열을 찾는다.
  function byHeader(rows) {
    const norm = c => c.toLowerCase().replace(/[\s.()_\-*:▲▼]/g, '');
    for (let i = 0; i < rows.length; i++) {
      const at = {};
      for (const k in COLUMNS) at[k] = rows[i].findIndex(c => COLUMNS[k].includes(norm(c)));
      if (Object.values(at).some(n => n < 0)) continue;
      const status = rows[i].findIndex(c => norm(c) === '시험상태');
      return rows.slice(i + 1).filter(r => r.some(Boolean)).map(r => ({
        request: r[at.request] || '', item: r[at.item] || '', batch: r[at.batch] || '',
        cancelled: r[status] === CANCELLED}));
    }
    return null;
  }

  // 머리글이 없으면 LIMS 시험조회 화면의 열 순서로 읽는다.
  // 품목유형, 품목명, 제조번호, 공급사 Batch No, 제조처, 의뢰부서, SAP 의뢰번호, 의뢰일자, 의뢰번호
  function byPosition(cells, blanksKept) {
    const isRequest = i => /^[A-Z]{2,4}-\d{4}-\d{3,}$/.test(cells[i]) && /^\d{4}-\d{2}-\d{2}$/.test(cells[i - 1] || '');
    const at = cells.map((_, i) => i).filter(isRequest);
    return at.map((i, n) => {
      const sap = cells[i - 2] || '';
      const fits = i >= 8 && /^[가-힣 ]+$/.test(cells[i - 8]) && (/^\d+$/.test(sap) || (blanksKept && !sap));
      return {request: cells[i], item: fits ? cells[i - 7] : '', batch: fits ? cells[i - 5] : '',
        fits, cancelled: cells.slice(i + 1, at[n + 1]).includes(CANCELLED)};
    });
  }

  function parseList(text) {
    const rows = text.split(/\r?\n/).map(l => l.split('\t').map(clean));
    let found = byHeader(rows);
    if (!found) {
      const cells = rows.flat();
      const tries = [byPosition(cells, true), byPosition(cells.filter(Boolean), false)];
      const fit = t => t.filter(r => r.fits).length;
      found = fit(tries[1]) > fit(tries[0]) ? tries[1] : tries[0];
    }
    const seen = new Map();
    let skipped = 0, cancelled = 0;
    for (const {request, item, batch, cancelled: off} of found) {
      const r = {request, item, batch};
      if (off) cancelled++;
      else if (!request || !item || !squash(batch) || /(\.\.\.|…)$/.test(batch)) skipped++;
      else seen.set(JSON.stringify(r), r);
    }
    const records = [...seen.values()];
    return {records, skipped, cancelled, error: !!text.trim() && !records.length};
  }

  const fileName = r => [r.request, r.item, r.batch].map(s => s.trim()).join(' ')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 180).replace(/[. ]+$/, '');

  globalThis.Matching = {normalize, batchFound, decide, guessBatch, parseList, fileName};
}
