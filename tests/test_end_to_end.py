"""가상의 LIMS 화면과 이미지로만 된 스캔 PDF로 전체 흐름을 확인한다."""
import csv
import json
import os
import time

import pytest
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

import coa_rename
import lims
from matching import Record

COLUMNS = json.loads((coa_rename.HERE / "config.json").read_text(encoding="utf-8"))["columns"]
SEARCH = "<div style='display:flex'>" + "".join(
    f"<label style='width:200px'>{x}</label>" for x in ("의뢰번호", "품목명", "공급사 Batch번호")) + "</div>"
ROWS = [Record("Q24-001", "Edetate Disodium", "BCO-0118/24"),
        Record("Q24-002", "염화나트륨", "NC2409077"),
        Record("Q24-003", "티아민염산염", "TH-55-0091")]


def table_page():
    cols = "<colgroup><col width=60><col width=150><col width=300><col width=200></colgroup>"
    body = "".join(f"<tr><td>{i}</td><td>{r.request_no}</td><td>{r.item_name}</td><td>{r.batch_no}</td></tr>"
                   for i, r in enumerate(ROWS))
    style = "style='table-layout:fixed;width:710px'"
    return (SEARCH + f"<table {style}>{cols}<tr><th>No</th><th>의뢰번호</th><th>품목명</th><th>공급사 Batch번호</th></tr></table>"
            f"<table {style}>{cols}{body}</table>")


VIRTUAL = SEARCH + """
<style>.c{position:absolute;height:24px;overflow:hidden}</style>
<div style="position:relative;height:24px">
 <div class=c style="left:0;width:150px;text-align:center"><span>의뢰번호</span></div>
 <div class=c style="left:150px;width:250px;text-align:center"><span>품목명</span></div>
 <div class=c style="left:400px;width:200px;text-align:center"><span>공급사 Batch번호</span></div></div>
<div id=b style="height:240px;overflow-y:auto;position:relative;width:620px"><div id=i style="height:4800px;position:relative"></div></div>
<script>
const b=document.getElementById('b'),i=document.getElementById('i');
function draw(){let h='';const s=Math.floor(b.scrollTop/24);
 for(let n=s;n<Math.min(200,s+11);n++){const y='top:'+n*24+'px;';
  h+=`<div><div class=c style="${y}left:0;width:150px"><span>R${n}</span></div><div class=c style="${y}left:150px;width:250px"><span>Item ${n}</span></div><div class=c style="${y}left:400px;width:200px"><span>LOT${10000+n}</span></div></div>`}
 i.innerHTML=h}
b.onscroll=draw;draw()</script>"""


@pytest.fixture(scope="module")
def context():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        yield browser.new_context()
        browser.close()


def read(context, html):
    page = context.new_page()
    page.set_content(html)
    try:
        return lims.read_records(context, COLUMNS)
    finally:
        page.close()


def test_split_header_table_inside_iframe(context):
    inner = table_page().replace('"', "&quot;")
    assert read(context, f'<iframe width=900 height=500 srcdoc="{inner}"></iframe>') == ROWS


def test_virtual_grid_reads_rows_outside_view(context):
    got = read(context, VIRTUAL)
    assert set(got) == {Record(f"R{n}", f"Item {n}", f"LOT{10000 + n}") for n in range(200)}


def test_missing_header_returns_none(context):
    assert read(context, "<table><tr><th>기타</th></tr></table>") is None


def scan(path, lines, angle=0):
    font = ImageFont.load_default(34)
    image = Image.new("RGB", (1654, 2339), "white")
    for i, line in enumerate(lines):
        ImageDraw.Draw(image).text((120, 120 + i * 70), line, font=font, fill="black")
    image.rotate(angle, expand=True).save(path, resolution=200)
    os.utime(path, (time.time() - 60,) * 2)


def test_scans_are_renamed(tmp_path, monkeypatch):
    monkeypatch.setattr(coa_rename, "LOG", tmp_path / "log.csv")
    scan(tmp_path / "scan1.pdf", ["CERTIFICATE OF ANALYSIS", "Edetate Disodium", "Batch No.: BCO-0118/24"])
    scan(tmp_path / "scan2.pdf", ["CERTIFICATE OF ANALYSIS", "Sodium Chloride", "Lot: NC2409077"], 90)
    scan(tmp_path / "scan3.pdf", ["CERTIFICATE OF ANALYSIS", "Lot: UNKNOWN777"])
    (tmp_path / "broken.pdf").write_bytes(b"not a pdf")
    os.utime(tmp_path / "broken.pdf", (0, 0))

    plan = coa_rename.make_plan(coa_rename.find_scans(tmp_path), ROWS, coa_rename.make_reader())
    assert coa_rename.apply_plan(plan) == 2
    assert {p.name for p in tmp_path.glob("*.pdf")} == {
        "Q24-001 Edetate Disodium BCO-0118_24.pdf", "Q24-002 염화나트륨 NC2409077.pdf", "scan3.pdf", "broken.pdf"}
    with open(tmp_path / "log.csv", encoding="utf-8-sig") as f:
        assert [r["원래 파일명"] for r in csv.DictReader(f)] == ["scan1.pdf", "scan2.pdf"]
    assert [p.name for p in coa_rename.find_scans(tmp_path)] == ["broken.pdf", "scan3.pdf"]


def test_two_scans_of_one_coa_are_left_alone(tmp_path):
    files = [tmp_path / "a.pdf", tmp_path / "b.pdf"]
    plan = coa_rename.make_plan(files, ROWS, lambda p: ["Lot NC2409077"])
    assert all(d.record is None for _, d in plan)
