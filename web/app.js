{
  const $ = id => document.getElementById(id);
  const make = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...kids);
    return el;
  };
  const {decide, guessBatch, parseList, fileName} = Matching;
  const label = r => `${r.request} | ${r.item} | ${r.batch}`;
  let records = [], jobs = [], worker = null, pdfPort = null, running = false, serial = 0;

  // ── LIMS 목록 ──
  function readList() {
    const {records: got, skipped, cancelled, error} = parseList($('list').value);
    records = got;
    const state = $('listState');
    state.classList.toggle('warn', error || skipped > 0);
    state.textContent = error
      ? '의뢰를 읽지 못했습니다. LIMS의 엑셀 버튼으로 받은 파일에서 머리글까지 복사해 붙여넣으세요.'
      : !got.length ? '목록 없이 COA만 올려도 Batch번호를 찾아줍니다.'
      : `의뢰 ${got.length}건을 읽었습니다. LIMS 화면의 건수와 비교하세요.`
        + (skipped ? ` 공급사 Batch번호가 없거나 값을 확인하지 못한 ${skipped}건은 제외했습니다.` : '')
        + (cancelled ? ` 시험취소 ${cancelled}건도 제외했습니다.` : '');
    jobs.filter(j => j.lines && !j.edited).forEach(judge);
    warnDuplicates();
  }

  // ── 결과 ──
  function addJob(file) {
    const n = ++serial, job = {file, edited: false};
    const field = (key, text) => {
      const input = make('input', {id: `${key}-${n}`, autocomplete: 'off'});
      input.addEventListener('input', () => {
        job.edited = true;
        say(job, '직접 입력한 값입니다. COA와 LIMS를 다시 확인하세요.', true);
        show(job);
        warnDuplicates();
      });
      job[key] = input;
      return make('label', {}, text, input);
    };
    job.output = make('output');
    job.copy = make('button', {textContent: '파일명 복사', disabled: true});
    job.copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(job.output.dataset.name);
        job.copy.textContent = '복사됨';
      } catch {
        getSelection().selectAllChildren(job.output);
        job.copy.textContent = 'Ctrl+C로 복사';
      }
      setTimeout(() => { job.copy.textContent = '파일명 복사'; }, 1800);
    });
    job.note = make('p', {className: 'note'});
    job.dup = make('p', {className: 'note warn', hidden: true});
    job.bar = make('progress', {max: 1, value: 0});
    job.pick = make('select', {id: `pick-${n}`});
    job.pick.addEventListener('change', () => {
      const r = job.near[job.pick.value];
      if (!r) return;
      job.edited = true;
      fill(job, r);
      say(job, '직접 고른 의뢰입니다. COA의 Batch번호와 비교하세요.', true);
      warnDuplicates();
    });
    job.pickLabel = make('label', {hidden: true}, '의뢰 선택', job.pick);
    job.fields = make('div', {className: 'edit', hidden: true},
      field('request', '의뢰번호'), field('item', '품목명'), field('batch', '공급사 Batch번호'));
    job.text = make('pre');
    job.details = make('details', {hidden: true}, make('summary', {textContent: 'COA에서 읽은 글자 보기'}), job.text);
    job.el = make('article', {}, make('h3', {textContent: file.name}),
      make('div', {className: 'name'}, job.output, job.copy),
      job.bar, job.note, job.dup, job.pickLabel, job.fields, job.details);
    say(job, '차례를 기다리는 중입니다.');
    $('out').append(job.el);
    jobs.push(job);
  }

  function say(job, text, warn = false) {
    job.note.textContent = text;
    job.note.classList.toggle('warn', warn);
  }
  function fill(job, r) {
    for (const k of ['request', 'item', 'batch']) job[k].value = r[k];
    show(job);
  }
  function show(job) {
    const r = {request: job.request.value, item: job.item.value, batch: job.batch.value};
    const ready = Object.values(r).every(v => v.trim());
    job.output.dataset.name = ready ? fileName(r) : '';
    job.output.textContent = ready ? fileName(r) + '.pdf' : '확인 필요';
    job.copy.disabled = !ready;
  }
  function judge(job) {
    const d = records.length ? decide(job.lines, records) : {record: null, near: [], note: ''};
    const guess = guessBatch(job.lines);
    job.near = d.near;
    job.pickLabel.hidden = !d.near.length;
    job.pick.replaceChildren(make('option', {value: '', textContent: '선택하세요'}),
      ...d.near.map((r, i) => make('option', {value: i, textContent: label(r)})));
    fill(job, d.record || {request: '', item: '', batch: d.near.length ? '' : guess});
    if (d.record) return say(job, d.note, !d.sure);
    say(job, d.near.length ? d.note : `${d.note} ${guess
      ? `COA에서 ${guess}를 찾았습니다. 이 번호로 LIMS에서 검색해 나머지를 입력하세요.`
      : 'COA에서 Batch번호를 읽지 못했습니다. 직접 입력하세요.'}`.trim(), true);
  }
  function warnDuplicates() {
    const count = {};
    for (const j of jobs) if (j.output.dataset.name) {
      const k = j.output.dataset.name.toLowerCase();
      count[k] = (count[k] || 0) + 1;
    }
    for (const j of jobs) {
      j.dup.hidden = !(count[(j.output.dataset.name || '').toLowerCase()] > 1);
      j.dup.textContent = '같은 파일명이 될 COA가 둘 이상입니다.';
    }
    const ready = jobs.filter(j => j.output.dataset.name).length;
    $('count').textContent = jobs.length ? `결과 ${jobs.length}건 중 파일명 ${ready}건` : '결과';
    $('empty').hidden = jobs.length > 0;
    $('clear').disabled = !jobs.length || running;
  }

  // ── COA 읽기 ──
  const blobUrl = text => URL.createObjectURL(new Blob([text], {type: 'text/javascript'}));

  globalThis.startOcr = async () => {
    try {
      pdfPort = new Worker(blobUrl(ASSETS.pdfWorker));
      pdfjsLib.GlobalWorkerOptions.workerPort = pdfPort;
      // 작업 영역의 fetch를 내장 데이터로 바꿔 네트워크를 쓰지 않게 한다.
      const local = `self.fetch = async () => new Response(Uint8Array.from(atob("${ASSETS.ocrEng}"), c => c.charCodeAt(0)));\n`;
      worker = await Tesseract.createWorker('eng', 1, {
        workerPath: blobUrl(local + ASSETS.ocrWorker), workerBlobURL: false, cacheMethod: 'none',
        langPath: 'https://embedded.invalid', gzip: false,
        logger: m => { if (m.status === 'recognizing text' && jobs.current) jobs.current.bar.value = jobs.current.base + m.progress * jobs.current.step; },
      });
      $('load').textContent = '준비되었습니다.';
      run();
    } catch (error) {
      $('load').classList.add('warn');
      $('load').textContent = `글자 읽기 기능을 시작하지 못했습니다. (${error?.message || error})`;
    }
  };

  function rotated(canvas, turns) {
    const c = document.createElement('canvas'), odd = turns % 2;
    c.width = odd ? canvas.height : canvas.width;
    c.height = odd ? canvas.width : canvas.height;
    const g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate(turns * Math.PI / 2);
    g.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    return c;
  }
  async function readCanvas(canvas) {
    let best = (await worker.recognize(canvas)).data;
    // 눕거나 뒤집힌 스캔은 신뢰도가 낮으므로 돌려서 다시 읽는다.
    for (const t of [1, 3, 2]) {
      if (best.confidence >= 65) break;
      const next = (await worker.recognize(rotated(canvas, t))).data;
      if (next.confidence > best.confidence) best = next;
    }
    return best.text.split('\n').filter(l => l.trim());
  }
  async function readPdf(job) {
    const pdf = await pdfjsLib.getDocument({data: await job.file.arrayBuffer(), isEvalSupported: false}).promise;
    const lines = [];
    try {
      for (let n = 1; n <= pdf.numPages; n++) {
        say(job, `${pdf.numPages}쪽 중 ${n}쪽을 읽는 중입니다.`);
        job.base = (n - 1) / pdf.numPages;
        job.step = 1 / pdf.numPages;
        const page = await pdf.getPage(n), size = page.getViewport({scale: 1});
        const viewport = page.getViewport({scale: Math.min(300 / 72, 3600 / Math.max(size.width, size.height))});
        const canvas = make('canvas', {width: Math.ceil(viewport.width), height: Math.ceil(viewport.height)});
        await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
        lines.push(...await readCanvas(canvas));
      }
    } finally {
      await pdf.destroy();
    }
    return lines;
  }
  async function run() {
    if (running || !worker) return;
    running = true;
    warnDuplicates();
    for (let job; (job = jobs.find(j => !j.done));) {
      jobs.current = job;
      try {
        job.lines = await readPdf(job);
        job.text.textContent = job.lines.join('\n') || '읽은 글자가 없습니다.';
        job.details.hidden = job.fields.hidden = false;
        judge(job);
      } catch (error) {
        job.output.textContent = '읽지 못함';
        say(job, `PDF를 읽지 못했습니다. 파일이 손상되었거나 암호가 걸려 있는지 확인하세요. (${error?.message || error})`, true);
      }
      job.done = true;
      job.bar.hidden = true;
      warnDuplicates();
    }
    jobs.current = null;
    running = false;
    warnDuplicates();
  }
  function accept(files) {
    [...files].filter(f => /\.pdf$/i.test(f.name)).forEach(addJob);
    warnDuplicates();
    run();
  }

  $('list').addEventListener('input', readList);
  $('files').addEventListener('change', e => { accept(e.target.files); e.target.value = ''; });
  $('clear').addEventListener('click', () => { jobs = []; $('out').replaceChildren(); warnDuplicates(); });
  const drop = $('drop');
  addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('on'); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('on'); });
  addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('on'); accept(e.dataTransfer.files); });

  // 새 버전으로 다시 열릴 때 붙여넣은 목록을 되돌린다.
  const hot = globalThis.claude?.hot;
  hot?.snapshot(() => ({list: $('list').value}));
  hot?.ready?.(d => { if (d?.list && !$('list').value) { $('list').value = d.list; readList(); } });
}
