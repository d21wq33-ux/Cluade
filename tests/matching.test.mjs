// 실행: node --test tests/matching.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/matching.js';
const {normalize, batchFound, decide, guessBatch, parseList, fileName} = Matching;
const R = {request: 'Q24-001', item: 'Edetate Disodium', batch: 'BCO-0118/24'};
const found = (b, ...lines) => batchFound(b, lines.map(normalize));

test('정확히 같은 Batch번호만 일치', () => {
  for (const l of ['Batch No.: BCO-0118/24', 'bco - 0118/24', 'Lot BCO–0118/24.']) assert.ok(found(R.batch, l), l);
  for (const l of ['Lot 1234567-1', 'Lot 91234567', 'Lot A-1234567', 'Lot 123456.7']) assert.ok(!found('1234567', l), l);
});
test('짧은 번호는 Lot 표기가 필요', () => {
  assert.ok(!found('2024', 'Date 2024'));
  assert.ok(found('2024', 'Lot No.', '2024'));
  assert.ok(!found('-', 'Lot -'));
});
test('불확실하면 자동으로 정하지 않음', () => {
  assert.equal(decide(['Batch BCO-01I8/24'], [R]).record, null);
  assert.deepEqual(decide(['Batch BCO-01I8/24'], [R]).near, [R]);
  const again = {...R, request: 'Q24-009'}, other = {...R, request: 'Q24-002', item: 'Sodium Chloride'};
  assert.equal(decide(['Edetate Disodium', 'Batch BCO-0118/24'], [R, again]).record, null);
  assert.equal(decide(['Edetate Disodium', 'Batch BCO-0118/24'], [R, other]).record, R);
  assert.equal(decide(['Batch BCO-0118/24'], [R, {...R, batch: 'BCO-01I8/24'}]).record, null);
  assert.equal(decide(['Batch BCO-0118/24'], [{...R, item: '염화나트륨'}]).sure, false);
});
test('Batch번호 추정', () => {
  assert.equal(guessBatch(['Batch size: 500 kg', 'Batch No.: NC2409077 Mfg 2024']), 'NC2409077');
  assert.equal(guessBatch(['Lot Number', 'TH-55-0091']), 'TH-55-0091');
  assert.equal(guessBatch(['No number here']), '');
});
test('LIMS 목록 읽기', () => {
  const got = parseList('조회 결과\nNo\t의뢰번호\t품목명\t공급사 Batch번호\n1\tQ24-001\tEdetate Disodium\tBCO-0118/24\n2\tQ24-002\t염화나트륨\t\n3\tQ3\tX\tABC...');
  assert.deepEqual(got.records, [R]);
  assert.equal(got.skipped, 2);
  assert.equal(parseList('a\tb').error, true);
});
test('파일명', () => assert.equal(fileName(R), 'Q24-001 Edetate Disodium BCO-0118_24'));

// 시험조회 화면의 열 순서를 따른 가상 데이터
const GRID = [
  ['1', '', '원료', '시험용 가스', 'A1-5', '', '가상상사', '가상팀', '', '2030-01-05', 'RRM-3001-004', '홍길동', 'TRM-3001-020', '결과입력', ''],
  ['2', '', '원료', 'Sample Salt(Cos)', 'RR01', 'AB123456', 'Maker', '가상팀', '2170001', '2030-01-04', 'RPM-3001-003', '', 'TRM-3001-019', '담당자배정', ''],
  ['3', '', '원료', 'Sample Salt(Cos)', 'RR02', 'AB123456', 'Maker', '가상팀', '2170000', '2030-01-04', 'RPM-3001-002', '', '', '시험취소', ''],
];
const SALT = {request: 'RPM-3001-003', item: 'Sample Salt(Cos)', batch: 'AB123456'};
test('머리글 없는 LIMS 표', () => {
  const forms = {
    탭: GRID.map(r => r.join('\t')).join('\n'),
    '체크박스 칸 없음': GRID.map(r => r.filter((_, i) => i !== 1).join('\t')).join('\r\n'),
    '칸마다 줄바꿈': GRID.map(r => r.join('\n')).join('\n'),
    '빈칸 사라짐': GRID.map(r => r.filter(Boolean).join('\n')).join('\n'),
  };
  for (const [name, text] of Object.entries(forms)) {
    const got = parseList(text);
    assert.deepEqual(got.records, [SALT], name);
    assert.deepEqual([got.skipped, got.cancelled, got.error], [1, 1, false], name);
  }
});
test('머리글이 있는 LIMS 엑셀', () => {
  const head = 'No.\t\t품목유형\t품목명\t제조번호\t공급사 Batch No\t제조처\t의뢰부서\tSAP 의뢰번호\t의뢰일자\t의뢰번호\t검체채취자명\t시험번호\t시험상태\t시험결과\n';
  assert.deepEqual(parseList(head + GRID.map(r => r.join('\t')).join('\n')).records, [SALT]);
});
test('열 순서가 다르면 엉뚱한 값을 쓰지 않음', () => {
  assert.equal(parseList(GRID.map(r => [...r.slice(0, 5), ...r.slice(6)].join('\t')).join('\n')).records.length, 0);
});
